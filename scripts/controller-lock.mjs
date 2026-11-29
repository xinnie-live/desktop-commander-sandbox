// Single-controller lock directory per project and loopback stop helper.
import { randomBytes } from 'node:crypto';
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { dirname, join } from 'node:path';

const CONTROLLER_URL_PATTERN = /^http:\/\/127\.0\.0\.1:\d+\/#session=[A-Za-z0-9_-]+$/;

export function createControllerLock(controllerDirectory) {
  let ownsControllerDirectory = false;

  async function acquireController() {
    await mkdir(dirname(controllerDirectory), { recursive: true, mode: 0o700 });
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try {
        await mkdir(controllerDirectory, { mode: 0o700 });
        ownsControllerDirectory = true;
        await writeFile(join(controllerDirectory, 'owner.json'), JSON.stringify({ pid: process.pid }), { flag: 'wx', mode: 0o600 });
        return null;
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
      }
      let owner;
      try { owner = JSON.parse(await readFile(join(controllerDirectory, 'owner.json'), 'utf8')); } catch {}
      if (Number.isSafeInteger(owner?.pid) && owner.pid > 0) {
        try {
          process.kill(owner.pid, 0);
          if (typeof owner.url === 'string' && CONTROLLER_URL_PATTERN.test(owner.url)) return owner.url;
        } catch (error) {
          if (error.code !== 'ESRCH') throw error;
          const stale = `${controllerDirectory}.stale-${process.pid}-${randomBytes(4).toString('hex')}`;
          try { await rename(controllerDirectory, stale); await rm(stale, { recursive: true, force: true }); } catch (moveError) { if (moveError.code !== 'ENOENT') throw moveError; }
        }
      } else {
        const details = await lstat(controllerDirectory).catch(() => null);
        if (details && Date.now() - details.mtimeMs > 1500) {
          const stale = `${controllerDirectory}.stale-${process.pid}-${randomBytes(4).toString('hex')}`;
          try { await rename(controllerDirectory, stale); await rm(stale, { recursive: true, force: true }); } catch (moveError) { if (moveError.code !== 'ENOENT') throw moveError; }
        }
      }
      await new Promise((resolveWait) => setTimeout(resolveWait, 100));
    }
    throw new Error('Another controller is starting or its ownership cannot be verified. Retry shortly.');
  }

  async function writeOwnerUrl(url) {
    await writeFile(join(controllerDirectory, 'owner.json'), JSON.stringify({ pid: process.pid, url }), { mode: 0o600 });
  }

  async function releaseController() {
    if (!ownsControllerDirectory) return;
    ownsControllerDirectory = false;
    await rm(controllerDirectory, { recursive: true, force: true });
  }

  async function activeControllerUrl() {
    let owner;
    try { owner = JSON.parse(await readFile(join(controllerDirectory, 'owner.json'), 'utf8')); } catch { return null; }
    if (!Number.isSafeInteger(owner.pid) || owner.pid <= 0
      || typeof owner.url !== 'string'
      || !CONTROLLER_URL_PATTERN.test(owner.url)) return null;
    try { process.kill(owner.pid, 0); } catch { return null; }
    return owner.url;
  }

  return {
    acquireController,
    writeOwnerUrl,
    releaseController,
    activeControllerUrl,
    isOwner: () => ownsControllerDirectory,
  };
}

export async function stopThroughController(url) {
  const target = new URL(url);
  const token = target.hash.slice('#session='.length);
  const origin = target.origin;
  const body = '{}';
  const response = await new Promise((resolveResponse, rejectResponse) => {
    const req = httpRequest(`${origin}/api/stop`, {
      method: 'POST', timeout: 30_000,
      headers: { Host: target.host, Origin: origin, Authorization: `Bearer ${token}`, 'X-Console-Request': 'desktop-commander-sandbox', 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
    }, (res) => {
      let output = '';
      res.on('data', (chunk) => { output += chunk.toString('utf8'); });
      res.once('end', () => resolveResponse({ status: res.statusCode, output }));
    });
    req.once('error', rejectResponse);
    req.once('timeout', () => req.destroy(new Error('The running controller did not answer the stop request.')));
    req.end(body);
  });
  if (response.status !== 202) throw new Error(`The running controller did not stop the device (${response.status}).`);
  console.log('The running controller is stopping the device.');
}
