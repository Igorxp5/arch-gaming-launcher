# PLAN — Task Board

Last updated: 2026-11-29

## How to use this file

- The orchestrator reads this file first and only dispatches tasks marked `todo` whose dependencies are all `done`.
- Status values: `todo`, `in_progress`, `done`, `blocked`.
- The orchestrator owns this file; subagents may edit only the status row of their own task, inside their own task commits.
- Every task below contains its own verification criteria. A subagent must satisfy them before committing.
- `npm test` must be run and green before any task commit.
- `npm run typecheck` (`tsc --noEmit`) must also be run and green before any task commit; TypeScript errors block completion.

## Fixed decisions

- Runtime: Electron + Node.js, Linux only.
- Backend: long-running Node process outside Electron's main process, exposes a WebSocket server bound to `127.0.0.1`.
- UI: Angular, built with Angular CLI (Vite dev server, esbuild production build). Components are single-file `.ts` units with inline `template` and `styles`.
- Renderer loading: custom `app://` protocol.
- Shared contract folder: `src/contracts`.
- Events: `game_started`, `game_closed`, `game_open_failed`, `controller_connected`, `controller_disconnected`, `controller_input`.
- Tests: Vitest, Node environment for server/contracts, jsdom for UI.
- Type checking: `npm run typecheck` (`tsc --noEmit`) must pass alongside the test suites.
- Configuration: `config/games.yaml` and `config/launcher.yaml` are local-only and gitignored; `config/games.yaml.example` and `config/launcher.yaml.example` are committed.
- Runtime config precedence: environment variables override `config/launcher.yaml`, which overrides built-in defaults. A missing `launcher.yaml` uses defaults; a malformed one is a clear startup error.
- Controller allowlisting: `launcher.yaml` may define device match rules. Empty/omitted `allow` accepts every joystick (fail-open); when rules exist, non-matching devices are fully ignored — no events, no UI trace.
- In-game quit: js button 8 (MENU on the production vpad; verified by capture — and `power` is js 3, the Y face button) maps to the new semantic action `menu`. While a game runs, a `menu` press makes the server emit `game_menu_requested`; the UI raises the launcher window (shell bridge) and shows a Cancel / Close Game dialog. Confirming sends `close_game { confirm: true }`; the game is killed and `game_closed` follows. With no game running, `menu` does nothing. While the dialog is open the gamepad drives ONLY the dialog; with a game running and no dialog, gamepad input is dropped (B01) so the hidden UI can never be driven — and never reach the power dialog — behind the game. The launcher window stays pinned always-on-top while the dialog is open and is unpinned again (`shell:lower`) when it closes (B02).
- Commits: Conventional Commits.

## Parallel tracks

- **Foundation**: F01, F02
- **Server track**: S01 → S07
- **UI track**: U01 → U08
- **Shell/integration**: U09
- **Final gate**: U10
- **Feature: quit in game**: C1 → S8 ∥ U11, U11b (shell, independent of C1)
- **Bugfixes (field reports from the gamebox)**: B01, B02, B03

## Dependency graph

```
F01 ──> F02 ──> S01 ──> S03 ──> S06 ──> S07 ──┐
          │      ├──> S04 ──────────┘          │
          │      └──> S05 ──────────┘          │
          ├──> S02 ─────────────────┘          │
          │                                    │
          ├──> U01 ──> U02 ──> U04 ──> U05 ──> U06 ──> U09 ──> U10
          │            └──> U03 ──> U04          │
          │                                     │
          └──> (contracts used by both sides)   │
                                                │
U07 ──> U08 ─────────────────────────────────────┘
```

## Task board

| ID | Track | Task | Deps | Status |
|---|---|---|---|---|
| F01 | Foundation | Repo scaffold and tooling | — | done |
| F02 | Foundation | Contracts and protocol docs | F01 | done |
| S01 | Server | Internal bus, WebSocket server and action router | F02 | done |
| S02 | Server | Games repository, YAML config and `list_games` view model | F02 | done |
| S03 | Server | Game session, process runner, `open_game` and game events | S01, S02 | done |
| S04 | Server | Power service, `shutdown` and shutdown safety | S01 | done |
| S05 | Server | Controller service, Linux input adapter and controller events | S01 | done |
| S06 | Server | Server composition, standalone entry and ready handshake | S01–S05 | done |
| S07 | Server | Server integration and hardening suite | S06 | done |
| U01 | UI | Angular app skeleton and core services | F02 | done |
| U02 | UI | Focus machine and keyboard navigation | U01 | done |
| U03 | UI | Header, footer and background components | U01 | done |
| U04 | UI | Game lanes, cards and details panel | U02, U03 | done |
| U05 | UI | Launch, power, screen-off and toast overlays | U02, U04 | done |
| U06 | UI | UI-to-server wiring (actions and events) | U02, U05 | done |
| U07 | UI | UI interaction test suite in jsdom | U03–U06 | done |
| U08 | UI | Visual parity review against `UI_REFERENCE.html` | U07 | done |
| U09 | Shell | Electron shell: `app://`, server supervisor and window | F01, S06, U06 | done |
| U09b | Shell | Electron sandboxed preload: `contextBridge` WS port channel | U09 | done |
| U10 | Final | End-to-end smoke, full suite and production build | U08, U09, S07 | done |
| C1 | Contracts | Menu action, `game_menu_requested` event and `close_game` action | F02 | done |
| S8 | Server | `close_game` action and menu-request detection | C1 | done |
| U11 | UI | Close-game dialog driven by `game_menu_requested` | C1 | done |
| U11b | Shell | Raise the launcher window through the preload bridge | U09 | done |
| B01 | Bugfix | Gamepad input must not drive the hidden UI while a game runs | S8, U11 | done |
| B02 | Bugfix | Close-game dialog stays invisible below the game (raise pin drops) | U11b | done |
| B03 | Bugfix | Button map wrong for the production vpad (MENU fired power) | S05 | done |

