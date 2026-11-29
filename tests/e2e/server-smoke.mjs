#!/usr/bin/env node
/**
 * U10 — scripted end-to-end smoke against the REAL production server bundle.
 *
 * This is the automatable equivalent of driving the launcher UI with the
 * keyboard/controller: every step a user takes in the renderer (browse the
 * catalog, select a game, quit the launcher) is reproduced here as plain
 * WebSocket envelopes against `dist/server/main.js`, exactly as the Electron
 * shell spawns it. The full UI-level flows (focus machine, overlays, toasts)
 * are covered in jsdom by `tests/ui/interaction.spec.ts`; this script proves
 * the built server binary itself completes the same lifecycle.
 *
 * Flow (all assertions throw and exit 1):
 *  1. spawn `node dist/server/main.js` in a scratch cwd holding a fixture
 *     `config/games.yaml` (copy of `tests/fixtures/games.yaml`), with
 *     `GAMELAUNCHER_DRY_RUN=1` and `GAMELAUNCHER_PORT=0`;
 *  2. scan stdout for the `GAMELAUNCHER_READY {...}` handshake (the transport
 *     logs noise first; exactly one ready line must appear);
 *  3. WS client: `list_games` → sanitized catalog, no launch data on the wire;
 *  4. `open_game` → ok reply + `game_started` event (dry-run fake runner —
 *     no process is ever spawned);
 *  5. SIGTERM → `game_closed` event broadcast to the live client + exit 0.
 *
 * Safety (AGENTS.md §8): dry-run keeps the power executor and process runner
 * as fakes, so this script can never launch a real game or power off the
 * machine. `shutdown` is deliberately not exercised here; it is covered with
 * mocked executors in `tests/server/`.
 *
 * Run: `npm run build && node tests/e2e/server-smoke.mjs`
 */
