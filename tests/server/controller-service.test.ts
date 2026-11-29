/**
 * S05 controller-service tests — everything runs against a fake
 * ControllerSource, a real EventBus and an injected fake clock. No OS access.
 */
import { describe, expect, it, vi } from 'vitest';

import { EventBus } from '../../src/server/bus';
import type { InputDeviceIdentity } from '../../src/contracts/device-rules';
import type { ControllerPhase } from '../../src/contracts/view-models';
import {
  BUTTON_ACTION_MAP,
  ControllerService,
  mapButtonCodeToAction,
  type ControllerServiceClock,
  type ControllerSource,
  type ControllerSourceHandlers,
} from '../../src/server/services/controller-service';

import type { Logger } from '../../src/server/transport/logger';

// --- test doubles -----------------------------------------------------------

class FakeSource implements ControllerSource {
  handlers: ControllerSourceHandlers | null = null;
  startCalls = 0;
  stopCalls = 0;

  async start(handlers: ControllerSourceHandlers): Promise<void> {
    this.startCalls += 1;
    this.handlers = handlers;
  }

  async stop(): Promise<void> {
    this.stopCalls += 1;
    this.handlers = null;
  }

  /** The service must have started before any of these are usable. */
  private h(): ControllerSourceHandlers {
    if (!this.handlers) throw new Error('fake source not started');
    return this.handlers;
  }

  connect(identity: InputDeviceIdentity, index: number): void {
    this.h().deviceConnected(identity, index);
  }

  disconnect(index: number): void {
    this.h().deviceDisconnected(index);
  }

  button(index: number, buttonCode: number, value: number): void {
    this.h().buttonEvent(index, buttonCode, value);
  }
}

/** Fake clock + manual timer queue: fully deterministic repeat throttling. */
class FakeClock implements ControllerServiceClock {
  current = 0;
  private seq = 0;
  private readonly timers = new Map<number, { at: number; callback: () => void }>();

  now(): number {
    return this.current;
  }

  setTimeout(callback: () => void, delayMs: number): unknown {
    const id = this.seq++;
    this.timers.set(id, { at: this.current + delayMs, callback });
    return id;
  }

  clearTimeout(handle: unknown): void {
    this.timers.delete(handle as number);
  }

  /** Advance time, firing due timers in chronological order. */
  advance(ms: number): void {
    const target = this.current + ms;
    for (;;) {
      let nextId = -1;
      let nextAt = Number.POSITIVE_INFINITY;
      for (const [id, timer] of this.timers) {
        if (timer.at <= target && timer.at < nextAt) {
          nextId = id;
          nextAt = timer.at;
        }
      }
      if (nextId < 0) break;
      const timer = this.timers.get(nextId)!;
      this.timers.delete(nextId);
      this.current = Math.max(this.current, timer.at);
      timer.callback();
    }
    this.current = Math.max(this.current, target);
  }

  pendingTimers(): number {
    return this.timers.size;
  }
}

type BusEvent = { event: string; payload: unknown };

function makeLogger() {
  return {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  } satisfies Logger;
}

function identity(overrides: Partial<InputDeviceIdentity> = {}): InputDeviceIdentity {
  return { name: 'vpad Slot 1', vendor: 0x045e, product: 0x0b12, path: '/devices/virtual/misc/js0', ...overrides };
}

function setup(options: {
  rules?: { allow: readonly unknown[]; deny: readonly unknown[] };
  repeatIntervalMs?: number;
  logger?: Logger;
} = {}) {
  const bus = new EventBus();
  const events: BusEvent[] = [];
  bus.onAny((event, payload) => events.push({ event, payload }));
  const source = new FakeSource();
  const clock = new FakeClock();
  const service = new ControllerService({
    bus,
    source,
    clock,
    repeatIntervalMs: options.repeatIntervalMs,
    rules: options.rules as never,
    logger: options.logger,
  });
  return { bus, events, source, clock, service };
}