## Parallel waves

1. F01
2. F02
3. S01, S02, U01
4. S03, S04, S05, U02, U03
5. S06, U04
6. S07, U05
7. U06
8. U07, U09
9. U08
10. U10
11. C1
12. S8, U11, U11b
13. B01, B02

A wave is only a suggestion: a task may start as soon as its own dependencies are `done`.

---

## Foundation tasks

### F01 — Repo scaffold and tooling

**Deliverables**

- `git init` with an initial commit (`docs: initialize project` or `chore: initialize project scaffold`).
- `package.json` (ESM), `.gitignore`, TypeScript config, Vitest projects/workspace.
- Angular workspace configured for `src/ui` with inline templates/styles, Vitest/jsdom support and `app://`-friendly relative asset paths.
- esbuild bundle for `src/server` into `dist/server/main.js`.
- Scripts: `dev`, `build`, `test`, `test:server`, `test:ui`, `typecheck`.
- Minimal bootable UI and server stubs so the pipeline is green from day one.
- Folder skeleton from `docs/ARCHITECTURE.md`.

**Verification**

- `npm install` completes.
- `npm run build` creates `dist/ui/browser/index.html` and `dist/server/main.js`.
- `npm test` runs at least one smoke test and passes.
- `npm run typecheck` passes with no TypeScript errors.
- `.gitignore` excludes `config/games.yaml` and `config/launcher.yaml` while `config/games.yaml.example` and `config/launcher.yaml.example` remain tracked.
- `git status` is clean and the scaffold is committed.

**Commit**: `chore: initialize project scaffold`

### F02 — Contracts and protocol docs

**Deliverables**

- `src/contracts/` with envelope builders/parsers, action names, event names, Zod schemas, error codes and asset URL helpers.
- Zod schema for `config/launcher.yaml` (`version`, `server.port`, `server.dryRun`, `logging.level`, `controller.deny`/`controller.allow` device match rules) shared by server code and tests.
- Device match rule shape: `name` (case-insensitive glob against the kernel input device name), `vendor` + `product` (hex VID/PID, only valid together), `path` (sysfs DEVPATH glob). Fields inside one rule are AND-ed; multiple rules are OR-ed.
- `docs/PROTOCOL.md` documenting every action, event, payload and error code.
- `docs/ARCHITECTURE.md` documenting modules, boundaries, process topology, data flow and configuration layering (`launcher.yaml` + env precedence).
- `config/launcher.yaml.example` with commented sample rules (e.g. `allow: [{ name: "vpad*" }]`).
- Shared types used by both server and Angular UI.

**Verification**

- Schema tests: valid action accepted, unknown action rejected, invalid payload rejected, valid event accepted.
- `launcher.yaml` schema tests: valid config accepted; bad `version`, unknown keys, malformed rules and `vendor` without `product` rejected.
- `docs/PROTOCOL.md` names match `src/contracts` exactly.
- `npm run typecheck` and `npm test` pass.

**Commit**: `feat(contracts): define websocket protocol and runtime schemas`

---

## Server track

### S01 — Internal bus, WebSocket server and action router

**Deliverables**

- `src/server/bus.ts`: internal event emitter used by services and transport.
- `src/server/transport/ws-server.ts`: binds `127.0.0.1`, accepts clients, parses JSON, broadcasts events.
- `src/server/transport/router.ts`: validates envelopes, dispatches actions, returns replies, maps errors.
- Unknown action and invalid payload must not crash the server.

**Verification**

- Real WebSocket integration test on an ephemeral port.
- Unknown action returns `UNKNOWN_ACTION`; malformed JSON does not crash.
- Broadcast reaches every connected client.
- All errors use codes from `src/contracts/errors`.

**Commit**: `feat(server/ws): add websocket transport and action router`

### S02 — Games repository, YAML config and `list_games` view model

**Deliverables**

- `config/games.yaml.example` schema and sample data (the real `config/games.yaml` stays untracked).
- `src/server/services/games-repository.ts`: load once, validate, resolve asset paths, order platforms/games.
- Sanitized view model: no `launch` command, args, env or cwd.
- Asset keys for `cover` and `background`.
- `list_games` handler returning platforms, games and `runningGameId` (null for now).

