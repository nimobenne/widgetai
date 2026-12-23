import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite-pgvector';
import { runAssistant } from '../lib/ai';
import { evalModel, runQuestions } from '../lib/evalRun';
import { sourceMatches, type Question } from '../lib/evalScore';
import { embed, EMBEDDING_MODEL, searchDocs } from '../lib/search';
import { getSite } from '../lib/sites';
import type { Query } from '../lib/store';
import { indexSite, loadChunks } from './docs-index';

// Runs the production SQL in a local in-memory Postgres, so no database access is needed.
export async function localDatabase(): Promise<Query> {
  const db = await PGlite.create({ extensions: { vector } });
  await db.exec(await readFile('db/schema.sql', 'utf8'));
  return async (text, params) => (await db.query<Record<string, unknown>>(text, params)).rows;
}

async function cachedEmbeddings() {
  const file = `.cache/${EMBEDDING_MODEL}.json`;
  let cache: Record<string, number[]> = {};
  try { cache = JSON.parse(await readFile(file, 'utf8')); } catch { /* First run. */ }
  return async (texts: string[]) => {
    const missing = texts.filter(text => !cache[text]);
    if (missing.length) {
      const { vectors } = await embed(missing, { timeout: 60_000, maxRetries: 3 });
      missing.forEach((text, i) => { cache[text] = vectors[i]; });
      await mkdir('.cache', { recursive: true });
      await writeFile(file, JSON.stringify(cache));
    }
    return texts.map(text => cache[text]);
  };
}

async function main() {
  if (!process.env.OPENAI_API_KEY) throw new Error('Set OPENAI_API_KEY in .env.local');
  const site = (await getSite('inventree-docs'))!;
  const questions: Question[] = JSON.parse(await readFile('evals/docs-questions.json', 'utf8'));
  const query = await localDatabase();
  const embedTexts = await cachedEmbeddings();
  console.log('index', await indexSite(query, site, await loadChunks(site), embedTexts));

  const answerable = questions.filter(item => !item.refuse);
  const ranks = await Promise.all(answerable.map(async question => {
    const { chunks } = await searchDocs(query, site.siteId, question.ask, async texts => ({ vectors: await embedTexts(texts), tokens: 0 }));
    return chunks.findIndex(chunk => sourceMatches(chunk.url, question.source!)) + 1;
  }));
  console.log('search', {
    rightPageFirst: `${ranks.filter(rank => rank === 1).length}/${ranks.length}`, rightPageInTop6: `${ranks.filter(Boolean).length}/${ranks.length}`,
    missed: answerable.filter((_, i) => !ranks[i]).map(item => item.id)
  });
  if (process.argv.includes('--answers')) await runQuestions(`docs-${evalModel()}`, questions, () => site, runAssistant, { query });
}
if (process.argv[1]?.replaceAll('\\', '/').endsWith('scripts/eval-docs.ts')) {
  main().catch(error => { console.error(error instanceof Error ? error.message : 'Evaluation failed'); process.exitCode = 1; });
}
