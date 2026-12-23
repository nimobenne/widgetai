import type { Metadata } from 'next';
import WidgetDemo from '../WidgetDemo';

export const metadata: Metadata = {
  title: 'Document search demo | WidgetAI',
  description: 'WidgetAI answering questions from more than 200 pages of InvenTree documentation, with a link to the section it used.'
};

export default function DocsDemoPage() {
  return (
    <main className="site-shell">
      <header className="topbar"><a className="wordmark" href="/">WidgetAI</a></header>
      <section className="intro">
        <h1>Ask 200 pages of documentation.</h1>
        <p className="lede">This assistant searches the InvenTree docs, answers from the sections it finds and links to them.</p>
      </section>
      <section className="demo-section" aria-labelledby="demo-title">
        <div><h2 id="demo-title">Ask about InvenTree</h2><p className="subtle">InvenTree is open-source inventory software. This is an unofficial demo, not made or endorsed by the InvenTree project. Docs version 1.7.7, copyright the InvenTree developers, used under the <a href="https://github.com/inventree/InvenTree/blob/master/LICENSE" target="_blank" rel="noreferrer">MIT licence</a>.</p></div>
        <WidgetDemo site="inventree-docs" label="Live assistant for the InvenTree docs" />
      </section>
      <footer className="page-footer"><p>A portfolio project by <a href="https://nimobenne.github.io" target="_blank" rel="noreferrer">Nimo Benne</a>.</p><span className="footer-links"><a href="https://github.com/nimobenne/widgetai" target="_blank" rel="noreferrer">Source on GitHub</a> · <a href="/privacy">Privacy</a></span></footer>
    </main>
  );
}
