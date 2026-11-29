/**
 * Integration tests for the S06 composition root.
 *
 * Everything runs in-process against REAL WebSocket clients on ephemeral
 * 127.0.0.1 ports; only the adapters are fake (fake process runner, fake
 * controller source, power-executor factory spy). No game is ever spawned
 * and no power-off can run (AGENTS.md §9).
 */
import { createServer } from 'node:net';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';

import { WebSocket } from 'ws';
import { afterEach, describe, expect, it } from 'vitest';

import { buildActionEnvelope, type Envelope } from '../../src/contracts/envelopes';
import { DEFAULT_LAUNCHER_CONFIG } from '../../src/contracts/launcher-config';
import type { ListGamesResult } from '../../src/contracts/view-models';
import type { InputDeviceIdentity } from '../../src/contracts/device-rules';
import {
  bootstrap,
  createDryRunProcessRunner,
  GAMES_PATH_ENV_VAR,
  LauncherConfigError,
  loadLauncherConfig,
  resolveGamesConfigPath,
  type BootstrapOptions,
  type LauncherHandle,
} from '../../src/server/bootstrap';
import type {
  ProcessExitInfo,
  ProcessRunner,
  RunningProcess,
} from '../../src/server/services/game-session';
import type { FrozenGameLaunch } from '../../src/server/services/games-repository';
import type { ControllerSource, ControllerSourceHandlers } from '../../src/server/services/controller-service';
import type { PowerExecutor } from '../../src/server/services/power-service';
import { NOOP_LOGGER } from '../../src/server/transport/logger';

const GAMES_FIXTURE = new URL('../fixtures/games.yaml', import.meta.url);
const NOISY_ENV: NodeJS.ProcessEnv = { GAMELAUNCHER_CONFIG: '/nonexistent/launcher.yaml' };

const tempDirs: string[] = [];
const handles: LauncherHandle[] = [];
const clients: TestClient[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) {
    client.close();
  }
  for (const handle of handles.splice(0)) {
    await handle.stop();
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

/** Workspace with `config/launcher.yaml` and `config/games.yaml` fixtures. */
function makeWorkspace(launcherYaml: string): { dir: string; launcherPath: string } {
  const dir = mkdtempSync(join(tmpdir(), 's06-bootstrap-'));
  tempDirs.push(dir);
  mkdirSync(join(dir, 'config'));
  writeFileSync(join(dir, 'config', 'games.yaml'), readFileSync(GAMES_FIXTURE, 'utf8'));
  const launcherPath = join(dir, 'config', 'launcher.yaml');
  writeFileSync(launcherPath, launcherYaml);
  return { dir, launcherPath };
}

/** Temp dir with a SINGLE-platform `games.yaml` distinct from the fixture. */
function makeGamesFile(contents: string): { dir: string; gamesPath: string } {
  const dir = mkdtempSync(join(tmpdir(), 's06-games-'));
  tempDirs.push(dir);
  const gamesPath = join(dir, 'games.yaml');
  writeFileSync(gamesPath, contents);
  return { dir, gamesPath };
}

const ALT_GAMES_YAML = [
  'version: 1',
  'platforms:',
  '  - id: xbox',
  '    title: Xbox',
  '    games:',
  '      - id: xbox/halo',
  '        title: Halo',
  '        players: single',
  '        launch:',
  '          command: xemu',
  '          args: []',
  '',
].join('\n');

// ---------------------------------------------------------------------------
// Test client (real ws client; replies matched by correlationId, events queued)
// ---------------------------------------------------------------------------

class TestClient {
  private readonly ws: WebSocket;
  private readonly eventQueue: Array<{ event: string; payload: unknown }> = [];
  private readonly eventWaiters: Array<(event: { event: string; payload: unknown }) => void> = [];
  private readonly replyWaiters = new Map<string, (reply: Envelope) => void>();
  private readonly closed: Promise<void>;

  constructor(port: number) {
    this.ws = new WebSocket(`ws://127.0.0.1:${port}`);
    this.closed = new Promise<void>((resolve) => {
      this.ws.once('close', () => resolve());
      this.ws.once('error', () => resolve());
    });
    this.ws.on('message', (data) => {
      const envelope = JSON.parse(String(data)) as Envelope;
      if (envelope.kind === 'reply') {
        const waiter = this.replyWaiters.get(envelope.correlationId);
        if (waiter) {
          this.replyWaiters.delete(envelope.correlationId);
          waiter(envelope);
        }
      } else if (envelope.kind === 'event') {
        const waiter = this.eventWaiters.shift();
        if (waiter) {
          waiter({ event: envelope.event, payload: envelope.payload });
        } else {
          this.eventQueue.push({ event: envelope.event, payload: envelope.payload });
        }
      }
    });
  }

  get opened(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      if (this.ws.readyState === WebSocket.OPEN) {
        resolve();
        return;
      }
      this.ws.once('open', () => resolve());
      this.ws.once('error', () => reject(new Error('client failed to connect')));
    });
  }

  /** Send one action and await its reply envelope. */
  async call<A extends 'list_games' | 'open_game' | 'shutdown'>(
    action: A,
    payload: Record<string, unknown>,
  ): Promise<Extract<Envelope, { kind: 'reply' }>> {
    const correlationId = randomUUID();
    const reply = new Promise<Extract<Envelope, { kind: 'reply' }>>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.replyWaiters.delete(correlationId);
        reject(new Error(`no reply for '${action}' within timeout`));
      }, 5000);
      this.replyWaiters.set(correlationId, (envelope) => {
        clearTimeout(timer);
        resolve(envelope as Extract<Envelope, { kind: 'reply' }>);
      });
    });
    this.ws.send(JSON.stringify(buildActionEnvelope(action, payload as never, correlationId)));
    return reply;
  }

  /** Next queued/incoming event. */
  nextEvent(timeoutMs = 5000): Promise<{ event: string; payload: unknown }> {
    const queued = this.eventQueue.shift();
    if (queued) {
      return Promise.resolve(queued);
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const index = this.eventWaiters.indexOf(onEvent);
        if (index >= 0) this.eventWaiters.splice(index, 1);
        reject(new Error('no event received within timeout'));
      }, timeoutMs);
      const onEvent = (event: { event: string; payload: unknown }): void => {
        clearTimeout(timer);
        resolve(event);
      };
      this.eventWaiters.push(onEvent);
    });
  }

  /** All events received so far (drains the queue). */
  drainEvents(): Array<{ event: string; payload: unknown }> {
    const all = [...this.eventQueue];
    this.eventQueue.length = 0;
    return all;
  }

  /** Resolves when the server closed our socket (after `handle.stop()`). */
  whenClosed(timeoutMs = 5000): Promise<void> {
    return Promise.race([
      this.closed,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('socket still open')), timeoutMs)),
    ]);
  }

  close(): void {
    if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) {
      this.ws.terminate();
    }
  }
}

