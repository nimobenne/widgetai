import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chunkPage } from '../lib/docChunks';
import { embed, EMBEDDING_MODEL } from '../lib/search';

// Search test on WixQA (MIT, Wix.com AI Research, https://arxiv.org/abs/2505.08643), pinned to one version.
const SOURCE = 'https://huggingface.co/datasets/Wix/WixQA/resolve/d662dc42479c14e202eccd832f8c4b66a035c4cc/';
const FILES = {
  wix_kb_corpus: ['wix_kb_corpus/wix_kb_corpus.jsonl', '46b852c60b85fb1828e7c6118bb56ba796eba99120a6b69c6b984c06e1c5e1fe'],
  wixqa_expertwritten: ['wixqa_expertwritten/test.jsonl', 'a1bb6888a8394f980bc88f0d09b873fcd283ff4c9782600bc203f8103c2f1bad'],
  wixqa_simulated: ['wixqa_simulated/test.jsonl', '9a2b9f42c081467b3de5bd92511e770bca3cc7977f169526fd78dd3c985ac4a8']
} as const;
const DIR = path.join('.cache', 'wixqa');
const TOP = 5;
const EMBEDDING_PRICE = 0.02; // USD per million tokens
const MAX_SPEND = 0.2;

export interface Passage { article: string; text: string }
interface Article { id: string; title: string; contents: string }
interface Question { question: string; article_ids: string[] }

