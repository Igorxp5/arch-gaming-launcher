/**
 * Linux controller source — reads `/dev/input/js*` and feeds a
 * `ControllerSourceHandlers` sink (see `services/controller-service.ts`).
 *
 * This is the ONLY controller module allowed OS side effects (AGENTS.md §8).
 * Everything that can be pure lives in exported functions at the top of this
 * file and is unit-tested without touching real devices:
 *
 * - `decodeJsEvent`        — js_event struct decoder (8-byte LE records)
 * - `detectJsLayout` /
 *   `normalizeJs11Axis`    — js11 ABI (kernel 6.15+) layout detection/rescale
 * - `axisButtonFor` /
 *   `axisTransitions`      — analog stick/dpad axes → synthesized buttons
 * - `normalizeDeviceName`  — kernel device name cleanup
 * - `parseHexU16OrNull`    — sysfs `idvendor`/`idproduct` parser
 * - `jsPathToIndex`        — `/dev/input/js3` → `3`
 * - `sysfsDevpathFromRealpath` — sysfs DEVPATH from a realpath
 *
 * Record ABI: both the legacy layout (`u32 time; u16 type; u8 number; s8
 * value`) and the js11 layout (`u32 time; s16 value; u8 type; u8 number`,
 * kernel 6.15+, e.g. Fedora 44) are supported. Each device's layout is
 * detected from the INIT state dump the kernel replays on open
 * (`detectJsLayout`); decoding with the wrong layout silently turns every
 * button press into button 1, drops every release and loses all axes.
 * Under js11 the vpad-style pads expose their d-pad as full-range axes 6/7;
 * those synthesize direction buttons 20-23 (see `axisButtonFor`).
 *
 * Device identity (name, VID/PID, DEVPATH) is captured BEFORE the service
 * runs the allow/deny filter. It comes from the INPUT CORE, never from udev
 * `by-id` symlinks (virtual uinput pads have no USB properties at all): the
 * `/sys/class/input/inputN/{name,idvendor,idproduct}` attributes expose
 * exactly the fields `EVIOCGNAME`/`EVIOCGID` return from `struct input_dev`,
 * and Node has no `ioctl`, so these attributes are the input-core source we
 * read. A missing `idvendor`/`idproduct` (uinput) yields `null`.
 *
 * The input-core dir is found two ways: the `js<N>` node's realpath when
 * `/dev/input/js*` is a sysfs symlink, otherwise — on systems where the node
 * is a real character device (Arch/devtmpfs) — via the kernel class symlink
 * `/sys/class/input/js<N>`, whose target lives in the input-core dir. Without
 * that fallback every identity came back with an empty name on such systems,
 * silently breaking name-based allow rules.
 *
 * Hotplug: the adapter watches the device directory with `fs.watch` and
 * attaches/detaches `js<N>` nodes as they appear/disappear; the joystick
 * index `N` is the contract index.
 */
import { promises as fsp, watch as fsWatch, realpathSync, constants, type FSWatcher } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import * as path from 'node:path';

import type { InputDeviceIdentity } from '../../../contracts/device-rules';
import type {
  ControllerSource,
  ControllerSourceHandlers,
} from '../../services/controller-service';
import { NOOP_LOGGER, type Logger } from '../../transport/logger';

// ---------------------------------------------------------------------------
// Pure helpers (unit-tested; no OS access)
// ---------------------------------------------------------------------------

/** Size of one js_event record — identical in both ABIs (8 bytes). */
export const JS_EVENT_SIZE = 8;

/** js event types (`<linux/input.h>`). The INIT flag is OR-ed onto them. */
export const JS_EVENT_BUTTON = 0x01;
export const JS_EVENT_AXIS = 0x02;
export const JS_EVENT_INIT = 0x80;

/**
 * js_event record layouts. The legacy ABI (joydev ABI ≤ 10) is
 * `{ __u32 time; __u16 type; __u8 number; __s8 value }`. The js11 ABI
 * (kernel 6.15+, e.g. Fedora 44) reorders and widens it to
 * `{ __u32 time; __s16 value; __u8 type; __u8 number }` — same 8 bytes, and
 * the axis values carry the full s16 resolution instead of a signed byte.
 */
export type JsLayout = 'legacy' | 'js11';

