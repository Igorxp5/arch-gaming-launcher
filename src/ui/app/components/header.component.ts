/**
 * `HeaderComponent` — brand, live clock and focusable power button.
 *
 * Visual values mirror the `header` block of docs/UI_REFERENCE.html
 * (`.title`/`.clock`/`.power`, `.power.focus`). The component is passive:
 * `powerFocused` arrives from the composition layer (the U02 focus machine
 * drives it) and clicking the button only emits an intent. The clock is
 * driven by an injectable `ClockSource` so tests control time — the
 * component itself never creates timers.
 */
import { Component, DestroyRef, InjectionToken, Injectable, inject, input, output, signal } from '@angular/core';

/** Time source abstraction: "what time is it" + "notify me each second". */
export interface ClockSource {
  now(): Date;
  /** Register a per-second tick listener; returns the unsubscribe function. */
  subscribe(listener: () => void): () => void;
}

/** Default 1-second wall-clock source. The interval exists only while
 *  at least one subscriber is attached. */
@Injectable()
export class SystemClockSource implements ClockSource {
  private readonly listeners = new Set<() => void>();
  private interval: ReturnType<typeof setInterval> | null = null;

  now(): Date {
    return new Date();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    this.interval ??= setInterval(() => {
      for (const current of this.listeners) current();
    }, 1000);
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0 && this.interval !== null) {
        clearInterval(this.interval);
        this.interval = null;
      }
    };
  }
}

/** Injection point for the clock: composition/tests provide a fake here. */
export const CLOCK_SOURCE = new InjectionToken<ClockSource>('CLOCK_SOURCE', {
  providedIn: 'root',
  factory: () => new SystemClockSource(),
});

/** `HH:MM` in 24-hour form, matching the reference clock's tabular look. */
export function formatClock(date: Date): string {
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${hours}:${minutes}`;
}

@Component({
  selector: 'app-header',
  template: `
    <div class="brand">
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path
          d="M6.5 7h11A4.5 4.5 0 0 1 22 11.5v2.2c0 2-1.4 3.3-3 3.3-1.1 0-1.9-.5-2.6-1.4L15.2 14H8.8l-1.2 1.6c-.7.9-1.5 1.4-2.6 1.4-1.6 0-3-1.3-3-3.3v-2.2A4.5 4.5 0 0 1 6.5 7zM7 9.5v1H6v1.5h1v1h1.5v-1h1V10.5h-1v-1H7zm9.5.2a1 1 0 1 0 0 2 1 1 0 0 0 0-2zm2.3 1.8a1 1 0 1 0 0 2 1 1 0 0 0 0-2z"
        />
      </svg>
      <span>{{ brand() }}</span>
    </div>
    <div class="right">
      <div class="clock">{{ clockLabel() }}</div>
      <button
        type="button"
        class="power"
        [class.focus]="powerFocused()"
        aria-label="Power"
        (click)="powerSelected.emit()"
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12 3v9M6.3 6.8a8 8 0 1 0 11.4 0" />
        </svg>
      </button>
    </div>
  `,
  styles: `
    :host {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: var(--header-padding);
    }

    .brand {
      display: flex;
      align-items: center;
      gap: 1.1rem;
      font-size: 2.6rem;
      font-weight: 700;
      letter-spacing: 0.02em;
    }

    .brand svg {
      width: 3.4rem;
      height: 3.4rem;
      fill: var(--color-primary);
      filter: drop-shadow(0 0 0.6rem rgb(47 123 255 / 70%));
    }

    .right {
      display: flex;
      align-items: center;
      gap: 2rem;
    }

    .clock {
      font-size: 2.2rem;
      font-weight: 500;
      font-variant-numeric: tabular-nums;
    }

    .power {
      width: 3.8rem;
      height: 3.8rem;
      border-radius: 50%;
      border: 0.2rem solid rgb(255 255 255 / 35%);
      background: rgb(255 255 255 / 8%);
      display: grid;
      place-items: center;
      padding: 0;
      cursor: pointer;
      transition: 0.2s;
    }

    .power svg {
      width: 1.9rem;
      height: 1.9rem;
      stroke: #fff;
      fill: none;
      stroke-width: 2.4;
      stroke-linecap: round;
    }

    .power.focus {
      background: var(--color-primary);
      border-color: var(--color-primary-light);
      box-shadow: 0 0 1.6rem var(--color-primary);
      transform: scale(1.12);
    }
  `,
})
export class HeaderComponent {
  /** Brand text next to the logo (reference shows "Games"). */
  readonly brand = input('Games');
  /** Power-button focus state — driven by the U02 focus machine. */
  readonly powerFocused = input(false);
  /** Intent: the user activated the power button. */
  readonly powerSelected = output<void>();

  private readonly clock = inject(CLOCK_SOURCE);
  private readonly destroyRef = inject(DestroyRef);

  readonly clockLabel = signal(formatClock(this.clock.now()));

  constructor() {
    const unsubscribe = this.clock.subscribe(() => this.clockLabel.set(formatClock(this.clock.now())));
    this.destroyRef.onDestroy(unsubscribe);
  }
}
