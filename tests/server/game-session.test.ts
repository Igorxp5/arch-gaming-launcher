/**
 * S03 — game session service: one game at a time, `open_game` replies
 * (GAME_NOT_FOUND / GAME_ALREADY_RUNNING / SPAWN_FAILED), exactly-once
 * `game_closed`, `stopRunningGame` kill semantics and launch-data leak
 * safety. Every runner here is a fake; nothing is ever spawned.
 */
import { describe, expect, it } from 'vitest';

import {
  eventPayloadSchemas,
  type EventName,
  type EventPayloadMap,
} from '../../src/contracts/events';
import { buildActionEnvelope, parseEventEnvelope, type ReplyEnvelope } from '../../src/contracts/envelopes';
import type { ServerBus } from '../../src/server/bus';
import {
  GameSessionService,
  SpawnFailedError,
  type GameLaunchSource,
  type ProcessExitInfo,
  type ProcessRunner,
  type RunningProcess,
} from '../../src/server/services/game-session';
import type {
  CatalogGame,
  FrozenGameLaunch,
} from '../../src/server/services/games-repository';
import type { Logger } from '../../src/server/transport/logger';
import { ActionRouter, RouterError } from '../../src/server/transport/router';

// ---------------------------------------------------------------------------
// Fakes
// ---------------------------------------------------------------------------

function catalogGame(id: string, title: string): CatalogGame {
  return Object.freeze({
    id,
    platformId: 'steam',
    title,
    cover: null,
    background: null,
    coverPath: null,
    backgroundPath: null,
    description: null,
    publisher: null,
    release: null,
    players: 'single' as const,
    online: false,
  });
}

function makeLaunch(command: string, extra: Partial<FrozenGameLaunch> = {}): FrozenGameLaunch {
  return Object.freeze({
    command,
    args: Object.freeze([] as string[]),
    cwd: null,
    env: Object.freeze({}) as Readonly<Record<string, string>>,
    ...extra,
  });
}

/** Repository-port fake: game id -> { game, launch }. */
function fakeGames(
  entries: ReadonlyMap<string, { game: CatalogGame; launch: FrozenGameLaunch }>,
): GameLaunchSource {
  return {
    findGame: (gameId) => entries.get(gameId)?.game,
    getLaunch: (gameId) => entries.get(gameId)?.launch,
  };
}

/** One controllable fake game process. */
class FakeProcess implements RunningProcess {
  readonly pid: number | null;
  killCalls = 0;
  readonly exited: Promise<ProcessExitInfo>;

  private resolveExited!: (exit: ProcessExitInfo) => void;
  private resolveKill!: () => void;
  private rejectKill!: (error: unknown) => void;
  private readonly killPromise: Promise<void>;

  constructor(pid: number | null) {
    this.pid = pid;
    this.exited = new Promise((resolve) => {
      this.resolveExited = resolve;
    });
    this.killPromise = new Promise((resolve, reject) => {
      this.resolveKill = resolve;
      this.rejectKill = reject;
    });
  }

  async kill(): Promise<void> {
    this.killCalls += 1;
    return this.killPromise;
  }

  /** Simulate the process exiting. Repeat calls are no-ops (one exit ever). */
  exitWith(exit: ProcessExitInfo): void {
    this.resolveExited(exit);
  }

  /** Let a pending `kill()` resolve (the process observed the signal). */
  settleKill(): void {
    this.resolveKill();
  }

  failKill(error: unknown): void {
    this.rejectKill(error);
  }
}

/** Runner-port fake: hands out FakeProcesses or fails the spawn. */
class FakeRunner implements ProcessRunner {
  readonly launches: FrozenGameLaunch[] = [];
  readonly processes: FakeProcess[] = [];
  failNextWith: Error | null = null;
  /** When true, `run()` stays pending until `releasePendingSpawn()`. */
  holdNextSpawn = false;

  private releaseSpawn: (() => void) | null = null;

  async run(launch: FrozenGameLaunch): Promise<RunningProcess> {
    this.launches.push(launch);
    if (this.holdNextSpawn) {
      this.holdNextSpawn = false;
      await new Promise<void>((resolve) => {
        this.releaseSpawn = resolve;
      });
      this.releaseSpawn = null;
    }
    if (this.failNextWith !== null) {
      const error = this.failNextWith;
      this.failNextWith = null;
      throw error;
    }
    const process = new FakeProcess(4200 + this.processes.length);
    this.processes.push(process);
    return process;
  }

