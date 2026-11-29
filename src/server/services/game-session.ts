/**
 * Game session service — owns the single running game (S03).
 *
 * Handles the `open_game` action (docs/PROTOCOL.md §`open_game`): payload
 * `{ gameId }`, result `{ gameId }` as an immediate acknowledgement; the
 * lifecycle (`game_started` / `game_closed` / `game_open_failed`) follows as
 * bus events. Only one game runs at a time.
 *
 * `close_game` (docs/PROTOCOL.md §`close_game`) is the mirror: it acknowledges
 * with the id of the game being stopped and terminates it in the background,
 * so `game_closed` arrives as an event. With nothing running it answers
 * `GAME_NOT_RUNNING`.
 *
 * Process side effects (AGENTS.md §8) live entirely behind the injected
 * `ProcessRunner` port below; the Linux adapter implements it
 * (`src/server/adapters/linux/process-runner.ts`), tests inject fakes. This
 * service never imports `child_process`.
 *
 * ## Runner port contract
 *
 * - `run(launch)` RESOLVES once the OS has confirmed the spawn and rejects
 *   (with `SpawnFailedError`) when the process could not be started. It must
 *   not reject for a process that started and later exited — that is what
 *   `exited` is for.
 * - `exited` resolves EXACTLY ONCE when the process terminates, with the
 *   wait-status facts (`exitCode` XOR `signal`, null for the other). It never
 *   rejects: an unrecoverable runner failure still resolves it.
 * - `kill()` terminates the process (SIGTERM, escalating to SIGKILL) and
 *   resolves once the process has exited. Idempotent.
 *
 * ## Timing ownership
 *
 * The service owns the clock: `game_closed.durationMs` is measured from the
 * service's start timestamp (injected `now`, default `Date.now`) to the moment
 * `exited` resolves — not from the runner — so the value is deterministic in
 * tests and independent of how the adapter measures process lifetime.
 *
 * ## Leak safety (AGENTS.md §8)
 *
 * Launch data (`command`, `args`, `env`, `cwd`) never leaves this service: it
 * is handed to the runner port and dropped. Every reply message, event
 * payload and log line is built exclusively from game ids and fixed text. In
 * particular the runner error's `message` is NEVER forwarded — the adapter's
 * own messages already avoid launch data, but the service does not trust that
 * and only extracts a sanitized `code` for logging.
 *
 * ## Exactly-once exit
 *
 * Each spawned session object carries a `closed` guard. The exit handler is
 * attached in the same synchronous block that emits `game_started`, so even
 * when `exited` resolves before the handler returns to the router, the event
 * order is always `game_started` → `game_closed`, and `game_closed` fires
 * exactly once (also across `stopRunningGame` racing a natural exit).
 */
import type { CloseGamePayload, OpenGamePayload } from '../../contracts/actions';
import type { ServerBus } from '../bus';
import { NOOP_LOGGER, type Logger } from '../transport/logger';
import { RouterError } from '../transport/router';
import type { CatalogGame, FrozenGameLaunch, GamesRepository } from './games-repository';

/** Success result for `open_game` (matches `actionResultSchemas.open_game`). */
export type OpenGameResult = { gameId: string };

/** Success result for `close_game` (matches `actionResultSchemas.close_game`). */
export type CloseGameResult = { gameId: string };

/** The wait status of an exited process: exit code XOR signal. */
export interface ProcessExitInfo {
  /** Exit code, or null when terminated by a signal. */
  readonly exitCode: number | null;
  /** Signal name (e.g. `SIGTERM`), or null on normal exit. */
  readonly signal: string | null;
}

/** A spawned, still-tracked game process handed back by `ProcessRunner.run`. */
export interface RunningProcess {
  /** OS pid of the process, or null when the runner cannot report one. */
  readonly pid: number | null;
  /**
   * Resolves exactly once when the process exits. Never rejects — even a
   * broken runner must resolve it so the session can never wedge.
   */
  readonly exited: Promise<ProcessExitInfo>;
  /** Terminate the process (SIGTERM → SIGKILL); resolves after it exited. */
  kill(): Promise<void>;
}

/**
 * Process-runner port implemented by
 * `src/server/adapters/linux/process-runner.ts`. Tests inject a fake.
 */
export interface ProcessRunner {
  /**
   * Start the process for `launch`. Resolves with a handle once the spawn is
   * confirmed; rejects with `SpawnFailedError` when it could not start.
   */
  run(launch: FrozenGameLaunch): Promise<RunningProcess>;
}

/**
 * Rejection of `ProcessRunner.run` when the process could not be spawned.
 * `code` is a sanitized, operator-facing reason (e.g. the OS errno code
 * `ENOENT`); the message must never contain launch data.
 */
export class SpawnFailedError extends Error {
  /** Sanitized machine-readable failure reason (e.g. `ENOENT`). */
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'SpawnFailedError';
    this.code = code;
  }
}

/**
 * Narrow repository port (structural `Pick` of `GamesRepository`) so tests
 * can pass a fake. `getLaunch` output is server-only and never serialized.
 */