function inputsOf(events: BusEvent[]): Array<{ index: number; action: string; phase: ControllerPhase }> {
  return events
    .filter((e) => e.event === 'controller_input')
    .map((e) => e.payload as { index: number; action: string; phase: ControllerPhase });
}

// --- lifecycle pass-through ---------------------------------------------------

describe('ControllerService lifecycle', () => {
  it('starts and stops the injected source exactly once per call', async () => {
    const { service, source } = setup();
    await service.start();
    await service.start();
    await service.stop();
    await service.stop();
    expect(source.startCalls).toBe(1);
    expect(source.stopCalls).toBe(1);
  });

  it('passes connect/disconnect through with contract payloads', async () => {
    const { events, source, service } = setup();
    await service.start();

    source.connect(identity({ name: 'vpad Slot 1' }), 0);
    expect(events).toEqual([
      { event: 'controller_connected', payload: { device: { index: 0, name: 'vpad Slot 1' } } },
    ]);

    events.length = 0;
    source.disconnect(0);
    expect(events).toEqual([{ event: 'controller_disconnected', payload: { index: 0 } }]);
  });

  it('tracks connected indexes and ignores duplicate connect / unknown disconnect', async () => {
    const { events, source, service } = setup();
    await service.start();

    source.connect(identity(), 1);
    source.connect(identity(), 1); // duplicate — no second event
    expect(events).toHaveLength(1);
    expect(service.connectedIndexes()).toEqual([1]);

    events.length = 0;
    source.disconnect(7); // never connected
    source.disconnect(1);
    expect(events).toEqual([{ event: 'controller_disconnected', payload: { index: 1 } }]);
    expect(service.connectedIndexes()).toEqual([]);
  });

  it('exposes accepted controllers as view models for connect-time replay', async () => {
    const { source, service } = setup();
    await service.start();

    source.connect(identity({ name: 'vpad Slot 1' }), 0);
    source.connect(identity({ name: 'Another Pad' }), 2);
    expect(service.connectedControllers()).toEqual([
      { index: 0, name: 'vpad Slot 1' },
      { index: 2, name: 'Another Pad' },
    ]);

    source.disconnect(0);
    expect(service.connectedControllers()).toEqual([{ index: 2, name: 'Another Pad' }]);
  });

  it('emits nothing after stop and clears repeat timers', async () => {
    const { events, source, service, clock } = setup({ repeatIntervalMs: 100 });
    await service.start();
    source.connect(identity(), 0);
    source.button(0, 14, 1); // left pressed
    events.length = 0;

    await service.stop();
    expect(clock.pendingTimers()).toBe(0);

    source.handlers?.buttonEvent(0, 14, 1); // direct call: handlers detached by fake stop, harmless
    clock.advance(500);
    expect(events).toEqual([]);
  });

  it('rejects an invalid repeatIntervalMs', () => {
    expect(
      () =>
        new ControllerService({
          bus: new EventBus(),
          source: new FakeSource(),
          repeatIntervalMs: 0,
        }),
    ).toThrow(RangeError);
  });
});

// --- phases and mapping -------------------------------------------------------

