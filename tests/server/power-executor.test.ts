/**
 * Unit tests for the Linux power adapter (S04).
 *
 * `node:child_process` is mocked for the WHOLE file, so even the default
 * spawn-based runner can never start a real process: the guard tests assert
 * the exact argv (`systemctl poweroff`) the real path WOULD use and that the
 * dry-run flag prevents it entirely.
 */
import { EventEmitter } from 'node:events';
import { describe, expect, it, vi, beforeEach } from 'vitest';

const { spawnMock } = vi.hoisted(() => ({ spawnMock: vi.fn() }));
vi.mock('node:child_process', () => ({ spawn: spawnMock }));

import {
  createDryRunPowerExecutor,
  createLinuxPowerExecutor,
  isDryRunEnabled,
  LinuxPowerExecutor,
  POWER_OFF_ARGS,
  POWER_OFF_COMMAND,
} from '../../src/server/adapters/linux/power-executor';

/** Spawn mock that resolves the runner with a clean `close`(0). */
function spawnSucceeds() {
  spawnMock.mockImplementation(() => {
    const child = new EventEmitter();
    setImmediate(() => child.emit('close', 0));
    return child;
  });
  return spawnMock;
}

beforeEach(() => {
  spawnMock.mockReset();
});

describe('isDryRunEnabled', () => {
  it('is active for any set value other than empty or "0"', () => {
    expect(isDryRunEnabled({})).toBe(false);
    expect(isDryRunEnabled({ GAMELAUNCHER_DRY_RUN: '' })).toBe(false);
    expect(isDryRunEnabled({ GAMELAUNCHER_DRY_RUN: '0' })).toBe(false);
    expect(isDryRunEnabled({ GAMELAUNCHER_DRY_RUN: '1' })).toBe(true);
    expect(isDryRunEnabled({ GAMELAUNCHER_DRY_RUN: 'true' })).toBe(true);
  });
});

describe('LinuxPowerExecutor (real adapter)', () => {
  it('runs the exact argv "systemctl poweroff" through the default runner (mocked spawn)', async () => {
    const spawn = spawnSucceeds();
    const executor = new LinuxPowerExecutor({ env: {} });

    await executor.powerOff();

    // The real path is fully mocked: nothing was actually spawned. Assert the
    // exact argv it WOULD execute and that no other command is ever run.
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(spawn).toHaveBeenCalledWith(POWER_OFF_COMMAND, [...POWER_OFF_ARGS], { stdio: 'ignore' });
    expect(POWER_OFF_COMMAND).toBe('systemctl');
    expect(POWER_OFF_ARGS).toEqual(['poweroff']);
  });

  it('passes argv to an injected runner and spawns nothing real', async () => {
    const runner = vi.fn(async () => {});
    const executor = new LinuxPowerExecutor({ runner, env: {} });

    await executor.powerOff();

    expect(runner).toHaveBeenCalledTimes(1);
    expect(runner).toHaveBeenCalledWith('systemctl', ['poweroff']);
    // Nothing reached child_process at all.
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it('rejects when the command exits non-zero or fails to spawn', async () => {
    spawnMock.mockImplementation(() => {
      const child = new EventEmitter();
      setImmediate(() => child.emit('close', 1));
      return child;
    });
    await expect(new LinuxPowerExecutor({ env: {} }).powerOff()).rejects.toThrow(/exited with code 1/);

    spawnMock.mockImplementation(() => {
      const child = new EventEmitter();
      setImmediate(() => child.emit('error', new Error('EACCES')));
      return child;
    });
    await expect(new LinuxPowerExecutor({ env: {} }).powerOff()).rejects.toThrow(/failed to spawn/);
  });

  it('REFUSES to construct when GAMELAUNCHER_DRY_RUN=1', () => {
    expect(() => new LinuxPowerExecutor({ env: { GAMELAUNCHER_DRY_RUN: '1' } })).toThrow(
      /GAMELAUNCHER_DRY_RUN/,
    );
    expect(spawnMock).not.toHaveBeenCalled();
  });
});

describe('createLinuxPowerExecutor (composition-root factory)', () => {
  it('returns the real adapter when dry-run is off', async () => {
    spawnSucceeds();
    const executor = createLinuxPowerExecutor({ env: {} });

    expect(executor).toBeInstanceOf(LinuxPowerExecutor);
    await executor.powerOff();
    expect(spawnMock).toHaveBeenCalledWith('systemctl', ['poweroff'], { stdio: 'ignore' });
  });

  it('returns a no-op dry-run executor when GAMELAUNCHER_DRY_RUN=1 (never spawns)', async () => {
    spawnSucceeds();
    const executor = createLinuxPowerExecutor({ env: { GAMELAUNCHER_DRY_RUN: '1' } });

    expect(executor).not.toBeInstanceOf(LinuxPowerExecutor);
    await expect(executor.powerOff()).resolves.toBeUndefined();
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it('createDryRunPowerExecutor resolves without touching the OS', async () => {
    await expect(createDryRunPowerExecutor().powerOff()).resolves.toBeUndefined();
    expect(spawnMock).not.toHaveBeenCalled();
  });
});