export type GameLaunchSource = Pick<GamesRepository, 'findGame' | 'getLaunch'>;

/** Wall-clock source for durations; injectable for deterministic tests. */
export type Clock = () => number;

export interface GameSessionServiceOptions {
  /** Catalog lookup port (typically the `GamesRepository` itself). */
  games: GameLaunchSource;
  /** Process-runner port. Tests pass a fake; S06 wires the Linux adapter. */
  runner: ProcessRunner;
  /** Bus to publish `game_started` / `game_closed` / `game_open_failed` on. */
  bus: ServerBus;
  /** Duration clock. Defaults to `Date.now`. */
  now?: Clock;
  logger?: Logger;
}

/** Bookkeeping for one spawned game, from spawn until `game_closed`. */
interface ActiveSession {
  readonly gameId: string;
  readonly startedAt: number;
  readonly process: RunningProcess;
  /** Promise chain of the exit handler; awaited by `stopRunningGame`. */
  exitHandled: Promise<void>;
  /** Whether the kill sequence was requested (idempotence guard). */
  killing: boolean;
  /** Whether `game_closed` was emitted (exactly-once guard). */
  closed: boolean;
}

export class GameSessionService {
  private readonly games: GameLaunchSource;
  private readonly runner: ProcessRunner;
  private readonly bus: ServerBus;
  private readonly now: Clock;
  private readonly logger: Logger;

  /** The running game, from spawn confirmation until `game_closed`. */
  private active: ActiveSession | null = null;
  /** Reserved game id while its spawn is still in flight. */
  private pendingGameId: string | null = null;
  /** Sticky stop request for an in-flight spawn; consumed by `openGame`. */
  private stopping = false;

  constructor(options: GameSessionServiceOptions) {
    if (!options || !options.games || typeof options.games.getLaunch !== 'function') {
      throw new TypeError('GameSessionService requires a game launch source with getLaunch()');
    }
    if (!options.runner || typeof options.runner.run !== 'function') {
      throw new TypeError('GameSessionService requires a ProcessRunner with a run() method');
    }
    if (!options.bus || typeof options.bus.emit !== 'function') {
      throw new TypeError('GameSessionService requires a ServerBus with an emit() method');
    }
    if (options.now !== undefined && typeof options.now !== 'function') {
      throw new TypeError('now must be a function');
    }
    this.games = options.games;
    this.runner = options.runner;
    this.bus = options.bus;
    this.now = options.now ?? Date.now;
    this.logger = options.logger ?? NOOP_LOGGER;
  }

  /** Game id of the running game, or null when none runs. */
  get runningGameId(): string | null {
    return this.active?.gameId ?? null;
  }

  /** Whether a game is running or a spawn is in flight (blocks `open_game`). */
  get busy(): boolean {
    return this.active !== null || this.pendingGameId !== null;
  }

  /**
   * `open_game` action handler — register as
   * `router.register('open_game', gameSession.openGame)`.
   *
   * - unknown id → `RouterError('GAME_NOT_FOUND')`;
   * - a game already running (or spawning) → `RouterError('GAME_ALREADY_RUNNING')`,
   *   with the current game id in the human-readable message only, never in
   *   the payload contract;
   * - runner rejection → emits `game_open_failed` and throws
   *   `RouterError('SPAWN_FAILED')`;
   * - success → emits `game_started` and resolves with the `{ gameId }` ack.
   *
   * Bound as an arrow function so it survives being passed around unbound.
   */
  readonly openGame = async (payload: OpenGamePayload): Promise<OpenGameResult> => {
    const gameId = (payload as { gameId?: unknown } | null | undefined)?.gameId;
    if (typeof gameId !== 'string' || gameId.length === 0) {
      throw new RouterError('INVALID_PAYLOAD', 'open_game requires a non-empty gameId');
    }

    const current = this.active?.gameId ?? this.pendingGameId;
    if (current !== null && current !== undefined) {
      throw new RouterError(
        'GAME_ALREADY_RUNNING',
        `Cannot open '${gameId}': game '${current}' is already running`,
      );
    }

    const game = this.games.findGame(gameId);
    const launch = this.games.getLaunch(gameId);
    if (game === undefined || launch === undefined) {
      throw new RouterError('GAME_NOT_FOUND', `Game '${gameId}' does not exist`);
    }

    // Reserve the single slot BEFORE awaiting: two concurrent open_game
    // calls must never both reach the runner.
    this.pendingGameId = gameId;

    let process: RunningProcess;
    try {
      process = await this.runner.run(launch);
    } catch (error) {
      this.pendingGameId = null;
      // Nothing ever started, so a pending stop request has nothing to do.
      this.stopping = false;
      // Never forward the runner error's message: it could contain launch
      // data. Only the sanitized code is worth a log line.
      this.logger.error(`spawn failed for game '${gameId}' (${spawnErrorCode(error)})`);
      const message = `Failed to start game '${gameId}'`;
      this.bus.emit('game_open_failed', { gameId, code: 'SPAWN_FAILED', message });
      throw new RouterError('SPAWN_FAILED', message);
    }

    // A stop was requested while the spawn was in flight: consume the flag
    // and tear the just-started session down right away.
    const stopRequested = this.stopping;
    this.stopping = false;
    this.pendingGameId = null;

    const session: ActiveSession = {
      gameId,
      startedAt: this.now(),
      process,
      exitHandled: Promise.resolve(),
      killing: false,
      closed: false,
    };
    this.active = session;

    // Emit `started` and attach the exit handler in ONE synchronous block:
    // `game_started` can never be overtaken by `game_closed`, no matter when
    // `exited` resolves (even between here and the router writing the ack).
    this.logger.info(`game '${gameId}' started (pid ${String(process.pid)})`, {
      gameId,
      title: gameTitle(game),
    });
    this.bus.emit('game_started', { gameId });
    session.exitHandled = process.exited.then(
      (exit) => this.handleExit(session, exit),
      (error: unknown) => {
        // The port forbids rejecting `exited`; be defensive anyway so a
        // broken runner cannot wedge the service.
        this.logger.error(`runner failed tracking game '${gameId}'`, error);
        this.handleExit(session, { exitCode: null, signal: null });
      },
    );

    if (stopRequested) {
      await this.killSession(session);
      await session.exitHandled;
    }
    return { gameId };
  };

