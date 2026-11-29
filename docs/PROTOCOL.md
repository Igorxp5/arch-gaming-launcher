# PROTOCOL — WebSocket wire contract

This document is the human-readable mirror of `src/contracts/` — the single
authoritative wire contract shared by the server (`src/server`) and the UI
(`src/ui`). **Names here must match `src/contracts` exactly**; the test in
`tests/contracts/protocol-doc.test.ts` enforces this in both directions.

If code and this document disagree, both are wrong until fixed.

## Transport

- WebSocket, text frames, UTF-8 JSON objects.
- The server binds to `127.0.0.1` only (never a routable interface).
- Multiple UI clients may connect; all events are broadcast to all clients.
- Every message is one envelope, discriminated by its `kind` field:
  `action` (client → server), `event` and `reply` (server → client).
- Malformed JSON, unknown `kind`, unknown actions and invalid payloads must
  never crash the server: the connection is kept and, where a `correlationId`
  is known, an error reply is sent.
- Inbound messages are size-capped at 1 MiB (transport option `maxMessageBytes`,
  configurable). An oversized frame is rejected before it is buffered or parsed:
  the server closes only the offending connection (WebSocket close code 1009)
  and every other client is unaffected. Legitimate envelopes are orders of
  magnitude below the cap, so no protocol client ever sees this close.

## Envelopes

### Action envelope (client → server)

| Field           | Type          | Notes                                             |
| --------------- | ------------- | ------------------------------------------------- |
| `kind`          | `"action"`    | Literal discriminator.                            |
| `action`        | string        | One of the action names below.                    |
| `payload`       | object        | Validated per action. Required (use `{}` if empty). |
| `correlationId` | string        | Non-empty. Client-generated (`crypto.randomUUID()`). Echoed by the matching reply. |

```json
{ "kind": "action", "action": "open_game", "payload": { "gameId": "steam/hades" }, "correlationId": "9f0c…" }
```

### Event envelope (server → client, broadcast)

| Field    | Type   | Notes                          |
| -------- | ------ | ------------------------------ |
| `kind`   | `"event"` | Literal discriminator.      |
| `event`  | string | One of the event names below.  |
| `payload`| object | Validated per event. Required. |

Events are fire-and-forget: they never carry a `correlationId`.

### Reply envelope (server → client)

Success:

| Field           | Type     | Notes                                        |
| --------------- | -------- | -------------------------------------------- |
| `kind`          | `"reply"`| Literal discriminator.                       |
| `ok`            | `true`   | Success flag.                                |
| `correlationId` | string   | The `correlationId` of the action being answered. |
| `result`        | object   | Validated against the action's result schema. Required. |

Failure:

| Field           | Type      | Notes                                  |
| --------------- | --------- | -------------------------------------- |
| `kind`          | `"reply"` | Literal discriminator.                 |
| `ok`            | `false`   |                                        |
| `correlationId` | string    |                                        |
| `error`         | object    | `{ "code": <error code>, "message": <string> }`. Both keys required. |

```json
{ "kind": "reply", "ok": false, "correlationId": "9f0c…", "error": { "code": "GAME_ALREADY_RUNNING", "message": "Hades is already running" } }
```

An action gets exactly one reply: success XOR failure. Side effects that
happen later are reported as events.

## Actions

Action names are imperative. Payload and result objects are strict: unknown
keys are rejected with `INVALID_PAYLOAD`.

### `list_games`

Fetch the full sanitized catalog. No parameters.

Payload: `{}`

Result:

| Field           | Type                      | Notes                                    |
| --------------- | ------------------------- | ---------------------------------------- |
| `platforms`     | array of platform objects | Display order = configured order.        |
| `runningGameId` | string \| null            | Currently running game id, null if none. |

Platform object: `id` (string), `title` (string), `games` (array of game
objects, see Game view model).

Possible errors: `INTERNAL_ERROR`.

### `open_game`

Start a game. Exactly one game runs at a time.

Payload:

| Field    | Type   | Notes                    |
| -------- | ------ | ------------------------ |
| `gameId` | string | Non-empty game id.       |

Result (immediate acknowledgement; the lifecycle follows as events):

| Field    | Type   | Notes              |
| -------- | ------ | ------------------ |
| `gameId` | string | The started game.  |

Possible errors: `INVALID_PAYLOAD`, `GAME_NOT_FOUND`, `GAME_ALREADY_RUNNING`,
`SPAWN_FAILED`, `INTERNAL_ERROR`.

### `close_game`

Stop the running game and return to the launcher. The game is killed in the
background: the reply is the acknowledgement and `game_closed` follows as an
event. With no game running the action fails with `GAME_NOT_RUNNING`.

Payload:

| Field     | Type   | Notes                                  |
| --------- | ------ | -------------------------------------- |
| `confirm` | `true` | Literal true. Anything else → `INVALID_PAYLOAD`. |

Result (immediate acknowledgement; the lifecycle follows as events):

| Field    | Type   | Notes                 |
| -------- | ------ | --------------------- |
| `gameId` | string | The game being closed. |

Possible errors: `INVALID_PAYLOAD`, `GAME_NOT_RUNNING`, `INTERNAL_ERROR`.

### `shutdown`

Power off the machine. The reply is sent first; the power-off runs after a
short delay. The action refuses to run in dry-run mode at the adapter level.

