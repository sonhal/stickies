# Plan: what's still open

Phases 0–6 of the original plan (GraphQL data layer, field registry, query engine, views, writes, kanban board,
epics) are done, along with later additions such as comments, descriptions, labels, delete and editing kiosks.
The README documents how all of that works. This file lists only the work that hasn't been done yet. The full
original plan is in git history (`git log -- PLAN.md`).

## 1. Check the GitLab shapes against a real instance

The board was built without access to a real GitLab. The GraphQL shapes for work items, custom fields, statuses
and mutations are best guesses for GitLab 18.x and are marked `VERIFY(phase0)` in
`src/lib/server/gitlab/queries.ts`, `normalize.ts` and `mutations.ts`.

- Run `npm run introspect` with a read-only token, then run the normalizer over the fixtures it writes. The README
  section "Things to verify against your GitLab" has the steps.
- Fix any shapes that differ, then remove the `VERIFY(phase0)` markers and shorten that README section.

## 2. Features not built yet

| Item | Notes |
|---|---|
| **Bulk edit** | Select several issues (`X` toggles the selection, as in Linear) and set a field on all of them in one action. Each item is still one allowlisted mutation; undo should treat the batch as one step (`board.updateMany` already does this for one item). |
| **`W` to edit weight** | Planned with `S`/`A`/`L` but never added. Add it to `src/lib/client/shortcuts.ts` and the shell's key handler. |
| **Timeline layout** | For epics: bars from start date to due date. A fourth layout next to list, board and matrix. |
| **Iterations or milestones as cycles** | Linear-style cycle views (current, next, previous) built on GitLab iterations, falling back to milestones. |
| **GitLab webhooks** | Invalidate the per-viewer caches when an issue changes, instead of waiting for the 30 s cache to expire. The endpoint needs a secret token check and must not expose data. |

## 3. Running more than one replica

All server state is in memory per process: the item and schema caches, the write log that replays writes into a
load that was running, and the write rate limiter. With several replicas, either use sticky sessions or move
this state to a shared store such as Redis. See "Running more than one replica" in the README.

## 4. Accepted limitations (revisit only if needed)

- **Views don't follow people between devices.** User views live in localStorage; share links and export/import
  cover moving them. A server-side store could be added later without changing the view format.

## Constraints to keep

- **No hard-coded field names or option values.** Custom fields and their options come from GitLab at runtime;
  views reference fields by id with the name as a fallback.
- **No server database.** Views are config plus localStorage.
- **Security:** per-viewer caches, no tokens in the browser, sanitized Markdown and text-only rendering, `safeUrl`
  on links, strict CSP, validated view definitions from every source, allowlisted mutations built on the server,
  a write rate limit, short sessions for the `api`-scope token, and kiosk writes only with `KIOSK_EDIT`.
