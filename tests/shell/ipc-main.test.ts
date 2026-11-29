/**
 * Tests for the shell's main-process IPC wiring (U09b, U11b, B02): a renderer
 * quit, raise or lower request must reach the app-level handler every time,
 * and only the primary window may send it. No Electron is imported —
 * `ipcMain` is a fake.
 */
import { describe, expect, it, vi } from 'vitest';

import {
  LOWER_CHANNEL,
  QUIT_CHANNEL,
  RAISE_CHANNEL,
  registerShellIpc,
} from '../../src/shell/ipc-main.js';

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
  const onLower = vi.fn();
  const dispose = registerShellIpc({ ipcMain, getMainWindow, onQuit, onRaise, onLower } as never);
  return { ipcMain, onQuit, onRaise, onLower, dispose };
}

describe('registerShellIpc', () => {
  it('listens on the quit, raise and lower channels', () => {
    const { ipcMain } = setup();
    expect([...ipcMain.handlers.keys()]).toEqual([QUIT_CHANNEL, RAISE_CHANNEL, LOWER_CHANNEL]);
    expect(QUIT_CHANNEL).toBe('shell:quit');
    expect(RAISE_CHANNEL).toBe('shell:raise');
    expect(LOWER_CHANNEL).toBe('shell:lower');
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

  it('forwards a lower request from the primary window', () => {
    const { ipcMain, onLower } = setup();
    ipcMain.emit(LOWER_CHANNEL, { sender: { id: PRIMARY } });
    expect(onLower).toHaveBeenCalledTimes(1);
  });

  it('never collapses repeated lower requests', () => {
    const { ipcMain, onLower } = setup();
    ipcMain.emit(LOWER_CHANNEL, { sender: { id: PRIMARY } });
    ipcMain.emit(LOWER_CHANNEL, { sender: { id: PRIMARY } });
    expect(onLower).toHaveBeenCalledTimes(2);
  });

  it('ignores lower senders that are not the primary window', () => {
    const { ipcMain, onLower } = setup();
    ipcMain.emit(LOWER_CHANNEL, { sender: { id: PRIMARY + 1 } });
    expect(onLower).not.toHaveBeenCalled();
  });

  it('keeps raise and lower independent', () => {
    const { ipcMain, onRaise, onLower } = setup();
    ipcMain.emit(RAISE_CHANNEL, { sender: { id: PRIMARY } });
    expect(onLower).not.toHaveBeenCalled();
    ipcMain.emit(LOWER_CHANNEL, { sender: { id: PRIMARY } });
    expect(onRaise).toHaveBeenCalledTimes(1);
  });

  it('unregisters all channels again', () => {
    const { ipcMain, onQuit, onRaise, onLower, dispose } = setup();
    dispose();
    ipcMain.emit(QUIT_CHANNEL, { sender: { id: PRIMARY } });
    ipcMain.emit(RAISE_CHANNEL, { sender: { id: PRIMARY } });
    ipcMain.emit(LOWER_CHANNEL, { sender: { id: PRIMARY } });
    expect(onQuit).not.toHaveBeenCalled();
    expect(onRaise).not.toHaveBeenCalled();
    expect(onLower).not.toHaveBeenCalled();
    expect(ipcMain.handlers.get(QUIT_CHANNEL)).toHaveLength(0);
    expect(ipcMain.handlers.get(RAISE_CHANNEL)).toHaveLength(0);
    expect(ipcMain.handlers.get(LOWER_CHANNEL)).toHaveLength(0);
  });
});
