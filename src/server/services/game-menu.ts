/**
 * Game-menu watcher — turns a Menu press into `game_menu_requested` (S8).
 *
 * The controller service reports every mapped button as `controller_input`;
 * the semantic action `menu` (js button 9, Start/Menu) is the in-game quit
 * request. This watcher is the only place that decides what a Menu press
 * MEANS on the server:
 *
 * ```
 * ControllerService ──controller_input──▶ GameMenuWatcher ──▶ ServerBus
 *                        (menu, press)      (game running?)     game_menu_requested
 * ```
 *
 * Rules (docs/PROTOCOL.md §`game_menu_requested`):
 * - only the initial `press` phase counts — held buttons auto-repeat
 *   (`repeat`) and `release` must never spam the UI with dialogs;
 * - a press while no game runs is ignored entirely: the launcher chrome has
 *   its own navigation and Menu means nothing there;
 * - at most one `game_menu_requested { gameId }` per qualifying press; the
 *   UI owns the confirmation dialog and sends `close_game` when the user
 *   confirms (see `GameSessionService.closeGame`).
 *
 * The running game is queried lazily through `runningGameId()` at press time,
 * so the watcher needs no lifecycle knowledge of its own and can never hold a
 * stale session.
 */
import type { ControllerInputPayload } from '../../contracts/events';
import type { ServerBus, Unsubscribe } from '../bus';
import { NOOP_LOGGER, type Logger } from '../transport/logger';

export interface GameMenuWatcherOptions {
  /** Bus to listen on (`controller_input`) and to publish `game_menu_requested` on. */
  bus: ServerBus;
  /** Id of the running game at press time, or null when none runs. */
  runningGameId: () => string | null;
  logger?: Logger;
}

/** Handle returned by {@link createGameMenuWatcher}. */
export interface GameMenuWatcher {
  /** Detach from the bus. Idempotent; safe to call more than once. */
  stop(): void;
}

/**
 * Attach the watcher to the bus. Everything is synchronous: the emitted event
 * is a direct consequence of the `controller_input` emission it listens to.
 */
export function createGameMenuWatcher(options: GameMenuWatcherOptions): GameMenuWatcher {
  const bus = options.bus;
  if (!bus || typeof bus.on !== 'function' || typeof bus.emit !== 'function') {
    throw new TypeError('GameMenuWatcher requires a ServerBus with on() and emit()');
  }
  if (typeof options.runningGameId !== 'function') {
    throw new TypeError('GameMenuWatcher requires a runningGameId() accessor');
  }
  const logger = options.logger ?? NOOP_LOGGER;

  const onControllerInput = (payload: ControllerInputPayload): void => {
    if (payload.action !== 'menu' || payload.phase !== 'press') return;
    const gameId = options.runningGameId();
    if (gameId === null) {
      logger.debug('menu pressed with no running game (ignored)', { index: payload.index });
      return;
    }
    logger.debug(`menu pressed while '${gameId}' runs → game_menu_requested`);
    bus.emit('game_menu_requested', { gameId });
  };

  let unsubscribe: Unsubscribe | null = bus.on('controller_input', onControllerInput);
  return {
    stop(): void {
      unsubscribe?.();
      unsubscribe = null;
    },
  };
}
