import { neon } from '@neondatabase/serverless';
import type { UsageInput } from './types';
import { ConfigurationError } from './observability';

export interface DataStore {
  reserveUsage(input: UsageInput): Promise<boolean>;
  logQuestion(siteId: string, question: string, answered: boolean): Promise<void>;
  reserveHandoff(siteId: string, ipHash: string): Promise<HandoffReservation | null>;
  releaseHandoff(reservation: HandoffReservation): Promise<void>;
  countHandoff(siteId: string): Promise<void>;
  readStats(): Promise<StoredStats>;
  readQuestions(): Promise<QuestionRow[]>;
  prune(): Promise<{ counters: number; questions: number }>;
}

export interface HandoffReservation { siteId: string; ipHash: string; day: string }
export interface QuestionRow { site_id: string; question: string; answered: boolean; created_at: Date }
export interface DailyCount { site_id: string; day: string; questions: number; handoffs: number }
export interface StoredStats { daily: DailyCount[]; handoffsAll: number; counters: { key: string; count: number }[] }

// Visitors before this moment were promised 30 days, everyone after it 12 months.
export const LONG_RETENTION_FROM = '2026-12-25T00:00:00Z';
// The privacy page of these sites still promises 30 days. Change that page before removing a site here.
export const SHORT_RETENTION_SITES = ['hookwerk'];

export type Query = (text: string, params: unknown[]) => Promise<Record<string, unknown>[]>;

function handoffKeys({ siteId, ipHash, day }: HandoffReservation) {
  return [`handoff:site:day:${siteId}:${day}`, `handoff:ip:day:${ipHash}:${day}`];
}

export class PostgresStore implements DataStore {
  constructor(private query: Query) {}

  async reserveUsage(input: UsageInput): Promise<boolean> {
    // Lock the shared windows (all sites, then this site) first; rejected traffic cannot create fresh IP or session rows.
    const rows = await this.query(`
      WITH windows(key, cap, expires_at) AS (
        VALUES
          ('ip:minute:' || $1 || ':' || to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD-HH24-MI'), 5,
            date_trunc('minute', now()) + interval '1 minute'),
          ('ip:day:' || $1 || ':' || to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD'), 30,
            (date_trunc('day', now() AT TIME ZONE 'UTC') + interval '1 day') AT TIME ZONE 'UTC'),
          ('global:day:' || to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD'), $3::int,
            (date_trunc('day', now() AT TIME ZONE 'UTC') + interval '1 day') AT TIME ZONE 'UTC'),
          ('global:month:' || to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM'), $4::int,
            (date_trunc('month', now() AT TIME ZONE 'UTC') + interval '1 month') AT TIME ZONE 'UTC'),
          ('site:day:' || $5 || ':' || to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD'), $6::int,
            (date_trunc('day', now() AT TIME ZONE 'UTC') + interval '1 day') AT TIME ZONE 'UTC'),
          ('site:month:' || $5 || ':' || to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM'), $7::int,
            (date_trunc('month', now() AT TIME ZONE 'UTC') + interval '1 month') AT TIME ZONE 'UTC')
      ), shared AS (
        INSERT INTO usage_counters(key, count, expires_at)
        SELECT key, 1, expires_at FROM windows WHERE key NOT LIKE 'ip:%' ORDER BY key
        ON CONFLICT (key) DO UPDATE SET count = LEAST(usage_counters.count::bigint + 1, 2147483647)::int
        RETURNING key, count
      ), ips AS (
        INSERT INTO usage_counters(key, count, expires_at)
        SELECT key, 1, expires_at FROM windows
        WHERE key LIKE 'ip:%' AND (SELECT count(*) = 4 AND bool_and(s.count <= w.cap) FROM shared s JOIN windows w USING (key))
        ORDER BY key
        ON CONFLICT (key) DO UPDATE SET count = LEAST(usage_counters.count::bigint + 1, 2147483647)::int
        RETURNING key, count
      ), session AS (
        INSERT INTO usage_counters(key, count, expires_at)
        SELECT 'session:' || $2, 1, now() + interval '24 hours'
        WHERE (SELECT count(*) = 2 AND bool_and(i.count <= w.cap) FROM ips i JOIN windows w USING (key))
        ON CONFLICT (key) DO UPDATE SET
          count = CASE WHEN usage_counters.expires_at <= now() THEN 1 ELSE LEAST(usage_counters.count::bigint + 1, 2147483647)::int END,
          expires_at = CASE WHEN usage_counters.expires_at <= now() THEN EXCLUDED.expires_at ELSE usage_counters.expires_at END
        RETURNING count
      )
      SELECT count(*) = 1 AND bool_and(count <= 20) AS allowed, (SELECT array_agg(key) FROM shared) AS reserved FROM session
    `, [input.ipHash, input.sessionHash, input.dailyCap, input.monthlyCap, input.siteId, input.siteDailyCap, input.siteMonthlyCap]);
    if (rows.length !== 1) return false;
    if (rows[0].allowed === true) return true;
    // A refused request never reaches OpenAI, so it must not use up the shared allowance.
    await this.query('UPDATE usage_counters SET count = GREATEST(count - 1, 0) WHERE key = ANY($1::text[])', [rows[0].reserved]);
    return false;
  }

