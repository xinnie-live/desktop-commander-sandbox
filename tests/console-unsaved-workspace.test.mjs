import assert from 'node:assert/strict';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { chmod, cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { promisify } from 'node:util';

const source = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const runFile = promisify(execFile);

async function prepareProject(temp) {
  const project = join(temp, 'project');
  const config = join(temp, 'config');
  const configFile = join(config, 'desktop-commander-sandbox', 'workspace-profiles.json');
  await mkdir(project);
  for (const path of ['scripts', 'web', 'package.json', 'compose.yaml']) {
    await cp(join(source, path), join(project, path), { recursive: true });
  }
  await mkdir(dirname(configFile), { recursive: true });
  const env = {
    ...process.env,
    REMOTE_DEVICE_SANDBOX_CONFIG_HOME: config,
    REMOTE_DEVICE_SANDBOX_LOG_HOME: join(temp, 'logs'),
    REMOTE_DEVICE_CONSOLE_PORT: '0',
  };
  delete env.REMOTE_DEVICE_PROJECT;
  delete env.REMOTE_DEVICE_WORKSPACE;
  return { cli: join(project, 'scripts', 'console.mjs'), project, configFile, env };
}

function send(port, token, path, method = 'GET', body = {}) {
  return new Promise((resolveResponse, reject) => {
    const req = request({ hostname: '127.0.0.1', port, path, method, headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      'x-console-request': 'desktop-commander-sandbox',
      origin: `http://127.0.0.1:${port}`,
      ...(method === 'POST' ? { 'content-type': 'application/json' } : {}),
    } }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.once('error', reject);
      res.once('end', () => {
        try { resolveResponse({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString()) }); }
        catch (error) { reject(error); }
      });
    });
    req.once('error', reject);
    req.setTimeout(5_000, () => req.destroy(new Error(`Console did not respond to ${method} ${path}.`)));
    req.end(method === 'POST' ? JSON.stringify(body) : undefined);
  });
}

function waitForConsole(child) {
  return new Promise((resolveStart, reject) => {
    let output = '';
    const timeout = setTimeout(() => reject(new Error(`Console did not start: ${output}`)), 10_000);
    child.stdout.on('data', (chunk) => {
      output += chunk;
      const match = output.match(/http:\/\/127\.0\.0\.1:(\d+)\/#session=([A-Za-z0-9_-]+)/);
      if (match) { clearTimeout(timeout); resolveStart({ port: Number(match[1]), token: match[2] }); }
    });
    child.stderr.on('data', (chunk) => { output += chunk; });
    child.once('error', (error) => { clearTimeout(timeout); reject(error); });
    child.once('exit', (code) => { clearTimeout(timeout); reject(new Error(`Console exited ${code}: ${output}`)); });
  });
}

async function closeConsole(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const closed = new Promise((resolveClose) => child.once('close', resolveClose));
  child.kill('SIGTERM');
  await closed;
}

async function waitForDeviceState(port, token, state) {
  const deadline = Date.now() + 3_000;
  let result;
  do {
    result = await send(port, token, '/api/status');
    if (result.status !== 200 || result.body.status.state === state) return result;
    await new Promise((resolveWait) => setTimeout(resolveWait, 20));
  } while (Date.now() < deadline);
  assert.fail(`Device did not reach ${state}: ${JSON.stringify(result)}`);
}

test('unsaved explicit workspace is stable while real external edits are detected', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'rds-unsaved-profile-'));
  let child;
  try {
    const { cli, project, configFile, env } = await prepareProject(temp);
    await mkdir(join(project, 'sandbox-workspace', 'qa-trial'), { recursive: true });
    const profiles = {
      version: 1, activeWorkspace: 'default', deviceProject: 'default-project',
      workspaces: { default: { label: 'default', directory: join(project, 'sandbox-workspace', 'default', 'work'), readOnly: false, mounts: [] } },
    };
    await writeFile(configFile, JSON.stringify(profiles));
    child = spawn(process.execPath, [cli, 'dashboard', '--no-open', '--project', 'trial', '--workspace', 'qa-trial'], { cwd: project, env, stdio: ['ignore', 'pipe', 'pipe'] });
    const { port, token } = await waitForConsole(child);

    const first = await send(port, token, '/api/workspaces');
    assert.equal(first.status, 200);
    assert.equal(first.body.workspaces.find((item) => item.selected).workspace, 'qa-trial');
    const action = await send(port, token, '/api/mount-reset', 'POST');
    assert.equal(action.status, 200);
    assert.deepEqual(Object.keys(JSON.parse(await readFile(configFile, 'utf8')).workspaces), ['default']);

    profiles.workspaces.default.label = 'changed elsewhere';
    await writeFile(configFile, JSON.stringify(profiles));
    const stale = await send(port, token, '/api/mount-reset', 'POST');
    assert.equal(stale.status, 409);
    const refreshed = await send(port, token, '/api/workspaces');
    assert.equal(refreshed.status, 200);
    assert.equal(refreshed.body.workspaces.find((item) => item.selected).workspace, 'qa-trial');
    assert.equal(refreshed.body.workspaces.find((item) => item.workspace === 'default').label, 'changed elsewhere');

    profiles.workspaces['qa-trial'] = {
      label: 'Saved trial', directory: join(project, 'sandbox-workspace', 'qa-trial'), readOnly: false, mounts: [],
    };
    await writeFile(configFile, JSON.stringify(profiles));
    const saved = await send(port, token, '/api/workspaces');
    assert.equal(saved.status, 200);
    assert.equal(saved.body.workspaces.find((item) => item.selected).label, 'Saved trial');

    delete profiles.workspaces['qa-trial'];
    profiles.deletedWorkspaces = ['qa-trial'];
    await writeFile(configFile, JSON.stringify(profiles));
    const deleted = await send(port, token, '/api/workspaces');
    assert.equal(deleted.status, 503);
    assert.match(deleted.body.error, /工作区已被另一控制进程删除/);
  } finally {
    await closeConsole(child);
    await rm(temp, { recursive: true, force: true });
  }
});

