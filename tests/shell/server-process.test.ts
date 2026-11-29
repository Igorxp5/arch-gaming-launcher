/**
 * Unit + integration tests for the shell's server supervisor (U09).
 *
 * The supervisor logic is driven by a FAKE child (an EventEmitter with real
 * streams), so handshake parsing, restart policy and quit are all exercised
 * without spawning anything. One integration block spawns the REAL built
 * server bundle (`src/server/main.ts` bundled with esbuild, exactly like
 * `npm run build:server`) in a temp workspace with the fixture catalog and
 * `GAMELAUNCHER_DRY_RUN=1`: no game is ever spawned and no power-off is ever
 * executed (nothing is sent over the socket at all).
 */
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { build } from 'esbuild';

import {
  parseReadyLine,
  ReadyLineError,
  ReadyLineScanner,
  ServerProcess,
  ServerSupervisorError,
} from '../../src/shell/server-process.js';

// ---------------------------------------------------------------------------
// Test doubles
// ---------------------------------------------------------------------------

const SILENT_LOGGER = { info: () => {}, warn: () => {}, error: () => {} };

/** Minimal `ChildProcess` stand-in: streams + kill/exit bookkeeping. */
class FakeChild extends EventEmitter {
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly kills: string[] = [];
  exitCode: number | null = null;
  signalCode: string | null = null;
  /** What `kill()` does: exit the child or ignore the signal. */
  onKill: (signal: string) => void = (signal) => this.exit(null, signal);

  kill(signal?: NodeJS.Signals | number): boolean {
    const name = typeof signal === 'string' ? signal : 'SIGTERM';
    this.kills.push(name);
    this.onKill(name);
    return true;
  }

  exit(code: number | null, signal: string | null): void {
    if (this.exitCode !== null || this.signalCode !== null) return;
    this.exitCode = code;
    this.signalCode = signal;
    this.emit('exit', code, signal);
  }
}

/** A child that prints a valid ready line on demand. */
function readyLine(child: FakeChild, port = 1234, assetsDir = '/tmp/assets'): void {
  child.stdout.write(`GAMELAUNCHER_READY {"port":${port},"assetsDir":"${assetsDir}"}\n`);
}

interface Harness {
  server: ServerProcess;
  spawns: FakeChild[];
  events: { ready: unknown[]; restart: unknown[]; failed: unknown[]; exit: unknown[] };
}

function makeHarness(options: Record<string, unknown> = {}): Harness {
  const spawns: FakeChild[] = [];
  const server = new ServerProcess({
    serverEntry: 'dist/server/main.js',
    spawnImpl: () => {
      const child = new FakeChild();
      spawns.push(child);
      return child;
    },
    logger: SILENT_LOGGER,
    readyTimeoutMs: 5_000,
    killGraceMs: 5_000,
    ...options,
  });
  const events = { ready: [] as unknown[], restart: [] as unknown[], failed: [] as unknown[], exit: [] as unknown[] };
  server.on('ready', (info) => events.ready.push(info));
  server.on('restart', (info) => events.restart.push(info));
  server.on('failed', (info) => events.failed.push(info));
  server.on('exit', (info) => events.exit.push(info));
  return { server, spawns, events };
}

const last = <T>(list: T[]): T => list[list.length - 1]!;

// ---------------------------------------------------------------------------
// parseReadyLine / ReadyLineScanner
// ---------------------------------------------------------------------------

describe('parseReadyLine', () => {
  it('parses a valid handshake', () => {
    expect(parseReadyLine('GAMELAUNCHER_READY {"port":8765,"assetsDir":"/srv/assets"}')).toEqual({
      port: 8765,
      assetsDir: '/srv/assets',
    });
  });

  it('returns null for noise lines', () => {
    expect(parseReadyLine('some server log line')).toBeNull();
    expect(parseReadyLine('GAMELAUNCHER_READYT{"port":1}')).toBeNull();
  });

  it('throws on a malformed handshake', () => {
    expect(() => parseReadyLine('GAMELAUNCHER_READY {not json')).toThrow(ReadyLineError);
    expect(() => parseReadyLine('GAMELAUNCHER_READY {"port":"8765","assetsDir":"/a"}')).toThrow(ReadyLineError);
    expect(() => parseReadyLine('GAMELAUNCHER_READY {"port":0,"assetsDir":"/a"}')).toThrow(ReadyLineError);
    expect(() => parseReadyLine('GAMELAUNCHER_READY {"port":8765}')).toThrow(ReadyLineError);
  });
});

