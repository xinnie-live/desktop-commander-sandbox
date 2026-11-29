import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmod, cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const source = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function send(port, token, path, method = 'GET') {
  return new Promise((resolveResponse, reject) => {
    const req = request({ hostname: '127.0.0.1', port, path, method, headers: {
      authorization: `Bearer ${token}`,
      'x-console-request': 'desktop-commander-sandbox',
      origin: `http://127.0.0.1:${port}`,
      ...(method === 'POST' ? { 'content-type': 'application/json' } : {}),
    } }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolveResponse({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString()) }));
    });
    req.on('error', reject);
    req.end(method === 'POST' ? '{}' : undefined);
  });
}

test('unsaved explicit workspace is stable while real external edits are detected', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'rds-unsaved-profile-'));
  const project = join(temp, 'project');
  const config = join(temp, 'config');
  const configFile = join(config, 'desktop-commander-sandbox', 'workspace-profiles.json');
  let child;
  try {
    await mkdir(project);
    await cp(join(source, 'scripts'), join(project, 'scripts'), { recursive: true });
    await cp(join(source, 'web'), join(project, 'web'), { recursive: true });
    await cp(join(source, 'package.json'), join(project, 'package.json'));
    await cp(join(source, 'compose.yaml'), join(project, 'compose.yaml'));
    await mkdir(join(project, 'sandbox-workspace', 'qa-trial'), { recursive: true });
    await mkdir(dirname(configFile), { recursive: true });
    const profiles = {
      version: 1, activeWorkspace: 'default', deviceProject: 'default-project',
      workspaces: { default: { label: 'default', directory: join(project, 'sandbox-workspace', 'default', 'work'), readOnly: false, mounts: [] } },
    };
    await writeFile(configFile, JSON.stringify(profiles));
    const env = { ...process.env, REMOTE_DEVICE_SANDBOX_CONFIG_HOME: config,
      REMOTE_DEVICE_SANDBOX_LOG_HOME: join(temp, 'logs'), REMOTE_DEVICE_CONSOLE_PORT: '0' };
    delete env.REMOTE_DEVICE_PROJECT;
    delete env.REMOTE_DEVICE_WORKSPACE;
    child = spawn(process.execPath, [join(project, 'scripts', 'console.mjs'), 'dashboard', '--no-open', '--project', 'trial', '--workspace', 'qa-trial'], { cwd: project, env, stdio: ['ignore', 'pipe', 'pipe'] });
    const { port, token } = await new Promise((resolveStart, reject) => {
      let output = '';
      const timeout = setTimeout(() => reject(new Error(`Console did not start: ${output}`)), 10000);
      child.stdout.on('data', (chunk) => {
        output += chunk;
        const match = output.match(/http:\/\/127\.0\.0\.1:(\d+)\/#session=([A-Za-z0-9_-]+)/);
        if (match) { clearTimeout(timeout); resolveStart({ port: Number(match[1]), token: match[2] }); }
      });
      child.stderr.on('data', (chunk) => { output += chunk; });
      child.once('exit', (code) => { clearTimeout(timeout); reject(new Error(`Console exited ${code}: ${output}`)); });
    });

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
    if (child && child.exitCode === null && child.signalCode === null) {
      const closed = new Promise((resolveClose) => child.once('close', resolveClose));
      child.kill('SIGTERM');
      await closed;
    }
    await rm(temp, { recursive: true, force: true });
  }
});

test('explicit --workspace naming a previously deleted workspace is rejected at startup', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'rds-deleted-explicit-'));
  const project = join(temp, 'project');
  const config = join(temp, 'config');
  const configFile = join(config, 'desktop-commander-sandbox', 'workspace-profiles.json');
  try {
    await mkdir(project);
    await cp(join(source, 'scripts'), join(project, 'scripts'), { recursive: true });
    await cp(join(source, 'web'), join(project, 'web'), { recursive: true });
    await cp(join(source, 'package.json'), join(project, 'package.json'));
    await cp(join(source, 'compose.yaml'), join(project, 'compose.yaml'));
    await mkdir(dirname(configFile), { recursive: true });
    await writeFile(configFile, JSON.stringify({
      version: 1,
      activeWorkspace: 'default',
      deviceProject: 'default-project',
      workspaces: {
        default: { label: 'default', directory: join(project, 'sandbox-workspace', 'default', 'work'), readOnly: false, mounts: [] },
      },
      deletedWorkspaces: ['removed-trial'],
    }));
    const env = {
      ...process.env,
      REMOTE_DEVICE_SANDBOX_CONFIG_HOME: config,
      REMOTE_DEVICE_SANDBOX_LOG_HOME: join(temp, 'logs'),
      REMOTE_DEVICE_CONSOLE_PORT: '0',
    };
    delete env.REMOTE_DEVICE_PROJECT;
    delete env.REMOTE_DEVICE_WORKSPACE;
    const result = spawnSync(process.execPath, [
      join(project, 'scripts', 'console.mjs'), 'dashboard', '--no-open', '--workspace', 'removed-trial',
    ], { cwd: project, env, encoding: 'utf8', timeout: 10_000 });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /removed-trial.*deleted/i);

    const stopWithoutProject = spawnSync(process.execPath, [
      join(project, 'scripts', 'console.mjs'), 'stop', '--workspace', 'removed-trial',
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
        join(project, 'scripts', 'console.mjs'), 'stop', '--project', 'explicit-trial', '--workspace', 'removed-trial',
      ], {
        cwd: project,
        env: { ...env, PATH: `${bin}:${process.env.PATH || ''}`, RDS_STOP_CALLS: callLog },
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