describe('ControllerService phases', () => {
  it('emits press with the correct semantic action for every mapped button', async () => {
    const { events, source, service } = setup();
    await service.start();
    source.connect(identity(), 2);
    events.length = 0;

    const expected: Array<[number, string]> = [
      [0, 'ok'],
      [1, 'back'],
      [3, 'power'],
      [8, 'menu'],
      [12, 'up'],
      [13, 'down'],
      [14, 'left'],
      [15, 'right'],
      [16, 'left'],
      [17, 'right'],
      [18, 'up'],
      [19, 'down'],
    ];
    for (const [code, action] of expected) {
      source.button(2, code, 1);
      expect(events.at(-1)).toEqual({
        event: 'controller_input',
        payload: { index: 2, action, phase: 'press' },
      });
      source.button(2, code, 0);
    }
    expect(events).toHaveLength(expected.length * 2);
  });

  it('held button: press, throttled repeats, then exactly one release', async () => {
    const { events, source, service, clock } = setup({ repeatIntervalMs: 100 });
    await service.start();
    source.connect(identity(), 0);
    events.length = 0;

    source.button(0, 15, 1); // right, press at t=0
    expect(inputsOf(events)).toEqual([{ index: 0, action: 'right', phase: 'press' }]);

    clock.advance(50);
    expect(inputsOf(events)).toHaveLength(1); // no repeat before the interval

    clock.advance(50); // t=100 → first repeat
    expect(inputsOf(events)).toEqual([
      { index: 0, action: 'right', phase: 'press' },
      { index: 0, action: 'right', phase: 'repeat' },
    ]);

    clock.advance(250); // t=350 → repeats also fired at 200 and 300
    expect(inputsOf(events).filter((i) => i.phase === 'repeat')).toHaveLength(3);

    events.length = 0;
    source.button(0, 15, 0); // release
    expect(events).toEqual([
      { event: 'controller_input', payload: { index: 0, action: 'right', phase: 'release' } },
    ]);

    // Release is exactly once: a second release and further timers are silent.
    events.length = 0;
    source.button(0, 15, 0);
    clock.advance(1000);
    expect(events).toEqual([]);
  });

  it('ignores hardware auto-repeat while held (timer drives repeats)', async () => {
    const { events, source, service, clock } = setup({ repeatIntervalMs: 100 });
    await service.start();
    source.connect(identity(), 0);
    events.length = 0;

    source.button(0, 13, 1); // down press
    for (let i = 0; i < 9; i += 1) {
      clock.advance(10); // t=90: still before the first scheduled repeat
      source.button(0, 13, 1); // noisy held-repeat events
    }
    expect(inputsOf(events)).toEqual([{ index: 0, action: 'down', phase: 'press' }]);

    clock.advance(105); // t=195: exactly the one scheduled repeat at t=100
    expect(inputsOf(events)).toEqual([
      { index: 0, action: 'down', phase: 'press' },
      { index: 0, action: 'down', phase: 'repeat' },
    ]);
  });

  it('tracks press/release independently per button and per index', async () => {
    const { events, source, service, clock } = setup({ repeatIntervalMs: 100 });
    await service.start();
    source.connect(identity(), 0);
    source.connect(identity({ name: 'vpad Slot 2' }), 1);
    events.length = 0;

    source.button(0, 14, 1); // index 0 left press
    source.button(1, 0, 1); //  index 1 ok press
    clock.advance(100); // one repeat each
    source.button(0, 14, 0); // index 0 left release (index 1 keeps repeating)
    clock.advance(100);

    expect(inputsOf(events)).toEqual([
      { index: 0, action: 'left', phase: 'press' },
      { index: 1, action: 'ok', phase: 'press' },
      { index: 0, action: 'left', phase: 'repeat' },
      { index: 1, action: 'ok', phase: 'repeat' },
      { index: 0, action: 'left', phase: 'release' },
      { index: 1, action: 'ok', phase: 'repeat' },
    ]);
  });

  it('stops repeating when a device disconnects while a button is held', async () => {
    const { events, source, service, clock } = setup({ repeatIntervalMs: 100 });
    await service.start();
    source.connect(identity(), 0);
    source.button(0, 12, 1); // up pressed
    events.length = 0;

    source.disconnect(0);
    expect(events).toEqual([{ event: 'controller_disconnected', payload: { index: 0 } }]);
    expect(clock.pendingTimers()).toBe(0);

    events.length = 0;
    clock.advance(1000);
    expect(events).toEqual([]);
  });
});

// --- malformed / unknown input -------------------------------------------------

