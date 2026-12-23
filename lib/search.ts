import OpenAI from 'openai';
import { requiredEnv } from './observability';
import type { Query } from './store';

export interface Chunk { url: string; title: string; body: string }

export const EMBEDDING_MODEL = 'text-embedding-3-small';
const RESULTS = 6;

// shortcut: exact scan, add an HNSW index when a site passes about 50,000 chunks.
const NEAREST = `SELECT url, title, body FROM doc_chunks
  WHERE site_id = $1 ORDER BY embedding <=> $2::vector, id LIMIT $3`;

export async function embed(texts: string[], { timeout = 15_000, maxRetries = 0 } = {}): Promise<{ vectors: number[][]; tokens: number }> {
  const client = new OpenAI({ apiKey: requiredEnv('OPENAI_API_KEY'), maxRetries, timeout });
  const response = await client.embeddings.create({ model: EMBEDDING_MODEL, input: texts, encoding_format: 'float' });
  return { vectors: response.data.map(item => item.embedding), tokens: response.usage?.total_tokens ?? 0 };
}

export async function searchDocs(query: Query, siteId: string, question: string, embedQuestion: typeof embed = embed): Promise<{ chunks: Chunk[]; embeddingTokens: number }> {
  const { vectors, tokens } = await embedQuestion([question]);
  const rows = await query(NEAREST, [siteId, JSON.stringify(vectors[0]), RESULTS]);
  return { chunks: rows as unknown as Chunk[], embeddingTokens: tokens };
}

/** Same heading format as a site snapshot, so citation checks work unchanged. */
export function chunksToContent(chunks: Chunk[]): string {
  return chunks.map(chunk => `## [${chunk.title}](${chunk.url})\n\n${chunk.body}`).join('\n\n');
}
