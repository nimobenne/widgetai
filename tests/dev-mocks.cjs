// Local browser verification only: no credentials, external sends or database connections.
process.env.CHAT_ENABLED = 'true';
process.env.OPENAI_API_KEY = 'test-key';
process.env.WIDGET_SIGNING_SECRET = 'local-browser-test-signing-secret';
process.env.IP_SALT = 'local-browser-test-ip-salt';
process.env.TELEGRAM_BOT_TOKEN = 'test-bot';
process.env.TELEGRAM_CHAT_ID = 'test-chat';
process.env.ADMIN_USER = 'test-admin';
process.env.ADMIN_PASS = 'test-password';
process.env.HUB_STATS_KEY = 'local-browser-test-hub-key-at-least-24';
delete process.env.DATABASE_URL;
delete process.env.VERCEL;
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, options) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url.startsWith('https://api.openai.com/')) {
    return Response.json({ id: 'test-completion', object: 'chat.completion', created: 0, model: 'test-model', choices: [{ index: 0, message: { role: 'assistant', content: '[[unanswered]]' }, finish_reason: 'stop' }] });
  }
  if (url.startsWith('https://api.telegram.org/')) return Response.json({ ok: true, result: { message_id: 1 } });
  if (!url.startsWith('http://localhost:3100/') && !url.startsWith('http://127.0.0.1:3100/')) throw new Error('External network blocked by local browser fixture');
  return realFetch(input, options);
};