  releasePendingSpawn(): void {
    this.releaseSpawn?.();
    this.releaseSpawn = null;
  }
}

function fakeBus() {
  const events: Array<{ event: EventName; payload: unknown }> = [];
  const bus: ServerBus = {
    on: () => () => {},
    once: () => () => {},
    off: () => {},
    onAny: () => () => {},
    emit: <E extends EventName>(event: E, payload: EventPayloadMap[E]): void => {
      // Validate against the contract schema on the way in, like the bus does.
      eventPayloadSchemas[event].parse(payload);
      events.push({ event, payload });
    },
  };
  return { bus, events };
}

function line(message: string, meta: unknown): string {
  try {
    return `${message} ${JSON.stringify(meta ?? null)}`;
  } catch {
    return `${message} [unserializable meta]`;
  }
}

function fakeLogger() {
  const lines: string[] = [];
  const logger: Logger = {
    debug: (message, meta) => lines.push(line(message, meta)),
    info: (message, meta) => lines.push(line(message, meta)),
    warn: (message, meta) => lines.push(line(message, meta)),
    error: (message, meta) => lines.push(line(message, meta)),
  };
  return { logger, lines };
}

let clockValue = 1_000_000;
const fakeClock = (): number => clockValue;

interface Harness {
  service: GameSessionService;
  router: ActionRouter;
  runner: FakeRunner;
  events: Array<{ event: EventName; payload: unknown }>;
  logLines: string[];
}

function defaultEntries(): Map<string, { game: CatalogGame; launch: FrozenGameLaunch }> {
  return new Map([
    ['steam/hades', { game: catalogGame('steam/hades', 'Hades'), launch: makeLaunch('hades-game') }],
    [
      'steam/hollow-knight',
      { game: catalogGame('steam/hollow-knight', 'Hollow Knight'), launch: makeLaunch('knight-game') },
    ],
  ]);
}

function makeHarness(
  entries: ReadonlyMap<string, { game: CatalogGame; launch: FrozenGameLaunch }> = defaultEntries(),
): Harness {
  const runner = new FakeRunner();
  const { bus, events } = fakeBus();
  const { logger, lines } = fakeLogger();
  const service = new GameSessionService({
    games: fakeGames(entries),
    runner,
    bus,
    now: fakeClock,
    logger,
  });
  const router = new ActionRouter();
  router.register('open_game', service.openGame);
  router.register('close_game', service.closeGame);
  return { service, router, runner, events, logLines: lines };
}

/** Send `open_game` through the real router and return the reply envelope. */
async function sendOpenGame(
  router: ActionRouter,
  gameId: string,
  correlationId = 'c-1',
): Promise<ReplyEnvelope | null> {
  const envelope = buildActionEnvelope('open_game', { gameId }, correlationId);
  return router.handle(JSON.stringify(envelope));
}

/** Error reply's message, for assertions on the human-readable part. */
function replyMessage(reply: ReplyEnvelope | null): string {
  if (reply === null || reply.ok) {
    throw new Error('expected an error reply');
  }
  return reply.error.message;
}

/** Flush pending microtasks so exit handlers run. */
async function settle(): Promise<void> {
  for (let i = 0; i < 10; i += 1) {
    await Promise.resolve();
  }
}

// ---------------------------------------------------------------------------
// open_game happy path
// ---------------------------------------------------------------------------

