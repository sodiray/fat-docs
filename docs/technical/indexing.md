---
title: Indexing
summary: How fat-docs turns a `docs/` folder into a searchable SQLite index — chunking, embeddings, incremental updates, and the tradeoffs behind each choice.
tags: [indexing, embeddings, architecture]
---

# Indexing

Indexing is the pipeline that turns a repo's `docs/` folder into the artifacts that `search_docs` queries against. It runs when the user invokes `fat-docs index` (CLI) or the `index_docs` MCP tool. The entry point is `runIndex` in `src/core/indexer.js`.

The pipeline, end to end:

1. Discover markdown files under `docs/`, respecting `docs/.docignore`.
2. For each file: parse front matter, compute content/tag/group hashes, skip if hidden.
3. Compare hashes against the last index run; re-embed only files whose content, tags, or groups changed.
4. For changed files: chunk by markdown heading, embed each chunk, store chunks + a doc-level average embedding.
5. Rebuild tag and group registries.

Everything lives in a SQLite database at `docs/.fat-docs/docs.db`. No separate vector store, no in-memory cache that has to warm up on service restart.

## Embeddings

fat-docs uses `nomic-ai/nomic-embed-text-v1.5` via `@huggingface/transformers`, loaded in fp16 with a 2048-token max length. The model is ~275MB, downloaded once to `~/.fat-docs/model-cache/` and shared across every project on the machine.

Two design choices matter:

- **Asymmetric prefixes.** Documents are embedded with `search_document: ` prepended to the input; queries are embedded with `search_query: `. The nomic model was trained with this convention and produces measurably better retrieval when it's honored. The prefixes are defined in `src/core/embeddings.js` and applied at both ingestion and query time.
- **Local, fp16, mean-pooled, L2-normalized.** Nothing leaves the machine. Normalization means we can use dot product as the similarity metric without re-normalizing at query time — the product of two unit vectors equals their cosine similarity.

The embedder is a long-lived pipeline held in module-level state. The first call loads the model (~5–10s cold start); every call after is a hot model invocation.

## Chunking by heading

Documents are split into chunks by markdown headings (`#` through `######`). Each heading starts a new chunk that runs until the next heading. If a document has no headings, the whole file becomes a single chunk with the filename (sans extension) as the section title.

Code fences are tracked so a `#` inside a triple-backtick block is not treated as a heading. That's the only "parsing" fat-docs does — no full Markdown AST, no sentence-level splitting, no overlap windows.

For each chunk, the text sent to the embedder is literally `"${section}\n\n${content}"`, truncated at 20,000 characters. The section heading is included in the embedded text because it carries strong topical signal, especially for short chunks.

### Why heading-level and not sentence-level?

Heading sections are the natural unit of a doc: a reader is going to jump to a section, not a sentence. Ranking at that grain makes results feel coherent, and it keeps the chunk count low — typical projects end up with a few hundred chunks, not tens of thousands. That matters because fat-docs scans chunk embeddings in-process during search (see `search.md`), and small chunk counts keep the scan fast without needing a specialized vector index.

## Incremental re-indexing

`indexed_files` stores a SHA-256 `content_hash` per file plus separate `tag_hash` and `group_hash` values. On each run:

- If any hash differs from what's stored, the file is re-embedded.
- If all three match, the file is skipped entirely.
- If a previously indexed path is no longer present (or now matches `.docignore`), its document and chunks are deleted.

Separating tag and group hashes from content means a front-matter-only edit (adding a tag, reclassifying a group) still triggers re-indexing — because tags and groups affect filter behavior — but does not waste compute re-embedding content that didn't change.

`--force` clears the whole database and reprocesses everything. It's the escape hatch for schema changes or when the user suspects the index is stale in ways the hash doesn't catch (e.g. an interrupted previous run).

## Document-level embeddings

After all chunks for a file are embedded, the indexer computes a simple mean of the chunk vectors and stores it on the `documents` row as `doc_embedding`. This is the key to making search cheap: see `search.md` for how it's used in the two-stage retrieval.

The doc embedding is not re-normalized after averaging at ingest time. That's fine for ranking because we compare against a normalized query vector and only care about the *order* of scores at the doc-prefilter stage, not their absolute magnitudes.

## Front matter

Front matter is YAML-delimited by `---` markers at the very top of the file. The indexer extracts three fields:

- `tags: [a, b]` — free-form, lowercased at indexing time, stored in `document_tags`.
- `groups: [x, y]` — taxonomy keys, same handling as tags but in `document_groups`.
- `hidden: true` — if present and truthy, the file is skipped entirely (not indexed, not counted).

Front matter is then stripped before the content is chunked, so heading detection starts at the real first heading and line numbers in search results point to the right lines in the stripped-content space. (Line numbers shown to users are relative to the post-frontmatter body, which matters if you jump by line number in an editor — open the file and count from the first real heading.)

## `.docignore`

`docs/.docignore` uses gitignore-style rules: `drafts/**`, `internal/*.md`, leading `!` for un-ignores. The matcher is built via `createDocIgnoreMatcher` in `src/core/docignore.js`. It's evaluated at both index time (don't embed) and search time (don't return hits from matched paths, even if they're still in the DB from a previous run).

Evaluating at search time as well means a rule added after indexing takes effect immediately without requiring a reindex. The asymmetry costs a bit of work per query but keeps the developer loop fast.

## Storage layout

Five tables carry the index:

- `documents` — one row per indexed file: path, title, chunk count, doc-level embedding BLOB.
- `chunks` — one row per heading section: path, section title, line range, order, content, embedding BLOB.
- `indexed_files` — bookkeeping for incremental runs: content/tag/group hashes plus `indexed_at`.
- `document_tags` / `document_groups` — many-to-many join tables.
- `tag_registry` / `group_registry` — derived tables (rebuilt on every run) used for fast existence checks and future UX.

Embeddings are stored as raw `Float32Array` buffers in SQLite BLOBs. No external vector index, no sqlite-vss extension, no pgvector. For the expected scale (hundreds to a few thousand chunks per project), the cost of loading candidate vectors into JS and running an in-process dot product is negligible — and it keeps the deploy model trivial: a single SQLite file per project, readable by any tool.

## Schema versioning

`index_metadata.schema_version` holds an opaque version string (currently `v1`) tracked in `src/core/db.js`. It bumps only when tables, columns, or indexes actually change — not on every package release. On open, a mismatch throws `DOCS_DB_SCHEMA_MISMATCH` with instructions to rebuild using `--force`. This deliberately surfaces migration events rather than silently corrupting data across incompatible schemas.
