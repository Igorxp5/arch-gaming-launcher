/**
 * U07 — UI interaction suite (jsdom).
 *
 * End-to-end-in-jsdom coverage driving the REAL `AppComponent` (composition
 * root: store + WsClient + Bridge + Navigation + Keyboard + Effects). The
 * ONLY overridden providers are the transport seam (`SOCKET_FACTORY` /
 * `SOCKET_URL`), the clock (`CLOCK_SOURCE`) and the toast timer
 * (`TOAST_TIMER`) — everything else is production wiring:
 *
 * - a REAL `WsClientService` runs over `FakeSocket`s (no real WebSocket,
 *   spawn or shutdown anywhere in this suite);
 * - keyboard input arrives as real `keydown` events on `window`;
 * - gamepad input arrives as real `controller_input` server events;
 * - server replies/events are simulated on the fake socket.
 *
 * Covered flows: boot, focus movement, launch (success/already-running/
 * spawn-failed/open-failed-event), game_closed variants, power dialog and
 * off screen, controller parity, toasts, reconnect, server events landing in
 * every mode, and the back/cancel regression guards.
 */
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  buildErrorReply,
  buildEventEnvelope,
  buildSuccessReply,
  type ActionName,
  type ControllerAction,
  type ControllerPhase,
  type ListGamesResult,
} from '../../src/contracts';
import { AppComponent } from '../../src/ui/app/app.component';
import { CLOCK_SOURCE, type ClockSource } from '../../src/ui/app/components/header.component';
import { TOAST_TIMER } from '../../src/ui/app/components/toast.component';
import { LauncherStore } from '../../src/ui/app/core/launcher-store';
import { SOCKET_FACTORY, SOCKET_URL, WsClientService } from '../../src/ui/app/core/ws-client.service';
import {
  FakeSocket,
  FakeSocketFactory,
  FakeToastTimer,
  makeController,
  makeGame,
} from './fakes';

// --- helpers -----------------------------------------------------------------

const TEST_WS_URL = 'ws://127.0.0.1:45645';

/** Deterministic clock source: nothing ticks until a test calls `tick()`. */
class FakeClock implements ClockSource {
  private readonly listeners = new Set<() => void>();
  private time: Date;

  constructor(start: Date) {
    this.time = start;
  }

