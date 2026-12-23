import OpenAI from 'openai';
import { requiredEnv } from './observability';
import type { Query } from './store';

export type SearchMethod = 'keyword' | 'vector' | 'combined';
export interface Chunk { url: string; title: string; body: string }

export const EMBEDDING_MODEL = 'text-embedding-3-small';
const RESULTS = 6;

// Any word may match; ts_rank_cd puts passages with more of them first.
const KEYWORD = `SELECT id, url, title, body FROM doc_chunks,
  (SELECT string_agg(quote_literal(lexeme), ' | ')::tsquery AS q FROM unnest(to_tsvector('english', $2))) query
  WHERE site_id = $1 AND fts @@ q ORDER BY ts_rank_cd(fts, q, 1) DESC, id LIMIT $3`;
// shortcut: exact scan, add an HNSW index when a site passes about 50,000 chunks.
const VECTOR = `SELECT id, url, title, body FROM doc_chunks
  WHERE site_id = $1 AND embedding IS NOT NULL ORDER BY embedding <=> $2::vector, id LIMIT $3`;

export async function embed(texts: string[], { timeout = 15_000, maxRetries = 0 } = {}): Promise<{ vectors: number[][]; tokens: number }> {
  const client = new OpenAI({ apiKey: requiredEnv('OPENAI_API_KEY'), maxRetries, timeout });
  const response = await client.embeddings.create({ model: EMBEDDING_MODEL, input: texts, encoding_format: 'float' });
  return { vectors: response.data.map(item => item.embedding), tokens: response.usage?.total_tokens ?? 0 };
}

/** Reciprocal rank fusion: a passage near the top of either list wins, without comparing raw scores. */
export function fuse<T extends { id: unknown }>(lists: T[][]): T[] {
  const scores = new Map<unknown, { row: T; score: number }>();
  for (const list of lists) list.forEach((row, rank) => {
    const entry = scores.get(row.id) ?? { row, score: 0 };
    entry.score += 1 / (60 + rank + 1);
    scores.set(row.id, entry);
  });
  return [...scores.values()].sort((a, b) => b.score - a.score).map(entry => entry.row);
}

export async function searchDocs(query: Query, siteId: string, question: string, method: SearchMethod, embedQuestion = embed): Promise<{ chunks: Chunk[]; embeddingTokens: number }> {
  const depth = method === 'combined' ? 20 : RESULTS;
  const keyword = async () => method === 'vector' ? [] : query(KEYWORD, [siteId, question, depth]);
  let embeddingTokens = 0;
  const vector = async () => {
    if (method === 'keyword') return [];
    const { vectors, tokens } = await embedQuestion([question]);
    embeddingTokens = tokens;
    return query(VECTOR, [siteId, JSON.stringify(vectors[0]), depth]);
  };
  const lists = await Promise.all([keyword(), vector()]) as unknown as (Chunk & { id: string })[][];
  const chunks = fuse(lists).slice(0, RESULTS).map(({ url, title, body }) => ({ url, title, body }));
  return { chunks, embeddingTokens };
}

/** Same heading format as a site snapshot, so citation checks work unchanged. */
export function chunksToContent(chunks: Chunk[]): string {
  return chunks.map(chunk => `## [${chunk.title}](${chunk.url})\n\n${chunk.body}`).join('\n\n');
}
