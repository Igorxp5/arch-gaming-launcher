# arch-gaming-launcher

A Linux gaming launcher: an Electron kiosk shell rendering an Angular UI,
driven by a standalone Node WebSocket server that owns all OS side effects
(game processes, power off, joystick input). Game launch commands, args, env
and working directories never leave the server; the UI only ever speaks the
WebSocket contract in [`docs/PROTOCOL.md`](docs/PROTOCOL.md).

- Architecture and module boundaries: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)
- Wire contract (actions, events, envelopes): [`docs/PROTOCOL.md`](docs/PROTOCOL.md)
- Task board / project status: [`docs/PLAN.md`](docs/PLAN.md)
- UI parity audit vs. the reference design: [`docs/ui-parity.md`](docs/ui-parity.md)

## Requirements

- Linux only (joystick, power and process adapters are Linux-specific).
- Node.js ≥ 26 and npm.
- A display is needed only to *run* the UI; tests, builds and the headless
  smoke recipe below need none.

## Install

```sh
npm ci
```

**Electron binary workaround (required to run the app on this setup).**
The `electron` npm package downloads its binary in a `postinstall` script.
When npm is configured with an install-scripts allow-list (e.g. an `~/.npmrc`
containing `allow-scripts=...`, which silently skips every other package's
install scripts), the binary is never fetched and Electron fails to launch
with *"Electron failed to install correctly"*. The non-interactive fix after
`npm ci`/`npm install`:

```sh
node node_modules/electron/install.js
```

(Interactively you can instead run `npm approve-scripts electron` and rebuild.
The same policy also skips `esbuild`, `@parcel/watcher`, `lmdb` and
`msgpackr-extract` install scripts — none of them need approving: the tests,
the Angular build and the esbuild bundle all pass without those scripts.)

The unit/integration suites never need the Electron binary — only running the
desktop shell does. Verify the binary with:

```sh
node -e "console.log(require('electron'))"   # → .../node_modules/electron/dist/electron
```

## Configuration

Both runtime configs are **local-only and gitignored**; the committed
`.example` files are the templates.

```sh
cp config/games.yaml.example   config/games.yaml     # required to boot
cp config/launcher.yaml.example config/launcher.yaml # optional, defaults exist
```

- `config/games.yaml` — the game catalog (platforms, games, covers, launch
  commands). The server refuses to start without it and the error points at
  the example file. `launch` data never reaches the UI.
- `config/launcher.yaml` — runtime options: `server.port`, `server.dryRun`,
  `logging.level`, `controller.deny` / `controller.allow` device rules. A
  missing file means defaults; a malformed one is a clear startup error
  (non-zero exit). Unknown keys are rejected.
  The authoritative schema is `src/contracts/launcher-config.ts`.

### Environment variables (override the file, which overrides defaults)

| Variable               | Effect                                                          |
| ---------------------- | --------------------------------------------------------------- |
| `GAMELAUNCHER_CONFIG`  | path to `launcher.yaml` (default `config/launcher.yaml`)        |
| `GAMELAUNCHER_PORT`    | overrides `server.port` (`0` → ephemeral port)                  |
| `GAMELAUNCHER_DRY_RUN` | any value except empty/`0` forces dry-run mode (see Safety)     |
| `GAMELAUNCHER_WINDOWED`| shell-only: `1` disables kiosk/fullscreen (desktop development) |
| `GAMELAUNCHER_SMOKE`   | shell-only: `1` runs the headless self-check and quits (below)  |

The Electron shell forwards `GAMELAUNCHER_CONFIG` and `GAMELAUNCHER_DRY_RUN`
to the server child and always spawns it with `GAMELAUNCHER_PORT=0`.

## Development

```sh
npm run dev                    # build server + UI, then launch the kiosk shell
npm run dev -- --windowed      # extra args after `--` go to Electron
GAMELAUNCHER_DRY_RUN=1 GAMELAUNCHER_WINDOWED=1 npm run dev   # typical desktop dev
```

## Tests

```sh
npm test          # full suite: server/contracts/shell (Node) + UI (jsdom)
npm run test:server   # vitest Node projects with v8 coverage + thresholds
npm run test:ui       # Angular unit-test builder (Vitest in jsdom)
npm run typecheck     # tsc --noEmit
```

`test:server` enforces ≥ 90 % statement coverage on `src/server/services/**`,
`src/server/transport/**`, `bus.ts` and `bootstrap.ts`; the real-device
adapters (`src/server/adapters/linux`) stay report-only. No test ever spawns
a real game or powers off the machine — power and process adapters are
injected fakes (see `docs/ARCHITECTURE.md`).

## Build & run

```sh
npm run build        # → dist/ui/browser/* (Angular, hashed) + dist/server/main.js (esbuild bundle)
npm start            # build, then run the Electron shell (src/shell/main.js)
npm run start:server # just the built server; prints GAMELAUNCHER_READY {"port":…,"assetsDir":"…"}
npm run electron     # just the Electron shell (expects a prior build)
```

`npm start` boots the real server as a child process, waits for its
`GAMELAUNCHER_READY` handshake on stdout, loads the UI over `app://` and
terminates the child on quit. The server binds to **127.0.0.1 only**.

## Headless smoke (safe, no display, no real game/poweroff)

