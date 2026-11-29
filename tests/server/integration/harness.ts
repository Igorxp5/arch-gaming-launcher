/**
 * Shared harness for the S07 integration and hardening suite.
 *
 * Everything runs against the REAL composition root (`bootstrap()`) with
 * REAL `ws` clients on ephemeral 127.0.0.1 ports; the only fakes are the
 * adapters (process runner, power executor, controller source), so no game
 * is ever spawned and no power-off can run (AGENTS.md §8/§9).
 *
 * {@link HarnessClient} keeps an append-only log of every envelope it ever
 * received, in arrival order — that is what makes ordering, broadcast
 * equality across clients and "only subsequent events" assertions direct and
 * deterministic instead of racy.
 */
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

import { WebSocket } from 'ws';

import { buildActionEnvelope, type Envelope, type ReplyEnvelope } from '../../../src/contracts/envelopes';
import type { ActionName } from '../../../src/contracts/actions';
import type { InputDeviceIdentity } from '../../../src/contracts/device-rules';
import { bootstrap, type BootstrapOptions, type LauncherHandle } from '../../../src/server/bootstrap';
import {
  SpawnFailedError,
  type ProcessExitInfo,
  type ProcessRunner,
  type RunningProcess,
} from '../../../src/server/services/game-session';
import type { FrozenGameLaunch } from '../../../src/server/services/games-repository';
import type {
  ControllerSource,
  ControllerSourceHandlers,
} from '../../../src/server/services/controller-service';
import type { PowerExecutor, PowerScheduler } from '../../../src/server/services/power-service';
import { NOOP_LOGGER } from '../../../src/server/transport/logger';

/** Catalog fixture shared by every S07 integration test. */
export const GAMES_FIXTURE = new URL('../../fixtures/games.yaml', import.meta.url);

/** Env that keeps `loadLauncherConfig` off any real `config/launcher.yaml`. */
export const NO_FILE_ENV: NodeJS.ProcessEnv = { GAMELAUNCHER_CONFIG: '/nonexistent/launcher.yaml' };

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Await `promise`, or fail with `message` after `timeoutMs`. */
export async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Poll `predicate` until true or fail after `timeoutMs`. */
export async function waitUntil(predicate: () => boolean, timeoutMs = 2000, message = 'condition'): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) {
      throw new Error(`timed out waiting for ${message}`);
    }
    await sleep(10);
  }
}

// ---------------------------------------------------------------------------
// Client registry (every suite cleans up after itself)
// ---------------------------------------------------------------------------

const handles: LauncherHandle[] = [];
const clients: HarnessClient[] = [];

/** Terminate all tracked clients, then stop all tracked launchers. */
export async function cleanupSuite(): Promise<void> {
  for (const client of clients.splice(0)) {
    client.terminate();
  }
  for (const handle of handles.splice(0)) {
    await handle.stop();
  }
}

// ---------------------------------------------------------------------------
// HarnessClient: real ws client with a full ordered envelope log
// ---------------------------------------------------------------------------

export type ReceivedEvent = { event: string; payload: unknown };

export class HarnessClient {
  readonly raw: WebSocket;
  private readonly envelopeLog: Envelope[] = [];
  private readonly eventLog: ReceivedEvent[] = [];
  private eventPos = 0;
  private readonly eventNotified: Array<() => void> = [];
  private readonly replyWaiters = new Map<string, (reply: ReplyEnvelope) => void>();
  private readonly strayReplies: ReplyEnvelope[] = [];
  private readonly closedInfo: Promise<{ code: number; reason: string }>;

  constructor(port: number) {
    this.raw = new WebSocket(`ws://127.0.0.1:${port}`);
    this.closedInfo = new Promise((resolve) => {
      this.raw.once('close', (code, reason) => resolve({ code, reason: reason.toString() }));
    });
    this.raw.on('error', () => {
      // Every failure path also fires 'close'; the close info is what matters.
    });
    this.raw.on('message', (data, isBinary) => {
      if (isBinary) {
        return;
      }
      const envelope = JSON.parse(String(data)) as Envelope;
      this.envelopeLog.push(envelope);
      if (envelope.kind === 'event') {
        this.eventLog.push({ event: envelope.event, payload: envelope.payload });
        this.eventNotified.shift()?.();
      } else if (envelope.kind === 'reply') {
        const waiter = this.replyWaiters.get(envelope.correlationId);
        if (waiter) {
          this.replyWaiters.delete(envelope.correlationId);
          waiter(envelope);
        } else {
          this.strayReplies.push(envelope);
        }
      }
    });
  }

