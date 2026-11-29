/**
 * BridgeService — maps WsClient replies and contract events onto store
 * updates, using a fake WsClient (no sockets involved).
 */
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildEventEnvelope, type ErrorCode } from '../../src/contracts';
import { BridgeService } from '../../src/ui/app/core/bridge.service';
import { KeyboardService } from '../../src/ui/app/core/keyboard.service';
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

  describe('gamepad gating while a game runs (B01 regression)', () => {
    const pad = (action: string): void =>
      ws.eventsSubject.next(
        buildEventEnvelope('controller_input', { index: 0, action, phase: 'press' } as never),
      );

    it('drops gamepad input while a game runs: the hidden UI cannot reach the power dialog', () => {
      // Regression: an ordinary in-game button sequence drove the launcher
      // hidden behind the fullscreen game and scheduled a real power-off.
      store.setCatalog(makeListGamesResult());
      store.setRunningGameId('steam/hades');

      pad('up'); // would focus the power button
      pad('ok'); // would open the power dialog
      pad('right'); // would focus the shutdown option
      pad('ok'); // would power off
      pad('power');
      pad('back');

      expect(store.mode()).toBe('main');
      expect(store.focus()).toMatchObject({ lane: 0, gameIndex: 0, powerFocus: false });
    });

    it('routes gamepad input while no game runs (unchanged behavior)', () => {
      store.setCatalog(makeListGamesResult());

      pad('up');

      expect(store.focus().powerFocus).toBe(true);
    });

    it('drives the close-game dialog while the game runs', () => {
      store.setRunningGameId('steam/hades');
      ws.eventsSubject.next(buildEventEnvelope('game_menu_requested', { gameId: 'steam/hades' }));
      expect(store.mode()).toBe('closing');

      pad('right');
      expect(store.focus().dialogFocus).toBe('confirm');

      pad('back'); // cancel returns to main...
      expect(store.mode()).toBe('main');

      // ...but further pad input is gated again immediately.
      pad('up');
      expect(store.focus().powerFocus).toBe(false);
    });

    it('keeps the keyboard door untouched by the gate (escape hatch)', () => {
      // The gate sits in the controller_input path only; keyboard presses are
      // routed by NavigationService straight from KeyboardService. Drive the
      // keyboard door and assert a running game does not stop it from
      // reaching the focus machine.
      store.setRunningGameId('steam/hades');
      TestBed.inject(KeyboardService).dispatch('up');
      expect(store.focus().powerFocus).toBe(true);
    });
  });

  describe('game_menu_requested (in-game quit)', () => {
    type BridgeShim = { __GL_BRIDGE?: { raise?: () => void; lower?: () => void } };
    const target = window as unknown as BridgeShim;
    let previous: BridgeShim['__GL_BRIDGE'] | undefined;

    beforeEach(() => {
      previous = target.__GL_BRIDGE;
    });
    afterEach(() => {
      if (previous === undefined) delete target.__GL_BRIDGE;
      else target.__GL_BRIDGE = previous;
    });

    it('opens the close-game dialog and raises the shell window exactly once', () => {
      const raise = vi.fn();
      target.__GL_BRIDGE = { raise };
      store.setRunningGameId('steam/hades');

      ws.eventsSubject.next(buildEventEnvelope('game_menu_requested', { gameId: 'steam/hades' }));

      expect(store.mode()).toBe('closing');
      expect(store.focus().dialogFocus).toBe('cancel');
      expect(raise).toHaveBeenCalledTimes(1);
    });

    it('opens the dialog even without a shell bridge (plain ng serve)', () => {
      delete target.__GL_BRIDGE;

      expect(() =>
        ws.eventsSubject.next(buildEventEnvelope('game_menu_requested', { gameId: 'steam/hades' })),
      ).not.toThrow();
      expect(store.mode()).toBe('closing');
    });

    it('repeated requests never stack: the dialog stays open once', () => {
      const raise = vi.fn();
      target.__GL_BRIDGE = { raise };

      ws.eventsSubject.next(buildEventEnvelope('game_menu_requested', { gameId: 'steam/hades' }));
      ws.eventsSubject.next(buildEventEnvelope('game_menu_requested', { gameId: 'steam/hades' }));

      expect(store.mode()).toBe('closing');
      expect(raise).toHaveBeenCalledTimes(2); // every press raises: never debounced away
    });

    it('a menu press while the machine is elsewhere still lands the dialog', () => {
      store.setMode('off');
      ws.eventsSubject.next(buildEventEnvelope('game_menu_requested', { gameId: 'steam/hades' }));
      expect(store.mode()).toBe('closing');
    });

    it('releases the shell pin when the dialog closes on its own (B02)', () => {
      const raise = vi.fn();
      const lower = vi.fn();
      target.__GL_BRIDGE = { raise, lower };
      store.setRunningGameId('steam/hades');

      ws.eventsSubject.next(buildEventEnvelope('game_menu_requested', { gameId: 'steam/hades' }));
      TestBed.flushEffects();
      expect(store.mode()).toBe('closing');
      expect(lower).not.toHaveBeenCalled();

      // The game exits by itself: the dialog is dismissed and the launcher
      // must stop covering the (now gone) game / never stay pinned.
      ws.eventsSubject.next(
        buildEventEnvelope('game_closed', {
          gameId: 'steam/hades',
          exitCode: 0,
          signal: null,
          durationMs: 1000,
        }),
      );
      TestBed.flushEffects();

      expect(store.mode()).toBe('main');
      expect(lower).toHaveBeenCalledTimes(1);
    });

    it('releases the shell pin when the dialog is cancelled with the pad', () => {
      const lower = vi.fn();
      target.__GL_BRIDGE = { raise: vi.fn(), lower };
      store.setRunningGameId('steam/hades');

      ws.eventsSubject.next(buildEventEnvelope('game_menu_requested', { gameId: 'steam/hades' }));
      TestBed.flushEffects();
      ws.eventsSubject.next(
        buildEventEnvelope('controller_input', { index: 0, action: 'back', phase: 'press' }),
      );
      expect(store.mode()).toBe('main');
      TestBed.flushEffects();
      expect(lower).toHaveBeenCalledTimes(1);
    });
  });

  describe('game_closed while the close-game dialog is open', () => {
    it('dismisses the dialog and keeps the closed toast', () => {
      store.setCatalog(makeListGamesResult());
      store.setRunningGameId('steam/hades');
      ws.eventsSubject.next(buildEventEnvelope('game_menu_requested', { gameId: 'steam/hades' }));
      expect(store.mode()).toBe('closing');

      ws.eventsSubject.next(
        buildEventEnvelope('game_closed', {
          gameId: 'steam/hades',
          exitCode: null,
          signal: 'SIGTERM',
          durationMs: 5000,
        }),
      );

      expect(store.mode()).toBe('main');
      expect(store.runningGameId()).toBeNull();
      expect(store.toasts().map((toast) => toast.message)).toEqual([
        'Hades was terminated by SIGTERM after 5s',
      ]);
    });

    it('leaves other modes alone (regression)', () => {
      store.setMode('power');
      ws.eventsSubject.next(
        buildEventEnvelope('game_closed', {
          gameId: 'steam/hades',
          exitCode: 0,
          signal: null,
          durationMs: 1000,
        }),
      );
      expect(store.mode()).toBe('power');
    });
  });
});
