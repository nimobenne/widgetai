export default function PrivacyPage() {
  return (
    <main className="site-shell" style={{ paddingTop: 56, paddingBottom: 80 }}>
      <a href="/">← WidgetAI</a>
      <h1 style={{ marginTop: 48, fontSize: 44 }}>Privacy</h1>
      <p style={{ maxWidth: 620, color: 'var(--muted)' }}>
        Questions sent to WidgetAI are logged without an IP address or identity for 12 months so Nimo can see what people ask and improve the answers. Questions asked before 25 December 2026 are deleted after 30 days. Please do not enter personal data in the assistant.
      </p>
      <p style={{ maxWidth: 620, color: 'var(--muted)' }}>
        If you use the handoff form, your optional name, email and question are sent once to the site owner via Telegram. WidgetAI does not store the handoff details. Only an anonymous daily count is kept. Telegram and the site owner receive the details so the owner can reply.
      </p>
    </main>
  );
}
