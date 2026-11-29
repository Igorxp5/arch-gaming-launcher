/**
 * `ToastComponent` — transient info/error messages.
 *
 * Visual values mirror the `#toast` block of docs/UI_REFERENCE.html: a small
 * rounded pill fixed at the top-right (z-index 15), blue for info and red
 * (`--color-accent`) for errors, with a short fade-in. Multiple toasts stack
 * vertically.
 *
 * The component reads `LauncherStore.toasts()` and dismisses each toast
 * itself after `TOAST_TTL_MS` (the reference hides the controller toast
 * after 1800 ms). Timers never live in the component: scheduling goes
 * through the injectable `TOAST_TIMER` seam (same pattern as the header's
 * `CLOCK_SOURCE`), so tests control time and no real timer is created.
 *
 * Toast CONTENT is pushed by the composition layer (U06 pushes controller
 * connect/error toasts from server events); this component only owns the
 * dismissal lifecycle.
 */
import { Component, DestroyRef, Injectable, InjectionToken, effect, inject } from '@angular/core';
import { LauncherStore } from '../core/launcher-store';

/** How long a toast stays visible (reference hides it after 1800 ms). */
export const TOAST_TTL_MS = 1800;

/** Timer seam: run `callback` after `delayMs`, returning a cancel function. */
export interface ToastTimer {
  schedule(callback: () => void, delayMs: number): () => void;
}

/** Default `setTimeout`-backed timer. Only used outside tests. */
@Injectable()
export class SystemToastTimer implements ToastTimer {
  schedule(callback: () => void, delayMs: number): () => void {
    const handle = setTimeout(callback, delayMs);
    return () => clearTimeout(handle);
  }
}

/** Injection point for the dismissal timer: tests provide a fake here. */
export const TOAST_TIMER = new InjectionToken<ToastTimer>('TOAST_TIMER', {
  providedIn: 'root',
  factory: () => new SystemToastTimer(),
});

@Component({
  selector: 'app-toast',
  template: `
    @for (toast of store.toasts(); track toast.id) {
      <p class="toast" [class.toast-error]="toast.kind === 'error'">{{ toast.message }}</p>
    }
  `,
  styles: `
    :host {
      position: fixed;
      top: 7.5rem;
      right: 4rem;
      z-index: var(--z-toast);
      display: flex;
      flex-direction: column;
      align-items: flex-end;
      gap: 0.6rem;
      pointer-events: none;
    }

    /* Reference #toast: rounded blue pill. */
    .toast {
      margin: 0;
      padding: 0.7rem 1.4rem;
      border-radius: 0.5rem;
      font-size: 1.2rem;
      background: var(--color-primary);
      animation: toast-fade 0.3s both;
    }

    .toast-error {
      background: var(--color-accent);
    }

    @keyframes toast-fade {
      from {
        opacity: 0;
      }
      to {
        opacity: 1;
      }
    }
  `,
})
export class ToastComponent {
  readonly store = inject(LauncherStore);

  private readonly timer = inject(TOAST_TIMER);
  private readonly destroyRef = inject(DestroyRef);
  /** Cancellation of the dismissal timer scheduled for each live toast id. */
  private readonly scheduled = new Map<string, () => void>();

  constructor() {
    // Every new toast gets its dismissal timer; toasts that disappear
    // (dismissed elsewhere) have their pending timer cancelled.
    effect(() => {
      const toasts = this.store.toasts();
      const live = new Set(toasts.map((toast) => toast.id));

      for (const toast of toasts) {
        if (this.scheduled.has(toast.id)) continue;
        const cancel = this.timer.schedule(
          () => this.store.dismissToast(toast.id),
          TOAST_TTL_MS,
        );
        this.scheduled.set(toast.id, cancel);
      }

      for (const [id, cancel] of this.scheduled) {
        if (!live.has(id)) {
          this.scheduled.delete(id);
          cancel();
        }
      }
    });

    this.destroyRef.onDestroy(() => {
      for (const cancel of this.scheduled.values()) cancel();
      this.scheduled.clear();
    });
  }
}
