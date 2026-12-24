# WidgetAI

Embeddable site assistant. One script tag on any site; answers only from that site's content, cites sections, refuses everything else. Nimo's portfolio project. First tenant: his personal site nimobenne.github.io (`sites/nimo`). Second: the product page itself (`sites/widgetai`). Third: hookwerk.ca (`sites/hookwerk`, Hookwerk sells this as a paid add-on; a message cap per site, #13, comes before the first client).

Setup, env vars, adding a site, embed snippet: `mdfiles/README.md`.

## Stack

Next.js App Router + TypeScript on Vercel Hobby (project `chat-bot-widget`, host chat-bot-widget-two.vercel.app). OpenAI chat completions, no tools. Neon Postgres (project `dayfold`, database `widgetai`) holds only usage counters, anonymous daily totals and a 12-month question log (30 days for hookwerk, see `SHORT_RETENTION_SITES`). Site config and content snapshots live in the repo under `sites/<siteId>/`.

## Rules

- Admin login: 5 failed tries per IP per 15 min (`lib/adminLoginLimit.ts`, in-memory). Security pass 2026-12-17: issue #4.

- Cost must stay hard-capped. Layers: dedicated OpenAI project key with prepaid credit and auto-recharge off; `CHAT_ENABLED` kill switch (anything but `true` = off); per-IP, per-session, daily and monthly caps reserved in Postgres before any OpenAI call; checks fail closed. Never add a path that calls OpenAI before the reservation.
- Answers come only from the site snapshot, or from `doc_chunks` for a site with a `docs` setting. No outside knowledge, no tools.
- A change to the prompt, model or search gets scored with `npm run eval` and `npm run eval:docs` first (`mdfiles/README.md`).
- Production builds run `vercel-build`: schema, docs index, then `next build`. The model is set in code (`DEFAULT_MODEL`); `CHAT_MODEL` overrides it. After a model or request change, ask one live question right after deploy, on a page opened with `?widgetai-test=1` so it stays out of the question log.
- Store no IPs (salted hash only), no session ids in the question log, nothing personal. Never log prompts, tokens or upstream bodies.
- With `data-lead` (Hookwerk) contact details go straight to the host site's own endpoint and never reach WidgetAI.
- Without `data-lead`, handoff names, emails and questions go to Telegram only and are never stored by WidgetAI; only anonymous daily handoff counts are stored.
- No phone numbers or private contact details anywhere in the app or site snapshots.
- Widget stays dependency-free, Shadow DOM, no innerHTML of untrusted text. Keep the server contract stable: `GET /api/widget/config`, `POST /api/widget/token/refresh`, `POST /api/chat`.
- Public repo `nimobenne/widgetai` (fresh history; old private history archived as `nimobenne/chatBotWidget`). Work is tracked as GitHub issues there; fix commits say `Fixes #N`. Never commit secrets or personal data: the repo is public.

## Check and vital flows

`npm run check` runs typecheck and tests. There is no lint script.

Run it before every deploy.

1. `widget.js` loads; `/api/widget/config` returns for site nimo.
2. `/api/chat` answers in-scope with a citation, refuses out-of-scope.
3. Caps fail closed (`CHAT_ENABLED` not `true` = chat off).
4. Handoff reaches Telegram (blocked by #2).
5. `/api/admin/summary` returns 401 without key.
