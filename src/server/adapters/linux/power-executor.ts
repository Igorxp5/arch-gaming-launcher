/**
 * Linux power adapter — the real `PowerExecutor` (S04).
 *
 * All OS side effects for powering off live here (AGENTS.md §8): the adapter
 * runs `systemctl poweroff` through an injectable `CommandRunner` seam so
 * tests can assert the exact argv without spawning anything real.
 *
 * Dry-run safety (AGENTS.md §8/§9, docs/PROTOCOL.md §`shutdown`):
 * `GAMELAUNCHER_DRY_RUN=1` blocks the real adapter in two independent ways:
 *
 * 1. `createLinuxPowerExecutor()` — the factory S06 must use — returns a
 *    no-op dry-run executor whose `powerOff()` resolves without touching the
 *    OS when the env var is active;
 * 2. `new LinuxPowerExecutor()` — the real adapter class itself — REFUSES to
 *    construct (throws) while the env var is active, so even wiring it
 *    directly cannot bypass the guard.
 *
 * The env var is considered active when it is set to any value other than
 * empty or `0` (fail-safe: an accidental `GAMELAUNCHER_DRY_RUN=true` still
 * protects the machine).
 */
import { spawn } from 'node:child_process';

import { DRY_RUN_ENV_VAR, type PowerExecutor } from '../../services/power-service';
import { NOOP_LOGGER, type Logger } from '../../transport/logger';

/** The exact command the real adapter runs. Exported for tests/greps. */
export const POWER_OFF_COMMAND = 'systemctl';
export const POWER_OFF_ARGS: readonly string[] = ['poweroff'];

/**
 * Command-runner seam: run `file` with `args`, resolve when it exits 0,
 * reject on spawn failure or non-zero exit. Tests inject a fake here; the
 * default implementation is the only place `child_process` is used.
 */
export type CommandRunner = (file: string, args: readonly string[]) => Promise<void>;

/** Whether dry-run mode is active in `env` (defaults to `process.env`). */
export function isDryRunEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const value = env[DRY_RUN_ENV_VAR];
  return value !== undefined && value !== '' && value !== '0';
}

/** Default runner: `spawn` the command with stdio ignored. */
export function createSpawnRunner(): CommandRunner {
  return (file, args) =>
    new Promise<void>((resolve, reject) => {
      const child = spawn(file, [...args], { stdio: 'ignore' });
      child.once('error', (error) => {
        reject(new Error(`failed to spawn '${file} ${args.join(' ')}': ${error.message}`));
      });
      child.once('close', (code) => {
        if (code === 0) {
          resolve();
        } else {
          reject(new Error(`'${file} ${args.join(' ')}' exited with code ${String(code)}`));
        }
      });
    });
}

/** Dry-run executor: resolves without touching the OS. */
export function createDryRunPowerExecutor(logger?: Logger): PowerExecutor {
  const log = logger ?? NOOP_LOGGER;
  return {
    powerOff(): Promise<void> {
      log.warn(`dry-run: skipping '${POWER_OFF_COMMAND} ${POWER_OFF_ARGS.join(' ')}'`);
      return Promise.resolve();
    },
  };
}

export interface LinuxPowerExecutorOptions {
  /** Command seam. Defaults to the real `spawn`-based runner. */
  runner?: CommandRunner;
  /** Environment to read the dry-run flag from. Defaults to `process.env`. */
  env?: NodeJS.ProcessEnv;
}

/**
 * The real adapter. Throws on construction while `GAMELAUNCHER_DRY_RUN` is
 * active — there is no way to obtain a live power-off executor in dry-run.
 */
export class LinuxPowerExecutor implements PowerExecutor {
  private readonly runner: CommandRunner;

  constructor(options: LinuxPowerExecutorOptions = {}) {
    const env = options.env ?? process.env;
    if (isDryRunEnabled(env)) {
      throw new Error(
        `${DRY_RUN_ENV_VAR} is set: refusing to construct LinuxPowerExecutor ` +
          `(real '${POWER_OFF_COMMAND} ${POWER_OFF_ARGS.join(' ')}' is disabled in dry-run mode). ` +
          'Use createLinuxPowerExecutor() to obtain a dry-run executor.',
      );
    }
    this.runner = options.runner ?? createSpawnRunner();
  }

  powerOff(): Promise<void> {
    return this.runner(POWER_OFF_COMMAND, POWER_OFF_ARGS);
  }
}

/**
 * Composition-root factory (for S06): returns the real Linux adapter normally,
 * or a no-op dry-run executor when `GAMELAUNCHER_DRY_RUN` is active.
 */
export function createLinuxPowerExecutor(
  options: LinuxPowerExecutorOptions & { logger?: Logger } = {},
): PowerExecutor {
  const env = options.env ?? process.env;
  if (isDryRunEnabled(env)) {
    (options.logger ?? NOOP_LOGGER).warn(
      `${DRY_RUN_ENV_VAR} is set: using the dry-run power executor`,
    );
    return createDryRunPowerExecutor(options.logger);
  }
  return new LinuxPowerExecutor({ runner: options.runner, env });
}
