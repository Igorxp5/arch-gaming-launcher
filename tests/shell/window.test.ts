/**
 * Tests for `raiseWindow`/`lowerWindow` (U11b, B02): the launcher must come
 * back above a running fullscreen game — pinned, REMAPPED (hide+show: gamescope
 * only stacks an already-pinned window on top as it maps) and focused — and
 * stay pinned until `lowerWindow` releases it, with only a long watchdog as
 * the automatic fallback. A destroyed window must be a silent no-op. No
 * Electron is imported: `electron` is mocked and the window is a fake.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ BrowserWindow: class {} }));

import { RAISE_SAFETY_MS, lowerWindow, raiseWindow } from '../../src/shell/window.js';

interface FakeWindow {
  isDestroyed: () => boolean;
  hide: () => void;
  show: () => void;
  focus: () => void;
  setAlwaysOnTop: (onTop: boolean) => void;
}

function makeWindow() {
  const calls: string[] = [];
  const win: FakeWindow = {
    isDestroyed: vi.fn(() => false),
    hide: vi.fn(() => calls.push('hide')),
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
  it('pins, remaps and focuses the window — and stays pinned', () => {
    const { win, calls } = makeWindow();

    expect(raiseWindow(win)).toBe(true);
    expect(calls).toEqual(['alwaysOnTop:true', 'hide', 'show', 'focus']);

    // B02 regression: the pin must NOT drop after a short grace period.
    vi.advanceTimersByTime(RAISE_SAFETY_MS - 1);
    expect(calls).toEqual(['alwaysOnTop:true', 'hide', 'show', 'focus']);

    // Only the long watchdog releases it, as a fallback for a lost `lower`.
    vi.advanceTimersByTime(1);
    expect(calls).toEqual(['alwaysOnTop:true', 'hide', 'show', 'focus', 'alwaysOnTop:false']);
  });

  it('honours an explicit safety delay', () => {
    const { win, calls } = makeWindow();
    raiseWindow(win, 0);
    vi.advanceTimersByTime(0);
    expect(calls).toEqual(['alwaysOnTop:true', 'hide', 'show', 'focus', 'alwaysOnTop:false']);
  });

  it('is a no-op for a destroyed window', () => {
    const { win, calls } = makeWindow();
    win.isDestroyed = vi.fn(() => true);

    expect(raiseWindow(win)).toBe(false);
    vi.advanceTimersByTime(RAISE_SAFETY_MS * 2);
    expect(calls).toEqual([]);
  });

  it('is a no-op for a null or undefined window', () => {
    expect(raiseWindow(null)).toBe(false);
    expect(raiseWindow(undefined)).toBe(false);
    vi.advanceTimersByTime(RAISE_SAFETY_MS);
  });

  it('does not let the watchdog touch a window destroyed before it fires', () => {
    const { win, calls } = makeWindow();
    raiseWindow(win);
    win.isDestroyed = vi.fn(() => true);
    vi.advanceTimersByTime(RAISE_SAFETY_MS);
    expect(calls).toEqual(['alwaysOnTop:true', 'hide', 'show', 'focus']);
  });

  it('tolerates a partial window without hide/show/focus/always-on-top', () => {
    expect(() => raiseWindow({})).not.toThrow();
    expect(raiseWindow({})).toBe(true);
    vi.advanceTimersByTime(RAISE_SAFETY_MS);
  });

  it('raises again on every request and keeps only one watchdog', () => {
    const { win, calls } = makeWindow();
    raiseWindow(win);
    raiseWindow(win);

    // The re-raise must not unpin the freshly raised window: the second
    // raise replaces the pending watchdog, which then fires exactly once.
    vi.advanceTimersByTime(RAISE_SAFETY_MS - 1);
    expect(calls).toEqual([
      'alwaysOnTop:true',
      'hide',
      'show',
      'focus',
      'alwaysOnTop:true',
      'hide',
      'show',
      'focus',
    ]);
    vi.advanceTimersByTime(1);
    expect(calls.filter((call) => call === 'alwaysOnTop:false')).toHaveLength(1);
  });
});

describe('lowerWindow', () => {
  it('releases the pin and cancels the watchdog', () => {
    const { win, calls } = makeWindow();
    raiseWindow(win);
    calls.length = 0;

    expect(lowerWindow(win)).toBe(true);
    expect(calls).toEqual(['alwaysOnTop:false']);

    vi.advanceTimersByTime(RAISE_SAFETY_MS * 2);
    expect(calls).toEqual(['alwaysOnTop:false']); // watchdog was cancelled
  });

  it('is a no-op for a destroyed window', () => {
    const { win, calls } = makeWindow();
    raiseWindow(win);
    win.isDestroyed = vi.fn(() => true);
    calls.length = 0;

    expect(lowerWindow(win)).toBe(false);
    vi.advanceTimersByTime(RAISE_SAFETY_MS * 2);
    expect(calls).toEqual([]); // destroyed: no unpin, and the watchdog is gone
  });

  it('is a no-op for a null or undefined window', () => {
    expect(lowerWindow(null)).toBe(false);
    expect(lowerWindow(undefined)).toBe(false);
  });

  it('tolerates a partial window without always-on-top', () => {
    expect(() => lowerWindow({})).not.toThrow();
    expect(lowerWindow({})).toBe(true);
  });
});
