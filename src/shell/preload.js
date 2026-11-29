/**
 * Sandboxed preload bridge (U09b).
 *
 * Loaded by `window.js` with `contextIsolation: true` and `sandbox: true`, so
 * this file is CommonJS (Electron compiles sandboxed preloads as CJS) and may
 * only use `electron`, `events`, `timers`, `url` and `util`.
 *
 * It exposes a frozen, minimal surface on the main world:
 *
 *   window.__GL_BRIDGE = {
 *     wsUrl: string | null,
 *     quit(): void,
 *     raise(): void,
 *     lower(): void,
 *   }
 *
 *  - `wsUrl` — the WebSocket URL of the launcher server. Primary source is the
 *    `GAMELAUNCHER_WS_PORT` env var the shell sets right before creating the
 *    window (preloads inherit the main process environment); the secondary
 *    source is the `?ws=` query parameter of the `app://ui/...` URL, which the
 *    shell also passes. No hard-coded port anywhere.
 *  - `quit()` — an intent, not a capability: it tells the MAIN process to
 *    terminate the shell (and with it the server child). The renderer keeps no
 *    process or file access of its own.
 *  - `raise()` — an intent to bring the launcher window back above a running
 *    fullscreen game (U11b, B02). The main process decides what "raise" means;
 *    the renderer gets no window control.
 *  - `lower()` — the counterpart of `raise()`: release the always-on-top pin
 *    once the close-game dialog is gone, handing the screen back to the game.
 */
const { contextBridge, ipcRenderer } = require('electron');

/** IPC channel the main process listens on for a quit request. */
const QUIT_CHANNEL = 'shell:quit';

/** IPC channel the main process listens on for a raise request. */
const RAISE_CHANNEL = 'shell:raise';

/** IPC channel the main process listens on for a lower request. */
const LOWER_CHANNEL = 'shell:lower';

/**
 * Derive the WS URL from a location search string (`?ws=host:port`,
 * `?ws=host` or a full `ws://`/`wss://` value). Null when unusable.
 */
function wsUrlFromSearch(search) {
  const raw = new URLSearchParams(search).get('ws');
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  const candidate = /^wss?:\/\//i.test(trimmed) ? trimmed : `ws://${trimmed}`;
  try {
    const url = new URL(candidate);
    if (url.hostname.length === 0) return null;
    const scheme = url.protocol.toLowerCase() === 'wss:' ? 'wss' : 'ws';
    return url.port.length > 0
      ? `${scheme}://${url.hostname}:${url.port}`
      : `${scheme}://${url.hostname}`;
  } catch {
    return null;
  }
}

/** The WS URL for the renderer, or null to let the UI keep its own default. */
function wsUrl() {
  const fromEnv = String((process.env && process.env.GAMELAUNCHER_WS_PORT) || '').trim();
  if (/^\d+$/.test(fromEnv)) return `ws://127.0.0.1:${fromEnv}`;
  return wsUrlFromSearch(typeof location === 'undefined' ? '' : location.search);
}

contextBridge.exposeInMainWorld('__GL_BRIDGE', Object.freeze({
  wsUrl: wsUrl(),
  quit: () => ipcRenderer.send(QUIT_CHANNEL),
  raise: () => ipcRenderer.send(RAISE_CHANNEL),
  lower: () => ipcRenderer.send(LOWER_CHANNEL),
}));
