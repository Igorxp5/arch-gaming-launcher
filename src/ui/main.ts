import { ApplicationConfig, provideZoneChangeDetection } from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';

import { AppComponent } from './app/app.component';
import { socketUrlFromSearch } from './app/core/env';
import { SOCKET_URL } from './app/core/ws-client.service';

/**
 * The Electron shell (U09) passes the real server port as
 * `app://ui/index.html?ws=127.0.0.1:<port>`. When the parameter is absent
 * (plain `ng serve`), the `SOCKET_URL` token keeps its own default.
 */
const shellSocketUrl = socketUrlFromSearch(location.search);

export const appConfig: ApplicationConfig = {
  providers: [
    provideZoneChangeDetection({ eventCoalescing: true }),
    ...(shellSocketUrl === null
      ? []
      : [{ provide: SOCKET_URL, useValue: shellSocketUrl }]),
  ],
};

bootstrapApplication(AppComponent, appConfig).catch((err) =>
  console.error(err),
);
