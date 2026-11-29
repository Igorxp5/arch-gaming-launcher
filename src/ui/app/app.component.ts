import { Component, inject } from '@angular/core';
import { BridgeService } from './core/bridge.service';
import { LauncherStore } from './core/launcher-store';
import { NavigationService } from './core/navigation.service';

/**
 * Composition root of the launcher UI.
 *
 * Wires transport (via `BridgeService`) to the signals store and boots the
 * initial `list_games` request exactly once. Renders a minimal placeholder
 * shell — the real header/lanes/overlays arrive in U03–U05 and read the
 * store, never the transport.
 */
@Component({
  selector: 'app-root',
  template: `
    <main class="launcher">
      <h1 class="title">arch-gaming-launcher</h1>
      <p class="subtitle">
        @if (store.loading()) {
          Loading catalog…
        } @else {
          {{ store.platforms().length }} platform(s) · {{ store.games().length }} game(s)
          @if (store.runningGameId(); as running) {
            · running: {{ running }}
          }
        }
      </p>
      @for (toast of store.toasts(); track toast.id) {
        <p class="toast" [class.toast-error]="toast.kind === 'error'">{{ toast.message }}</p>
      }
    </main>
  `,
  styles: `
    :host {
      display: block;
      width: 100%;
      height: 100vh;
      color: var(--color-text, #e8e6e1);
      background: radial-gradient(circle at 30% 20%, #23262e 0%, #101216 60%);
    }

    .launcher {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      height: 100%;
      gap: 0.5rem;
    }

    .title {
      font-size: 2.5rem;
      letter-spacing: 0.08em;
    }

    .subtitle {
      color: #8b909c;
    }

    .toast {
      padding: 0.25rem 0.75rem;
      border-radius: 4px;
      background: rgb(255 255 255 / 8%);
    }

    .toast-error {
      background: rgb(224 87 87 / 25%);
    }
  `,
})
export class AppComponent {
  readonly store = inject(LauncherStore);
  private readonly bridge = inject(BridgeService);

  constructor() {
    // Instantiate the navigation service so keyboard input reaches the
    // focus machine and its state lands in the store.
    inject(NavigationService);
  }

  ngOnInit(): void {
    // Boot: connect and request the catalog exactly once (guarded in the
    // bridge), so the shell renders as soon as the server replies.
    this.bridge.loadGames();
  }
}
