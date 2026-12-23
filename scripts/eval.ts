import { readFile } from 'node:fs/promises';
import { runAssistant } from '../lib/ai';
import { evalModel, runQuestions } from '../lib/evalRun';
import type { Question } from '../lib/evalScore';
import { getSite } from '../lib/sites';

async function main() {
  if (!process.env.OPENAI_API_KEY) throw new Error('Set OPENAI_API_KEY in .env.local');
  const questions: Question[] = JSON.parse(await readFile('evals/site-questions.json', 'utf8'));
  const sites = new Map(await Promise.all([...new Set(questions.map(item => item.site))].map(async id => [id, (await getSite(id))!] as const)));
  await runQuestions(`sites-${evalModel()}`, questions, id => sites.get(id)!, runAssistant);
}
main().catch(error => { console.error(error instanceof Error ? error.message : 'Evaluation failed'); process.exitCode = 1; });