  get opened(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      if (this.raw.readyState === WebSocket.OPEN) {
        resolve();
        return;
      }
      this.raw.once('open', () => resolve());
      this.raw.once('error', () => reject(new Error('client failed to connect')));
    });
  }

  get isOpen(): boolean {
    return this.raw.readyState === WebSocket.OPEN;
  }

  /** Send raw text on the wire (garbage allowed). */
  sendRaw(text: string): void {
    this.raw.send(text);
  }

  sendBinary(bytes: Uint8Array): void {
    this.raw.send(bytes);
  }

  /** Send an arbitrary (possibly invalid) envelope object. */
  sendActionRaw(envelope: unknown): void {
    this.raw.send(JSON.stringify(envelope));
  }

  /** Await the reply for `correlationId`. */
  awaitReply(correlationId: string, timeoutMs = 5000): Promise<ReplyEnvelope> {
    return new Promise<ReplyEnvelope>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.replyWaiters.delete(correlationId);
        reject(new Error(`no reply for '${correlationId}' within ${timeoutMs}ms`));
      }, timeoutMs);
      this.replyWaiters.set(correlationId, (reply) => {
        clearTimeout(timer);
        resolve(reply);
      });
    });
  }

  /** Send a valid action envelope without waiting: returns its correlationId. */
  fire(action: ActionName, payload: unknown): { correlationId: string; reply: Promise<ReplyEnvelope> } {
    const correlationId = randomUUID();
    const reply = this.awaitReply(correlationId);
    this.raw.send(JSON.stringify(buildActionEnvelope(action, payload as never, correlationId)));
    return { correlationId, reply };
  }

  /** Send a valid action and await its reply. */
  async call(action: ActionName, payload: unknown): Promise<ReplyEnvelope> {
    return (await this.fire(action, payload)).reply;
  }

  /**
   * Send a handcrafted action envelope WITHOUT building/validating it, so
   * invalid payloads can reach the wire. Returns the awaited reply.
   */
  async callRaw(action: string, payload: unknown, correlationId = randomUUID()): Promise<ReplyEnvelope> {
    const reply = this.awaitReply(correlationId);
    this.sendActionRaw({ kind: 'action', action, payload, correlationId });
    return reply;
  }

  /** Await the next event (in order) and return it. */
  nextEvent(timeoutMs = 5000): Promise<ReceivedEvent> {
    if (this.eventPos < this.eventLog.length) {
      return Promise.resolve(this.eventLog[this.eventPos++]!);
    }
    return new Promise<ReceivedEvent>((resolve, reject) => {
      const timer = setTimeout(() => {
        const index = this.eventNotified.indexOf(onEvent);
        if (index >= 0) {
          this.eventNotified.splice(index, 1);
        }
        reject(new Error('no event received within timeout'));
      }, timeoutMs);
      const onEvent = (): void => {
        clearTimeout(timer);
        resolve(this.eventLog[this.eventPos++]!);
      };
      this.eventNotified.push(onEvent);
    });
  }

  /** Await until at least `count` events arrived; return the first `count`. */
  async eventsUntil(count: number, timeoutMs = 5000): Promise<ReceivedEvent[]> {
    const events: ReceivedEvent[] = [];
    for (let i = 0; i < count; i += 1) {
      events.push(await this.nextEvent(timeoutMs));
    }
    return events;
  }

  /** Append-only log of every event envelope received, in arrival order. */
  events(): ReceivedEvent[] {
    return [...this.eventLog];
  }

  /** Append-only log of every envelope (replies and events), in arrival order. */
  envelopes(): Envelope[] {
    return [...this.envelopeLog];
  }

  /** Replies that arrived without a matching requester (drains). Must stay empty. */
  strays(): ReplyEnvelope[] {
    const all = [...this.strayReplies];
    this.strayReplies.length = 0;
    return all;
  }

  /** Resolves with the close code/reason once the socket is gone. */
  whenClosed(timeoutMs = 5000): Promise<{ code: number; reason: string }> {
    return withTimeout(
      this.closedInfo,
      timeoutMs,
      `socket still open after ${timeoutMs}ms (readyState ${String(this.raw.readyState)})`,
    );
  }

  /** Stop reading from the underlying TCP socket (client goes "slow"). */
  pauseSocket(): void {
    const socket = (this.raw as unknown as { _socket?: { pause(): void } })._socket;
    if (!socket) {
      throw new Error('no underlying socket (not open yet?)');
    }
    socket.pause();
  }

  resumeSocket(): void {
    const socket = (this.raw as unknown as { _socket?: { resume(): void } })._socket;
    socket?.resume();
  }

  /** Abrupt disconnect: raw socket destroy, no WebSocket close handshake. */
  killSocket(): void {
    const socket = (this.raw as unknown as { _socket?: { destroy(): void } })._socket;
    if (!socket) {
      throw new Error('no underlying socket (not open yet?)');
    }
    socket.destroy();
  }

  terminate(): void {
    if (this.raw.readyState === WebSocket.OPEN || this.raw.readyState === WebSocket.CONNECTING) {
      this.raw.terminate();
    }
  }
}

