import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite-pgvector';
import { LONG_RETENTION_FROM, MemoryStore, PostgresStore, getStore } from '../lib/store';
import { usageInput } from '../lib/limits';

const now = new Date('2026-01-31T12:00:00Z');
const input = (ip = 'ip', session = 'session') => ({ ipHash: ip, sessionHash: session, dailyCap: 200, monthlyCap: 3000, siteId: 'a', siteDailyCap: 200, siteMonthlyCap: 3000 });
const site = (siteId: string) => ({ siteId, dailyCap: 9, monthlyCap: 9 });

test('global caps default to 60 daily and 1200 monthly while preserving explicit overrides', t => {
  const names = ['IP_SALT', 'DAILY_MESSAGE_CAP', 'MONTHLY_MESSAGE_CAP'] as const;
  const previous = names.map(name => process.env[name]);
  t.after(() => names.forEach((name, i) => {
    if (previous[i] === undefined) delete process.env[name];
    else process.env[name] = previous[i];
  }));
  process.env.IP_SALT = 'test-salt';
  for (const value of [undefined, '']) {
    for (const name of names.slice(1)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    const limits = usageInput(new Headers(), site('widgetai'), 's');
    assert.equal(limits.dailyCap, 60);
    assert.equal(limits.monthlyCap, 1200);
  }
  process.env.DAILY_MESSAGE_CAP = '0';
  process.env.MONTHLY_MESSAGE_CAP = '7';
  const limits = usageInput(new Headers(), site('widgetai'), 's');
  assert.equal(limits.dailyCap, 0);
  assert.equal(limits.monthlyCap, 7);
});

test('IP minute cap permits five reservations under concurrency', async () => {
  const store = new MemoryStore(() => now);
  const results = await Promise.all(Array.from({ length: 30 }, (_, i) => store.reserveUsage(input('ip', String(i)))));
  assert.equal(results.filter(Boolean).length, 5);
});

test('IP UTC day cap permits thirty across minute windows, resets at midnight', async () => {
  let clock = now;
  const store = new MemoryStore(() => clock);
  for (let i = 0; i < 30; i++) {
    clock = new Date(now.getTime() + i * 60000);
    assert.equal(await store.reserveUsage(input('ip', String(i))), true);
  }
  clock = new Date(now.getTime() + 31 * 60000);
  assert.equal(await store.reserveUsage(input('ip', 'other')), false);
  clock = new Date('2026-02-01T00:00:00Z');
  assert.equal(await store.reserveUsage(input('ip', 'new')), true);
});

test('session cap permits twenty across IPs, expires after 24 hours without needing prune', async () => {
  let clock = now;
  const store = new MemoryStore(() => clock);
  for (let i = 0; i < 20; i++) assert.equal(await store.reserveUsage(input(String(i))), true);
  assert.equal(await store.reserveUsage(input('another')), false);
  clock = new Date(now.getTime() + 86400000 - 1);
  assert.equal(await store.reserveUsage(input('another')), false);
  clock = new Date(now.getTime() + 86400000);
  assert.equal(await store.reserveUsage(input('another')), true);
});

test('global daily and monthly caps apply across IPs and sessions', async () => {
  let clock = now;
  const store = new MemoryStore(() => clock);
  const reserve = (i: number) => store.reserveUsage({ ...input(String(i), String(i)), dailyCap: 2, monthlyCap: 4 });
  assert.equal(await reserve(1), true);
  assert.equal(await reserve(2), true);
  assert.equal(await reserve(3), false);
  clock = new Date('2026-02-01T00:00:00Z');
  assert.equal(await reserve(4), true);
  assert.equal(await reserve(5), true);
  clock = new Date('2026-02-02T00:00:00Z');
  assert.equal(await reserve(6), true);
  assert.equal(await reserve(7), true);
  clock = new Date('2026-02-03T00:00:00Z');
  assert.equal(await reserve(8), false);
});

test('a site at its own daily or monthly cap is refused while another site still answers, in both stores', async () => {
  const db = new PGlite({ extensions: { vector } });
  await db.exec(await readFile('db/schema.sql', 'utf8'));
  const postgres = new PostgresStore(async (text, params) => (await db.query<Record<string, unknown>>(text, params)).rows);
  for (const store of [new MemoryStore(), postgres]) {
    let n = 0;
    const reserve = (siteId: string, siteDailyCap: number, siteMonthlyCap: number) =>
      store.reserveUsage({ ...input(String(++n), String(n)), siteId, siteDailyCap, siteMonthlyCap });
    assert.deepEqual([await reserve('a', 2, 9), await reserve('a', 2, 9), await reserve('a', 2, 9)], [true, true, false]);
    assert.deepEqual([await reserve('m', 9, 1), await reserve('m', 9, 1)], [true, false]);
    assert.equal(await reserve('b', 2, 9), true);
    // Refusals hand everything back: 4 answered in total, and site a stays at exactly its cap.
    const counts = (await store.readStats()).counters;
    const count = (prefix: string) => counts.find(row => row.key.startsWith(prefix))?.count;
    assert.deepEqual([count('global:day:'), count('global:month:'), count('site:day:a:'), count('site:month:a:'), count('site:month:m:')], [4, 4, 2, 2, 1]);
  }
  await db.close();
});

test('IP uses first forwarded hop and salt; session keys contain no raw session', () => {
  process.env.IP_SALT = 'test-salt';
  const a = usageInput(new Headers({ 'x-forwarded-for': '1.2.3.4, 10.0.0.1' }), site('nimo'), 'session');
  assert.equal(a.ipHash, usageInput(new Headers({ 'x-forwarded-for': '1.2.3.4' }), site('widgetai'), 'other').ipHash);
  assert.match(a.ipHash, /^[a-f0-9]{64}$/);
  assert.match(a.sessionHash, /^[a-f0-9]{64}$/);
  delete process.env.IP_SALT;
  assert.throws(() => usageInput(new Headers(), site('nimo'), 's'));
});

test('refused requests hand the shared allowance back, so one visitor cannot use it up', async () => {
  const store = new MemoryStore(() => now);
  const reserve = (ip: string, session: string) => store.reserveUsage({ ...input(ip, session), dailyCap: 60, monthlyCap: 1200 });
  const shared = async () => (await store.readStats()).counters.filter(c => c.key.startsWith('global:')).map(c => c.count);
  for (let i = 0; i < 60; i++) await reserve('noisy', String(i));
  assert.deepEqual(await shared(), [5, 5]);
  assert.equal(await reserve('other', 'other'), true);
  for (let i = 0; i < 100; i++) await reserve(String(i), String(i));
  assert.deepEqual(await shared(), [60, 60]);
});

test('Postgres hands back exactly the shared windows it reserved for a refused request', async () => {
  const calls: unknown[][] = [];
  const keys = ['global:day:2026-01-31', 'global:month:2026-01', 'site:day:a:2026-01-31', 'site:month:a:2026-01'];
  const store = new PostgresStore(async (_sql, params) => { calls.push(params); return calls.length === 1 ? [{ allowed: false, reserved: keys }] : []; });
  assert.equal(await store.reserveUsage(input()), false);
  assert.deepEqual(calls[1], [keys]);
});

test('IP headers prefer Vercel, then real IP, then forwarded IP, skipping empty hops', () => {
  process.env.IP_SALT = 'test-salt';
  const hash = (values: Record<string, string>) => usageInput(new Headers(values), site('nimo'), 's').ipHash;
  const expected = hash({ 'x-forwarded-for': '192.0.2.1' });
  assert.equal(hash({ 'x-vercel-forwarded-for': '192.0.2.1, 10.0.0.1', 'x-real-ip': '192.0.2.2', 'x-forwarded-for': '192.0.2.3' }), expected);
  assert.equal(hash({ 'x-real-ip': '192.0.2.1', 'x-forwarded-for': '192.0.2.3' }), expected);
  assert.equal(hash({ 'x-vercel-forwarded-for': ' ', 'x-real-ip': '192.0.2.1' }), expected);
  assert.equal(hash({ 'x-vercel-forwarded-for': ', 10.0.0.1', 'x-real-ip': '', 'x-forwarded-for': '192.0.2.1' }), expected);
  assert.match(hash({}), /^[a-f0-9]{64}$/);
});

test('Postgres atomically gates IP and session upserts; errors and malformed replies fail closed', async () => {
  let calls = 0;
  const store = new PostgresStore(async (sql, params) => {
    calls++;
    assert.match(sql, /ON CONFLICT[\s\S]+RETURNING/i);
    assert.match(sql, /AT TIME ZONE 'UTC'/);
    assert.match(sql, /FROM shared s JOIN windows/);
    assert.match(sql, /FROM ips i JOIN windows/);
    assert.match(sql, /now\(\) \+ interval '24 hours'/);
    assert.match(sql, /expires_at <= now\(\) THEN 1/);
    assert.doesNotMatch(sql, /infinity/);
    assert.deepEqual(params, ['ip', 'session', 200, 3000, 'a', 200, 3000]);
    return [{ allowed: true }];
  });
  assert.equal(await store.reserveUsage(input()), true);
  assert.equal(calls, 1);
  assert.equal(await new PostgresStore(async () => []).reserveUsage(input()), false);
  await assert.rejects(new PostgresStore(async () => { throw Error('DB down'); }).reserveUsage(input()));
});

test('production without DATABASE_URL never falls back to memory', () => {
  const previous = process.env.NODE_ENV;
  Object.assign(process.env, { NODE_ENV: 'production' });
  delete process.env.DATABASE_URL;
  assert.throws(getStore, /DATABASE_URL/);
  if (previous === undefined) Reflect.deleteProperty(process.env, 'NODE_ENV');
  else Object.assign(process.env, { NODE_ENV: previous });
});

test('question log truncates and keeps the thirty days promised before the switch, with expired counters', async () => {
  let clock = now;
  const store = new MemoryStore(() => clock);
  await store.logQuestion('nimo', 'q'.repeat(600), false);
  assert.equal(store.questions[0].question.length, 500);
  assert.deepEqual(Object.keys(store.questions[0]).sort(), ['answered', 'created_at', 'question', 'site_id']);
  await store.reserveUsage(input());
  clock = new Date('2026-03-03T00:00:00Z');
  assert.deepEqual(await store.prune(), { counters: 7, questions: 1 });
});

test('questions asked after the switch are kept for twelve months, earlier ones for thirty days, in both stores', async () => {
  const db = new PGlite({ extensions: { vector } });
  await db.exec(await readFile('db/schema.sql', 'utf8'));
  // The database clock is real, so shift the rows and the switch date together.
  const switchAt = Date.parse(LONG_RETENTION_FROM);
  const asked = { 'old, 31 days': [switchAt - 86400000, 30], 'new, 31 days': [switchAt, 31], 'new, 364 days': [switchAt, 364], 'new, 367 days': [switchAt, 367], 'hookwerk, 29 days': [switchAt, 29], 'hookwerk, 31 days': [switchAt, 31] } as const;
  const left = { 'old, 31 days': 0, 'new, 31 days': 1, 'new, 364 days': 1, 'new, 367 days': 0, 'hookwerk, 29 days': 1, 'hookwerk, 31 days': 0 } as const;
  for (const name of Object.keys(asked) as (keyof typeof asked)[]) {
    const [at, days] = asked[name];
    const site = name.startsWith('hookwerk') ? 'hookwerk' : 'nimo';
    let clock = new Date(at);
    const memory = new MemoryStore(() => clock);
    await memory.logQuestion(site, name, true);
    clock = new Date(switchAt + days * 86400000 + 1000);
    await memory.prune();
    assert.equal(memory.questions.length, left[name], `memory: ${name}`);

    const shift = Date.now() - clock.getTime();
    await db.query('DELETE FROM questions');
    await db.query('INSERT INTO questions(site_id, question, answered, created_at) VALUES ($1, $2, true, $3)', [site, name, new Date(at + shift).toISOString()]);
    const shifted = new Date(switchAt + shift).toISOString();
    const store = new PostgresStore(async (text, params) =>
      (await db.query<Record<string, unknown>>(text, params.map(value => value === LONG_RETENTION_FROM ? shifted : value))).rows);
    await store.prune();
    assert.equal((await store.readQuestions()).length, left[name], `postgres: ${name}`);
  }
  await db.close();
});

test('rejected traffic cannot create fresh session or IP rows beyond the gates', async () => {
  // Inspect retained rows through pruning after every expiry.
  let clock = now;
  const expiring = new MemoryStore(() => clock);
  for (let i = 0; i < 100; i++) await expiring.reserveUsage(input('ip', String(i)));
  clock = new Date('2026-03-03T00:00:00Z');
  assert.equal((await expiring.prune()).counters, 11); // two IP and four shared windows, five admitted sessions
  let blockedClock = now;
  const capped = new MemoryStore(() => blockedClock);
  for (let i = 0; i < 100; i++) await capped.reserveUsage({ ...input(String(i), String(i)), monthlyCap: 0 });
  blockedClock = clock;
  assert.equal((await capped.prune()).counters, 4);
});

test('schema migrates legacy infinite sessions only and stays idempotent', async () => {
  const { readFile } = await import('node:fs/promises');
  const sql = await readFile('db/schema.sql', 'utf8');
  assert.match(sql, /CREATE TABLE IF NOT EXISTS usage_counters/);
  assert.match(sql, /UPDATE usage_counters SET expires_at = now\(\) \+ interval '24 hours'\s+WHERE key LIKE 'session:%' AND expires_at = 'infinity'::timestamptz/);
});