describe('GameSessionService.openGame', () => {
  it('starts a game: emits game_started, acknowledges with { gameId }, tracks it', async () => {
    const h = makeHarness();

    clockValue = 5_000;
    const reply = await sendOpenGame(h.router, 'steam/hades');

    expect(reply).toMatchObject({ kind: 'reply', ok: true, result: { gameId: 'steam/hades' } });
    expect(h.events).toEqual([{ event: 'game_started', payload: { gameId: 'steam/hades' } }]);
    expect(h.runner.launches).toHaveLength(1);
    expect(h.runner.launches[0]?.command).toBe('hades-game');
    expect(h.service.runningGameId).toBe('steam/hades');
    expect(h.service.busy).toBe(true);
  });

  it('unknown game id fails with GAME_NOT_FOUND and never reaches the runner', async () => {
    const h = makeHarness();

    const reply = await sendOpenGame(h.router, 'steam/nope');

    expect(reply).toMatchObject({ kind: 'reply', ok: false, error: { code: 'GAME_NOT_FOUND' } });
    expect(h.runner.launches).toHaveLength(0);
    expect(h.events).toEqual([]);
    await expect(h.service.openGame({ gameId: 'steam/nope' })).rejects.toThrow(RouterError);
  });

  it('rejects an empty gameId with INVALID_PAYLOAD (defence in depth)', async () => {
    const h = makeHarness();
    await expect(h.service.openGame({ gameId: '' })).rejects.toMatchObject({
      code: 'INVALID_PAYLOAD',
    });
  });
});

// ---------------------------------------------------------------------------
// One game at a time
// ---------------------------------------------------------------------------

describe('GameSessionService one game at a time', () => {
  it('second open_game while running returns GAME_ALREADY_RUNNING naming the running game', async () => {
    const h = makeHarness();
    await sendOpenGame(h.router, 'steam/hades');

    const reply = await sendOpenGame(h.router, 'steam/hollow-knight', 'c-2');

    expect(reply).toMatchObject({ kind: 'reply', ok: false, error: { code: 'GAME_ALREADY_RUNNING' } });
    // The running game id belongs in the human-readable message only.
    expect(replyMessage(reply)).toContain('steam/hades');
    // Only the first game ever reached the runner.
    expect(h.runner.launches).toHaveLength(1);
    expect(h.service.runningGameId).toBe('steam/hades');
  });

  it('second open_game while a spawn is in flight is also rejected', async () => {
    const h = makeHarness();
    h.runner.holdNextSpawn = true;
    const first = sendOpenGame(h.router, 'steam/hades');
    await settle();

    const second = await sendOpenGame(h.router, 'steam/hollow-knight', 'c-2');
    expect(second).toMatchObject({ ok: false, error: { code: 'GAME_ALREADY_RUNNING' } });

    h.runner.releasePendingSpawn();
    expect(await first).toMatchObject({ ok: true });
  });

  it('a new game can be opened after the running one exited', async () => {
    const h = makeHarness();
    await sendOpenGame(h.router, 'steam/hades');
    h.runner.processes[0]!.exitWith({ exitCode: 0, signal: null });
    await settle();

    expect(h.service.runningGameId).toBeNull();
    const reply = await sendOpenGame(h.router, 'steam/hollow-knight', 'c-2');
    expect(reply).toMatchObject({ ok: true, result: { gameId: 'steam/hollow-knight' } });
  });
});

// ---------------------------------------------------------------------------
// Exit -> game_closed exactly once
// ---------------------------------------------------------------------------