**Verification**

- Loads `tests/fixtures/games.yaml`.
- Rejects malformed YAML, duplicate game IDs and missing launch commands.
- Missing local `config/games.yaml` produces a clear error pointing to `config/games.yaml.example`.
- `list_games` output contains no launch details.
- Relative asset paths resolve correctly.
- Unit tests pass.
- `npm run typecheck` passes.

**Commit**: `feat(server/game): add games repository and list_games action`

### S03 — Game session, process runner, `open_game` and game events

**Deliverables**

- `src/server/services/game-session.ts` with an injected process-runner port.
- Linux child-process adapter.
- `open_game` action with `GAME_NOT_FOUND`, `GAME_ALREADY_RUNNING`, `SPAWN_FAILED`.
- Events: `game_started`, `game_closed`, `game_open_failed`.
- Track exit code, signal and duration; emit `game_closed` exactly once.

**Verification**

- Fake runner test: one active game at a time.
- Second `open_game` returns `GAME_ALREADY_RUNNING`.
- Exit emits `game_closed` once with exit code and duration.
- Spawn failure returns `SPAWN_FAILED` and emits `game_open_failed`.
- No launch data appears in any event or reply.

**Commit**: `feat(server/game): track game process and emit game lifecycle events`

### S04 — Power service, `shutdown` and shutdown safety

**Deliverables**

- `src/server/services/power-service.ts` with an injected power-executor port.
- Linux adapter using `systemctl poweroff`.
- `shutdown` action requiring `{ confirm: true }`, reply first, power off after a short delay.
- `GAMELAUNCHER_DRY_RUN=1` guard that blocks the real adapter.

**Verification**

- Fake executor is called exactly once when confirmed.
- Missing `confirm` returns `INVALID_PAYLOAD` and never calls the executor.
- Dry-run mode never calls the executor.
- Tests assert the real `systemctl` path is not executed.
- Unit tests pass.

**Commit**: `feat(server/power): add shutdown action with dry-run safety`

### S05 — Controller service, Linux input adapter and controller events

**Deliverables**

- `src/server/services/controller-service.ts` with an injected controller-source port.
- Linux joystick source reading `/dev/input/js*` with hotplug detection.
- On hotplug, capture device identity before accepting: device name (`EVIOCGNAME`/jsd `name`), VID/PID (`EVIOCGID`) and sysfs DEVPATH. Virtual uinput pads have no udev USB properties, so identity must come from the input core, not `by-id` symlinks.
- Pure, unit-testable device filter evaluator over `launcher.yaml` `controller.deny`/`controller.allow` rules: a device matching any `deny` rule is ignored; otherwise, if `allow` is non-empty and the device matches no rule, it is ignored; if both lists are empty/absent every device is accepted (fail-open default).
- Ignored devices are fully invisible: never open them, emit no `controller_connected`/`controller_disconnected`/`controller_input`, no log spam beyond a single debug line.
- Raw buttons mapped to semantic actions: `left`, `right`, `up`, `down`, `ok`, `back`, `power`.
- Events: `controller_connected`, `controller_disconnected`, `controller_input`.
- Press/repeat/release phases; repeat throttling; unknown buttons ignored.

**Verification**

- Fake source emits connect/disconnect events.
- Button press emits `controller_input` with `phase: "press"` and correct semantic action.
- Held button emits repeats; release emits `release`.
- Unknown buttons and malformed input are ignored.
- Filter tests with a fake source: with `allow: [{ name: "vpad*" }]`, a device named `vpad Slot 1` is accepted and a `Logitech Dual Action` is ignored with zero events; empty `allow` accepts both; a `deny` match beats an `allow` match; `name` globs are case-insensitive; `vendor`/`product` rules match only when both fields equal the device's VID/PID.
- Unit tests pass.

**Commit**: `feat(server/controller): add linux controller input service`

### S06 — Server composition, standalone entry and ready handshake

**Deliverables**

- `src/server/bootstrap.ts`: inject config, adapters, services, bus and transport.
- `src/server/main.ts`: standalone entry. Binds an ephemeral port unless configured.
- Load `config/launcher.yaml` (path from `GAMELAUNCHER_CONFIG`, default `config/launcher.yaml`) and validate it against the F02 schema; wire `server.port`, `server.dryRun` and `controller` rules into the services.
- Config precedence: environment variables (`GAMELAUNCHER_PORT`, `GAMELAUNCHER_DRY_RUN`, `GAMELAUNCHER_CONFIG`) override `launcher.yaml`, which overrides defaults. Missing file → defaults; malformed file → clear startup error and non-zero exit.
- Ready line on stdout: `GAMELAUNCHER_READY {"port":<n>,"assetsDir":"<abs path>"}`.
- Graceful stop on `SIGTERM`/`SIGINT`; stops the game process if one is running.
- Environment config: config path, port, dry-run.

