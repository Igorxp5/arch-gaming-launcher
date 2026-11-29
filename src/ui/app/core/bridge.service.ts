/**
 * `BridgeService` — maps transport traffic to store updates.
 *
 * Subscribes to the parsed event stream of `WsClientService` and writes the
 * resulting state into `LauncherStore`: catalog, running game, overlay mode
 * (the composition layer owns store-mode changes like closing the launch
 * overlay on `game_started`), controller list, toasts — and routes
 * `controller_input` presses/repeats into `NavigationService` so gamepad
 * input navigates through the SAME focus machine as the keyboard — except
 * while a game runs, where only the close-game dialog may be driven (B01).
 * Exposes the boot action (`loadGames`) plus `refreshGames`, which the
 * reconnect watcher also uses: after the socket has been up, dropped and
 * come back up, the catalog is re-requested exactly once per reconnect.
 * Components never talk to the transport — they read the store, and machine
 * effects are executed by `EffectsService`.
 */
import { Injectable, effect, inject } from '@angular/core';
import type { GameClosedPayload, ListGamesResult } from '../../../contracts';
import { LauncherStore } from './launcher-store';
import { NavigationService } from './navigation.service';
import { WsClientService, type ServerEvent } from './ws-client.service';

@Injectable({ providedIn: 'root' })
export class BridgeService {
  private readonly ws = inject(WsClientService);
  private readonly store = inject(LauncherStore);
  private readonly navigation = inject(NavigationService);
  private booted = false;

  constructor() {
    this.ws.events$.subscribe((event) => this.applyEvent(event));
    this.watchReconnects();
    this.watchCloseDialogPin();
  }

  /** Connect the socket and request the catalog — exactly once per boot. */
  loadGames(): void {
    if (this.booted) return;
    this.booted = true;
    this.ws.connect();
    void this.refreshGames();
  }

  /** Re-request the catalog without the once-guard (used after reconnects). */
  async refreshGames(): Promise<void> {
    this.store.setLoading(true);
    try {
      const result: ListGamesResult = await this.ws.request('list_games', {});
      this.store.setCatalog(result);
    } catch (err) {
      this.store.setLoading(false);
      this.store.pushToast('error', describeError(err));
    }
  }

  /**
   * U01 follow-up: watch the transport's `connected()` signal and refresh
   * the catalog ONCE per reconnect — i.e. on every false→true transition
   * that happens after the socket has already been up once (the initial
   * connection is covered by `loadGames`).
   */
  private watchReconnects(): void {
    let everConnected = false;
    let wasConnected = false;
    effect(() => {
      const connected = this.ws.connected();
      if (connected && everConnected && !wasConnected) void this.refreshGames();
      wasConnected = connected;
      if (connected) everConnected = true;
    });
  }

  /**
   * Keep the shell's always-on-top pin in sync with the close-game dialog:
   * `game_menu_requested` raises (see `applyEvent`), and leaving `closing` —
   * whatever the route (cancel, confirm, the game exiting on its own) — must
   * release the pin again, or the launcher covers the game forever (B02).
   */
  private watchCloseDialogPin(): void {
    let open = false;
    effect(() => {
      const isOpen = this.store.mode() === 'closing';
      if (open && !isOpen) lowerShellWindow();
      open = isOpen;
    });
  }

