/**
 * Regression: js11 joydev ABI at the adapter level (kernel 6.15+, e.g. Fedora
 * 44). The vpad virtual pad is read from a FIFO named `js0` (no gamepad or
 * new kernel needed): the writer feeds records in the js11 layout
 * `{ u32 time; s16 value; u8 type; u8 number }` — exactly the bytes the
 * kernel produced on the real machine.
 *
 * Decoded with the legacy layout, EVERY button press looked like
 * `type=BUTTON, number=1` (every press became "back"), releases decoded as
 * type 0 and were dropped, and axis events (sticks, D-pad-as-axis) decoded as
 * garbage types and vanished. The source must detect the layout from the INIT
 * dump and decode accordingly.
 */
import { constants, closeSync, mkdtempSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { openSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import {
  JS_EVENT_AXIS,
  JS_EVENT_BUTTON,
  JS_EVENT_INIT,
  JS_EVENT_SIZE,
  LinuxControllerSource,
} from '../../../src/server/adapters/linux/controller-source';
import type { ControllerSourceHandlers } from '../../../src/server/services/controller-service';
import { NOOP_LOGGER } from '../../../src/server/transport/logger';
import { withTimeout } from './harness';

const tempDirs: string[] = [];

afterAll(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

/** One encoded js11-layout record (little-endian, 8 bytes). */
function js11Record(type: number, number: number, value: number, time = 0): Buffer {
  const buffer = Buffer.alloc(JS_EVENT_SIZE);
  buffer.writeUInt32LE(time, 0);
  buffer.writeInt16LE(value, 4); // value is s16 in the js11 layout
  buffer.writeUInt8(type, 6); // type is u8 in the js11 layout
  buffer.writeUInt8(number, 7); // number is u8 in the js11 layout
  return buffer;
}

type ButtonReport = { index: number; buttonCode: number; value: number };

function makeHandlers(): ControllerSourceHandlers & { buttons: ButtonReport[] } {
  return {
    buttons: [],
    deviceConnected() {},
    deviceDisconnected() {},
    buttonEvent(index, buttonCode, value) {
      this.buttons.push({ index, buttonCode, value });
    },
  };
}

const waitFor = (predicate: () => boolean, message: string): Promise<void> =>
  withTimeout(
    new Promise<void>((resolve) => {
      const tick = (): void => {
        if (predicate()) {
          resolve();
          return;
        }
        setTimeout(tick, 10).unref?.();
      };
      tick();
    }),
    3000,
    `timed out waiting for ${message}`,
  );

describe('LinuxControllerSource js11 ABI (adapter level)', () => {
  it('detects the js11 layout and decodes buttons, releases and axes correctly', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'js11-adapter-'));
    tempDirs.push(dir);
    const fifo = join(dir, 'js0');
    if (spawnSync('mkfifo', [fifo], { encoding: 'utf8' }).status !== 0) {
      return; // platform without FIFOs: nothing to exercise here
    }

    const handlers = makeHandlers();
    const source = new LinuxControllerSource({
      devInputDir: dir,
      sysfsInputDir: dir, // no `js0` there: identity stays empty (not the subject)
      logger: NOOP_LOGGER,
    });
    await withTimeout(source.start(handlers), 3000, 'source.start()');

    const writer = openSync(fifo, constants.O_WRONLY | constants.O_NONBLOCK);
    try {
      // The kernel replays the device state with INIT records on open; this
      // dump is what lets the adapter decide the ABI layout for the device.
      // (Axis INITs only: a BUTTON INIT would surface as a value-0 event.)
      writeSync(
        writer,
        Buffer.concat([
          js11Record(JS_EVENT_AXIS | JS_EVENT_INIT, 0, 0),
          js11Record(JS_EVENT_AXIS | JS_EVENT_INIT, 6, 0),
        ]),
      );

      // Button 5 (NOT button 1): with the legacy decode this arrived as
      // number=1 — the "every press is back" hardware bug.
      writeSync(writer, js11Record(JS_EVENT_BUTTON, 5, 1));
      await waitFor(() => handlers.buttons.length >= 1, 'button press');
      expect(handlers.buttons[0]).toEqual({ index: 0, buttonCode: 5, value: 1 });

      // Release (value 0): with the legacy decode this arrived as type=0 and
      // was dropped — buttons stuck forever.
      writeSync(writer, js11Record(JS_EVENT_BUTTON, 5, 0));
      await waitFor(() => handlers.buttons.length >= 2, 'button release');
      expect(handlers.buttons[1]).toEqual({ index: 0, buttonCode: 5, value: 0 });

      // D-pad as a full-range axis (the vpad pad puts it on axis 6): a
      // -32767 deflection must synthesize the left-direction button press.
      writeSync(writer, js11Record(JS_EVENT_AXIS, 6, -32767));
      await waitFor(() => handlers.buttons.length >= 3, 'dpad-axis press');
      expect(handlers.buttons[2]).toEqual({ index: 0, buttonCode: 20, value: 1 });

      // Centering releases it.
      writeSync(writer, js11Record(JS_EVENT_AXIS, 6, 0));
      await waitFor(() => handlers.buttons.length >= 4, 'dpad-axis release');
      expect(handlers.buttons[3]).toEqual({ index: 0, buttonCode: 20, value: 0 });

      // Left stick (axis 1 full-range down) still synthesizes 19 like before.
      writeSync(writer, js11Record(JS_EVENT_AXIS, 1, 32767));
      await waitFor(() => handlers.buttons.length >= 5, 'stick axis press');
      expect(handlers.buttons[4]).toEqual({ index: 0, buttonCode: 19, value: 1 });
    } finally {
      // Closing the writer makes the read loop see EOF; stop() then detaches.
      closeSync(writer);
    }
    await withTimeout(source.stop(), 3000, 'source.stop()');
  });
});