**Verification**

- Boot test starts the server, parses the ready line, connects a client and runs `list_games`.
- `launcher.yaml` with `server.port` is honored; env vars override the file; a malformed file fails startup with a clear error.
- `controller` rules from the file reach the controller service (fake source: non-matching device ignored).
- Full fake flow: `open_game` → `game_started` → exit → `game_closed`.
- `SIGTERM` shuts down cleanly with no open handles.
- No real poweroff is executed.
- Integration tests pass.

**Commit**: `feat(server): add bootstrap, standalone entry and ready handshake`

### S07 — Server integration and hardening suite

**Deliverables**

- End-to-end server tests covering all actions and events.
- Multiple concurrent clients receive broadcasts.
- Client reconnect works.
- Malformed envelopes, unknown actions and oversized payloads do not crash the server.
- Optional latency/ordering assertion for `game_started` before `game_closed`.

**Verification**

- `npm run test:server` green.
- All action/event names match `docs/PROTOCOL.md`.
- No real shutdown, spawn or game launch in tests.
- Coverage report shows all server actions and services exercised.

**Commit**: `test(server): add integration and hardening coverage`

---

## UI track

### U01 — Angular app skeleton and core services

**Deliverables**

- Angular app entry, `AppComponent` as composition root, global styles split into tokens/base/layout.
- `LauncherStore` using Angular signals: games, platforms, focus, mode, controller state, errors.
- `WsClientService`: correlation IDs, request/reply, event stream, reconnect with backoff.
- `BridgeService`: maps server events to store updates.
- `KeyboardService`: keydown → semantic action.
- Initial `list_games` request on boot.
- Components never import the WebSocket service directly.

**Verification**

- Fake `WsClient` tests: request resolves by correlation ID, errors reject, events dispatch.
- Bridge tests: `list_games`, `game_started`, `game_closed`, `game_open_failed`, `controller_input`, controller connect/disconnect update the store.
- Initial load triggers `list_games` exactly once.
- `npm run test:ui` passes.

**Commit**: `feat(ui): add angular app shell and core services`

### U02 — Focus machine and keyboard navigation

**Deliverables**

- `src/ui/app/core/focus-machine.ts`: pure reducer over `mode: main | launching | power | off`, lane/index/power focus, dialog focus.
- Effects: `openGame`, `requestShutdown`, `closeLaunchOverlay`, `screenOff`.
- Keyboard mapping: arrows, Enter/Space, Escape/Backspace, P.
- Integration of the machine with the store and `KeyboardService`.

**Verification**

- Pure tests cover every transition: lane wrap/bounds, power focus, modal cancel/confirm, launch/back, off/any-key.
- Keyboard mapping tests for every shortcut.
- Effects are emitted but not executed inside the machine.
- `npm run test:ui` passes.

**Commit**: `feat(ui/focus): add pure focus machine and keyboard navigation`

### U03 — Header, footer and background components

**Deliverables**

- `HeaderComponent` with brand, live clock and focusable power button.
- `FooterComponent` with keyboard legend, gamepad legend and controller-connected badge.
- Legend switches based on controller state instead of `body.pad`.
- `BackgroundComponent` with two crossfading layers driven by the focused game.

**Verification**

- jsdom tests: clock renders and updates, power focus class toggles.
- Controller-connected state switches legends and shows the badge.
- Background crossfade swaps layers when focus changes.
- No global DOM lookups; inputs come from the store.
- `npm run test:ui` passes.

**Commit**: `feat(ui): add header, footer and background components`

### U04 — Game lanes, cards and details panel

**Deliverables**

- `GameLaneComponent`, `GameCardComponent`, `DetailsPanelComponent`.
- One lane per platform, cards in platform order.
- Focus class and transform per the reference.
- Details: cover, title, description, platform, publisher, release, players, online badge.
- Scroll focused card into view without breaking jsdom tests.

**Verification**

- Lanes render exactly one row per platform and the correct cards.
- Focus class follows store state and card click emits focus/select intent.
- Details update when focus changes; online badge reflects metadata.
- Empty/unknown game does not crash the panel.
- `npm run test:ui` passes.

**Commit**: `feat(ui/game-card): add lanes, cards and details panel`

### U05 — Launch, power, screen-off and toast overlays

**Deliverables**

- `LaunchOverlayComponent` with card clone, spinner and loading text.
- `PowerDialogComponent` with cancel/confirm focus.
- `ScreenOffComponent`.
- `ToastComponent` for controller connection and errors.
- Overlay state driven only by the focus machine and store.

**Verification**

- `ok` in main mode opens the launch overlay and emits `openGame`.
- `back` closes the overlay; `game_started` also closes it.
- Power dialog focuses cancel by default; left/right move focus; confirm emits shutdown.
- Confirmed shutdown shows the off screen after the reply.
- Toast appears on controller connect and on errors.
- `npm run test:ui` passes.

**Commit**: `feat(ui/overlays): add launch, power, off and toast overlays`

