/**
 * Tests for the shell's main-process IPC wiring (U09b): a renderer quit request
 * must reach the app-level quit every time, and only the primary window may
 * send it. No Electron is imported — `ipcMain` is a fake.
 */
import { describe, expect, it, vi } from 'vitest';

import { QUIT_CHANNEL, registerShellIpc } from '../../src/shell/ipc-main.js';

interface FakeIpcMain {
  on: (channel: string, handler: (event: FakeEvent) => void) => void;
  removeListener: (channel: string, handler: (event: FakeEvent) => void) => void;
  handlers: Map<string, ((event: FakeEvent) => void)[]>;
  emit(channel: string, event: FakeEvent): void;
}

interface FakeEvent {
  sender: { id: number };
}

function makeFakeIpcMain(): FakeIpcMain {
  const handlers = new Map<string, ((event: FakeEvent) => void)[]>();
  return {
    handlers,
    on: (channel, handler) => {
      handlers.set(channel, [...(handlers.get(channel) ?? []), handler]);
    },
    removeListener: (channel, handler) => {
      handlers.set(channel, (handlers.get(channel) ?? []).filter((h) => h !== handler));
    },
    emit(channel, event) {
      for (const handler of handlers.get(channel) ?? []) handler(event);
    },
  };
}

const PRIMARY = 7;

function setup(getMainWindow: (() => unknown) | undefined = () => ({ webContents: { id: PRIMARY } })) {
  const ipcMain = makeFakeIpcMain();
  const onQuit = vi.fn();
  const dispose = registerShellIpc({ ipcMain, getMainWindow, onQuit } as never);
  return { ipcMain, onQuit, dispose };
}

describe('registerShellIpc', () => {
  it('listens on the quit channel', () => {
    const { ipcMain } = setup();
    expect([...ipcMain.handlers.keys()]).toEqual([QUIT_CHANNEL]);
    expect(QUIT_CHANNEL).toBe('shell:quit');
  });

  it('forwards a quit request from the primary window', () => {
    const { ipcMain, onQuit } = setup();
    ipcMain.emit(QUIT_CHANNEL, { sender: { id: PRIMARY } });
    expect(onQuit).toHaveBeenCalledTimes(1);
  });

  it('never collapses repeated quit requests', () => {
    const { ipcMain, onQuit } = setup();
    ipcMain.emit(QUIT_CHANNEL, { sender: { id: PRIMARY } });
    ipcMain.emit(QUIT_CHANNEL, { sender: { id: PRIMARY } });
    ipcMain.emit(QUIT_CHANNEL, { sender: { id: PRIMARY } });
    expect(onQuit).toHaveBeenCalledTimes(3);
  });

  it('ignores senders that are not the primary window', () => {
    const { ipcMain, onQuit } = setup();
    ipcMain.emit(QUIT_CHANNEL, { sender: { id: PRIMARY + 1 } });
    expect(onQuit).not.toHaveBeenCalled();
  });

  it('accepts any sender while no window exists yet', () => {
    const { ipcMain, onQuit } = setup(() => null);
    ipcMain.emit(QUIT_CHANNEL, { sender: { id: 1 } });
    expect(onQuit).toHaveBeenCalledTimes(1);
  });

  it('unregisters again', () => {
    const { ipcMain, onQuit, dispose } = setup();
    dispose();
    ipcMain.emit(QUIT_CHANNEL, { sender: { id: PRIMARY } });
    expect(onQuit).not.toHaveBeenCalled();
    expect(ipcMain.handlers.get(QUIT_CHANNEL)).toHaveLength(0);
  });
});