describe('ControllerService input validation', () => {
  it('ignores unknown button codes, bad values and unknown indexes', async () => {
    const { events, source, service } = setup();
    await service.start();
    source.connect(identity(), 0);
    events.length = 0;

    source.button(0, 99, 1); // unmapped code
    source.button(0, 2, 1); // mapped-looking but unmapped (X face)
    source.button(0, 0, 2); // bad value
    source.button(0, 0, -1); // bad value
    source.button(0, 0, Number.NaN); // bad value
    source.button(0, 0, 1.5); // non-integer value
    source.button(0, -3, 1); // negative code
    source.button(0, Number.NaN, 1); // non-integer code
    source.button(5, 0, 1); // index never connected
    expect(events).toEqual([]);
  });

  it('a release without a preceding press emits nothing', async () => {
    const { events, source, service } = setup();
    await service.start();
    source.connect(identity(), 0);
    events.length = 0;
    source.button(0, 0, 0);
    expect(events).toEqual([]);
  });

  it('exposes the documented button map and helper', () => {
    expect(mapButtonCodeToAction(0)).toBe('ok');
    expect(mapButtonCodeToAction(1)).toBe('back');
    expect(mapButtonCodeToAction(3)).toBe('power'); // Y
    expect(mapButtonCodeToAction(8)).toBe('menu'); // MENU (vpad)
    expect(mapButtonCodeToAction(9)).toBeNull(); // right-stick click: unmapped
    expect(mapButtonCodeToAction(12)).toBe('up');
    expect(mapButtonCodeToAction(13)).toBe('down');
    expect(mapButtonCodeToAction(14)).toBe('left');
    expect(mapButtonCodeToAction(15)).toBe('right');
    expect(mapButtonCodeToAction(19)).toBe('down');
    expect(mapButtonCodeToAction(20)).toBe('left'); // js11 dpad axis X−
    expect(mapButtonCodeToAction(21)).toBe('right'); // js11 dpad axis X+
    expect(mapButtonCodeToAction(22)).toBe('up'); // js11 dpad axis Y−
    expect(mapButtonCodeToAction(23)).toBe('down'); // js11 dpad axis Y+
    expect(mapButtonCodeToAction(42)).toBeNull();
    // Every semantic action appears, and no unmapped actions leak in.
    expect([...new Set(Object.values(BUTTON_ACTION_MAP))].sort()).toEqual(
      ['back', 'down', 'left', 'menu', 'ok', 'power', 'right', 'up'].sort(),
    );
    expect(Object.keys(BUTTON_ACTION_MAP)).toHaveLength(16);
  });

  it('maps the Menu button (js 8) through the normal phase pipeline', async () => {
    const { service, source, clock, events } = setup();
    await service.start();
    source.connect(identity(), 0);
    events.length = 0;

    source.button(0, 8, 1);
    expect(events).toEqual([{ event: 'controller_input', payload: { index: 0, action: 'menu', phase: 'press' } }]);

    // Held Menu auto-repeats like every other mapped button, then releases.
    events.length = 0;
    clock.advance(350);
    expect(events).toEqual([{ event: 'controller_input', payload: { index: 0, action: 'menu', phase: 'repeat' } }]);

    events.length = 0;
    source.button(0, 8, 0);
    expect(events).toEqual([{ event: 'controller_input', payload: { index: 0, action: 'menu', phase: 'release' } }]);
  });
});

// --- device filter matrix -------------------------------------------------------

