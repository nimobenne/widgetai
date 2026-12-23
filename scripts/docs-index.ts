import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { neon } from '@neondatabase/serverless';
import { chunkPage } from '../lib/docChunks';
import { embed, type Chunk } from '../lib/search';
import { getSiteConfig } from '../lib/sites';
import type { Query } from '../lib/store';
import type { SiteConfig } from '../lib/types';

const run = promisify(execFile);
export type Embedding = { id: string; vector: number[] };

/** Downloads the pinned docs once into .cache and splits every page. */
export async function loadChunks(site: SiteConfig): Promise<Chunk[]> {
  const docs = site.docs;
  if (!docs) throw new Error(`${site.siteId} has no docs setting`);
  const dir = path.join('.cache', 'docs', `${docs.repo.replace('/', '-')}-${docs.ref}`);
  const root = path.join(dir, docs.path);
  try { await readdir(root); } catch {
    await rm(dir, { recursive: true, force: true });
    await mkdir(path.dirname(dir), { recursive: true });
    await run('git', ['clone', '-q', '--depth', '1', '--filter=blob:none', '--sparse', '--branch', docs.ref, `https://github.com/${docs.repo}.git`, dir]);
    await run('git', ['-C', dir, 'sparse-checkout', 'set', docs.path]);
  }
  const files = (await readdir(root, { recursive: true })).map(file => file.replaceAll('\\', '/'))
    .filter(file => file.endsWith('.md') && !docs.exclude.some(prefix => file.startsWith(prefix))).sort();
  return (await Promise.all(files.map(async file => chunkPage(await readFile(path.join(root, file), 'utf8'), file, docs.baseUrl)))).flat();
}

export const chunkId = (siteId: string, chunk: Chunk) =>
  createHash('sha256').update(JSON.stringify([siteId, chunk.url, chunk.title, chunk.body])).digest('hex').slice(0, 32);

/** Unchanged chunks keep their embedding, so a repeat run costs nothing. */
export async function indexSite(query: Query, site: SiteConfig, chunks: Chunk[], embedTexts: ((texts: string[]) => Promise<number[][]>) | null) {
  const rows = new Map(chunks.map(chunk => [chunkId(site.siteId, chunk), chunk]));
  const existing = new Set((await query('SELECT id FROM doc_chunks WHERE site_id = $1', [site.siteId])).map(row => String(row.id)));
  const added = [...rows].filter(([id]) => !existing.has(id));
  for (let i = 0; i < added.length; i += 100) {
    const batch = added.slice(i, i + 100);
    const vectors = embedTexts ? await embedTexts(batch.map(([, chunk]) => `${chunk.title}\n\n${chunk.body}`)) : null;
    await query(`INSERT INTO doc_chunks(id, site_id, url, title, body, embedding)
      SELECT r->>'id', $1, r->>'url', r->>'title', r->>'body', (r->>'embedding')::vector FROM jsonb_array_elements($2::jsonb) r
      ON CONFLICT (id) DO NOTHING`, [site.siteId, JSON.stringify(batch.map(([id, chunk], n) => ({ id, ...chunk, embedding: vectors ? JSON.stringify(vectors[n]) : null })))]);
  }
  const removed = await query('DELETE FROM doc_chunks WHERE site_id = $1 AND NOT (id = ANY($2::text[])) RETURNING id', [site.siteId, [...rows.keys()]]);
  return { total: rows.size, added: added.length, removed: removed.length };
}

async function main(siteId: string) {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('Set DATABASE_URL in .env.local before running docs:index');
  const site = await getSiteConfig(siteId);
  if (!site) throw new Error(`Unknown site ${siteId}`);
  const sql = neon(url);
  let tokens = 0;
  const result = await indexSite((text, params) => sql.query(text, params), site, await loadChunks(site), async texts => {
    const batch = await embed(texts, { timeout: 60_000, maxRetries: 3 });
    tokens += batch.tokens;
    return batch.vectors;
  });
  console.log(`${siteId}: ${result.total} chunks, ${result.added} added, ${result.removed} removed, ${tokens} embedding tokens`);
}

if (process.argv[1]?.replaceAll('\\', '/').endsWith('scripts/docs-index.ts')) {
  main(process.argv[2] ?? '').catch(error => {
    // Database errors can carry the connection string, so print the class only.
    console.error(error instanceof Error && /^(Set|Unknown)/.test(error.message) ? error.message : `Indexing failed: ${error?.name ?? 'error'}`);
    process.exitCode = 1;
  });
}
