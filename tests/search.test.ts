import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import OpenAI from 'openai';
import { runAssistant } from '../lib/ai';
import { chunkPage } from '../lib/docChunks';
import { factsPresent, percentile, score, type Question } from '../lib/evalScore';
import { fuse, searchDocs } from '../lib/search';
import { getSite } from '../lib/sites';
import { localDatabase } from '../scripts/eval-docs';
import { indexSite } from '../scripts/docs-index';

const base = 'https://docs.inventree.org/en/stable/';
const page = `---
title: Stock Expiry
---

## Stock Expiry

Stock can [expire](./x.md). {{ image("a.png") }}

### Set Date

Enable {{ globalsetting("STOCK_ENABLE_EXPIRY", short=True) }} first.

\`\`\`bash
# not a heading
\`\`\`

### Set Date

Second section.
`;

test('pages split at headings with published anchors and without macros or links', () => {
  const chunks = chunkPage(page, 'stock/expiry.md', base);
  assert.deepEqual(chunks.map(chunk => chunk.url), [`${base}stock/expiry/#stock-expiry`, `${base}stock/expiry/#set-date`, `${base}stock/expiry/#set-date_1`]);
  assert.equal(chunks[0].body, 'Stock can expire.');
  assert.match(chunks[1].body, /^Enable `STOCK_ENABLE_EXPIRY` first\.[\s\S]*# not a heading/);
  assert.equal(chunkPage('# A\n\ntext', 'stock/index.md', base)[0].url, `${base}stock/#a`);
  assert.ok(chunkPage(`# A\n\n${'word '.repeat(2000)}`, 'a.md', base).every(chunk => chunk.body.length <= 1500));
});

test('fusion rewards a passage found by both searches', () => {
  assert.deepEqual(fuse([[{ id: 'a' }, { id: 'b' }], [{ id: 'c' }, { id: 'b' }]]).map(row => row.id), ['b', 'a', 'c']);
});

test('search runs on real Postgres SQL, stays inside one site and re-indexing only changes what changed', async t => {
  const query = await localDatabase();
  const site = (await getSite('inventree-docs'))!;
  const axis = (n: number) => Array.from({ length: 1536 }, (_, i) => i === n ? 1 : 0);
  const chunks = [
    { url: `${base}a/`, title: 'Backup', body: 'Run invoke backup to save your data.' },
    { url: `${base}b/`, title: 'Labels', body: 'Print a label for a part.' }
  ];
  const embedTexts = async (texts: string[]) => texts.map(text => axis(text.startsWith('Backup') ? 0 : 1));
  assert.deepEqual(await indexSite(query, site, chunks, embedTexts), { total: 2, added: 2, removed: 0 });
  await indexSite(query, { ...site, siteId: 'other' }, [{ url: 'https://other.example/', title: 'Backup', body: 'backup backup' }], embedTexts);

  const embedQuestion = async () => ({ vectors: [axis(1)], tokens: 3 });
  assert.deepEqual((await searchDocs(query, site.siteId, 'How do I make backups?', 'keyword')).chunks.map(chunk => chunk.title), ['Backup']);
  assert.equal((await searchDocs(query, site.siteId, 'sticker', 'vector', embedQuestion)).chunks[0].title, 'Labels');
  const combined = await searchDocs(query, site.siteId, 'backup', 'combined', embedQuestion);
  assert.equal(combined.embeddingTokens, 3);
  assert.ok(combined.chunks.every(chunk => chunk.url.startsWith(base)));
  assert.deepEqual((await searchDocs(query, site.siteId, "?!' | &", 'keyword')).chunks, []);
  assert.deepEqual(await indexSite(query, site, chunks.slice(0, 1), async () => { throw Error('Unexpected embedding call'); }), { total: 1, added: 0, removed: 1 });

  process.env.OPENAI_API_KEY = 'test-key';
  let prompt = '';
  t.mock.method(OpenAI.Chat.Completions.prototype, 'create', async (params: Record<string, any>) => {
    prompt = params.messages[0].content;
    return { choices: [{ message: { content: `Run invoke backup. [Backup](${base}a/)` } }] };
  });
  const answer = await runAssistant(site, { message: 'How do I make a backup?' }, { query, method: 'keyword' });
  assert.equal(answer.sources[0].url, `${base}a/`);
  assert.match(prompt, /Run invoke backup to save your data/);
  assert.doesNotMatch(prompt, /other\.example/);
  const nothing = await runAssistant(site, { message: 'zebra' }, { query, method: 'keyword' });
  assert.equal(nothing.answered, false);
});

test('answers score on facts, source and refusal separately', () => {
  const question: Question = { id: 'q', site: 's', ask: '', must: [['70']], source: ['stock/availability/'] };
  const sources = [{ url: `${base}stock/availability/#available` }];
  assert.equal(score(question, { message: '70 are available.', sources, answered: true }).pass, true);
  assert.equal(score(question, { message: '170 are available.', sources, answered: true }).facts, false);
  assert.equal(score(question, { message: '70', sources: [{ url: `${base}stock/` }], answered: true }).source, false);
  assert.equal(score({ ...question, refuse: true }, { message: 'Sure!', sources, answered: true }).pass, false);
  assert.equal(percentile([1, 2, 3, 4], 0.5), 2);
});

test('every site question is answerable from the snapshot it cites', async () => {
  const questions: Question[] = JSON.parse(await readFile('evals/site-questions.json', 'utf8'));
  assert.equal(questions.length, 30);
  for (const question of questions.filter(item => !item.refuse)) {
    const { content } = (await getSite(question.site))!;
    assert.ok(question.source!.every(url => content.includes(`](${url})`)), `${question.id}: cited section is gone`);
    assert.ok(factsPresent(question, content), `${question.id}: fact is gone`);
  }
});
