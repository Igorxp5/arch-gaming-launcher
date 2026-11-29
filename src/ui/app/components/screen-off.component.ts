/**
 * `ScreenOffComponent` — the black "system is off" screen.
 *
 * Visual values mirror the `#off` block of docs/UI_REFERENCE.html: a fully
 * black screen (z-index 40) with a muted wake hint centered on it. The
 * component is pure presentation: the focus machine already wakes to `main`
 * on ANY semantic action or unmapped keypress (`any-key`), so this component
 * renders no controls and binds no listeners — it only exists while the
 * composition layer shows it (`store.mode() === 'off'`).
 */
import { Component } from '@angular/core';

@Component({
  selector: 'app-screen-off',
  template: `
    <div class="off" role="status" aria-live="polite">System is off — press any key to power on</div>
  `,
  styles: `
    :host {
      display: block;
    }

    /* Reference #off: near-black screen, muted hint centered. */
    .off {
      position: fixed;
      inset: 0;
      z-index: var(--z-off);
      display: grid;
      place-items: center;
      background: var(--color-off-bg);
      color: var(--color-off-text);
      font-size: 1.5rem;
    }
  `,
})
export class ScreenOffComponent {}
