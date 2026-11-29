/**
 * Main-process IPC wiring for the shell (U09b).
 *
 * Pure dependency injection — no `electron` import — so it is unit-testable
 * with a fake `ipcMain`. `main.js` calls it with the real `ipcMain`.
 *
 * The renderer only ever *requests* a quit (`shell:quit`, see `preload.js`);
 * the main process decides what that means: terminate the server child, then
 * exit. The renderer keeps no OS capability of its own.
 */

/** Channel the preload bridge sends a quit request on (must match preload.js). */
export const QUIT_CHANNEL = 'shell:quit';

/**
 * Wire the shell's IPC channels.
 *
 * @param {{
 *   ipcMain: { on: (channel: string, handler: (event: any) => void) => unknown, removeListener?: (channel: string, handler: (event: any) => void) => unknown },
 *   getMainWindow?: () => any,
 *   onQuit: () => void,
 * }} deps
 * @returns {() => void} removes the registered listeners again
 */
export function registerShellIpc({ ipcMain, getMainWindow, onQuit }) {
  const onShellQuit = (event) => {
    // Only the primary window may drive the app lifecycle.
    const primary = typeof getMainWindow === 'function' ? getMainWindow() : null;
    if (primary && event && event.sender && primary.webContents) {
      if (event.sender.id !== primary.webContents.id) return;
    }
    // Every request is forwarded: quitting must never be debounced away.
    onQuit();
  };

  ipcMain.on(QUIT_CHANNEL, onShellQuit);

  return () => {
    if (typeof ipcMain.removeListener === 'function') {
      ipcMain.removeListener(QUIT_CHANNEL, onShellQuit);
    }
  };
}
