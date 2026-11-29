/**
 * Pure focus-machine reducer tests — EVERY transition of the reference
 * behavior: lane bounds (no wrap), power-button focus, launch/back,
 * power dialog cancel/confirm, off/any-key, and effect emission.
 */
import { describe, expect, it } from 'vitest';
import {
  clampFocusIndex,
  focusEventForAction,
  initialFocusState,
  reduceFocus,
  syncFocusState,
  type FocusEvent,
  type FocusMachineState,
} from '../../src/ui/app/core/focus-machine';

/** Three lanes with 3 / 1 / 2 cards, main mode, first card focused. */
function mainState(overrides: Partial<FocusMachineState> = {}): FocusMachineState {
  return {
    mode: 'main',
    lane: 0,
    gameIndex: 0,
    powerFocus: false,
    dialogFocus: 'cancel',
    lanes: [3, 1, 2],
    ...overrides,
  };
}

const nav = (direction: 'up' | 'down' | 'left' | 'right'): FocusEvent => ({ type: 'nav', direction });

describe('initialFocusState', () => {
  it('starts in main mode on lane 0 / card 0', () => {
    expect(initialFocusState([3, 1])).toEqual({
      mode: 'main',
      lane: 0,
      gameIndex: 0,
      powerFocus: false,
      dialogFocus: 'cancel',
      lanes: [3, 1],
    });
  });
});

describe('main mode — card navigation (bounds, no wrap)', () => {
  it('moves right within lane bounds', () => {
    expect(reduceFocus(mainState(), nav('right')).state).toMatchObject({ lane: 0, gameIndex: 1 });
    expect(reduceFocus(mainState({ gameIndex: 1 }), nav('right')).state).toMatchObject({ gameIndex: 2 });
  });

  it('stops at the last card of the lane (no wrap)', () => {
    const atEnd = mainState({ gameIndex: 2 });
    const result = reduceFocus(atEnd, nav('right'));
    expect(result.state).toMatchObject({ lane: 0, gameIndex: 2 });
    expect(result.effects).toEqual([]);
  });

  it('moves left within lane bounds', () => {
    expect(reduceFocus(mainState({ gameIndex: 2 }), nav('left')).state).toMatchObject({ gameIndex: 1 });
  });

  it('stops at the first card (no wrap)', () => {
    const state = mainState();
    const result = reduceFocus(state, nav('left'));
    expect(result.state).toBe(state);
    expect(result.effects).toEqual([]);
  });

  it('moves down to the next lane and clamps the index to its last card', () => {
    const state = mainState({ lane: 0, gameIndex: 2 });
    expect(reduceFocus(state, nav('down')).state).toMatchObject({ lane: 1, gameIndex: 0 });
  });

  it('moves up to the previous lane and clamps the index', () => {
    const state = mainState({ lane: 1, gameIndex: 0 });
    expect(reduceFocus(state, nav('up')).state).toMatchObject({ lane: 0, gameIndex: 0 });
  });

  it('bottom lane down is a no-op (no wrap)', () => {
    const state = mainState({ lane: 2 });
    const result = reduceFocus(state, nav('down'));
    expect(result.state).toMatchObject({ lane: 2 });
    expect(result.effects).toEqual([]);
  });

  it('handles a single-lane catalog: down is a no-op', () => {
    const state = mainState({ lanes: [4] });
    expect(reduceFocus(state, nav('down')).state).toMatchObject({ lane: 0 });
  });

  it('handles an empty lane without producing a negative index', () => {
    const state = mainState({ lanes: [0, 2] });
    expect(reduceFocus(state, nav('right')).state).toMatchObject({ lane: 0, gameIndex: 0 });
    expect(reduceFocus(state, nav('down')).state).toMatchObject({ lane: 1, gameIndex: 0 });
  });
});

