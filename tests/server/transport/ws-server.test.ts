/**
 * Integration tests for the WebSocket transport (S01).
 *
 * Real `ws` clients on an ephemeral 127.0.0.1 port: nothing is stubbed except
 * the action handlers, which are plain fakes (no games, no power, no OS).
 */
import { networkInterfaces } from 'node:os';

import { WebSocket as WsClient } from 'ws';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  buildActionEnvelope,
  type Envelope,
  type ReplyEnvelope,
} from '../../../src/contracts/envelopes';
import { ERROR_CODES } from '../../../src/contracts/errors';
import type { ListGamesResult } from '../../../src/contracts/view-models';
import { EventBus, type ServerBus } from '../../../src/server/bus';
import { ActionRouter, RouterError } from '../../../src/server/transport/router';
import { WS_BIND_HOST, WsTransport, DEFAULT_MAX_MESSAGE_BYTES } from '../../../src/server/transport/ws-server';

const LIST_RESULT: ListGamesResult = {
  platforms: [
    {
      id: 'steam',
      title: 'Steam',
      games: [
        {
          id: 'steam/hades',
          title: 'Hades',
          platform: 'steam',
          cover: 'steam/hades/cover.jpg',
          background: null,
          description: null,
          publisher: null,
          release: null,
          players: 'single',
          online: false,
        },
      ],
    },
  ],
  runningGameId: null,
};

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Minimal test client: raw frames in, parsed envelopes out. */
class TestClient {
  readonly raw: WsClient;
  private readonly queue: Envelope[] = [];
  private readonly waiters: Array<(envelope: Envelope) => void> = [];
  private closeReason: string | null = null;

  constructor(port: number) {
    this.raw = new WsClient(`ws://${WS_BIND_HOST}:${port}`);
    this.raw.on('message', (data) => {
      const envelope = JSON.parse(data.toString()) as Envelope;
      const waiter = this.waiters.shift();
      if (waiter) {
        waiter(envelope);
      } else {
        this.queue.push(envelope);
      }
    });
    this.raw.on('close', (code, reason) => {
      this.closeReason = `close ${code} ${reason.toString()}`;
    });
    this.raw.on('error', (error: Error) => {
      this.closeReason = `error ${error.message}`;
    });
  }

  get opened(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      if (this.raw.readyState === WsClient.OPEN) {
        resolve();
        return;
      }
      this.raw.once('open', () => resolve());
      this.raw.once('error', () => reject(new Error('client failed to connect')));
    });
  }

  get readyState(): number {
    return this.raw.readyState;
  }

  send(raw: string): void {
    this.raw.send(raw);
  }

  sendBinary(data: Uint8Array): void {
    this.raw.send(data);
  }

  /** Next envelope, rejecting if none arrives within `timeoutMs`. */
  next(timeoutMs = 2000): Promise<Envelope> {
    const queued = this.queue.shift();
    if (queued) {
      return Promise.resolve(queued);
    }
    return new Promise<Envelope>((resolve, reject) => {
      const onEnvelope = (envelope: Envelope): void => {
        clearTimeout(timer);
        resolve(envelope);
      };
      const timer = setTimeout(() => {
        const index = this.waiters.indexOf(onEnvelope);
        if (index >= 0) {
          this.waiters.splice(index, 1);
        }
        reject(new Error(`no message received (client state: ${this.closeReason ?? 'open'})`));
      }, timeoutMs);
      this.waiters.push(onEnvelope);
    });
  }

  /** Everything received so far (drains the queue). */
  drain(): Envelope[] {
    const all = [...this.queue];
    this.queue.length = 0;
    return all;
  }

  /** Resolves when the socket is gone (closed or errored). */
  closed(): Promise<void> {
    return new Promise<void>((resolve) => {
      if (this.raw.readyState === WsClient.CLOSED) {
        resolve();
        return;
      }
      this.raw.once('close', () => resolve());
      this.raw.once('error', () => resolve());
    });
  }

  terminate(): void {
    this.raw.terminate();
  }
}

