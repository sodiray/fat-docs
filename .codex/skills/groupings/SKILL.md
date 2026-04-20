---
name: "groupings"
description: "Interactively generate docs/groupings.md by clustering the project's docs into sensible groups."
metadata:
  short-description: "Generate docs/groupings.md"
---

# Groupings

Your job: produce `docs/groupings.md`, a taxonomy of groups that docs in this project can be categorized under. The user uses these groups in front matter (`groups: [...]`) and to organize `docs/guide.md`.

## Steps

1. **Read every markdown file under `docs/`.** Respect `docs/.docignore` if present. Skip files whose front matter has `hidden: true`. Note each doc's path, title, and rough subject.

2. **Cluster the docs into 5–15 groups.** Each group is a lowercase key (e.g., `agents`, `billing`) plus a one-line description. Guidelines:
   - Groups are conceptual; they don't have to match folder structure.
   - Cover distinct work areas, not 1:1 with docs.
   - No "everything" catch-all group.
   - Keys should be short, single words when possible, kebab-case if multi-word.

3. **Propose the groupings to the user** in this format:
   ```
   - agents — Working on agent behavior or lifecycle
   - governance — Working on approvals, safety, or policy
   ```
   Ask whether to merge, split, rename, add, or remove any.

4. **Iterate** until the user confirms.

5. **Write `docs/groupings.md`** using this format:
   ```markdown
   # Groupings

   Each key below is a grouping a doc can declare in its front matter
   (`groups: [key1, key2]`). Used by `docs/guide.md` for routing.

   - `agents` — Working on agent behavior or lifecycle
   - `governance` — Working on approvals, safety, or policy
   ```

6. **Do not touch anything else.** Not front matter on existing docs, not `outline.md`, not `guide.md`. Only write `docs/groupings.md`.

## If `docs/groupings.md` already exists

Read it first. Propose additions, removals, and renames rather than starting over.