describe('GameSessionService game_closed', () => {
  it('emits game_closed once with the exit code, a null signal and the duration', async () => {
    const h = makeHarness();
    clockValue = 10_000;
    await sendOpenGame(h.router, 'steam/hades');
    clockValue = 13_250;
    h.runner.processes[0]!.exitWith({ exitCode: 3, signal: null });
    await settle();

    expect(h.events.filter((entry) => entry.event === 'game_closed')).toEqual([
      {
        event: 'game_closed',
        payload: { gameId: 'steam/hades', exitCode: 3, signal: null, durationMs: 3_250 },
      },
    ]);
    expect(h.service.runningGameId).toBeNull();
  });

  it('reports the signal (exitCode null) when the game was terminated by a signal', async () => {
    const h = makeHarness();
    clockValue = 1_000;
    await sendOpenGame(h.router, 'steam/hades');
    clockValue = 1_500;
    h.runner.processes[0]!.exitWith({ exitCode: null, signal: 'SIGTERM' });
    await settle();

    expect(h.events).toContainEqual({
      event: 'game_closed',
      payload: { gameId: 'steam/hades', exitCode: null, signal: 'SIGTERM', durationMs: 500 },
    });
  });

  it('emits game_closed exactly once even if the runner resolves exited twice', async () => {
    const h = makeHarness();
    await sendOpenGame(h.router, 'steam/hades');
    const process = h.runner.processes[0]!;
    process.exitWith({ exitCode: 0, signal: null });
    await settle();
    process.exitWith({ exitCode: 1, signal: 'SIGKILL' });
    await settle();

    const closed = h.events.filter((entry) => entry.event === 'game_closed');
    expect(closed).toHaveLength(1);
    expect(closed[0]?.payload).toMatchObject({ exitCode: 0, signal: null });
  });

  it('emits game_closed exactly once when a natural exit races stopRunningGame', async () => {
    const h = makeHarness();
    await sendOpenGame(h.router, 'steam/hades');
    const process = h.runner.processes[0]!;

    const stopping = h.service.stopRunningGame();
    await settle();
    process.exitWith({ exitCode: 0, signal: null });
    process.settleKill();
    await stopping;
    // A second natural exit afterwards must not produce a second event.
    process.exitWith({ exitCode: 0, signal: null });
    await settle();

    expect(h.events.filter((entry) => entry.event === 'game_closed')).toHaveLength(1);
    expect(h.service.runningGameId).toBeNull();
  });

  it('game_started always precedes game_closed, even when the exit resolves before the ack returns', async () => {
    const h = makeHarness();
    // The fake process exits while `openGame` is still resuming from the
    // runner call: `game_closed` may land before anyone reads the reply.
    const open = h.service.openGame({ gameId: 'steam/hades' });
    h.runner.processes[0]!.exitWith({ exitCode: 0, signal: null });

    await expect(open).resolves.toEqual({ gameId: 'steam/hades' });
    await settle();

    expect(h.events.map((entry) => entry.event)).toEqual(['game_started', 'game_closed']);
  });
});

// ---------------------------------------------------------------------------
// Spawn failure
// ---------------------------------------------------------------------------

describe('GameSessionService spawn failure', () => {
  it('returns SPAWN_FAILED and emits game_open_failed with the same message', async () => {
    const h = makeHarness();
    h.runner.failNextWith = new SpawnFailedError('ENOENT', 'runner said: could not execute');

    const reply = await sendOpenGame(h.router, 'steam/hades');

    expect(reply).toMatchObject({ ok: false, error: { code: 'SPAWN_FAILED' } });
    expect(h.events).toEqual([
      {
        event: 'game_open_failed',
        payload: {
          gameId: 'steam/hades',
          code: 'SPAWN_FAILED',
          message: replyMessage(reply),
        },
      },
    ]);
    // The runner's own message never reaches the wire.
    expect(replyMessage(reply)).not.toContain('runner said');
    // State is released: another open can proceed afterwards.
    expect(h.service.runningGameId).toBeNull();
    expect(h.service.busy).toBe(false);
    const second = await sendOpenGame(h.router, 'steam/hades', 'c-2');
    expect(second).toMatchObject({ ok: true });
  });

  it('a non-SpawnFailedError rejection is still SPAWN_FAILED with a sanitized message', async () => {
    const h = makeHarness();
    h.runner.failNextWith = new Error('crash while spawning /private/bin/secret --token=***');

    const reply = await sendOpenGame(h.router, 'steam/hades');

    expect(reply).toMatchObject({ ok: false, error: { code: 'SPAWN_FAILED' } });
    expect(replyMessage(reply)).not.toContain('secret');
    expect(h.logLines.join('\n')).not.toContain('/private/bin/secret');
  });
});

// ---------------------------------------------------------------------------
// stopRunningGame
// ---------------------------------------------------------------------------

