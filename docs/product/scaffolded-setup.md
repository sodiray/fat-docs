---
title: Scaffolded project setup
summary: What running `fat-docs init` does to your repo, and the canonical docs layout it establishes.
tags: [setup, onboarding, structure]
---

# Scaffolded project setup

`fat-docs init` is interactive. It walks a user through everything needed to make semantic docs search work in a project, explains each step before touching any file, and never overwrites existing content — every write is detect-and-skip. The goal is that a new contributor to your repo can run the command, answer a handful of yes/no prompts, and end up with a project that looks exactly like every other fat-docs project on their machine.

## What init produces

After accepting all the prompts, the project has:

- A `docs/` folder with a canonical substructure
- A `.mcp.json` entry pointing the user's MCP client at the background service
- A `docs/.fat-docs/` entry in `.gitignore` so the local index stays out of version control
- An optional instructions block in `CLAUDE.md` and `AGENTS.md` that tells coding agents the docs search tool exists and how to use it
- An optional `groupings` skill installed into `.claude/`, `.codex/`, and `.cursor/` — each per-agent skill is opt-in

None of this is magic. Every file is plain markdown or JSON that the user can read, edit, and commit.

## The canonical `docs/` layout

The scaffold establishes an opinionated base structure:

```
docs/
├── product/
│   └── overview.md          # what the product does, who it's for
└── technical/
    ├── overview.md          # entry point for engineering docs
    ├── patterns/
    │   └── overview.md      # code conventions and architectural patterns
    └── runbooks/
        └── overview.md      # operational how-tos
```

Each `overview.md` describes its folder's purpose and acts as a mini-index. The user is expected to add real documents under these folders as the project grows, and to keep the overviews up to date as a table of contents.

Why opinionated? Because generic tooling — onboarding flows, agent-driven review, `/dev`-style commands — benefits from a predictable place to look. Anyone landing in the repo knows `technical/patterns/` is where conventions live and `technical/runbooks/` is where "how do I deploy this" lives, regardless of which project they're in.

Users are free to add other top-level folders (`architecture/`, `business/`, `api/`, whatever the project needs). fat-docs only cares about the ones it scaffolded and will only recreate those specific files on re-runs.

## The two files users maintain themselves

fat-docs expects two files to exist (eventually) that it does not create:

- **`docs/outline.md`** — a complete table of contents: every non-hidden doc, grouped by top-level folder, with a one-line summary and a relative link. No editorial judgment, just an exhaustive index.
- **`docs/guide.md`** — docs grouped by the taxonomy keys in `docs/groupings.md`, with the 3–5 most relevant docs per group. Agents read this first when looking for "what's the right doc for X".

These are maintained by the user's coding agent via the memory-file block that `init` appends to `CLAUDE.md`/`AGENTS.md`. When the agent edits docs, the block instructs it to keep both files current.

## The groupings skill

Separately, `init` can install a `groupings` skill for each coding agent. Invoking the skill produces `docs/groupings.md` — a taxonomy the agent uses when writing `groups:` front matter on new docs and when maintaining `guide.md`. The skill is opt-in per agent and idempotent: it skips any agent whose skill file already exists.

The user workflow:

1. Run `init` and say yes to the groupings skill for their agents of choice.
2. In their agent, invoke the `groupings` skill to generate `docs/groupings.md`.
3. Write or edit docs with `groups: [key1, key2]` front matter.
4. Query with `{ groups: ["key1"] }` to filter search to a specific area.

If the taxonomy drifts over time, re-invoking the skill regenerates `groupings.md` from the current doc set.

## Per-machine versus per-project state

init installs two kinds of state. Per-project state lives in the repo (`docs/`, `.mcp.json`, memory-file blocks, skill files) and is committed. Per-machine state lives under `~/.fat-docs/` (the staged package, the downloaded embedding model, the port file) and is shared across every project on that machine. The first `init` on a machine installs the background service; subsequent `init` calls reuse it.

This split is why running `init` in a fresh project is fast: the 275MB model and the MCP service are already there from the last project.
