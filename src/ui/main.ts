import { ApplicationConfig, provideZoneChangeDetection } from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';

import { AppComponent } from './app/app.component';
import { SOCKET_URL } from './app/core/ws-client.service';

/** The frozen surface the Electron shell's sandboxed preload exposes. */
interface ShellBridge {
  readonly wsUrl: string | null;
  readonly quit: () => void;
  /** Bring the launcher window back above a fullscreen game (U11b). */
  readonly raise?: () => void;
  /** Release that always-on-top pin again (B02). */
  readonly lower?: () => void;
}

declare global {
  interface Window {
    readonly __GL_BRIDGE?: ShellBridge;
  }
}

/**
 * The Electron shell tells the renderer which port the launcher server bound
 * through `window.__GL_BRIDGE` (see `src/shell/preload.js`). Without the
 * bridge — plain `ng serve` — the `SOCKET_URL` token keeps its own default.
 */
const bridgeWsUrl = window.__GL_BRIDGE?.wsUrl ?? null;

export const appConfig: ApplicationConfig = {
  providers: [
    provideZoneChangeDetection({ eventCoalescing: true }),
    ...(bridgeWsUrl === null
      ? []
      : [{ provide: SOCKET_URL, useValue: bridgeWsUrl }]),
  ],
};

bootstrapApplication(AppComponent, appConfig).catch((err) =>
  console.error(err),
);