// ---------------------------------------------------------------------------
// Fake adapters (the ONLY non-real pieces; nothing can touch the OS)
// ---------------------------------------------------------------------------

/** Process runner that never spawns: exposes exit injection per session. */
export class FakeProcessRunner implements ProcessRunner {
  readonly launches: FrozenGameLaunch[] = [];
  /** When set, the NEXT run rejects with SpawnFailedError(this.failNextWith). */
  failNextWith: string | null = null;
  /** Message of that rejection — may contain "secrets" to prove they never leak. */
  failMessage = 'fake spawn failure';
  /** When true, every fake process exits immediately (exitCode 0) via microtask. */
  exitImmediately = false;

  private readonly sessions: Array<{ resolveExit: (exit: ProcessExitInfo) => void }> = [];

  run(launch: FrozenGameLaunch): Promise<RunningProcess> {
    this.launches.push(launch);
    if (this.failNextWith !== null) {
      const error = new SpawnFailedError(this.failNextWith, this.failMessage);
      this.failNextWith = null;
      return Promise.reject(error);
    }
    let resolveExit!: (exit: ProcessExitInfo) => void;
    const exited = new Promise<ProcessExitInfo>((resolve) => {
      resolveExit = resolve;
    });
    this.sessions.push({ resolveExit });
    const pid = 40_000 + this.sessions.length;
    let killed = false;
    if (this.exitImmediately) {
      queueMicrotask(() => resolveExit({ exitCode: 0, signal: null }));
    }
    return Promise.resolve({
      pid,
      exited,
      kill: async (): Promise<void> => {
        if (killed) return;
        killed = true;
        resolveExit({ exitCode: null, signal: 'SIGTERM' });
      },
    });
  }

  /** Number of started fake processes. */
  get sessionCount(): number {
    return this.sessions.length;
  }

  /** Make the most recently started fake process exit with `exit`. */
  exitLatest(exit: ProcessExitInfo): void {
    this.sessions[this.sessions.length - 1]!.resolveExit(exit);
  }
}

/** Controller source that reports whatever the test tells it to. */
export class FakeControllerSource implements ControllerSource {
  private handlers: ControllerSourceHandlers | null = null;
  stopped = false;

  start(handlers: ControllerSourceHandlers): void {
    this.handlers = handlers;
  }

  stop(): void {
    this.stopped = true;
    this.handlers = null;
  }

  connect(name: string, index: number, identity: Partial<InputDeviceIdentity> = {}): void {
    this.handlers!.deviceConnected({ vendor: null, product: null, path: null, name, ...identity }, index);
  }

  disconnect(index: number): void {
    this.handlers!.deviceDisconnected(index);
  }

  /** Raw js button transition on `index` (code 0 = A/ok, 1 = B/back, …). */
  button(index: number, buttonCode: number, value: number): void {
    this.handlers!.buttonEvent(index, buttonCode, value);
  }
}

/** Power executor that counts calls; can simulate a failing power-off. */
export class FakePowerExecutor implements PowerExecutor {
  calls = 0;
  fail = false;

  async powerOff(): Promise<void> {
    this.calls += 1;
    if (this.fail) {
      throw new Error('fake power-off failure');
    }
  }
}

// ---------------------------------------------------------------------------
// Composition helper
// ---------------------------------------------------------------------------

export interface Harness {
  handle: LauncherHandle;
  runner: FakeProcessRunner;
  source: FakeControllerSource;
  executor: FakePowerExecutor;
  /** Tasks handed to the fake power scheduler (run them to trigger power-off). */
  powerTasks: Array<() => void>;
  connect(): Promise<HarnessClient>;
}

/**
 * `bootstrap()` with ALL adapters faked: fake process runner, fake controller
 * source, and a power-executor factory that hands out the fake (so the real
 * Linux adapter is never even constructed). The power scheduler only captures
 * the scheduled task — nothing fires unless a test runs it by hand.
 */
export async function startHarness(overrides: BootstrapOptions = {}): Promise<Harness> {
  const runner = new FakeProcessRunner();
  const source = new FakeControllerSource();
  const executor = new FakePowerExecutor();
  const powerTasks: Array<() => void> = [];

  const handle = await bootstrap({
    env: NO_FILE_ENV,
    logger: NOOP_LOGGER,
    gamesConfigPath: fileURLToPath(GAMES_FIXTURE),
    processRunner: runner,
    controllerSource: source,
    powerExecutorFactory: () => executor,
    powerSchedule: (task: () => void) => {
      powerTasks.push(task);
    },
    ...overrides,
  });
  handles.push(handle);

  return {
    handle,
    runner,
    source,
    executor,
    powerTasks,
    async connect(): Promise<HarnessClient> {
      const client = new HarnessClient(handle.port);
      clients.push(client);
      await client.opened;
      return client;
    },
  };
}