// ---------------------------------------------------------------------------
// Fakes
// ---------------------------------------------------------------------------

/** Process runner that never spawns: exposes exit injection per session. */
class FakeProcessRunner implements ProcessRunner {
  readonly launches: FrozenGameLaunch[] = [];
  private readonly sessions: Array<{ resolveExit: (exit: ProcessExitInfo) => void }> = [];

  run(launch: FrozenGameLaunch): Promise<RunningProcess> {
    this.launches.push(launch);
    let resolveExit!: (exit: ProcessExitInfo) => void;
    const exited = new Promise<ProcessExitInfo>((resolve) => {
      resolveExit = resolve;
    });
    this.sessions.push({ resolveExit });
    const pid = 4242 + this.sessions.length;
    let killed = false;
    return Promise.resolve({
      pid,
      exited,
      kill: async () => {
        if (killed) return;
        killed = true;
        resolveExit({ exitCode: null, signal: 'SIGTERM' });
      },
    });
  }

  /** Make the most recently started fake process exit with `exit`. */
  exitLatest(exit: ProcessExitInfo): void {
    this.sessions[this.sessions.length - 1]!.resolveExit(exit);
  }
}

/** Controller source that reports whatever the test tells it to. */
class FakeControllerSource implements ControllerSource {
  private handlers: ControllerSourceHandlers | null = null;
  stopped = false;

  start(handlers: ControllerSourceHandlers): void {
    this.handlers = handlers;
  }

  stop(): void {
    this.stopped = true;
  }

  connect(identity: Partial<InputDeviceIdentity> & { name: string }, index: number): void {
    this.handlers!.deviceConnected(
      { vendor: null, product: null, path: null, ...identity },
      index,
    );
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Ask the OS for two distinct free ports on 127.0.0.1 (bound at once). */
async function freePorts(count = 2): Promise<number[]> {
  const servers = Array.from({ length: count }, () => createServer());
  await Promise.all(
    servers.map(
      (server) =>
        new Promise<void>((resolve) => {
          server.listen(0, '127.0.0.1', resolve);
        }),
    ),
  );
  const ports = servers.map((server) => (server.address() as { port: number }).port);
  await Promise.all(
    servers.map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
        }),
    ),
  );
  return ports;
}

