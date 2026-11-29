/**
 * Tests for the shell's main-process IPC wiring (U09b, U11b): a renderer quit
 * or raise request must reach the app-level handler every time, and only the
 * primary window may send it. No Electron is imported — `ipcMain` is a fake.
 */
import { describe, expect, it, vi } from 'vitest';

import { QUIT_CHANNEL, RAISE_CHANNEL, registerShellIpc } from '../../src/shell/ipc-main.js';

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
  const onRaise = vi.fn();
  const dispose = registerShellIpc({ ipcMain, getMainWindow, onQuit, onRaise } as never);
  return { ipcMain, onQuit, onRaise, dispose };
}

describe('registerShellIpc', () => {
  it('listens on the quit and raise channels', () => {
    const { ipcMain } = setup();
    expect([...ipcMain.handlers.keys()]).toEqual([QUIT_CHANNEL, RAISE_CHANNEL]);
    expect(QUIT_CHANNEL).toBe('shell:quit');
    expect(RAISE_CHANNEL).toBe('shell:raise');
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

  it('ignores quit senders that are not the primary window', () => {
    const { ipcMain, onQuit } = setup();
    ipcMain.emit(QUIT_CHANNEL, { sender: { id: PRIMARY + 1 } });
    expect(onQuit).not.toHaveBeenCalled();
  });

  it('accepts any quit sender while no window exists yet', () => {
    const { ipcMain, onQuit } = setup(() => null);
    ipcMain.emit(QUIT_CHANNEL, { sender: { id: 1 } });
    expect(onQuit).toHaveBeenCalledTimes(1);
  });

  it('forwards a raise request from the primary window', () => {
    const { ipcMain, onRaise } = setup();
    ipcMain.emit(RAISE_CHANNEL, { sender: { id: PRIMARY } });
    expect(onRaise).toHaveBeenCalledTimes(1);
  });

  it('never collapses repeated raise requests', () => {
    const { ipcMain, onRaise } = setup();
    ipcMain.emit(RAISE_CHANNEL, { sender: { id: PRIMARY } });
    ipcMain.emit(RAISE_CHANNEL, { sender: { id: PRIMARY } });
    ipcMain.emit(RAISE_CHANNEL, { sender: { id: PRIMARY } });
    expect(onRaise).toHaveBeenCalledTimes(3);
  });

  it('ignores raise senders that are not the primary window', () => {
    const { ipcMain, onRaise } = setup();
    ipcMain.emit(RAISE_CHANNEL, { sender: { id: PRIMARY + 1 } });
    expect(onRaise).not.toHaveBeenCalled();
  });

  it('accepts any raise sender while no window exists yet', () => {
    const { ipcMain, onRaise } = setup(() => null);
    ipcMain.emit(RAISE_CHANNEL, { sender: { id: 1 } });
    expect(onRaise).toHaveBeenCalledTimes(1);
  });

  it('keeps quit and raise independent', () => {
    const { ipcMain, onQuit, onRaise } = setup();
    ipcMain.emit(RAISE_CHANNEL, { sender: { id: PRIMARY } });
    expect(onQuit).not.toHaveBeenCalled();
    ipcMain.emit(QUIT_CHANNEL, { sender: { id: PRIMARY } });
    expect(onRaise).toHaveBeenCalledTimes(1);
  });

  it('unregisters both channels again', () => {
    const { ipcMain, onQuit, onRaise, dispose } = setup();
    dispose();
    ipcMain.emit(QUIT_CHANNEL, { sender: { id: PRIMARY } });
    ipcMain.emit(RAISE_CHANNEL, { sender: { id: PRIMARY } });
    expect(onQuit).not.toHaveBeenCalled();
    expect(onRaise).not.toHaveBeenCalled();
    expect(ipcMain.handlers.get(QUIT_CHANNEL)).toHaveLength(0);
    expect(ipcMain.handlers.get(RAISE_CHANNEL)).toHaveLength(0);
  });
});
