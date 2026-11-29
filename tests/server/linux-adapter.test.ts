/**
 * S05 Linux controller adapter tests — pure functions only. No real
 * `/dev/input` devices are opened anywhere (CI has none).
 */
import { describe, expect, it, vi } from 'vitest';

import {
  LinuxControllerSource,
  AXIS_DEADZONE,
  JS_EVENT_AXIS,
  JS_EVENT_BUTTON,
  JS_EVENT_INIT,
  JS_EVENT_SIZE,
  axisButtonFor,
  axisTransitions,
  decodeJsEvent,
  inputCoreDirFromJsRealpath,
  jsEventType,
  jsPathToIndex,
  normalizeDeviceName,
  parseHexU16OrNull,
  sysfsDevpathFromRealpath,
} from '../../src/server/adapters/linux/controller-source';

/** Encode one js_event record the way the kernel writes it (LE). */
function encodeJsEvent(time: number, type: number, number: number, value: number): Buffer {
  const buffer = Buffer.alloc(JS_EVENT_SIZE);
  buffer.writeUInt32LE(time, 0);
  buffer.writeUInt16LE(type, 4);
  buffer.writeUInt8(number, 6);
  buffer.writeInt8(value, 7);
  return buffer;
}

describe('decodeJsEvent', () => {
  it('decodes a full little-endian record', () => {
    const event = decodeJsEvent(encodeJsEvent(0x01020304, JS_EVENT_BUTTON, 15, 1));
    expect(event).toEqual({ time: 0x01020304, type: JS_EVENT_BUTTON, number: 15, value: 1 });
  });

  it('decodes a negative axis value (signed byte) and the INIT flag', () => {
    const event = decodeJsEvent(encodeJsEvent(7, JS_EVENT_AXIS | JS_EVENT_INIT, 0, -127));
    expect(event).toEqual({ time: 7, type: JS_EVENT_AXIS | JS_EVENT_INIT, number: 0, value: -127 });
  });

  it('decodes at an offset within a multi-record buffer', () => {
    const buffer = Buffer.concat([
      encodeJsEvent(1, JS_EVENT_BUTTON, 0, 1),
      encodeJsEvent(2, JS_EVENT_AXIS, 1, 100),
    ]);
    expect(decodeJsEvent(buffer, JS_EVENT_SIZE)).toEqual({
      time: 2,
      type: JS_EVENT_AXIS,
      number: 1,
      value: 100,
    });
  });

  it('returns null (never guesses) on a truncated record', () => {
    expect(decodeJsEvent(Buffer.alloc(JS_EVENT_SIZE - 1))).toBeNull();
    const buffer = Buffer.alloc(JS_EVENT_SIZE * 2);
    expect(decodeJsEvent(buffer, JS_EVENT_SIZE + 3)).toBeNull();
  });

  it('strips the INIT flag via jsEventType', () => {
    expect(jsEventType(JS_EVENT_BUTTON | JS_EVENT_INIT)).toBe(JS_EVENT_BUTTON);
    expect(jsEventType(JS_EVENT_AXIS)).toBe(JS_EVENT_AXIS);
  });
});

describe('axis synthesized buttons', () => {
  it('maps left-stick deflections past the deadzone to dpad-equivalent buttons', () => {
    expect(axisButtonFor(0, 100)).toBe(17); // X+ → right
    expect(axisButtonFor(0, -100)).toBe(16); // X− → left
    expect(axisButtonFor(1, -100)).toBe(18); // Y− → up
    expect(axisButtonFor(1, 100)).toBe(19); // Y+ → down
  });

  it('inside the deadzone and on other axes there is no deflection', () => {
    expect(axisButtonFor(0, 0)).toBeNull();
    expect(axisButtonFor(0, AXIS_DEADZONE)).toBeNull(); // strict comparison
    expect(axisButtonFor(0, -AXIS_DEADZONE)).toBeNull();
    expect(axisButtonFor(2, 127)).toBeNull(); // right stick X
    expect(axisButtonFor(9, -127)).toBeNull(); // hat
  });

  it('axisTransitions emits release+press pairs on direction changes only', () => {
    expect(axisTransitions(0, 100, null)).toEqual([{ buttonCode: 17, value: 1 }]);
    expect(axisTransitions(0, 100, 17)).toEqual([]); // same button → nothing
    expect(axisTransitions(0, -100, 17)).toEqual([
      { buttonCode: 17, value: 0 },
      { buttonCode: 16, value: 1 },
    ]);
    expect(axisTransitions(0, 0, 16)).toEqual([{ buttonCode: 16, value: 0 }]); // centered
    expect(axisTransitions(0, 0, null)).toEqual([]); // already idle
  });
});