/**
 * When the O_NONBLOCK js fd has no events ready, the read returns EAGAIN;
 * `readLoop` waits this long before retrying. Small enough that button
 * latency stays imperceptible, large enough not to busy-spin the loop.
 */
export const IDLE_READ_POLL_MS = 5;

/** Whether a read rejection is "no data ready yet" on a nonblocking fd. */
function isWouldBlock(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === 'EAGAIN' || code === 'EWOULDBLOCK';
}

/** Timer sleep that never holds the event loop open on its own. */
function sleep(ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, ms).unref();
  });
}

/** One decoded js event record. */
export type JsEvent = {
  /** Event age in milliseconds (monotonic clock at emission). */
  time: number;
  /** `JS_EVENT_BUTTON` / `JS_EVENT_AXIS`, possibly with `JS_EVENT_INIT` set. */
  type: number;
  /** Button number (buttons) or axis number (axes) — the js `number` byte. */
  number: number;
  /**
   * Raw js value (signed byte): `-127..127` for axes, `0`/`1` for buttons.
   * js11 s16 axis values are rescaled to this scale by `decodeJsEvent`.
   */
  value: number;
};

/**
 * Decode one little-endian `js_event` record from `buffer` at `offset`,
 * according to `layout` (legacy by default). Returns `null` when the buffer
 * does not hold a full record — callers must then drop the remainder, never
 * guess. js11 axis values are rescaled to the legacy `-127..127` scale so
 * downstream deadzone logic stays layout-independent.
 */
export function decodeJsEvent(
  buffer: Uint8Array,
  offset = 0,
  layout: JsLayout = 'legacy',
): JsEvent | null {
  if (buffer.length - offset < JS_EVENT_SIZE) return null;
  const view =
    buffer instanceof DataView
      ? buffer
      : new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const time = view.getUint32(offset, true);
  if (layout === 'js11') {
    const type = view.getUint8(offset + 6);
    const value = view.getInt16(offset + 4, true);
    const isAxis = (type & ~JS_EVENT_INIT) === JS_EVENT_AXIS;
    return {
      time,
      type,
      number: view.getUint8(offset + 7),
      value: isAxis ? normalizeJs11Axis(value) : value,
    };
  }
  return {
    time,
    type: view.getUint16(offset + 4, true),
    number: view.getUint8(offset + 6),
    value: view.getInt8(offset + 7),
  };
}

/**
 * Rescale one js11 s16 axis value to the legacy `-127..127` scale. Small
 * values (e.g. hat-style -1/0/1) pass through untouched; full-range
 * deflections divide down, saturating at ±127.
 */
export function normalizeJs11Axis(value: number): number {
  if (value > 127) return Math.min(127, Math.round(value / 256));
  if (value < -127) return Math.max(-127, Math.round(value / 256));
  return value;
}

/** Whether `type` is a valid (INIT-flag-allowed) BUTTON/AXIS event type. */
function isJsTypeByte(type: number): boolean {
  const base = type & ~JS_EVENT_INIT;
  return base === JS_EVENT_BUTTON || base === JS_EVENT_AXIS;
}

/**
 * Decide the record layout of a freshly read batch from the device, or return
 * null when nothing in it is conclusive. The kernel replays the whole device
 * state as INIT records right after open, so the first batch of a real
 * device always decides it here. Ambiguity rule: a legacy INIT record has
 * the INIT flag in its u16 type slot, a js11 INIT record has it in its u8
 * type byte — both cannot hold at once. Without INIT records (e.g. tests) a
 * valid legacy type slot wins over a valid js11 type byte.
 */
export function detectJsLayout(buffer: Uint8Array, bytesRead: number): JsLayout | null {
  const view =
    buffer instanceof DataView
      ? buffer
      : new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  let sawLegacyPlain = false;
  let sawJs11Plain = false;
  for (let offset = 0; offset + JS_EVENT_SIZE <= bytesRead; offset += JS_EVENT_SIZE) {
    const legacyType = view.getUint16(offset + 4, true);
    const js11Type = view.getUint8(offset + 6);
    if (legacyType & JS_EVENT_INIT) {
      if (isJsTypeByte(legacyType)) return 'legacy';
    } else if (js11Type & JS_EVENT_INIT) {
      if (isJsTypeByte(js11Type)) return 'js11';
    } else if (isJsTypeByte(legacyType)) {
      sawLegacyPlain = true;
    } else if (isJsTypeByte(js11Type)) {
      sawJs11Plain = true;
    }
  }
  if (sawLegacyPlain) return 'legacy';
  if (sawJs11Plain) return 'js11';
  return null;
}