describe('ControllerService device filtering', () => {
  const vpad = identity({ name: 'vpad Slot 1', vendor: 0x045e, product: 0x0b12 });
  const logitech = identity({
    name: 'Logitech Dual Action',
    vendor: 0x046d,
    product: 0xc216,
    path: '/devices/pci0000:00/0000:00:14.0/usb1/1-3/js1',
  });

  it('allow name glob: vpad accepted, Logitech ignored with ZERO bus events', async () => {
    const logger = makeLogger();
    const { events, source, service } = setup({
      rules: { allow: [{ name: 'vpad*' }], deny: [] },
      logger,
    });
    await service.start();

    source.connect(vpad, 0);
    source.connect(logitech, 1);
    expect(events).toEqual([
      { event: 'controller_connected', payload: { device: { index: 0, name: 'vpad Slot 1' } } },
    ]);

    // Ignored device is fully invisible: buttons and disconnect emit nothing.
    events.length = 0;
    source.button(1, 0, 1);
    source.button(1, 15, 1);
    source.disconnect(1);
    expect(events).toEqual([]);

    // At most one debug log line for the ignored device, none for accepted ones.
    expect(logger.debug).toHaveBeenCalledTimes(1);
    expect(logger.debug).toHaveBeenCalledWith(
      expect.stringContaining('ignored'),
      expect.objectContaining({ index: 1, name: 'Logitech Dual Action' }),
    );
    expect(logger.warn).not.toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('empty allow accepts every device (fail-open)', async () => {
    const { events, source, service } = setup({ rules: { allow: [], deny: [] } });
    await service.start();
    source.connect(vpad, 0);
    source.connect(logitech, 1);
    expect(events).toHaveLength(2);
    expect(events.map((e) => (e.payload as { device: { name: string } }).device.name)).toEqual([
      'vpad Slot 1',
      'Logitech Dual Action',
    ]);
  });

  it('deny match beats allow match', async () => {
    const { events, source, service } = setup({
      rules: { allow: [{ name: '*' }], deny: [{ name: 'Logitech*' }] },
    });
    await service.start();
    source.connect(vpad, 0);
    source.connect(logitech, 1);
    expect(events).toEqual([
      { event: 'controller_connected', payload: { device: { index: 0, name: 'vpad Slot 1' } } },
    ]);
  });

  it('name globs are case-insensitive', async () => {
    const { events, source, service } = setup({
      rules: { allow: [{ name: 'VPAD slot ?' }], deny: [] },
    });
    await service.start();
    source.connect(vpad, 0);
    expect(events).toEqual([
      { event: 'controller_connected', payload: { device: { index: 0, name: 'vpad Slot 1' } } },
    ]);
  });

  it('vendor+product rule matches only when BOTH fields equal the device ids', async () => {
    const rules = { allow: [{ vendor: 0x045e, product: 0x0b12 }], deny: [] };

    const exact = setup({ rules });
    await exact.service.start();
    exact.source.connect(vpad, 0);
    expect(exact.events).toHaveLength(1);

    // Same vendor, different product → ignored.
    const wrongProduct = setup({ rules });
    await wrongProduct.service.start();
    wrongProduct.source.connect(identity({ product: 0x9999 }), 0);
    expect(wrongProduct.events).toEqual([]);

    // Different vendor, same product → ignored.
    const wrongVendor = setup({ rules });
    await wrongVendor.service.start();
    wrongVendor.source.connect(identity({ vendor: 0x1234 }), 0);
    expect(wrongVendor.events).toEqual([]);

    // Unknown device ids (null) never match an id rule.
    const unknownIds = setup({ rules });
    await unknownIds.service.start();
    unknownIds.source.connect(identity({ vendor: null, product: null }), 0);
    expect(unknownIds.events).toEqual([]);
  });

  it('ignored-device disconnect after restart is handled independently', async () => {
    const { events, source, service } = setup({
      rules: { allow: [{ name: 'vpad*' }], deny: [] },
    });
    await service.start();
    source.connect(logitech, 1);
    expect(events).toEqual([]);
    // Same index later becomes an accepted device (new node after replug).
    await service.stop();
    await service.start();
    source.connect(vpad, 1);
    expect(events).toEqual([
      { event: 'controller_connected', payload: { device: { index: 1, name: 'vpad Slot 1' } } },
    ]);
  });
});
