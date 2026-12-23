import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DEFAULT_MODEL, type AnswerUsage, type runAssistant, type SearchOptions } from './ai';
import { percentile, score, type Question } from './evalScore';
import type { Site } from './types';

// USD per million tokens, from https://developers.openai.com/api/docs/pricing
const PRICES: Record<string, { input: number; cached: number; output: number }> = {
  'gpt-4o-mini': { input: 0.15, cached: 0.075, output: 0.6 },
  'gpt-6-luna': { input: 0.1, cached: 0.01, output: 0.5 }
};
const EMBEDDING_PRICE = 0.02;
const MAX_SPEND = 0.1;

export const evalModel = () => process.env.OPENAI_MODEL || DEFAULT_MODEL;

export function costOf(model: string, usage: AnswerUsage): number {
  const price = PRICES[model];
  if (!price) throw new Error(`Add a price for ${model} in lib/evalRun.ts first`);
  return ((usage.inputTokens - usage.cachedTokens) * price.input + usage.cachedTokens * price.cached
    + usage.outputTokens * price.output + usage.embeddingTokens * EMBEDDING_PRICE) / 1e6;
}

/** Asks every question once, in order, and stops if the run costs more than MAX_SPEND. */
export async function runQuestions(name: string, questions: Question[], site: (id: string) => Site, ask: typeof runAssistant, search?: SearchOptions) {
  const model = evalModel();
  costOf(model, { inputTokens: 0, cachedTokens: 0, outputTokens: 0, embeddingTokens: 0 });
  const rows: (Omit<Question, 'source'> & { pass: boolean; facts: boolean | null; source: boolean | null; refusal: boolean | null } & { ms: number; answer: string; sources: string[] })[] = [];
  let cost = 0;
  for (const question of questions) {
    const started = performance.now();
    const answer = await ask(site(question.site), { message: question.ask }, search);
    const ms = Math.round(performance.now() - started);
    if (answer.usage) cost += costOf(model, answer.usage);
    rows.push({ ...question, ...score(question, answer), ms, answer: answer.message, sources: answer.sources.map(item => item.url) });
    if (cost > MAX_SPEND) throw new Error(`Stopped: the run passed its $${MAX_SPEND} limit`);
  }
  const answerable = rows.filter(row => !row.refuse);
  const refusals = rows.filter(row => row.refuse);
  const count = (list: typeof rows, key: 'pass' | 'facts' | 'source' | 'refusal') => `${list.filter(row => row[key]).length}/${list.length}`;
  const summary = {
    model, questions: rows.length, passed: count(rows, 'pass'), rightAnswer: count(answerable, 'facts'), rightSource: count(answerable, 'source'),
    rightRefusal: count(refusals, 'refusal'), costPerQuestion: Number((cost / rows.length).toFixed(6)),
    p50Ms: percentile(rows.map(row => row.ms), 0.5), p95Ms: percentile(rows.map(row => row.ms), 0.95)
  };
  await mkdir(path.join('evals', 'results'), { recursive: true });
  await writeFile(path.join('evals', 'results', `${name}.json`), JSON.stringify({ summary, rows }, null, 1) + '\n');
  console.log(name, summary);
  for (const row of rows.filter(item => !item.pass)) console.log(`  FAIL ${row.id} ${row.ask}\n    -> ${row.answer.replace(/\s+/g, ' ').slice(0, 200)}`);
  return summary;
}
