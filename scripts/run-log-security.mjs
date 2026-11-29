import { isSupportedAuthorizationUrl } from '../web/authorization-url.mjs';

const AUTHORIZATION_URL_PATTERN = /https:\/\/mcp\.desktopcommander\.app\/(?:device\/verify|verify-device)\?[^\s<>"']+/i;

export function extractAuthorizationUrl(value) {
  const match = String(value).match(AUTHORIZATION_URL_PATTERN);
  if (!match) return null;
  try {
    const url = new URL(match[0].replace(/[),.;]+$/, ''));
    if (!isSupportedAuthorizationUrl(url)) return null;
    return url.toString();
  } catch {
    return null;
  }
}

// Only device-authentication status lines affect the live prompt. Tool results
// may contain links or status-like text and remain intact in the run log.
export function advanceAuthorizationState(job, value, now = Date.now()) {
  let line = String(value)
    .replace(/^[a-zA-Z0-9_.-]+\s+\|\s*/, '')
    .replace(/^\[\d{2}:\d{2}:\d{2}\]\s*/, '')
    .trim();
  if (/^✅\s*Device verified$/.test(line) || /^✅\s*Device ready(?::|\s*\(device\s+[^)]+\))$/.test(line)) {
    job.authorizationUrl = null;
    job.authorizationExpiresAt = null;
    job.awaitingAuthorizationUrl = false;
    return;
  }
  if (/^(?:1\.\s*)?Verify this device in your browser:$/.test(line)) {
    job.awaitingAuthorizationUrl = true;
    return;
  }
  const inline = /^Verify this device:\s*(https:\/\/\S+)$/i.exec(line);
  const candidate = inline?.[1] || (job.awaitingAuthorizationUrl && /^https:\/\/\S+$/.test(line) ? line : null);
  if (candidate) {
    const url = extractAuthorizationUrl(candidate);
    if (url) {
      if (url !== job.authorizationUrl) {
        job.authorizationVersion = (job.authorizationVersion || 0) + 1;
        job.authorizationDismissed = false;
        job.authorizationExpiresAt = null;
      }
      job.authorizationUrl = url;
    }
    job.awaitingAuthorizationUrl = false;
    return;
  }
  const lifetime = /^Code expires in (\d+) minutes\.$/.exec(line);
  if (lifetime && job.authorizationUrl) {
    const minutes = Number(lifetime[1]);
    if (Number.isSafeInteger(minutes)) {
      // Upstream prints Math.floor(expires_in / 60), so "0 minutes" still leaves
      // up to 59 seconds; keep a 1-minute window instead of expiring immediately.
      job.authorizationExpiresAt = now + (minutes === 0 ? 1 : minutes) * 60_000;
    }
  }
}

export function expireAuthorizationState(job, now = Date.now()) {
  if (job.authorizationExpiresAt !== null && job.authorizationExpiresAt !== undefined && now >= job.authorizationExpiresAt) {
    job.authorizationUrl = null;
    job.authorizationExpiresAt = null;
    job.awaitingAuthorizationUrl = false;
  }
}
