/**
 * `FooterComponent` — keyboard legend, gamepad legend and the
 * controller-connected badge.
 *
 * Visual values mirror the `footer` block of docs/UI_REFERENCE.html.
 * The reference switches legends with a `body.pad` global class; here the
 * same switch is driven by the `controllers` input (fed from
 * `LauncherStore.controllers()`), so no global DOM state is involved.
 */
import { Component, computed, input } from '@angular/core';
import type { ControllerDeviceViewModel } from '../../../contracts';

@Component({
  selector: 'app-footer',
  template: `
    <div class="legend kb" [class.hidden]="padConnected()">
      <div><span class="key">←↑↓→</span>Navigate</div>
      <div><span class="key">Enter</span>Select</div>
      <div><span class="key">Esc</span>Back</div>
      <div><span class="key">P</span>Power</div>
    </div>
    <div class="legend gp" [class.hidden]="!padConnected()">
      <div><span class="btn dpad">✥</span>Navigate</div>
      <div><span class="btn a">A</span>Select</div>
      <div><span class="btn b">B</span>Back</div>
      <div><span class="btn y">Y</span>Power</div>
    </div>
    <div class="conn" [class.hidden]="!padConnected()">
      <i></i><span>{{ badgeLabel() }}</span>
    </div>
  `,
  styles: `
    :host {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: var(--footer-padding);
      border-top: 0.1rem solid rgb(255 255 255 / 12%);
      background: rgb(0 0 0 / 35%);
      font-size: 1.25rem;
    }

    .legend {
      display: flex;
      gap: 2.4rem;
    }

    .legend div {
      display: flex;
      align-items: center;
      gap: 0.7rem;
    }

    .key {
      min-width: 2.2rem;
      height: 2.2rem;
      padding: 0 0.5rem;
      border-radius: 0.4rem;
      border: 0.12rem solid rgb(255 255 255 / 60%);
      display: inline-grid;
      place-items: center;
      font-size: 1rem;
      font-weight: 700;
    }

    .btn {
      width: 2.2rem;
      height: 2.2rem;
      border-radius: 50%;
      display: inline-grid;
      place-items: center;
      font-size: 1.1rem;
      font-weight: 800;
      color: #000;
    }

    .a {
      background: var(--color-btn-a);
    }

    .b {
      background: var(--color-btn-b);
      color: #fff;
    }

    .x {
      background: var(--color-btn-x);
      color: #fff;
    }

    .y {
      background: var(--color-btn-y);
    }

    .dpad {
      background: var(--color-dpad);
      color: #fff;
      font-size: 1rem;
    }

    .conn {
      display: flex;
      align-items: center;
      gap: 0.7rem;
      color: var(--color-primary-light);
      font-weight: 600;
    }

    .conn i {
      width: 0.9rem;
      height: 0.9rem;
      border-radius: 50%;
      background: var(--color-conn-dot);
      box-shadow: 0 0 0.8rem var(--color-conn-dot);
    }

    .hidden {
      display: none !important;
    }
  `,
})
export class FooterComponent {
  /** Connected controllers, ordered by device index (store-driven). */
  readonly controllers = input<readonly ControllerDeviceViewModel[]>([]);

  /** True while at least one gamepad is connected (replaces `body.pad`). */
  readonly padConnected = computed(() => this.controllers().length > 0);

  /** Badge text: "Controller connected" plus the connected device names. */
  readonly badgeLabel = computed(() => {
    const names = this.controllers().map((device) => device.name);
    return names.length === 0 ? 'Controller connected' : `Controller connected (${names.join(', ')})`;
  });
}
