/**
 * BridgeService — maps WsClient replies and contract events onto store
 * updates, using a fake WsClient (no sockets involved).
 */
import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { buildEventEnvelope, type ErrorCode } from '../../src/contracts';
import { BridgeService } from '../../src/ui/app/core/bridge.service';
import { LauncherStore } from '../../src/ui/app/core/launcher-store';
import { WsClientService } from '../../src/ui/app/core/ws-client.service';
import { FakeWsClient, makeController, makeListGamesResult } from './fakes';

describe('BridgeService', () => {
  let ws: FakeWsClient;
  let bridge: BridgeService;
  let store: LauncherStore;

  beforeEach(() => {
    ws = new FakeWsClient();
    TestBed.configureTestingModule({
      providers: [{ provide: WsClientService, useValue: ws }],
    });
    store = TestBed.inject(LauncherStore);
    bridge = TestBed.inject(BridgeService);
  });

  it('loadGames connects and requests list_games exactly once', () => {
    bridge.loadGames();
    bridge.loadGames();

    expect(ws.connectCalls).toBe(1);
    expect(ws.requestCalls).toEqual([{ action: 'list_games', payload: {} }]);
  });

  it('stores a list_games result and clears loading', async () => {
    const result = makeListGamesResult();
    ws.requestHandler = async () => result;

    await bridge.refreshGames();

    expect(store.loading()).toBe(false);
    expect(store.platforms()).toEqual(result.platforms);
    expect(store.games().map((game) => game.id)).toEqual(['steam/hades', 'ps2/ds']);
    expect(store.runningGameId()).toBeNull();
  });

  it('pushes an error toast when list_games fails', async () => {
    ws.requestHandler = async () => {
      throw new Error('socket is not open');
    };

    await bridge.refreshGames();

    expect(store.loading()).toBe(false);
    expect(store.toasts()).toHaveLength(1);
    expect(store.toasts()[0]).toMatchObject({ kind: 'error', message: 'socket is not open' });
  });

  it('game_started sets the running game', () => {
    ws.eventsSubject.next(buildEventEnvelope('game_started', { gameId: 'steam/hades' }));
    expect(store.runningGameId()).toBe('steam/hades');
  });

  it('game_started leaves launching but never overrides power/off modes (regression)', () => {
    // U07 regression: an unconditional setMode('main') here silently
    // dismissed the power dialog / woke the off screen when a slow game
    // finally started while the user was in another mode.
    store.setMode('power');
    ws.eventsSubject.next(buildEventEnvelope('game_started', { gameId: 'steam/hades' }));
    expect(store.mode()).toBe('power'); // the dialog survives the broadcast
    expect(store.runningGameId()).toBe('steam/hades');

    store.setMode('off');
    ws.eventsSubject.next(buildEventEnvelope('game_started', { gameId: 'steam/hades' }));
    expect(store.mode()).toBe('off'); // the off screen is not woken by events

    store.setMode('launching');
    ws.eventsSubject.next(buildEventEnvelope('game_started', { gameId: 'steam/hades' }));
    expect(store.mode()).toBe('main'); // the launch overlay still closes
  });

  it('game_closed clears the running game', () => {
    store.setRunningGameId('steam/hades');
    ws.eventsSubject.next(
      buildEventEnvelope('game_closed', {
        gameId: 'steam/hades',
        exitCode: 0,
        signal: null,
        durationMs: 1234,
      }),
    );
    expect(store.runningGameId()).toBeNull();
  });

  it('game_open_failed clears the running game and pushes an error toast', () => {
    store.setRunningGameId('steam/hades');
    ws.eventsSubject.next(
      buildEventEnvelope('game_open_failed', {
        gameId: 'steam/hades',
        code: 'SPAWN_FAILED' as ErrorCode,
        message: 'binary not found',
      }),
    );
    expect(store.runningGameId()).toBeNull();
    expect(store.toasts().map((toast) => toast.message)).toEqual(['binary not found']);
    expect(store.toasts()[0]!.kind).toBe('error');
  });

  it('controller connect/disconnect updates the controller list', () => {
    ws.eventsSubject.next(
      buildEventEnvelope('controller_connected', { device: makeController(1, 'Xbox Pad') }),
    );
    ws.eventsSubject.next(
      buildEventEnvelope('controller_connected', { device: makeController(0, 'PS5 Pad') }),
    );
    expect(store.controllers().map((c) => c.index)).toEqual([0, 1]);

    ws.eventsSubject.next(buildEventEnvelope('controller_disconnected', { index: 1 }));
    expect(store.controllers().map((c) => c.index)).toEqual([0]);
  });

  it('controller_input lands in the store', () => {
    ws.eventsSubject.next(
      buildEventEnvelope('controller_input', { index: 0, action: 'right', phase: 'press' }),
    );
    expect(store.lastControllerInput()).toEqual({ index: 0, action: 'right', phase: 'press' });
  });
});