describe('main mode — power button focus', () => {
  it('up from the first lane focuses the power button (no wrap to last lane)', () => {
    const result = reduceFocus(mainState({ lane: 0 }), nav('up'));
    expect(result.state).toMatchObject({ mode: 'main', powerFocus: true });
    expect(result.effects).toEqual([]);
  });

  it('up/left/right while power-focused keep the power button focused', () => {
    const focused = mainState({ lane: 1, gameIndex: 0, powerFocus: true });
    for (const direction of ['up', 'left', 'right'] as const) {
      expect(reduceFocus(focused, nav(direction)).state).toBe(focused);
    }
  });

  it('down from power focus returns to the lane card, keeping lane/index', () => {
    const focused = mainState({ lane: 1, gameIndex: 0, powerFocus: true });
    const result = reduceFocus(focused, nav('down'));
    expect(result.state).toMatchObject({ mode: 'main', lane: 1, gameIndex: 0, powerFocus: false });
  });

  it('ok on power focus opens the power dialog on cancel', () => {
    const focused = mainState({ powerFocus: true });
    expect(reduceFocus(focused, { type: 'ok' }).state).toMatchObject({
      mode: 'power',
      dialogFocus: 'cancel',
    });
  });

  it('back on power focus does nothing', () => {
    const focused = mainState({ powerFocus: true });
    expect(reduceFocus(focused, { type: 'back' }).state).toBe(focused);
  });
});

describe('main mode — open power dialog / launch', () => {
  it('power key opens the dialog with focus on cancel', () => {
    const result = reduceFocus(mainState({ dialogFocus: 'confirm' }), { type: 'power' });
    expect(result.state).toMatchObject({ mode: 'power', dialogFocus: 'cancel' });
    expect(result.effects).toEqual([]);
  });

  it('ok on a card enters launching and EMITS openGame (not executed)', () => {
    const result = reduceFocus(mainState({ lane: 1, gameIndex: 0 }), { type: 'ok' });
    expect(result.state.mode).toBe('launching');
    expect(result.effects).toEqual(['openGame']);
  });

  it('back in main does nothing', () => {
    const state = mainState();
    expect(reduceFocus(state, { type: 'back' }).state).toBe(state);
  });

  it('any-key in main does nothing', () => {
    const state = mainState();
    expect(reduceFocus(state, { type: 'any-key' }).state).toBe(state);
  });
});

describe('power dialog mode', () => {
  const dialog = (overrides: Partial<FocusMachineState> = {}) =>
    mainState({ mode: 'power', dialogFocus: 'cancel', ...overrides });

  it('right focuses confirm, left focuses cancel', () => {
    expect(reduceFocus(dialog(), nav('right')).state.dialogFocus).toBe('confirm');
    expect(reduceFocus(dialog({ dialogFocus: 'confirm' }), nav('left')).state.dialogFocus).toBe('cancel');
  });

  it('up/down are ignored in the dialog', () => {
    const state = dialog();
    expect(reduceFocus(state, nav('up')).state).toBe(state);
    expect(reduceFocus(state, nav('down')).state).toBe(state);
  });

  it('back closes the dialog back to main', () => {
    expect(reduceFocus(dialog({ dialogFocus: 'confirm' }), { type: 'back' }).state.mode).toBe('main');
  });

  it('ok on cancel closes the dialog back to main, no effects', () => {
    const result = reduceFocus(dialog(), { type: 'ok' });
    expect(result.state.mode).toBe('main');
    expect(result.effects).toEqual([]);
  });

  it('ok on confirm enters off and EMITS requestShutdown + screenOff', () => {
    const result = reduceFocus(dialog({ dialogFocus: 'confirm' }), { type: 'ok' });
    expect(result.state.mode).toBe('off');
    expect(result.effects).toEqual(['requestShutdown', 'screenOff']);
  });

  it('power key inside the dialog does nothing', () => {
    const state = dialog();
    expect(reduceFocus(state, { type: 'power' }).state).toBe(state);
  });

  it('any-key inside the dialog does nothing', () => {
    const state = dialog();
    expect(reduceFocus(state, { type: 'any-key' }).state).toBe(state);
  });
});

