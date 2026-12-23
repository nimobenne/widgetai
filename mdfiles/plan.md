# Plan: measured answers and document search

Goal: show with numbers how good the answers are, then make the assistant work on document sets too large for one prompt.

Today the whole site snapshot (max 14,000 characters) goes into every prompt. That is the baseline to beat.

## Steps

Status lives in the GitHub issues. Do them in this order.

1. Answer quality test on the current version (#7).
2. Document search over the InvenTree docs (MIT licence, about 230 pages) as a new demo site. The two live sites keep their current behaviour.
3. Compare search methods on quality, cost and speed; keep the winner.
4. README results, diagram and demo video.

## Choices

- Store: Postgres with pgvector in the existing Neon database. No new service.
- Search: keyword, vector, then both combined. Add reranking only if the test shows a need.
- Every OpenAI call, embeddings included, stays behind the existing cost reservation. Indexing runs from a script, never from a visitor request.

## Done

One command prints the scores, the README shows them with failures included, and the live demo answers from the InvenTree docs with correct sources.
