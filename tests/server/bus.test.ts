/**
 * Unit tests for the internal typed event bus (S01).
 */
import { describe, expect, it, vi } from 'vitest';

import type { GameClosedPayload, GameStartedPayload } from '../../src/contracts/events';
import { EventBus } from '../../src/server/bus';

const STARTED: GameStartedPayload = { gameId: 'steam/hades' };
const CLOSED: GameClosedPayload = {
  gameId: 'steam/hades',
  exitCode: 0,
  signal: null,
  durationMs: 1234,
};

describe('EventBus', () => {
  it('delivers a payload to listeners of the emitted event only', () => {
    const bus = new EventBus();
    const started = vi.fn();
    const closed = vi.fn();

    bus.on('game_started', started);
    bus.on('game_closed', closed);
    bus.emit('game_started', STARTED);

    expect(started).toHaveBeenCalledWith(STARTED);
    expect(closed).not.toHaveBeenCalled();
  });

  it('supports several listeners and repeated emissions', () => {
    const bus = new EventBus();
    const first = vi.fn();
    const second = vi.fn();

    bus.on('controller_connected', first);
    bus.on('controller_connected', second);
    bus.emit('controller_connected', { device: { index: 0, name: 'vpad' } });
    bus.emit('controller_connected', { device: { index: 1, name: 'xbox' } });

    expect(first).toHaveBeenCalledTimes(2);
    expect(second).toHaveBeenCalledTimes(2);
    expect(bus.listenerCount('controller_connected')).toBe(2);
  });

  it('off() removes a listener', () => {
    const bus = new EventBus();
    const listener = vi.fn();

    bus.on('game_closed', listener);
    bus.off('game_closed', listener);
    bus.emit('game_closed', CLOSED);

    expect(listener).not.toHaveBeenCalled();
    expect(bus.listenerCount('game_closed')).toBe(0);
  });

  it('off() ignores a listener that was never registered', () => {
    const bus = new EventBus();
    expect(() => bus.off('game_started', () => {})).not.toThrow();
  });

  it('on() returns an unsubscribe function', () => {
    const bus = new EventBus();
    const listener = vi.fn();

    const unsubscribe = bus.on('game_started', listener);
    unsubscribe();
    bus.emit('game_started', STARTED);

    expect(listener).not.toHaveBeenCalled();
  });

  it('once() fires exactly once and unsubscribes itself', () => {
    const bus = new EventBus();
    const listener = vi.fn();

    bus.once('game_started', listener);
    bus.emit('game_started', STARTED);
    bus.emit('game_started', STARTED);

    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith(STARTED);
    expect(bus.listenerCount('game_started')).toBe(0);
  });

  it('once() can be unsubscribed before firing', () => {
    const bus = new EventBus();
    const listener = vi.fn();

    const unsubscribe = bus.once('game_started', listener);
    unsubscribe();
    bus.emit('game_started', STARTED);

    expect(listener).not.toHaveBeenCalled();
  });

  it('onAny() sees every event together with its name', () => {
    const bus = new EventBus();
    const seen: unknown[] = [];
    const any = vi.fn((event: string, payload: unknown) => {
      seen.push([event, payload]);
    });

    bus.onAny(any);
    const unsubscribe = bus.on('game_started', () => {});
    bus.emit('game_started', STARTED);
    bus.emit('game_closed', CLOSED);
    unsubscribe();

    expect(seen).toEqual([
      ['game_started', STARTED],
      ['game_closed', CLOSED],
    ]);

    bus.emit('controller_disconnected', { index: 3 });
    expect(any).toHaveBeenCalledTimes(3);
  });

  it('onAny() can be unsubscribed', () => {
    const bus = new EventBus();
    const any = vi.fn();

    const unsubscribe = bus.onAny(any);
    unsubscribe();
    bus.emit('game_started', STARTED);

    expect(any).not.toHaveBeenCalled();
  });

  it('a throwing listener does not break the emitter or the other listeners', () => {
    const onListenerError = vi.fn();
    const bus = new EventBus({ onListenerError });
    const boom = new Error('listener exploded');
    const survivor = vi.fn();

    bus.on('game_started', () => {
      throw boom;
    });
    bus.on('game_started', survivor);
    bus.onAny(() => {
      throw boom;
    });

    expect(() => bus.emit('game_started', STARTED)).not.toThrow();

    expect(survivor).toHaveBeenCalledWith(STARTED);
    expect(onListenerError).toHaveBeenCalledTimes(2);
    expect(onListenerError).toHaveBeenNthCalledWith(1, 'game_started', boom);
  });

  it('emitting without listeners is a no-op', () => {
    const bus = new EventBus();
    expect(() => bus.emit('game_started', STARTED)).not.toThrow();
  });

  it('a listener may unsubscribe itself while being notified', () => {
    const bus = new EventBus();
    let calls = 0;
    const selfRemoving = vi.fn(() => {
      calls += 1;
      bus.off('game_started', selfRemoving);
    });

    bus.on('game_started', selfRemoving);
    bus.emit('game_started', STARTED);
    bus.emit('game_started', STARTED);

    expect(calls).toBe(1);
  });

  it('clear() drops every listener', () => {
    const bus = new EventBus();
    const listener = vi.fn();
    const any = vi.fn();

    bus.on('game_started', listener);
    bus.onAny(any);
    bus.clear();
    bus.emit('game_started', STARTED);

    expect(listener).not.toHaveBeenCalled();
    expect(any).not.toHaveBeenCalled();
  });

  it('rejects event names outside the contract at runtime', () => {
    const bus = new EventBus();
    const asAny = bus as unknown as {
      on: (event: string, listener: () => void) => void;
      emit: (event: string, payload: unknown) => void;
    };

    expect(() => asAny.on('game_exploded', () => {})).toThrow(TypeError);
    expect(() => asAny.emit('launch_game', {})).toThrow(TypeError);
  });

  it('rejects non-function listeners', () => {
    const bus = new EventBus();
    const asAny = bus as unknown as {
      on: (event: string, listener: unknown) => void;
      onAny: (listener: unknown) => void;
    };

    expect(() => asAny.on('game_started', 'nope')).toThrow(TypeError);
    expect(() => asAny.onAny(undefined)).toThrow(TypeError);
  });
});