  private applyEvent(event: ServerEvent): void {
    switch (event.event) {
      case 'game_started':
        this.store.setRunningGameId(event.payload.gameId);
        // Closing the launch overlay on start is a composition-layer mode
        // change; NavigationService treats the store mode as truth. Only
        // from `launching`, though: a broadcast must never tear down the
        // power dialog or wake the off screen (same guard as the
        // game_open_failed fallback below).
        if (this.store.mode() === 'launching') this.store.setMode('main');
        this.store.pushToast('info', `${this.titleFor(event.payload.gameId)} started`);
        break;
      case 'game_closed':
        this.store.setRunningGameId(null);
        // The close-game dialog is only about the running game: once it is
        // gone there is nothing left to confirm. (Confirming already leaves
        // `closing`; this also covers a game that exits on its own.)
        if (this.store.mode() === 'closing') this.store.setMode('main');
        this.pushClosedToast(event.payload);
        break;
      case 'game_menu_requested':
        // A Menu press during a running game, decided by the server: raise the
        // launcher above the game and ask the user what to do.
        raiseShellWindow();
        this.navigation.requestGameMenu();
        break;
      case 'game_open_failed':
        this.store.setRunningGameId(null);
        // Fallback overlay close: usually the failed `open_game` reply (or
        // this event) already left `launching`; be idempotent about it.
        if (this.store.mode() === 'launching') this.store.setMode('main');
        this.store.pushToast('error', event.payload.message);
        break;
      case 'controller_connected':
        this.store.addController(event.payload.device);
        this.store.pushToast('info', `Controller connected: ${event.payload.device.name}`);
        break;
      case 'controller_disconnected':
        this.store.removeController(event.payload.index);
        break;
      case 'controller_input':
        this.store.setControllerInput(event.payload);
        // While a game runs, the gamepad belongs to the GAME: the launcher is
        // hidden behind it, and letting the same presses drive the invisible
        // UI once reached the power dialog through an ordinary in-game button
        // sequence and shut the machine down (B01 regression). The only
        // launcher surface a pad may drive during a game is the close-game
        // dialog; the Menu press itself is decided server-side and arrives
        // as `game_menu_requested`, so dropping it here is safe.
        if (this.store.runningGameId() !== null && this.store.mode() !== 'closing') break;
        // Presses AND repeats navigate (held D-pad auto-repeat); release
        // phases are ignored, mirroring keydown-only keyboard input.
        if (event.payload.phase !== 'release') {
          this.navigation.handleAction(event.payload.action);
        }
        break;
    }
  }

  /** Game title for a toast, falling back to the raw id. */
  private titleFor(gameId: string): string {
    return this.store.gameById().get(gameId)?.title ?? gameId;
  }

  /** Graceful exits toast as info; crashes/signals as error. */
  private pushClosedToast(payload: GameClosedPayload): void {
    const title = this.titleFor(payload.gameId);
    const duration = formatDuration(payload.durationMs);
    if (this.store.closeRequestedGameId() === payload.gameId) {
      // The user closed it through the dialog: the SIGTERM we sent is not a
      // crash, so report the same neutral wording as a graceful exit.
      this.store.setCloseRequestedGameId(null);
      this.store.pushToast('info', `${title} closed after ${duration}`);
    } else if (payload.signal !== null) {
      this.store.pushToast('error', `${title} was terminated by ${payload.signal} after ${duration}`);
    } else if (payload.exitCode !== 0) {
      this.store.pushToast('error', `${title} exited with code ${payload.exitCode} after ${duration}`);
    } else {
      this.store.pushToast('info', `${title} closed after ${duration}`);
    }
  }
}

function describeError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Ask the Electron shell to lift the launcher window above the running game
 * (`src/shell/preload.js` exposes `raise`, `ipc-main.js` handles `shell:raise`).
 * Outside the shell (`ng serve`) there is no bridge at all, hence the fully
 * guarded, structural access: the dialog itself does not depend on it.
 */
function raiseShellWindow(): void {
  shellBridge()?.raise?.();
}

/**
 * Ask the shell to release that pin again (`shell:lower`) once the close-game
 * dialog is gone, so the game is visible and unpin-covered again.
 */
function lowerShellWindow(): void {
  shellBridge()?.lower?.();
}

interface ShellBridgeLike {
  raise?: () => void;
  lower?: () => void;
}

function shellBridge(): ShellBridgeLike | undefined {
  return (window as { __GL_BRIDGE?: ShellBridgeLike }).__GL_BRIDGE;
}

/** Format a run time as `45s` or `2m 03s`. */
function formatDuration(ms: number): string {
  const totalSeconds = Math.round(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes === 0) return `${totalSeconds}s`;
  return `${minutes}m ${String(seconds).padStart(2, '0')}s`;
}