  /**
   * `close_game` action handler — register as
   * `router.register('close_game', gameSession.closeGame)`.
   *
   * - nothing running and nothing spawning → `RouterError('GAME_NOT_RUNNING')`;
   * - otherwise the termination is STARTED IN THE BACKGROUND and the ack
   *   resolves immediately: the reply only acknowledges the request, while the
   *   termination itself is reported by `game_closed` (still exactly once).
   *   Awaiting the exit here would deliver the reply after its own event.
   *
   * Bound as an arrow function so it survives being passed around unbound.
   */
  readonly closeGame = async (_payload: CloseGamePayload): Promise<CloseGameResult> => {
    const current = this.active?.gameId ?? this.pendingGameId;
    if (current === null || current === undefined) {
      throw new RouterError('GAME_NOT_RUNNING', 'No game is running');
    }

    this.logger.info(`close requested for game '${current}'`, { gameId: current });
    // Fire-and-forget: `stopRunningGame()` waits for the kill and the exit
    // handler, so `game_closed` is emitted before the slot frees itself.
    void this.stopRunningGame().catch((error: unknown) => {
      this.logger.error(`failed to close game '${current}'`, error);
    });
    return { gameId: current };
  };

  /**
   * Kill the running game and resolve once it has exited and `game_closed`
   * was emitted (used by S06 on SIGTERM). Idempotent: does nothing when no
   * game runs and nothing is spawning.
   */
  async stopRunningGame(): Promise<void> {
    const session = this.active;
    if (session !== null) {
      await this.killSession(session);
      await session.exitHandled;
      return;
    }
    if (this.pendingGameId !== null) {
      // Spawn in flight, nothing to kill yet: `openGame` consumes this flag
      // once the spawn resolves and tears the session down itself.
      this.logger.info(`stop requested while '${this.pendingGameId}' is spawning`);
      this.stopping = true;
    }
  }

  /** Request termination of `session`'s process (idempotent per session). */
  private async killSession(session: ActiveSession): Promise<void> {
    if (session.killing) {
      return;
    }
    session.killing = true;
    try {
      await session.process.kill();
    } catch (error) {
      // The exit handler still runs via `exited`; log and let it close out.
      this.logger.error(`failed to kill game '${session.gameId}'`, error);
    }
  }

  /** Emit `game_closed` for `session` — exactly once, ever. */
  private handleExit(session: ActiveSession, exit: ProcessExitInfo): void {
    if (session.closed) {
      return;
    }
    session.closed = true;
    if (this.active === session) {
      this.active = null;
    }

    const durationMs = Math.max(0, this.now() - session.startedAt);
    const exitCode = Number.isInteger(exit.exitCode) ? exit.exitCode : null;
    const signal = typeof exit.signal === 'string' ? exit.signal : null;
    this.logger.info(
      `game '${session.gameId}' closed (exitCode ${String(exitCode)}, signal ${String(signal)}, ${durationMs}ms)`,
    );
    this.bus.emit('game_closed', {
      gameId: session.gameId,
      exitCode,
      signal,
      durationMs,
    });
  }
}

/** Extract a sanitized code from a runner rejection for logging only. */
function spawnErrorCode(error: unknown): string {
  if (error instanceof SpawnFailedError && error.code.length > 0) {
    return error.code;
  }
  if (error !== null && typeof error === 'object') {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string' && code.length > 0) {
      return code;
    }
  }
  return 'unknown';
}

/** Optional, catalog-sanitized title used for log context only. */
function gameTitle(game: CatalogGame | undefined): string | null {
  return game?.title ?? null;
}
