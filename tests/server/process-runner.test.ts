/**
 * S03 — Linux process runner adapter: spawn-option pass-through and the
 * mapping of child `spawn` / `exit` / `error` events onto the runner port,
 * plus the SIGTERM → SIGKILL escalation. All children here are fake
 * EventEmitters injected through the `spawnFn` seam; NO real process is
 * ever spawned.
 */
import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';

import type { FrozenGameLaunch } from '../../src/server/services/games-repository';
import { SpawnFailedError } from '../../src/server/services/game-session';
import {
  DEFAULT_KILL_GRACE_MS,
  LinuxProcessRunner,
  type ChildProcessLike,
  type Delay,
  type SpawnFunction,
  type SpawnOptionsLike,
} from '../../src/server/adapters/linux/process-runner';

// ---------------------------------------------------------------------------
// Fake child process
// ---------------------------------------------------------------------------

class FakeChild extends EventEmitter implements ChildProcessLike {
  readonly pid: number | null;
  readonly signals: Array<NodeJS.Signals | number> = [];

  constructor(pid: number | null = 4321) {
    super();
    this.pid = pid;
  }

  kill(signal?: NodeJS.Signals | number): boolean {
    this.signals.push(signal ?? 'SIGTERM');
    return true;
  }

  spawned(): void {
    this.emit('spawn');
  }

  exited(code: number | null = 0, signal: NodeJS.Signals | null = null): void {
    this.emit('exit', code, signal);
  }

  errored(error: Error): void {
    this.emit('error', error);
  }
}

function spawnFnWith(child: FakeChild) {
  const calls: Array<{ command: string; args: readonly string[]; options: SpawnOptionsLike }> = [];
  const spawnFn: SpawnFunction = (command, args, options) => {
    calls.push({ command, args, options });
    return child;
  };
  return { spawnFn, calls };
}

function testLaunch(extra: Partial<FrozenGameLaunch> = {}): FrozenGameLaunch {
  return Object.freeze({
    command: 'game-binary',
    args: Object.freeze(['--arg-one', '--arg two']),
    cwd: null,
    env: Object.freeze({}) as Readonly<Record<string, string>>,
    ...extra,
  });
}

/** Fake delay seam: captures the escalation task instead of waiting. */
function fakeDelay() {
  const scheduled: Array<{ task: () => void; ms: number }> = [];
  const cancelled = new Set<() => void>();
  const delay: Delay = (task, ms) => {
    scheduled.push({ task, ms });
    const cancel = () => cancelled.add(task);
    return cancel;
  };
  return {
    delay,
    scheduled,
    /** Run the pending escalation task unless it was cancelled. Returns whether it ran. */
    fire(index = 0): boolean {
      const entry = scheduled[index];
      if (entry === undefined || cancelled.has(entry.task)) {
        return false;
      }
      entry.task();
      return true;
    },
    isCancelled(index = 0): boolean {
      const entry = scheduled[index];
      return entry === undefined ? true : cancelled.has(entry.task);
    },
  };
}

// ---------------------------------------------------------------------------
// run(): spawn confirmation and pass-through
// ---------------------------------------------------------------------------

