import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { cookies } from 'next/headers';

export const ADMIN_COOKIE = 'widgetai_admin';
const SESSION_SECONDS = 12 * 60 * 60;

function configured() {
  return !!(process.env.ADMIN_USER && process.env.ADMIN_PASS && process.env.WIDGET_SIGNING_SECRET?.trim());
}

function same(a: string, b: string) {
  const hash = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(hash(a), hash(b));
}

export function credentialsOk(user: string, pass: string): boolean {
  if (!configured()) return false;
  const userOk = same(user, process.env.ADMIN_USER!);
  const passOk = same(pass, process.env.ADMIN_PASS!);
  return userOk && passOk;
}

// A distinct signing context binds sessions to the current credentials without putting them in cookies.
function sign(exp: string) {
  return createHmac('sha256', process.env.WIDGET_SIGNING_SECRET!.trim())
    .update(JSON.stringify(['widgetai-admin', process.env.ADMIN_USER, process.env.ADMIN_PASS, exp])).digest('hex');
}

export function newAdminSession() {
  if (!configured()) throw new Error('Admin unavailable');
  const exp = String(Math.floor(Date.now() / 1000) + SESSION_SECONDS);
  return { value: `${exp}.${sign(exp)}`, maxAge: SESSION_SECONDS };
}

export function verifyAdminSession(value: string | undefined, now = Date.now()): boolean {
  if (!configured() || !value) return false;
  const parts = value.split('.');
  if (parts.length !== 2) return false;
  const [exp, signature] = parts;
  if (!/^\d+$/.test(exp) || !Number.isSafeInteger(Number(exp)) || Number(exp) <= now / 1000 || Number(exp) > now / 1000 + SESSION_SECONDS + 60) return false;
  return same(signature, sign(exp));
}

export async function isAdmin(): Promise<boolean> {
  return verifyAdminSession((await cookies()).get(ADMIN_COOKIE)?.value);
}
