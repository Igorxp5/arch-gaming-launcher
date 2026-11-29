/**
 * Unit tests for PowerService (S04) — shutdown handling, idempotence and
 * dry-run safety. Every executor here is a fake; nothing OS-related runs.
 */
import { describe, expect, it, vi } from 'vitest';

import { buildActionEnvelope, type ReplyEnvelope } from '../../src/contracts/envelopes';
import { createLinuxPowerExecutor } from '../../src/server/adapters/linux/power-executor';
import {
  DEFAULT_SHUTDOWN_DELAY_MS,
  PowerService,
  type PowerScheduler,
} from '../../src/server/services/power-service';
import { ActionRouter, RouterError } from '../../src/server/transport/router';

/** Fake executor port recording every `powerOff()` call. */
function fakeExecutor() {
  return { powerOff: vi.fn(async () => {}) };
}

/** Fake scheduler capturing scheduled tasks so tests run instantly. */
function fakeScheduler() {
  const tasks: Array<() => void> = [];
  const delays: number[] = [];
  const schedule: PowerScheduler = (task, delayMs) => {
    tasks.push(task);
    delays.push(delayMs);
  };
  /** Run all captured tasks and wait for their promises to settle. */
  async function flush(): Promise<void> {
    const pending = tasks.splice(0, tasks.length);
    for (const task of pending) task();
    // Let the service's internal executePowerOff() promise chain settle.
    await Promise.resolve();
    await Promise.resolve();
  }
  return { schedule, flush, tasks, delays };
}

function makeService(overrides: Partial<ConstructorParameters<typeof PowerService>[0]> = {}) {
  const executor = fakeExecutor();
  const scheduler = fakeScheduler();
  const service = new PowerService({
    executor,
    delayMs: 5,
    schedule: scheduler.schedule,
    ...overrides,
  });
  return { service, executor, scheduler };
}

async function expectInvalidPayload(reply: ReplyEnvelope | null, correlationId: string) {
  expect(reply).not.toBeNull();
  expect(reply!.ok).toBe(false);
  if (reply!.ok === false) {
    expect(reply!.correlationId).toBe(correlationId);
    expect(reply!.error.code).toBe('INVALID_PAYLOAD');
  }
}