describe('LinuxProcessRunner.run', () => {
  it('resolves only after the child emits spawn, with its pid', async () => {
    const child = new FakeChild(9876);
    const { spawnFn } = spawnFnWith(child);
    const runner = new LinuxProcessRunner({ spawnFn });

    let resolved = false;
    const running = runner.run(testLaunch()).then((value) => {
      resolved = true;
      return value;
    });
    await Promise.resolve();
    expect(resolved).toBe(false);

    child.spawned();
    const process = await running;
    expect(process.pid).toBe(9876);
  });

  it('passes command, args, cwd, merged env and detached=false to the spawn seam', async () => {
    const child = new FakeChild();
    const { spawnFn, calls } = spawnFnWith(child);
    const runner = new LinuxProcessRunner({
      spawnFn,
      env: { PATH: '/usr/bin', DISPLAY: ':0' },
    });

    void runner.run(
      testLaunch({
        cwd: '/games/elden',
        env: Object.freeze({ DISPLAY: ':1', GAME_MODE: 'bigscreen' }),
      }),
    );
    child.spawned();

    expect(calls).toHaveLength(1);
    const call = calls[0]!;
    expect(call.command).toBe('game-binary');
    expect(call.args).toEqual(['--arg-one', '--arg two']);
    expect(call.options.cwd).toBe('/games/elden');
    expect(call.options.detached).toBe(false);
    // Catalog env wins over the base env; the base env is still inherited.
    expect(call.options.env).toMatchObject({
      PATH: '/usr/bin',
      DISPLAY: ':1',
      GAME_MODE: 'bigscreen',
    });
  });

  it('omits cwd when the launch has none (inherit the server cwd)', async () => {
    const child = new FakeChild();
    const { spawnFn, calls } = spawnFnWith(child);
    const runner = new LinuxProcessRunner({ spawnFn });

    void runner.run(testLaunch({ cwd: null }));
    child.spawned();

    expect(calls[0]!.options.cwd).toBeUndefined();
  });

  it('rejects with a sanitized SpawnFailedError on a pre-spawn error', async () => {
    const child = new FakeChild();
    const { spawnFn } = spawnFnWith(child);
    const runner = new LinuxProcessRunner({ spawnFn });

    const running = runner.run(testLaunch({ command: 'missing-binary' }));
    const error = Object.assign(new Error('spawn missing-binary ENOENT'), { code: 'ENOENT' });
    child.errored(error);

    let failure: SpawnFailedError | undefined;
    try {
      await running;
    } catch (error) {
      failure = error as SpawnFailedError;
    }
    expect(failure).toBeInstanceOf(SpawnFailedError);
    expect(failure).toMatchObject({ code: 'ENOENT' });
    // The message keeps the errno code but never the command line.
    expect(failure?.message).toContain('ENOENT');
    expect(failure?.message).not.toContain('missing-binary');
  });

  it('rejects when the spawn seam itself throws', async () => {
    const spawnFn: SpawnFunction = () => {
      throw Object.assign(new Error('fork failed'), { code: 'EAGAIN' });
    };
    const runner = new LinuxProcessRunner({ spawnFn });

    await expect(runner.run(testLaunch())).rejects.toMatchObject({
      name: 'SpawnFailedError',
      code: 'EAGAIN',
    });
  });

  it('resolves exited exactly once, mapping exit code and signal', async () => {
    const child = new FakeChild();
    const { spawnFn } = spawnFnWith(child);
    const runner = new LinuxProcessRunner({ spawnFn });

    const running = runner.run(testLaunch());
    child.spawned();
    const process = await running;
    const settled = vi.fn();
    void process.exited.then(settled);

    child.exited(0, null);
    await Promise.resolve();
    await Promise.resolve();
    expect(settled).toHaveBeenCalledTimes(1);
    await expect(process.exited).resolves.toEqual({ exitCode: 0, signal: null });

    // A later error after exit must not re-resolve `exited`.
    child.errored(new Error('late'));
    await Promise.resolve();
    await expect(process.exited).resolves.toEqual({ exitCode: 0, signal: null });
  });

  it('maps a signal termination to { exitCode: null, signal }', async () => {
    const child = new FakeChild();
    const { spawnFn } = spawnFnWith(child);
    const runner = new LinuxProcessRunner({ spawnFn });

    const running = runner.run(testLaunch());
    child.spawned();
    const process = await running;
    child.exited(null, 'SIGTERM');

    await expect(process.exited).resolves.toEqual({ exitCode: null, signal: 'SIGTERM' });
  });

  it('a post-spawn error resolves exited with an unknown status (never rejects)', async () => {
    const child = new FakeChild();
    const { spawnFn } = spawnFnWith(child);
    const runner = new LinuxProcessRunner({ spawnFn });

    const running = runner.run(testLaunch());
    child.spawned();
    const process = await running;
    child.errored(new Error(' signalling failed'));

    await expect(process.exited).resolves.toEqual({ exitCode: null, signal: null });
  });
});

