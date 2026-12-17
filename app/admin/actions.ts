'use server';

import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { setTimeout } from 'node:timers/promises';
import { ADMIN_COOKIE, credentialsOk, newAdminSession } from '@/lib/adminAuth';
import { isAdminLoginLimited, recordAdminLoginFailure } from '@/lib/adminLoginLimit';

export async function login(form: FormData) {
  const ip = (await headers()).get('x-forwarded-for')?.split(',')[0].trim() || 'unknown';
  if (isAdminLoginLimited(ip)) redirect('/admin?error=limited');
  if (!credentialsOk(String(form.get('user') ?? ''), String(form.get('pass') ?? ''))) {
    recordAdminLoginFailure(ip);
    await setTimeout(1500);
    redirect('/admin?error=1');
  }
  const session = newAdminSession();
  (await cookies()).set(ADMIN_COOKIE, session.value, {
    httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'strict', path: '/admin', maxAge: session.maxAge
  });
  redirect('/admin');
}

export async function logout() {
  (await cookies()).delete({ name: ADMIN_COOKIE, path: '/admin' });
  redirect('/admin');
}
