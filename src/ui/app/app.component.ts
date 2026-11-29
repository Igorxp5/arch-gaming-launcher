import { Component, inject } from '@angular/core';
import { BackgroundComponent } from './components/background.component';
import { FooterComponent } from './components/footer.component';
import { HeaderComponent } from './components/header.component';
import { BridgeService } from './core/bridge.service';
import { LauncherStore } from './core/launcher-store';
import { NavigationService } from './core/navigation.service';

/**
 * Composition root of the launcher UI.
 *
 * Wires transport (via `BridgeService`) to the signals store and boots the
 * initial `list_games` request exactly once. Renders the persistent chrome
 * (background, header, footer) around the lane area that U04 replaces;
 * components read the store, never the transport.
 */
@Component({
  selector: 'app-root',
  imports: [BackgroundComponent, HeaderComponent, FooterComponent],
  template: `
    <app-background />
    <div class="app">
      <app-header />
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
      </main>
      <app-footer [controllers]="store.controllers()" />
    </div>
    @for (toast of store.toasts(); track toast.id) {
      <p class="toast" [class.toast-error]="toast.kind === 'error'">{{ toast.message }}</p>
    }
  `,
  styles: `
    :host {
      display: block;
      width: 100%;
      height: 100vh;
      color: var(--color-text, #e8e6e1);
      background: radial-gradient(circle at 30% 20%, #23262e 0%, #101216 60%);
    }

    .app {
      position: relative;
      z-index: 1;
      display: grid;
      grid-template-rows: auto 1fr auto;
      width: 100%;
      height: 100vh;
    }

    .launcher {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      min-height: 0;
      gap: 0.5rem;
    }

    .title {
      font-size: 2.5rem;
      letter-spacing: 0.08em;
    }

    .subtitle {
      color: var(--color-text-muted, #8b909c);
    }

    .toast {
      position: fixed;
      top: 7.5rem;
      right: 4rem;
      z-index: 15;
      padding: 0.7rem 1.4rem;
      border-radius: 0.5rem;
      background: var(--color-primary, #2f7bff);
    }

    .toast-error {
      background: var(--color-accent, #e05757);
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