import { spawn } from 'node:child_process';
import { copyFileSync, mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import WebSocket from 'ws';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const serverEntry = path.join(repoRoot, 'dist', 'server', 'main.js');
const fixtureGames = path.join(repoRoot, 'tests', 'fixtures', 'games.yaml');
const READY_PREFIX = 'GAMELAUNCHER_READY ';
const OPEN_TIMEOUT_MS = 20_000;

const log = (message) => console.log(`[e2e] ${message}`);
/** @type {import('node:child_process').ChildProcess | null} */
let server = null;
const fail = (message) => {
  console.error(`[e2e] FAIL: ${message}`);
  // Never leave the spawned server orphaned behind a failure exit.
  try {
    server?.kill('SIGKILL');
  } catch {
    /* already dead */
  }
  process.exit(1);
};

// --- scratch cwd with a fixture games.yaml -------------------------------
const workDir = mkdtempSync(path.join(tmpdir(), 'gl-e2e-'));
mkdirSync(path.join(workDir, 'config'), { recursive: true });
copyFileSync(fixtureGames, path.join(workDir, 'config', 'games.yaml'));

// --- 1+2. spawn the built server, await the ready handshake --------------
server = spawn(process.execPath, [serverEntry], {
  cwd: workDir,
  env: { ...process.env, GAMELAUNCHER_DRY_RUN: '1', GAMELAUNCHER_PORT: '0' },
  stdio: ['ignore', 'pipe', 'pipe'],
});

/** @type {{ port: number, assetsDir: string } | null} */
let info = null;
let readyLineCount = 0;
let readyResolve;
const readyPromise = new Promise((resolve) => {
  readyResolve = resolve;
});

server.stdout.setEncoding('utf8');
server.stderr.setEncoding('utf8');
server.stdout.on('data', (chunk) => {
  for (const line of String(chunk).split('\n')) {
    if (line.trim().length === 0) continue;
    if (line.startsWith(READY_PREFIX)) {
      // Same scan semantics as the shell's ReadyLineScanner and the boot
      // tests: noise may precede the handshake, exactly one line carries it.
      readyLineCount += 1;
      if (readyLineCount > 1) fail('more than one ready line on stdout');
      const payload = JSON.parse(line.slice(READY_PREFIX.length));
      if (!Number.isInteger(payload.port) || typeof payload.assetsDir !== 'string') {
        fail(`ready payload invalid: ${line}`);
      }
      info = payload;
      log(`server ready on 127.0.0.1:${payload.port} (assets ${payload.assetsDir})`);
      readyResolve();
    } else {
      log(`server stdout: ${line}`);
    }
  }
});
server.stderr.on('data', (chunk) => {
  for (const line of String(chunk).split('\n')) {
    if (line.trim().length > 0) log(`server stderr: ${line}`);
  }
});

/** @type {Array<{ event: string, payload: any }>} */
const events = [];

const exitPromise = new Promise((resolve) => {
  server.once('exit', (code, signal) => resolve({ code, signal }));
});

const watchdog = setTimeout(() => {
  fail(`smoke did not finish within ${OPEN_TIMEOUT_MS}ms`);
}, OPEN_TIMEOUT_MS);
watchdog.unref?.();

await readyPromise;
if (server.exitCode !== null) fail(`server exited before we could connect: ${server.exitCode}`);

// --- WS client helpers ----------------------------------------------------
const socket = new WebSocket(`ws://127.0.0.1:${info.port}`);
socket.on('message', (raw) => {
  const message = JSON.parse(String(raw));
  if (message.kind === 'event') events.push(message);
});
await new Promise((resolve, reject) => {
  socket.once('open', resolve);
  socket.once('error', reject);
});
log('websocket client connected');

/** Send an action and resolve with its reply envelope. */
function request(action, payload) {
  const correlationId = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no reply for '${action}'`)), 10_000);
    const onMessage = (raw) => {
      const message = JSON.parse(String(raw));
      if (message.kind === 'reply' && message.correlationId === correlationId) {
        clearTimeout(timer);
        socket.off('message', onMessage);
        resolve(message);
      }
    };
    socket.on('message', onMessage);
    socket.send(JSON.stringify({ kind: 'action', action, payload, correlationId }));
  });
}

/** Await the next `game_started`/`game_closed` event for a game id. */
function awaitEvent(event, gameId) {
  const existing = events.find((entry) => entry.event === event && entry.payload.gameId === gameId);
  if (existing !== undefined) return Promise.resolve(existing.payload);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`event '${event}' for '${gameId}' never arrived`)),
      10_000,
    );
    const onMessage = (raw) => {
      const message = JSON.parse(String(raw));
      if (message.kind === 'event' && message.event === event && message.payload.gameId === gameId) {
        clearTimeout(timer);
        socket.off('message', onMessage);
        resolve(message.payload);
      }
    };
    socket.on('message', onMessage);
  });
}

// --- 3. list_games ---------------------------------------------------------
const listReply = await request('list_games', {});
if (listReply.ok !== true) fail(`list_games failed: ${JSON.stringify(listReply.error)}`);
const catalog = JSON.stringify(listReply.result);
for (const leak of ['launch', 'command', 'cwd', 'env', 'steam://', 'pcsx2']) {
  if (catalog.includes(leak)) fail(`list_games result leaked launch data ('${leak}')`);
}
const platformIds = listReply.result.platforms.map((p) => p.id);
const gameCount = listReply.result.platforms.reduce((n, p) => n + p.games.length, 0);
log(
  `list_games ok: ${platformIds.length} platforms [${platformIds.join(', ')}], ` +
    `${gameCount} games, runningGameId=${listReply.result.runningGameId} (launch data absent)`,
);

// --- 4. open_game (dry-run fake runner) ------------------------------------
const startedPromise = awaitEvent('game_started', 'steam/hades');
const openReply = await request('open_game', { gameId: 'steam/hades' });
if (openReply.ok !== true) fail(`open_game failed: ${JSON.stringify(openReply.error)}`);
const started = await startedPromise;
log(`open_game ok: game_started ${JSON.stringify(started)} (dry-run: no process spawned)`);

// --- 5. SIGTERM → game_closed + clean exit ---------------------------------
const closedPromise = awaitEvent('game_closed', 'steam/hades');
server.kill('SIGTERM');
const closed = await closedPromise;
if (typeof closed.durationMs !== 'number') fail(`game_closed payload invalid: ${JSON.stringify(closed)}`);
log(`SIGTERM: game_closed ${JSON.stringify(closed)}`);

const { code, signal } = await exitPromise;
if (code !== 0 || signal !== null) {
  fail(`server exited unclean (code ${String(code)}, signal ${String(signal)})`);
}
log('server exited cleanly (code 0)');

// The server closed the transport during shutdown; if the peer already hung
// up, 'close' fired before this listener could attach — don't wait on it.
if (socket.readyState !== WebSocket.CLOSED) {
  await new Promise((resolve) => socket.once('close', resolve));
}
log('PASS — full lifecycle: ready → list_games → open_game → game_started → SIGTERM → game_closed → exit 0');
clearTimeout(watchdog);
process.exit(0);
