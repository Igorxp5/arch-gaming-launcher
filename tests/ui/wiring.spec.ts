/**
 * U06 wiring — the full request/event loop between the focus machine, the
 * composition services (`BridgeService` + `EffectsService`) and the wire
 * protocol, driven entirely by fakes:
 *
 * - a REAL `WsClientService` over `FakeSocket`s (SOCKET_FACTORY seam) for
 *   the integration scenarios (boot, open game, shutdown, reconnect), and
 * - `FakeWsClient` (a transport stand-in) for the event-routing scenarios.
 *
 * No real WebSocket is ever opened.
 */
import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  buildErrorReply,
  buildEventEnvelope,
  buildSuccessReply,
  type ActionName,
  type ListGamesResult,
} from '../../src/contracts';
import { BridgeService } from '../../src/ui/app/core/bridge.service';
import { EffectsService } from '../../src/ui/app/core/effects.service';
import { LauncherStore } from '../../src/ui/app/core/launcher-store';
import { NavigationService } from '../../src/ui/app/core/navigation.service';
import { SOCKET_FACTORY, WsClientService } from '../../src/ui/app/core/ws-client.service';
import {
  FakeSocket,
  FakeSocketFactory,
  FakeWsClient,
  makeController,
  makeGame,
  makeListGamesResult,
} from './fakes';

