/**
 * NavigationService integration — a real window keydown drives the pure
 * focus machine and lands in the LauncherStore; emitted effects are only
 * republished on `effects$`, never executed here.
 */
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FocusEffect } from '../../src/ui/app/core/focus-machine';
import { LauncherStore } from '../../src/ui/app/core/launcher-store';
import { KeyboardService } from '../../src/ui/app/core/keyboard.service';
import { NavigationService } from '../../src/ui/app/core/navigation.service';
import { makeListGamesResult } from './fakes';

function press(key: string): void {
  window.dispatchEvent(new KeyboardEvent('keydown', { key, cancelable: true }));
}

describe('NavigationService', () => {
  let store: LauncherStore;
  let navigation: NavigationService;
  let effects: FocusEffect[];
  let unsub: { unsubscribe(): void };

  beforeEach(() => {
    store = TestBed.inject(LauncherStore);
    // Catalog: lane A with 3 cards, lane B with 2 cards.
    const base = makeListGamesResult().platforms[0]!.games[0]!;
    store.setCatalog({
      platforms: [
        {
          id: 'a',
          title: 'A',
          games: ['g1', 'g2', 'g3'].map((id) => ({ ...base, id })),
        },
        {
          id: 'b',
          title: 'B',
          games: ['g4', 'g5'].map((id) => ({ ...base, id })),
        },
      ],
      runningGameId: null,
    });

    navigation = TestBed.inject(NavigationService);
    effects = [];
    unsub = navigation.effects$.subscribe((effect) => effects.push(effect));
  });

  afterEach(() => {
    unsub.unsubscribe();
  });

  it('ArrowRight moves the focused card in the store', () => {
    press('ArrowRight');
    expect(store.focus()).toMatchObject({ lane: 0, gameIndex: 1, powerFocus: false });
  });

  it('ArrowUp from the first lane focuses the power button', () => {
    press('ArrowUp');
    expect(store.focus()).toMatchObject({ lane: 0, gameIndex: 0, powerFocus: true });
  });

  it('P opens the power dialog with focus on cancel', () => {
    press('p');
    expect(store.mode()).toBe('power');
    expect(store.focus().dialogFocus).toBe('cancel');
  });

  it('Enter on the power button also opens the dialog; arrows toggle it; Escape closes', () => {
    press('ArrowUp'); // power focus
    press('Enter'); // dialog
    expect(store.mode()).toBe('power');
    press('ArrowRight');
    expect(store.focus().dialogFocus).toBe('confirm');
    press('Escape');
    expect(store.mode()).toBe('main');
  });

  it('confirming shutdown emits effects and lands in off mode; any key wakes to main', () => {
    press('p');
    press('ArrowRight');
    press('Enter');
    expect(store.mode()).toBe('off');
    expect(effects).toEqual(['requestShutdown', 'screenOff']);

    press('x'); // unmapped key wakes the machine
    expect(store.mode()).toBe('main');
  });

  it('Enter launches a game: launching mode + openGame effect; Escape returns + closeLaunchOverlay', () => {
    press('Enter');
    expect(store.mode()).toBe('launching');
    expect(effects).toEqual(['openGame']);

    press('Escape');
    expect(store.mode()).toBe('main');
    expect(effects).toEqual(['openGame', 'closeLaunchOverlay']);
  });

  it('a failed openGame effect-result closes the overlay', () => {
    press('Enter');
    navigation.reportEffectResult('openGame', false);
    expect(store.mode()).toBe('main');
    expect(effects).toEqual(['openGame', 'closeLaunchOverlay']);
  });

  it('ignores repeat/release phases from the controller door', () => {
    const keyboard = TestBed.inject(KeyboardService);
    keyboard.dispatch('ok', 'release');
    keyboard.dispatch('ok', 'repeat');
    expect(store.mode()).toBe('main');
    expect(effects).toEqual([]);

    keyboard.dispatch('ok', 'press');
    expect(store.mode()).toBe('launching');
    expect(effects).toEqual(['openGame']);
  });

  it('respects external mode changes (store is truth for mode)', () => {
    store.setMode('power');
    press('ArrowRight'); // dialog right → confirm
    expect(store.focus().dialogFocus).toBe('confirm');
  });

  it('syncLanes clamps the focus when the catalog shrinks', () => {
    press('ArrowRight');
    press('ArrowRight');
    expect(store.focus().gameIndex).toBe(2);
    store.setCatalog({
      platforms: [{ id: 'a', title: 'A', games: [] }],
      runningGameId: null,
    });
    navigation.syncLanes();
    expect(store.focus()).toMatchObject({ lane: 0, gameIndex: 0 });
  });
});