/** Strip the `JS_EVENT_INIT` flag (init events are processed identically). */
export function jsEventType(type: number): number {
  return type & ~JS_EVENT_INIT;
}

/**
 * Synthesized button number for a stick or D-pad axis deflection, so analog
 * inputs work as dpad equivalents (see the service's `BUTTON_ACTION_MAP`).
 * Axis values are on the legacy `-127..127` scale (js11 values are rescaled
 * at decode time); a deflection counts only past the deadzone:
 *
 * | axis            | deflection   | button |
 * | --------------- | ------------ | ------ |
 * | 0 (stick X)     | negative (←) | 16     |
 * | 0 (stick X)     | positive (→) | 17     |
 * | 1 (stick Y)     | negative (↑) | 18     |
 * | 1 (stick Y)     | positive (↓) | 19     |
 * | 6 (dpad X, js11) | negative (←) | 20    |
 * | 6 (dpad X, js11) | positive (→) | 21    |
 * | 7 (dpad Y, js11) | negative (↑) | 22    |
 * | 7 (dpad Y, js11) | positive (↓) | 23    |
 *
 * Axes 6/7 are ONLY D-pad axes under the js11 layout: the vpad-style pads
 * declare X, Y, Z, RX, RY, RZ, HAT0X, HAT0Y, which js11 numbers 0..7. Under
 * the legacy layout those numbers are throttle/rudder and stay unmapped.
 * Any other axis returns `null` (right stick, triggers, hats stay unmapped).
 */
export const AXIS_DEADZONE = 64;

export function axisButtonFor(
  axis: number,
  value: number,
  deadzone = AXIS_DEADZONE,
  layout: JsLayout = 'legacy',
): number | null {
  const direction = value > deadzone ? 1 : value < -deadzone ? -1 : 0;
  if (direction === 0) return null;
  if (axis === 0 || axis === 1) return 16 + axis * 2 + (direction > 0 ? 1 : 0);
  if (layout === 'js11' && (axis === 6 || axis === 7)) {
    return 20 + (axis - 6) * 2 + (direction > 0 ? 1 : 0);
  }
  return null;
}

/**
 * Turn one axis event into synthesized button transitions, given the button
 * currently held on that axis (`null` = none). Releasing happens implicitly:
 * the new deflection is either another button (release old + press new), the
 * same one (no transition), or none (release old).
 */
export function axisTransitions(
  axis: number,
  value: number,
  activeButton: number | null,
  deadzone = AXIS_DEADZONE,
  layout: JsLayout = 'legacy',
): Array<{ buttonCode: number; value: number }> {
  const next = axisButtonFor(axis, value, deadzone, layout);
  if (next === activeButton) return [];
  const events: Array<{ buttonCode: number; value: number }> = [];
  if (activeButton !== null) events.push({ buttonCode: activeButton, value: 0 });
  if (next !== null) events.push({ buttonCode: next, value: 1 });
  return events;
}

/**
 * Normalize a raw kernel device name: cut at the first NUL (sysfs reads may
 * include padding), trim, and collapse internal whitespace runs.
 */
export function normalizeDeviceName(raw: string | null | undefined): string {
  if (raw === null || raw === undefined) return '';
  const cut = raw.split('\u0000')[0] ?? '';
  return cut.trim().replace(/\s+/g, ' ');
}

/**
 * Parse a sysfs hex id (`idvendor`/`idproduct`: `045e`, `0x045e`) to a
 * number. Anything else (`(NULL)`, empty, garbage) → `null`.
 */
export function parseHexU16OrNull(raw: string | null | undefined): number | null {
  if (raw === null || raw === undefined) return null;
  const trimmed = raw.trim();
  if (!/^(0[xX])?[0-9a-fA-F]{1,4}$/.test(trimmed)) return null;
  return parseInt(trimmed.replace(/^0[xX]/, ''), 16);
}

/**
 * `/dev/input/js3` (or a bare `js3` basename) → `3`; anything else → `null`.
 * The joystick number is stable while the node exists and is used as the
 * contract `index`.
 */
