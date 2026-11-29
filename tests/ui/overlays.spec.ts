/**
 * U05 overlay integration — the four overlays rendered by `AppComponent`
 * from the store alone, driven through REAL keyboard input into the focus
 * machine: launch overlay opens/closes, power dialog focus and confirmed
 * shutdown reach the off screen, toasts appear and auto-dismiss.
 */
import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import type { ListGamesResult } from '../../src/contracts';
import { AppComponent } from '../../src/ui/app/app.component';
import { LauncherStore } from '../../src/ui/app/core/launcher-store';
import { NavigationService } from '../../src/ui/app/core/navigation.service';
import type { FocusEffect } from '../../src/ui/app/core/focus-machine';
import { TOAST_TIMER } from '../../src/ui/app/components/toast.component';
import { WsClientService } from '../../src/ui/app/core/ws-client.service';
import { FakeToastTimer, FakeWsClient, makeGame } from './fakes';

function makeCatalog(): ListGamesResult {
  return {
    platforms: [
      {
        id: 'steam',
        title: 'Steam',
        games: [makeGame('steam/hades', 'Hades'), makeGame('steam/celeste', 'Celeste')],
      },
      { id: 'ps2', title: 'PS2', games: [makeGame('ps2/gow', 'God of War II')] },
    ],
    runningGameId: null,
  };
}

function press(key: string): void {
  window.dispatchEvent(new KeyboardEvent('keydown', { key, cancelable: true }));
}

