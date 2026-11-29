# ARCHITECTURE

How arch-gaming-launcher is structured: processes, module boundaries, data
flow and configuration. The wire contract is specified separately in
`docs/PROTOCOL.md` (mirrored by `src/contracts/`).

## Process topology

Three OS-level parts, one repo:

```
┌─────────────────────────────── Electron (shell, src/shell) ───────────────────────────────┐
│  main process                                                                              │
│   ├─ window: fullscreen kiosk BrowserWindow loading app://ui/…                             │
│   ├─ app-protocol: app://ui/ → dist/ui/browser   app://assets/ → assets directory          │
│   └─ server-process: spawns + supervises the server (restart once; kill on quit)          │
└──────────────────────────────────────────────────────────────────────────────────────────┘
                    │ stdio: spawns child, reads GAMELAUNCHER_READY {"port":…,"assetsDir":"…"}
                    ▼
┌──────────────────────── Node WebSocket server (src/server, standalone) ────────────────────┐
│  long-running process OUTSIDE Electron; binds 127.0.0.1:<port> (ephemeral by default)      │
│  owns all OS side effects: game processes, poweroff, /dev/input                            │
└──────────────────────────────────────────────────────────────────────────────────────────┘
                    ▲
                    │ WebSocket (JSON envelopes, see PROTOCOL.md)
┌───────────────────┴─────────────────────────── Angular renderer (src/ui) ──────────────────┐
│  zero-privilege UI: signals store + pure focus machine; no fs, no child_process, no WS     │
│  knowledge outside core services; loads over app:// with relative asset paths              │
└────────────────────────────────────────────────────────────────────────────────────────────┘
```

The server is a separate process on purpose: it survives window reloads, can
run without Electron during development (`npm run dev`, `npm start`), and the
renderer stays a pure client with no OS access. The shell supervises the
server: spawn, parse the ready line, pass the port to the renderer, restart
once on unexpected exit, kill on quit.

## Module boundaries

```
src/
  contracts/   ← shared wire contract (Zod schemas, names, helpers). NO imports
                  from server/ui/shell. Imported by both sides. Authoritative with
                  docs/PROTOCOL.md.
  server/       ← Node process. MUST NOT import src/ui.
    bus.ts               internal typed event bus (services ⇄ transport)
    transport/           ws-server.ts (127.0.0.1 bind, JSON parse, broadcast)
                         router.ts (envelope validation, action dispatch, replies)
    services/            games-repository, game-session, power-service,
                         controller-service — pure-ish, adapters injected
    adapters/linux/      ALL OS side effects (spawn, systemctl, /dev/input/js*)
    bootstrap.ts         composition root (config + adapters + services + bus)
    main.ts              standalone entry (ready handshake, signals)
  ui/           ← Angular app. MUST NOT import src/server.
    app/            components (one .ts per component, inline template/styles)
    core/           store (signals), WsClientService, BridgeService,
                    KeyboardService, focus machine (pure reducer)
  shell/        ← Electron main (plain JS): app protocol, window, server supervisor
config/         games.yaml(.example), launcher.yaml(.example)
tests/
  server/       vitest, node env        tests/contracts/  vitest, node env
  ui/           ng test (vitest/jsdom)  tests/fixtures/   shared fixtures
```

Rules:

- `src/server` and `src/ui` never import each other. Only `src/contracts` is
  shared.
- Launch commands, args, env and cwd exist only inside `src/server` and are
  never serialized into events or replies (enforced by strict view models in
  `src/contracts/view-models.ts`).
- OS effects (spawn, poweroff, input devices) live only in
  `src/server/adapters/linux/` behind injected ports; tests inject fakes.
  Real poweroff is additionally gated by `GAMELAUNCHER_DRY_RUN=1`.
- Components read store signals and emit intents; only core services touch
  the WebSocket; the focus machine is a pure reducer.

## Data flow

Input → action:

```
keyboard / controller ──▶ UI KeyboardService / controller_input events
                         ──▶ focus machine (pure state transitions, emits intents)
                         ──▶ BridgeService / WsClientService: buildActionEnvelope(...)
                         ──▶ server router: parseActionEnvelope → dispatch
```

Server → UI state:

```
service (game session, power, controller)
  ──▶ bus ──▶ transport broadcasts buildEventEnvelope(...) to every client
UI: parseEventEnvelope ──▶ BridgeService ──▶ store signals ──▶ components render
```

Reply flow: every action gets exactly one reply matched by `correlationId`
(success result or error code from `src/contracts/errors`). Typical launch
sequence:

```
UI ── action open_game ──▶ server
UI ◀── reply ok { gameId }                (acknowledged)
UI ◀── event  game_started { gameId }     (overlay closes, running state)
... game exits ...
UI ◀── event  game_closed { gameId, exitCode, signal, durationMs }
```

Failure path: reply `ok: false` with `GAME_NOT_FOUND` / `GAME_ALREADY_RUNNING`
/ `SPAWN_FAILED`, plus a broadcast `game_open_failed` event.

## Configuration

Two files, both local-only and gitignored (examples are committed):

- `config/games.yaml` — game catalog (S02 owns its schema): platforms,
  games, launch data, asset base dir. Never leaves the server.
- `config/launcher.yaml` — runtime config, schema in
  `src/contracts/launcher-config.ts`:

  ```yaml
  version: 1
  server:    { port: 0, dryRun: false }
  logging:   { level: info }          # debug | info | warn | error
  controller:
    deny:  []                          # device match rules
    allow: [{ name: "vpad*" }]
  ```

### Layering and precedence

```
env vars  >  config/launcher.yaml  >  built-in defaults (DEFAULT_LAUNCHER_CONFIG)
```

- `GAMELAUNCHER_CONFIG` — path to the YAML file (default `config/launcher.yaml`).
- `GAMELAUNCHER_GAMES` — path to the games catalog (default `config/games.yaml`).
- `GAMELAUNCHER_PORT` — overrides `server.port`.
- `GAMELAUNCHER_DRY_RUN` — overrides `server.dryRun` (`1`/`true` enables).
- Missing file → defaults. Malformed file (bad `version`, unknown keys,
  bad device rules) → clear startup error, non-zero exit. Validation is the
  shared `parseLauncherConfig`, so tests exercise exactly what the server
  accepts.

### Controller allowlisting

`controller.allow` / `controller.deny` hold device match rules (`name`
glob, `vendor` + `product` hex pair, `path` glob — see
`src/contracts/device-rules.ts`). A `deny` match wins; empty `allow` accepts
everything (fail-open); otherwise non-matching devices are fully ignored —
never opened, no events, no UI trace. Evaluation is the pure
`isDeviceAccepted(device, rules)` reused by server code and tests.
