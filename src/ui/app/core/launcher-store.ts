/**
 * `LauncherStore` — the single signals-based state container of the UI.
 *
 * Holds ONLY state (no business rules, no transport): the game catalog,
 * running-game id, UI mode, focus state, controller state and toasts/errors.
 * Core services write through the narrow update methods below; components
 * read the read-only signals. The focus machine (`focus-machine.ts`) owns
 * the transitions; `NavigationService` mirrors its state into `focus`/`mode`.
 */
import { Injectable, computed, signal } from '@angular/core';
import type {
  ControllerDeviceViewModel,
  ControllerInputPayload,
  GameViewModel,
  ListGamesResult,
  PlatformViewModel,
} from '../../../contracts';

/** UI modes (placeholder set; transitions owned by the U02 focus machine). */
export const LAUNCHER_MODES = ['main', 'launching', 'power', 'closing', 'off'] as const;
export type LauncherMode = (typeof LAUNCHER_MODES)[number];

/** Which dialog button the focus machine points at (power / close-game). */
export type DialogFocus = 'cancel' | 'confirm';

/** Focus state: focused lane/card, header power button and dialog button. */
export interface FocusState {
  lane: number;
  gameIndex: number;
  /** Header power button focused (main mode, reached via up from lane 0). */
  powerFocus: boolean;
  /** Focused button of the power / close-game dialog (those modes only). */
  dialogFocus: DialogFocus;
}

/** A user-visible toast / error message. */
export interface Toast {
  id: string;
  kind: 'info' | 'error';
  message: string;
}

let nextToastId = 0;

@Injectable({ providedIn: 'root' })
export class LauncherStore {
  private readonly _platforms = signal<PlatformViewModel[]>([]);
  private readonly _runningGameId = signal<string | null>(null);
  private readonly _loading = signal(true);
  private readonly _mode = signal<LauncherMode>('main');
  private readonly _focus = signal<FocusState>({
    lane: 0,
    gameIndex: 0,
    powerFocus: false,
    dialogFocus: 'cancel',
  });
  private readonly _controllers = signal<ControllerDeviceViewModel[]>([]);
  private readonly _lastControllerInput = signal<ControllerInputPayload | null>(null);
  private readonly _toasts = signal<Toast[]>([]);
  private readonly _closeRequestedGameId = signal<string | null>(null);

  // --- read-only signals ---------------------------------------------------

  /** Platform lanes with their games, in display order. */
  readonly platforms = this._platforms.asReadonly();
  /** Id of the running game, or null. */
  readonly runningGameId = this._runningGameId.asReadonly();
  /** True until the first `list_games` result lands. */
  readonly loading = this._loading.asReadonly();
  readonly mode = this._mode.asReadonly();
  readonly focus = this._focus.asReadonly();
  /** Connected controllers, ordered by device index. */
  readonly controllers = this._controllers.asReadonly();
  /** Most recent controller input (consumed by the U02 focus machine). */
  readonly lastControllerInput = this._lastControllerInput.asReadonly();
  readonly toasts = this._toasts.asReadonly();
  /**
   * Game id the USER asked to close (close-game dialog confirmed), or null.
   * Lets the closed toast read as "closed" instead of "terminated".
   */
  readonly closeRequestedGameId = this._closeRequestedGameId.asReadonly();

  /** Flat list of all games, in lane order. */
  readonly games = computed(() => this._platforms().flatMap((lane) => lane.games));

  /** Lookup by game id (built once per catalog change). */
  readonly gameById = computed(() => {
    const map = new Map<string, GameViewModel>();
    for (const lane of this._platforms()) {
      for (const game of lane.games) map.set(game.id, game);
    }
    return map;
  });

  // --- narrow update methods ------------------------------------------------

  /** Replace the catalog with a `list_games` result. */
  setCatalog(result: ListGamesResult): void {
    this._platforms.set(result.platforms);
    this._runningGameId.set(result.runningGameId);
    this._loading.set(false);
  }

  setLoading(loading: boolean): void {
    this._loading.set(loading);
  }

  setRunningGameId(gameId: string | null): void {
    this._runningGameId.set(gameId);
  }

  setMode(mode: LauncherMode): void {
    this._mode.set(mode);
  }

  setFocus(focus: Partial<FocusState>): void {
    this._focus.update((current) => ({ ...current, ...focus }));
  }

  addController(device: ControllerDeviceViewModel): void {
    this._controllers.update((devices) =>
      [...devices.filter((d) => d.index !== device.index), device].sort(
        (a, b) => a.index - b.index,
      ),
    );
  }

  removeController(index: number): void {
    this._controllers.update((devices) => devices.filter((d) => d.index !== index));
  }

  setControllerInput(input: ControllerInputPayload): void {
    this._lastControllerInput.set(input);
  }

  /** Record (or clear) which game the user asked to close. */
  setCloseRequestedGameId(gameId: string | null): void {
    this._closeRequestedGameId.set(gameId);
  }

  /** Append a toast and return its id. */
  pushToast(kind: Toast['kind'], message: string): string {
    const toast: Toast = { id: `toast-${nextToastId++}`, kind, message };
    this._toasts.update((toasts) => [...toasts, toast]);
    return toast.id;
  }

  dismissToast(id: string): void {
    this._toasts.update((toasts) => toasts.filter((toast) => toast.id !== id));
  }
}
