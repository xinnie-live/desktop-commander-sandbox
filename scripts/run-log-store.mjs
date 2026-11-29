// Local per-run log store: retains at most 7 matching regular log files,
// capped at 10 MB each, with 0700/0600 POSIX permissions.
import { appendFile, chmod, lstat, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  isOwnedRunLog,
  LOG_TRAILER_RESERVE_BYTES,
  LOG_TRUNCATION_MARKER,
  MAX_PERSISTED_RUN_BYTES,
  MAX_PERSISTED_RUNS,
} from './run-log-files.mjs';

export function safeWorkspaceLogSlug(label, workspace) {
  const slug = String(label || workspace)
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  return slug || workspace;
}

export function createRunLogStore({
  logDirectory,
  getProject,
  getWorkspace,
  getWorkspaceLabel,
  getLatestJob,
  getActiveJob,
}) {
  let pendingRunLogWrites = Promise.resolve();

  function enqueueRunLogBytes(job, bytes) {
    if (!bytes.length) return;
    job.logBytes += bytes.length;
    job.persistChain = job.persistChain.then(() => appendFile(job.logPath, bytes, { mode: 0o600 })).catch(() => {
      job.logError = '本次运行日志无法继续保存。';
    });
    pendingRunLogWrites = job.persistChain;
  }

  function persistRunLogChunk(job, value) {
    if (!job.logPath || job.logTruncated) return;
    const bytes = Buffer.isBuffer(value) ? value : Buffer.from(String(value), 'utf8');
    if (!bytes.length) return;
    const writableBytes = Math.max(0, MAX_PERSISTED_RUN_BYTES - LOG_TRAILER_RESERVE_BYTES - job.logBytes);
    if (bytes.length <= writableBytes) {
      enqueueRunLogBytes(job, bytes);
      return;
    }
    enqueueRunLogBytes(job, bytes.subarray(0, writableBytes));
    job.logTruncated = true;
    enqueueRunLogBytes(job, LOG_TRUNCATION_MARKER);
  }

  function appendCloseSummary(job) {
    if (!job.logPath) return;
    const summary = `\n结束时间：${job.finishedAt}\n退出码：${job.exitCode}\n`;
    const summaryBytes = Buffer.from(summary, 'utf8');
    if (job.logTruncated && job.logBytes + summaryBytes.length <= MAX_PERSISTED_RUN_BYTES) {
      enqueueRunLogBytes(job, summaryBytes);
    } else {
      persistRunLogChunk(job, summaryBytes);
    }
  }

  async function prepareRunLog(job) {
    if (job.kind !== 'start') return;
    await pendingRunLogWrites.catch(() => {});
    await mkdir(logDirectory, { recursive: true, mode: 0o700 });
    const directory = await lstat(logDirectory);
    if (!directory.isDirectory() || directory.isSymbolicLink()) throw new Error('本机日志位置必须是普通目录。');
    await chmod(logDirectory, 0o700);
    const slug = safeWorkspaceLogSlug(getWorkspaceLabel(), getWorkspace());
    const stamp = job.startedAt.replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
    const filename = `remote-device-${slug}-${stamp}-${job.id}.log`;
    const path = join(logDirectory, filename);
    const header = [
      'Desktop Commander Sandbox · 本次设备运行',
      `工作区：${slug}`,
      `开始时间：${job.startedAt}`,
      `本机项目：${getProject()}`,
      '此文件保存本次容器 stdout/stderr 原始输出；内容可能包含授权信息、工具参数和结果。',
      '',
    ].join('\n');
    await writeFile(path, header, { flag: 'wx', mode: 0o600 });
    job.logPath = path;
    job.logFilename = filename;
    job.logBytes = Buffer.byteLength(header, 'utf8');
    job.persistChain = Promise.resolve();

    const names = await readdir(logDirectory, { withFileTypes: true });
    const logs = [];
    for (const entry of names) {
      if (!entry.isFile() || !/^remote-device-[a-z0-9_-]+-\d{8}T\d{6}Z-[a-f0-9]{16}\.log$/.test(entry.name)) continue;
      const candidatePath = join(logDirectory, entry.name);
      const details = await lstat(candidatePath);
      if (!details.isFile() || details.isSymbolicLink()) continue;
      if (!await isOwnedRunLog(candidatePath)) continue;
      logs.push({ path: candidatePath, startedAt: details.birthtimeMs || details.mtimeMs });
    }
    logs.sort((left, right) => right.startedAt - left.startedAt);
    for (const obsolete of logs.slice(MAX_PERSISTED_RUNS)) await rm(obsolete.path, { force: true, recursive: false });
  }

  async function listRunLogs() {
    const initialLatest = getLatestJob();
    if (initialLatest?.persistChain) await initialLatest.persistChain.catch(() => {});
    const names = await readdir(logDirectory, { withFileTypes: true }).catch((error) => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    const records = [];
    for (const entry of names) {
      const match = entry.name.match(/^remote-device-([a-z0-9_-]+)-(\d{8}T\d{6}Z)-([a-f0-9]{16})\.log$/);
      if (!match || !entry.isFile()) continue;
      const path = join(logDirectory, entry.name);
      const details = await lstat(path);
      if (!details.isFile() || details.isSymbolicLink()) continue;
      if (!await isOwnedRunLog(path)) continue;
      const runId = match[3];
      const latestJob = getLatestJob();
      const activeJob = getActiveJob();
      records.push({
        id: runId,
        workspace: match[1],
        startedAt: details.birthtime.toISOString(),
        sizeBytes: details.size,
        active: Boolean(latestJob?.id === runId && latestJob.kind === 'start' && activeJob === latestJob),
        current: Boolean(latestJob?.id === runId && latestJob.kind === 'start'),
        filename: entry.name,
      });
    }
    records.sort((left, right) => right.startedAt.localeCompare(left.startedAt));
    return records.slice(0, MAX_PERSISTED_RUNS);
  }

  async function readRunLog(runId) {
    if (typeof runId !== 'string' || !/^[a-f0-9]{16}$/.test(runId)) throw new Error('运行记录编号无效。');
    const record = (await listRunLogs()).find((entry) => entry.id === runId);
    if (!record) throw new Error('找不到这次运行的日志；它可能已被清理。');
    const path = join(logDirectory, record.filename);
    const details = await lstat(path);
    if (!details.isFile() || details.isSymbolicLink() || details.size > MAX_PERSISTED_RUN_BYTES) {
      throw new Error('日志文件状态无效或超过允许大小。');
    }
    return { run: record, text: await readFile(path, 'utf8') };
  }

  async function flush() {
    await pendingRunLogWrites.catch(() => {});
  }

  return {
    prepareRunLog,
    persistRunLogChunk,
    appendCloseSummary,
    listRunLogs,
    readRunLog,
    flush,
  };
}