describe('ReadyLineScanner', () => {
  it('reassembles a handshake split across chunks and skips noise', () => {
    const scanner = new ReadyLineScanner();
    expect(scanner.feed('log line\nGA')).toEqual([{ kind: 'noise', line: 'log line' }]);
    expect(scanner.feed('MELAUNCHER_READY {"po')).toEqual([]);
    const events = scanner.feed('rt":9,"assetsDir":"/a"}\nmore noise\n');
    expect(events[0]).toEqual({ kind: 'ready', info: { port: 9, assetsDir: '/a' } });
    expect(scanner.done).toBe(true);
  });

  it('reports a malformed handshake once', () => {
    const scanner = new ReadyLineScanner();
    const events = scanner.feed('GAMELAUNCHER_READY oops\n');
    expect(events).toHaveLength(1);
    expect(events[0]!.kind).toBe('error');
    expect(scanner.feed('GAMELAUNCHER_READY oops\n')).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// ServerProcess: handshake
// ---------------------------------------------------------------------------

describe('ServerProcess handshake', () => {
  it('spawns node with the entry and resolves with the handshake', async () => {
    const spawns: FakeChild[] = [];
    const spawnImpl = vi.fn(() => {
      const child = new FakeChild();
      spawns.push(child);
      return child;
    });
    const server = new ServerProcess({
      serverEntry: 'dist/server/main.js',
      cwd: '/repo',
      env: { GAMELAUNCHER_PORT: '0', GAMELAUNCHER_DRY_RUN: '1' },
      nodePath: '/usr/bin/node',
      spawnImpl,
      logger: SILENT_LOGGER,
    });

    const ready = server.start();
    readyLine(spawns[0]!);
    await expect(ready).resolves.toEqual({ port: 1234, assetsDir: '/tmp/assets' });

    expect(spawnImpl).toHaveBeenCalledWith('/usr/bin/node', ['dist/server/main.js'], {
      cwd: '/repo',
      env: expect.objectContaining({ GAMELAUNCHER_PORT: '0', GAMELAUNCHER_DRY_RUN: '1' }),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  });

  it('tolerates noise lines, split chunks and interleaved stderr', async () => {
    const { server, spawns } = makeHarness();
    const ready = server.start();
    const child = spawns[0]!;
    child.stderr.write('warn: dry-run mode active\n');
    child.stdout.write('booting\nGA');
    child.stdout.write('MELAUNCHER_READY {"port":4123,"assets');
    child.stdout.write('Dir":"/repo/assets"}\n');
    child.stderr.write('error: a controller device vanished\n');

    await expect(ready).resolves.toEqual({ port: 4123, assetsDir: '/repo/assets' });
    expect(server.info).toEqual({ port: 4123, assetsDir: '/repo/assets' });
  });

  it('rejects when the handshake never arrives (timeout) and gives up after the restart', async () => {
    const { server, spawns, events } = makeHarness({ readyTimeoutMs: 30 });
    const ready = server.start();

    await vi.waitFor(() => expect(spawns).toHaveLength(2));
    // Both attempts stay silent → the supervisor gives up.
    await expect(ready).rejects.toBeInstanceOf(ServerSupervisorError);
    expect(events.failed).toHaveLength(1);
    expect(events.restart).toHaveLength(1);
    expect(spawns[0]!.kills).toContain('SIGKILL');
    expect(server.running).toBe(false);
  });

  it('treats a malformed ready line as a failed attempt, then recovers on restart', async () => {
    const { server, spawns, events } = makeHarness();
    const ready = server.start();
    spawns[0]!.stdout.write('GAMELAUNCHER_READY {this is not json\n');

    await vi.waitFor(() => expect(spawns).toHaveLength(2));
    readyLine(spawns[1]!, 5555, '/x');
    await expect(ready).resolves.toEqual({ port: 5555, assetsDir: '/x' });
    expect(events.restart).toHaveLength(1);
    expect(events.failed).toHaveLength(0);
  });

  it('gives up when every attempt sends a malformed handshake', async () => {
    const { server, spawns } = makeHarness();
    const ready = server.start();
    spawns[0]!.stdout.write('GAMELAUNCHER_READY {oops\n');
    await vi.waitFor(() => expect(spawns).toHaveLength(2));
    spawns[1]!.stdout.write('GAMELAUNCHER_READY {oops\n');

    await expect(ready).rejects.toThrow(/could not be kept running/);
    await vi.waitFor(() => expect(server.giveUp).toBe(true));
  });
});

// ---------------------------------------------------------------------------
// ServerProcess: restart policy
// ---------------------------------------------------------------------------

describe('ServerProcess restart policy', () => {
  it('restarts exactly once after an unexpected exit, then gives up', async () => {
    const { server, spawns, events } = makeHarness();
    const ready = server.start();
    readyLine(spawns[0]!, 1000, '/a');
    await ready;

    spawns[0]!.exit(1, null); // crash
    await vi.waitFor(() => expect(spawns).toHaveLength(2));
    readyLine(spawns[1]!, 2000, '/a');

    await vi.waitFor(() => expect(events.ready).toHaveLength(2));
    expect(last(events.ready)).toEqual({ port: 2000, assetsDir: '/a' });
    expect(events.restart).toHaveLength(1);

    spawns[1]!.exit(1, null); // second crash: no budget left
    await vi.waitFor(() => expect(events.failed).toHaveLength(1));
    expect(spawns).toHaveLength(2);
    expect(server.restartsUsed).toBe(1);
    expect(server.giveUp).toBe(true);
  });

  it('restarts once when the server dies before ready, and resolves via the second attempt', async () => {
    const { server, spawns } = makeHarness();
    const ready = server.start();
    spawns[0]!.exit(1, null); // startup failure

    await vi.waitFor(() => expect(spawns).toHaveLength(2));
    readyLine(spawns[1]!, 777, '/b');
    await expect(ready).resolves.toEqual({ port: 777, assetsDir: '/b' });
  });

  it('does not restart a server that exits cleanly while quitting', async () => {
    const { server, spawns, events } = makeHarness();
    const ready = server.start();
    readyLine(spawns[0]!);
    await ready;

    const quitting = server.quit();
    spawns[0]!.exit(0, null);
    await quitting;

    expect(spawns[0]!.kills).toEqual(['SIGTERM']);
    expect(spawns).toHaveLength(1);
    expect(events.restart).toHaveLength(0);
    expect(events.failed).toHaveLength(0);
    expect(server.running).toBe(false);
  });

  it('honours maxRestarts: 0 (startup failure fails immediately)', async () => {
    const { server, spawns } = makeHarness({ maxRestarts: 0 });
    const ready = server.start();
    spawns[0]!.exit(1, null);
    await expect(ready).rejects.toBeInstanceOf(ServerSupervisorError);
    expect(spawns).toHaveLength(1);
  });

  it('reports a spawn error through the same restart policy', async () => {
    const spawns: FakeChild[] = [];
    const spawnImpl = vi.fn(() => {
      const child = new FakeChild();
      spawns.push(child);
      // Simulate ENOENT on spawn: emitted asynchronously by node.
      queueMicrotask(() => child.emit('error', new Error('spawn /no/node ENOENT')));
      return child;
    });
    const server = new ServerProcess({ spawnImpl, logger: SILENT_LOGGER, nodePath: '/no/node' });
    const ready = server.start();

    await expect(ready).rejects.toThrow(/ENOENT/);
    await vi.waitFor(() => expect(spawns).toHaveLength(2));
  });
});

// ---------------------------------------------------------------------------
// ServerProcess: quit
// ---------------------------------------------------------------------------

describe('ServerProcess quit', () => {
  it('SIGTERMs the child and awaits its exit', async () => {
    const { server, spawns } = makeHarness();
    const ready = server.start();
    readyLine(spawns[0]!);
    await ready;

    const quitting = server.quit();
    await vi.waitFor(() => expect(spawns[0]!.kills).toEqual(['SIGTERM']));
    spawns[0]!.exit(0, null);
    await expect(quitting).resolves.toBeUndefined();
  });

  it('force-kills a child that ignores SIGTERM after the grace period', async () => {
    const { server, spawns } = makeHarness({ killGraceMs: 25 });
    const ready = server.start();
    readyLine(spawns[0]!);
    await ready;

    const child = spawns[0]!;
    child.onKill = (signal) => {
      if (signal === 'SIGKILL') child.exit(null, 'SIGKILL');
    };

    const started = Date.now();
    await server.quit();
    expect(child.kills).toEqual(['SIGTERM', 'SIGKILL']);
    expect(Date.now() - started).toBeGreaterThanOrEqual(20);
  });

  it('resolves immediately when nothing was ever spawned', async () => {
    const { server, spawns } = makeHarness();
    await expect(server.quit()).resolves.toBeUndefined();
    expect(spawns).toHaveLength(0);
  });

  it('rejects a pending start() when quitting before the handshake', async () => {
    const { server, spawns } = makeHarness();
    const ready = server.start();
    const quitting = server.quit();
    spawns[0]!.exit(null, 'SIGTERM');
    await quitting;
    await expect(ready).rejects.toThrow(/stopped before it reported ready/);
  });
});

// ---------------------------------------------------------------------------
// Integration: the REAL server bundle (dry-run, fixture catalog)
// ---------------------------------------------------------------------------

const GAMES_FIXTURE = new URL('../fixtures/games.yaml', import.meta.url);
const MAIN_ENTRY = new URL('../../src/server/main.ts', import.meta.url);

let bundlePath: string;
const tempDirs: string[] = [];

beforeAll(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'u09-shell-'));
  tempDirs.push(dir);
  bundlePath = join(dir, 'main.bundle.js');
  // Same pipeline as `npm run build:server` (createRequire banner included).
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
}, 60_000);

afterAll(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

function makeWorkspace(): string {
  const dir = mkdtempSync(join(tmpdir(), 'u09-shell-ws-'));
  tempDirs.push(dir);
  mkdirSync(join(dir, 'config'));
  writeFileSync(join(dir, 'config', 'games.yaml'), readFileSync(GAMES_FIXTURE, 'utf8'));
  return dir;
}

describe('ServerProcess against the real server bundle', () => {
  it(
    'reads the real handshake and terminates the child on quit (dry-run)',
    async () => {
      const workspace = makeWorkspace();
      const exits: { code: number | null; signal: string | null }[] = [];
      const server = new ServerProcess({
        serverEntry: bundlePath,
        cwd: workspace,
        env: { GAMELAUNCHER_PORT: '0', GAMELAUNCHER_DRY_RUN: '1' },
        logger: SILENT_LOGGER,
        readyTimeoutMs: 20_000,
        killGraceMs: 5_000,
      });
      server.on('exit', (info) => exits.push(info));

      const info = await server.start();
      expect(Number.isInteger(info.port)).toBe(true);
      expect(info.port).toBeGreaterThan(0);
      expect(info.assetsDir).toBe(join(workspace, 'assets'));
      expect(server.running).toBe(true);

      await server.quit();

      expect(server.running).toBe(false);
      expect(exits).toHaveLength(1);
      expect(exits[0]!.code).toBe(0);
      expect(server.restartsUsed).toBe(0);
    },
    45_000,
  );
});
