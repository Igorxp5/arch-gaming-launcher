import { Component } from '@angular/core';

/**
 * Composition root of the launcher UI (U01 will turn this into the real
 * shell: store, WsClientService, keyboard service, focus machine).
 * Inline template/styles per the project convention.
 */
@Component({
  selector: 'app-root',
  template: `
    <main class="launcher">
      <h1 class="title">arch-gaming-launcher</h1>
      <p class="subtitle">UI scaffold ready — game lanes arrive in U04.</p>
    </main>
  `,
  styles: `
    :host {
      display: block;
      width: 100%;
      height: 100vh;
      color: #e8e6e1;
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
  `,
})
export class AppComponent {}
