import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';
import OpenAI from 'openai';
import { NextRequest } from 'next/server';
import { createHandoffHandler, sendTelegram } from '../lib/handoff';
import { MemoryStore } from '../lib/store';
import { signWidgetToken } from '../lib/widgetToken';
import { GET as config } from '../app/api/widget/config/route';

beforeEach(() => {
  process.env.WIDGET_SIGNING_SECRET = 'test-signing-secret';
  process.env.IP_SALT = 'test-ip-salt';
  process.env.TELEGRAM_BOT_TOKEN = 'test-bot';
  process.env.TELEGRAM_CHAT_ID = 'test-chat';
  delete process.env.DATABASE_URL;
});

const payload = { siteId: 'widgetai', sessionId: 'test-session', email: 'visitor@example.com', name: '', message: 'A public project question?', consent: true };
function request(body: unknown = payload, headers: Record<string, string> = {}) {
  return new NextRequest('http://localhost/api/widget/handoff', {
    method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body),
    headers: { origin: 'http://localhost', 'x-widget-token': signWidgetToken({ siteId: 'widgetai', host: 'localhost' }), ...headers }
  });
}

test('handoff rejects consent, email, lengths and empty messages before reserving or notifying', async () => {
  const store = new MemoryStore();
  const handler = createHandoffHandler({ getStore: () => store, sendTelegram: async () => { assert.fail('must not notify'); } });
  for (const invalid of [
    { consent: false }, { consent: 'true' }, { email: 'invalid' }, { email: 'x'.repeat(243) + '@example.com' },
    { name: 'x'.repeat(101) }, { message: '' }, { message: '\u0000\n' }, { message: 'x'.repeat(1001) }, { sessionId: '' }
  ]) assert.equal((await handler(request({ ...payload, ...invalid }))).status, 400);
  assert.equal((await handler(request('not JSON'))).status, 400);
  assert.equal((await handler(request('x'.repeat(8193)))).status, 413);
  assert.equal((await store.readStats()).counters.length, 0);
});

test('handoff checks domain, token, site, availability and salt; fails closed on DB errors', async () => {
  const handler = createHandoffHandler({ getStore: () => { assert.fail('must not access DB'); }, sendTelegram: async () => { assert.fail('must not notify'); } });
  assert.equal((await handler(request(payload, { origin: 'https://evil.example' }))).status, 403);
  assert.equal((await handler(request(payload, { 'x-widget-token': 'forged' }))).status, 401);
  assert.equal((await handler(request({ ...payload, siteId: 'missing' }))).status, 404);
  delete process.env.TELEGRAM_CHAT_ID;
  assert.equal((await handler(request())).status, 503);
  const disabled = await config(new NextRequest('http://localhost/api/widget/config?siteId=widgetai'));
  assert.equal((await disabled.json()).handoff, false);
  process.env.TELEGRAM_CHAT_ID = 'test-chat';
  assert.equal((await (await config(new NextRequest('http://localhost/api/widget/config?siteId=widgetai'))).json()).handoff, true);
  const offline = createHandoffHandler({ getStore: () => { throw Error('private DB failure'); }, sendTelegram: async () => { assert.fail('must not notify'); } });
  assert.equal((await offline(request())).status, 503);
  delete process.env.IP_SALT;
  assert.equal((await handler(request())).status, 503);
});

test('successful handoff strips controls, sends origin only, never calls OpenAI or stores personal fields', async t => {
  process.env.CHAT_ENABLED = 'false';
  t.mock.method(OpenAI.Chat.Completions.prototype, 'create', async () => { assert.fail('handoff must never call OpenAI'); });
  const store = new MemoryStore();
  let calls = 0;
  const handler = createHandoffHandler({ getStore: () => store, sendTelegram: async text => {
    calls++;
    assert.equal(text, 'WidgetAI handoff · widgetai\nName: Test visitor\nEmail: visitor@example.com\nQuestion: A project question?\nPage: http://localhost');
    assert.equal((await store.readStats()).handoffsAll, 0);
    assert.equal((await store.readStats()).counters.filter(row => row.key.startsWith('handoff:')).length, 2);
  } });
  assert.equal((await handler(request({ ...payload, name: 'Test\u0000 visitor', message: 'A project\n question?', pageUrl: 'https://evil.example/private' }))).status, 200);
  assert.equal(calls, 1);
  assert.equal((await store.readStats()).handoffsAll, 1);
  assert.equal(store.questions.length, 0);
  assert.doesNotMatch(JSON.stringify(await store.readStats()), /visitor|example.com|project question/);
});

test('handoff caps prevent notification; failed Telegram deliveries release reservations and never count', async () => {
  const store = new MemoryStore();
  let sends = 0;
  let fail = true;
  const handler = createHandoffHandler({ getStore: () => store, sendTelegram: async () => { sends++; if (fail) throw Error('private upstream body'); } });
  for (let i = 0; i < 4; i++) assert.equal((await handler(request())).status, 502);
  assert.equal((await store.readStats()).handoffsAll, 0);
  fail = false;
  for (let i = 0; i < 3; i++) assert.equal((await handler(request())).status, 200);
  assert.equal((await handler(request())).status, 429);
  assert.equal(sends, 7);
  assert.equal((await store.readStats()).handoffsAll, 3);
});

test('site cap blocks the twenty-first handoff from distinct IPs', async () => {
  const store = new MemoryStore();
  let sends = 0;
  const handler = createHandoffHandler({ getStore: () => store, sendTelegram: async () => { sends++; } });
  for (let i = 1; i <= 21; i++) {
    assert.equal((await handler(request(payload, { 'x-vercel-forwarded-for': `192.0.2.${i}` }))).status, i <= 20 ? 200 : 429);
  }
  assert.equal(sends, 20);
  assert.equal((await store.readStats()).handoffsAll, 20);
});

test('Telegram uses plain text, checks API success, never logs upstream bodies and aborts after five seconds', async t => {
  let signal: AbortSignal | undefined;
  const logs: unknown[] = [];
  t.mock.method(console, 'error', (...args: unknown[]) => logs.push(args));
  const fetcher = t.mock.method(globalThis, 'fetch', async (_url: string | URL | Request, options?: RequestInit) => {
    assert.match(String(_url), /^https:\/\/api.telegram.org\/bot.+\/sendMessage$/);
    assert.equal(options?.redirect, 'error');
    assert.deepEqual(JSON.parse(String(options?.body)), { chat_id: 'test-chat', text: 'test message' });
    signal = options?.signal as AbortSignal;
    return Response.json({ ok: false, description: 'private body' });
  });
  await assert.rejects(sendTelegram('test message'));
  assert.deepEqual(logs, []);
  assert.ok(signal);
  fetcher.mock.mockImplementation(async (_url: string | URL | Request, options?: RequestInit) => {
    signal = options?.signal as AbortSignal;
    return new Promise<Response>(() => {});
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = assert.rejects(sendTelegram('test message'));
  t.mock.timers.tick(5000);
  await pending;
  assert.equal(signal!.aborted, true);
});