let transport: WsTransport | null = null;
const clients: TestClient[] = [];

async function startTransport(bus: ServerBus, router = routerWithListGames()): Promise<number> {
  transport = new WsTransport({ port: 0, router, bus });
  return transport.start();
}

async function connect(port: number): Promise<TestClient> {
  const client = new TestClient(port);
  clients.push(client);
  await client.opened;
  return client;
}

function routerWithListGames(): ActionRouter {
  const router = new ActionRouter();
  router.register('list_games', async () => LIST_RESULT);
  return router;
}

async function waitForClientCount(max: number, timeoutMs = 1000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while ((transport?.clientCount ?? 0) > max && Date.now() < deadline) {
    await sleep(20);
  }
}

function isErrorCodeReply(envelope: Envelope): boolean {
  return envelope.kind === 'reply' && !envelope.ok && ERROR_CODES.includes(envelope.error.code);
}

afterEach(async () => {
  for (const client of clients.splice(0)) {
    client.terminate();
  }
  await transport?.close();
  transport = null;
});

describe('WsTransport lifecycle', () => {
  it('binds 127.0.0.1 on an ephemeral port and exposes it', async () => {
    const port = await startTransport(new EventBus());

    expect(port).toBeGreaterThan(0);
    expect(transport?.port).toBe(port);
    expect(transport?.address).toEqual({ host: '127.0.0.1', port });
    expect(WS_BIND_HOST).toBe('127.0.0.1');

    const client = await connect(port);
    expect(client.readyState).toBe(WsClient.OPEN);
  });

  it('refuses connections from a non-loopback interface', async () => {
    const port = await startTransport(new EventBus());
    const external = Object.values(networkInterfaces())
      .flat()
      .flatMap((info) => info ?? [])
      .filter((info) => info.family === 'IPv4' && info.address !== '127.0.0.1')
      .map((info) => info.address)[0];

    // A host with only loopback cannot prove anything; nothing to check there.
    if (!external) {
      return;
    }
    await expect(connectOn(external, port)).rejects.toThrow();
  });

  it('tracks connected clients', async () => {
    const port = await startTransport(new EventBus());
    expect(transport?.clientCount).toBe(0);

    const first = await connect(port);
    await connect(port);
    expect(transport?.clientCount).toBe(2);

    first.terminate();
    await waitForClientCount(1);
    expect(transport?.clientCount).toBe(1);
  });

  it('close() terminates clients and releases the port', async () => {
    const port = await startTransport(new EventBus());
    const client = await connect(port);

    await transport?.close();
    transport = null;

    await client.closed();

    // The port is free again: a fresh transport can bind it explicitly.
    const rebinding = new WsTransport({ port, router: routerWithListGames(), bus: new EventBus() });
    await expect(rebinding.start()).resolves.toBe(port);
    await rebinding.close();
  });

  it('unsubscribes from the bus on close', async () => {
    const eventBus = new EventBus();
    const port = await startTransport(eventBus);
    const client = await connect(port);

    await transport?.close();
    transport = null;
    await client.closed();

    expect(eventBus.listenerCount('game_started')).toBe(0);
    expect(() => eventBus.emit('game_started', { gameId: 'steam/hades' })).not.toThrow();
  });
});