describe('GameSessionService.stopRunningGame', () => {
  it('kills the running game, resolves after the exit and emits game_closed once', async () => {
    const h = makeHarness();
    await sendOpenGame(h.router, 'steam/hades');
    const process = h.runner.processes[0]!;

    let stopped = false;
    const stopping = h.service.stopRunningGame().then(() => {
      stopped = true;
    });
    await settle();
    expect(process.killCalls).toBe(1);
    // Still running until the process actually exits.
    expect(stopped).toBe(false);
    expect(h.service.runningGameId).toBe('steam/hades');

    process.exitWith({ exitCode: null, signal: 'SIGTERM' });
    process.settleKill();
    await stopping;

    expect(stopped).toBe(true);
    expect(h.service.runningGameId).toBeNull();
    const closed = h.events.filter((entry) => entry.event === 'game_closed');
    expect(closed).toHaveLength(1);
    expect(closed[0]?.payload).toMatchObject({ gameId: 'steam/hades', signal: 'SIGTERM' });
  });

  it('is idempotent: repeated calls kill once and resolve when the game exits', async () => {
    const h = makeHarness();
    await sendOpenGame(h.router, 'steam/hades');
    const process = h.runner.processes[0]!;

    const first = h.service.stopRunningGame();
    const second = h.service.stopRunningGame();
    process.exitWith({ exitCode: null, signal: 'SIGTERM' });
    process.settleKill();
    await Promise.all([first, second]);

    expect(process.killCalls).toBe(1);
    expect(h.events.filter((entry) => entry.event === 'game_closed')).toHaveLength(1);
  });

  it('does nothing when no game runs', async () => {
    const h = makeHarness();
    await expect(h.service.stopRunningGame()).resolves.toBeUndefined();
    expect(h.runner.processes).toHaveLength(0);
    expect(h.events).toEqual([]);
  });

  it('a failing kill still closes the session out when the process exits', async () => {
    const h = makeHarness();
    await sendOpenGame(h.router, 'steam/hades');
    const process = h.runner.processes[0]!;

    const stopping = h.service.stopRunningGame();
    await settle();
    process.failKill(new Error('kill failed'));
    process.exitWith({ exitCode: null, signal: 'SIGKILL' });
    await expect(stopping).resolves.toBeUndefined();

    expect(h.events.filter((entry) => entry.event === 'game_closed')).toHaveLength(1);
    expect(h.service.runningGameId).toBeNull();
  });

  it('a stop requested during an in-flight spawn tears the game down once it starts', async () => {
    const h = makeHarness();
    h.runner.holdNextSpawn = true;
    const open = h.service.openGame({ gameId: 'steam/hades' });
    await settle();

    await h.service.stopRunningGame();

    h.runner.releasePendingSpawn();
    await settle();
    const process = h.runner.processes[0]!;
    expect(process.killCalls).toBe(1);
    expect(h.events.map((entry) => entry.event)).toEqual(['game_started']);

    process.exitWith({ exitCode: null, signal: 'SIGTERM' });
    process.settleKill();
    await expect(open).resolves.toEqual({ gameId: 'steam/hades' });
    await settle();

    expect(h.events.map((entry) => entry.event)).toEqual(['game_started', 'game_closed']);
    expect(h.service.runningGameId).toBeNull();
    // The slot is free again for the next game.
    expect(h.service.busy).toBe(false);
  });

  it('a failed spawn clears a pending stop request (no sticky kill later)', async () => {
    const h = makeHarness();
    h.runner.holdNextSpawn = true;
    const open = h.service.openGame({ gameId: 'steam/hades' });
    await settle();
    await h.service.stopRunningGame();

    // The held spawn turns into a failure once released.
    h.runner.failNextWith = new SpawnFailedError('ENOENT', 'gone');
    h.runner.releasePendingSpawn();
    await expect(open).rejects.toThrow(RouterError);
    await settle();

    const next = await sendOpenGame(h.router, 'steam/hollow-knight', 'c-2');
    expect(next).toMatchObject({ ok: true });
    // The only process ever created is the new one — the failed spawn made
    // none, and the new game was NOT killed by the stale stop request.
    expect(h.runner.processes).toHaveLength(1);
    expect(h.runner.processes[0]!.killCalls).toBe(0);
    expect(h.service.runningGameId).toBe('steam/hollow-knight');
  });
});

// ---------------------------------------------------------------------------
// Leak safety
// ---------------------------------------------------------------------------

