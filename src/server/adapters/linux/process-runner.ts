/**
 * Linux process runner — the real `ProcessRunner` (S03).
 *
 * All game-process side effects live here (AGENTS.md §8). The adapter spawns
 * the game through an injectable `SpawnFunction` seam (default:
 * `child_process.spawn`) and maps the child's `spawn` / `exit` / `error`
 * events onto the port contract in `../../services/game-session`:
 *
 * - `run()` resolves once the child emits `spawn` (the OS confirmed the
 *   fork/exec), rejects with `SpawnFailedError` on an `error` before that;
 * - `exited` resolves exactly once on `exit` (or on a post-spawn `error` /
 *   failed spawn fallback, so the session can never wedge);
 * - `kill()` sends SIGTERM and escalates to SIGKILL after `killGraceMs`,
 *   resolving once the process has exited.
 *
 * Pass-through: `command`, `args`, `cwd` (null → inherit) and `env`
 * (catalog env merged over the process env) go ONLY into the spawn options.
 * Nothing here logs or returns them: the sanitized `SpawnFailedError.code`
 * carries the OS errno code, never the command line (AGENTS.md §8).
 *
 * Nothing spawns at import; construction is side-effect free. S06 wires
 * `createLinuxProcessRunner()` lazily.
 */
import { spawn as nodeSpawn } from 'node:child_process';
import { EventEmitter } from 'node:events';

import {
  SpawnFailedError,
  type ProcessExitInfo,
  type ProcessRunner,
  type RunningProcess,
} from '../../services/game-session';
import type { FrozenGameLaunch } from '../../services/games-repository';
import { NOOP_LOGGER, type Logger } from '../../transport/logger';

/** Default grace period between SIGTERM and SIGKILL on `kill()`. */
export const DEFAULT_KILL_GRACE_MS = 5000;

/**
 * Minimal seam over `ChildProcess`: everything the adapter needs. A fake
 * (EventEmitter with `pid` + `kill`) is enough to unit-test the mapping —
 * tests never spawn real processes.
 */
export interface ChildProcessLike extends EventEmitter {
  readonly pid: number | null;
  /** Send `signal` to the process; returns whether it could be delivered. */
  kill(signal?: NodeJS.Signals | number): boolean;
}

/** Spawn options actually used by the adapter (a subset of node's). */
export interface SpawnOptionsLike {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  detached?: boolean;
  stdio?: 'ignore' | 'inherit' | 'pipe';
}

/** The spawn seam: same shape as `child_process.spawn` for our purposes. */
export type SpawnFunction = (
  command: string,
  args: readonly string[],
  options: SpawnOptionsLike,
) => ChildProcessLike;

/** Timer seam used for the SIGKILL escalation (injectable in tests). */
export type Delay = (task: () => void, ms: number) => () => void;

export interface LinuxProcessRunnerOptions {
  /** Spawn seam. Defaults to `child_process.spawn`. */
  spawnFn?: SpawnFunction;
  /** Base environment the catalog env is merged onto. Defaults to `process.env`. */
  env?: NodeJS.ProcessEnv;
  /** Grace period between SIGTERM and SIGKILL. Defaults to 5s. */
  killGraceMs?: number;
  /** Timer seam for the escalation. Defaults to unref'd `setTimeout`. */
  delay?: Delay;
  logger?: Logger;
}

/**
 * The real adapter. Maps one spawned child process onto the runner port.
 */
export class LinuxProcessRunner implements ProcessRunner {
  private readonly spawnFn: SpawnFunction;
  private readonly baseEnv: NodeJS.ProcessEnv;
  private readonly killGraceMs: number;
  private readonly delay: Delay;
  private readonly logger: Logger;

  constructor(options: LinuxProcessRunnerOptions = {}) {
    if (options.spawnFn !== undefined && typeof options.spawnFn !== 'function') {
      throw new TypeError('spawnFn must be a function');
    }
    const killGraceMs = options.killGraceMs ?? DEFAULT_KILL_GRACE_MS;
    if (!Number.isFinite(killGraceMs) || killGraceMs < 0) {
      throw new TypeError(`killGraceMs must be a finite number >= 0, got ${String(options.killGraceMs)}`);
    }
    this.spawnFn = options.spawnFn ?? defaultSpawn;
    this.baseEnv = options.env ?? process.env;
    this.killGraceMs = killGraceMs;
    this.delay = options.delay ?? timeoutDelay;
    this.logger = options.logger ?? NOOP_LOGGER;
  }