async function load<T>(name: keyof typeof FILES): Promise<T[]> {
  const file = path.join(DIR, `${name}.jsonl`);
  const [remote, sha256] = FILES[name];
  let data: Buffer;
  try { data = await readFile(file); } catch {
    const response = await fetch(SOURCE + remote);
    if (!response.ok) throw new Error(`Download of ${name} failed: ${response.status}`);
    data = Buffer.from(await response.arrayBuffer());
    await mkdir(DIR, { recursive: true });
    await writeFile(file, data);
  }
  if (createHash('sha256').update(data).digest('hex') !== sha256) throw new Error(`${file} is not the pinned version; delete it and run again`);
  return data.toString('utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
}

const words = (text: string) => text.toLowerCase().match(/[a-z0-9]+/g) ?? [];

/** Okapi BM25 with the usual k1 and b. Returns one score per passage. */
export function bm25(passages: Passage[], k1 = 1.2, b = 0.75) {
  const postings = new Map<string, Map<number, number>>();
  const lengths = passages.map((passage, i) => {
    const list = words(passage.text);
    for (const word of list) {
      const counts = postings.get(word) ?? new Map<number, number>();
      postings.set(word, counts.set(i, (counts.get(i) ?? 0) + 1));
    }
    return list.length;
  });
  const average = lengths.reduce((sum, n) => sum + n, 0) / lengths.length;
  return (question: string) => {
    const scores = new Float64Array(passages.length);
    for (const word of words(question)) {
      const counts = postings.get(word);
      if (!counts) continue;
      const idf = Math.log(1 + (passages.length - counts.size + 0.5) / (counts.size + 0.5));
      for (const [i, n] of counts) scores[i] += idf * n * (k1 + 1) / (n + k1 * (1 - b + b * lengths[i] / average));
    }
    return scores;
  };
}

/** Best articles first. An article scores as its best passage. */
export function topArticles(passages: Passage[], scores: ArrayLike<number>, count = TOP): string[] {
  const best = new Map<string, number>();
  passages.forEach(({ article }, i) => { if (scores[i] > (best.get(article) ?? -Infinity)) best.set(article, scores[i]); });
  return [...best].sort((a, b) => b[1] - a[1]).slice(0, count).map(([article]) => article);
}

export function searchScore(rows: { needed: string[]; found: string[] }[]) {
  const count = (test: (row: { needed: string[]; found: string[] }) => boolean) => rows.filter(test).length;
  return {
    questions: rows.length,
    rightArticleFirst: count(row => row.needed.includes(row.found[0])),
    rightArticleInTop5: count(row => row.found.some(id => row.needed.includes(id))),
    allArticlesInTop5: count(row => row.needed.every(id => row.found.includes(id)))
  };
}

/** Embeds once, then reads the vectors from .cache. */
async function vectors(name: string, texts: string[]): Promise<Float32Array[]> {
  const key = createHash('sha256').update(JSON.stringify([EMBEDDING_MODEL, texts])).digest('hex').slice(0, 16);
  const file = path.join(DIR, `${name}-${key}.f32`);
  let flat: Float32Array;
  try {
    const data = await readFile(file);
    flat = new Float32Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
  } catch {
    // About 4 characters per token; 3 keeps the estimate on the high side.
    const estimate = texts.reduce((sum, text) => sum + text.length, 0) / 3 * EMBEDDING_PRICE / 1e6;
    if (estimate > MAX_SPEND) throw new Error(`Embedding ${name} could cost $${estimate.toFixed(2)}, over the $${MAX_SPEND} limit`);
    const rows: number[][] = [];
    let tokens = 0;
    for (let i = 0; i < texts.length; i += 100) {
      const batch = await embed(texts.slice(i, i + 100), { timeout: 60_000, maxRetries: 3 });
      rows.push(...batch.vectors);
      tokens += batch.tokens;
    }
    console.log(`embedded ${name}: ${tokens} tokens, $${(tokens * EMBEDDING_PRICE / 1e6).toFixed(4)}`);
    flat = Float32Array.from(rows.flat());
    await writeFile(file, Buffer.from(flat.buffer));
  }
  const size = flat.length / texts.length;
  return texts.map((_, i) => flat.subarray(i * size, (i + 1) * size));
}

async function main() {
  const articles = await load<Article>('wix_kb_corpus');
  const whole = articles.map(({ id, contents }) => ({ article: id, text: contents }));
  // The app's own page splitter. The snapshot separates paragraphs with one line break.
  const split = articles.flatMap(({ id, title, contents }) =>
    chunkPage(`---\ntitle: ${title}\n---\n${contents.replace(/\n+/g, '\n\n')}`, id, '')
      .map(chunk => ({ article: id, text: `${chunk.title}\n\n${chunk.body}` })));
  const sets = { expertWritten: await load<Question>('wixqa_expertwritten'), simulated: await load<Question>('wixqa_simulated') };
  const methods: Record<string, { passages: Passage[]; rank: (set: string, i: number, question: string) => ArrayLike<number> }> = {};
  const byArticle = bm25(whole);
  const bySection = bm25(split);
  methods['keyword, whole articles'] = { passages: whole, rank: (_set, _i, question) => byArticle(question) };
  methods['keyword, split articles'] = { passages: split, rank: (_set, _i, question) => bySection(question) };
  if (process.argv.includes('--vector')) {
    if (!process.env.OPENAI_API_KEY) throw new Error('Set OPENAI_API_KEY in .env.local');
    const stored = await vectors('articles', split.map(passage => passage.text));
    const asked: Record<string, Float32Array[]> = {};
    for (const [set, questions] of Object.entries(sets)) asked[set] = await vectors(set, questions.map(item => item.question));
    methods['vector, split articles'] = {
      passages: split,
      // OpenAI vectors have length 1, so the dot product orders them like the app's cosine distance.
      rank: (set, i) => { const wanted = asked[set][i]; return stored.map(vector => { let sum = 0; for (let n = 0; n < wanted.length; n++) sum += vector[n] * wanted[n]; return sum; }); }
    };
  }
  const summary: Record<string, Record<string, ReturnType<typeof searchScore>>> = {};
  const missed: Record<string, Record<string, number[]>> = {};
  for (const [method, { passages, rank }] of Object.entries(methods)) {
    summary[method] = {};
    missed[method] = {};
    for (const [set, questions] of Object.entries(sets)) {
      const rows = questions.map((item, i) => ({ needed: item.article_ids, found: topArticles(passages, rank(set, i, item.question)) }));
      summary[method][set] = searchScore(rows);
      missed[method][set] = rows.flatMap((row, i) => row.found.some(id => row.needed.includes(id)) ? [] : [i]);
    }
  }
  console.log(JSON.stringify(summary, null, 1));
  const result = { source: SOURCE, articles: articles.length, passages: split.length, embeddingModel: methods['vector, split articles'] ? EMBEDDING_MODEL : null, summary, missed };
  await writeFile(path.join('evals', 'results', 'wixqa-search.json'), JSON.stringify(result) + '\n');
}

if (process.argv[1]?.replaceAll('\\', '/').endsWith('scripts/eval-wixqa.ts')) {
  main().catch(error => { console.error(error instanceof Error ? error.message : 'Evaluation failed'); process.exitCode = 1; });
}