### U06 — UI-to-server wiring (actions and events)

**Deliverables**

- App-level effects: `openGame` → `open_game`, `requestShutdown` → `shutdown { confirm: true }`.
- `list_games` result populates store.
- `game_started`, `game_open_failed`, `game_closed` update overlay/toast/store.
- `controller_input` feeds the focus machine; connect/disconnect update footer.
- Error replies surface as toasts without crashing the UI.

**Verification**

- Fake-WebSocket integration tests cover the full request/event loop.
- Opening a game sends exactly one action and reacts correctly to success/failure.
- Controller input navigates the UI identically to keyboard.
- Closing a game clears the running state and shows a toast.
- No component imports `WsClientService` directly.
- `npm run test:ui` passes.

**Commit**: `feat(ui): wire actions and server events into the launcher`

### U07 — UI interaction test suite in jsdom

**Deliverables**

- Interaction suite driving the Angular app with keyboard events and fake controller events.
- Tests for focus movement, details updates, launch flow, power dialog, off screen, toasts.
- Markets for server events while the UI is in each mode.

**Verification**

- `npm run test:ui` green with all interaction tests.
- No real WebSocket, spawn or shutdown in the suite.
- Focus machine and all components have direct tests.
- Regression tests exist for back/cancel behavior.

**Commit**: `test(ui): add jsdom interaction coverage`

### U08 — Visual parity review against `UI_REFERENCE.html`

**Deliverables**

- Manual side-by-side review at 1920×1080 and 1280×720.
- Checklist: background blur/crossfade, header layout, clock, power button focus, lane spacing, card size/scaling/focus ring, details panel, overlays, legends, toast, off screen.
- Fix visual gaps without copying the reference's code structure.
- Short parity note (optional `docs/ui-parity.md`).

**Verification**

- Every checklist item matches the reference.
- No console errors or layout overflow.
- Keyboard and controller flows still pass the U07 suite.

**Commit**: `fix(ui): align visuals with the reference design`

---

## Shell and final tasks

### U09 — Electron shell: `app://`, server supervisor and window

**Deliverables**

- `src/shell/main.js`, `window.js`, `app-protocol.js`, `server-process.js`.
- Electron main spawns the server as a separate process and reads the ready handshake.
- Registers `app://ui/` → `dist/ui/browser` and `app://assets/` → configured assets directory.
- Passes the WS port to the renderer (query parameter or preload bridge).
- Fullscreen/kiosk window; restarts the server once if it exits unexpectedly.
- Cleanly kills the server on app quit.

**Verification**

- `npm run dev` opens the app, the server is spawned, the UI loads over `app://` and connects to the WS port.
- `list_games` renders the configured games.
- Closing the window terminates the server child.
- Shell supervisor unit tests cover handshake parsing and restart policy.
- No real shutdown is executed.

**Commit**: `feat(shell): add electron shell with app protocol and server supervisor`

### U09b — Electron sandboxed preload: `contextBridge` WS port channel

**Deliverables**

- `src/shell/preload.js`: sandboxed preload exposing the frozen
  `window.__GL_BRIDGE = { wsUrl, quit() }` (`wsUrl` from `GAMELAUNCHER_WS_PORT`,
  falling back to the `?ws=` parameter; no hard-coded port).
- `src/shell/ipc-main.js`: `registerShellIpc({ ipcMain, getMainWindow, onQuit })`
  for `shell:quit` — primary-window check, every request forwarded, returns a
  disposer.
- `window.js` passes the preload in `webPreferences` (`sandbox: true`,
  `contextIsolation: true`); `main.js` sets `GAMELAUNCHER_WS_PORT` before the
  window is created and registers the IPC.
- `src/ui/main.ts` reads `window.__GL_BRIDGE?.wsUrl` and provides `SOCKET_URL`;
  the direct query-parameter read is gone.

**Verification**

- The UI connects to the server through the bridge (no hard-coded port).
- `__GL_BRIDGE.quit()` terminates the shell and its server child.
- Repeated quit requests are never collapsed.
- `ipc-main.js` is covered by unit tests with a fake `ipcMain`.

**Commits**: `feat(shell): expose ws url and quit intent through a sandboxed preload bridge`,
`fix(ui): read the ws url from the preload bridge in the bootstrap composition`

### U10 — End-to-end smoke, full suite and production build

**Deliverables**

- Clean-checkout verification: `npm ci`, `npm test`, `npm run build`.
- Manual smoke: launch app, navigate with keyboard and controller (or fake source), open a game with a fake runner, close it, confirm `game_closed`.
- Verify shutdown flow with a mocked executor only.
- Update `README.md` with install, config, dev, test and build instructions.

**Verification**

- All tests green from a clean checkout.
- Production build starts via `npm start` (or documented equivalent).
- No real game launch or poweroff during smoke; adapters are mocked/faked.
- `docs/PLAN.md` shows every task `done`.

**Commit**: `docs: finalize setup and usage instructions`

---

## Feature: quit in game