describe('GameSessionService leak safety', () => {
  it('no reply, event, log line or error message ever contains launch data', async () => {
    const secrets = {
      command: 'secret-steam-binary',
      arg: '--secret-arg-111',
      cwd: '/secret/cwd-222',
      envKey: 'SECRET_ENV_KEY',
      envValue: 'secret-env-value-333',
    };
    const launchSpec = makeLaunch(secrets.command, {
      args: Object.freeze([secrets.arg]),
      cwd: secrets.cwd,
      env: Object.freeze({ [secrets.envKey]: secrets.envValue }),
    });
    const entries = new Map([
      ['steam/hades', { game: catalogGame('steam/hades', 'Hades'), launch: launchSpec }],
    ]);
    const h = makeHarness(entries);
    const allSecrets = Object.values(secrets);

    const observed: string[] = [];
    const observe = (label: string, value: unknown): void => {
      observed.push(`${label}: ${JSON.stringify(value ?? null)}`);
    };

    // 1) happy path: reply + game_started.
    observe('reply:open', await sendOpenGame(h.router, 'steam/hades'));

    // 2) already-running reply.
    observe('reply:already-running', await sendOpenGame(h.router, 'steam/hades', 'c-2'));

    // 3) exit -> game_closed.
    h.runner.processes[0]!.exitWith({ exitCode: 0, signal: null });
    await settle();

    // 4) spawn failure whose runner error message embeds every secret.
    h.runner.failNextWith = new SpawnFailedError(
      'ENOENT',
      `failed to spawn '${secrets.command} ${secrets.arg}' cwd=${secrets.cwd} ${secrets.envKey}=${secrets.envValue}`,
    );
    observe('reply:spawn-failed', await sendOpenGame(h.router, 'steam/hades', 'c-3'));

    // 5) every event payload and every log line emitted so far.
    for (const entry of h.events) {
      observe(`event:${entry.event}`, entry.payload);
    }
    observed.push(...h.logLines.map((text, index) => `log[${index}]: ${text}`));

    // The scenarios really ran (otherwise the assertions would be vacuous).
    expect(h.events.map((entry) => entry.event)).toEqual([
      'game_started',
      'game_closed',
      'game_open_failed',
    ]);
    expect(h.logLines.length).toBeGreaterThan(0);

    for (const snapshot of observed) {
      for (const secret of allSecrets) {
        expect(snapshot).not.toContain(secret);
      }
    }
  });
});

// ---------------------------------------------------------------------------
// close_game
// ---------------------------------------------------------------------------

/** Send `close_game { confirm: true }` through the real router. */
async function sendCloseGame(
  router: ActionRouter,
  correlationId = 'c-close',
): Promise<ReplyEnvelope | null> {
  const envelope = buildActionEnvelope('close_game', { confirm: true }, correlationId);
  return router.handle(JSON.stringify(envelope));
}

