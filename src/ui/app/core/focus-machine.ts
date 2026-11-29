/**
 * Focus machine — the PURE reducer behind all launcher navigation.
 *
 * No Angular imports, no side effects: given the current state and one
 * event it returns the next state plus zero or more EFFECTS the machine
 * only EMITS (they are executed elsewhere, by the composition layer via
 * `NavigationService.effects$` — ultimately U05/U06).
 *
 * ## State shape
 *
 * - `mode`:        UI mode — `main` (browse), `launching` (launch overlay),
 *                  `power` (power dialog), `closing` (close-game dialog) or
 *                  `off` (screen-off screen).
 * - `lane`:        index of the focused platform lane.
 * - `gameIndex`:   index of the focused card within that lane.
 * - `powerFocus`:  the header power button is focused (main mode only;
 *                  reached by pressing up from the first lane).
 * - `dialogFocus`: which dialog button is focused (`cancel`/`confirm`) —
 *                  shared by the power and the close-game dialog.
 * - `lanes`:       card count per lane, injected by the caller so the
 *                  machine can enforce bounds (mirrors the store catalog).
 *
 * ## Navigation rules (match `docs/UI_REFERENCE.html`)
 *
 * - left/right move within the lane bounds — NO wrap;
 * - up from lane 0 focuses the power button; up further is a no-op;
 * - down from the last lane is a no-op — NO wrap;
 * - from power focus, down returns to the lane's card, other directions
 *   keep the power button focused;
 * - entering a lane clamps `gameIndex` to that lane's last card;
 * - `ok` on a card opens the launch overlay (`openGame` effect); `ok` on
 *   the power button opens the power dialog focused on `cancel`;
 * - in the dialog: left/right toggle the buttons, `back` or `ok`+cancel
 *   close it, `ok`+confirm emits `requestShutdown` + `screenOff` and
 *   enters `off`;
 * - in `launching`, `back` returns to `main` and emits `closeLaunchOverlay`;
 * - in `off`, ANY semantic action (or unmapped keypress) returns to `main`;
 * - `menu-requested` (the server's `game_menu_requested`) enters `closing`
 *   from every other mode, focused on `cancel`; there it behaves exactly like
 *   the power dialog, and `ok`+confirm emits `closeGame`;
 * - the raw `menu` action is a no-op everywhere: only the server decides that
 *   a Menu press during a running game deserves a dialog.
 */
import type { ControllerAction } from '../../../contracts';

/** The UI modes the focus machine knows about. */
export const FOCUS_MODES = ['main', 'launching', 'power', 'closing', 'off'] as const;
export type FocusMode = (typeof FOCUS_MODES)[number];

/** D-pad / arrow directions. */
export type FocusDirection = 'up' | 'down' | 'left' | 'right';

/** Which button the power dialog focuses. */
export type DialogFocus = 'cancel' | 'confirm';

/** Complete machine state (see file header for semantics). */
export interface FocusMachineState {
  mode: FocusMode;
  lane: number;
  gameIndex: number;
  powerFocus: boolean;
  dialogFocus: DialogFocus;
  /** Card count per lane — bounds injected by the caller. */
  lanes: number[];
}

/** Events the machine consumes. */
export type FocusEvent =
  | { type: 'nav'; direction: FocusDirection }
  | { type: 'ok' }
  | { type: 'back' }
  | { type: 'power' }
  /**
   * The Start/Menu button (semantic action `menu`). A no-op in every mode:
   * the server decides what a press means and the close-game dialog is driven
   * by `game_menu_requested`, never by the raw action.
   */
  | { type: 'menu' }
  /**
   * The server asked for the close-game dialog (`game_menu_requested`): a Menu
   * press happened while a game was running. Driven by the composition layer,
   * never by the raw `menu` action.
   */
  | { type: 'menu-requested' }
  /** An unmapped keypress — only meaningful in `off` mode. */
  | { type: 'any-key' }
  /** Outcome of a previously emitted effect (executed outside the machine). */
  | { type: 'effect-result'; effect: FocusEffect; ok: boolean };

/** Side effects the machine EMITS but never executes. */
export const FOCUS_EFFECTS = [
  'openGame',
  'requestShutdown',
  'closeLaunchOverlay',
  'closeGame',
  'screenOff',
] as const;
export type FocusEffect = (typeof FOCUS_EFFECTS)[number];

