---
title: Search
summary: How a query turns into ranked hits — two-stage retrieval, filter ordering, multi-query averaging, and excerpt stitching.
tags: [search, retrieval, architecture]
---

# Search

Search is the read path that answers `search_docs` calls. It lives in `src/core/search.js` and is exposed through both the MCP tool (`search_docs`) and the CLI (`fat-docs search`). Both surfaces share the same code; they differ only in how the input arrives.

The whole pipeline runs in-process, backed by the SQLite index. There is no external vector database, no network call. A cold query (after service boot) takes roughly as long as the first embedding call; warm queries are sub-100ms on typical projects.

## Two-stage retrieval

The central design decision is a two-stage retrieval: filter and rank documents first, then rank chunks within the top documents. Stages:

1. **Filter documents.** Apply `path_filter`, `tags`, `groups`, and `.docignore` to produce a candidate document set. This happens in SQL where possible (joins against `document_tags`, `document_groups`) and in JavaScript for `.docignore`.
2. **Score documents.** For each surviving document, compute `dotProduct(query_embedding, doc_embedding)`. Sort descending.
3. **Take the top `K_docs`.** `K_docs = clamp(top_k * 10, [20, 100])`. This is the "doc prefilter" — enough documents to give chunk ranking real choice, small enough that loading their chunks into memory stays cheap.
4. **Load chunks for those documents.** A single `WHERE path IN (…)` query.
5. **Score chunks.** For each loaded chunk, compute `dotProduct(query_embedding, chunk_embedding)`. Sort descending, take `top_k`.

The constants are `DOC_PREFILTER_MIN = 20`, `DOC_PREFILTER_MAX = 100`, `DOC_PREFILTER_MULTIPLIER = 10` in `src/core/search.js`.

### Why two stages

Without the prefilter, every query would score every chunk. On a doc set of hundreds of files and thousands of chunks that's fine; on a doc set of tens of thousands of chunks it would start to sting. Doc-level embeddings compress each file to a single vector, so the first pass scans the number of *documents*, not chunks.

The prefilter widening (`top_k * 10`) exists because a document whose average embedding scores mediocrely can still contain the single best chunk. Pulling ten documents per requested result gives chunk ranking room to surprise you. The `[20, 100]` clamp keeps the working set bounded regardless of what the caller asks for.

## Filter ordering

Filters are applied in a specific order, each short-circuiting the rest:

1. `filters` (aka `path_filter`) — translated to SQL `WHERE path = ? OR path LIKE 'prefix/%'`. Runs against the `documents` table.
2. `tags` — SQL join to `document_tags`. Any-of semantics: a doc matches if it has any of the requested tags.
3. `groups` — SQL join to `document_groups`. Same any-of semantics.
4. `.docignore` — in-process filter on the surviving paths.

If any stage produces an empty set, search returns `[]` immediately without embedding the query. That matters because embedding is the single most expensive operation in the request path (~30–100ms warm); filters cheap enough to run first save that cost when the caller over-constrains.

Path filtering by prefix rather than glob is a deliberate simplification: paths in the index are all relative to `docs/`, and "give me everything under `technical/runbooks/`" is the realistic use case. Anything more expressive belongs in `.docignore` or front-matter tags.

## Query embedding and multi-query averaging

The query passes through `buildQueryEmbedding` in `src/core/search.js`. Two input shapes are supported:

- **Single string.** Embedded once with the `search_query: ` prefix (the asymmetric convention `nomic-embed-text-v1.5` expects; see `indexing.md`). The resulting vector is used as-is.
- **Array of strings.** Each string is embedded separately, the vectors are summed component-wise, divided by the count, and then L2-normalized. The result is a single unit vector that represents the mean direction of the inputs.

Multi-query averaging is what lets callers express "here are three phrasings of the thing I mean" without having to run three searches and merge them. The averaged vector tends to emphasize dimensions the phrasings agree on and dampen dimensions unique to any single one — often better recall than any individual query would produce.

Empty or non-string entries are dropped. If nothing survives, search short-circuits to `[]` before hitting the DB.

## Similarity metric

Similarity is dot product, computed manually in a tight loop over the two float arrays. Because both the query vector and all stored embeddings are L2-normalized, dot product equals cosine similarity. There's no BM25 blend, no reranker, no hybrid dense-sparse — just one metric, same at both stages.

Scores reported to callers are the raw chunk-level dot products, rounded to six decimals for display. They're not probabilities or percentages; they're ordinal. Comparing scores across queries is meaningless, but within a single query a higher score means a closer match.

## Excerpt stitching

Raw chunks are heading sections, which can be long. The returned `excerpt` is a compact `Prev: … Match: … Next: …` string:

- **Prev** — the tail of the chunk immediately before the match in the same document (up to 120 characters, whitespace-collapsed). Empty if the match is the document's first chunk.
- **Match** — the head of the matching chunk (up to 220 characters, whitespace-collapsed).
- **Next** — the head of the chunk immediately after the match (up to 120 characters). Empty if the match is the last chunk.

This gives callers enough context to tell whether the hit is what they want, without requiring them to open the file. For the full content, `line_start` and `line_end` point at the exact range in the on-disk file.

Stitching is purely display — it does not influence ranking. The match chunk was already chosen before stitching happens.

## Error surfaces

Two errors are exposed by code, so callers (the MCP tool, the CLI) can handle them specifically:

- **`DOCS_INDEX_MISSING`** — no documents in the database. Returned when the user calls `search_docs` before running `fat-docs index`. The CLI turns this into a friendly "run `fat-docs index`" message; the MCP tool returns it as a structured error so the agent can invoke `index_docs` to recover automatically.
- **`DOCS_DB_SCHEMA_MISMATCH`** — the SQLite file's schema version doesn't match what the running service expects. Returned when a user upgrades fat-docs across a schema change without rebuilding. The fix is `fat-docs index --force`.

Both errors are thrown from `openDb` / `hasNodeIndex` before any embedding cost is incurred.

## What search does not do

- **No reranker.** There's no cross-encoder pass over the top chunks. The dense vector score is the final score.
- **No relevance feedback.** The service is stateless between requests.
- **No cross-project results.** Every request carries an `X-Docs-Dir` header that scopes it to exactly one project's index. The shared background service is multi-tenant; each query sees exactly one tenant.
- **No fuzzy path matching.** `path_filter: "runbooks"` matches `runbooks` and `runbooks/...` exactly; it does not match `technical/runbooks/...`. Pass the full prefix.