describe('GameSessionService.closeGame', () => {
  it('acknowledges immediately and kills the running game', async () => {
    const h = makeHarness();
    await sendOpenGame(h.router, 'steam/hades');
    h.events.length = 0;

    const reply = await sendCloseGame(h.router);

    expect(reply).toMatchObject({ kind: 'reply', ok: true, result: { gameId: 'steam/hades' } });
    // The ack resolves before the process is gone: termination is in flight.
    expect(h.runner.processes[0]!.killCalls).toBe(1);
    expect(h.events).toEqual([]);

    // The process observes the signal: `game_closed` follows, exactly once.
    h.runner.processes[0]!.settleKill();
    h.runner.processes[0]!.exitWith({ exitCode: null, signal: 'SIGTERM' });
    await settle();

    expect(h.events).toEqual([
      {
        event: 'game_closed',
        payload: { gameId: 'steam/hades', exitCode: null, signal: 'SIGTERM', durationMs: expect.any(Number) },
      },
    ]);
    expect(h.service.runningGameId).toBeNull();
    expect(h.service.busy).toBe(false);
  });

  it('emits game_closed exactly once when the game also exits naturally', async () => {
    const h = makeHarness();
    await sendOpenGame(h.router, 'steam/hades');
    h.events.length = 0;

    await sendCloseGame(h.router);
    const process = h.runner.processes[0]!;
    process.exitWith({ exitCode: 0, signal: null });
    process.settleKill();
    await settle();
    await settle();

    const closed = h.events.filter((entry) => entry.event === 'game_closed');
    expect(closed).toHaveLength(1);
    expect(closed[0]!.payload).toMatchObject({ gameId: 'steam/hades', exitCode: 0 });
  });

  it('answers GAME_NOT_RUNNING when nothing runs and never touches the runner', async () => {
    const h = makeHarness();

    const reply = await sendCloseGame(h.router);

    expect(reply).toMatchObject({ ok: false, error: { code: 'GAME_NOT_RUNNING' } });
    expect(replyMessage(reply)).toContain('No game is running');
    expect(h.runner.launches).toHaveLength(0);
    expect(h.events).toEqual([]);
  });

  it('answers GAME_NOT_RUNNING again after the game closed', async () => {
    const h = makeHarness();
    await sendOpenGame(h.router, 'steam/hades');
    h.runner.processes[0]!.settleKill();
    h.runner.processes[0]!.exitWith({ exitCode: 0, signal: null });
    await settle();

    const reply = await sendCloseGame(h.router);
    expect(reply).toMatchObject({ ok: false, error: { code: 'GAME_NOT_RUNNING' } });
  });

  it('closes a game whose spawn is still in flight (stop flag consumed by open_game)', async () => {
    const h = makeHarness();
    h.runner.holdNextSpawn = true;
    const opening = sendOpenGame(h.router, 'steam/hades');
    await settle();

    const reply = await sendCloseGame(h.router);
    expect(reply).toMatchObject({ ok: true, result: { gameId: 'steam/hades' } });

    h.runner.releasePendingSpawn();
    await settle();
    // The just-spawned session is torn down right away.
    const process = h.runner.processes[0]!;
    expect(process.killCalls).toBe(1);
    process.settleKill();
    process.exitWith({ exitCode: null, signal: 'SIGTERM' });

    const openReply = await opening;
    await settle();

    expect(openReply).toMatchObject({ ok: true, result: { gameId: 'steam/hades' } });
    expect(h.service.runningGameId).toBeNull();
    expect(h.events.map((entry) => entry.event)).toEqual(['game_started', 'game_closed']);
  });

  it('is idempotent: a second close while the first is in flight kills only once', async () => {
    const h = makeHarness();
    await sendOpenGame(h.router, 'steam/hades');

    await sendCloseGame(h.router, 'c-1');
    await sendCloseGame(h.router, 'c-2');

    expect(h.runner.processes[0]!.killCalls).toBe(1);
  });

  it('never leaks launch data into the close reply, events or logs', async () => {
    const secrets = ['/opt/games/bin/hades-game', '--fullscreen', 'SECRET_TOKEN', '/mnt/library'];
    const h = makeHarness(
      new Map([
        [
          'steam/hades',
          {
            game: catalogGame('steam/hades', 'Hades'),
            launch: makeLaunch(secrets[0]!, {
              args: [secrets[1]!],
              cwd: secrets[3]!,
              env: Object.freeze({ TOKEN: secrets[2]! }),
            }),
          },
        ],
      ]),
    );
    await sendOpenGame(h.router, 'steam/hades');
    h.runner.processes[0]!.settleKill();
    h.runner.processes[0]!.exitWith({ exitCode: 0, signal: null });
    await settle();

    const closeReply = await sendCloseGame(h.router);
    const observed: string[] = [JSON.stringify(closeReply)];
    for (const entry of h.events) observed.push(`${entry.event} ${JSON.stringify(entry.payload)}`);
    observed.push(...h.logLines);

    for (const snapshot of observed) {
      for (const secret of secrets) expect(snapshot).not.toContain(secret);
    }
  });

  it('rejects an unconfirmed close_game with INVALID_PAYLOAD (contract schema)', async () => {
    const h = makeHarness();
    await sendOpenGame(h.router, 'steam/hades');

    const envelope = { kind: 'action', action: 'close_game', payload: {}, correlationId: 'c-x' };
    const reply = await h.router.handle(JSON.stringify(envelope));

    expect(reply).toMatchObject({ ok: false, error: { code: 'INVALID_PAYLOAD' } });
    expect(h.runner.processes[0]!.killCalls).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Wire-shape sanity: events round-trip the contract envelope parsers.
// ---------------------------------------------------------------------------

describe('GameSessionService event wire shape', () => {
  it('emitted payloads validate as strict contract payloads', async () => {
    const h = makeHarness();
    await sendOpenGame(h.router, 'steam/hades');
    h.runner.processes[0]!.exitWith({ exitCode: 0, signal: null });
    await settle();

    expect(h.events.length).toBeGreaterThanOrEqual(2);
    for (const entry of h.events) {
      expect(eventPayloadSchemas[entry.event].safeParse(entry.payload).success).toBe(true);
      const round = parseEventEnvelope({ kind: 'event', event: entry.event, payload: entry.payload });
      expect(round.ok).toBe(true);
    }
  });
});