describe('launching mode', () => {
  const launching = (overrides: Partial<FocusMachineState> = {}) =>
    mainState({ mode: 'launching', ...overrides });

  it('back returns to main and EMITS closeLaunchOverlay', () => {
    const result = reduceFocus(launching(), { type: 'back' });
    expect(result.state.mode).toBe('main');
    expect(result.effects).toEqual(['closeLaunchOverlay']);
  });

  it('every other action is ignored while launching', () => {
    const state = launching();
    for (const event of [nav('up'), nav('down'), nav('left'), nav('right'), { type: 'ok' }, { type: 'power' }, { type: 'any-key' }] as FocusEvent[]) {
      expect(reduceFocus(state, event).state).toBe(state);
    }
  });

  it('a failed openGame effect-result dismisses the overlay', () => {
    const result = reduceFocus(launching(), { type: 'effect-result', effect: 'openGame', ok: false });
    expect(result.state.mode).toBe('main');
    expect(result.effects).toEqual(['closeLaunchOverlay']);
  });

  it('a successful openGame effect-result keeps the overlay open', () => {
    const state = launching();
    const result = reduceFocus(state, { type: 'effect-result', effect: 'openGame', ok: true });
    expect(result.state).toBe(state);
    expect(result.effects).toEqual([]);
  });
});

describe('off mode', () => {
  const off = (overrides: Partial<FocusMachineState> = {}) =>
    mainState({ mode: 'off', lane: 1, gameIndex: 0, ...overrides });

  const wakeEvents: FocusEvent[] = [
    { type: 'any-key' },
    { type: 'ok' },
    { type: 'back' },
    { type: 'power' },
    nav('up'),
    nav('down'),
    nav('left'),
    nav('right'),
  ];

  it('any event (including any-key) returns to main, preserving focus', () => {
    for (const event of wakeEvents) {
      const result = reduceFocus(off(), event);
      expect(result.state).toMatchObject({ mode: 'main', lane: 1, gameIndex: 0 });
      expect(result.effects).toEqual([]);
    }
  });

  it('effect-results are ignored in off mode', () => {
    const state = off();
    expect(reduceFocus(state, { type: 'effect-result', effect: 'requestShutdown', ok: true }).state).toBe(state);
  });
});

describe('focusEventForAction', () => {
  it('maps every semantic action to the matching event', () => {
    expect(focusEventForAction('left')).toEqual({ type: 'nav', direction: 'left' });
    expect(focusEventForAction('right')).toEqual({ type: 'nav', direction: 'right' });
    expect(focusEventForAction('up')).toEqual({ type: 'nav', direction: 'up' });
    expect(focusEventForAction('down')).toEqual({ type: 'nav', direction: 'down' });
    expect(focusEventForAction('ok')).toEqual({ type: 'ok' });
    expect(focusEventForAction('back')).toEqual({ type: 'back' });
    expect(focusEventForAction('power')).toEqual({ type: 'power' });
  });
});

describe('syncFocusState', () => {
  it('re-injects mode and lane bounds without losing focus bits', () => {
    const state = mainState();
    const synced = syncFocusState(state, { mode: 'power', lanes: [1, 2, 3] });
    expect(synced).toMatchObject({ mode: 'power', lanes: [1, 2, 3], powerFocus: false });
    expect(state.mode).toBe('main'); // original untouched
  });

  it('clamps lane and gameIndex to the new bounds', () => {
    const state = mainState({ lane: 2, gameIndex: 2, lanes: [3, 1, 3] });
    const synced = syncFocusState(state, { mode: 'main', lanes: [1] });
    expect(synced).toMatchObject({ lane: 0, gameIndex: 0 });
  });
});