export function jsPathToIndex(nodePath: string): number | null {
  const base = path.basename(nodePath);
  const match = /^js(\d+)$/.exec(base);
  if (!match) return null;
  const index = Number(match[1]);
  return Number.isSafeInteger(index) ? index : null;
}

/**
 * sysfs DEVPATH from a device realpath: `/sys/devices/platform/.../js0` →
 * `/devices/platform/.../js0`. Paths outside `/sys` (weird bind mounts) map
 * to `null`, matching the "unknown" identity convention.
 */
export function sysfsDevpathFromRealpath(realpath: string | null | undefined): string | null {
  if (!realpath || !realpath.startsWith('/sys/')) return null;
  return realpath.slice('/sys'.length);
}

// ---------------------------------------------------------------------------
// The real source
// ---------------------------------------------------------------------------

export interface LinuxControllerSourceOptions {
  /** Directory holding the `js*` nodes. Default `/dev/input`. */
  devInputDir?: string;
  /**
   * Kernel input class directory used as the identity fallback. Default
   * `/sys/class/input`. On systems where `/dev/input/js*` are real character
   * device nodes (not sysfs symlinks), `realpath` cannot reach the input-core
   * dir, so `<sysfsInputDir>/js<N>` (a symlink to the input-core dir) is used
   * to read `name`/`idvendor`/`idproduct` and derive the DEVPATH.
   */
  sysfsInputDir?: string;
  logger?: Logger;
}

/** One attached js device: fd plus per-axis synthesized-button bookkeeping. */
type AttachedDevice = {
  index: number;
  path: string;
  /** Axis number → currently held synthesized button (or none). */
  axisButtons: Map<number, number | null>;
  /**
   * Record layout once decided from the INIT dump the kernel replays on
   * open; null until a conclusive batch arrives (records before that are
   * skipped rather than decoded with a guess).
   */
  layout: JsLayout | null;
  stopped: boolean;
  /** Open handle; closed by `detach` so a pending read unblocks. */
  handle: FileHandle | null;
};

/**
 * Real `ControllerSource` over `/dev/input/js*`. See the module header.
 * Unit tests must not instantiate this against real devices; the exported
 * pure functions above carry the testable logic.
 */
export class LinuxControllerSource implements ControllerSource {
  private readonly devInputDir: string;
  private readonly sysfsInputDir: string;
  private readonly logger: Logger;
  private handlers: ControllerSourceHandlers | null = null;
  private watcher: FSWatcher | null = null;
  private readonly devices = new Map<number, AttachedDevice>();

  constructor(options: LinuxControllerSourceOptions = {}) {
    this.devInputDir = options.devInputDir ?? '/dev/input';
    this.sysfsInputDir = options.sysfsInputDir ?? '/sys/class/input';
    this.logger = options.logger ?? NOOP_LOGGER;
  }

  async start(handlers: ControllerSourceHandlers): Promise<void> {
    if (this.handlers) return;
    this.handlers = handlers;
    this.watcher = this.watchHotplug();
    await this.attachExisting();
  }

  async stop(): Promise<void> {
    this.handlers = null;
    this.watcher?.close();
    this.watcher = null;
    for (const device of this.devices.values()) {
      await this.detach(device);
    }
    this.devices.clear();
  }

  private watchHotplug(): FSWatcher {
    const watcher = watchDir(this.devInputDir, (node) => {
      if (jsPathToIndex(node) === null) return;
      void this.refresh();
    });
    return watcher;
  }

  /** Reconcile attached devices with the directory contents (hotplug). */
  private async refresh(): Promise<void> {
    if (!this.handlers) return;
    await this.attachExisting();
    // Detach indexes whose node vanished (read errors also detach lazily).
    for (const [index, device] of [...this.devices]) {
      if (!(await jsNodeExists(path.join(this.devInputDir, `js${index}`)))) {
        await this.detach(device);
        this.devices.delete(index);
        this.handlers.deviceDisconnected(index);
      }
    }
  }

  private async attachExisting(): Promise<void> {
    const handlers = this.handlers;
    if (!handlers) return;
    let names: string[];
    try {
      names = await fsp.readdir(this.devInputDir);
    } catch (error) {
      this.logger.warn('controller: cannot read input directory', {
        dir: this.devInputDir,
        error,
      });
      return;
    }
    for (const name of names.sort()) {
      const index = jsPathToIndex(name);
      if (index === null || this.devices.has(index)) continue;
      await this.attach(index, handlers);
    }
  }