  async logQuestion(siteId: string, question: string, answered: boolean): Promise<void> {
    await this.query(`WITH logged AS (
      INSERT INTO questions(site_id, question, answered) VALUES ($1, $2, $3) RETURNING site_id, created_at
    ) INSERT INTO widget_question_daily(site_id, day, count)
      SELECT site_id, (created_at AT TIME ZONE 'UTC')::date, 1 FROM logged WHERE true
      ON CONFLICT (site_id, day) DO UPDATE SET count = widget_question_daily.count + 1`, [siteId, question.slice(0, 500), answered]);
  }

  async reserveHandoff(siteId: string, ipHash: string): Promise<HandoffReservation | null> {
    // Reserve the bounded site window first so rejected traffic cannot create unlimited IP rows.
    const rows = await this.query(`WITH site AS (
      INSERT INTO usage_counters(key, count, expires_at)
      VALUES ('handoff:site:day:' || $1 || ':' || (now() AT TIME ZONE 'UTC')::date::text, 1,
        ((now() AT TIME ZONE 'UTC')::date + 1)::timestamp AT TIME ZONE 'UTC')
      ON CONFLICT (key) DO UPDATE SET count = usage_counters.count + 1 WHERE usage_counters.count < 20
      RETURNING 1
    ), ip AS (
      INSERT INTO usage_counters(key, count, expires_at)
      SELECT 'handoff:ip:day:' || $2 || ':' || (now() AT TIME ZONE 'UTC')::date::text, 1,
        ((now() AT TIME ZONE 'UTC')::date + 1)::timestamp AT TIME ZONE 'UTC' FROM site WHERE true
      ON CONFLICT (key) DO UPDATE SET count = usage_counters.count + 1 WHERE usage_counters.count < 3
      RETURNING 1
    ) SELECT EXISTS(SELECT 1 FROM site) AS site_reserved, EXISTS(SELECT 1 FROM ip) AS allowed,
      (now() AT TIME ZONE 'UTC')::date::text AS day`, [siteId, ipHash]);
    if (rows.length !== 1 || typeof rows[0].day !== 'string') return null;
    const reservation = { siteId, ipHash, day: rows[0].day };
    if (rows[0].allowed === true) return reservation;
    if (rows[0].site_reserved === true) {
      await this.query('UPDATE usage_counters SET count = GREATEST(count - 1, 0) WHERE key = $1', [handoffKeys(reservation)[0]]);
    }
    return null;
  }

  async releaseHandoff(reservation: HandoffReservation): Promise<void> {
    await this.query('UPDATE usage_counters SET count = GREATEST(count - 1, 0) WHERE key IN ($1, $2)', handoffKeys(reservation));
  }

  async countHandoff(siteId: string): Promise<void> {
    await this.query(`INSERT INTO widget_handoff_daily(site_id, day, count)
      VALUES ($1, (now() AT TIME ZONE 'UTC')::date, 1)
      ON CONFLICT (site_id, day) DO UPDATE SET count = widget_handoff_daily.count + 1`, [siteId]);
  }

