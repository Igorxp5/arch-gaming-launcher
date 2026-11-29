/**
 * Power service — handles the `shutdown` action (S04).
 *
 * Contract (docs/PROTOCOL.md §`shutdown`): payload `{ confirm: true }`,
 * result `{}`. The reply MUST go out before the machine powers off, and the
 * router replies only after the handler returns. So the handler never waits:
 * it schedules the executor invocation on a short, configurable delay via an
 * injectable scheduler and returns `{}` synchronously. With the default
 * scheduler the delay is `DEFAULT_SHUTDOWN_DELAY_MS`; tests inject their own
 * scheduler/delay and run instantly.
 *
 * Safety rules (AGENTS.md §8/§9):
 * - this service never touches the OS; all side effects live behind the
 *   injected `PowerExecutor` port (the Linux adapter implements it);
 * - tests always inject a fake executor, so `systemctl poweroff` can never
 *   run from a test;
 * - dry-run (`GAMELAUNCHER_DRY_RUN=1`) is enforced at the adapter level:
 *   `createLinuxPowerExecutor` hands out a no-op executor there, so this
 *   service can be wired identically in dry-run without ever touching the OS.
 *
 * Idempotence: once a shutdown is scheduled it stays pending — repeated
 * `shutdown` calls are acknowledged but never schedule (nor execute) twice.
 * If the executor fails, the pending flag is cleared so a later call may
 * retry (the machine is evidently still on).
 */
import type { ShutdownPayload } from '../../contracts/actions';
import { NOOP_LOGGER, type Logger } from '../transport/logger';
import { RouterError } from '../transport/router';

/**
 * Power-executor port implemented by `src/server/adapters/linux/power-executor.ts`.
 * `powerOff()` performs the actual OS side effect; it may be async.
 */
export interface PowerExecutor {
  powerOff(): Promise<void> | void;
}

/**
 * Scheduler seam: run `task` after `delayMs`. Returns nothing — a scheduled
 * shutdown cannot be cancelled through this seam. Tests inject a fake that
 * captures the task and runs it on demand.
 */
export type PowerScheduler = (task: () => void, delayMs: number) => void;

/** Wall-clock delay between the `shutdown` ack and the power-off. */
export const DEFAULT_SHUTDOWN_DELAY_MS = 1500;

/** Env var that forces dry-run mode; read by the Linux adapter (S04). */
export const DRY_RUN_ENV_VAR = 'GAMELAUNCHER_DRY_RUN';

/** Default scheduler: `setTimeout`, unref'd so it never holds the loop open. */
export const createTimeoutScheduler = (): PowerScheduler => {
  return (task, delayMs) => {
    setTimeout(task, delayMs).unref();
  };
};

export interface PowerServiceOptions {
  /** Injected executor port. Tests pass a fake; S06 wires the Linux adapter. */
  executor: PowerExecutor;
  /** Delay before the executor runs. Defaults to `DEFAULT_SHUTDOWN_DELAY_MS`. */
  delayMs?: number;
  /** Scheduling seam. Defaults to a `setTimeout`-based scheduler. */
  schedule?: PowerScheduler;
  logger?: Logger;
}

/** Success result for `shutdown` (matches `actionResultSchemas.shutdown`). */
export type ShutdownResult = Record<string, never>;

export class PowerService {
  private readonly executor: PowerExecutor;
  private readonly delayMs: number;
  private readonly schedule: PowerScheduler;
  private readonly logger: Logger;
  private pending = false;

  constructor(options: PowerServiceOptions) {
    if (!options || !options.executor || typeof options.executor.powerOff !== 'function') {
      throw new TypeError('PowerService requires a PowerExecutor with a powerOff() method');
    }
    const delayMs = options.delayMs ?? DEFAULT_SHUTDOWN_DELAY_MS;
    if (!Number.isFinite(delayMs) || delayMs < 0) {
      throw new TypeError(`delayMs must be a finite number >= 0, got ${String(options.delayMs)}`);
    }
    if (options.schedule !== undefined && typeof options.schedule !== 'function') {
      throw new TypeError('schedule must be a function');
    }

    this.executor = options.executor;
    this.delayMs = delayMs;
    this.schedule = options.schedule ?? createTimeoutScheduler();
    this.logger = options.logger ?? NOOP_LOGGER;
  }

  /** Whether a power-off has been scheduled and is pending (or in flight). */
  get hasPendingShutdown(): boolean {
    return this.pending;
  }

  /**
   * `shutdown` action handler — register as
   * `router.register('shutdown', powerService.shutdown)`.
   *
   * The router validates the payload schema first, but this handler defends
   * independently: anything other than `confirm: true` throws
   * `RouterError('INVALID_PAYLOAD', ...)`. On success it schedules the
   * executor on the configured delay and returns `{}` immediately so the
   * reply is written to the socket before the power-off runs.
   *
   * Bound as an arrow function so it survives being passed around unbound.
   */
  readonly shutdown = (payload: ShutdownPayload): ShutdownResult => {
    const confirm = (payload as { confirm?: unknown } | null | undefined)?.confirm;
    if (confirm !== true) {
      throw new RouterError('INVALID_PAYLOAD', 'shutdown requires confirm: true');
    }

    if (this.pending) {
      // Acknowledge again, but never schedule (and thus execute) twice.
      this.logger.warn('shutdown already pending; ignoring duplicate request');
      return {};
    }

    this.pending = true;
    this.logger.info(`shutdown scheduled in ${this.delayMs}ms`);
    this.schedule(() => {
      void this.executePowerOff();
    }, this.delayMs);
    return {};
  };

  /** Runs the executor; failures only clear the pending flag and are logged. */
  private async executePowerOff(): Promise<void> {
    try {
      await this.executor.powerOff();
      this.logger.info('power-off requested from executor');
    } catch (error) {
      // The reply was already sent; the machine is still on, so allow a retry.
      this.pending = false;
      this.logger.error('power-off failed', error);
    }
  }
}