/** Reduction result: next state plus the effects to run. */
export interface FocusMachineResult {
  state: FocusMachineState;
  effects: FocusEffect[];
}

/** Initial state: main mode, first lane/first card, no power focus. */
export function initialFocusState(lanes: number[] = []): FocusMachineState {
  return { mode: 'main', lane: 0, gameIndex: 0, powerFocus: false, dialogFocus: 'cancel', lanes };
}

/** Map a semantic controller/keyboard action to a machine event. */
export function focusEventForAction(action: ControllerAction): FocusEvent {
  switch (action) {
    case 'left':
    case 'right':
    case 'up':
    case 'down':
      return { type: 'nav', direction: action };
    case 'ok':
      return { type: 'ok' };
    case 'back':
      return { type: 'back' };
    case 'power':
      return { type: 'power' };
    case 'menu':
      return { type: 'menu' };
  }
}

/** Clamp an index into `[0, count - 1]`; empty lanes clamp to 0. */
export function clampFocusIndex(index: number, count: number | undefined): number {
  if (count === undefined || count <= 0) return 0;
  return Math.min(Math.max(index, 0), count - 1);
}

/**
 * Re-inject external truth (mode + lane bounds from the store) into the
 * machine state, keeping the focus bits. Used by the integration service
 * before every reduction so store-driven mode changes are respected.
 */
export function syncFocusState(
  state: FocusMachineState,
  sync: { mode: FocusMode; lanes: number[] },
): FocusMachineState {
  const lane = clampFocusIndex(state.lane, sync.lanes.length);
  const gameIndex = clampFocusIndex(state.gameIndex, sync.lanes[lane]);
  if (sync.mode === state.mode && lane === state.lane && gameIndex === state.gameIndex && sync.lanes === state.lanes) {
    return state;
  }
  return { ...state, mode: sync.mode, lane, gameIndex, lanes: sync.lanes };
}

/** Pure transition function. Never mutates `state`. */
export function reduceFocus(
  state: FocusMachineState,
  event: FocusEvent,
): FocusMachineResult {
  // The close-game request wins over every mode: it is the server reporting a
  // Menu press during a running game, and the user must always get the dialog.
  if (event.type === 'menu-requested') return requestCloseGame(state);

  switch (state.mode) {
    case 'off':
      return reduceOff(state, event);
    case 'launching':
      return reduceLaunching(state, event);
    case 'closing':
      return reduceCloseDialog(state, event);
    case 'power':
      return reducePowerDialog(state, event);
    case 'main':
      return reduceMain(state, event);
  }
}

// --- per-mode transitions ---------------------------------------------------

function noChange(state: FocusMachineState): FocusMachineResult {
  return { state, effects: [] };
}

/** Enter the close-game dialog, focused on Cancel (already open → no-op). */
function requestCloseGame(state: FocusMachineState): FocusMachineResult {
  if (state.mode === 'closing') return noChange(state);
  return { state: { ...state, mode: 'closing', dialogFocus: 'cancel' }, effects: [] };
}

/** Off screen: any key returns to main (state otherwise preserved). */
function reduceOff(state: FocusMachineState, event: FocusEvent): FocusMachineResult {
  if (event.type === 'effect-result' || event.type === 'menu') return noChange(state);
  return { state: { ...state, mode: 'main' }, effects: [] };
}

/** Launch overlay: only `back` (or a failed open) dismisses it. */
function reduceLaunching(state: FocusMachineState, event: FocusEvent): FocusMachineResult {
  if (event.type === 'back') {
    return { state: { ...state, mode: 'main' }, effects: ['closeLaunchOverlay'] };
  }
  if (event.type === 'effect-result' && event.effect === 'openGame' && !event.ok) {
    return { state: { ...state, mode: 'main' }, effects: ['closeLaunchOverlay'] };
  }
  return noChange(state);
}

/**
 * Close-game dialog: same rules as the power dialog, but confirming only asks
 * the server to stop the game (`closeGame` effect). Leaving `closing` on
 * confirm is optimistic — the real teardown is `game_closed`, which the
 * composition layer mirrors back into `main` (also when the game exits on its
 * own while the dialog is open), and a failed request surfaces as a toast.
 */
