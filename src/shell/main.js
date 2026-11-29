/**
 * Electron main entry — the arch-gaming-launcher shell (U09).
 *
 * Boot sequence:
 *  1. single-instance lock, `app` scheme privileges (must precede ready);
 *  2. `app.whenReady()`;
 *  3. spawn the launcher server (`dist/server/main.js`, cwd = repo root,
 *     `GAMELAUNCHER_PORT=0`) and await its `GAMELAUNCHER_READY` handshake;
 *  4. register the `app://` router with the assets dir from the handshake;
 *  5. open the fullscreen window loading `app://ui/index.html`, exposing the
 *     bound port to the renderer through the sandboxed preload bridge
 *     (`window.__GL_BRIDGE`, fed by `GAMELAUNCHER_WS_PORT`);
 *  6. on quit (window closed, `__GL_BRIDGE.quit()`, app quit) terminate the
 *     server child.
 *
 * The shell is a supervisor only: it never reads game data and never bypasses
 * the WebSocket contract (AGENTS.md §8).
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { app, dialog, ipcMain, protocol } from 'electron';

import { attachAppProtocol, buildUiUrl, registerAppSchemePrivileges } from './app-protocol.js';
import { registerShellIpc } from './ipc-main.js';
import { ServerProcess } from './server-process.js';
import { createKioskWindow } from './window.js';

const shellDir = path.dirname(fileURLToPath(import.meta.url));
/** Repo root: works for `electron src/shell/main.js` (dev and production). */
export const repoRoot = path.resolve(shellDir, '..', '..');
export const uiDir = path.join(repoRoot, 'dist', 'ui', 'browser');
export const serverEntry = path.join(repoRoot, 'dist', 'server', 'main.js');
/** Sandboxed preload exposing `window.__GL_BRIDGE` (see `preload.js`). */
export const preloadPath = path.join(shellDir, 'preload.js');

/** Env var carrying the bound WS port into the preload bridge. */
const WS_PORT_ENV_VAR = 'GAMELAUNCHER_WS_PORT';

const logger = {
  /* eslint-disable no-console */
  info: (message) => console.log(`[shell] ${message}`),
  warn: (message) => console.warn(`[shell] ${message}`),
  error: (message) => console.error(`[shell] ${message}`),
  /* eslint-enable no-console */
};

/** Launcher env vars forwarded to the server child (never invented here). */
const FORWARDED_ENV = ['GAMELAUNCHER_CONFIG', 'GAMELAUNCHER_DRY_RUN'];

function forwardedEnv() {
  /** @type {Record<string, string>} */
  const env = {};
  for (const key of FORWARDED_ENV) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  return env;
}

/** @type {ServerProcess | null} */
let serverProcess = null;
/** @type {import('electron').BrowserWindow | null} */
let window = null;
let stopping = false;
let smokeDone = false;

function showFatalError(title, error) {
  const message = error instanceof Error ? error.stack ?? error.message : String(error);
  logger.error(`${title}: ${message}`);
  if (app.isReady()) {
    dialog.showErrorBox(title, error instanceof Error ? error.message : message);
  }
}

/** Load (or reload) the UI for the freshly bound server port. */
function openUi(info) {
  // The preload bridge reads this (preloads inherit the main env), so the
  // renderer learns the real port before any renderer script runs.
  process.env[WS_PORT_ENV_VAR] = String(info.port);

  const url = buildUiUrl(info.port);
  if (window === null || window.isDestroyed()) {
    window = createKioskWindow({ url, preload: preloadPath });
    window.once('closed', () => {
      window = null;
    });
    window.webContents.on('did-finish-load', () => {
      logger.info(`ui loaded: ${url}`);
      if (process.env.GAMELAUNCHER_SMOKE === '1' && !smokeDone) {
        smokeDone = true;
        void smokeCheck(window);
      }
    });
  } else {
    // Server restarted: reuse the window and hand it the new port.
    void window.loadURL(url);
  }
}