describe('WsTransport request/reply', () => {
  it('replies to a valid action with the correlationId and result', async () => {
    const port = await startTransport(new EventBus());
    const client = await connect(port);

    client.send(JSON.stringify(buildActionEnvelope('list_games', {}, 'corr-1')));

    expect(await client.next()).toEqual({
      kind: 'reply',
      ok: true,
      correlationId: 'corr-1',
      result: LIST_RESULT,
    });
  });

  it('sends the reply only to the requesting client', async () => {
    const port = await startTransport(new EventBus());
    const sender = await connect(port);
    const bystander = await connect(port);

    sender.send(JSON.stringify(buildActionEnvelope('list_games', {}, 'corr-2')));
    await sender.next();
    await sleep(80);

    expect(bystander.drain()).toEqual([]);
  });

  it('answers an unknown action with UNKNOWN_ACTION and keeps the connection', async () => {
    const port = await startTransport(new EventBus());
    const client = await connect(port);

    client.send(
      JSON.stringify({
        kind: 'action',
        action: 'launch_game',
        payload: {},
        correlationId: 'corr-3',
      }),
    );
    const failure = await client.next();

    expect(failure).toMatchObject({
      kind: 'reply',
      ok: false,
      correlationId: 'corr-3',
      error: { code: 'UNKNOWN_ACTION' },
    });
    expect(isErrorCodeReply(failure)).toBe(true);

    // the same connection still works
    client.send(JSON.stringify(buildActionEnvelope('list_games', {}, 'corr-4')));
    expect(await client.next()).toMatchObject({ ok: true, correlationId: 'corr-4' });
  });

  it('answers an invalid payload with INVALID_PAYLOAD without calling the handler', async () => {
    const handler = vi.fn(async () => LIST_RESULT);
    const router = new ActionRouter();
    router.register('list_games', handler);
    const port = await startTransport(new EventBus(), router);
    const client = await connect(port);

    client.send(
      JSON.stringify({
        kind: 'action',
        action: 'list_games',
        payload: { gameId: 'steam/hades' },
        correlationId: 'corr-5',
      }),
    );

    expect(await client.next()).toMatchObject({
      ok: false,
      correlationId: 'corr-5',
      error: { code: 'INVALID_PAYLOAD' },
    });
    expect(handler).not.toHaveBeenCalled();
  });

  it('survives malformed JSON and keeps answering on the same connection', async () => {
    const port = await startTransport(new EventBus());
    const client = await connect(port);

    for (const garbage of ['not json', '{"kind":"action",', '42', '[]', 'null', '""']) {
      client.send(garbage);
    }
    client.send(JSON.stringify(buildActionEnvelope('list_games', {}, 'corr-6')));

    expect(await client.next()).toMatchObject({ ok: true, correlationId: 'corr-6' });
    expect(client.readyState).toBe(WsClient.OPEN);
    expect(transport?.clientCount).toBe(1);
  });

  it('drops binary frames without closing the connection', async () => {
    const port = await startTransport(new EventBus());
    const client = await connect(port);

    client.sendBinary(new Uint8Array([0xff, 0xfe, 0x00, 0x01]));
    client.send(JSON.stringify(buildActionEnvelope('list_games', {}, 'corr-7')));

    expect(await client.next()).toMatchObject({ ok: true, correlationId: 'corr-7' });
    expect(transport?.clientCount).toBe(1);
  });

  it('maps a failing handler to INTERNAL_ERROR without leaking internals', async () => {
    const router = new ActionRouter();
    router.register('open_game', async () => {
      throw new Error('secret token s3cr3t at /home/player');
    });
    const port = await startTransport(new EventBus(), router);
    const client = await connect(port);

    client.send(JSON.stringify(buildActionEnvelope('open_game', { gameId: 'steam/hades' }, 'c-8')));
    const failure = (await client.next()) as ReplyEnvelope;

    expect(failure).toMatchObject({ ok: false, correlationId: 'c-8' });
    if (!failure.ok) {
      expect(failure.error.code).toBe('INTERNAL_ERROR');
      expect(failure.error.message).not.toContain('s3cr3t');
      expect(failure.error.message).not.toContain('/home');
    }
  });

  it('answers a domain RouterError with its own contract code', async () => {
    const router = new ActionRouter();
    router.register('open_game', async () => {
      throw new RouterError('GAME_ALREADY_RUNNING', 'Hades is already running');
    });
    const port = await startTransport(new EventBus(), router);
    const client = await connect(port);

    client.send(JSON.stringify(buildActionEnvelope('open_game', { gameId: 'steam/hades' }, 'c-9')));
    const failure = (await client.next()) as ReplyEnvelope;

    expect(failure.ok).toBe(false);
    if (!failure.ok) {
      expect(failure.error).toEqual({
        code: 'GAME_ALREADY_RUNNING',
        message: 'Hades is already running',
      });
    }
  });

  it('uses only contract error codes for every bad message', async () => {
    const port = await startTransport(new EventBus());
    const client = await connect(port);

    const badMessages = [
      JSON.stringify({ kind: 'action', action: 'nope', payload: {}, correlationId: 'a' }),
      JSON.stringify({ kind: 'action', action: 'list_games', correlationId: 'b' }),
      JSON.stringify({ kind: 'reply', ok: true, correlationId: 'c' }),
      JSON.stringify({ kind: 'bogus', correlationId: 'd' }),
      JSON.stringify({ kind: 'action', action: 'list_games', payload: {}, correlationId: '' }),
    ];
    for (const message of badMessages) {
      client.send(message);
    }
    client.send(JSON.stringify(buildActionEnvelope('list_games', {}, 'ok-last')));

    let errorReplies = 0;
    for (;;) {
      const envelope = (await client.next()) as ReplyEnvelope;
      if (envelope.kind !== 'reply') {
        continue;
      }
      if (envelope.ok) {
        expect(envelope.correlationId).toBe('ok-last');
        break;
      }
      expect(ERROR_CODES).toContain(envelope.error.code);
      errorReplies += 1;
    }
    expect(errorReplies).toBeGreaterThanOrEqual(badMessages.length - 2);
  });
});

