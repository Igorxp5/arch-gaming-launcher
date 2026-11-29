/**
 * The fullscreen kiosk window (U09).
 *
 * Renderer hardening: `contextIsolation: true`, `nodeIntegration: false`,
 * `sandbox: true` and NO preload script. The WS port reaches the renderer
 * through the `?ws=` query parameter of the `app://ui/index.html` URL (see
 * `buildUiUrl` in `app-protocol.js` and `src/ui/main.ts`) — one channel, no
 * bridge to keep in sync, and the renderer stays a pure WS client.
 *
 * `GAMELAUNCHER_WINDOWED=1` (or `{ kiosk: false }`) disables kiosk/fullscreen
 * for development on a desktop session.
 */
import process from 'node:process';
import { BrowserWindow } from 'electron';

/** Env flag that turns the kiosk/fullscreen behaviour off (dev convenience). */
export const WINDOWED_ENV_VAR = 'GAMELAUNCHER_WINDOWED';

/**
 * BrowserWindow options for the launcher: frameless, fullscreen, hidden until
 * `ready-to-show` so the user never sees a blank flash.
 *
 * @param {{ kiosk?: boolean, width?: number, height?: number }} [overrides]
 */
export function kioskWindowOptions(overrides = {}) {
  const kiosk = overrides.kiosk ?? process.env[WINDOWED_ENV_VAR] !== '1';
  const { kiosk: _kiosk, width, height, ...rest } = overrides;
  return {
    frame: false,
    fullscreen: kiosk,
    kiosk,
    show: false,
    width: width ?? 1280,
    height: height ?? 720,
    backgroundColor: '#05060a',
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
    ...rest,
  };
}

/**
 * Create (but do not force-show) the kiosk window. It becomes visible on
 * `ready-to-show`.
 *
 * @param {{ url?: string | null, kiosk?: boolean, width?: number, height?: number }} [options]
 * @returns {import('electron').BrowserWindow}
 */
export function createKioskWindow({ url = null, ...overrides } = {}) {
  const window = new BrowserWindow(kioskWindowOptions(overrides));

  window.once('ready-to-show', () => window.show());
  window.setMenuBarVisibility(false);
  window.removeMenu?.();

  // Kiosk hardening: no popups, no navigation away from the app UI.
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, targetUrl) => {
    if (!targetUrl.startsWith('app://ui/')) event.preventDefault();
  });

  if (url !== null) void window.loadURL(url);
  return window;
}
