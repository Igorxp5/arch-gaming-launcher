/**
 * The fullscreen kiosk window (U09).
 *
 * Renderer hardening: `contextIsolation: true`, `sandbox: true` and a
 * read-only preload (`preload.js`, U09b) that exposes the frozen
 * `window.__GL_BRIDGE` with the server WS URL plus quit/raise intents. The
 * renderer gets no Node.js access at all: no `nodeIntegration`, no direct IPC.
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
 * @param {{ kiosk?: boolean, preload?: string | null, width?: number, height?: number }} [overrides]
 */
export function kioskWindowOptions(overrides = {}) {
  const kiosk = overrides.kiosk ?? process.env[WINDOWED_ENV_VAR] !== '1';
  const { kiosk: _kiosk, preload = null, width, height, ...rest } = overrides;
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
      ...(preload ? { preload } : {}),
    },
    ...rest,
  };
}

/**
 * How long the launcher stays pinned above a running fullscreen game (ms).
 * Long enough for the window manager to restack it, short enough that the
 * launcher does not keep stealing focus while the dialog is open.
 */
export const RAISE_PIN_MS = 250;

/**
 * Bring the launcher back above a running fullscreen game (U11b).
 *
 * The game owns the screen, so a plain `focus()` is not enough: the window is
 * pinned to the top, shown and focused, then unpinned shortly after. Every
 * call is tolerated on a fake/partial window (missing methods, already
 * destroyed), and a destroyed window is a no-op.
 *
 * @param {any} win the launcher BrowserWindow (or a fake in tests)
 * @param {number} [pinMs] how long to stay always-on-top
 * @returns {boolean} whether the window was raised
 */
export function raiseWindow(win, pinMs = RAISE_PIN_MS) {
  if (win === null || win === undefined) return false;
  if (typeof win.isDestroyed === 'function' && win.isDestroyed()) return false;

  // Pin before showing: on Linux the window manager only stacks a window
  // above a fullscreen one when it is already on top as it gets mapped.
  win.setAlwaysOnTop?.(true);
  win.show?.();
  win.focus?.();

  const release = setTimeout(() => {
    if (typeof win.isDestroyed === 'function' && win.isDestroyed()) return;
    win.setAlwaysOnTop?.(false);
  }, pinMs);
  // Never keep the shell alive just for the unpin.
  release.unref?.();

  return true;
}

/**
 * Create (but do not force-show) the kiosk window. It becomes visible on
 * `ready-to-show`.
 *
 * @param {{ url?: string | null, preload?: string | null, kiosk?: boolean, width?: number, height?: number }} [options]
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
