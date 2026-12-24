import { timingSafeEqual } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { getStore, type DailyCount, type DataStore, type QuestionRow } from './store';
import { logFailure } from './observability';

export function periodCounts(rows: DailyCount[], field: 'questions' | 'handoffs', now: Date) {
  const today = now.toISOString().slice(0, 10);
  const dayBefore = (days: number) => new Date(Date.parse(today) - days * 86400000).toISOString().slice(0, 10);
  const sum = (start: string) => rows.filter(row => row.day >= start && row.day <= today).reduce((total, row) => total + row[field], 0);
  return { today: sum(today), week: sum(dayBefore(6)), month: sum(dayBefore(29)) };
}

/** Same question in other capitals, spacing or end punctuation counts as one. Most often unanswered first. Rows come newest first. */
export function mostAsked(rows: QuestionRow[]) {
  const groups = new Map<string, { question: string; times: number; unanswered: number; last: Date }>();
  for (const row of rows) {
    const key = row.question.toLowerCase().replace(/\s+/g, ' ').replace(/[\s?!.]+$/, '').trim();
    const group = groups.get(key) ?? { question: row.question, times: 0, unanswered: 0, last: row.created_at };
    group.times++;
    if (!row.answered) group.unanswered++;
    groups.set(key, group);
  }
  return [...groups.values()].sort((a, b) => b.unanswered - a.unanswered || b.times - a.times || b.last.getTime() - a.last.getTime());
}

export function createSummaryHandler(deps: { getStore: () => Pick<DataStore, 'readStats'>; clock?: () => Date } = { getStore }) {
  return async (req: NextRequest) => {
    const reply = (body: unknown, status = 200) => NextResponse.json(body, {
      status, headers: { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' }
    });
    if (req.method !== 'GET') {
      const response = reply({ ok: false }, 405);
      response.headers.set('Allow', 'GET');
      return response;
    }
    const key = process.env.HUB_STATS_KEY;
    if (!key || key.trim().length < 24) return reply({ ok: false }, 503);
    const supplied = Buffer.from(req.headers.get('authorization') || '');
    const expected = Buffer.from(`Bearer ${key}`);
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return reply({ ok: false }, 401);
    try {
      const stats = await deps.getStore().readStats();
      const now = deps.clock?.() ?? new Date();
      const visits = periodCounts(stats.daily, 'questions', now);
      const goals = periodCounts(stats.daily, 'handoffs', now);
      const today = Date.parse(now.toISOString().slice(0, 10));
      const byDay = new Map<string, { visits: number; goals: number }>();
      for (const row of stats.daily) {
        const total = byDay.get(row.day) ?? { visits: 0, goals: 0 };
        total.visits += row.questions;
        total.goals += row.handoffs;
        byDay.set(row.day, total);
      }
      const daily = Array.from({ length: 90 }, (_, i) => {
        const date = new Date(today - (89 - i) * 86400000).toISOString().slice(0, 10);
        return { date, ...(byDay.get(date) ?? { visits: 0, goals: 0 }) };
      });
      return reply({ ok: true, site: 'widgetai', generatedAt: now.toISOString(),
        goal: { label: 'Handoffs', ...goals, all: stats.handoffsAll }, visits,
        conversion: { month: visits.month ? Math.round(goals.month / visits.month * 1000) / 10 : 0 },
        topSource: null, daily });
    } catch (error) {
      logFailure('/api/admin/summary', error, 'db');
      return reply({ ok: false }, 503);
    }
  };
}
