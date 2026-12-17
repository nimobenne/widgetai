import { createHash } from 'node:crypto';

const WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILURES = 5;
const failures = new Map<string, number[]>();

function keyFor(ip: string) {
  return createHash('sha256').update(ip).digest('hex');
}

export function isAdminLoginLimited(ip: string, now = Date.now()): boolean {
  const cutoff = now - WINDOW_MS;
  // shortcut: per-instance cap resets on cold start; move to DB if attacked.
  for (const [key, attempts] of failures) {
    const recent = attempts.filter(time => time > cutoff);
    if (recent.length) failures.set(key, recent);
    else failures.delete(key);
  }
  return (failures.get(keyFor(ip))?.length ?? 0) >= MAX_FAILURES;
}

export function recordAdminLoginFailure(ip: string, now = Date.now()) {
  const key = keyFor(ip);
  const recent = (failures.get(key) ?? []).filter(time => time > now - WINDOW_MS);
  recent.push(now);
  failures.set(key, recent);
}
