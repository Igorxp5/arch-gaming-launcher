/**
 * `EffectsService` — executes the effects EMITTED by the focus machine.
 *
 * `NavigationService` republishes machine effects on `effects$`; this
 * composition-layer service is the single executor:
 *
 * - `openGame`         → resolve the focused game id (store focus + catalog)
 *                        and send EXACTLY ONE `open_game` action. On success
 *                        nothing else happens — the server follows up with
 *                        `game_started`. On rejection the machine is notified
 *                        (it auto-dismisses the launching overlay) and the
 *                        error surfaces as a toast.
 * - `requestShutdown`  → send ONE `shutdown { confirm: true }`. On success
 *                        the machine is already in `off` (no-op); on
 *                        rejection a toast is pushed and the machine is
 *                        notified (it stays in `off` regardless).
 * - `closeLaunchOverlay` → UI-side cleanup only: the contract has no cancel
 *                        action, so there is nothing to send. No pending
 *                        state is kept, hence a documented no-op.
 * - `closeGame`          → send ONE `close_game { confirm: true }`. On success
 *                        nothing else happens — `game_closed` follows as a
 *                        server event. On rejection the error surfaces as a
 *                        toast (the game is still running; Menu can be tried
 *                        again).
 * - `screenOff`        → UI-side only: the machine already switched to the
 *                        off screen; blanking the physical display is the
 *                        shell's job (U09), not the UI's.
 *
 * Every awaited request is guarded so a rejected reply can NEVER become an
 * unhandled promise rejection — rejections always end up as toasts.
 */
import { Injectable, inject } from '@angular/core';
import type { FocusEffect } from './focus-machine';
import { LauncherStore } from './launcher-store';
import { NavigationService } from './navigation.service';
import { WsClientService } from './ws-client.service';

@Injectable({ providedIn: 'root' })
export class EffectsService {
  private readonly ws = inject(WsClientService);
  private readonly store = inject(LauncherStore);
  private readonly navigation = inject(NavigationService);

  constructor() {
    this.navigation.effects$.subscribe((effect) => this.execute(effect));
  }

  private execute(effect: FocusEffect): void {
    switch (effect) {
      case 'openGame':
        void this.openGame();
        return;
      case 'requestShutdown':
        void this.requestShutdown();
        return;
      case 'closeLaunchOverlay':
        // UI-side cleanup only: no cancel action exists in the contract and
        // no pending open state is kept, so there is nothing to do here.
        return;
      case 'closeGame':
        void this.closeGame();
        return;
      case 'screenOff':
        // UI-side only: the store mode already drives the off screen.
        return;
    }
  }

  /** Send exactly ONE `open_game` for the currently focused card. */
  private async openGame(): Promise<void> {
    const gameId = this.focusedGameId();
    if (gameId === null) {
      // Nothing to open (empty lane / power button): fail the effect so the
      // machine leaves `launching` again.
      this.navigation.reportEffectResult('openGame', false);
      return;
    }
    try {
      await this.ws.request('open_game', { gameId });
      // Success is just the acknowledgement — `game_started` (or
      // `game_open_failed`) follows as a server event and updates the store.
    } catch (err) {
      // The machine auto-dismisses the launching overlay on a failed effect.
      this.navigation.reportEffectResult('openGame', false);
      this.store.pushToast('error', describeError(err));
    }
  }

  /** Id of the game under the current store focus, or null. */
  private focusedGameId(): string | null {
    const { lane, gameIndex, powerFocus } = this.store.focus();
    if (powerFocus) return null;
    return this.store.platforms()[lane]?.games[gameIndex]?.id ?? null;
  }

  /** Send exactly ONE confirmed `shutdown` action. */
  private async requestShutdown(): Promise<void> {
    try {
      await this.ws.request('shutdown', { confirm: true });
      // Acknowledged: the machine already transitioned to `off` itself.
    } catch (err) {
      this.navigation.reportEffectResult('requestShutdown', false);
      this.store.pushToast('error', describeError(err));
    }
  }

  /**
   * Send exactly ONE confirmed `close_game`. The machine already left
   * `closing`; the teardown itself is reported by `game_closed`, which the
   * bridge turns into the closed toast and the cleared running state.
   */
  private async closeGame(): Promise<void> {
    // Remember the intent: a game the USER asked to close must not be reported
    // as "terminated by SIGTERM" (that is how we always kill it).
    this.store.setCloseRequestedGameId(this.store.runningGameId());
    try {
      await this.ws.request('close_game', { confirm: true });
    } catch (err) {
      // The game is still running: say so. The user can press Menu again.
      this.store.setCloseRequestedGameId(null);
      this.store.pushToast('error', describeError(err));
    }
  }
}

function describeError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
