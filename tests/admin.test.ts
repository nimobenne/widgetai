import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';
import { NextRequest } from 'next/server';
import { credentialsOk, newAdminSession, verifyAdminSession } from '../lib/adminAuth';
import { createSummaryHandler, mostAsked } from '../lib/adminStats';
import { MemoryStore } from '../lib/store';
import { createRequire } from 'node:module';
import { login, logout } from '../app/admin/actions';
import { isAdminLoginLimited, recordAdminLoginFailure } from '../lib/adminLoginLimit';

const require = createRequire(import.meta.url);

beforeEach(() => {
  process.env.ADMIN_USER = 'test-admin';
  process.env.ADMIN_PASS = 'test-password';
  process.env.WIDGET_SIGNING_SECRET = 'test-signing-secret';
  delete process.env.HUB_STATS_KEY;
});

test('admin sessions are signed, expire, bind to credentials, and never contain the password', () => {
  assert.equal(credentialsOk('test-admin', 'test-password'), true);
  assert.equal(credentialsOk('test-admin', 'wrong'), false);
  assert.equal(credentialsOk('wrong', 'test-password'), false);
  assert.equal(verifyAdminSession(undefined), false);
  const session = newAdminSession();
  assert.doesNotMatch(session.value, /test-password|test-admin/);
  assert.equal(verifyAdminSession(session.value), true);
  assert.equal(verifyAdminSession(`${session.value}x`), false);
  assert.equal(verifyAdminSession(`${session.value}.extra`), false);
  assert.equal(verifyAdminSession(session.value, Date.now() + 13 * 3600000), false);
  process.env.ADMIN_PASS = 'replacement-test-password';
  assert.equal(verifyAdminSession(session.value), false);
  delete process.env.ADMIN_USER;
  assert.equal(credentialsOk('', 'replacement-test-password'), false);
  assert.equal(verifyAdminSession(session.value), false);
});

test('admin login limit blocks after five failures in a rolling 15-minute window', () => {
  const base = Date.now();
  const ip = `admin-limit-test-${base}`;
  assert.equal(isAdminLoginLimited(ip, base), false);
  for (let i = 0; i < 5; i++) recordAdminLoginFailure(ip, base + i);
  assert.equal(isAdminLoginLimited(ip, base + 5), true);
  assert.equal(isAdminLoginLimited(ip, base + 15 * 60 * 1000 - 1), true);
  assert.equal(isAdminLoginLimited(ip, base + 15 * 60 * 1000 + 4), false);
});

test('summary rejects missing/short configuration and incorrect keys without touching the DB', async () => {
  const handler = createSummaryHandler({ getStore: () => { assert.fail('must not read DB'); } });
  const req = (key?: string) => new NextRequest('http://localhost/api/admin/summary', { headers: key ? { authorization: `Bearer ${key}` } : {} });
  assert.equal((await handler(req())).status, 503);
  process.env.HUB_STATS_KEY = 'short';
  assert.equal((await handler(req('short'))).status, 503);
  process.env.HUB_STATS_KEY = 'test-hub-key-at-least-24-characters';
  const method = await handler(new NextRequest('http://localhost/api/admin/summary', { method: 'POST' }));
  assert.equal(method.status, 405);
  assert.equal(method.headers.get('allow'), 'GET');
  for (const key of [undefined, 'wrong', 'x'.repeat(35)]) {
    const response = await handler(req(key));
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { ok: false });
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('x-robots-tag'), 'noindex');
  }
});

test('summary returns counts only, 90 UTC days, independent 7/30-day totals and one-decimal conversion', async () => {
  let now = new Date('2026-02-01T00:00:00Z');
  const store = new MemoryStore(() => now);
  await store.logQuestion('widgetai', 'Old question', false);
  await store.countHandoff('widgetai');
  now = new Date('2026-03-02T23:59:59Z');
  await store.logQuestion('widgetai', 'Question one', true);
  await store.logQuestion('nimo', 'Question two', false);
  await store.logQuestion('nimo', 'Question three', true);
  await store.countHandoff('nimo');
  process.env.HUB_STATS_KEY = 'test-hub-key-at-least-24-characters';
  const response = await createSummaryHandler({ getStore: () => store, clock: () => now })(new NextRequest('http://localhost/api/admin/summary', {
    headers: { authorization: `Bearer ${process.env.HUB_STATS_KEY}` }
  }));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(Object.keys(body).sort(), ['conversion', 'daily', 'generatedAt', 'goal', 'ok', 'site', 'topSource', 'visits']);
  assert.equal(body.site, 'widgetai');
  assert.equal(body.ok, true);
  assert.equal(body.generatedAt, '2026-03-02T23:59:59.000Z');
  assert.deepEqual(body.goal, { label: 'Handoffs', today: 1, week: 1, month: 2, all: 2 });
  assert.deepEqual(body.visits, { today: 3, week: 3, month: 4 });
  assert.deepEqual(body.conversion, { month: 50 });
  assert.equal(body.topSource, null);
  assert.equal(body.daily.length, 90);
  assert.deepEqual(body.daily[0], { date: '2025-12-03', visits: 0, goals: 0 });
  assert.deepEqual(body.daily.at(-1), { date: '2026-03-02', visits: 3, goals: 1 });
  assert.doesNotMatch(JSON.stringify(body), /Question|site_id|email/);
  now = new Date('2026-03-03T00:00:00Z');
  const next = await createSummaryHandler({ getStore: () => store, clock: () => now })(new NextRequest('http://localhost/api/admin/summary', { headers: { authorization: `Bearer ${process.env.HUB_STATS_KEY}` } }));
  const nextBody = await next.json();
  assert.equal(nextBody.goal.month, 1);
  assert.equal(nextBody.conversion.month, 33.3);
});