describe('closing mode — close-game dialog', () => {
  const closingState = (overrides: Partial<FocusMachineState> = {}): FocusMachineState =>
    mainState({ mode: 'closing', dialogFocus: 'cancel', ...overrides });

  const menuRequested: FocusEvent = { type: 'menu-requested' };

  it('opens from every other mode, always focused on cancel', () => {
    for (const mode of ['main', 'launching', 'power', 'off'] as const) {
      const result = reduceFocus(mainState({ mode }), menuRequested);
      expect(result.state).toMatchObject({ mode: 'closing', dialogFocus: 'cancel' });
      expect(result.effects).toEqual([]);
    }
  });

  it('keeps the lane/card focus bits so the launcher resumes where it was', () => {
    const result = reduceFocus(mainState({ mode: 'main', lane: 2, gameIndex: 1, powerFocus: true }), menuRequested);
    expect(result.state).toMatchObject({ mode: 'closing', lane: 2, gameIndex: 1, powerFocus: true });
  });

  it('is a no-op when the dialog is already open (no double open)', () => {
    const open = closingState({ dialogFocus: 'confirm' });
    const result = reduceFocus(open, menuRequested);
    expect(result.state).toBe(open);
    expect(result.effects).toEqual([]);
  });

  it('left/right toggle the dialog buttons', () => {
    expect(reduceFocus(closingState(), nav('right')).state).toMatchObject({ dialogFocus: 'confirm' });
    expect(reduceFocus(closingState({ dialogFocus: 'confirm' }), nav('left')).state).toMatchObject({
      dialogFocus: 'cancel',
    });
    // Up/down do nothing inside the dialog.
    expect(reduceFocus(closingState(), nav('up')).effects).toEqual([]);
    expect(reduceFocus(closingState(), nav('up')).state).toMatchObject({ mode: 'closing', dialogFocus: 'cancel' });
  });

  it('back cancels without emitting anything', () => {
    const result = reduceFocus(closingState({ dialogFocus: 'confirm' }), { type: 'back' });
    expect(result.state).toMatchObject({ mode: 'main', dialogFocus: 'confirm' });
    expect(result.effects).toEqual([]);
  });

  it('ok on Cancel closes without emitting anything', () => {
    const result = reduceFocus(closingState(), { type: 'ok' });
    expect(result.state).toMatchObject({ mode: 'main' });
    expect(result.effects).toEqual([]);
  });

  it('ok on Confirm returns to main and emits closeGame', () => {
    const result = reduceFocus(closingState({ dialogFocus: 'confirm' }), { type: 'ok' });
    expect(result.state).toMatchObject({ mode: 'main', dialogFocus: 'confirm' });
    expect(result.effects).toEqual(['closeGame']);
  });

  it('other events are ignored while the dialog is open', () => {
    for (const event of [{ type: 'power' }, { type: 'ok' }, { type: 'any-key' }, { type: 'menu' }] as FocusEvent[]) {
      const open = closingState();
      const result = reduceFocus(open, event);
      if (event.type === 'ok') {
        // ok is meaningful (cancel), everything else must not touch the state.
        continue;
      }
      expect(result.state, event.type).toBe(open);
      expect(result.effects, event.type).toEqual([]);
    }
  });

  it('the raw menu action never opens the dialog in any mode', () => {
    for (const mode of ['main', 'launching', 'power', 'off'] as const) {
      const state = mainState({ mode });
      const result = reduceFocus(state, { type: 'menu' });
      expect(result.state.mode, mode).toBe(mode);
      expect(result.effects, mode).toEqual([]);
    }
  });

  it('maps the menu semantic action to the inert menu event', () => {
    expect(focusEventForAction('menu')).toEqual({ type: 'menu' });
  });
});

describe('clampFocusIndex', () => {
  it('clamps into [0, count-1] and maps empty lanes to 0', () => {
    expect(clampFocusIndex(-1, 3)).toBe(0);
    expect(clampFocusIndex(5, 3)).toBe(2);
    expect(clampFocusIndex(1, 3)).toBe(1);
    expect(clampFocusIndex(0, 0)).toBe(0);
    expect(clampFocusIndex(2, undefined)).toBe(0);
  });
});

describe('purity', () => {
  it('never mutates the input state', () => {
    const state = mainState({ lane: 1 });
    const snapshot = JSON.parse(JSON.stringify(state)) as FocusMachineState;
    reduceFocus(state, nav('down'));
    reduceFocus(state, { type: 'power' });
    reduceFocus(state, { type: 'ok' });
    expect(state).toEqual(snapshot);
  });

  it('returns effects only as data, with no other output channel', () => {
    // openGame is emitted as a string in `effects` — the reducer itself
    // performs no action beyond returning data.
    const result = reduceFocus(mainState(), { type: 'ok' });
    expect(result.effects).toEqual(['openGame']);
    expect(typeof result.state).toBe('object');
  });
});