  private async attach(index: number, handlers: ControllerSourceHandlers): Promise<void> {
    const nodePath = path.join(this.devInputDir, `js${index}`);
    let handle: FileHandle;
    try {
      // O_NONBLOCK is load-bearing: with a blocking fd, an idle js device
      // parks a libuv threadpool worker in joydev_read() indefinitely. Node
      // joins its threadpool during process teardown, so a pending blocking
      // read makes process.exit() hang — graceful shutdown (S06 SIGTERM)
      // becomes impossible whenever a pad is connected but idle. Nonblocking
      // reads return EAGAIN instead and `readLoop` polls; see below.
      handle = await fsp.open(nodePath, constants.O_RDONLY | constants.O_NONBLOCK);
    } catch (error) {
      // Permission denied or vanished node: not our business to spam.
      this.logger.debug('controller: cannot open js device', { nodePath, error });
      return;
    }

    const identity = await captureIdentity(nodePath, handle, this.sysfsInputDir, this.logger);
    const device: AttachedDevice = {
      index,
      path: nodePath,
      axisButtons: new Map(),
      layout: null,
      stopped: false,
      handle,
    };
    this.devices.set(index, device);
    // Identity is captured BEFORE the service may accept the device.
    handlers.deviceConnected(identity, index);
    void this.readLoop(device, handlers);
  }

  /** Decode 8-byte records until the device disappears or errors out. */
  private async readLoop(device: AttachedDevice, handlers: ControllerSourceHandlers): Promise<void> {
    const handle = device.handle;
    if (!handle) return;
    const buffer = Buffer.alloc(JS_EVENT_SIZE * 16);
    let gone = false;
    try {
      while (!device.stopped) {
        let bytesRead: number;
        try {
          ({ bytesRead } = await handle.read(buffer, 0, buffer.length, null));
        } catch (error) {
          if (isWouldBlock(error)) {
            // O_NONBLOCK (see `attach`): no events ready. Park briefly so
            // input latency stays imperceptible without ever blocking a
            // libuv thread — and without busy-spinning.
            await sleep(IDLE_READ_POLL_MS);
            continue;
          }
          throw error;
        }
        if (device.stopped) break;
        if (bytesRead === 0) {
          // EOF (device unplugged under us): poll; `refresh` detaches soon.
          await sleep(IDLE_READ_POLL_MS);
          continue;
        }
        if (device.layout === null) {
          const detected = detectJsLayout(buffer, bytesRead);
          if (detected === null) {
            // No conclusive record yet: skip rather than decode with a guess.
            // Real devices always replay their INIT state as the first batch.
            continue;
          }
          device.layout = detected;
          this.logger.debug('controller: js ABI layout detected', {
            path: device.path,
            layout: detected,
          });
        }
        const layout = device.layout;
        for (let offset = 0; offset + JS_EVENT_SIZE <= bytesRead; offset += JS_EVENT_SIZE) {
          const event = decodeJsEvent(buffer, offset, layout);
          if (event) this.onEvent(event, device, handlers);
        }
      }
    } catch (error) {
      if (!device.stopped) {
        this.logger.debug('controller: js read error (device gone?)', {
          path: device.path,
          error,
        });
        gone = true;
      }
    }

    if (this.devices.get(device.index) === device) this.devices.delete(device.index);
    if (gone && this.handlers === handlers) handlers.deviceDisconnected(device.index);
  }

  private onEvent(event: JsEvent, device: AttachedDevice, handlers: ControllerSourceHandlers): void {
    const kind = jsEventType(event.type);
    if (kind === JS_EVENT_BUTTON) {
      handlers.buttonEvent(device.index, event.number, event.value === 0 ? 0 : 1);
      return;
    }
    if (kind === JS_EVENT_AXIS) {
      const layout = device.layout ?? 'legacy';
      const active = device.axisButtons.get(event.number) ?? null;
      const transitions = axisTransitions(event.number, event.value, active, undefined, layout);
      device.axisButtons.set(event.number, axisButtonFor(event.number, event.value, undefined, layout));
      for (const transition of transitions) {
        handlers.buttonEvent(device.index, transition.buttonCode, transition.value);
      }
    }
    // Any other js type (timing/etc.) is ignored.
  }

