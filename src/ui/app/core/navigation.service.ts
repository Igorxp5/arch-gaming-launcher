/**
 * `NavigationService` — composition-layer glue between input, the pure
 * focus machine and the signals store.
 *
 * Routes every semantic press from `KeyboardService` (keyboard keys and,
 * from U06 on, controller input funneled through `dispatch()`) plus raw
 * unmapped keypresses into `reduceFocus`, mirrors the resulting state into
 * `LauncherStore` (`mode` + `focus`) and republishes the machine's EMITTED
 * effects on `effects$` for U05/U06 to execute. The machine itself stays
 * pure: this service is the only place that touches the store on its behalf.
 */
import { Injectable, inject } from '@angular/core';
import { Observable, Subject } from 'rxjs';
import type { ControllerAction } from '../../../contracts';
import { KeyboardService } from './keyboard.service';
import { LauncherStore } from './launcher-store';
import {
  focusEventForAction,
  initialFocusState,
  reduceFocus,
  syncFocusState,
  type FocusEffect,
  type FocusEvent,
  type FocusMachineState,
} from './focus-machine';

@Injectable({ providedIn: 'root' })
export class NavigationService {
  private readonly keyboard = inject(KeyboardService);
  private readonly store = inject(LauncherStore);

  private machineState = initialFocusState();
  private readonly emitted = new Subject<FocusEffect>();

  /** Effects emitted by the machine — executed by U05/U06, never here. */
  readonly effects$: Observable<FocusEffect> = this.emitted.asObservable();

  constructor() {
    this.keyboard.actions$.subscribe(({ action, phase }) => {
      if (phase !== 'press') return; // only key/edge presses navigate
      this.handleEvent(focusEventForAction(action));
    });
    this.keyboard.unknownKey$.subscribe(() => this.handleEvent({ type: 'any-key' }));
  }

  /** Read-only view of the current machine state. */
  get state(): Readonly<FocusMachineState> {
    return this.machineState;
  }

  /** Route a semantic controller/keyboard action into the machine. */
  handleAction(action: ControllerAction): void {
    this.handleEvent(focusEventForAction(action));
  }

  /**
   * Ask the machine for the close-game dialog. Driven by the server's
   * `game_menu_requested` event (BridgeService), never by the raw `menu`
   * action — the server is the one that knows a game is running.
   */
  requestGameMenu(): void {
    this.handleEvent({ type: 'menu-requested' });
  }

  /** Route one event through the machine and apply the outcome. */
  handleEvent(event: FocusEvent): void {
    const synced = syncFocusState(this.machineState, {
      mode: this.store.mode(),
      lanes: this.store.platforms().map((lane) => lane.games.length),
    });
    const { state, effects } = reduceFocus(synced, event);
    this.machineState = state;
    this.applyToStore(state);
    for (const effect of effects) this.emitted.next(effect);
  }

  /** Report the outcome of an executed effect back to the machine. */
  reportEffectResult(effect: FocusEffect, ok: boolean): void {
    this.handleEvent({ type: 'effect-result', effect, ok });
  }

  /** Re-synchronize lanes after the catalog changed. */
  syncLanes(): void {
    this.machineState = syncFocusState(this.machineState, {
      mode: this.store.mode(),
      lanes: this.store.platforms().map((lane) => lane.games.length),
    });
    this.applyToStore(this.machineState);
  }

  private applyToStore(state: FocusMachineState): void {
    this.store.setMode(state.mode);
    this.store.setFocus({
      lane: state.lane,
      gameIndex: state.gameIndex,
      powerFocus: state.powerFocus,
      dialogFocus: state.dialogFocus,
    });
  }
}
