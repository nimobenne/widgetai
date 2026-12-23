export interface Question { id: string; site: string; ask: string; must?: string[][]; source?: string[]; refuse?: boolean }
export interface Answer { message: string; sources: { url: string }[]; answered: boolean }

export const sourceMatches = (url: string, expected: string[]) => expected.some(item =>
  item.startsWith('http') ? url === item : url.split('#')[0].endsWith(`/en/stable/${item}`));

/** Each `must` group needs one of its phrases as whole words; a phrase may continue as a longer word (expir -> expired). */
function hasPhrase(text: string, phrase: string): boolean {
  const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const end = phrase.length <= 3 ? '(?![\\p{L}\\p{N}])' : '';
  return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}${end}`, 'iu').test(text);
}

export const factsPresent = (question: Question, text: string) =>
  (question.must ?? []).every(group => group.some(phrase => hasPhrase(text.replace(/’/g, "'"), phrase)));

export function score(question: Question, answer: Answer) {
  if (question.refuse) return { pass: !answer.answered, facts: null, source: null, refusal: !answer.answered };
  // A phrase that only appears inside a URL does not count as the answer.
  const text = answer.message.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1');
  const facts = answer.answered && factsPresent(question, text);
  const source = answer.answered && answer.sources.some(item => sourceMatches(item.url, question.source ?? []));
  return { pass: facts && source, facts, source, refusal: null };
}

export function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length ? sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)] : 0;
}
