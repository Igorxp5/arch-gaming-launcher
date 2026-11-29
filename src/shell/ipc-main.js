/**
 * Main-process IPC wiring for the shell (U09b, U11b).
 *
 * Pure dependency injection — no `electron` import — so it is unit-testable
 * with a fake `ipcMain`. `main.js` calls it with the real `ipcMain`.
 *
 * The renderer only ever *requests* actions (`shell:quit`, `shell:raise`, see
 * `preload.js`); the main process decides what they mean: terminate the server
 * child then exit, or bring the launcher window back above a fullscreen game.
 * The renderer keeps no OS capability of its own.
 */

/** Channel the preload bridge sends a quit request on (must match preload.js). */
export const QUIT_CHANNEL = 'shell:quit';

/** Channel the preload bridge sends a raise request on (must match preload.js). */
export const RAISE_CHANNEL = 'shell:raise';

/**
 * Wire the shell's IPC channels.
 *
 * @param {{
 *   ipcMain: { on: (channel: string, handler: (event: any) => void) => unknown, removeListener?: (channel: string, handler: (event: any) => void) => unknown },
 *   getMainWindow?: () => any,
 *   onQuit: () => void,
 *   onRaise?: () => void,
 * }} deps
 * @returns {() => void} removes the registered listeners again
 */
export function registerShellIpc({ ipcMain, getMainWindow, onQuit, onRaise }) {
  // Only the primary window may drive the app lifecycle or the window stack.
  // With no window yet there is nothing to compare against, so accept.
  const fromPrimaryWindow = (event) => {
    const primary = typeof getMainWindow === 'function' ? getMainWindow() : null;
    if (primary && event && event.sender && primary.webContents) {
      return event.sender.id === primary.webContents.id;
    }
    return true;
  };

  const onShellQuit = (event) => {
    if (!fromPrimaryWindow(event)) return;
    // Every request is forwarded: quitting must never be debounced away.
    onQuit();
  };

  const onShellRaise = (event) => {
    if (!fromPrimaryWindow(event)) return;
    // Every request is forwarded: raising must never be debounced away.
    if (typeof onRaise === 'function') onRaise();
  };

  ipcMain.on(QUIT_CHANNEL, onShellQuit);
  ipcMain.on(RAISE_CHANNEL, onShellRaise);

  return () => {
    if (typeof ipcMain.removeListener === 'function') {
      ipcMain.removeListener(QUIT_CHANNEL, onShellQuit);
      ipcMain.removeListener(RAISE_CHANNEL, onShellRaise);
    }
  };
}