function bootstrapOptions(overrides: BootstrapOptions = {}): BootstrapOptions {
  return {
    env: NOISY_ENV,
    logger: NOOP_LOGGER,
    gamesConfigPath: fileURLToPath(GAMES_FIXTURE),
    // The real LinuxControllerSource belongs to the real composition only;
    // every test uses the fake source unless it injects its own.
    controllerSource: new FakeControllerSource(),
    ...overrides,
  };
}

async function bootAndConnect(overrides: BootstrapOptions = {}) {
  const handle = await bootstrap(bootstrapOptions(overrides));
  handles.push(handle);
  const client = new TestClient(handle.port);
  clients.push(client);
  await client.opened;
  return { handle, client };
}

// ---------------------------------------------------------------------------
// loadLauncherConfig
// ---------------------------------------------------------------------------

describe('loadLauncherConfig', () => {
  it('falls back to defaults when the file is missing', () => {
    const config = loadLauncherConfig({ env: { GAMELAUNCHER_CONFIG: '/nonexistent/launcher.yaml' } });
    expect(config).toEqual(DEFAULT_LAUNCHER_CONFIG);
  });

  it('honors server.port from launcher.yaml', () => {
    const { launcherPath } = makeWorkspace('version: 1\nserver:\n  port: 8123\n');
    const config = loadLauncherConfig({ env: { GAMELAUNCHER_CONFIG: launcherPath } });
    expect(config.server.port).toBe(8123);
  });

  it('lets GAMELAUNCHER_PORT override the file', () => {
    const { launcherPath } = makeWorkspace('version: 1\nserver:\n  port: 8123\n');
    const config = loadLauncherConfig({
      env: { GAMELAUNCHER_CONFIG: launcherPath, GAMELAUNCHER_PORT: '9123' },
    });
    expect(config.server.port).toBe(9123);
  });

  it('lets GAMELAUNCHER_DRY_RUN override the file, with isDryRunEnabled semantics', () => {
    const { launcherPath } = makeWorkspace('version: 1\nserver:\n  dryRun: true\n');
    // '0' means explicitly off; any other non-empty value means on.
    expect(
      loadLauncherConfig({ env: { GAMELAUNCHER_CONFIG: launcherPath, GAMELAUNCHER_DRY_RUN: '0' } }).server.dryRun,
    ).toBe(false);
    expect(
      loadLauncherConfig({ env: { GAMELAUNCHER_CONFIG: launcherPath } }).server.dryRun,
    ).toBe(true);
    expect(
      loadLauncherConfig({ env: { GAMELAUNCHER_CONFIG: launcherPath, GAMELAUNCHER_DRY_RUN: 'true' } }).server.dryRun,
    ).toBe(true);
  });

  it('fails with a clear error on malformed YAML', () => {
    const { launcherPath } = makeWorkspace('version: 1\nserver: [this is: not valid\n');
    expect(() => loadLauncherConfig({ env: { GAMELAUNCHER_CONFIG: launcherPath } })).toThrow(
      LauncherConfigError,
    );
    try {
      loadLauncherConfig({ env: { GAMELAUNCHER_CONFIG: launcherPath } });
      expect.unreachable();
    } catch (error) {
      const message = (error as Error).message;
      expect(message).toContain(launcherPath);
      expect(message).toContain('not valid YAML');
    }
  });

  it('fails with a clear error and issues on schema violations', () => {
    const { launcherPath } = makeWorkspace('version: 2\nbogusKey: true\n');
    try {
      loadLauncherConfig({ env: { GAMELAUNCHER_CONFIG: launcherPath } });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(LauncherConfigError);
      const configError = error as LauncherConfigError;
      expect(configError.configPath).toBe(launcherPath);
      expect(configError.message).toContain(launcherPath);
      expect(configError.issues.length).toBeGreaterThan(0);
      expect(configError.message).toContain('version');
    }
  });

  it('fails clearly when GAMELAUNCHER_PORT is not a number', () => {
    const { launcherPath } = makeWorkspace('version: 1\n');
    expect(() =>
      loadLauncherConfig({ env: { GAMELAUNCHER_CONFIG: launcherPath, GAMELAUNCHER_PORT: 'not-a-port' } }),
    ).toThrow(/GAMELAUNCHER_PORT/);
  });
});