/**
 * Headless verification hook (`GAMELAUNCHER_SMOKE=1`, for U10): wait until the
 * renderer has rendered the `list_games` result, report the card count and the
 * port the preload bridge exposed, then quit — which must also terminate the
 * server child.
 */
async function smokeCheck(target) {
  const deadline = Date.now() + 15_000;
  let cards = 0;
  while (Date.now() < deadline) {
    cards = await target.webContents.executeJavaScript(
      "document.querySelectorAll('app-game-card').length",
    );
    if (cards > 0) break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  const bridgeUrl = await target.webContents.executeJavaScript(
    "window.__GL_BRIDGE ? String(window.__GL_BRIDGE.wsUrl) : '<no bridge>'",
  );
  logger.info(`smoke: ${cards} game card(s) rendered; bridge wsUrl=${bridgeUrl}`);
  // Quit through the bridge when it exists: that also proves the
  // renderer → main quit intent terminates the app and the server child.
  const via = await target.webContents.executeJavaScript(
    'window.__GL_BRIDGE && typeof window.__GL_BRIDGE.quit === "function"' +
      ' ? (window.__GL_BRIDGE.quit(), "bridge") : "main"',
  );
  logger.info(`smoke: quitting via ${via}`);
  if (via !== 'bridge') quitApp();
}

function quitApp() {
  if (stopping) return;
  stopping = true;
  void (serverProcess?.quit() ?? Promise.resolve()).finally(() => app.quit());
}

async function run() {
  await app.whenReady();

  const missing = [uiDir, serverEntry].filter((candidate) => !existsSync(candidate));
  if (missing.length > 0) {
    showFatalError(
      'arch-gaming-launcher is not built',
      new Error(`missing ${missing.join(', ')} — run \`npm run build\` first (or use \`npm run dev\`)`),
    );
    app.quit();
    return;
  }

  // `getAssetsDir` is read per request: a server restart may report a new one.
  attachAppProtocol(
    { protocol },
    { uiDir, getAssetsDir: () => serverProcess?.info?.assetsDir ?? '' },
  );

  // Renderer quit requests (preload bridge) are handled here, in the main
  // process — the renderer itself can do nothing but ask.
  registerShellIpc({ ipcMain, getMainWindow: () => window, onQuit: quitApp });

  serverProcess = new ServerProcess({
    serverEntry,
    cwd: repoRoot,
    env: { GAMELAUNCHER_PORT: '0', ...forwardedEnv() },
    logger,
  });
  serverProcess.on('ready', (info) => openUi(info));
  serverProcess.on('restart', ({ attempt, reason }) =>
    logger.warn(`server restart ${attempt}: ${reason}`),
  );
  serverProcess.on('failed', ({ error }) => {
    showFatalError('The launcher server stopped working', error);
    quitApp();
  });

  try {
    // The `ready` handler opens the window; a restart re-opens/reloads it.
    await serverProcess.start();
  } catch (error) {
    showFatalError('The launcher server failed to start', error);
    app.quit();
    return;
  }

  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', (event) => {
    if (stopping) return;
    // Terminate the server child BEFORE the app actually exits.
    event.preventDefault();
    quitApp();
  });
}

if (!app.requestSingleInstanceLock()) {
  logger.warn('another launcher instance holds the lock — exiting');
  app.quit();
} else {
  registerAppSchemePrivileges(protocol);

  app.on('second-instance', () => {
    if (window !== null && !window.isDestroyed()) window.focus();
  });

  // Kiosk hardening for any future webContents.
  app.on('web-contents-created', (_event, contents) => {
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', (event, targetUrl) => {
      if (!targetUrl.startsWith('app://ui/')) event.preventDefault();
    });
  });

  // Ctrl+C / kill on the shell process must still reap the server child.
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
      quitApp();
      setTimeout(() => process.exit(0), 200).unref?.();
    });
  }

  run().catch((error) => {
    showFatalError('arch-gaming-launcher shell failed', error);
    app.quit();
  });
}
