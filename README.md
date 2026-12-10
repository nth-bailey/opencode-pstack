# opencode-pstack

Automated OpenCode port-forward of [poteto's `pstack` plugin](https://github.com/cursor/plugins/tree/main/pstack) (`cursor/plugins/pstack`), kept up to date automatically via GitHub Actions.

Instead of manually rewriting 60+ skills on every upstream release, `opencode-pstack` uses the same harness-adapter pattern that upstream uses for Claude Code:

1. Upstream `skills/`, `agents/`, `docs/guide/`, `README.md`, `LICENSE`, and `plugin.json` are synced into `bundle/` without hand-editing the skill prose.
2. Any skill that references Cursor tools, subagent fields, model slugs, or paths gets an injected pointer to [`docs/harness/opencode.md`](./docs/harness/opencode.md), which maps every Cursor name to OpenCode (`subagent`/`task`, `question`, `todowrite`, `skill`, `providerID/modelID#variant`, `~/.config/opencode/rules/pstack-models.md`, etc.).
3. Every sync runs strict validation checks: if poteto introduces a brand-new unmapped Cursor tool/model term, validation catches it and opens a labeled PR instead of silently breaking.

## Install

### OpenCode v2 (recommended — Git plugin)

```sh
opencode plugin add 'git+https://github.com/nth-bailey/opencode-pstack.git'
```

This loads `index.ts` directly, registering all pstack skills, subagents (`poteto-agent`, `comment-sicko`), slash commands (e.g. `/poteto-mode`, `/setup-pstack`, `/architect`, `/swarm`, `/arena`, `/interrogate`, `/how`, `/why`), and automatically injecting `~/.config/opencode/rules/pstack-models.md` into session context.

### File-based install (OpenCode v1 or manual `~/.config/opencode/`)

```sh
git clone https://github.com/nth-bailey/opencode-pstack.git
cd opencode-pstack
npm run install:local
```

Options:
- `npm run install:local -- --project /path/to/repo` — install into `<repo>/.opencode/`
- `npm run install:local -- --target /custom/dir` — install into a custom directory
- `npm run uninstall:local` — cleanly remove files installed by `opencode-pstack`

## Getting started in OpenCode

1. Run `/setup-pstack` to detect your configured OpenCode models and write `~/.config/opencode/rules/pstack-models.md`.
2. Use `/poteto-mode <your task>` for rigorous engineering workflows, or invoke individual skills like `/how`, `/why`, `/architect`, `/arena`, `/interrogate`, `/swarm`, `/tdd`, or `/no-comments`.

## Automated upstream port-forward

[`.github/workflows/sync-upstream.yml`](./.github/workflows/sync-upstream.yml) runs hourly (and on manual `workflow_dispatch`):

1. Checks the latest commit touching `pstack/` in `cursor/plugins` (`main`).
2. When a new upstream commit appears, runs `scripts/sync-pstack.mjs`, `npm run check`, and `npm test`.
3. Pushes to `sync/upstream-pstack` and opens (or updates) a Pull Request against `main`:
   - **Checks pass:** auto-merges (`squash` + deletes the sync branch).
   - **Checks fail** (e.g. upstream added an unmapped Cursor term or broke link integrity): labels the PR `needs-adapter-update` and leaves it open for manual adapter review.

## Manual sync & verification

```sh
npm run sync   # pull latest cursor/plugins/pstack into bundle/ and update upstream.json
npm run check  # verify adapter coverage, frontmatter, agents, commands, and relative links
npm test       # run unit tests
```

## License

MIT — upstream `pstack` content is copyright (c) Lauren Tan (`cursor/plugins/pstack`).