Today a launched game can only be stopped by killing the process externally. This
feature adds an in-game quit path: the MENU button brings the launcher
back and asks whether to close the game.

### C1 — Menu action, `game_menu_requested` event and `close_game` action

**Deliverables**

- `src/contracts/view-models.ts`: `CONTROLLER_ACTIONS` gains `menu` (MENU,
  js button 8 as corrected by B03). It is a semantic action only — the server decides what a press
  means; the UI never navigates on it.
- `src/contracts/events.ts`: `EVENT_NAMES` gains `game_menu_requested` with the
  strict payload `{ gameId: string }`; add it to `eventPayloadSchemas` and the
  derived types.
- `src/contracts/actions.ts`: `ACTION_NAMES` gains `close_game` with the strict
  payload `{ confirm: z.literal(true) }` and the strict result `{ gameId: string }`;
  add it to both schema maps.
- `src/contracts/errors.ts`: `ERROR_CODES` gains `GAME_NOT_RUNNING`.
- `docs/PROTOCOL.md`: new `close_game` action section (payload, result, errors),
  new `game_menu_requested` event section, `GAME_NOT_RUNNING` in the error
  table, and `menu` in the `controller_input` action list/table.
- Compile-only adaptation so the tree stays green: `focusEventForAction` in
  `src/ui/app/core/focus-machine.ts` maps `menu` to a no-op machine event
  `{ type: 'menu' }` (the real dialog is U11). No other behavior change.
- Tests in `tests/contracts/`: extend `envelopes.test.ts` (exact
  `ACTION_NAMES`/`EVENT_NAMES` lists and event count; a valid
  `game_menu_requested`; valid `close_game` envelope; rejections for missing
  `confirm`, `confirm: false` and unknown keys; `menu` accepted as a controller
  action). Extend `protocol-doc.test.ts`'s controller-action list with `menu`.

**Verification**

- Schema tests for the new action/event/error pass; `ACTION_NAMES`,
  `EVENT_NAMES` and `ERROR_CODES` exactly match the updated contract tests.
- The doc-sync test is green: every new name is documented in `docs/PROTOCOL.md`.
- `npm test` and `npm run typecheck` pass.
- No behavior change outside `src/contracts` (plus the `menu` no-op case).

**Commit**: `feat(contracts): add menu action, game menu event and close_game action`

### S8 — `close_game` action and menu-request detection

**Deliverables**

- `src/server/services/controller-service.ts`: `BUTTON_ACTION_MAP[9] = 'menu'`;
  update the module-header mapping table. Press/repeat/release and throttling
  behave like every other mapped button.
- `src/server/services/game-session.ts`: `closeGame` handler (bound arrow like
  `openGame`). With no active session and no spawn in flight →
  `RouterError('GAME_NOT_RUNNING', …)`. Otherwise capture the running/pending
  `gameId`, start the stop in the background (`void this.stopRunningGame()`)
  and resolve `{ gameId }` immediately: the reply is the acknowledgement and
  `game_closed` follows as an event (the handler must not await the exit).
- `src/server/services/game-menu.ts`: `createGameMenuWatcher({ bus,
  runningGameId })` returning `{ stop() }`. It subscribes to `controller_input`
  and, on `phase === 'press' && action === 'menu'` while
  `runningGameId() !== null`, emits `game_menu_requested { gameId }`. It ignores
  `repeat`/`release` and presses with no running game; `stop()` unsubscribes.
- `src/server/bootstrap.ts`: register `close_game` on the router, create the
  watcher after the session and stop it during `stop()` (no listener leak).
- Tests: controller mapping (button 9 → `menu`, press/repeat/release); game
  session `close_game` (ack + exactly one `game_closed`, `GAME_NOT_RUNNING`
  while idle, no launch data, fake runner only); game-menu watcher unit tests
  (press emits once, repeat/release ignored, idle press emits nothing, `stop()`
  unsubscribes); bootstrap/integration coverage with a fake controller source
  emitting button 9 during a fake game and a `close_game` round-trip over the
  real transport.

**Verification**

- A button 9 press while a game runs produces exactly one
  `game_menu_requested { gameId }` broadcast; repeats, releases and presses
  with no running game produce nothing.
- `close_game { confirm: true }` while running → success reply `{ gameId }` and
  exactly one `game_closed`; while idle → `GAME_NOT_RUNNING`.
- No launch data appears in any reply, event or log; every test uses fakes, no
  real spawn, kill or poweroff.
- `npm test` and `npm run typecheck` pass.

**Commit**: `feat(server/game): close_game action and menu-request detection`

### U11 — Close-game dialog driven by `game_menu_requested`

**Deliverables**

- `src/ui/app/core/focus-machine.ts`: new mode `closing`, new effect
  `closeGame`, and two events: `{ type: 'menu' }` (no-op in every mode) and
  `{ type: 'menu-requested' }` (enter `closing` with `dialogFocus: 'cancel'`
  from any mode except `closing`). `reduceClosing` mirrors the power dialog:
  left/right toggle, `back` → `main`, `ok`+cancel → `main`, `ok`+confirm →
  `main` + `['closeGame']`; a failed `closeGame` effect-result → `main`.