// ---------------------------------------------------------------------------
// bootstrap composition
// ---------------------------------------------------------------------------

describe('bootstrap', () => {
  it('boots on an ephemeral port and answers list_games over a real WS client', async () => {
    const { handle, client } = await bootAndConnect();

    expect(handle.port).toBeGreaterThan(0);
    expect(handle.address).toEqual({ host: '127.0.0.1', port: handle.port });
    expect(handle.assetsDir).toBe(resolvePath(fileURLToPath(new URL('../assets', GAMES_FIXTURE))));

    const reply = await client.call('list_games', {});
    expect(reply.ok).toBe(true);
    const result = (reply as { result: ListGamesResult }).result;
    expect(result.runningGameId).toBeNull();
    expect(result.platforms.map((p) => p.id)).toEqual(['steam', 'gog', 'ps2']);
    expect(result.platforms[0]!.games.map((g) => g.id)).toContain('steam/hades');
  });

  it('honors server.port from launcher.yaml and env overrides it', async () => {
    const [filePort, envPort] = await freePorts(2);
    const { launcherPath } = makeWorkspace(`version: 1\nserver:\n  port: ${filePort}\n`);

    const fromFile = await bootstrap(
      bootstrapOptions({ env: { GAMELAUNCHER_CONFIG: launcherPath }, gamesConfigPath: join(launcherPath, '..', 'games.yaml') }),
    );
    handles.push(fromFile);
    expect(fromFile.port).toBe(filePort);
    await fromFile.stop();

    const fromEnv = await bootstrap(
      bootstrapOptions({
        env: { GAMELAUNCHER_CONFIG: launcherPath, GAMELAUNCHER_PORT: String(envPort) },
        gamesConfigPath: join(launcherPath, '..', 'games.yaml'),
      }),
    );
    handles.push(fromEnv);
    expect(fromEnv.port).toBe(envPort);
  });

  it('rejects with LauncherConfigError on a malformed launcher.yaml, before listening', async () => {
    const { launcherPath } = makeWorkspace('version: 1\nserver:\n  port: "not-a-number"\n');
    await expect(
      bootstrap(bootstrapOptions({ env: { GAMELAUNCHER_CONFIG: launcherPath } })),
    ).rejects.toThrow(LauncherConfigError);
  });

  it('applies controller allow rules from launcher.yaml (fake source)', async () => {
    const { launcherPath } = makeWorkspace(
      'version: 1\ncontroller:\n  allow:\n    - name: "vpad*"\n',
    );
    const source = new FakeControllerSource();
    const { client } = await bootAndConnect({
      env: { GAMELAUNCHER_CONFIG: launcherPath },
      gamesConfigPath: join(launcherPath, '..', 'games.yaml'),
      controllerSource: source,
    });

    source.connect({ name: 'Logitech Dual Action' }, 0);
    source.connect({ name: 'vpad Slot 1' }, 1);

    const event = await client.nextEvent();
    expect(event.event).toBe('controller_connected');
    expect(event.payload).toEqual({ device: { index: 1, name: 'vpad Slot 1' } });
    // The ignored device produces ZERO events.
    expect(client.drainEvents()).toEqual([]);
  });

  it('runs the full fake flow: open_game → game_started → exit → game_closed', async () => {
    const runner = new FakeProcessRunner();
    const { handle, client } = await bootAndConnect({ processRunner: runner });

    const openReply = await client.call('open_game', { gameId: 'steam/hades' });
    expect(openReply.ok).toBe(true);
    expect((openReply as { result: { gameId: string } }).result).toEqual({ gameId: 'steam/hades' });

    const started = await client.nextEvent();
    expect(started.event).toBe('game_started');
    expect(started.payload).toEqual({ gameId: 'steam/hades' });
    expect(runner.launches.length).toBe(1);

    // While running, list_games reports the running game.
    const whileRunning = await client.call('list_games', {});
    expect((whileRunning as { result: ListGamesResult }).result.runningGameId).toBe('steam/hades');

    runner.exitLatest({ exitCode: 0, signal: null });
    const closed = await client.nextEvent();
    expect(closed.event).toBe('game_closed');
    expect(closed.payload).toMatchObject({ gameId: 'steam/hades', exitCode: 0, signal: null });
    // Exactly once: no second game_closed.
    expect(client.drainEvents()).toEqual([]);

    const afterExit = await client.call('list_games', {});
    expect((afterExit as { result: ListGamesResult }).result.runningGameId).toBeNull();

    // stop() with no game running resolves cleanly and leaves nothing bound.
    await handle.stop();
    expect(handle.address).toBeNull();
    await client.whenClosed();
  });

  it('stops a running game on stop() (game_closed goes out, then sockets close)', async () => {
    const runner = new FakeProcessRunner();
    const { handle, client } = await bootAndConnect({ processRunner: runner });

    await client.call('open_game', { gameId: 'ps2/final-fantasy-x' });
    await client.nextEvent(); // game_started

    await handle.stop();

    const closed = await client.nextEvent();
    expect(closed.event).toBe('game_closed');
    expect(closed.payload).toMatchObject({ gameId: 'ps2/final-fantasy-x' });
    await client.whenClosed();
    expect(handle.address).toBeNull();
  });

  it('answers shutdown with ok and never constructs the real power executor in dry-run', async () => {
    let factoryCalls = 0;
    const fakeExecutor: PowerExecutor = { powerOff: () => undefined };
    const { client } = await bootAndConnect({
      config: {
        ...DEFAULT_LAUNCHER_CONFIG,
        server: { port: 0, dryRun: true },
      },
      powerExecutorFactory: () => {
        factoryCalls += 1;
        return fakeExecutor;
      },
      powerSchedule: () => {},
    });

    const reply = await client.call('shutdown', { confirm: true });
    expect(reply.ok).toBe(true);
    expect((reply as { result: Record<string, never> }).result).toEqual({});
    // dry-run bypasses the factory entirely: the real executor was never built.
    expect(factoryCalls).toBe(0);
  });

  it('uses the dry-run process runner when GAMELAUNCHER_DRY_RUN is set (never spawns)', async () => {
    const { handle, client } = await bootAndConnect({
      env: { GAMELAUNCHER_CONFIG: '/nonexistent/launcher.yaml', GAMELAUNCHER_DRY_RUN: '1' },
    });

    const openReply = await client.call('open_game', { gameId: 'steam/hades' });
    expect(openReply.ok).toBe(true);
    expect((await client.nextEvent()).event).toBe('game_started');

    // stop() must not hang on the never-exiting dummy process.
    await handle.stop();
    expect(handle.address).toBeNull();
  });

  it('stop() is idempotent', async () => {
    const { handle } = await bootAndConnect();
    await handle.stop();
    await handle.stop();
    expect(handle.address).toBeNull();
  });

  it('replays an already-connected controller to a client that connects later (startup gap)', async () => {
    // The controller source enumerates devices during bootstrap, BEFORE the
    // transport is listening and before any client exists. A client that
    // connects afterwards must still learn about that controller.
    const source = new FakeControllerSource();
    const handle = await bootstrap(bootstrapOptions({ controllerSource: source }));
    handles.push(handle);

    // Device appears with no client connected yet (its live event goes nowhere).
    source.connect({ name: 'vpad Slot 1' }, 0);

    const client = new TestClient(handle.port);
    clients.push(client);
    await client.opened;

    const event = await client.nextEvent();
    expect(event.event).toBe('controller_connected');
    expect(event.payload).toEqual({ device: { index: 0, name: 'vpad Slot 1' } });
  });
});

