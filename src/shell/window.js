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
 * Safety net for a lost `lower` (ms): if the renderer never reports the
 * close-game dialog closed (crash, dropped socket), the launcher unpins
 * itself after this long so it can never cover the game forever. The normal
 * dialog path unpins explicitly and immediately via {@link lowerWindow}.
 */
export const RAISE_SAFETY_MS = 120_000;

/** One safety timer per window; a re-raise replaces the pending unpin. */
const pendingUnpins = new WeakMap();

/**
 * Bring the launcher back above a running fullscreen game and KEEP it there
 * until {@link lowerWindow} says otherwise (U11b, B02).
 *
 * A plain `focus()` (and even a bare always-on-top toggle) does not restack
 * an already-mapped window above a fullscreen one on gamescope/XWayland: only
 * a window that is already pinned *as it gets mapped* is stacked on top. So
 * the window is pinned, remapped (`hide` + `show`) and focused. It stays
 * pinned — otherwise the game's next input re-raises it and hides the dialog
 * again — with a long watchdog as the only automatic unpin.
 *
 * Every call is tolerated on a fake/partial window (missing methods, already
 * destroyed), and a destroyed window is a no-op.
 *
 * @param {any} win the launcher BrowserWindow (or a fake in tests)
 * @param {number} [safetyMs] watchdog delay for a lost `lower`
 * @returns {boolean} whether the window was raised
 */
export function raiseWindow(win, safetyMs = RAISE_SAFETY_MS) {
  if (win === null || win === undefined) return false;
  if (typeof win.isDestroyed === 'function' && win.isDestroyed()) return false;

  // Pin before remapping: the window must already be on top as it maps.
  win.setAlwaysOnTop?.(true);
  win.hide?.();
  win.show?.();
  win.focus?.();

  const previous = pendingUnpins.get(win);
  if (previous !== undefined) clearTimeout(previous);
  const release = setTimeout(() => {
    pendingUnpins.delete(win);
    lowerWindow(win);
  }, safetyMs);
  // Never keep the shell alive just for the watchdog.
  release.unref?.();
  pendingUnpins.set(win, release);

  return true;
}

/**
 * Release the always-on-top pin {@link raiseWindow} applied, handing the
 * screen back to the game. A no-op on a destroyed or partial window.
 *
 * @param {any} win the launcher BrowserWindow (or a fake in tests)
 * @returns {boolean} whether the window was lowered
 */
export function lowerWindow(win) {
  if (win === null || win === undefined) return false;
  if (typeof win.isDestroyed === 'function' && win.isDestroyed()) return false;

  const pending = pendingUnpins.get(win);
  if (pending !== undefined) {
    clearTimeout(pending);
    pendingUnpins.delete(win);
  }
  win.setAlwaysOnTop?.(false);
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
