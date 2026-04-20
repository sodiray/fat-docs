---
title: Technical documentation
summary: Entry point for engineering documentation.
---

# Technical documentation

Engineering documentation for people working on the codebase. Organized into two canonical sub-areas:

- [**patterns/**](patterns/overview.md) — code conventions, rules, and architectural patterns engineers follow when writing code
- [**runbooks/**](runbooks/overview.md) — operational how-tos: local dev, deployment, debugging, onboarding

Standalone technical docs that don't fit either category can live directly at the top of `technical/`.

## Documents

- [**indexing.md**](indexing.md) — how `docs/` is turned into the SQLite index: chunking, embeddings, incremental updates, front matter, and the schema.
- [**search.md**](search.md) — how a query becomes ranked hits: two-stage retrieval, filter ordering, multi-query averaging, and excerpt stitching.