Both recipes below run with `GAMELAUNCHER_DRY_RUN=1`, so the dry-run fakes
replace the real process-runner and power-executor entirely.

### Electron shell smoke (`GAMELAUNCHER_SMOKE=1`)

Requires the Electron binary (Install section). Renders the UI, counts the
game cards, then quits through the preload bridge and verifies the server
child dies with it:

```sh
GAMELAUNCHER_SMOKE=1 GAMELAUNCHER_DRY_RUN=1 GAMELAUNCHER_WINDOWED=1 \
  timeout 90 npx electron src/shell/main.js --ozone-platform=headless --disable-gpu
```

Expected log sequence (verified output, exit code 0):

```
[shell] spawning server (node …/dist/server/main.js) — initial
[shell] stderr: dry-run mode active (server.dryRun or GAMELAUNCHER_DRY_RUN): no game is ever spawned and power-off is a no-op
[shell] stdout: websocket transport listening on ws://127.0.0.1:<port>
[shell] server ready on 127.0.0.1:<port> (assets …/assets)
[shell] ui loaded: app://ui/index.html?ws=127.0.0.1%3A<port>
[shell] smoke: 4 game card(s) rendered; bridge wsUrl=ws://127.0.0.1:<port>
[shell] smoke: quitting via bridge
[shell] stdout: launcher shutting down
[shell] stdout: websocket transport closed
[shell] stdout: launcher stopped
```

Card count equals the number of games in your `config/games.yaml`. Afterwards
no server child must remain:

```sh
ps -eo cmd | grep '[d]ist/server/main.js'   # must print nothing
```

### Server lifecycle smoke (production bundle, scripted WS client)

```sh
npm run build
node tests/e2e/server-smoke.mjs
```

The script spawns the real `dist/server/main.js` exactly as the shell does
(dry-run, ephemeral port, scratch cwd with the `tests/fixtures/games.yaml`
catalog) and drives it with a plain `ws` client: ready handshake →
`list_games` (asserting no launch data on the wire) → `open_game` →
`game_started` → `SIGTERM` → `game_closed` broadcast → exit 0. The scripted
client is the automatable equivalent of keyboard/controller navigation — the
full UI-level flows (focus machine, overlays, toasts) are covered in jsdom by
`tests/ui/interaction.spec.ts`. Expected tail:

```
[e2e] SIGTERM: game_closed {"gameId":"steam/hades","exitCode":null,"signal":null,"durationMs":15}
[e2e] server exited cleanly (code 0)
[e2e] PASS — full lifecycle: ready → list_games → open_game → game_started → SIGTERM → game_closed → exit 0
```

## Safety

- The WebSocket server binds `127.0.0.1` only — never a routable interface.
- `GAMELAUNCHER_DRY_RUN=1` (or `server.dryRun: true`) replaces the real OS
  adapters before they are ever constructed: games are dummy processes and
  power-off is a no-op. The smoke recipes above always use it.
- The `shutdown` action requires `{ "confirm": true }`; the reply is sent
  before the delayed power-off, which a dry-run adapter refuses to execute.
- Tests never call real `systemctl`/`shutdown` and never spawn real games —
  they inject fake executors/runners (AGENTS.md §8/§9).

## Controller allow/deny rules

Joystick filtering lives in `launcher.yaml` under `controller.deny` /
`controller.allow` — commented examples in
[`config/launcher.yaml.example`](config/launcher.yaml.example), semantics in
`docs/ARCHITECTURE.md`, schema in `src/contracts/launcher-config.ts`. In
short: a `deny` match always wins; an empty/omitted `allow` accepts every
device (fail-open); with rules present, non-matching devices are fully
invisible (no events, no UI trace). Rules match the kernel device `name`,
`vendor`+`product` (hex, only together) or sysfs `path` — case-insensitive
globs, AND-ed inside a rule, OR-ed across rules.

## Manual desktop smoke (real screen)

Everything automated above, plus what jsdom and headless cannot judge, is the
human checklist:

```sh
cp config/games.yaml.example config/games.yaml
GAMELAUNCHER_DRY_RUN=1 GAMELAUNCHER_WINDOWED=1 npm run dev
```

- Keyboard: `← ↑ ↓ →` move focus, `Enter`/`Space` select (launch overlay +
  dry-run "game"), `Esc`/`Backspace` back/cancel, `P` power dialog (Cancel by
  default, confirm shows the off screen — dry-run never powers anything off).
- Gamepad (plug one in — a toast must announce it and the legend must
  switch): dpad navigates, `A` = ok, `B` = back, `Start` = power (button map:
  js codes 0→ok, 1→back, 8→power). Close the dry-run game with `Esc`/`B` and
  watch the `game_closed` toast.
- Then walk the six browser-only items left open by the U08 source-level
  parity audit — blur stack rendering/performance on the real GPU,
  crossfade/clone-flight animation feel, the real font fallback chain on
  Arch, `scrollIntoView` centering of the focused card at 1280×720 with 4+
  lanes, the toast fade-out tail (ours currently pops out at TTL), and the
  fixed 24 h `HH:MM` clock decision vs. the reference's locale-dependent
  format — in [`docs/ui-parity.md`](docs/ui-parity.md) § "Not verifiable
  without a real browser".
