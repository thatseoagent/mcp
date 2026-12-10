# tsa-mcp

## What this is

An MCP server (xmcp, Node 24) that exposes SEO analysis tools over HTTP on
`http://127.0.0.1:3737/mcp`, running locally with the Operator's own Google credentials.

## Commands

- `pnpm dev`: dev server (xmcp) on port 3737.
- `pnpm build` then `pnpm start`: production build and launcher.
- `pnpm verify`: typecheck, lint, unit and e2e suites.
- `pnpm test`: unit suite only (offline).
- `pnpm db:generate`: generate Drizzle migrations.
- `pnpm mcp-auth`: Google login (runs `dist/login.cjs`, so build first).

Setup from a clean machine: see `docs/setup.md`.

The e2e suite (`pnpm verify`, `pnpm test:e2e`) binds port 3737: stop the dev
server first.

## Agent skills

### Issue tracker

Issues live in GitHub Issues on `thatseoagent/mcp`, managed with the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Default vocabulary: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `GLOSSARY.md` + `docs/adr/` at the repo root. See `docs/agents/domain.md`.

### Ported code

`src/lib/analyzers/` and most of `src/lib/` came out of the retired web app
verbatim, comments included. Their references to `#337`-style issues, to
`lib/utils/…` paths and to modules that did not travel are explained in
`docs/agents/ported-code.md`. Read it before "fixing" a pointer that does not
resolve.

## Before committing

`pnpm verify` runs typecheck, lint, the unit suite and the e2e suite. Run it
before a commit message claims anything about any of them.

A versioned `pre-commit` hook in `.githooks/` refuses a commit that does not
typecheck or lint. Enable it in a fresh clone with `pnpm hooks`.