  run(launch: FrozenGameLaunch): Promise<RunningProcess> {
    return new Promise<RunningProcess>((resolve, reject) => {
      const options: SpawnOptionsLike = {
        cwd: launch.cwd ?? undefined,
        env: { ...this.baseEnv, ...launch.env },
        detached: false,
        stdio: 'ignore',
      };

      let child: ChildProcessLike;
      try {
        child = this.spawnFn(launch.command, [...launch.args], options);
      } catch (error) {
        reject(toSpawnFailed(error));
        return;
      }

      let spawned = false;
      let settled = false;
      let resolveExited: (exit: ProcessExitInfo) => void = () => {};
      const exited = new Promise<ProcessExitInfo>((res) => {
        resolveExited = res;
      });
      const finish = (exit: ProcessExitInfo): void => {
        if (settled) {
          return;
        }
        settled = true;
        resolveExited(exit);
      };

      child.once('spawn', () => {
        spawned = true;
        resolve({
          pid: typeof child.pid === 'number' ? child.pid : null,
          exited,
          kill: () => this.killChild(child, exited),
        });
      });

      child.once('exit', (code: number | null, signal: NodeJS.Signals | null) => {
        finish({
          exitCode: typeof code === 'number' ? code : null,
          signal: typeof signal === 'string' ? signal : null,
        });
      });

      child.once('error', (error: Error) => {
        if (spawned) {
          // Post-spawn failure (e.g. signalling failed): the port forbids a
          // rejecting `exited`, so close it out with an unknown status.
          this.logger.error('game process reported an error after spawning', error);
          finish({ exitCode: null, signal: null });
        } else {
          // Pre-`spawn` error: the process never started (e.g. ENOENT).
          reject(toSpawnFailed(error));
        }
      });
    });
  }

  /** SIGTERM, then SIGKILL after the grace period; resolves after exit. */
  private async killChild(child: ChildProcessLike, exited: Promise<ProcessExitInfo>): Promise<void> {
    const cancelEscalation = this.delay(() => {
      this.logger.warn('game process ignored SIGTERM; sending SIGKILL');
      try {
        child.kill('SIGKILL');
      } catch (error) {
        this.logger.error('failed to send SIGKILL to game process', error);
      }
    }, this.killGraceMs);
    try {
      try {
        child.kill('SIGTERM');
      } catch (error) {
        this.logger.error('failed to send SIGTERM to game process', error);
      }
      await exited;
    } finally {
      cancelEscalation();
    }
  }
}

/** Node's errno code off a spawn error, or `'unknown'`. Never any argv data. */
function errnoCode(error: unknown): string {
  if (error !== null && typeof error === 'object') {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string' && code.length > 0) {
      return code;
    }
  }
  return 'unknown';
}

/** Wrap any spawn-time failure into a sanitized `SpawnFailedError`. */
function toSpawnFailed(error: unknown): SpawnFailedError {
  const code = errnoCode(error);
  return new SpawnFailedError(code, `game process could not be spawned (${code})`);
}

/** Default spawn seam: exactly the options the adapter builds. */
const defaultSpawn: SpawnFunction = (command, args, options) =>
  nodeSpawn(command, [...args], {
    cwd: options.cwd,
    env: options.env,
    detached: false,
    stdio: 'ignore',
  }) as unknown as ChildProcessLike;

/** Default delay seam: unref'd `setTimeout`, returns a cancel function. */
const timeoutDelay: Delay = (task, ms) => {
  const timer = setTimeout(task, ms);
  timer.unref();
  return () => clearTimeout(timer);
};

/** Composition-root factory for S06. */
export function createLinuxProcessRunner(
  options: LinuxProcessRunnerOptions = {},
): LinuxProcessRunner {
  return new LinuxProcessRunner(options);
}