- `launcher-store.ts`: `LAUNCHER_MODES` gains `closing`.
- `navigation.service.ts`: public `requestGameMenu()` that dispatches
  `{ type: 'menu-requested' }` through `handleEvent` (machine stays pure).
- New `CloseGameDialogComponent` (inline template/styles, pure presentation):
  the `PowerDialogComponent` treatment — fixed blurred backdrop at `--z-modal`,
  the same `.dlg` sizing/border/glow and the `.focus` button ring. Inputs
  `gameTitle: string | null` and `dialogFocus: DialogFocus`; outputs
  `cancelled`/`confirmed`; `role="dialog"`/`aria-modal`; body
  "Do you want to close <title> and return to the launcher?" with a safe
  fallback when the title is unknown.
- `bridge.service.ts`: `game_menu_requested` → `navigation.requestGameMenu()`
  plus `window.__GL_BRIDGE?.raise?.()` (optional and guarded, so `ng serve`
  without the shell still works); `game_closed` while mode is `closing` →
  `main` (the existing closed toast still fires).
- `effects.service.ts`: `closeGame` → exactly one `close_game { confirm: true }`
  request; on rejection `reportEffectResult('closeGame', false)` plus an error
  toast.
- `keyboard.service.ts`: `m`/`M` → `menu` for keyboard parity.
- `app.component.ts`: `@case ('closing')` renders the dialog with the running
  game's title from the store and routes clicks through the machine exactly like
  the power dialog.
- Tests: focus-machine `closing` transitions; dialog component (focus class,
  intents); bridge (event → mode + one raise; `game_closed` dismisses); effects
  (one action, failure toast + back to `main`); keyboard `m`; jsdom interaction
  (menu event opens the dialog, back cancels, confirm sends `close_game`,
  `game_closed` closes it).

**Verification**

- `game_menu_requested` switches to `closing`, calls the shell bridge raise
  exactly once and focuses Cancel.
- left/right toggles the buttons; back cancels without sending anything;
  confirm sends exactly one `close_game` and returns to `main`.
- `game_closed` dismisses the dialog; a failure shows a toast and leaves the
  dialog.
- Keyboard `m` maps to `menu`; the launcher ignores `menu` itself and only opens
  the dialog on the server event.
- `npm run test:ui`, `npm run typecheck` and `npm run build` pass.

**Commit**: `feat(ui/overlays): add close-game dialog driven by menu requests`

**Resolved during implementation**: "ok+confirm → `main` + `closeGame`" and "a
failed `closeGame` effect-result → `main`" cannot both hold (the machine is
already in `main`), so confirming leaves `closing` immediately and a rejected
`close_game` surfaces as an error toast only — the user can press Menu again.
`game_closed` is the single source of truth for the teardown and also dismisses
the dialog when the game exits on its own. The store keeps the id of the
user-requested close (`closeRequestedGameId`) so the closed toast reads
"<title> closed after …" instead of the crash wording "<title> was terminated by
SIGTERM", which is how the server always terminates a game.

### U11b — Raise the launcher window through the preload bridge

**Deliverables**

- `src/shell/preload.js`: the frozen bridge gains
  `raise: () => ipcRenderer.send('shell:raise')`; header comment updated.
- `src/shell/ipc-main.js`: `RAISE_CHANNEL = 'shell:raise'`;
  `registerShellIpc({ ipcMain, getMainWindow, onQuit, onRaise })` registers both
  channels with the same primary-window check and its disposer removes both.
- `src/shell/main.js`: pass `onRaise: () => raiseWindow(window)`.
- `src/shell/window.js`: export `raiseWindow(win)` — ignore destroyed windows,
  call `show()` and `focus()`, and briefly `setAlwaysOnTop(true)` then
  `setAlwaysOnTop(false)` to lift above a fullscreen game; tolerate missing
  methods so tests can pass a fake window.
- `src/ui/main.ts`: `ShellBridge` gains optional `raise?: () => void`.
- Tests: `tests/shell/ipc-main.test.ts` (raise forwarded only from the primary
  window, dispose removes both channels), `tests/shell/preload.test.ts` (bridge
  exposes `raise` and sends the channel) and a `raiseWindow` test with a fake
  window (show/focus, always-on-top toggled, destroyed window ignored).

**Verification**

- `__GL_BRIDGE.raise()` sends `shell:raise`; only the primary window is
  honored; repeated raises are never collapsed.
- `raiseWindow` shows, focuses and briefly pins the window; a destroyed window
  is a no-op.
- The existing quit behavior is unchanged.
- `npm test` and `npm run typecheck` pass.

**Commit**: `feat(shell): raise the launcher window through the preload bridge`

### B01 — Gamepad input must not drive the hidden UI while a game runs

