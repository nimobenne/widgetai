import assert from 'node:assert/strict';
import test from 'node:test';
import { bm25, searchScore, topArticles } from '../scripts/eval-wixqa';

const passages = [
  { article: 'a', text: 'connect a domain to your site' },
  { article: 'b', text: 'refund a payment' },
  { article: 'a', text: 'domain domain domain renewal' },
  { article: 'c', text: 'change your site language' }
];

test('keyword search ranks each article once, by its best passage', () => {
  const found = topArticles(passages, bm25(passages)('Domain for my SITE?'));
  assert.equal(found[0], 'a');
  assert.deepEqual([...found].sort(), ['a', 'b', 'c']);
  assert.equal(topArticles(passages, bm25(passages)('refund'), 1)[0], 'b');
});

test('a question that needs two articles only counts as complete with both', () => {
  assert.deepEqual(searchScore([
    { needed: ['a', 'b'], found: ['c', 'a'] },
    { needed: ['a', 'b'], found: ['b', 'a'] },
    { needed: ['d'], found: ['a'] }
  ]), { questions: 3, rightArticleFirst: 1, rightArticleInTop5: 2, allArticlesInTop5: 1 });
});