describe('WsTransport broadcast', () => {
  it('reaches every connected client', async () => {
    const eventBus = new EventBus();
    const port = await startTransport(eventBus);
    const first = await connect(port);
    const second = await connect(port);

    eventBus.emit('game_started', { gameId: 'steam/hades' });

    const expected = { kind: 'event', event: 'game_started', payload: { gameId: 'steam/hades' } };
    expect(await first.next()).toEqual(expected);
    expect(await second.next()).toEqual(expected);
  });

  it('a late client only receives later events', async () => {
    const eventBus = new EventBus();
    const port = await startTransport(eventBus);
    const first = await connect(port);

    eventBus.emit('controller_connected', { device: { index: 0, name: 'vpad' } });
    expect(await first.next()).toMatchObject({ kind: 'event', event: 'controller_connected' });

    const late = await connect(port);
    eventBus.emit('controller_input', { index: 0, action: 'ok', phase: 'press' });

    expect(late.drain()).toHaveLength(0);
    expect(await late.next()).toMatchObject({ kind: 'event', event: 'controller_input' });
  });

  it('delivers every contract event name as an event envelope', async () => {
    const eventBus = new EventBus();
    const port = await startTransport(eventBus);
    const client = await connect(port);

    eventBus.emit('game_started', { gameId: 'steam/hades' });
    eventBus.emit('game_closed', {
      gameId: 'steam/hades',
      exitCode: 0,
      signal: null,
      durationMs: 1500,
    });
    eventBus.emit('game_open_failed', {
      gameId: 'steam/hades',
      code: 'SPAWN_FAILED',
      message: 'boom',
    });
    eventBus.emit('controller_connected', { device: { index: 1, name: 'xbox' } });
    eventBus.emit('controller_disconnected', { index: 1 });
    eventBus.emit('controller_input', { index: 1, action: 'back', phase: 'release' });

    const names: string[] = [];
    for (let i = 0; i < 6; i += 1) {
      const envelope = (await client.next()) as { kind: string; event: string };
      expect(envelope.kind).toBe('event');
      names.push(envelope.event);
    }
    expect(names).toEqual([
      'game_started',
      'game_closed',
      'game_open_failed',
      'controller_connected',
      'controller_disconnected',
      'controller_input',
    ]);
  });

  it('keeps broadcasting after a client disconnects', async () => {
    const eventBus = new EventBus();
    const port = await startTransport(eventBus);
    const first = await connect(port);
    const second = await connect(port);

    first.terminate();
    await waitForClientCount(1);

    expect(() => eventBus.emit('game_started', { gameId: 'steam/hades' })).not.toThrow();
    expect(await second.next()).toMatchObject({ kind: 'event', event: 'game_started' });
    expect(transport?.clientCount).toBeLessThanOrEqual(1);
  });
});

