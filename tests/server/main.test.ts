/**
 * Integration tests for the standalone entry (S06).
 *
 * The entry is exercised the way the U09 shell will use it: esbuild-bundle
 * `src/server/main.ts` (mirroring `npm run build:server`), spawn
 * `node <bundle>.js` in a temp workspace with fixture configs, parse the
 * `GAMELAUNCHER_READY` line from stdout, talk real WebSocket, then SIGTERM.
 * Nothing real is ever spawned or powered off: dry-run stays on and no test
 * sends `open_game`/`shutdown` to the spawned server.
 */
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';

import { WebSocket } from 'ws';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { build } from 'esbuild';

import { buildActionEnvelope } from '../../src/contracts/envelopes';
import type { ListGamesResult } from '../../src/contracts/view-models';
import { READY_LINE_PREFIX } from '../../src/server/main';

const GAMES_FIXTURE = new URL('../fixtures/games.yaml', import.meta.url);
const MAIN_ENTRY = new URL('../../src/server/main.ts', import.meta.url);

let bundlePath: string;
const tempDirs: string[] = [];
const children: ChildProcess[] = [];

beforeAll(async () => {
  const dir = mkdtempSync(join(tmpdir(), 's06-main-'));
  tempDirs.push(dir);
  bundlePath = join(dir, 'main.bundle.js');
  // Same pipeline as `npm run build:server` (including the createRequire
  // banner it needs for the CJS `yaml`/`ws` deps), output into the temp dir.
  await build({
    entryPoints: [fileURLToPath(MAIN_ENTRY)],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    banner: {
      js: "import{createRequire}from'node:module';const require=createRequire(import.meta.url);",
    },
    outfile: bundlePath,
  });
});