describe('identity normalization', () => {
  it('normalizeDeviceName cuts NUL padding, trims and collapses spaces', () => {
    expect(normalizeDeviceName('vpad Slot 1\u0000\u0000')).toBe('vpad Slot 1');
    expect(normalizeDeviceName('  Logitech   Dual  Action \n')).toBe('Logitech Dual Action');
    expect(normalizeDeviceName('')).toBe('');
    expect(normalizeDeviceName(null)).toBe('');
    expect(normalizeDeviceName(undefined)).toBe('');
  });

  it('parseHexU16OrNull parses sysfs ids and rejects junk', () => {
    expect(parseHexU16OrNull('045e\n')).toBe(0x045e);
    expect(parseHexU16OrNull('0x0b12')).toBe(0x0b12);
    expect(parseHexU16OrNull('C216')).toBe(0xc216);
    expect(parseHexU16OrNull('(NULL)\n')).toBeNull();
    expect(parseHexU16OrNull('')).toBeNull();
    expect(parseHexU16OrNull('fffff')).toBeNull(); // > 4 hex digits
    expect(parseHexU16OrNull(null)).toBeNull();
  });

  it('jsPathToIndex extracts the joystick number and rejects other nodes', () => {
    expect(jsPathToIndex('/dev/input/js0')).toBe(0);
    expect(jsPathToIndex('/dev/input/js12')).toBe(12);
    expect(jsPathToIndex('js3')).toBe(3);
    expect(jsPathToIndex('/dev/input/event5')).toBeNull();
    expect(jsPathToIndex('/dev/input/jsx')).toBeNull();
    expect(jsPathToIndex('/dev/input/mice')).toBeNull();
  });

  it('sysfsDevpathFromRealpath strips the /sys prefix and null-checks', () => {
    expect(
      sysfsDevpathFromRealpath('/sys/devices/platform/user_input.0/js0'),
    ).toBe('/devices/platform/user_input.0/js0');
    expect(sysfsDevpathFromRealpath('/home/igor/js0')).toBeNull();
    expect(sysfsDevpathFromRealpath('/sys')).toBeNull();
    expect(sysfsDevpathFromRealpath(null)).toBeNull();
  });

  it('inputCoreDirFromJsRealpath finds the inputN directory holding name/idvendor/idproduct', () => {
    expect(
      inputCoreDirFromJsRealpath('/sys/devices/pci0/usb1/1-3/input/input12/js1'),
    ).toBe('/sys/devices/pci0/usb1/1-3/input/input12');
    // uinput pads resolve under /devices/virtual — same shape.
    expect(inputCoreDirFromJsRealpath('/sys/devices/virtual/input/input7/js0')).toBe(
      '/sys/devices/virtual/input/input7',
    );
    expect(inputCoreDirFromJsRealpath('/sys/devices/virtual/input/misc/js0')).toBeNull();
    expect(inputCoreDirFromJsRealpath('/sys/devices/virtual/input/js0')).toBeNull();
    expect(inputCoreDirFromJsRealpath(null)).toBeNull();
  });
});

describe('LinuxControllerSource import shape', () => {
  // No real /dev/input in CI: only prove the class wires up and tears down
  // against a missing directory without throwing or emitting anything.
  it('starts and stops against a missing device directory without events', async () => {
    const handlers = {
      deviceConnected: vi.fn(),
      deviceDisconnected: vi.fn(),
      buttonEvent: vi.fn(),
    };
    const source = new LinuxControllerSource({ devInputDir: '/nonexistent-input-dir-for-tests' });
    await source.start(handlers);
    await source.stop();
    await source.stop(); // idempotent
    expect(handlers.deviceConnected).not.toHaveBeenCalled();
    expect(handlers.deviceDisconnected).not.toHaveBeenCalled();
    expect(handlers.buttonEvent).not.toHaveBeenCalled();
  });
});