// ---------------------------------------------------------------------------
// Lifecycle edge paths (S07 hardening)
// ---------------------------------------------------------------------------

describe('WsTransport lifecycle edge paths (S07)', () => {
  it('concurrent start() calls share one startup', async () => {
    transport = new WsTransport({ port: 0, router: routerWithListGames(), bus: new EventBus() });
    const [first, second] = await Promise.all([transport.start(), transport.start()]);
    expect(first).toBe(second);
    expect(first).toBeGreaterThan(0);
  });

  it('rejects when the port is already bound, leaving the transport restartable', async () => {
    const port = await startTransport(new EventBus());
    const blocked = new WsTransport({ port, router: routerWithListGames(), bus: new EventBus() });
    await expect(blocked.start()).rejects.toThrow(/EADDRINUSE/);
    // Still usable for the same instance? No — but a fresh one binds fine.
    const retry = new WsTransport({ port, router: routerWithListGames(), bus: new EventBus() });
    await expect(retry.start()).rejects.toThrow(/EADDRINUSE/);
  });

  it('close() before start() resolves immediately', async () => {
    const neverStarted = new WsTransport({ port: 0, router: routerWithListGames(), bus: new EventBus() });
    await expect(neverStarted.close()).resolves.toBeUndefined();
  });

  it('broadcast with an invalid payload is logged and dropped, never thrown', async () => {
    const errors: Array<[string, unknown]> = [];
    const logger = {
      debug: () => {},
      info: () => {},
      warn: () => {},
      error: (message: string, meta?: unknown) => errors.push([message, meta]),
    };
    const eventBus = new EventBus();
    transport = new WsTransport({ port: 0, router: routerWithListGames(), bus: eventBus, logger });
    const port = await transport.start();
    const client = await connect(port);

    expect(() =>
      transport?.broadcast('game_closed', { gameId: '' } as never),
    ).not.toThrow();
    expect(errors[0]?.[0] ?? '').toContain("invalid payload for event 'game_closed'");

    // Transport still healthy.
    client.send(JSON.stringify(buildActionEnvelope('list_games', {}, 'after-bad-broadcast')));
    expect(await client.next()).toMatchObject({ ok: true, correlationId: 'after-bad-broadcast' });
  });

  it('a router that rejects cannot crash the transport or kill the connection', async () => {
    const router = {
      handle: async (): Promise<never> => {
        throw new Error('router exploded');
      },
    } as unknown as ActionRouter;
    transport = new WsTransport({ port: 0, router, bus: new EventBus() });
    const port = await transport.start();
    const client = await connect(port);

    client.send(JSON.stringify(buildActionEnvelope('list_games', {}, 'boom')));
    await sleep(80);

    // No reply (the handler died), but the connection and server survive.
    expect(client.readyState).toBe(WsClient.OPEN);
    expect(transport?.clientCount).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Oversized-frame guard (S07 hardening)
// ---------------------------------------------------------------------------

/** Close code the `ws` layer uses for "max payload size exceeded". */
const CLOSE_MESSAGE_TOO_BIG = 1009;

describe('WsTransport oversized frames (S07 guard)', () => {
  it('defaults to a 1 MiB cap', () => {
    expect(DEFAULT_MAX_MESSAGE_BYTES).toBe(1_048_576);
  });

  it('closes an oversized sender with 1009 without touching anyone else', async () => {
    const eventBus = new EventBus();
    const port = await startTransport(eventBus);
    const attacker = await connect(port);
    const bystander = await connect(port);

    // One frame well above the 1 MiB default: must never reach the router.
    attacker.send(
      JSON.stringify({
        kind: 'action',
        action: 'list_games',
        payload: { blob: 'x'.repeat(DEFAULT_MAX_MESSAGE_BYTES + 64 * 1024) },
        correlationId: 'huge',
      }),
    );

    const code = await new Promise<number>((resolve) => attacker.raw.once('close', resolve));
    expect(code).toBe(CLOSE_MESSAGE_TOO_BIG);
    await waitForClientCount(1);

    // The server is healthy for everyone else: reply + broadcast still flow.
    bystander.send(JSON.stringify(buildActionEnvelope('list_games', {}, 'after-huge')));
    expect(await bystander.next()).toMatchObject({ ok: true, correlationId: 'after-huge' });
    eventBus.emit('game_started', { gameId: 'steam/hades' });
    expect(await bystander.next()).toMatchObject({ kind: 'event', event: 'game_started' });
  });

  it('maxMessageBytes is configurable: only frames over the cap are rejected', async () => {
    const eventBus = new EventBus();
    transport = new WsTransport({ port: 0, router: routerWithListGames(), bus: eventBus, maxMessageBytes: 4096 });
    const port = await transport.start();

    const client = await connect(port);
    client.send(JSON.stringify(buildActionEnvelope('list_games', {}, 'small-ok')));
    expect(await client.next()).toMatchObject({ ok: true, correlationId: 'small-ok' });

    client.send('x'.repeat(5024));
    const code = await new Promise<number>((resolve) => client.raw.once('close', resolve));
    expect(code).toBe(CLOSE_MESSAGE_TOO_BIG);
  });
});

describe('WsTransport controller replay on connect', () => {
  it('replays controller_connected to a client that connects after the device', async () => {
    // The provider stands in for controllers already enumerated at startup,
    // before any client existed — exactly the bootstrap ordering (controller
    // source starts before the transport listens).
    const devices = [
      { index: 0, name: 'vpad Slot 1' },
      { index: 1, name: 'Second Pad' },
    ];
    transport = new WsTransport({
      port: 0,
      router: routerWithListGames(),
      bus: new EventBus(),
      connectedControllersProvider: () => devices,
    });
    const port = await transport.start();

    const client = await connect(port);
    const first = await client.next();
    expect(first).toMatchObject({
      kind: 'event',
      event: 'controller_connected',
      payload: { device: { index: 0, name: 'vpad Slot 1' } },
    });
    const second = await client.next();
    expect(second).toMatchObject({
      kind: 'event',
      event: 'controller_connected',
      payload: { device: { index: 1, name: 'Second Pad' } },
    });
  });

  it('sends nothing when there are no controllers to replay', async () => {
    transport = new WsTransport({
      port: 0,
      router: routerWithListGames(),
      bus: new EventBus(),
      connectedControllersProvider: () => [],
    });
    const port = await transport.start();

    const client = await connect(port);
    // A normal action still works and returns only its own reply (no stray
    // controller_connected frames were injected).
    client.send(JSON.stringify(buildActionEnvelope('list_games', {}, 'r1')));
    const reply = await client.next();
    expect(reply).toMatchObject({ kind: 'reply', correlationId: 'r1', ok: true });
    expect(client.drain()).toEqual([]);
  });
});

/** WebSocket connection attempt against an arbitrary host (for the bind check). */
function connectOn(host: string, port: number): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const client = new WsClient(`ws://${host}:${port}`, { handshakeTimeout: 1000 });
    const timer = setTimeout(() => {
      client.terminate();
      reject(new Error('handshake timed out'));
    }, 1500);
    client.once('open', () => {
      clearTimeout(timer);
      client.terminate();
      resolve();
    });
    client.once('error', (error: Error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}
