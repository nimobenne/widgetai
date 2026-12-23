import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite-pgvector';
import { runAssistant } from '../lib/ai';
import { evalModel, runQuestions } from '../lib/evalRun';
import { sourceMatches, type Question } from '../lib/evalScore';
import { embed, EMBEDDING_MODEL, searchDocs, type SearchMethod } from '../lib/search';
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
  const hasKey = Boolean(process.env.OPENAI_API_KEY);
  const answers = process.argv.includes('--answers');
  if (answers && !hasKey) throw new Error('Set OPENAI_API_KEY in .env.local');
  const site = (await getSite('inventree-docs'))!;
  const questions: Question[] = JSON.parse(await readFile('evals/docs-questions.json', 'utf8'));
  const query = await localDatabase();
  const embedTexts = hasKey ? await cachedEmbeddings() : null;
  console.log('index', await indexSite(query, site, await loadChunks(site), embedTexts));
  const methods: SearchMethod[] = hasKey ? ['keyword', 'vector', 'combined'] : ['keyword'];
  if (!hasKey) console.log('No OPENAI_API_KEY: testing keyword search only.');

  const answerable = questions.filter(item => !item.refuse);
  const search: Record<string, unknown> = {};
  for (const method of methods) {
    const ranks = await Promise.all(answerable.map(async question => {
      const { chunks } = await searchDocs(query, site.siteId, question.ask, method, async texts => ({ vectors: await embedTexts!(texts), tokens: 0 }));
      return chunks.findIndex(chunk => sourceMatches(chunk.url, question.source!)) + 1;
    }));
    const found = ranks.filter(Boolean);
    search[method] = {
      rightPageFirst: `${ranks.filter(rank => rank === 1).length}/${ranks.length}`, rightPageInTop6: `${found.length}/${ranks.length}`,
      missed: answerable.filter((_, i) => !ranks[i]).map(item => item.id)
    };
    console.log(method, search[method]);
  }
  await mkdir('evals/results', { recursive: true });
  await writeFile('evals/results/docs-search.json', JSON.stringify(search, null, 1) + '\n');
  if (answers) for (const method of methods) await runQuestions(`docs-${method}-${evalModel()}`, questions, () => site, runAssistant, { query, method });
}
if (process.argv[1]?.replaceAll('\\', '/').endsWith('scripts/eval-docs.ts')) {
  main().catch(error => { console.error(error instanceof Error ? error.message : 'Evaluation failed'); process.exitCode = 1; });
}