  async readStats(): Promise<StoredStats> {
    const daily = await this.query(`SELECT coalesce(q.site_id, h.site_id) AS site_id,
      coalesce(q.day, h.day)::text AS day, coalesce(q.count, 0) AS questions, coalesce(h.count, 0) AS handoffs
      FROM widget_question_daily q FULL JOIN widget_handoff_daily h USING (site_id, day)
      WHERE coalesce(q.day, h.day) BETWEEN (now() AT TIME ZONE 'UTC')::date - 89 AND (now() AT TIME ZONE 'UTC')::date
      ORDER BY day, site_id`, []);
    const all = await this.query('SELECT coalesce(sum(count), 0) AS count FROM widget_handoff_daily', []);
    const counters = await this.query(`SELECT key, count FROM usage_counters WHERE expires_at > now()
      AND (key LIKE 'global:%' OR key LIKE 'site:%' OR key LIKE 'handoff:site:day:%')`, []);
    return {
      daily: daily.map(row => ({ site_id: String(row.site_id), day: String(row.day), questions: Number(row.questions), handoffs: Number(row.handoffs) })),
      handoffsAll: Number(all[0]?.count ?? 0),
      counters: counters.map(row => ({ key: String(row.key), count: Number(row.count) }))
    };
  }

  async readQuestions(): Promise<QuestionRow[]> {
    const rows = await this.query(`SELECT site_id, question, answered, created_at FROM questions
      ORDER BY created_at DESC`, []);
    return rows.map(row => ({ site_id: String(row.site_id), question: String(row.question), answered: row.answered === true, created_at: new Date(String(row.created_at)) }));
  }

  async prune() {
    const rows = await this.query(`
      WITH counters AS (DELETE FROM usage_counters WHERE expires_at <= now() RETURNING 1),
      questions AS (DELETE FROM questions WHERE created_at < now() - interval '12 months'
        OR ((created_at < $1::timestamptz OR site_id = ANY($2::text[])) AND created_at < now() - interval '30 days') RETURNING 1),
      daily AS (DELETE FROM widget_question_daily WHERE day < (now() AT TIME ZONE 'UTC')::date - 89)
      SELECT (SELECT count(*)::int FROM counters) AS counters, (SELECT count(*)::int FROM questions) AS questions
    `, [LONG_RETENTION_FROM, SHORT_RETENTION_SITES]);
    if (rows.length !== 1) throw new Error('Pruning failed');
    return { counters: Number(rows[0].counters), questions: Number(rows[0].questions) };
  }
}

export class MemoryStore implements DataStore {
  private counters = new Map<string, { count: number; expiresAt: number }>();
  private daily = new Map<string, DailyCount>();
  readonly questions: { site_id: string; question: string; answered: boolean; created_at: Date }[] = [];
  constructor(private clock = () => new Date()) {}

