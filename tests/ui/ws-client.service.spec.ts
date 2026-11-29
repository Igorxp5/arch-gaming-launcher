/**
 * WsClientService — request/reply correlation, event stream, malformed-frame
 * safety and reconnect backoff, all against the FakeSocket (no real WS).
 */
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildErrorReply,
  buildEventEnvelope,
  buildSuccessReply,
  type EventEnvelope,
} from '../../src/contracts';
import {
  SOCKET_FACTORY,
  SOCKET_URL,
  ReplyError,
  WsClientService,
  type ServerEvent,
} from '../../src/ui/app/core/ws-client.service';
import { FakeSocket, FakeSocketFactory, makeListGamesResult } from './fakes';

describe('WsClientService', () => {
  let factory: FakeSocketFactory;
  let service: WsClientService;
  let socket: FakeSocket;

  beforeEach(() => {
    factory = new FakeSocketFactory();
    TestBed.configureTestingModule({
      providers: [
        { provide: SOCKET_FACTORY, useValue: factory.create },
        { provide: SOCKET_URL, useValue: 'ws://127.0.0.1:9999' },
      ],
    });
    service = TestBed.inject(WsClientService);
    service.connect();
    socket = factory.sockets[0]!;
    socket.simulateOpen();
  });

  afterEach(() => {
    service.disconnect();
    vi.useRealTimers();
  });

  it('connects to the injected url', () => {
    expect(factory.urls).toEqual(['ws://127.0.0.1:9999']);
    expect(service.connected()).toBe(true);
  });

  it('resolves a request with the result of the matching ok reply (correlation id)', async () => {
    const result = makeListGamesResult();
    const promise = service.request('list_games', {});

    const { correlationId } = socket.lastAction();
    socket.simulateMessage(buildSuccessReply(correlationId, 'list_games', result));

    await expect(promise).resolves.toEqual(result);
  });

  it('ignores replies with a non-matching correlation id', async () => {
    const result = makeListGamesResult();
    const promise = service.request('list_games', {});
    const { correlationId } = socket.lastAction();

    socket.simulateMessage(buildSuccessReply('other-id', 'list_games', result));
    socket.simulateMessage(buildSuccessReply(correlationId, 'list_games', result));

    await expect(promise).resolves.toEqual(result);
  });

  it('rejects with the wire error code on an error reply', async () => {
    const promise = service.request('open_game', { gameId: 'steam/hades' });
    const { correlationId } = socket.lastAction();

    socket.simulateMessage(buildErrorReply(correlationId, 'GAME_ALREADY_RUNNING', 'busy'));

    await expect(promise).rejects.toBeInstanceOf(ReplyError);
    await expect(promise).rejects.toMatchObject({
      code: 'GAME_ALREADY_RUNNING',
      message: 'busy',
    });
  });

  it('rejects when the ok reply result fails the action schema', async () => {
    const promise = service.request('list_games', {});
    const { correlationId } = socket.lastAction();

    // Built by hand: `buildSuccessReply` would (rightly) throw on a bad result.
    socket.simulateRawMessage(
      JSON.stringify({ kind: 'reply', ok: true, correlationId, result: { bogus: true } }),
    );

    await expect(promise).rejects.toBeInstanceOf(ReplyError);
  });

  it('queues requests made before open and flushes them on open', async () => {
    service.disconnect();
    service.connect();
    const fresh = factory.sockets[factory.sockets.length - 1]!;

    const promise = service.request('shutdown', { confirm: true });
    expect(fresh.sent).toHaveLength(0);

    fresh.simulateOpen();
    expect(fresh.sent).toHaveLength(1);

    const { correlationId } = fresh.lastAction();
    fresh.simulateMessage(buildSuccessReply(correlationId, 'shutdown', {}));
    await expect(promise).resolves.toEqual({});
  });

  it('rejects pending requests when the connection is lost', async () => {
    const promise = service.request('list_games', {});
    socket.simulateClose();
    await expect(promise).rejects.toBeInstanceOf(ReplyError);
  });

  it('dispatches parsed contract events to the event stream', () => {
    const received: ServerEvent[] = [];
    service.events$.subscribe((event) => received.push(event));

    socket.simulateMessage(buildEventEnvelope('game_started', { gameId: 'steam/hades' }));
    socket.simulateMessage(
      buildEventEnvelope('controller_connected', { device: { index: 0, name: 'Pad' } }),
    );

    expect(received.map((event) => event.event)).toEqual([
      'game_started',
      'controller_connected',
    ]);
    expect(received[1]!.payload).toEqual({ device: { index: 0, name: 'Pad' } });
    expect(service.lastEvent()?.event).toBe('controller_connected');
  });

  it('never crashes on malformed frames and emits nothing for them', () => {
    const received: EventEnvelope[] = [];
    service.events$.subscribe((event) => received.push(event));

    socket.simulateRawMessage('not json at all');
    socket.simulateRawMessage('[1,2,3]');
    socket.simulateMessage({ kind: 'bogus' });
    socket.simulateMessage({ kind: 'event', event: 'not_an_event', payload: {} });
    socket.simulateMessage({ kind: 'event', event: 'game_started', payload: { nope: 1 } });

    expect(received).toEqual([]);
    expect(service.connected()).toBe(true);
  });

  it('reconnects with exponential backoff after an unexpected close', () => {
    vi.useFakeTimers();
    factory.sockets.length = 0;

    socket.simulateClose();

    vi.advanceTimersByTime(249);
    expect(factory.sockets).toHaveLength(0);
    vi.advanceTimersByTime(1);
    expect(factory.sockets).toHaveLength(1);

    const second = factory.sockets[0]!;
    second.simulateClose(); // backoff doubles: 500ms
    vi.advanceTimersByTime(499);
    expect(factory.sockets).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(factory.sockets).toHaveLength(2);
  });

  it('resets the backoff after a successful open', () => {
    vi.useFakeTimers();
    socket.simulateClose();
    vi.advanceTimersByTime(250);
    const second = factory.sockets[1]!;
    second.simulateOpen(); // resets backoff to 250ms
    second.simulateClose();
    vi.advanceTimersByTime(250);
    expect(factory.sockets).toHaveLength(3);
  });

  it('does not reconnect after an explicit disconnect', () => {
    vi.useFakeTimers();
    service.disconnect();
    socket.simulateClose();
    vi.advanceTimersByTime(60_000);
    expect(factory.sockets).toHaveLength(1);
  });
});