test('most asked joins the same question and puts unanswered ones first', () => {
  const row = (question: string, answered: boolean, day: number) => ({ site_id: 'nimo', question, answered, created_at: new Date(Date.UTC(2026, 0, day)) });
  const list = mostAsked([row('What do you sell?', true, 5), row('what do  you sell', true, 4), row('Do you travel?', false, 3), row('WHAT DO YOU SELL?!', true, 2), row('Where?', true, 1)]);
  assert.deepEqual(list.map(({ question, times, unanswered }) => [question, times, unanswered]), [['Do you travel?', 1, 1], ['What do you sell?', 3, 0], ['Where?', 1, 0]]);
  assert.equal(list[1].last.getUTCDate(), 5);
});

test('summary returns zero conversion without questions and fails closed on DB errors', async () => {
  process.env.HUB_STATS_KEY = 'test-hub-key-at-least-24-characters';
  const req = () => new NextRequest('http://localhost/api/admin/summary', { headers: { authorization: `Bearer ${process.env.HUB_STATS_KEY}` } });
  const empty = await createSummaryHandler({ getStore: () => new MemoryStore() })(req());
  assert.equal((await empty.json()).conversion.month, 0);
  const response = await createSummaryHandler({ getStore: () => { throw Error('private DB body'); } })(req());
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { ok: false });
});

test('/admin shows login without a cookie and excludes itself from indexing', async t => {
  const nextHeaders = require('next/headers') as typeof import('next/headers');
  t.mock.method(nextHeaders, 'cookies', async () => ({ get: () => undefined }) as any);
  require.extensions['.css'] = () => {};
  const { default: AdminPage, metadata } = await import('../app/admin/page');
  const page = await AdminPage({ searchParams: Promise.resolve({}) });
  const nodes: any[] = [];
  function walk(node: any) {
    if (!node || typeof node !== 'object') return;
    nodes.push(node);
    const children = node.props?.children;
    (Array.isArray(children) ? children.flat() : [children]).forEach(walk);
  }
  walk(page);
  assert.ok(nodes.some(node => node.type === 'input' && node.props.name === 'user'));
  assert.ok(nodes.some(node => node.type === 'input' && node.props.type === 'password'));
  assert.ok(!nodes.some(node => node.type === 'table'));
  assert.deepEqual(metadata.robots, { index: false, follow: false });
});

test('wrong admin credentials wait 1.5 seconds; login sets a private cookie and Lock clears it', async t => {
  const waits: number[] = [];
  const timers = require('node:timers/promises') as typeof import('node:timers/promises');
  t.mock.method(timers, 'setTimeout', async (ms: number) => { waits.push(ms); });
  const nextHeaders = require('next/headers') as typeof import('next/headers');
  const written: any[][] = [];
  const deleted: any[] = [];
  t.mock.method(nextHeaders, 'headers', async () => new Headers({ 'x-forwarded-for': 'admin-action-test-ip' }));
  t.mock.method(nextHeaders, 'cookies', async () => ({ set: (...args: any[]) => written.push(args), delete: (value: any) => deleted.push(value) }) as any);
  const form = new FormData();
  form.set('user', 'test-admin');
  form.set('pass', 'wrong');
  const redirected = (error: any) => String(error.digest).startsWith('NEXT_REDIRECT;');
  await assert.rejects(login(form), redirected);
  assert.deepEqual(waits, [1500]);
  assert.equal(written.length, 0);
  form.set('pass', 'test-password');
  await assert.rejects(login(form), redirected);
  assert.equal(verifyAdminSession(written[0][1]), true);
  assert.deepEqual(written[0][2], { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'strict', path: '/admin', maxAge: 43200 });
  await assert.rejects(logout(), redirected);
  assert.deepEqual(deleted, [{ name: 'widgetai_admin', path: '/admin' }]);
});