afterAll(async () => {
  for (const child of children) {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
    }
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Spawn helpers
// ---------------------------------------------------------------------------

interface ReadyInfo {
  port: number;
  assetsDir: string;
}

interface FinishedInfo {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
}

interface SpawnOptions {
  /**
   * Signal sent SYNCHRONOUSLY in the moment the ready line is parsed —
   * zero event-loop hops. This is the tightest possible consumer (exactly
   * what the U09 shell does) and the only reliable way to catch a process
   * that arms its signal handlers after announcing readiness.
   */
  signalOnReady?: NodeJS.Signals;
}

interface SpawnedLauncher {
  child: ChildProcess;
  /** Resolves on the ready line; rejects if the process dies before it. */
  ready: Promise<ReadyInfo>;
  /** Resolves with the final exit code and captured output. */
  finished: Promise<FinishedInfo>;
}

function spawnLauncher(workspace: string, env: Record<string, string>, options: SpawnOptions = {}): SpawnedLauncher {
  const child = spawn(process.execPath, [bundlePath], {
    cwd: workspace,
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.push(child);

  let stdout = '';
  let stderr = '';
  let resolveReady!: (info: ReadyInfo) => void;
  let rejectReady!: (error: Error) => void;
  const ready = new Promise<ReadyInfo>((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  // Mark as handled: tests that never await `ready` (startup-error cases)
  // must not produce unhandled rejections; awaiting still sees the rejection.
  ready.catch(() => {});
  let readySeen = false;

  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    stdout += chunk;
    for (const line of stdout.split('\n')) {
      if (!readySeen && line.startsWith(READY_LINE_PREFIX)) {
        readySeen = true;
        // Fire BEFORE resolving: the signal must reach the child in the
        // same tick the ready line is observed, with no scheduling gap.
        if (options.signalOnReady !== undefined) {
          child.kill(options.signalOnReady);
        }
        resolveReady(JSON.parse(line.slice(READY_LINE_PREFIX.length)) as ReadyInfo);
      }
    }
  });
  child.stderr.on('data', (chunk: string) => {
    stderr += chunk;
  });

  const finished = new Promise<FinishedInfo>((resolve) => {
    child.once('exit', (code, signal) => {
      if (!readySeen) {
        rejectReady(
          new Error(`process exited (code ${String(code)}, signal ${String(signal)}) before ready\nstdout: ${stdout}\nstderr: ${stderr}`),
        );
      }
      resolve({ code, signal, stdout, stderr });
    });
  });

  return { child, ready, finished };
}

/** Temp workspace with `config/games.yaml` (fixture) and optional launcher.yaml. */
function makeWorkspace(launcherYaml: string | null): string {
  const dir = mkdtempSync(join(tmpdir(), 's06-main-ws-'));
  tempDirs.push(dir);
  mkdirSync(join(dir, 'config'));
  writeFileSync(join(dir, 'config', 'games.yaml'), readFileSync(GAMES_FIXTURE, 'utf8'));
  if (launcherYaml !== null) {
    writeFileSync(join(dir, 'config', 'launcher.yaml'), launcherYaml);
  }
  return dir;
}

// ---------------------------------------------------------------------------
// Minimal WS client
// ---------------------------------------------------------------------------

async function listGames(port: number): Promise<{ ok: boolean; result?: ListGamesResult }> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`);
  try {
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', () => reject(new Error('client failed to connect')));
    });
    const correlationId = randomUUID();
    const reply = new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('no reply to list_games')), 5000);
      ws.on('message', (data) => {
        const envelope = JSON.parse(String(data)) as Record<string, unknown>;
        if (envelope['kind'] === 'reply' && envelope['correlationId'] === correlationId) {
          clearTimeout(timer);
          resolve(envelope);
        }
      });
    });
    ws.send(JSON.stringify(buildActionEnvelope('list_games', {}, correlationId)));
    const envelope = await reply;
    return { ok: envelope['ok'] === true, result: envelope['result'] as ListGamesResult | undefined };
  } finally {
    ws.terminate();
  }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('main.ts standalone entry', () => {
  it(
    'prints the ready line, serves list_games and exits 0 on SIGTERM',
    async () => {
      const workspace = makeWorkspace(null);
      const launcher = spawnLauncher(workspace, { GAMELAUNCHER_PORT: '0', GAMELAUNCHER_DRY_RUN: '1' });

      const ready = await launcher.ready;
      expect(Number.isInteger(ready.port)).toBe(true);
      expect(ready.port).toBeGreaterThan(0);
      expect(ready.assetsDir).toBe(join(workspace, 'assets'));
      expect(ready.assetsDir.startsWith('/')).toBe(true);

      const list = await listGames(ready.port);
      expect(list.ok).toBe(true);
      expect(list.result?.platforms.map((p) => p.id)).toEqual(['steam', 'gog', 'ps2']);

      launcher.child.kill('SIGTERM');
      const done = await launcher.finished;
      expect(done.code).toBe(0);
      // Exactly one ready line on stdout; nothing else needed to exit.
      expect(done.stdout.split('\n').filter((line) => line.startsWith(READY_LINE_PREFIX))).toHaveLength(1);
    },
    30_000,
  );

  it(
    'honors server.port from launcher.yaml',
    async () => {
      const workspace = makeWorkspace('version: 1\nserver:\n  port: 47823\n');
      const launcher = spawnLauncher(workspace, { GAMELAUNCHER_DRY_RUN: '1' });
      const ready = await launcher.ready;
      expect(ready.port).toBe(47823);
      launcher.child.kill('SIGTERM');
      expect((await launcher.finished).code).toBe(0);
    },
    30_000,
  );

  it(
    'GAMELAUNCHER_PORT overrides launcher.yaml',
    async () => {
      const workspace = makeWorkspace('version: 1\nserver:\n  port: 47823\n');
      const launcher = spawnLauncher(workspace, {
        GAMELAUNCHER_DRY_RUN: '1',
        GAMELAUNCHER_PORT: '47824',
      });
      const ready = await launcher.ready;
      expect(ready.port).toBe(47824);
      launcher.child.kill('SIGTERM');
      expect((await launcher.finished).code).toBe(0);
    },
    30_000,
  );

  it(
    'a malformed launcher.yaml exits 1 with a clear error and no ready line',
    async () => {
      const workspace = makeWorkspace('version: 1\nthisKeyIsNotInSchema: true\n');
      const launcher = spawnLauncher(workspace, { GAMELAUNCHER_DRY_RUN: '1' });
      const done = await launcher.finished;
      expect(done.code).toBe(1);
      expect(done.stdout).not.toContain(READY_LINE_PREFIX);
      expect(done.stderr).toContain('failed to start');
      expect(done.stderr).toContain(join(workspace, 'config', 'launcher.yaml'));
      expect(done.stderr).toContain('thisKeyIsNotInSchema');
    },
    30_000,
  );

  it(
    'a missing games.yaml exits 1 with a clear error',
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 's06-main-empty-'));
      tempDirs.push(dir);
      const launcher = spawnLauncher(dir, { GAMELAUNCHER_DRY_RUN: '1' });
      const done = await launcher.finished;
      expect(done.code).toBe(1);
      expect(done.stderr).toContain('games.yaml');
    },
    30_000,
  );

  it(
    'SIGINT sent the instant the ready line is seen still exits 0 (no handler race)',
    async () => {
      const workspace = makeWorkspace(null);
      const launcher = spawnLauncher(
        workspace,
        { GAMELAUNCHER_PORT: '0', GAMELAUNCHER_DRY_RUN: '1' },
        { signalOnReady: 'SIGINT' },
      );
      await launcher.ready;
      expect((await launcher.finished).code).toBe(0);
    },
    30_000,
  );

  /**
   * Regression (ready-line/signal-handler race): a consumer that acts on the
   * ready line synchronously — like the U09 shell killing the server right
   * away — must never hit the window where the process announced itself but
   * has not installed its SIGTERM handler yet. Old ordering (ready line
   * first, handlers second) loses this race under load: the child dies from
   * the default signal action and the exit code is null, not 0.
   */
  it(
    'stress: ready line then immediate SIGTERM always exits 0',
    async () => {
      for (let round = 1; round <= 3; round++) {
        const workspace = makeWorkspace(null);
        const launcher = spawnLauncher(
          workspace,
          { GAMELAUNCHER_PORT: '0', GAMELAUNCHER_DRY_RUN: '1' },
          { signalOnReady: 'SIGTERM' },
        );
        await launcher.ready;
        const done = await launcher.finished;
        expect({ round, code: done.code }).toEqual({ round, code: 0 });
      }
    },
    60_000,
  );
});