// ---------------------------------------------------------------------------
// resolveGamesConfigPath (GAMELAUNCHER_GAMES)
// ---------------------------------------------------------------------------

describe('resolveGamesConfigPath', () => {
  it('defaults to config/games.yaml when neither the option nor the env is set', () => {
    expect(resolveGamesConfigPath(undefined, {}, '/base')).toBe('/base/config/games.yaml');
  });

  it('treats an empty GAMELAUNCHER_GAMES as unset (falls back to the default)', () => {
    expect(resolveGamesConfigPath(undefined, { [GAMES_PATH_ENV_VAR]: '' }, '/base')).toBe(
      '/base/config/games.yaml',
    );
  });

  it('lets GAMELAUNCHER_GAMES override the default', () => {
    expect(
      resolveGamesConfigPath(undefined, { [GAMES_PATH_ENV_VAR]: '/custom/games.yaml' }, '/base'),
    ).toBe('/custom/games.yaml');
  });

  it('resolves a relative GAMELAUNCHER_GAMES against cwd', () => {
    expect(
      resolveGamesConfigPath(undefined, { [GAMES_PATH_ENV_VAR]: 'other/games.yaml' }, '/base'),
    ).toBe('/base/other/games.yaml');
  });

  it('prefers an explicit path over GAMELAUNCHER_GAMES', () => {
    expect(
      resolveGamesConfigPath('/explicit/games.yaml', { [GAMES_PATH_ENV_VAR]: '/env/games.yaml' }, '/base'),
    ).toBe('/explicit/games.yaml');
  });
});

