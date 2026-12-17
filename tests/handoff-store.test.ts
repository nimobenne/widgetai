import assert from 'node:assert/strict';
import test from 'node:test';
import { MemoryStore, PostgresStore } from '../lib/store';

test('handoff reserves at most three per IP across sites and twenty per site under concurrency', async () => {
  const store = new MemoryStore(() => new Date('2026-02-01T23:59:59Z'));
  const first = await Promise.all(Array.from({ length: 12 }, (_, i) => store.reserveHandoff(i % 2 ? 'nimo' : 'widgetai', 'same-ip')));
  assert.equal(first.filter(Boolean).length, 3);
  const rest = await Promise.all(Array.from({ length: 30 }, (_, i) => store.reserveHandoff('widgetai', `ip-${i}`)));
  assert.equal(rest.filter(Boolean).length, 18);
});

test('failed sends release both quotas; only confirmed sends enter daily counts, including across UTC midnight', async () => {
  let now = new Date('2026-02-01T23:59:59Z');
  const store = new MemoryStore(() => now);
  const reservation = (await store.reserveHandoff('widgetai', 'ip'))!;
  now = new Date('2026-02-02T00:00:01Z');
  await store.releaseHandoff(reservation);
  assert.equal((await store.readStats()).handoffsAll, 0);
  for (let i = 0; i < 3; i++) {
    const admitted = (await store.reserveHandoff('widgetai', 'ip'))!;
    assert.ok(admitted);
    await store.countHandoff(admitted.siteId);
  }
  assert.equal(await store.reserveHandoff('widgetai', 'ip'), null);
  const stats = await store.readStats();
  assert.equal(stats.handoffsAll, 3);
  assert.deepEqual(stats.daily, [{ site_id: 'widgetai', day: '2026-02-02', questions: 0, handoffs: 3 }]);
});

test('anonymous question totals survive question text pruning for the 90-day summary', async () => {
  let now = new Date('2026-01-01T12:00:00Z');
  const store = new MemoryStore(() => now);
  await store.logQuestion('widgetai', 'A public project question?', false);
  now = new Date('2026-02-02T12:00:00Z');
  await store.prune();
  assert.equal((await store.readQuestions()).length, 0);
  assert.deepEqual((await store.readStats()).daily, [{ site_id: 'widgetai', day: '2026-01-01', questions: 1, handoffs: 0 }]);
});

test('Postgres handoff reservations fail closed on empty replies and database failures', async () => {
  assert.equal(await new PostgresStore(async () => []).reserveHandoff('widgetai', 'ip'), null);
  await assert.rejects(new PostgresStore(async () => { throw Error('offline'); }).reserveHandoff('widgetai', 'ip'));
});

test('Postgres reserves bounded site and IP windows before sending, and rolls back only windows it reserved', async () => {
  const calls: { sql: string; params: unknown[] }[] = [];
  const store = new PostgresStore(async (sql, params) => {
    calls.push({ sql, params });
    if (sql.startsWith('WITH site')) return [{ site_reserved: true, allowed: true, day: '2026-02-01' }];
    return [];
  });
  const reservation = await store.reserveHandoff('widgetai', 'ip-hash');
  assert.deepEqual(reservation, { siteId: 'widgetai', ipHash: 'ip-hash', day: '2026-02-01' });
  assert.match(calls[0].sql, /WHERE usage_counters.count < 20/);
  assert.match(calls[0].sql, /WHERE usage_counters.count < 3/);
  assert.match(calls[0].sql, /FROM site/);
  assert.deepEqual(calls[0].params, ['widgetai', 'ip-hash']);
  await store.releaseHandoff(reservation!);
  assert.deepEqual(calls[1].params, ['handoff:site:day:widgetai:2026-02-01', 'handoff:ip:day:ip-hash:2026-02-01']);
  const denied: unknown[][] = [];
  const blocked = new PostgresStore(async (_sql, params) => {
    denied.push(params);
    return denied.length === 1 ? [{ site_reserved: true, allowed: false, day: '2026-02-01' }] : [];
  });
  assert.equal(await blocked.reserveHandoff('widgetai', 'ip-hash'), null);
  assert.deepEqual(denied[1], ['handoff:site:day:widgetai:2026-02-01']);
});
