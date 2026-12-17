import type { Metadata } from 'next';
import { isAdmin } from '@/lib/adminAuth';
import { periodCounts } from '@/lib/adminStats';
import { listSites } from '@/lib/sites';
import { getStore, type StoredStats, type QuestionRow } from '@/lib/store';
import { messageCaps } from '@/lib/limits';
import { logFailure } from '@/lib/observability';
import { login, logout } from './actions';
import './admin.css';

export const metadata: Metadata = { title: 'WidgetAI admin', robots: { index: false, follow: false } };
export const dynamic = 'force-dynamic';

export default async function AdminPage({ searchParams }: { searchParams: Promise<{ error?: string; unanswered?: string }> }) {
  const params = await searchParams;
  if (!await isAdmin()) return <main className="site-shell admin">
    <h1>WidgetAI admin</h1>
    <form action={login} className="admin-login">
      <label>Username<input name="user" autoComplete="username" required /></label>
      <label>Password<input name="pass" type="password" autoComplete="current-password" required /></label>
      {params.error && <p role="alert">{params.error === 'limited' ? 'Too many tries, wait 15 minutes.' : 'Wrong username or password, or admin is unavailable.'}</p>}
      <button type="submit">Log in</button>
    </form>
  </main>;

  let data: { stats: StoredStats; questions: QuestionRow[]; sites: Awaited<ReturnType<typeof listSites>>; caps: ReturnType<typeof messageCaps> } | undefined;
  try {
    const store = getStore();
    data = { stats: await store.readStats(), questions: await store.readQuestions(), sites: await listSites(), caps: messageCaps() };
  } catch (error) { logFailure('/admin', error, 'db'); }
  const now = new Date();
  const today = now.toISOString().slice(0, 10);
  const count = (key: string) => data?.stats.counters.find(row => row.key === key)?.count ?? 0;
  const unanswered = params.unanswered === '1';
  return <main className="site-shell admin">
    <header className="admin-head"><h1>WidgetAI admin</h1><form action={logout}><button type="submit">Lock</button></form></header>
    <form method="get" className="admin-controls">
      <label><input type="checkbox" name="unanswered" value="1" defaultChecked={unanswered} /> Unanswered only</label>
      <button type="submit">Refresh</button>
    </form>
    <p>All dates and daily windows use UTC. Loads on open and Refresh.</p>
    {!data ? <p role="alert">Stats are unavailable. Check the server configuration and try Refresh.</p> : <>
      <p>Shared message caps across all sites: today {count(`global:day:${today}`)} / {data.caps.dailyCap}; calendar month {count(`global:month:${today.slice(0, 7)}`)} / {data.caps.monthlyCap}. Reservations include failed or rejected model requests.</p>
      {data.sites.map(site => {
        const daily = data.stats.daily.filter(row => row.site_id === site.siteId);
        const messages = periodCounts(daily, 'questions', now);
        const handoffs = periodCounts(daily, 'handoffs', now);
        const questions = data.questions.filter(row => row.site_id === site.siteId && (!unanswered || !row.answered));
        return <section className="admin-site" key={site.siteId}>
          <h2>{site.name} <small>({site.siteId})</small></h2>
          <div className="admin-table"><table><caption>Activity counts</caption><thead><tr><th scope="col">Metric</th><th scope="col">Today</th><th scope="col">7 days</th><th scope="col">30 days</th></tr></thead>
            <tbody><tr><th scope="row">Messages</th><td>{messages.today}</td><td>{messages.week}</td><td>{messages.month}</td></tr>
              <tr><th scope="row">Handoffs</th><td>{handoffs.today}</td><td>{handoffs.week}</td><td>{handoffs.month}</td></tr></tbody></table></div>
          <p>Handoff cap reserved today: {count(`handoff:site:day:${site.siteId}:${today}`)} / 20. Each IP hash can reserve 3 per UTC day across all sites.</p>
          <div className="admin-table"><table><caption>Question log · last 30 UTC days</caption><thead><tr><th scope="col">Question</th><th scope="col">Answered</th><th scope="col">Date (UTC)</th></tr></thead>
            <tbody>{questions.map((row, i) => <tr key={i}><td className="admin-question">{row.question}</td><td>{row.answered ? 'Yes' : 'No'}</td><td><time dateTime={row.created_at.toISOString()}>{row.created_at.toISOString().replace('T', ' ').slice(0, 19)}</time></td></tr>)}</tbody>
          </table>{questions.length === 0 && <p>No questions in this view.</p>}</div>
        </section>;
      })}
    </>}
  </main>;
}