describe('bootstrap games catalog path (GAMELAUNCHER_GAMES)', () => {
  it('loads the catalog named by GAMELAUNCHER_GAMES instead of the default', async () => {
    const { dir, gamesPath } = makeGamesFile(ALT_GAMES_YAML);
    const handle = await bootstrap(
      bootstrapOptions({
        env: { GAMELAUNCHER_CONFIG: '/nonexistent/launcher.yaml', GAMELAUNCHER_GAMES: gamesPath },
        gamesConfigPath: undefined,
      }),
    );
    handles.push(handle);

    // The alternate catalog has no assetsDir override and sits directly in `dir`.
    expect(handle.assetsDir).toBe(resolvePath(dir));
    const client = new TestClient(handle.port);
    clients.push(client);
    await client.opened;
    const reply = await client.call('list_games', {});
    const result = (reply as { result: ListGamesResult }).result;
    expect(result.platforms.map((p) => p.id)).toEqual(['xbox']);
    expect(result.platforms[0]!.games.map((g) => g.id)).toContain('xbox/halo');
  });

  it('lets an explicit gamesConfigPath option win over GAMELAUNCHER_GAMES', async () => {
    const { gamesPath } = makeGamesFile(ALT_GAMES_YAML);
    const handle = await bootstrap(
      bootstrapOptions({
        env: { GAMELAUNCHER_GAMES: gamesPath },
        gamesConfigPath: fileURLToPath(GAMES_FIXTURE),
      }),
    );
    handles.push(handle);

    // The fixture catalog (not the alternate one) was loaded.
    expect(handle.assetsDir).toBe(resolvePath(fileURLToPath(new URL('../assets', GAMES_FIXTURE))));
    const client = new TestClient(handle.port);
    clients.push(client);
    await client.opened;
    const reply = await client.call('list_games', {});
    const result = (reply as { result: ListGamesResult }).result;
    expect(result.platforms.map((p) => p.id)).toEqual(['steam', 'gog', 'ps2']);
  });
});

/**
 * Regression (found by S06 SIGTERM testing): with a blocking `open()`/`read()`
 * on a js node, an idle device parks a libuv thread forever, which makes both
 * `handle.stop()` AND `process.exit()` hang — graceful shutdown was
 * impossible whenever a pad was connected. The adapter now opens the node
 * O_NONBLOCK. A FIFO named `js0` exercises exactly that path without a real
 * gamepad: blocking-open would hang in `start()` (no writer), while the
 * nonblocking open succeeds and reads return EAGAIN.
 */
describe('real controller source shutdown (regression)', () => {
  it('boots and stops quickly with the real LinuxControllerSource attached to a js node', async () => {
    const dir = mkdtempSync(join(tmpdir(), 's06-fifo-'));
    tempDirs.push(dir);
    const fifo = join(dir, 'js0');
    const made = spawnSync('mkfifo', [fifo], { encoding: 'utf8' });
    if (made.status !== 0) {
      // No mkfifo on this machine: the real-hardware path cannot be exercised.
      return;
    }
    const { LinuxControllerSource } = await import(
      '../../src/server/adapters/linux/controller-source'
    );
    const handle = await bootstrap(
      bootstrapOptions({ controllerSource: new LinuxControllerSource({ devInputDir: dir }) }),
    );
    handles.push(handle);

    const startedAt = Date.now();
    await handle.stop();
    expect(Date.now() - startedAt).toBeLessThan(4000);
    expect(handle.address).toBeNull();
  }, 15_000);
});

describe('createDryRunProcessRunner', () => {
  it('returns a dummy that never exits on its own but resolves exited on kill()', async () => {
    const runner = createDryRunProcessRunner(NOOP_LOGGER);
    const launch: FrozenGameLaunch = {
      command: 'echo',
      args: Object.freeze([]),
      cwd: null,
      env: Object.freeze({}),
    };
    const process = await runner.run(launch);
    expect(process.pid).toBeNull();

    let exited = false;
    void process.exited.then(() => {
      exited = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(exited).toBe(false);

    await process.kill();
    await process.kill();
    await expect(process.exited).resolves.toEqual({ exitCode: null, signal: null });
    expect(exited).toBe(true);
  });
});