**Field report**: on the gamebox the container powered off mid-game. The launcher
server reads the controller without an exclusive grab, so while a fullscreen game
ran, every mapped pad button ALSO drove the launcher UI hidden behind the game:
an ordinary in-game button sequence could walk onto the power button, open the
power dialog, focus the shutdown option and confirm it — `shutdown` →
`systemctl poweroff` (launcher log: `shutdown scheduled in 1500ms`).

**Deliverables**

- `src/ui/app/core/bridge.service.ts`: `controller_input` is stored for display
  but no longer routed into `NavigationService` while `runningGameId` is set and
  the focus machine is not in `closing`. The close-game dialog (and the Menu
  press itself, decided server-side as `game_menu_requested`) remain the only
  launcher surfaces a pad may touch during a game. The keyboard door stays fully
  live as the escape hatch.

**Verification**

- Regression test: with a running game, the exact sequence `up ok right ok
  power back` leaves `main` mode and focus untouched; the power dialog is
  unreachable from the pad.
- With no game running the pad behaves exactly as before; while `closing` the
  pad drives the dialog (right/ok/back); keyboard behavior is unchanged.
- `npm test` and `npm run typecheck` pass.

**Commit**: shipped together with B02 as
`fix(ui,shell): stop mid-game power-offs and keep the close dialog visible`

### B02 — Close-game dialog stays invisible below the game

**Field report**: pressing Menu in-game never showed the dialog. The old raise
unpinned after 250 ms (the game's next input re-raised it above the launcher),
and an always-on-top change on an already-mapped window does not restack it
above a fullscreen client on gamescope/XWayland.

**Deliverables**

- `src/shell/window.js`: `raiseWindow` now pins, REMAPS (`hide` + `show`, so the
  window is already pinned when it maps) and focuses, and STAYS pinned; a long
  watchdog (`RAISE_SAFETY_MS`) is the fallback for a lost `lower`. New
  `lowerWindow` releases the pin and cancels the watchdog; re-raise replaces the
  pending watchdog. `RAISE_PIN_MS` is gone.
- `src/shell/ipc-main.js`: `LOWER_CHANNEL = 'shell:lower'` forwarded to
  `onLower` with the same primary-window guard; disposer removes all channels.
- `src/shell/preload.js` + `src/ui/main.ts`: the frozen bridge gains `lower()`.
- `src/shell/main.js`: wires `onLower: () => lowerWindow(window)`.
- `src/ui/app/core/bridge.service.ts`: an effect watches the machine mode and
  calls `__GL_BRIDGE.lower()` on every `closing` → any-other-mode transition
  (cancel, confirm or the game exiting on its own), so the launcher never keeps
  covering the game.

**Verification**

- Shell tests: pin → hide → show → focus order, no unpin before the watchdog,
  explicit `lowerWindow` unpins and cancels it, re-raise keeps exactly one
  watchdog, destroyed/partial windows are no-ops; `shell:lower` forwarded only
  from the primary window; preload exposes `lower` and sends the channel.
- Bridge tests: leaving `closing` (game exit or pad cancel) calls `lower()`
  exactly once; while `closing` no `lower()` fires.
- Real-hardware check (gamescope/TV): Menu in-game shows the dialog above the
  game and keeps showing it until dismissed.
- `npm test`, `npm run typecheck` and `npm run build` pass.

**Commit**: shipped together with B01 as
`fix(ui,shell): stop mid-game power-offs and keep the close dialog visible`

### B03 — Button map wrong for the production vpad (MENU fired power)

**Field report**: pressing MENU in-game never opened the close dialog; instead
the power dialog opened. A raw js capture on the gamebox (`/dev/input/js0`,
`vpad Slot 1`, Xbox-360-class device `045e:028e`) showed the pad's MENU button
reports **js button 8** — which the map routed to `power` — and the d-pad is
analog axes 6/7 (no js buttons 12-15). The old assumption (js 8 = Select,
js 9 = Start) never holds on this pad; js 9 is unmapped territory (right-stick
click on xpad-class layouts) and must not fire `menu`.

**Deliverables**

- `src/server/services/controller-service.ts` — `BUTTON_ACTION_MAP`:
  `3: 'power'` (Y face button: from main mode it opens the power dialog
  directly, and while a game runs the B01 gate drops it), `8: 'menu'`
  (the pad's MENU button; in-game it is decided server-side into
  `game_menu_requested`). `8: 'power'` and `9: 'menu'` are gone.
- Comments/PROTOCOL.md updated: the Menu action is js button 8, not 9.

**Verification**

- Raw capture on the gamebox: MENU = `type=1 code=8`, A = 0, B = 1, d-pad up =
  axis 7 −32767 (js11 dpad path, already mapped).
- Unit tests updated for the new map (including `mapButtonCodeToAction(9) === null`).
- Real-hardware check: MENU in-game opens the close dialog above the game;
  Y on the launcher opens the power dialog.
- `npm test`, `npm run typecheck` and `npm run build` pass.

**Commit**: `fix(server): map the vpad MENU (js 8) to menu and Y (js 3) to power`