describe('PowerService.shutdown', () => {
  it('calls the fake executor exactly once when confirmed', async () => {
    const { service, executor, scheduler } = makeService();

    const result = service.shutdown({ confirm: true });

    expect(result).toEqual({});
    expect(service.hasPendingShutdown).toBe(true);
    // Reply-first: the handler returned before the executor ran.
    expect(executor.powerOff).not.toHaveBeenCalled();

    await scheduler.flush();
    expect(executor.powerOff).toHaveBeenCalledTimes(1);
  });

  it('schedules the power-off on the configured delay', () => {
    const { service, scheduler } = makeService({ delayMs: 42 });
    service.shutdown({ confirm: true });
    expect(scheduler.delays).toEqual([42]);
  });

  it('defaults the delay to DEFAULT_SHUTDOWN_DELAY_MS', () => {
    const executor = fakeExecutor();
    const scheduler = fakeScheduler();
    const service = new PowerService({ executor, schedule: scheduler.schedule });
    service.shutdown({ confirm: true });
    expect(scheduler.delays).toEqual([DEFAULT_SHUTDOWN_DELAY_MS]);
  });

  it('throws INVALID_PAYLOAD and never calls the executor when confirm is missing', async () => {
    const { service, executor, scheduler } = makeService();

    for (const payload of [
      {},
      { confirm: false },
      { confirm: 'yes' },
      { confirm: 1 },
      null,
      undefined,
    ] as never[]) {
      let error: unknown;
      try {
        service.shutdown(payload);
      } catch (thrown) {
        error = thrown;
      }
      expect(error).toBeInstanceOf(RouterError);
      expect((error as RouterError).code).toBe('INVALID_PAYLOAD');
    }

    expect(service.hasPendingShutdown).toBe(false);
    expect(scheduler.tasks).toHaveLength(0);
    await scheduler.flush();
    expect(executor.powerOff).not.toHaveBeenCalled();
  });

  it('returns INVALID_PAYLOAD through the router when the payload schema rejects confirm', async () => {
    const { service, executor, scheduler } = makeService();
    const router = new ActionRouter();
    router.register('shutdown', service.shutdown);

    // Schema layer: `confirm: true` is required by shutdownPayloadSchema.
    // Raw envelopes: buildActionEnvelope would itself reject these payloads.
    const raw = (payload: unknown, correlationId: string) =>
      JSON.stringify({ kind: 'action', action: 'shutdown', payload, correlationId });

    await expectInvalidPayload(await router.handle(raw({}, 'corr-missing-confirm')), 'corr-missing-confirm');
    await expectInvalidPayload(
      await router.handle(raw({ confirm: false }, 'corr-false-confirm')),
      'corr-false-confirm',
    );

    expect(service.hasPendingShutdown).toBe(false);
    await scheduler.flush();
    expect(executor.powerOff).not.toHaveBeenCalled();
  });

  it('acknowledges a valid shutdown through the router with result {}', async () => {
    const { service, executor, scheduler } = makeService();
    const router = new ActionRouter();
    router.register('shutdown', service.shutdown);

    const reply = await router.handle(
      JSON.stringify(buildActionEnvelope('shutdown', { confirm: true }, 'corr-ok')),
    );

    expect(reply).toMatchObject({ kind: 'reply', ok: true, correlationId: 'corr-ok' });
    if (reply?.ok === true) expect(reply.result).toEqual({});
    await scheduler.flush();
    expect(executor.powerOff).toHaveBeenCalledTimes(1);
  });

  it('does not double-execute when shutdown is requested twice while pending', async () => {
    const { service, executor, scheduler } = makeService();

    expect(service.shutdown({ confirm: true })).toEqual({});
    expect(service.shutdown({ confirm: true })).toEqual({});
    expect(service.shutdown({ confirm: true })).toEqual({});

    expect(scheduler.tasks).toHaveLength(1);
    await scheduler.flush();
    expect(executor.powerOff).toHaveBeenCalledTimes(1);

    // Still no re-arm after the executor ran: the machine is going down.
    service.shutdown({ confirm: true });
    await scheduler.flush();
    expect(executor.powerOff).toHaveBeenCalledTimes(1);
  });

  it('allows a retry when the executor failed (machine is evidently still on)', async () => {
    const executor = { powerOff: vi.fn(async () => { throw new Error('boom'); }) };
    const scheduler = fakeScheduler();
    const service = new PowerService({ executor, delayMs: 5, schedule: scheduler.schedule });

    service.shutdown({ confirm: true });
    await scheduler.flush();
    expect(executor.powerOff).toHaveBeenCalledTimes(1);
    expect(service.hasPendingShutdown).toBe(false);

    service.shutdown({ confirm: true });
    await scheduler.flush();
    expect(executor.powerOff).toHaveBeenCalledTimes(2);
  });

  it('never calls the executor in dry-run mode (factory dry-run executor)', async () => {
    // The dry-run factory must hand out an executor that never reaches the
    // injected command runner, i.e. never touches the OS.
    const runner = vi.fn(async () => {});
    const executor = createLinuxPowerExecutor({
      env: { GAMELAUNCHER_DRY_RUN: '1' },
      runner,
    });
    const scheduler = fakeScheduler();
    const service = new PowerService({ executor, delayMs: 5, schedule: scheduler.schedule });

    expect(service.shutdown({ confirm: true })).toEqual({});
    await scheduler.flush();
    expect(runner).not.toHaveBeenCalled();
  });

  it('rejects construction without a valid executor', () => {
    expect(() => new PowerService({} as never)).toThrow(TypeError);
    expect(() => new PowerService({ executor: {} } as never)).toThrow(TypeError);
    expect(() => new PowerService({ executor: fakeExecutor(), delayMs: -1 })).toThrow(TypeError);
  });
});
