# gutter -- agent notes

Local git diff / PR review UI with comments and LSP navigation. Read `docs/DESIGN.md` first; `src/shared/types.ts` (API types) and `src/core/contracts.ts` (service interfaces) are the contracts.

- Package manager: pnpm. In agent shells `pnpm` may resolve to a broken node-16 shim -- use `corepack pnpm ...`.
- `corepack pnpm test` (vitest), `corepack pnpm check` (tsc + svelte-check), `corepack pnpm build`.
- Run a single test file: `corepack pnpm vitest run src/core/git.test.ts`.
- Tests use real git repos in temp dirs and real `gopls` (skip with a message if missing) -- no mocking git or LSP.
- Server code: `node:http`, no framework. Web: Svelte 5 runes + Monaco (`web/src/lib/monaco.ts` is the only place for Monaco options, themes and workers; `editorcommands.ts` overrides Monaco's commands; private Monaco APIs are listed in `monaco-internals.d.ts`).
- Errors: throw `GutterError(code, message)` from `src/core/contracts.ts`; the server maps codes to HTTP statuses.
- Ported from margin (`~/worktrees/margin-gutter-reference`, read-only reference): anchoring (`anchor.ts`, `diff.ts`, `text.ts`), atomic writes/locks, server security checks.
- Comments: prefer self-documenting code; comment only non-obvious "why".
- Never use the em dash character in code or docs; use `--`.
