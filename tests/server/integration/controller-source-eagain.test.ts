/**
 * S07 — adapter-level hardening of the Linux controller source (S06 handoff).
 *
 * Exercises the REAL `LinuxControllerSource` read loop against a FIFO named
 * `js0` (no gamepad needed). The FIFO is opened with O_RDONLY | O_NONBLOCK,
 * so every read while no writer has data pending rejects with EAGAIN — the
 * loop must keep polling (IDLE_READ_POLL_MS) instead of dying or blocking a
 * thread, must still deliver events written after idle stretches, and must
 * `stop()` cleanly without hanging (the blocking-fd shutdown regression).
 */
import { constants, mkdtempSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { openSync, writeSync, closeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import {
  IDLE_READ_POLL_MS,
  JS_EVENT_AXIS,
  JS_EVENT_BUTTON,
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

/** Create a temp dir with a FIFO named `js0`, or return null when unsupported. */
function makeJsFifoDir(label: string): { dir: string; fifo: string } | null {
  const dir = mkdtempSync(join(tmpdir(), label));
  tempDirs.push(dir);
  const fifo = join(dir, 'js0');
  const made = spawnSync('mkfifo', [fifo], { encoding: 'utf8' });
  if (made.status !== 0) {
    return null; // platform without mkfifo/FIFOs: nothing to exercise here
  }
  return { dir, fifo };
}

/** One encoded `struct js_event` record (little-endian, 8 bytes). */
function jsRecord(type: number, number: number, value: number, time = 0): Buffer {
  const buffer = Buffer.alloc(JS_EVENT_SIZE);
  buffer.writeUInt32LE(time, 0);
  buffer.writeUInt16LE(type, 4);
  buffer.writeUInt8(number, 6);
  buffer.writeInt8(value, 7);
  return buffer;
}

type ButtonReport = { index: number; buttonCode: number; value: number };

/** Recording sink for the source handlers. */
function makeHandlers(): ControllerSourceHandlers & {
  connected: Array<{ name: string; index: number }>;
  disconnected: number[];
  buttons: ButtonReport[];
} {
  return {
    connected: [],
    disconnected: [],
    buttons: [],
    deviceConnected(identity, index) {
      this.connected.push({ name: identity.name, index });
    },
    deviceDisconnected(index) {
      this.disconnected.push(index);
    },
    buttonEvent(index, buttonCode, value) {
      this.buttons.push({ index, buttonCode, value });
    },
  };
}

const waitFor = (predicate: () => boolean, timeoutMs = 3000, message = 'controller event'): Promise<void> =>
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
    timeoutMs,
    `timed out waiting for ${message}`,
  );

describe('LinuxControllerSource nonblocking read loop (adapter level)', () => {
  it('polls through EAGAIN, delivers events after idle stretches, and stops without hanging', async () => {
    const fifoDir = makeJsFifoDir('s07-eagain-');
    if (!fifoDir) {
      return;
    }
    const { fifo } = fifoDir;
    const handlers = makeHandlers();
    // sysfsInputDir → a dir with no `js0`, so identity stays empty (a FIFO has
    // no input-core attributes) and this test stays hermetic on dev machines
    // that DO have a real /sys/class/input/js0. The read loop is the subject.
    const source = new LinuxControllerSource({
      devInputDir: fifoDir.dir,
      sysfsInputDir: fifoDir.dir,
      logger: NOOP_LOGGER,
    });

    // No writer exists: a BLOCKING open would hang here forever. The
    // nonblocking open must succeed and the loop must settle into EAGAIN polling.
    await withTimeout(source.start(handlers), 3000, 'source.start()');
    expect(handlers.connected).toEqual([{ name: '', index: 0 }]);

    // Idle stretch far longer than the poll interval: EAGAIN → sleep → retry,
    // repeatedly, without the loop ever dying or parking a thread.
    await new Promise((resolve) => setTimeout(resolve, IDLE_READ_POLL_MS * 12));
    expect(handlers.buttons).toEqual([]);

    let writer = openSync(fifo, constants.O_WRONLY | constants.O_NONBLOCK);
    try {
      // First event after the idle stretch: still delivered.
      writeSync(writer, jsRecord(JS_EVENT_BUTTON, 0, 1));
      await waitFor(() => handlers.buttons.length >= 1, 3000, 'first button event');
      expect(handlers.buttons).toEqual([{ index: 0, buttonCode: 0, value: 1 }]);

      // Another idle stretch, then a batch of records in ONE write.
      await new Promise((resolve) => setTimeout(resolve, IDLE_READ_POLL_MS * 8));
      writeSync(
        writer,
        Buffer.concat([jsRecord(JS_EVENT_BUTTON, 0, 0), jsRecord(JS_EVENT_BUTTON, 15, 1)]),
      );
      await waitFor(() => handlers.buttons.length >= 3, 3000, 'batched button events');
      expect(handlers.buttons.slice(1)).toEqual([
        { index: 0, buttonCode: 0, value: 0 },
        { index: 0, buttonCode: 15, value: 1 },
      ]);

      // Axis deflection → synthesized dpad-equivalent button press.
      writeSync(writer, jsRecord(JS_EVENT_AXIS, 0, 100));
      await waitFor(() => handlers.buttons.length >= 4, 3000, 'axis transition');
      expect(handlers.buttons[3]).toEqual({ index: 0, buttonCode: 17, value: 1 });

      // A partial record (fewer than JS_EVENT_SIZE bytes) must not crash the
      // loop nor emit anything: it is dropped.
      const before = handlers.buttons.length;
      writeSync(writer, Buffer.from([0x01, 0x02, 0x03]));
      await new Promise((resolve) => setTimeout(resolve, IDLE_READ_POLL_MS * 4));
      expect(handlers.buttons).toHaveLength(before);

      // …and the loop is STILL alive after the partial record.
      writeSync(writer, jsRecord(JS_EVENT_BUTTON, 15, 0));
      await waitFor(() => handlers.buttons.length >= before + 1, 3000, 'event after partial record');
      expect(handlers.buttons[handlers.buttons.length - 1]).toEqual({ index: 0, buttonCode: 15, value: 0 });
    } finally {
      closeSync(writer);
    }

    // Clean stop: no hang, no further events, idempotent.
    const stopStartedAt = Date.now();
    await withTimeout(source.stop(), 2000, 'source.stop()');
    expect(Date.now() - stopStartedAt).toBeLessThan(1500);
    await source.stop(); // idempotent

    const eventCount = handlers.buttons.length + handlers.connected.length + handlers.disconnected.length;
    await new Promise((resolve) => setTimeout(resolve, IDLE_READ_POLL_MS * 8));
    expect(handlers.buttons.length + handlers.connected.length + handlers.disconnected.length).toBe(eventCount);
  }, 30_000);

  it('stop() while the loop is idle-polling returns immediately (shutdown regression)', async () => {
    const fifoDir = makeJsFifoDir('s07-eagain-stop-');
    if (!fifoDir) {
      return;
    }
    const handlers = makeHandlers();
    const source = new LinuxControllerSource({
      devInputDir: fifoDir.dir,
      sysfsInputDir: fifoDir.dir,
      logger: NOOP_LOGGER,
    });

    await withTimeout(source.start(handlers), 3000, 'source.start()');
    // Park the loop inside its EAGAIN sleep, then stop mid-poll.
    await new Promise((resolve) => setTimeout(resolve, IDLE_READ_POLL_MS * 2));

    const stopStartedAt = Date.now();
    await withTimeout(source.stop(), 1000, 'source.stop() during EAGAIN poll');
    expect(Date.now() - stopStartedAt).toBeLessThan(800);
  }, 10_000);
});
