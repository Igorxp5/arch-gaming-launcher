/**
 * `KeyboardService` — maps physical keydowns to semantic actions.
 *
 * Emits the same `ControllerAction` vocabulary the controller uses, so the
 * focus machine (U02) consumes keyboard and gamepad through one door.
 * Components may subscribe to `actions$`; only the composition layer wires
 * the emitted actions into intents.
 */
import { Injectable, NgZone, DestroyRef, inject } from '@angular/core';
import { Observable, Subject } from 'rxjs';
import type { ControllerAction, ControllerPhase } from '../../../contracts';

/** A semantic action with its input phase (keyboard is always `press`). */
export interface SemanticActionEvent {
  action: ControllerAction;
  phase: ControllerPhase;
}

/** Pure key → semantic action mapping (exported for tests). */
export const KEY_ACTION_MAP: Readonly<Record<string, ControllerAction>> = Object.freeze({
  ArrowLeft: 'left',
  ArrowRight: 'right',
  ArrowUp: 'up',
  ArrowDown: 'down',
  Enter: 'ok',
  ' ': 'ok',
  Escape: 'back',
  Backspace: 'back',
  p: 'power',
  P: 'power',
  // Start/Menu parity with js button 9: harmless in the launcher (the machine
  // ignores `menu`), the dialog is opened by the server's menu event.
  m: 'menu',
  M: 'menu',
});

/** Semantic action for a KeyboardEvent-like `key`, or null. */
export function semanticActionFor(key: string): ControllerAction | null {
  return Object.hasOwn(KEY_ACTION_MAP, key) ? KEY_ACTION_MAP[key]! : null;
}

@Injectable({ providedIn: 'root' })
export class KeyboardService {
  private readonly subject = new Subject<SemanticActionEvent>();
  private readonly unknownSubject = new Subject<string>();

  /** Semantic actions produced by keydowns and `dispatch()` calls. */
  readonly actions$: Observable<SemanticActionEvent> = this.subject.asObservable();

  /**
   * `key` values of keydowns with NO semantic mapping. The focus machine
   * uses this for the "press any key to power on" rule in off mode.
   */
  readonly unknownKey$: Observable<string> = this.unknownSubject.asObservable();

  constructor() {
    const zone = inject(NgZone);
    const destroyRef = inject(DestroyRef);

    // Run outside the zone: key events are high-frequency UI input; the
    // signal store does its own change notification.
    const remove = zone.runOutsideAngular(() => {
      const handler = (event: KeyboardEvent): void => {
        const action = semanticActionFor(event.key);
        if (action === null) {
          this.unknownSubject.next(event.key);
          return;
        }
        event.preventDefault();
        this.subject.next({ action, phase: 'press' });
      };
      window.addEventListener('keydown', handler);
      return () => window.removeEventListener('keydown', handler);
    });

    destroyRef.onDestroy(remove);
  }

  /**
   * Inject a semantic action programmatically (controller `controller_input`
   * events are routed here by the composition layer so both input sources
   * converge on `actions$`).
   */
  dispatch(action: ControllerAction, phase: 'press' | 'repeat' | 'release' = 'press'): void {
    this.subject.next({ action, phase });
  }
}
