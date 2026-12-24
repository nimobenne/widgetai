# WidgetAI

A small AI assistant that any website can add with one script tag. It answers visitor questions using only that site's own content, links to the section it used, and declines everything else.

**Live:** [nimobenne.github.io](https://nimobenne.github.io) (chat button, bottom right) · [document search demo](https://chat-bot-widget-two.vercel.app/docs-demo) · [product page](https://chat-bot-widget-two.vercel.app)

![WidgetAI answering two questions from the InvenTree docs and declining an off-topic one](docs/demo.gif)

[Watch as video](docs/demo.mp4), 54 seconds, recorded on the live demo.

## What it does

- **Grounded answers.** Each site has a snapshot of its public pages. The assistant answers only from that snapshot and cites the section it used. Questions it cannot answer get a plain "not covered" reply with a link to the site's contact section.
- **Searches large document sets.** A small site fits in one prompt. For bigger ones the assistant searches first and answers from the best 6 sections. The demo covers 214 pages of InvenTree docs.
- **One embed, many sites.** Each site has its own config: allowed domains, greeting, starter questions and content. Requests carry signed tokens bound to the site and domain, so a copied script tag does not work elsewhere.
- **Hard cost caps.** Built to cost a few cents a day:
  1. a dedicated OpenAI project with prepaid credit and auto-recharge off,
  2. a kill switch,
  3. per-visitor limits (5 per minute, 30 per day) and 20 messages per chat,
  4. daily and monthly global caps,
  5. short answers, a small model, no retries.
  All limits are reserved in Postgres before any model call, and every check fails closed.
- **Private by design.** No IP addresses are stored (salted hashes only for rate limits). Questions are kept for 12 months without any visitor identity so answers can be improved.
- **Fits the host site.** The widget is dependency-free and runs in a Shadow DOM. It inherits the host's font, takes the accent colour from a data attribute, follows light and dark mode, and works with the keyboard and at phone width.
- **Stays current.** A weekly GitHub Action re-syncs the site snapshot and the owner's public GitHub projects.

## Results

An answer passes when it has the expected facts and cites the right section. A question the content does not cover passes when it is refused.

**Choosing the model.** 30 questions about two small sites, 3 runs each:

| Model | Passed | Cost per question | Median time |
| --- | --- | --- | --- |
| gpt-4o-mini | 26, 26, 26 | $0.00026 | 1.4 s |
| **gpt-6-luna** | 28, 29, 28 | $0.00007 | 0.9 s |

**Choosing the search.** 55 questions about the InvenTree docs, 5 of them not covered, 1 run each:

| Search | Right page in top 6 | Passed | Cost per question | Time, median / p95 |
| --- | --- | --- | --- | --- |
| Keyword (Postgres full text) | 35 of 50 | 31 of 55 | $0.00016 | 1.0 s / 2.9 s |
| **Vector (pgvector)** | 46 of 50 | 48 of 55 | $0.00012 | 1.3 s / 1.7 s |
| Both combined | 45 of 50 | 48 of 55 | $0.00014 | 1.3 s / 2.0 s |

Vector search stayed because combining added code and no correct answers. The other two are in commit `39e2611`. All 14 uncovered questions across both tests were refused by the chosen setup.

Limits of these numbers: the sets are small, the fact check looks for expected words, and the prompt was tuned on the 30 site questions. Search ran against a local Postgres, so live times differ. Saved answers are in [evals/results](evals/results).

### What broke and what changed

- **The model swap took chat offline for about 5 minutes.** A test call had shown that `gpt-6-luna` rejects `max_tokens`, so the code was updated. But production still had the old model name in a setting, and the old model rejects the new request. The first check after release caught it. The model setting now has a new name and a safe default.
- **The new model first scored 24 to 26.** It gave correct answers but also marked them as unanswered, so the code dropped them. A clearer rule for that marker fixed it.
- **Keyword search missed plain wording.** "Send something back for repair" shares almost no words with "Return Orders". Vector search finds it.
- **Still wrong:** 7 of 55, such as how to model labour costs (virtual parts) and how to plan for broken parts (attrition). The search did not bring up the right page for most of them.

## How it is built

```mermaid
flowchart LR
  Q[Question] --> C{Usage caps}
  C -- over --> L[Contact link]
  C -- ok --> S{Large docs?}
  S -- no --> P[Whole site snapshot]
  S -- yes --> V[6 nearest sections]
  P --> M[Model]
  V --> M
  M --> K{Known source cited?}
  K -- yes --> A[Answer with link]
  K -- no --> L
```

| Part | Choice |
| --- | --- |
| App and APIs | Next.js (App Router), TypeScript, on Vercel |
| Answers | OpenAI Chat Completions (`gpt-6-luna`), no tools |
| Document search | pgvector in Neon Postgres, `text-embedding-3-small` |
| Data | Neon Postgres: usage counters, a 12-month question log and the searchable docs |
| Widget | One plain JavaScript file, Shadow DOM, no dependencies |
| Quality | Node test runner (74 tests), CI on every push |

```
public/widget.js        the embeddable widget
app/api/chat            chat endpoint: validation, caps, answer
app/api/widget          config and signed-token endpoints
lib/limits.ts, store.ts cost caps and the Postgres store
lib/ai.ts               prompt, grounding and source checks
lib/search.ts           document search
evals/                  test questions and saved answers
sites/<siteId>/         per-site config and content snapshot
```

Technical details, environment variables and setup: [mdfiles/README.md](mdfiles/README.md).

## Run it locally

```sh
npm install
npm test
npm run dev
```

Without `DATABASE_URL` it uses an in-memory store. Chat needs `OPENAI_API_KEY`, `WIDGET_SIGNING_SECRET`, `IP_SALT` and `CHAT_ENABLED=true` (see `.env.example`).

## About

Built by [Nimo Benne](https://nimobenne.github.io) as a portfolio project. It is added to sites on request; there is no self-service sign-up.