Payload:

| Field     | Type   | Notes                                  |
| --------- | ------ | -------------------------------------- |
| `confirm` | `true` | Literal true. Anything else → `INVALID_PAYLOAD`. |

Result: `{}` (acknowledgement).

Possible errors: `INVALID_PAYLOAD`, `INTERNAL_ERROR`.

## Events

Event names are past tense. Payload objects are strict.

### `game_started`

A game process started successfully.

| Field    | Type   |
| -------- | ------ |
| `gameId` | string |

### `game_closed`

A game process exited. Emitted exactly once per started game.

| Field        | Type              | Notes                              |
| ------------ | ----------------- | ---------------------------------- |
| `gameId`     | string            |                                    |
| `exitCode`   | number \| null    | Null when killed by a signal.      |
| `signal`     | string \| null    | Signal name, e.g. `SIGTERM`; null on normal exit. |
| `durationMs` | number            | Run time in milliseconds.          |

### `game_open_failed`

A game failed to start. Carries the same error information as the failed
reply, broadcast so every client can react.

| Field     | Type         | Notes                                    |
| --------- | ------------ | ---------------------------------------- |
| `gameId`  | string       |                                          |
| `code`    | error code   | The wire error code for the failure.     |
| `message` | string       | Human-readable reason.                   |

### `game_menu_requested`

The Start/Menu button (semantic action `menu`) was pressed while a game was
running. The server asks every client whether to close the game; the UI raises
the launcher window and shows a Cancel / Close Game dialog. Presses with no
running game produce no event.

| Field    | Type   | Notes                              |
| -------- | ------ | ---------------------------------- |
| `gameId` | string | The currently running game.        |

### `controller_connected`

An allowlisted input device was accepted (devices ignored by the filter
never produce any event).

| Field    | Type                                       |
| -------- | ------------------------------------------ |
| `device` | `{ "index": number, "name": string }`      |

### `controller_disconnected`

A previously connected device was removed.

| Field   | Type   |
| ------- | ------ |
| `index` | number |

### `controller_input`

A mapped button transition. Raw buttons are mapped to semantic actions:
`left`, `right`, `up`, `down`, `ok`, `back`, `power`, `menu`. Unknown buttons
are ignored.

| Field    | Type   | Notes                                        |
| -------- | ------ | -------------------------------------------- |
| `index`  | number | Controller index.                            |
| `action` | string | One of: `left` \| `right` \| `up` \| `down` \| `ok` \| `back` \| `power` \| `menu`. |
| `phase`  | string | `press` (initial), `repeat` (auto-repeat while held), `release`. |

## Error codes

Every failure reply and the `code` of `game_open_failed` uses exactly one of:

| Code                  | Meaning                                                            |
| --------------------- | ------------------------------------------------------------------ |
| `UNKNOWN_ACTION`      | The router received an action name that does not exist.            |
| `INVALID_PAYLOAD`     | Envelope shape or payload failed schema validation.                |
| `GAME_NOT_FOUND`      | `open_game` referenced a game id that does not exist.              |
| `GAME_ALREADY_RUNNING`| A game is already running; only one game runs at a time.           |
| `GAME_NOT_RUNNING`    | `close_game` was requested while no game was running.              |
| `SPAWN_FAILED`        | The game process could not be spawned.                             |
| `INTERNAL_ERROR`      | Unexpected server-side failure; message never leaks internals.     |

## View models

The UI only ever sees sanitized view models. Game data **never** contains
launch commands, arguments, environment or working directories — that data
stays inside the server. All view models are strict objects: unknown keys are
rejected when parsed.

### Game view model

| Field         | Type                        | Notes                                             |
| ------------- | --------------------------- | ------------------------------------------------- |
| `id`          | string                      | Unique, e.g. `steam/hades`.                       |
| `title`       | string                      |                                                   |
| `platform`    | string                      | Platform id this game belongs to.                 |
| `cover`       | string \| null              | Asset key (see Asset URLs), null when absent.     |
| `background`  | string \| null              | Asset key, null when absent.                      |
| `description` | string \| null              |                                                   |
| `publisher`   | string \| null              |                                                   |
| `release`     | string \| null              | Typically `YYYY-MM-DD`.                           |
| `players`     | `"single"` \| `"multi"`     |                                                   |
| `online`      | boolean                     | Online-capable badge.                             |

### Controller device view model

| Field   | Type   | Notes                          |
| ------- | ------ | ------------------------------ |
| `index` | number | Stable while connected.        |
| `name`  | string | Kernel input device name.      |

## Asset URLs

`cover` and `background` are asset KEYS relative to the server's assets
directory. The Electron shell registers the `app://assets/` prefix against
that directory; the UI builds URLs with the contract helpers:

- `buildAssetUrl(kind, key)` → `app://assets/<encoded key>`
- `coverUrl(game)` / `backgroundUrl(game)` → URL or `null` when absent.

Keys must be relative and must not traverse with `..`; each path segment is
percent-encoded.

## Contract evolution

- Every object schema in `src/contracts` is `.strict()`: unknown keys are
  rejected on both sides, so a new field is a deliberate change.
- Adding/renaming an action, event, field or error code requires updating
  `src/contracts` AND this document in the same commit; the doc-sync test
  fails otherwise.
- Parsing untrusted input never throws: parsers return a typed result with
  one of the error codes above.