function reduceCloseDialog(
  state: FocusMachineState,
  event: FocusEvent,
): FocusMachineResult {
  if (event.type === 'nav') {
    if (event.direction === 'left') return { state: { ...state, dialogFocus: 'cancel' }, effects: [] };
    if (event.direction === 'right') return { state: { ...state, dialogFocus: 'confirm' }, effects: [] };
    return noChange(state);
  }
  if (event.type === 'back') {
    return { state: { ...state, mode: 'main' }, effects: [] };
  }
  if (event.type === 'ok') {
    if (state.dialogFocus === 'cancel') {
      return { state: { ...state, mode: 'main' }, effects: [] };
    }
    return { state: { ...state, mode: 'main' }, effects: ['closeGame'] };
  }
  return noChange(state);
}

/** Power dialog: left/right toggle, cancel closes, confirm powers off. */
function reducePowerDialog(
  state: FocusMachineState,
  event: FocusEvent,
): FocusMachineResult {
  if (event.type === 'nav') {
    if (event.direction === 'left') return { state: { ...state, dialogFocus: 'cancel' }, effects: [] };
    if (event.direction === 'right') return { state: { ...state, dialogFocus: 'confirm' }, effects: [] };
    return noChange(state);
  }
  if (event.type === 'back') {
    return { state: { ...state, mode: 'main' }, effects: [] };
  }
  if (event.type === 'ok') {
    if (state.dialogFocus === 'cancel') {
      return { state: { ...state, mode: 'main' }, effects: [] };
    }
    return {
      state: { ...state, mode: 'off' },
      effects: ['requestShutdown', 'screenOff'],
    };
  }
  return noChange(state);
}

/** Browse mode: lanes, cards, power button. */
function reduceMain(state: FocusMachineState, event: FocusEvent): FocusMachineResult {
  if (state.powerFocus) {
    // From the power button: only `down` goes back to the lane's card.
    if (event.type === 'nav' && event.direction === 'down') {
      return { state: { ...state, powerFocus: false }, effects: [] };
    }
    if (event.type === 'ok' || event.type === 'power') {
      return { state: { ...state, mode: 'power', dialogFocus: 'cancel' }, effects: [] };
    }
    return noChange(state);
  }

  switch (event.type) {
    case 'nav':
      return moveFocus(state, event.direction);
    case 'ok':
      return { state: { ...state, mode: 'launching' }, effects: ['openGame'] };
    case 'power':
      return { state: { ...state, mode: 'power', dialogFocus: 'cancel' }, effects: [] };
    case 'back':
    case 'any-key':
    case 'menu':
    // Already handled centrally in `reduceFocus`: a mode reducer never sees it.
    case 'menu-requested':
    case 'effect-result':
      return noChange(state);
  }
}

function moveFocus(state: FocusMachineState, direction: FocusDirection): FocusMachineResult {
  switch (direction) {
    case 'up': {
      if (state.lane <= 0) {
        // Up from the first lane focuses the header power button (no wrap).
        return { state: { ...state, powerFocus: true }, effects: [] };
      }
      const lane = state.lane - 1;
      return {
        state: { ...state, lane, gameIndex: clampFocusIndex(state.gameIndex, state.lanes[lane]) },
        effects: [],
      };
    }
    case 'down': {
      if (state.lane >= state.lanes.length - 1) return noChange(state); // no wrap
      const lane = state.lane + 1;
      return {
        state: { ...state, lane, gameIndex: clampFocusIndex(state.gameIndex, state.lanes[lane]) },
        effects: [],
      };
    }
    case 'left': {
      const gameIndex = clampFocusIndex(state.gameIndex - 1, state.lanes[state.lane]);
      if (gameIndex === state.gameIndex) return noChange(state);
      return { state: { ...state, gameIndex }, effects: [] };
    }
    case 'right': {
      const gameIndex = clampFocusIndex(state.gameIndex + 1, state.lanes[state.lane]);
      if (gameIndex === state.gameIndex) return noChange(state);
      return { state: { ...state, gameIndex }, effects: [] };
    }
  }
}
