<!-- docs-search:begin (do not remove this marker) -->
## Docs search

This project's `docs/` folder can be indexed for semantic search. The MCP tools are exposed under the `docs` server.

- Use the `search_docs` MCP tool to find relevant docs by topic. Filter by `path_filter`, `tags`, or `groups` when useful. If `search_docs` returns `DOCS_INDEX_MISSING`, the index hasn't been built yet — run `fat-docs index` from the project root, then try again.
- Before scanning `docs/` manually, check `docs/outline.md` (full index) and `docs/guide.md` (grouped routing) — they're the fastest way to locate the right doc.

### Canonical structure

The `docs/` folder follows a canonical layout — each subfolder's `overview.md` describes its purpose and links to its contents:

- `docs/product/` — product-level documentation
- `docs/technical/patterns/` — code conventions and patterns
- `docs/technical/runbooks/` — operational how-tos

### Maintaining the structure files

`docs/outline.md` and `docs/guide.md` are yours to maintain. They may not exist yet on a fresh project; if you're the first to touch docs after setup, create them.

- **`docs/outline.md`** — every non-hidden doc, grouped by top-level folder, with title + one-line summary + relative link. No editorial judgment; it's a complete table of contents.
- **`docs/guide.md`** — docs grouped by the keys in `docs/groupings.md`, 3–5 most-relevant docs per group. If `docs/groupings.md` doesn't exist yet, invoke the `groupings` skill to generate it first, then write `guide.md` from it.

When you add, rename, remove, or substantially rewrite a doc:
- Update `docs/outline.md` so every doc still appears.
- Update `docs/guide.md` for the relevant group section.
- Add YAML front matter to the doc: `title`, `summary`, `groups` (keys from `docs/groupings.md`), and optional free-form `tags`.

To (re)generate `docs/groupings.md` from scratch — e.g., the doc set has evolved significantly — invoke the `groupings` skill.
<!-- docs-search:end -->