  now(): Date {
    return this.time;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Advance one minute and notify every listener (the per-second tick). */
  tick(): void {
    this.time = new Date(this.time.getTime() + 60_000);
    for (const listener of [...this.listeners]) listener();
  }
}

/** Catalog: a 3-card lane and a 2-card lane so bounds + clamping are visible. */
function makeCatalog(): ListGamesResult {
  return {
    platforms: [
      {
        id: 'steam',
        title: 'Steam',
        games: [
          makeGame('steam/hades', 'Hades'),
          makeGame('steam/celeste', 'Celeste'),
          makeGame('steam/deadcells', 'Dead Cells'),
        ],
      },
      { id: 'ps2', title: 'PS2', games: [makeGame('ps2/gow', 'God of War II'), makeGame('ps2/ok', 'Okami')] },
    ],
    runningGameId: null,
  };
}

function press(key: string): void {
  window.dispatchEvent(new KeyboardEvent('keydown', { key, cancelable: true }));
}

const KEY_FOR_ACTION: Record<ControllerAction, string> = {
  left: 'ArrowLeft',
  right: 'ArrowRight',
  up: 'ArrowUp',
  down: 'ArrowDown',
  ok: 'Enter',
  back: 'Escape',
  power: 'p',
  // Compile-only entry (C1): the keyboard shortcut for `menu` arrives with U11.
  menu: 'm',
};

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

function replyOk(socket: FakeSocket, action: ActionName, result: unknown): void {
  const last = actionsOf(socket, action).at(-1)!;
  socket.simulateMessage(buildSuccessReply(last.correlationId, action as never, result as never));
}

function replyError(socket: FakeSocket, action: ActionName, code: string, message: string): void {
  const last = actionsOf(socket, action).at(-1)!;
  socket.simulateMessage(buildErrorReply(last.correlationId, code as never, message));
}

// --- harness -----------------------------------------------------------------

let factory: FakeSocketFactory;
let toastTimer: FakeToastTimer;
let clock: FakeClock;
let fixture: ComponentFixture<AppComponent>;
let store: LauncherStore;

beforeEach(() => {
  factory = new FakeSocketFactory();
  toastTimer = new FakeToastTimer();
  clock = new FakeClock(new Date('2026-11-29T13:37:00'));
  TestBed.configureTestingModule({
    providers: [
      { provide: SOCKET_FACTORY, useValue: factory.create },
      { provide: SOCKET_URL, useValue: TEST_WS_URL },
      { provide: CLOCK_SOURCE, useValue: clock },
      { provide: TOAST_TIMER, useValue: toastTimer },
    ],
  });
  // Real composition root only: AppComponent wires store + transport +
  // machine + effects itself. Nothing else is stubbed.
  fixture = TestBed.createComponent(AppComponent);
  store = TestBed.inject(LauncherStore);
});

/** Flush effects, render and let pending promise chains settle. */
async function settle(): Promise<void> {
  for (let round = 0; round < 3; round++) {
    TestBed.flushEffects();
    fixture.detectChanges();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
}

/** Boot: connect the fake socket, answer `list_games`, render the catalog. */
async function boot(catalog: ListGamesResult = makeCatalog()): Promise<FakeSocket> {
  fixture.detectChanges(); // ngOnInit → bridge.loadGames(): connect + list_games queued
  TestBed.flushEffects(); // bridge reconnect watcher baseline (while disconnected)
  const socket = factory.sockets[0]!;
  socket.simulateOpen();
  replyOk(socket, 'list_games', catalog);
  await settle();
  return socket;
}

// --- DOM helpers ---------------------------------------------------------------

const el = (selector: string): HTMLElement | null =>
  (fixture.nativeElement as HTMLElement).querySelector(selector);
const all = (selector: string): HTMLElement[] => [
  ...(fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>(selector),
];
const present = (selector: string): boolean => el(selector) !== null;

const detailsTitle = (): string | undefined =>
  el('app-details-panel h3')?.textContent?.trim();
const focusedCardTitle = (): string | undefined =>
  all('.card.focus').at(-1)?.textContent;
const snapFocus = () => {
  const { lane, gameIndex, powerFocus } = store.focus();
  return { lane, gameIndex, powerFocus };
};

/** Drive the machine back to lane 0 / card 0 with the keyboard. */
function resetFocus(): void {
  while (store.focus().powerFocus) press('ArrowDown');
  while (store.focus().lane > 0) press('ArrowUp');
  while (store.focus().gameIndex > 0) press('ArrowLeft');
}

/** Inject a semantic gamepad action as a real server event on the socket. */
function pad(
  socket: FakeSocket,
  action: ControllerAction,
  phase: ControllerPhase = 'press',
): void {
  socket.simulateMessage(
    buildEventEnvelope('controller_input', { index: 0, action, phase } as never),
  );
}

// ===========================================================================
// 1. Boot
// ===========================================================================

describe('interaction: boot', () => {
  it('renders lanes, details, clock and the focused card after exactly one list_games', async () => {
    const socket = await boot();

    expect(factory.urls).toEqual([TEST_WS_URL]); // injected socket URL honored
    expect(factory.sockets).toHaveLength(1); // connected exactly once
    expect(actionsOf(socket, 'list_games')).toHaveLength(1);
    expect(store.loading()).toBe(false);

    expect(all('app-game-lane')).toHaveLength(2);
    expect(all('app-game-lane')[0]!.querySelector('h2')?.textContent?.trim()).toBe('Steam');
    expect(all('app-game-card')).toHaveLength(5);
    expect(detailsTitle()).toBe('Hades');
    expect(el('.clock')?.textContent?.trim()).toBe('13:37');

    const focused = all('.card.focus');
    expect(focused).toHaveLength(1);
    expect(focused[0]!.textContent).toContain('Hades');
  });

  it('keeps the clock live while the app runs', async () => {
    await boot();
    clock.tick();
    fixture.detectChanges();
    expect(el('.clock')?.textContent?.trim()).toBe('13:38');
  });
});

// ===========================================================================
// 2. Focus movement
// ===========================================================================

describe('interaction: focus movement', () => {
  it('arrows move focus across lanes and cards; details follows; bounds hold', async () => {
    await boot();

    press('ArrowRight');
    fixture.detectChanges();
    expect(snapFocus()).toEqual({ lane: 0, gameIndex: 1, powerFocus: false });
    expect(detailsTitle()).toBe('Celeste');

    // Right at the lane end: no wrap, stays on the last card.
    press('ArrowRight');
    press('ArrowRight');
    fixture.detectChanges();
    expect(snapFocus()).toEqual({ lane: 0, gameIndex: 2, powerFocus: false });

    // Down into the 2-card ps2 lane: gameIndex clamps to its last card.
    press('ArrowDown');
    fixture.detectChanges();
    expect(snapFocus()).toEqual({ lane: 1, gameIndex: 1, powerFocus: false });
    expect(detailsTitle()).toBe('Okami');

    // Down from the last lane: no-op (no wrap).
    press('ArrowDown');
    fixture.detectChanges();
    expect(snapFocus()).toEqual({ lane: 1, gameIndex: 1, powerFocus: false });

    // Up re-enters steam with the clamped index.
    press('ArrowUp');
    fixture.detectChanges();
    expect(snapFocus()).toEqual({ lane: 0, gameIndex: 1, powerFocus: false });

    // Exactly one focused card, matching the store.
    const focused = all('.card.focus');
    expect(focused).toHaveLength(1);
    expect(focused[0]!.textContent).toContain('Celeste');
    expect(focusedCardTitle()).toContain('Celeste');
  });

  it('up from the first lane focuses the power button; down returns', async () => {
    await boot();

    press('ArrowUp');
    fixture.detectChanges();
    expect(store.focus().powerFocus).toBe(true);
    expect(el('.power')!.classList.contains('focus')).toBe(true);

    // The power button holds the focus against every direction but down.
    press('ArrowUp');
    press('ArrowLeft');
    press('ArrowRight');
    fixture.detectChanges();
    expect(store.focus().powerFocus).toBe(true);

    press('ArrowDown');
    fixture.detectChanges();
    expect(store.focus().powerFocus).toBe(false);
    expect(el('.power')!.classList.contains('focus')).toBe(false);
  });

  it('the background crossfade swaps the active layer when focus moves', async () => {
    await boot();
    const layers = () => all('app-background .bg');
    const onIndex = () => layers().findIndex((layer) => layer.classList.contains('on'));

    expect(layers()).toHaveLength(2);
    const before = onIndex();
    expect(before).toBeGreaterThanOrEqual(0);

    press('ArrowRight');
    fixture.detectChanges();
    expect(onIndex()).not.toBe(before); // the `on` class moved to the other layer
    expect(layers().filter((layer) => layer.classList.contains('on'))).toHaveLength(1);
  });
});

// ===========================================================================
// 3./4. Launch flow + failure paths
// ===========================================================================

describe('interaction: launch flow', () => {
  it('Enter launches with exactly one open_game; game_started closes the overlay and badges the card; Enter again hits GAME_ALREADY_RUNNING', async () => {
    const socket = await boot();

    press('Enter');
    fixture.detectChanges();
    expect(store.mode()).toBe('launching');
    expect(present('app-launch-overlay')).toBe(true);
    expect(el('.loading-text')?.textContent?.trim()).toBe('Loading Hades...');
    expect(actionsOf(socket, 'open_game')).toHaveLength(1);
    expect(actionsOf(socket, 'open_game')[0]!.payload).toEqual({ gameId: 'steam/hades' });

    replyOk(socket, 'open_game', { gameId: 'steam/hades' });
    await settle();
    // The reply alone keeps the overlay up — only the event lands the UI.
    expect(store.mode()).toBe('launching');

    socket.simulateMessage(buildEventEnvelope('game_started', { gameId: 'steam/hades' }));
    await settle();
    expect(store.mode()).toBe('main');
    expect(present('app-launch-overlay')).toBe(false);
    expect(store.runningGameId()).toBe('steam/hades');
    const badges = all('app-game-card .badge');
    expect(badges).toHaveLength(1);
    expect(badges[0]!.textContent?.trim()).toBe('Playing');
    expect(store.toasts().at(-1)).toMatchObject({ kind: 'info', message: 'Hades started' });

    // Enter again while running → second open_game → rejected → toast, overlay gone.
    press('Enter');
    fixture.detectChanges();
    expect(store.mode()).toBe('launching');
    expect(present('app-launch-overlay')).toBe(true);
    expect(actionsOf(socket, 'open_game')).toHaveLength(2);

    replyError(socket, 'open_game', 'GAME_ALREADY_RUNNING', 'another game is running');
    await settle();
    expect(store.mode()).toBe('main');
    expect(present('app-launch-overlay')).toBe(false);
    expect(store.toasts().at(-1)).toMatchObject({
      kind: 'error',
      message: 'another game is running',
    });
    expect(store.runningGameId()).toBe('steam/hades'); // the game is still running
  });

  it('an open_game SPAWN_FAILED error reply closes the overlay and toasts', async () => {
    const socket = await boot();

    press('Enter');
    fixture.detectChanges();
    expect(store.mode()).toBe('launching');

    replyError(socket, 'open_game', 'SPAWN_FAILED', 'binary not found');
    await settle();
    expect(store.mode()).toBe('main');
    expect(present('app-launch-overlay')).toBe(false);
    expect(store.runningGameId()).toBeNull();
    expect(store.toasts()).toEqual([
      { id: expect.any(String), kind: 'error', message: 'binary not found' },
    ]);
  });

  it('a game_open_failed event after an acknowledged reply also closes the overlay', async () => {
    const socket = await boot();

    press('Enter');
    replyOk(socket, 'open_game', { gameId: 'steam/hades' });
    await settle();
    expect(store.mode()).toBe('launching');

    socket.simulateMessage(
      buildEventEnvelope('game_open_failed', {
        gameId: 'steam/hades',
        code: 'SPAWN_FAILED',
        message: 'binary not found',
      }),
    );
    await settle();
    expect(store.mode()).toBe('main');
    expect(present('app-launch-overlay')).toBe(false);
    expect(store.runningGameId()).toBeNull();
    expect(store.toasts().at(-1)).toMatchObject({ kind: 'error', message: 'binary not found' });
  });
});

// ===========================================================================
// 5. Game closed
// ===========================================================================

describe('interaction: game_closed', () => {
  it('exit 0 clears the running badge and toasts info', async () => {
    const socket = await boot();
    socket.simulateMessage(buildEventEnvelope('game_started', { gameId: 'steam/hades' }));
    await settle();
    expect(all('app-game-card .badge')).toHaveLength(1);

    socket.simulateMessage(
      buildEventEnvelope('game_closed', {
        gameId: 'steam/hades',
        exitCode: 0,
        signal: null,
        durationMs: 83_000,
      }),
    );
    await settle();
    expect(store.runningGameId()).toBeNull();
    expect(all('app-game-card .badge')).toHaveLength(0);
    expect(store.toasts().at(-1)).toMatchObject({
      kind: 'info',
      message: 'Hades closed after 1m 23s',
    });
  });

  it('exit 3 toasts an error instead', async () => {
    const socket = await boot();
    socket.simulateMessage(buildEventEnvelope('game_started', { gameId: 'steam/hades' }));
    await settle();

    socket.simulateMessage(
      buildEventEnvelope('game_closed', {
        gameId: 'steam/hades',
        exitCode: 3,
        signal: null,
        durationMs: 5_000,
      }),
    );
    await settle();
    expect(store.runningGameId()).toBeNull();
    expect(all('app-game-card .badge')).toHaveLength(0);
    expect(store.toasts().at(-1)).toMatchObject({
      kind: 'error',
      message: 'Hades exited with code 3 after 5s',
    });
  });
});

// ===========================================================================
// 6. Power flow
// ===========================================================================

describe('interaction: power flow', () => {
  it('P opens the dialog on cancel; right focuses confirm; Enter powers off once; any key wakes', async () => {
    const socket = await boot();

    press('p');
    fixture.detectChanges();
    expect(store.mode()).toBe('power');
    expect(present('app-power-dialog')).toBe(true);
    expect(store.focus().dialogFocus).toBe('cancel');
    let buttons = all('.dlg button');
    expect(buttons.map((button) => button.textContent?.trim())).toEqual(['Cancel', 'Power Off']);
    expect(buttons[0]!.classList.contains('focus')).toBe(true);

    press('ArrowRight');
    fixture.detectChanges();
    expect(store.focus().dialogFocus).toBe('confirm');
    buttons = all('.dlg button');
    expect(buttons[1]!.classList.contains('focus')).toBe(true);

    press('Enter');
    fixture.detectChanges();
    expect(store.mode()).toBe('off');
    const shutdowns = actionsOf(socket, 'shutdown');
    expect(shutdowns).toHaveLength(1);
    expect(shutdowns[0]!.payload).toEqual({ confirm: true });
    expect(present('app-power-dialog')).toBe(false);
    expect(present('app-screen-off')).toBe(true);
    expect(el('.off')?.textContent?.trim()).toBe('System is off — press any key to power on');

    replyOk(socket, 'shutdown', {});
    await settle();
    expect(store.mode()).toBe('off'); // the ack alone does not wake the screen

    press('x'); // any (unmapped) key wakes back to main
    fixture.detectChanges();
    expect(store.mode()).toBe('main');
    expect(present('app-screen-off')).toBe(false);
    expect(actionsOf(socket, 'shutdown')).toHaveLength(1); // still exactly one
  });

  it('Escape cancels the dialog and sends NO shutdown action (regression)', async () => {
    const socket = await boot();

    press('p');
    fixture.detectChanges();
    expect(store.mode()).toBe('power');

    press('Escape');
    fixture.detectChanges();
    expect(store.mode()).toBe('main');
    expect(present('app-power-dialog')).toBe(false);
    expect(sentActions(socket).map((sent) => sent.action)).toEqual(['list_games']);
  });

  it('Enter on the default cancel focus closes the dialog without any shutdown action', async () => {
    const socket = await boot();

    press('p');
    fixture.detectChanges();
    press('Enter'); // ok on cancel (default focus)
    fixture.detectChanges();

    expect(store.mode()).toBe('main');
    expect(present('app-power-dialog')).toBe(false);
    expect(sentActions(socket).map((sent) => sent.action)).toEqual(['list_games']);
  });
});

// ===========================================================================
// 11. In-game quit (Menu → close-game dialog)
// ===========================================================================

describe('interaction: in-game quit', () => {
  /** Start a fake game so the server would consider a Menu press meaningful. */
  async function startGame(socket: FakeSocket, gameId = 'steam/hades'): Promise<void> {
    socket.simulateMessage(buildEventEnvelope('game_started', { gameId }));
    await settle();
  }

  it('a Menu press while a game runs opens the dialog focused on cancel, with the game title', async () => {
    const socket = await boot();
    await startGame(socket);

    pad(socket, 'menu'); // the raw action: the launcher itself ignores it
    await settle();
    expect(store.mode()).toBe('main');
    expect(present('app-close-game-dialog')).toBe(false);

    socket.simulateMessage(buildEventEnvelope('game_menu_requested', { gameId: 'steam/hades' }));
    await settle();

    expect(store.mode()).toBe('closing');
    expect(present('app-close-game-dialog')).toBe(true);
    expect(store.focus().dialogFocus).toBe('cancel');
    const buttons = all('.dlg button');
    expect(buttons.map((button) => button.textContent?.trim())).toEqual(['Cancel', 'Close Game']);
    expect(buttons[0]!.classList.contains('focus')).toBe(true);
    expect(el('.dlg p')?.textContent?.trim()).toBe(
      'Do you want to close Hades and return to the launcher?',
    );
    // Nothing was sent: the dialog is only a question so far.
    expect(sentActions(socket).map((sent) => sent.action)).toEqual(['list_games']);
  });

  it('right focuses Close Game, Enter sends exactly one close_game and the game_closed event closes it', async () => {
    const socket = await boot();
    await startGame(socket);
    socket.simulateMessage(buildEventEnvelope('game_menu_requested', { gameId: 'steam/hades' }));
    await settle();

    press('ArrowRight');
    fixture.detectChanges();
    expect(store.focus().dialogFocus).toBe('confirm');
    expect(all('.dlg button')[1]!.classList.contains('focus')).toBe(true);

    press('Enter');
    fixture.detectChanges();
    expect(store.mode()).toBe('main');
    expect(present('app-close-game-dialog')).toBe(false);
    const closes = actionsOf(socket, 'close_game');
    expect(closes).toHaveLength(1);
    expect(closes[0]!.payload).toEqual({ confirm: true });

    socket.simulateMessage(
      buildEventEnvelope('game_closed', {
        gameId: 'steam/hades',
        exitCode: null,
        signal: 'SIGTERM',
        durationMs: 65_000,
      }),
    );
    await settle();

    expect(store.mode()).toBe('main');
    expect(store.runningGameId()).toBeNull();
    // A close the user asked for is not reported as a crash.
    expect(store.toasts().at(-1)).toMatchObject({ kind: 'info', message: 'Hades closed after 1m 05s' });
    expect(actionsOf(socket, 'close_game')).toHaveLength(1);
  });

  it('Escape cancels the dialog and sends no close_game (regression)', async () => {
    const socket = await boot();
    await startGame(socket);
    socket.simulateMessage(buildEventEnvelope('game_menu_requested', { gameId: 'steam/hades' }));
    await settle();

    press('Escape');
    await settle();

    expect(store.mode()).toBe('main');
    expect(present('app-close-game-dialog')).toBe(false);
    expect(store.runningGameId()).toBe('steam/hades'); // the game is untouched
    expect(sentActions(socket).map((sent) => sent.action)).toEqual(['list_games']);
  });

  it('Enter on the default cancel focus closes the dialog without any action', async () => {
    const socket = await boot();
    await startGame(socket);
    socket.simulateMessage(buildEventEnvelope('game_menu_requested', { gameId: 'steam/hades' }));
    await settle();

    press('Enter');
    await settle();

    expect(store.mode()).toBe('main');
    expect(sentActions(socket).map((sent) => sent.action)).toEqual(['list_games']);
  });

  it('a game exiting on its own while the dialog is open dismisses it', async () => {
    const socket = await boot();
    await startGame(socket);
    socket.simulateMessage(buildEventEnvelope('game_menu_requested', { gameId: 'steam/hades' }));
    await settle();

    socket.simulateMessage(
      buildEventEnvelope('game_closed', {
        gameId: 'steam/hades',
        exitCode: 1,
        signal: null,
        durationMs: 1_000,
      }),
    );
    await settle();

    expect(store.mode()).toBe('main');
    expect(present('app-close-game-dialog')).toBe(false);
    // Not user-requested: the crash wording is kept.
    expect(store.toasts().at(-1)).toMatchObject({ kind: 'error', message: 'Hades exited with code 1 after 1s' });
  });

  it('the M key maps to menu and does nothing in the launcher', async () => {
    await boot();

    press('m');
    fixture.detectChanges();

    expect(store.mode()).toBe('main');
    expect(store.focus()).toMatchObject({ lane: 0, gameIndex: 0, powerFocus: false });
    expect(present('app-close-game-dialog')).toBe(false);
  });
});

// ===========================================================================
// 12. Back/cancel regression guards
// ===========================================================================

describe('interaction: back/cancel regressions', () => {
  it('back in launching returns to main without any extra wire action', async () => {
    const socket = await boot();

    press('Enter');
    fixture.detectChanges();
    expect(store.mode()).toBe('launching');

    press('Escape');
    fixture.detectChanges();
    expect(store.mode()).toBe('main');
    expect(present('app-launch-overlay')).toBe(false);
    // list_games + the one open_game — no cancel/close action on the wire.
    expect(sentActions(socket).map((sent) => sent.action)).toEqual(['list_games', 'open_game']);
  });

  it('back at the root does nothing', async () => {
    const socket = await boot();
    const before = snapFocus();

    press('Escape');
    press('Backspace');
    fixture.detectChanges();

    expect(store.mode()).toBe('main');
    expect(snapFocus()).toEqual(before);
    expect(store.toasts()).toEqual([]);
    expect(sentActions(socket).map((sent) => sent.action)).toEqual(['list_games']);
  });
});

// ===========================================================================
// 8. Toast lifecycle
// ===========================================================================

describe('interaction: toasts', () => {
  it('info and error toasts render stacked, use the right styles and auto-dismiss via the fake timer', async () => {
    const socket = await boot();

    // Info toast from a real controller event.
    socket.simulateMessage(
      buildEventEnvelope('controller_connected', { device: makeController(0, 'Xbox Pad') }),
    );
    await settle();
    expect(all('.toast').map((node) => node.textContent?.trim())).toEqual([
      'Controller connected: Xbox Pad',
    ]);
    expect(all('.toast')[0]!.classList.contains('toast-error')).toBe(false);
    expect(toastTimer.scheduled).toEqual([{ delayMs: 1800 }]); // TTL from TOAST_TTL_MS
    expect(toastTimer.pendingDelays()).toEqual([1800]);

    // Error toast from a failed open — stacks below the info toast.
    press('Enter');
    replyError(socket, 'open_game', 'SPAWN_FAILED', 'binary not found');
    await settle();
    const toasts = all('.toast');
    expect(toasts).toHaveLength(2);
    expect(toasts[0]!.classList.contains('toast-error')).toBe(false);
    expect(toasts[1]!.classList.contains('toast-error')).toBe(true);
    expect(toastTimer.pendingDelays()).toEqual([1800, 1800]);

    toastTimer.runFirst(); // only the first TTL elapsed
    fixture.detectChanges();
    expect(all('.toast').map((node) => node.textContent?.trim())).toEqual(['binary not found']);

    toastTimer.runAll();
    fixture.detectChanges();
    expect(all('.toast')).toHaveLength(0);
    expect(store.toasts()).toEqual([]);
  });
});

// ===========================================================================
// 7. Controller equivalence
// ===========================================================================

describe('interaction: controller', () => {
  it('controller_connected shows the badge and switches legends; disconnect clears them', async () => {
    const socket = await boot();
    expect(el('.conn')!.classList.contains('hidden')).toBe(true);
    expect(el('.legend.gp')!.classList.contains('hidden')).toBe(true);
    expect(el('.legend.kb')!.classList.contains('hidden')).toBe(false);

    socket.simulateMessage(
      buildEventEnvelope('controller_connected', { device: makeController(0, 'Xbox Pad') }),
    );
    await settle();
    expect(el('.conn')!.classList.contains('hidden')).toBe(false);
    expect(el('.conn')!.textContent).toContain('Controller connected (Xbox Pad)');
    expect(el('.legend.gp')!.classList.contains('hidden')).toBe(false);
    expect(el('.legend.kb')!.classList.contains('hidden')).toBe(true);
    expect(store.toasts().at(-1)).toMatchObject({
      kind: 'info',
      message: 'Controller connected: Xbox Pad',
    });

    socket.simulateMessage(buildEventEnvelope('controller_disconnected', { index: 0 }));
    await settle();
    expect(el('.conn')!.classList.contains('hidden')).toBe(true);
    expect(el('.legend.kb')!.classList.contains('hidden')).toBe(false);
    expect(store.controllers()).toEqual([]);
  });

  it('controller presses navigate IDENTICALLY to the keyboard, step by step', async () => {
    const socket = await boot();
    const sequence: readonly ControllerAction[] = ['right', 'down', 'down', 'up', 'left'];

    const keyboardPath = sequence.map((action) => {
      press(KEY_FOR_ACTION[action]);
      fixture.detectChanges();
      return snapFocus();
    });
    resetFocus(); // back to lane 0 / card 0 before replaying with the pad

    const controllerPath = sequence.map((action) => {
      pad(socket, action);
      fixture.detectChanges();
      return snapFocus();
    });

    expect(controllerPath).toEqual(keyboardPath);
    expect(snapFocus()).toEqual({ lane: 0, gameIndex: 0, powerFocus: false });
  });

  it('held buttons navigate on repeats; releases never move the focus', async () => {
    const socket = await boot();

    pad(socket, 'right', 'press');
    expect(store.focus().gameIndex).toBe(1);

    pad(socket, 'left', 'release'); // release must not navigate
    expect(store.focus().gameIndex).toBe(1);

    pad(socket, 'left', 'repeat'); // auto-repeat DOES navigate
    expect(store.focus().gameIndex).toBe(0);
  });

  it('the gamepad power button opens the dialog and back (B) closes it without any action', async () => {
    const socket = await boot();

    pad(socket, 'power');
    fixture.detectChanges();
    expect(store.mode()).toBe('power');
    expect(present('app-power-dialog')).toBe(true);

    pad(socket, 'back');
    fixture.detectChanges();
    expect(store.mode()).toBe('main');
    expect(sentActions(socket).map((sent) => sent.action)).toEqual(['list_games']);
  });
});

// ===========================================================================
// 9. Reconnect
// ===========================================================================

describe('interaction: reconnect', () => {
  it('re-issues list_games exactly once after a drop and keeps the UI interactive', async () => {
    const socket = await boot();
    const ws = TestBed.inject(WsClientService);

    socket.simulateClose();
    expect(ws.connected()).toBe(false);

    await new Promise<void>((resolve) => setTimeout(resolve, 300)); // 250 ms backoff
    expect(factory.sockets).toHaveLength(2); // the client reconnected by itself

    const reopened = factory.sockets[1]!;
    reopened.simulateOpen();
    TestBed.flushEffects(); // run the bridge's reconnect watcher
    expect(actionsOf(reopened, 'list_games')).toHaveLength(1); // re-requested once

    replyOk(reopened, 'list_games', makeCatalog());
    await settle();
    expect(actionsOf(reopened, 'list_games')).toHaveLength(1); // still exactly once
    expect(actionsOf(socket, 'list_games')).toHaveLength(1); // not re-sent on the old socket
    expect(store.toasts()).toEqual([]); // no spurious error toast
    expect(store.platforms()).toHaveLength(2); // catalog re-landed

    // UI is still interactive after the reconnect.
    press('ArrowRight');
    fixture.detectChanges();
    expect(store.focus()).toMatchObject({ lane: 0, gameIndex: 1, powerFocus: false });
  });
});

// ===========================================================================
// 10. Server events while in each mode (spot checks)
// ===========================================================================

describe('interaction: server events in every mode', () => {
  it('game_started during launching closes the overlay (the designed path)', async () => {
    const socket = await boot();
    press('Enter');
    fixture.detectChanges();
    expect(store.mode()).toBe('launching');

    socket.simulateMessage(buildEventEnvelope('game_started', { gameId: 'steam/hades' }));
    await settle();
    expect(store.mode()).toBe('main');
    expect(snapFocus()).toEqual({ lane: 0, gameIndex: 0, powerFocus: false });
  });

  it('game_started during the power dialog keeps the dialog and the mode (regression)', async () => {
    const socket = await boot();
    press('p');
    fixture.detectChanges();

    socket.simulateMessage(buildEventEnvelope('game_started', { gameId: 'steam/hades' }));
    await settle();
    expect(store.mode()).toBe('power'); // the broadcast must not dismiss the dialog
    expect(present('app-power-dialog')).toBe(true);
    expect(store.runningGameId()).toBe('steam/hades');
    expect(store.toasts().at(-1)).toMatchObject({ kind: 'info', message: 'Hades started' });

    // game_closed in the same mode likewise leaves the mode untouched.
    socket.simulateMessage(
      buildEventEnvelope('game_closed', {
        gameId: 'steam/hades',
        exitCode: 0,
        signal: null,
        durationMs: 1_000,
      }),
    );
    await settle();
    expect(store.mode()).toBe('power');
    expect(store.runningGameId()).toBeNull();

    press('Escape'); // the dialog is still fully operable afterwards
    fixture.detectChanges();
    expect(store.mode()).toBe('main');
  });

  it('game_started during the off screen does NOT wake it (regression)', async () => {
    const socket = await boot();
    press('p');
    press('ArrowRight');
    press('Enter'); // confirm → off
    fixture.detectChanges();
    expect(store.mode()).toBe('off');

    socket.simulateMessage(buildEventEnvelope('game_started', { gameId: 'steam/hades' }));
    await settle();
    expect(store.mode()).toBe('off');
    expect(present('app-screen-off')).toBe(true);

    press('x'); // only a real keypress wakes
    fixture.detectChanges();
    expect(store.mode()).toBe('main');
  });

  it('game_closed during launching keeps the overlay and only clears the running state', async () => {
    const socket = await boot();
    press('Enter');
    fixture.detectChanges();
    expect(store.mode()).toBe('launching');

    socket.simulateMessage(
      buildEventEnvelope('game_closed', {
        gameId: 'steam/hades',
        exitCode: 0,
        signal: null,
        durationMs: 1_000,
      }),
    );
    await settle();
    expect(store.mode()).toBe('launching');
    expect(present('app-launch-overlay')).toBe(true);
    expect(store.runningGameId()).toBeNull();
    expect(store.toasts().at(-1)).toMatchObject({ kind: 'info', message: 'Hades closed after 1s' });
  });

  it('controller navigation while launching never moves the focus', async () => {
    const socket = await boot();
    press('Enter');
    fixture.detectChanges();
    const before = snapFocus();

    pad(socket, 'right');
    pad(socket, 'down');
    fixture.detectChanges();
    expect(snapFocus()).toEqual(before);
    expect(store.mode()).toBe('launching');
  });

  it('controller navigation in the power dialog toggles the dialog buttons; up/down are no-ops', async () => {
    const socket = await boot();
    press('p');
    fixture.detectChanges();

    pad(socket, 'right');
    expect(store.focus().dialogFocus).toBe('confirm');
    pad(socket, 'up');
    pad(socket, 'down');
    expect(store.focus().dialogFocus).toBe('confirm');
    expect(store.mode()).toBe('power');
    pad(socket, 'left');
    expect(store.focus().dialogFocus).toBe('cancel');
  });

  it('controller connect/disconnect during the off screen keeps the mode', async () => {
    const socket = await boot();
    press('p');
    press('ArrowRight');
    press('Enter');
    fixture.detectChanges();
    expect(store.mode()).toBe('off');

    socket.simulateMessage(
      buildEventEnvelope('controller_connected', { device: makeController(0, 'Xbox Pad') }),
    );
    await settle();
    expect(store.mode()).toBe('off');
    expect(store.controllers()).toHaveLength(1);
    expect(store.toasts().at(-1)!.kind).toBe('info');

    socket.simulateMessage(buildEventEnvelope('controller_disconnected', { index: 0 }));
    await settle();
    expect(store.mode()).toBe('off');
    expect(store.controllers()).toEqual([]);
  });
});