/** Let pending promise chains (and queued microtasks) settle. */
async function flush(): Promise<void> {
  for (let i = 0; i < 3; i++) await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

interface SentAction {
  action: ActionName;
  payload: unknown;
  correlationId: string;
}

function sentActions(socket: FakeSocket): SentAction[] {
  return socket.sent.map((raw) => {
    const envelope = JSON.parse(raw) as Record<string, unknown>;
    return {
      action: envelope['action'] as ActionName,
      payload: envelope['payload'],
      correlationId: envelope['correlationId'] as string,
    };
  });
}

function actionsOf(socket: FakeSocket, action: ActionName): SentAction[] {
  return sentActions(socket).filter((sent) => sent.action === action);
}

/** Reply `ok` to the most recent request of `action`. */
function replyOk(socket: FakeSocket, action: ActionName, result: unknown): void {
  const last = actionsOf(socket, action).at(-1)!;
  socket.simulateMessage(buildSuccessReply(last.correlationId, action as never, result as never));
}

function replyError(socket: FakeSocket, action: ActionName, code: string, message: string): void {
  const last = actionsOf(socket, action).at(-1)!;
  socket.simulateMessage(buildErrorReply(last.correlationId, code as never, message));
}

// ---------------------------------------------------------------------------
// Full integration loop: real WsClientService over FakeSocket
// ---------------------------------------------------------------------------

describe('UI-to-server wiring (real WsClient over FakeSocket)', () => {
  let factory: FakeSocketFactory;
  let store: LauncherStore;
  let bridge: BridgeService;
  let navigation: NavigationService;

  beforeEach(() => {
    factory = new FakeSocketFactory();
    TestBed.configureTestingModule({
      providers: [{ provide: SOCKET_FACTORY, useValue: factory.create }],
    });
    store = TestBed.inject(LauncherStore);
    bridge = TestBed.inject(BridgeService);
    // EffectsService subscribes to the machine here: instantiating it in
    // beforeEach guarantees every emitted effect is executed.
    TestBed.inject(EffectsService);
    navigation = TestBed.inject(NavigationService);
    // Run the bridge's connection watcher once (while disconnected) so it
    // registers its `connected()` dependency before sockets flip.
    TestBed.flushEffects();
  });

  /** Boot: connect, answer the boot `list_games`, settle. */
  async function boot(): Promise<FakeSocket> {
    bridge.loadGames();
    const socket = factory.sockets[0]!;
    socket.simulateOpen();
    replyOk(socket, 'list_games', makeListGamesResult());
    await flush();
    TestBed.flushEffects();
    return socket;
  }

  // --- boot ------------------------------------------------------------------

  it('connects once and requests list_games exactly once on boot', async () => {
    bridge.loadGames();
    bridge.loadGames(); // once-guard
    const socket = factory.sockets[0]!;
    socket.simulateOpen();
    replyOk(socket, 'list_games', makeListGamesResult());
    await flush();

    expect(factory.sockets).toHaveLength(1);
    expect(actionsOf(socket, 'list_games')).toHaveLength(1);
    expect(store.loading()).toBe(false);
    expect(store.games().map((game) => game.id)).toEqual(['steam/hades', 'ps2/ds']);
  });

  // --- open game: success path -------------------------------------------------

  it('opens a game with exactly one open_game and reacts to game_started', async () => {
    const socket = await boot();

    navigation.handleAction('ok'); // machine → launching + openGame effect
    expect(store.mode()).toBe('launching');
    expect(actionsOf(socket, 'open_game')).toHaveLength(1);
    expect(actionsOf(socket, 'open_game')[0]!.payload).toEqual({ gameId: 'steam/hades' });

    navigation.handleAction('ok'); // repeated `ok` in launching: still one action
    expect(actionsOf(socket, 'open_game')).toHaveLength(1);

    replyOk(socket, 'open_game', { gameId: 'steam/hades' });
    await flush();
    // The success reply alone changes nothing — the server follows with events.
    expect(store.mode()).toBe('launching');
    expect(store.runningGameId()).toBeNull();

    socket.simulateMessage(buildEventEnvelope('game_started', { gameId: 'steam/hades' }));
    expect(store.runningGameId()).toBe('steam/hades');
    expect(store.mode()).toBe('main'); // launching overlay closed
    expect(store.toasts().at(-1)).toMatchObject({ kind: 'info', message: 'Hades started' });
  });

  // --- open game: failure paths ------------------------------------------------

  it('surfaces an open_game reply error as a toast and closes the overlay', async () => {
    const socket = await boot();

    navigation.handleAction('ok');
    replyError(socket, 'open_game', 'SPAWN_FAILED', 'binary not found');
    await flush();

    // Effect-result(false) path: the machine auto-dismisses the overlay.
    expect(store.mode()).toBe('main');
    expect(store.toasts()).toEqual([
      { id: expect.any(String), kind: 'error', message: 'binary not found' },
    ]);
  });

  it('closes the overlay on a late game_open_failed event', async () => {
    const socket = await boot();

    navigation.handleAction('ok');
    replyOk(socket, 'open_game', { gameId: 'steam/hades' }); // acknowledged…
    await flush();
    expect(store.mode()).toBe('launching');

    // …but the spawn fails later: the event is the composition fallback.
    socket.simulateMessage(
      buildEventEnvelope('game_open_failed', {
        gameId: 'steam/hades',
        code: 'SPAWN_FAILED',
        message: 'binary not found',
      }),
    );
    expect(store.mode()).toBe('main');
    expect(store.runningGameId()).toBeNull();
    expect(store.toasts().at(-1)).toMatchObject({ kind: 'error', message: 'binary not found' });
  });

  it('sends no action when openGame has no focused game', async () => {
    bridge.loadGames();
    const socket = factory.sockets[0]!;
    socket.simulateOpen();
    replyOk(socket, 'list_games', { platforms: [], runningGameId: null });
    await flush();

    navigation.handleAction('ok'); // empty catalog → unresolvable focus
    await flush();

    expect(actionsOf(socket, 'open_game')).toHaveLength(0);
    expect(store.mode()).toBe('main'); // reportEffectResult(false) closed it
  });

  // --- game closed -------------------------------------------------------------

  it('game_closed clears the running state and toasts the exit info', async () => {
    const socket = await boot();
    socket.simulateMessage(buildEventEnvelope('game_started', { gameId: 'steam/hades' }));

    socket.simulateMessage(
      buildEventEnvelope('game_closed', {
        gameId: 'steam/hades',
        exitCode: 0,
        signal: null,
        durationMs: 83_000,
      }),
    );
    expect(store.runningGameId()).toBeNull();
    expect(store.toasts().at(-1)).toMatchObject({ kind: 'info', message: 'Hades closed after 1m 23s' });
  });

  it('game_closed toasts an error for non-zero exits and signals', async () => {
    const socket = bootSync();
    await flush(); // let the list_games reply populate titles for the toast
    socket.simulateMessage(
      buildEventEnvelope('game_closed', {
        gameId: 'steam/hades',
        exitCode: 3,
        signal: null,
        durationMs: 5_000,
      }),
    );
    expect(store.runningGameId()).toBeNull();
    expect(store.toasts().at(-1)).toMatchObject({
      kind: 'error',
      message: 'Hades exited with code 3 after 5s',
    });

    socket.simulateMessage(
      buildEventEnvelope('game_closed', {
        gameId: 'ps2/ds',
        exitCode: null,
        signal: 'SIGTERM',
        durationMs: 1_500,
      }),
    );
    expect(store.toasts().at(-1)).toMatchObject({
      kind: 'error',
      message: 'Dark Souls was terminated by SIGTERM after 2s',
    });
  });

  /** Boot without awaiting (event-only scenarios don't need the reply chain). */
  function bootSync(): FakeSocket {
    bridge.loadGames();
    const socket = factory.sockets[0]!;
    socket.simulateOpen();
    replyOk(socket, 'list_games', makeListGamesResult());
    return socket;
  }

  // --- shutdown -----------------------------------------------------------------

  it('confirmed shutdown sends exactly one shutdown {confirm: true} and stays off', async () => {
    const socket = await boot();

    navigation.handleAction('power'); // main → power dialog (cancel focused)
    navigation.handleAction('right'); // focus confirm
    navigation.handleAction('ok'); // confirm → requestShutdown + screenOff
    expect(store.mode()).toBe('off');

    const shutdowns = actionsOf(socket, 'shutdown');
    expect(shutdowns).toHaveLength(1);
    expect(shutdowns[0]!.payload).toEqual({ confirm: true });

    replyOk(socket, 'shutdown', {});
    await flush();
    expect(store.mode()).toBe('off'); // success is a no-op
    expect(store.toasts()).toEqual([]);
  });

  it('a shutdown reply error toasts without leaving the off screen', async () => {
    const socket = await boot();

    navigation.handleAction('power');
    navigation.handleAction('right');
    navigation.handleAction('ok');
    replyError(socket, 'shutdown', 'INTERNAL_ERROR', 'power off failed');
    await flush();

    expect(store.mode()).toBe('off');
    expect(store.toasts().at(-1)).toMatchObject({ kind: 'error', message: 'power off failed' });
  });

  // --- close_game (in-game quit) --------------------------------------------------

  it('confirming the close-game dialog sends exactly one close_game {confirm: true}', async () => {
    const socket = await boot();

    navigation.requestGameMenu(); // server asked: dialog opens, cancel focused
    expect(store.mode()).toBe('closing');
    expect(store.focus().dialogFocus).toBe('cancel');

    navigation.handleAction('right'); // focus "Close Game"
    navigation.handleAction('ok'); // confirm → closeGame effect
    expect(store.mode()).toBe('main');

    const closes = actionsOf(socket, 'close_game');
    expect(closes).toHaveLength(1);
    expect(closes[0]!.payload).toEqual({ confirm: true });
  });

  it('cancelling the dialog sends nothing at all', async () => {
    const socket = await boot();

    navigation.requestGameMenu();
    navigation.handleAction('back');

    expect(store.mode()).toBe('main');
    expect(actionsOf(socket, 'close_game')).toHaveLength(0);
  });

  it('the game_closed event after the request is the real teardown (one toast, no dialog)', async () => {
    const socket = await boot();
    socket.simulateMessage(buildEventEnvelope('game_started', { gameId: 'steam/hades' }));

    navigation.requestGameMenu();
    navigation.handleAction('right');
    navigation.handleAction('ok');
    replyOk(socket, 'close_game', { gameId: 'steam/hades' });
    socket.simulateMessage(
      buildEventEnvelope('game_closed', {
        gameId: 'steam/hades',
        exitCode: null,
        signal: 'SIGTERM',
        durationMs: 4200,
      }),
    );
    await flush();

    expect(store.mode()).toBe('main');
    expect(store.runningGameId()).toBeNull();
    expect(store.toasts().at(-1)).toMatchObject({ kind: 'info', message: 'Hades closed after 4s' });
    expect(store.closeRequestedGameId()).toBeNull(); // the intent is consumed
  });

  it('a close_game reply error surfaces as a toast (the game is still running)', async () => {
    const socket = await boot();

    navigation.requestGameMenu();
    navigation.handleAction('right');
    navigation.handleAction('ok');
    replyError(socket, 'close_game', 'GAME_NOT_RUNNING', 'No game is running');
    await flush();

    expect(store.mode()).toBe('main');
    expect(store.toasts().at(-1)).toMatchObject({ kind: 'error', message: 'No game is running' });
  });

  it('a Menu press routes through the machine, not the wire: no action is sent', async () => {
    const socket = await boot();

    socket.simulateMessage(
      buildEventEnvelope('controller_input', { index: 0, action: 'menu', phase: 'press' }),
    );
    await flush();

    // The raw action alone changes nothing; only game_menu_requested opens it.
    expect(store.mode()).toBe('main');
    expect(store.lastControllerInput()).toMatchObject({ action: 'menu', phase: 'press' });
    expect(actionsOf(socket, 'close_game')).toHaveLength(0);

    socket.simulateMessage(buildEventEnvelope('game_menu_requested', { gameId: 'steam/hades' }));
    expect(store.mode()).toBe('closing');
  });

  it('back on the launch overlay sends no action (closeLaunchOverlay is UI-side)', async () => {
    const socket = await boot();

    navigation.handleAction('ok'); // launching + open_game (left unanswered)
    navigation.handleAction('back'); // closeLaunchOverlay effect: no wire action
    expect(store.mode()).toBe('main');
    expect(sentActions(socket).map((sent) => sent.action)).toEqual(['list_games', 'open_game']);
  });

  // --- malformed frames -----------------------------------------------------------

  it('drops malformed server frames without crashing or toasting', async () => {
    const socket = await boot();

    socket.simulateRawMessage('}{ not json');
    socket.simulateMessage({ kind: 'event', event: 'exploded' }); // unknown event
    socket.simulateMessage({ kind: 'reply', ok: true, correlationId: 'unknown-id', result: {} });
    await flush();

    expect(store.platforms()).toHaveLength(2); // state untouched
    expect(store.toasts()).toEqual([]);
  });

  // --- reconnect -------------------------------------------------------------------

  it('refreshes the catalog exactly once after a reconnect', async () => {
    const socket = await boot();
    expect(actionsOf(socket, 'list_games')).toHaveLength(1);

    socket.simulateClose(); // transport drops → connected() false
    await new Promise<void>((resolve) => setTimeout(resolve, 300)); // backoff is 250 ms
    expect(factory.sockets).toHaveLength(2); // the client reconnected

    factory.sockets[1]!.simulateOpen(); // connected() false→true after an initial true
    TestBed.flushEffects(); // run the bridge's connection watcher
    await flush();

    expect(actionsOf(factory.sockets[1]!, 'list_games')).toHaveLength(1);
    expect(actionsOf(socket, 'list_games')).toHaveLength(1); // not re-sent on the old socket
    expect(store.toasts()).toEqual([]); // no spurious error toast
  });

  it('does not refresh again while the reconnected socket stays up', async () => {
    const socket = await boot();
    socket.simulateClose();
    await new Promise<void>((resolve) => setTimeout(resolve, 300));
    const reopened = factory.sockets[1]!;
    reopened.simulateOpen();
    TestBed.flushEffects();
    await flush();
    const refreshes = actionsOf(reopened, 'list_games').length;

    await flush();
    TestBed.flushEffects();
    expect(actionsOf(reopened, 'list_games')).toHaveLength(refreshes); // still once
  });
});

// ---------------------------------------------------------------------------
// Event routing: FakeWsClient (controller parity, toast plumbing)
// ---------------------------------------------------------------------------

const KEY_FOR_ACTION: Record<string, string> = {
  left: 'ArrowLeft',
  right: 'ArrowRight',
  up: 'ArrowUp',
  down: 'ArrowDown',
};

function press(key: string): void {
  window.dispatchEvent(new KeyboardEvent('keydown', { key, cancelable: true }));
}

/** Catalog with a 2-game lane so intra-lane navigation is observable. */
function makePadCatalog(): ListGamesResult {
  return {
    platforms: [
      {
        id: 'steam',
        title: 'Steam',
        games: [makeGame('steam/hades', 'Hades'), makeGame('steam/celeste', 'Celeste')],
      },
      { id: 'ps2', title: 'PS2', games: [makeGame('ps2/ds', 'Dark Souls')] },
    ],
    runningGameId: null,
  };
}

// The same nav sequence through both input paths (lanes [2, 1]):
const NAV_SEQUENCE = ['right', 'down', 'down', 'up', 'left'] as const;
const NAV_EXPECTED = [
  { lane: 0, gameIndex: 1 }, // right within lane 0
  { lane: 1, gameIndex: 0 }, // down into ps2 (clamped)
  { lane: 1, gameIndex: 0 }, // down from the last lane: no wrap
  { lane: 0, gameIndex: 0 }, // up back into steam (index kept/clamped)
  { lane: 0, gameIndex: 0 }, // left at the first card: no wrap
];

describe('UI-to-server wiring (event routing, FakeWsClient)', () => {
  let ws: FakeWsClient;
  let store: LauncherStore;
  let navigation: NavigationService;

  beforeEach(async () => {
    ws = new FakeWsClient();
    ws.requestHandler = async () => makePadCatalog();
    TestBed.configureTestingModule({
      providers: [{ provide: WsClientService, useValue: ws }],
    });
    store = TestBed.inject(LauncherStore);
    const bridge = TestBed.inject(BridgeService);
    TestBed.inject(EffectsService);
    navigation = TestBed.inject(NavigationService);
    bridge.loadGames();
    await flush(); // catalog lands: steam[2 games] + ps2[1 game]
  });

  const focusSnap = () => {
    const { lane, gameIndex } = store.focus();
    return { lane, gameIndex };
  };

  /** Same nav sequence as the keyboard test, driven by controller events. */
  function padInput(action: string, phase: 'press' | 'repeat' | 'release' = 'press'): void {
    ws.eventsSubject.next(
      buildEventEnvelope('controller_input', { index: 0, action, phase } as never),
    );
  }

  it('keyboard input drives the expected focus transitions', () => {
    const keyboardPath = NAV_SEQUENCE.map((action) => {
      press(KEY_FOR_ACTION[action]!);
      return focusSnap();
    });
    expect(keyboardPath).toEqual(NAV_EXPECTED);
  });

  it('controller presses drive the SAME focus transitions as the keyboard', () => {
    const controllerPath = NAV_SEQUENCE.map((action) => {
      padInput(action);
      return focusSnap();
    });
    expect(controllerPath).toEqual(NAV_EXPECTED);
  });

  it('ignores release phases and navigates on repeats', () => {
    padInput('right', 'press');
    expect(focusSnap()).toEqual({ lane: 0, gameIndex: 1 });

    padInput('left', 'release'); // release must not navigate
    expect(focusSnap()).toEqual({ lane: 0, gameIndex: 1 });

    padInput('left', 'repeat'); // held-button repeats DO navigate
    expect(focusSnap()).toEqual({ lane: 0, gameIndex: 0 });

    expect(store.lastControllerInput()).toEqual({ index: 0, action: 'left', phase: 'repeat' });
  });

  it('controller connect/disconnect updates the footer and toasts on connect', () => {
    ws.eventsSubject.next(
      buildEventEnvelope('controller_connected', { device: makeController(0, 'Xbox Pad') }),
    );
    expect(store.controllers().map((c) => c.name)).toEqual(['Xbox Pad']);
    expect(store.toasts().at(-1)).toMatchObject({
      kind: 'info',
      message: 'Controller connected: Xbox Pad',
    });

    ws.eventsSubject.next(buildEventEnvelope('controller_disconnected', { index: 0 }));
    expect(store.controllers()).toEqual([]);
    expect(store.toasts()).toHaveLength(1); // disconnect stays quiet
  });

  it('a game_open_failed while in main mode only clears state and toasts', () => {
    ws.eventsSubject.next(
      buildEventEnvelope('game_open_failed', {
        gameId: 'steam/hades',
        code: 'GAME_ALREADY_RUNNING',
        message: 'another game is running',
      }),
    );
    expect(store.mode()).toBe('main');
    expect(store.runningGameId()).toBeNull();
    expect(store.toasts().at(-1)).toMatchObject({
      kind: 'error',
      message: 'another game is running',
    });
  });
});

// ---------------------------------------------------------------------------
// EffectsService unit behaviour
// ---------------------------------------------------------------------------

describe('EffectsService', () => {
  let ws: FakeWsClient;
  let store: LauncherStore;
  let navigation: NavigationService;

  beforeEach(() => {
    ws = new FakeWsClient();
    TestBed.configureTestingModule({
      providers: [{ provide: WsClientService, useValue: ws }],
    });
    store = TestBed.inject(LauncherStore);
    TestBed.inject(EffectsService);
    navigation = TestBed.inject(NavigationService);
  });

  it('never rejects unhandledly when a request fails (error reply → toast)', async () => {
    store.setCatalog(makeListGamesResult());
    ws.requestHandler = async (action) => {
      throw new Error(`${action} refused`);
    };

    navigation.handleAction('ok'); // openGame effect → failing request
    await flush();

    expect(store.toasts()).toEqual([
      { id: expect.any(String), kind: 'error', message: 'open_game refused' },
    ]);
    expect(store.mode()).toBe('main');
  });

  it('resolves the open target from the store focus, not from clicks', async () => {
    store.setCatalog(makeListGamesResult());
    ws.requestHandler = () => new Promise(() => {}); // never settles

    navigation.handleAction('down'); // machine moves focus into the ps2 lane
    navigation.handleAction('ok');
    await flush();

    expect(ws.requestCalls).toEqual([{ action: 'open_game', payload: { gameId: 'ps2/ds' } }]);
  });

  it('does not open while the power button is focused', async () => {
    store.setCatalog(makeListGamesResult());
    ws.requestHandler = () => new Promise(() => {}); // never settles

    navigation.handleAction('up'); // lane 0 up → power button focused
    navigation.handleAction('ok'); // opens the power dialog, not a game
    await flush();

    expect(ws.requestCalls).toEqual([]);
    expect(store.mode()).toBe('power');
  });
});
