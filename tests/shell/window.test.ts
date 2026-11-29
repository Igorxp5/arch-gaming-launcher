/**
 * Tests for `raiseWindow` (U11b): the launcher must come back above a running
 * fullscreen game — shown, focused and briefly always-on-top — and a destroyed
 * window must be a silent no-op. No Electron is imported: `electron` is mocked
 * and the window is a fake.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ BrowserWindow: class {} }));

import { RAISE_PIN_MS, raiseWindow } from '../../src/shell/window.js';

interface FakeWindow {
  isDestroyed: () => boolean;
  show: () => void;
  focus: () => void;
  setAlwaysOnTop: (onTop: boolean) => void;
}

function makeWindow() {
  const calls: string[] = [];
  const win: FakeWindow = {
    isDestroyed: vi.fn(() => false),
    show: vi.fn(() => calls.push('show')),
    focus: vi.fn(() => calls.push('focus')),
    setAlwaysOnTop: vi.fn((onTop: boolean) => calls.push(`alwaysOnTop:${String(onTop)}`)),
  };
  return { win, calls };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('raiseWindow', () => {
  it('pins, shows and focuses the window, then unpins it again', () => {
    const { win, calls } = makeWindow();

    expect(raiseWindow(win)).toBe(true);
    expect(calls).toEqual(['alwaysOnTop:true', 'show', 'focus']);

    vi.advanceTimersByTime(RAISE_PIN_MS - 1);
    expect(calls).toEqual(['alwaysOnTop:true', 'show', 'focus']);

    vi.advanceTimersByTime(1);
    expect(calls).toEqual(['alwaysOnTop:true', 'show', 'focus', 'alwaysOnTop:false']);
  });

  it('honours an explicit pin duration', () => {
    const { win, calls } = makeWindow();
    raiseWindow(win, 0);
    vi.advanceTimersByTime(0);
    expect(calls).toEqual(['alwaysOnTop:true', 'show', 'focus', 'alwaysOnTop:false']);
  });

  it('is a no-op for a destroyed window', () => {
    const { win, calls } = makeWindow();
    win.isDestroyed = vi.fn(() => true);

    expect(raiseWindow(win)).toBe(false);
    vi.advanceTimersByTime(RAISE_PIN_MS * 4);
    expect(calls).toEqual([]);
  });

  it('is a no-op for a null or undefined window', () => {
    expect(raiseWindow(null)).toBe(false);
    expect(raiseWindow(undefined)).toBe(false);
    vi.advanceTimersByTime(RAISE_PIN_MS);
  });

  it('does not touch a window that gets destroyed before the unpin', () => {
    const { win, calls } = makeWindow();
    raiseWindow(win);
    win.isDestroyed = vi.fn(() => true);
    vi.advanceTimersByTime(RAISE_PIN_MS);
    expect(calls).toEqual(['alwaysOnTop:true', 'show', 'focus']);
  });

  it('tolerates a partial window without show/focus/always-on-top', () => {
    expect(() => raiseWindow({})).not.toThrow();
    expect(raiseWindow({})).toBe(true);
    vi.advanceTimersByTime(RAISE_PIN_MS);
  });

  it('raises again on every request (never collapsed)', () => {
    const { win, calls } = makeWindow();
    raiseWindow(win);
    raiseWindow(win);
    vi.advanceTimersByTime(RAISE_PIN_MS);
    expect(calls).toEqual([
      'alwaysOnTop:true',
      'show',
      'focus',
      'alwaysOnTop:true',
      'show',
      'focus',
      'alwaysOnTop:false',
      'alwaysOnTop:false',
    ]);
  });
});