test('an attached explicit project can be stopped after its saved workspace is removed', {
  skip: process.platform === 'win32' ? 'the synthetic Docker executable requires a POSIX shell' : false,
}, async (t) => {
  for (const client of ['web', 'CLI']) {
    await t.test(client, async () => {
      const temp = await mkdtemp(join(tmpdir(), 'rds-stop-deleted-attached-'));
      let child;
      try {
        const { cli, project, configFile, env } = await prepareProject(temp);
        const bin = join(temp, 'bin');
        const callLog = join(temp, 'docker-calls.log');
        const workspace = 'qa-trial';
        const projectName = 'explicit-trial';
        await mkdir(bin);
        await writeFile(join(bin, 'docker'), `#!/bin/sh
printf '%s\\n' "$*" >> "$RDS_STOP_CALLS"
case "$*" in
  *'ps --all'*)
    if [ -f "$RDS_STOP_DOCKER_STATE" ]; then
      printf '[{"Service":"remote-device","State":"running"}]\\n'
    else
      printf '[]\\n'
    fi ;;
  *'image inspect'*) printf 'sha256:synthetic\\n' ;;
  *'up --no-build'*)
    : > "$RDS_STOP_DOCKER_STATE"
    exec "$RDS_STOP_NODE" -e 'setInterval(() => {}, 1000)' ;;
  *'stop --timeout 15'*) rm "$RDS_STOP_DOCKER_STATE" ;;
esac
`, { mode: 0o700 });
        const trialFolder = join(project, 'sandbox-workspace', workspace);
        await mkdir(trialFolder, { recursive: true });
        await chmod(trialFolder, 0o770);
        const profiles = {
          version: 1, activeWorkspace: 'default', deviceProject: 'default-project', deletedWorkspaces: [],
          workspaces: {
            default: { label: 'default', directory: join(project, 'sandbox-workspace', 'default', 'work'), readOnly: false, mounts: [] },
            [workspace]: { label: 'trial', directory: trialFolder, readOnly: false, mounts: [] },
          },
        };
        await writeFile(configFile, JSON.stringify(profiles));
        Object.assign(env, {
          PATH: `${bin}${delimiter}${env.PATH || ''}`,
          RDS_STOP_CALLS: callLog,
          RDS_STOP_DOCKER_STATE: join(temp, 'docker-running'),
          RDS_STOP_NODE: process.execPath,
        });
        const target = ['--project', projectName, '--workspace', workspace];
        child = spawn(process.execPath, [cli, 'dashboard', '--no-open', ...target], {
          cwd: project, env, stdio: ['ignore', 'pipe', 'pipe'],
        });
        const { port, token } = await waitForConsole(child);
        const started = await send(port, token, '/api/start', 'POST');
        assert.equal(started.status, 202, JSON.stringify(started.body));
        const running = await waitForDeviceState(port, token, 'running');
        assert.equal(running.status, 200);
        assert.equal(running.body.status.project, projectName);
        assert.ok(!running.body.workspaceError);

        delete profiles.workspaces[workspace];
        profiles.deletedWorkspaces = [workspace];
        await writeFile(configFile, JSON.stringify(profiles));

        const stale = await send(port, token, '/api/status');
        assert.equal(stale.status, 200, JSON.stringify(stale.body));
        assert.equal(stale.body.status.state, 'running');
        assert.equal(stale.body.status.project, projectName);
        assert.match(stale.body.workspaceError, /请用现有工作区重新打开控制台/);
        const mountApply = await send(port, token, '/api/mount-apply', 'POST');
        assert.equal(mountApply.status, 503);
        assert.match(mountApply.body.error, /当前工作区已被另一控制进程删除/);
        const unauthorized = await send(port, null, '/api/stop', 'POST');
        assert.equal(unauthorized.status, 403);
        for (const [path, body] of [['/api/stop', { project: 'another-project' }], ['/api/stop?project=another-project', {}]]) {
          const invalid = await send(port, token, path, 'POST', body);
          assert.ok(invalid.status >= 400 && invalid.status < 500, JSON.stringify(invalid.body));
        }
        assert.doesNotMatch(await readFile(callLog, 'utf8'), /stop --timeout/);

        if (client === 'web') {
          const stop = await send(port, token, '/api/stop', 'POST');
          assert.equal(stop.status, 202, JSON.stringify(stop.body));
        } else {
          const stop = await runFile(process.execPath, [cli, 'stop', ...target], { cwd: project, env, timeout: 10_000 });
          assert.match(stop.stdout, /The running controller is stopping the device/);
        }

        const stopped = await waitForDeviceState(port, token, 'stopped');
        assert.equal(stopped.status, 200, JSON.stringify(stopped.body));
        assert.equal(stopped.body.status.project, projectName);
        assert.match(stopped.body.workspaceError, /工作区/);
        const calls = await readFile(callLog, 'utf8');
        assert.match(calls, /-p explicit-trial .*up --no-build/);
        const stopCalls = calls.split('\n').filter((line) => line.includes('stop --timeout 15'));
        assert.equal(stopCalls.length, 1);
        assert.match(stopCalls[0], /-p explicit-trial .*stop --timeout 15/);
        assert.deepEqual(JSON.parse(await readFile(configFile, 'utf8')), profiles);
      } finally {
        await closeConsole(child);
        await rm(temp, { recursive: true, force: true });
      }
    });
  }
});