  private async detach(device: AttachedDevice): Promise<void> {
    device.stopped = true;
    const handle = device.handle;
    device.handle = null;
    await handle?.close().catch(() => {});
  }
}

/**
 * Input-core directory from the kernel class symlink `<sysfsInputDir>/<js>`
 * (e.g. `/sys/class/input/js0`), which always points at the input-core dir
 * that holds `name`/`idvendor`/`idproduct` — even when `/dev/input/js*` is a
 * real character device node rather than a sysfs symlink. Returns null when
 * the class entry is absent or does not resolve into an `inputN` directory.
 */
export function inputCoreDirFromClassSymlink(
  sysfsInputDir: string,
  jsBasename: string,
): { inputCoreDir: string; realpath: string } | null {
  if (!/^js\d+$/.test(jsBasename)) return null;
  const realpath = safeRealpath(path.join(sysfsInputDir, jsBasename));
  const inputCoreDir = inputCoreDirFromJsRealpath(realpath);
  return inputCoreDir ? { inputCoreDir, realpath: realpath as string } : null;
}

/** Capture the input-core identity of the device behind an open js fd. */
async function captureIdentity(
  nodePath: string,
  handle: FileHandle,
  sysfsInputDir: string,
  logger: Logger,
): Promise<InputDeviceIdentity> {
  void handle; // reserved for an EVIOCGNAME/EVIOCGID ioctl once Node exposes it
  // Fast path: `/dev/input/jsN` symlinks into sysfs (some distros).
  const nodeRealpath = safeRealpath(nodePath);
  let inputDir = inputCoreDirFromJsRealpath(nodeRealpath);
  let devRealpath = nodeRealpath;
  // Fallback (Arch/devtmpfs): the js node is a real char device with no sysfs
  // link, so read identity via the kernel class symlink `/sys/class/input/jsN`.
  if (!inputDir) {
    const fallback = inputCoreDirFromClassSymlink(sysfsInputDir, path.basename(nodePath));
    if (fallback) {
      inputDir = fallback.inputCoreDir;
      devRealpath = fallback.realpath;
    }
  }
  const read = async (file: string): Promise<string | null> => {
    if (!inputDir) return null;
    try {
      return await fsp.readFile(path.join(inputDir, file), 'utf8');
    } catch {
      return null;
    }
  };
  const name = normalizeDeviceName(await read('name'));
  const vendor = parseHexU16OrNull(await read('idvendor'));
  const product = parseHexU16OrNull(await read('idproduct'));
  const devPath = sysfsDevpathFromRealpath(devRealpath);
  logger.debug('controller: js device seen', { nodePath, name, vendor, product, devPath });
  return { name, vendor, product, path: devPath };
}

/**
 * From `/sys/devices/.../input/input12/js0` to the input-core directory
 * `/sys/devices/.../input/input12` (where `name`/`idvendor`/`idproduct` live).
 */
export function inputCoreDirFromJsRealpath(realpath: string | null): string | null {
  if (!realpath || !path.basename(realpath).startsWith('js')) return null;
  const parent = path.dirname(realpath);
  return /^input\d+$/.test(path.basename(parent)) ? parent : null;
}

function safeRealpath(target: string): string | null {
  try {
    return realpathSync(target);
  } catch {
    return null;
  }
}

async function jsNodeExists(nodePath: string): Promise<boolean> {
  try {
    await fsp.stat(nodePath);
    return true;
  } catch {
    return false;
  }
}

/**
 * `fs.watch` wrapper that never throws on missing directories (CI has no
 * /dev/input) and ignores watch errors after teardown.
 */
function watchDir(dir: string, onNode: (name: string) => void): FSWatcher {
  let watcher: FSWatcher;
  try {
    watcher = fsWatch(dir);
  } catch {
    // Directory absent (e.g. CI): hotplug stays off, attachExisting may
    // still find nodes later only after a restart. Acceptable off-Linux.
    return { close: () => {} } as FSWatcher;
  }
  watcher.on('change', (_event, filename) => {
    if (filename) onNode(filename.toString());
  });
  watcher.on('error', () => {});
  return watcher;
}
