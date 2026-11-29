# AGENTS.md — Operating Instructions

This file is operational. Read it at the start of every session and follow it before touching code.

## 1. Read order

1. `AGENTS.md` (this file)
2. `docs/PLAN.md` — the task board, dependencies and current status
3. `docs/ARCHITECTURE.md` — module boundaries and data flow
4. `docs/PROTOCOL.md` — WebSocket actions, events and envelope schemas
5. `docs/UI_REFERENCE.html` — **only when the task touches the UI**
6. `config/games.yaml` — only when the task touches game data (untracked; if missing, copy `config/games.yaml.example`)

`src/contracts/` and `docs/PROTOCOL.md` are the authoritative wire contract. Never infer the contract from one side's implementation.

## 2. Roles

- **Orchestrator (main agent)**: reads `docs/PLAN.md`, selects ready tasks, dispatches subagents, verifies results, merges commits and updates task status. The orchestrator does not implement feature code.
- **Subagent**: receives exactly one task, implements it, writes/runs tests, and commits the result.
- Orchestrator-only exceptions: updating `docs/PLAN.md`, resolving merge conflicts, running the test suite, and writing documentation when no task covers it.

## 3. Task selection algorithm

1. Load `docs/PLAN.md`.
2. A task is **ready** only when `status == todo` and every dependency is `done`.
3. Never spawn a subagent for a task with an unmet dependency.
4. Prefer the server track and the UI track in parallel once `F02` is done.
5. Never create standalone plan commits. Status changes ride inside the task's own
   commits: the subagent flips its own task row to `done` in the task's final commit
   (directly in it when the task has a single commit). If verification later fails,
   the fix commit flips the row back and the orchestrator fixes it again on re-verification.

## 4. Subagent prompt contract

Every subagent prompt must contain:

- task ID and title
- goal and deliverables
- dependency status / relevant context (do not make the subagent re-research the whole repo)
- files the subagent may create or edit
- files it must not touch (`docs/PLAN.md` only in the row of its own task)
- the **verification criteria copied from `docs/PLAN.md`**
- the test command(s) to run
- the commit convention
- the required final report format

A subagent must:

- implement the task and its tests
- run `npm test` until green (always run tests, never commit red)
- run `npm run typecheck` (`tsc --noEmit`) and fix every TypeScript error
- run the build when the task affects the UI or the server entry point
- touch only files in its task scope
- commit its own work with conventional commits
- report: files changed, tests run and results, commit hash(es), blockers, follow-ups

## 5. Isolation and parallelism

- The server track (`src/server`) and UI track (`src/ui`) may run in parallel after `F02`.
- Parallel tasks must not edit the same files. If they do, serialize them.
- When parallel subagents must commit, give each one its own git worktree/branch (`task/<TASK_ID>`), then have the orchestrator merge branches sequentially and rerun the full suite.
- If worktrees are unavailable, serialize the tasks instead of risking a shared index.
- Never force-push or rewrite history.

## 6. Verification gate

A task is `done` only when all of the following are true:

- every verification criterion in `docs/PLAN.md` is satisfied
- `npm test` is green
- `npm run typecheck` is green (`tsc --noEmit`, no TypeScript errors)
- `npm run build` is green when the task affects UI or the server entry point
- the commit exists and follows the commit convention
- `git status` contains no unexpected changes

If verification fails, send the exact failures back to the **same subagent** for a fix. Do not mark the task `done`.

## 7. UI rules

- Read `docs/UI_REFERENCE.html` before implementing any UI change.
- Match the reference visually and behaviorally: layout, spacing, colors, focus ring, card scaling, blurred backgrounds, details panel, overlays, legends, clock and transitions.
- Do **not** copy its bad code style: no global mutable state, no hardcoded game data, no monolithic script, no direct id-global DOM access.
- Build with Angular components. One component per `.ts` file with inline `template` and inline `styles`.
- Components read store signals and emit intents. They must not open WebSockets, spawn processes or call OS APIs.
- Only the composition layer (`AppComponent` / core services) connects transport, state machine and components.
- UI state lives in a signals-based store; navigation is a pure focus machine and must be independently testable.

## 8. Server rules

- Linux only. The WebSocket server binds explicitly to `127.0.0.1`.
- `src/server` must never import `src/ui`; `src/ui` must never import `src/server`. Only `src/contracts` is shared.
- All OS side effects live in `src/server/adapters/linux/`. Services receive those adapters through injection.
- Actions are imperative, events are past tense. Use only names defined in `src/contracts`.
- Launch commands, arguments, env and working directories never leave the server.
- One running game at a time unless a task explicitly says otherwise.
- **Shutdown safety:** tests must inject a fake power executor. Never call real `systemctl poweroff`/`shutdown`. Respect `GAMELAUNCHER_DRY_RUN=1`, which must prevent the real adapter from running.

## 9. Testing

- Always run `npm test` before committing. Never skip it.
- Always run the TypeScript compiler in check mode (`npm run typecheck`, i.e. `tsc --noEmit`) alongside the tests. Never commit with type errors.
- Server and contract tests run in the Node environment; UI tests run in jsdom.
- Add tests for every behavior listed in the task's verification criteria.
- Shutdown and process spawning must be mocked in every test that could trigger them.
- A task that fixes a bug must add a regression test.

## 10. Commit convention

Use Conventional Commits: `type(scope): summary`.

Examples:

- `feat(server): add websocket action router`
- `feat(ui/game-card): add focused card state`
- `fix(server/controller): debounce repeated dpad presses`
- `test(ui/focus): cover power dialog transitions`
- `chore: initialize project scaffold`

Scopes: `contracts`, `server`, `server/ws`, `server/game`, `server/controller`, `server/power`, `shell`, `ui`, `ui/focus`, `ui/game-card`, `ui/overlays`.

One task may produce several commits, but at least one commit is required.

## 11. Orchestrator reporting

After each wave of tasks, report to the user:

- tasks completed and their commit hashes
- tasks currently running
- tests/build status
- next ready tasks
- blockers and decisions needed

Keep `docs/PLAN.md` status current at all times.