describe('overlays (store-driven, keyboard-driven)', () => {
  let store: LauncherStore;
  let navigation: NavigationService;
  let effects: FocusEffect[];
  let toastTimer: FakeToastTimer;

  beforeEach(() => {
    toastTimer = new FakeToastTimer();
    const ws = new FakeWsClient();
    ws.requestHandler = async () => makeCatalog();
    TestBed.configureTestingModule({
      providers: [
        { provide: WsClientService, useValue: ws },
        { provide: TOAST_TIMER, useValue: toastTimer },
      ],
    });
    store = TestBed.inject(LauncherStore);
  });

  /** Boot the app with the catalog loaded and the machine wired. */
  async function boot() {
    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    fixture.detectChanges();

    navigation = TestBed.inject(NavigationService);
    effects = [];
    navigation.effects$.subscribe((effect) => effects.push(effect));
    return fixture;
  }

  const query = (fixture: { nativeElement: HTMLElement }, selector: string): HTMLElement | null =>
    fixture.nativeElement.querySelector(selector);

  const present = (fixture: { nativeElement: HTMLElement }, host: string): boolean =>
    query(fixture, host) !== null;

  // --- launch overlay --------------------------------------------------------

  it('never renders any overlay in main mode', async () => {
    const fixture = await boot();
    expect(store.mode()).toBe('main');

    expect(present(fixture, 'app-launch-overlay')).toBe(false);
    expect(present(fixture, 'app-power-dialog')).toBe(false);
    expect(present(fixture, 'app-screen-off')).toBe(false);
    expect(fixture.nativeElement.querySelectorAll('.toast')).toHaveLength(0);
  });

  it('`ok` in main opens the launch overlay for the focused card and emits openGame', async () => {
    const fixture = await boot();

    press('Enter'); // ok on the focused card (Hades)
    fixture.detectChanges();

    expect(store.mode()).toBe('launching');
    expect(effects).toEqual(['openGame']);
    expect(present(fixture, 'app-launch-overlay')).toBe(true);
    expect(query(fixture, '.overlay')).not.toBeNull();
    expect(query(fixture, '.spin')).not.toBeNull();
    expect(query(fixture, '.loading-text')?.textContent?.trim()).toBe('Loading Hades...');
    expect(query(fixture, 'app-launch-overlay .card.focus')?.textContent).toContain('Hades');
  });

  it('`back` closes the launch overlay and emits closeLaunchOverlay', async () => {
    const fixture = await boot();

    press('Enter');
    fixture.detectChanges();
    press('Escape'); // back
    fixture.detectChanges();

    expect(store.mode()).toBe('main');
    expect(effects).toEqual(['openGame', 'closeLaunchOverlay']);
    expect(present(fixture, 'app-launch-overlay')).toBe(false);
  });

  it('the overlay also closes when the store leaves launching (game_started path)', async () => {
    const fixture = await boot();

    press('Enter');
    fixture.detectChanges();
    expect(present(fixture, 'app-launch-overlay')).toBe(true);

    // U06 executes openGame; the server replies game_started and the
    // composition layer lands the machine back in main. Here we simulate
    // exactly that store-side outcome.
    store.setRunningGameId('steam/hades');
    store.setMode('main');
    fixture.detectChanges();

    expect(present(fixture, 'app-launch-overlay')).toBe(false);
    expect(store.mode()).toBe('main');
    // The machine follows the store as truth for mode: navigation works again.
    press('ArrowRight');
    expect(store.focus().gameIndex).toBe(1);
  });

  // --- power dialog ----------------------------------------------------------

  it('opens the power dialog focused on cancel; left/right move the focus', async () => {
    const fixture = await boot();

    press('p'); // power
    fixture.detectChanges();

    expect(store.mode()).toBe('power');
    expect(store.focus().dialogFocus).toBe('cancel');
    expect(present(fixture, 'app-power-dialog')).toBe(true);
    const buttons = [...(fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>('.dlg button')];
    expect(buttons.map((button) => button.textContent?.trim())).toEqual(['Cancel', 'Power Off']);
    expect(buttons[0]!.classList.contains('focus')).toBe(true);
    expect(buttons[1]!.classList.contains('focus')).toBe(false);

    press('ArrowRight');
    fixture.detectChanges();
    expect(store.focus().dialogFocus).toBe('confirm');
    expect(buttons[1]!.classList.contains('focus')).toBe(true);

    press('ArrowLeft');
    fixture.detectChanges();
    expect(store.focus().dialogFocus).toBe('cancel');
  });

  it('confirmed shutdown (P → right → ok) emits the shutdown effects and shows the off screen', async () => {
    const fixture = await boot();

    press('p');
    press('ArrowRight');
    press('Enter');
    fixture.detectChanges();

    expect(effects).toEqual(['requestShutdown', 'screenOff']);
    expect(store.mode()).toBe('off');
    expect(present(fixture, 'app-power-dialog')).toBe(false);
    expect(present(fixture, 'app-screen-off')).toBe(true);
    expect(query(fixture, '.off')?.textContent?.trim()).toBe(
      'System is off — press any key to power on',
    );

    // Any key wakes back to main (the machine handles the wake).
    press('x');
    fixture.detectChanges();
    expect(store.mode()).toBe('main');
    expect(present(fixture, 'app-screen-off')).toBe(false);
  });

  it('cancel (default focus) closes the dialog without shutdown effects', async () => {
    const fixture = await boot();

    press('p');
    press('Enter'); // ok on cancel
    fixture.detectChanges();

    expect(store.mode()).toBe('main');
    expect(effects).toEqual([]);
    expect(present(fixture, 'app-power-dialog')).toBe(false);
  });

  // --- toasts ----------------------------------------------------------------

  it('renders store-pushed toasts with kind styles and auto-dismisses them', async () => {
    const fixture = await boot();

    store.pushToast('info', 'Controller connected');
    store.pushToast('error', 'binary not found');
    fixture.detectChanges();

    const nodes = [...(fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>('.toast')];
    expect(nodes.map((node) => node.textContent?.trim())).toEqual([
      'Controller connected',
      'binary not found',
    ]);
    expect(nodes[0]!.classList.contains('toast-error')).toBe(false);
    expect(nodes[1]!.classList.contains('toast-error')).toBe(true);

    toastTimer.runAll(); // TTL elapsed
    fixture.detectChanges();
    expect(store.toasts()).toEqual([]);
    expect(fixture.nativeElement.querySelectorAll('.toast')).toHaveLength(0);
  });
});