// ---------------------------------------------------------------------------
// kill(): SIGTERM then SIGKILL after the grace period
// ---------------------------------------------------------------------------

describe('LinuxProcessRunner.kill', () => {
  it('sends SIGTERM and resolves once the process has exited', async () => {
    const child = new FakeChild();
    const { spawnFn } = spawnFnWith(child);
    const delays = fakeDelay();
    const runner = new LinuxProcessRunner({ spawnFn, delay: delays.delay });

    const running = runner.run(testLaunch());
    child.spawned();
    const process = await running;

    let killed = false;
    const stopping = process.kill().then(() => {
      killed = true;
    });
    await Promise.resolve();
    expect(child.signals).toEqual(['SIGTERM']);
    expect(killed).toBe(false);

    child.exited(null, 'SIGTERM');
    await stopping;
    expect(killed).toBe(true);
    expect(child.signals).toEqual(['SIGTERM']);
    // The escalation timer was cancelled on exit.
    expect(delays.isCancelled()).toBe(true);
  });

  it('escalates to SIGKILL after the grace period when SIGTERM is ignored', async () => {
    const child = new FakeChild();
    const { spawnFn } = spawnFnWith(child);
    const delays = fakeDelay();
    const runner = new LinuxProcessRunner({ spawnFn, delay: delays.delay, killGraceMs: 250 });

    const running = runner.run(testLaunch());
    child.spawned();
    const process = await running;

    const stopping = process.kill();
    expect(delays.scheduled).toHaveLength(1);
    expect(delays.scheduled[0]!.ms).toBe(250);

    expect(delays.fire()).toBe(true);
    expect(child.signals).toEqual(['SIGTERM', 'SIGKILL']);

    child.exited(null, 'SIGKILL');
    await stopping;
    await expect(process.exited).resolves.toEqual({ exitCode: null, signal: 'SIGKILL' });
  });

  it('uses the default grace period when none is configured', async () => {
    const child = new FakeChild();
    const { spawnFn } = spawnFnWith(child);
    const delays = fakeDelay();
    const runner = new LinuxProcessRunner({ spawnFn, delay: delays.delay });

    const running = runner.run(testLaunch());
    child.spawned();
    const process = await running;
    const stopping = process.kill();

    expect(delays.scheduled[0]!.ms).toBe(DEFAULT_KILL_GRACE_MS);

    child.exited(0, null);
    await stopping;
  });

  it('kill of an already exited process resolves immediately', async () => {
    const child = new FakeChild();
    const { spawnFn } = spawnFnWith(child);
    const delays = fakeDelay();
    const runner = new LinuxProcessRunner({ spawnFn, delay: delays.delay });

    const running = runner.run(testLaunch());
    child.spawned();
    const process = await running;
    child.exited(0, null);

    await expect(process.kill()).resolves.toBeUndefined();
    expect(child.signals).toEqual(['SIGTERM']);
    expect(delays.isCancelled()).toBe(true);
  });

  it('a throwing kill seam does not break the runner', async () => {
    const child = new FakeChild();
    child.kill = () => {
      throw new Error('EPERM');
    };
    const { spawnFn } = spawnFnWith(child);
    const runner = new LinuxProcessRunner({ spawnFn, delay: fakeDelay().delay });

    const running = runner.run(testLaunch());
    child.spawned();
    const process = await running;
    const stopping = process.kill();
    child.exited(0, null);

    await expect(stopping).resolves.toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Construction safety
// ---------------------------------------------------------------------------

describe('LinuxProcessRunner construction', () => {
  it('constructs without spawning anything (lazy composition for S06)', () => {
    const spawnFn = vi.fn<SpawnFunction>(() => new FakeChild());
    expect(() => new LinuxProcessRunner({ spawnFn })).not.toThrow();
    expect(spawnFn).not.toHaveBeenCalled();
  });
  it('rejects an invalid grace period', () => {
    expect(() => new LinuxProcessRunner({ killGraceMs: -1 })).toThrow(TypeError);
    expect(() => new LinuxProcessRunner({ killGraceMs: Number.NaN })).toThrow(TypeError);
  });
});