test('explicit --workspace naming a previously deleted workspace is rejected at startup', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'rds-deleted-explicit-'));
  try {
    const { cli, project, configFile, env } = await prepareProject(temp);
    await writeFile(configFile, JSON.stringify({
      version: 1,
      activeWorkspace: 'default',
      deviceProject: 'default-project',
      workspaces: {
        default: { label: 'default', directory: join(project, 'sandbox-workspace', 'default', 'work'), readOnly: false, mounts: [] },
      },
      deletedWorkspaces: ['removed-trial'],
    }));
    const result = spawnSync(process.execPath, [
      cli, 'dashboard', '--no-open', '--workspace', 'removed-trial',
    ], { cwd: project, env, encoding: 'utf8', timeout: 10_000 });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /removed-trial.*deleted/i);

    const stopWithoutProject = spawnSync(process.execPath, [
      cli, 'stop', '--workspace', 'removed-trial',
    ], { cwd: project, env, encoding: 'utf8', timeout: 10_000 });
    assert.equal(stopWithoutProject.status, 2);
    assert.match(stopWithoutProject.stderr, /removed-trial.*deleted/i);

    if (process.platform !== 'win32') {
      const bin = join(temp, 'bin');
      const callLog = join(temp, 'docker-calls.log');
      await mkdir(bin);
      const mockDocker = join(bin, 'docker');
      await writeFile(mockDocker, `#!/bin/sh\nprintf '%s\\n' "$*" >> "$RDS_STOP_CALLS"\nexit 0\n`, { mode: 0o700 });
      await chmod(mockDocker, 0o700);
      const stopResult = spawnSync(process.execPath, [
        cli, 'stop', '--project', 'explicit-trial', '--workspace', 'removed-trial',
      ], {
        cwd: project,
        env: { ...env, PATH: `${bin}${delimiter}${env.PATH || ''}`, RDS_STOP_CALLS: callLog },
        encoding: 'utf8',
        timeout: 10_000,
      });
      assert.equal(stopResult.status, 0, stopResult.stderr);
      const calls = await readFile(callLog, 'utf8');
      assert.match(calls, /-p explicit-trial .*stop --timeout 15/);
      assert.deepEqual(Object.keys(JSON.parse(await readFile(configFile, 'utf8')).workspaces), ['default']);
    }
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