  async reserveUsage(input: UsageInput): Promise<boolean> {
    const now = this.clock();
    const day = now.toISOString().slice(0, 10);
    const month = day.slice(0, 7);
    const nextDay = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
    const nextMonth = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1);
    const windows: [string, number, number][] = [
      [`ip:minute:${input.ipHash}:${now.toISOString().slice(0, 16)}`, 5, Math.floor(now.getTime() / 60000) * 60000 + 60000],
      [`ip:day:${input.ipHash}:${day}`, 30, nextDay],
      [`global:day:${day}`, input.dailyCap, nextDay],
      [`global:month:${month}`, input.monthlyCap, nextMonth],
      [`site:day:${input.siteId}:${day}`, input.siteDailyCap, nextDay],
      [`site:month:${input.siteId}:${month}`, input.siteMonthlyCap, nextMonth]
    ];
    const increment = ([key, cap, expiresAt]: [string, number, number]) => {
      const previous = this.counters.get(key);
      const active = previous && previous.expiresAt > now.getTime();
      const count = active ? Math.min(previous.count + 1, 2147483647) : 1;
      if (active) expiresAt = previous.expiresAt;
      this.counters.set(key, { count, expiresAt });
      return count <= cap;
    };
    const shared = windows.slice(2);
    if (shared.map(increment).every(Boolean)
      && windows.slice(0, 2).map(increment).every(Boolean)
      && increment([`session:${input.sessionHash}`, 20, now.getTime() + 86400000])) return true;
    for (const [key] of shared) this.counters.get(key)!.count--;
    return false;
  }

  async logQuestion(siteId: string, question: string, answered: boolean) {
    this.questions.push({ site_id: siteId, question: question.slice(0, 500), answered, created_at: this.clock() });
    this.dailyRow(siteId).questions++;
  }

  private dailyRow(siteId: string) {
    const day = this.clock().toISOString().slice(0, 10);
    const key = `${siteId}:${day}`;
    let row = this.daily.get(key);
    if (!row) { row = { site_id: siteId, day, questions: 0, handoffs: 0 }; this.daily.set(key, row); }
    return row;
  }

  async reserveHandoff(siteId: string, ipHash: string): Promise<HandoffReservation | null> {
    const now = this.clock();
    const reservation = { siteId, ipHash, day: now.toISOString().slice(0, 10) };
    const keys = handoffKeys(reservation);
    if (keys.some((key, i) => (this.counters.get(key)?.count ?? 0) >= (i === 0 ? 20 : 3))) return null;
    const expiresAt = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
    for (const key of keys) this.counters.set(key, { count: (this.counters.get(key)?.count ?? 0) + 1, expiresAt });
    return reservation;
  }

  async releaseHandoff(reservation: HandoffReservation): Promise<void> {
    for (const key of handoffKeys(reservation)) {
      const counter = this.counters.get(key);
      if (counter) counter.count = Math.max(counter.count - 1, 0);
    }
  }

  async countHandoff(siteId: string): Promise<void> { this.dailyRow(siteId).handoffs++; }

  async readStats(): Promise<StoredStats> {
    const today = this.clock().toISOString().slice(0, 10);
    const start = new Date(`${today}T00:00:00Z`).getTime() - 89 * 86400000;
    return {
      daily: [...this.daily.values()].filter(row => Date.parse(row.day) >= start && row.day <= today).map(row => ({ ...row })),
      handoffsAll: [...this.daily.values()].reduce((sum, row) => sum + row.handoffs, 0),
      counters: [...this.counters].filter(([, row]) => row.expiresAt > this.clock().getTime()).map(([key, row]) => ({ key, count: row.count }))
    };
  }

  async readQuestions(): Promise<QuestionRow[]> {
    return [...this.questions].sort((a, b) => b.created_at.getTime() - a.created_at.getTime());
  }

  async prune() {
    const now = this.clock().getTime();
    let counters = 0;
    for (const [key, counter] of this.counters) {
      if (counter.expiresAt <= now) { this.counters.delete(key); counters++; }
    }
    const before = this.questions.length;
    const yearAgo = new Date(now);
    yearAgo.setUTCFullYear(yearAgo.getUTCFullYear() - 1);
    const retained = this.questions.filter(({ site_id, created_at }) => created_at >= yearAgo
      && ((created_at.getTime() >= Date.parse(LONG_RETENTION_FROM) && !SHORT_RETENTION_SITES.includes(site_id)) || created_at.getTime() >= now - 30 * 86400000));
    this.questions.splice(0, this.questions.length, ...retained);
    const firstDay = new Date(Date.parse(new Date(now).toISOString().slice(0, 10)) - 89 * 86400000).toISOString().slice(0, 10);
    for (const [key, row] of this.daily) {
      if (row.day >= firstDay) continue;
      if (row.handoffs) row.questions = 0;
      else this.daily.delete(key);
    }
    return { counters, questions: before - retained.length };
  }
}

// Next bundles routes separately; local routes share one process-wide development store.
const local = globalThis as typeof globalThis & { widgetaiMemoryStore?: MemoryStore };
const memoryStore = local.widgetaiMemoryStore ??= new MemoryStore();
let postgres: { url: string; query: Query; store: DataStore } | undefined;
function connect() {
  const url = process.env.DATABASE_URL?.trim();
  if (!url) return undefined;
  if (postgres?.url !== url) {
    const sql = neon(url);
    const query: Query = (text, params) => sql.query(text, params);
    postgres = { url, query, store: new PostgresStore(query) };
  }
  return postgres;
}

/** Document search needs Postgres; there is no in-memory version. */
export function getQuery(): Query {
  const connection = connect();
  if (!connection) throw new ConfigurationError('DATABASE_URL');
  return connection.query;
}

export function getStore(): DataStore {
  const connection = connect();
  if (connection) return connection.store;
  if (process.env.NODE_ENV === 'production' || process.env.VERCEL) throw new ConfigurationError('DATABASE_URL');
  return memoryStore;
}
