/**
 * Controller service — turns raw joystick input into contract events.
 *
 * The OS side of controller input lives behind the `ControllerSource` port
 * (`src/server/adapters/linux/controller-source.ts` implements it). This
 * service owns everything that must be deterministic and testable:
 *
 * ```
 * ControllerSource ──handlers──▶ ControllerService ──▶ ServerBus
 *   /dev/input/js*                 filter · map · throttle   controller_*
 * ```
 *
 * Responsibilities
 * 1. Device filtering — `isDeviceAccepted` from `src/contracts/device-rules`
 *    runs before a device is reported. A rejected device is fully invisible:
 *    no `controller_connected` / `controller_disconnected` / `controller_input`
 *    ever references its index, and at most one debug line is logged per
 *    device. Buttons of an ignored device are dropped silently.
 * 2. Button mapping — raw js button codes → the eight semantic actions in
 *    `CONTROLLER_ACTIONS`. Codes with no mapping are ignored.
 * 3. Phases — the first `value 1` of a press → `press`, `value 0` →
 *    `release` (exactly once per press), and while the button is held the
 *    service itself drives auto-repeat: one `repeat` phase every
 *    `repeatIntervalMs`, never faster (see "Repeat throttling"). Repeated
 *    `value 1` events for an already-held button (js auto-repeat) are
 *    ignored: the timer alone decides when a `repeat` leaves the service.
 * 4. Index bookkeeping — the source's `index` is the contract index used in
 *    every event; `deviceConnected` / `deviceDisconnected` are forwarded
 *    one-to-one for accepted devices.
 *
 * Timing is injected (`ControllerServiceClock`), so the repeat behaviour is
 * tested with fake timers and never depends on wall-clock time.
 */
import {
  isDeviceAccepted,
  type ControllerFilterRules,
  type DeviceMatchRule,
  type InputDeviceIdentity,
} from '../../contracts/device-rules';
import type { ControllerAction, ControllerDeviceViewModel } from '../../contracts/view-models';
import type { ServerBus } from '../bus';
import type { Logger } from '../transport/logger';

/**
 * One normalized raw button transition as reported by a `ControllerSource`:
 * `buttonCode` is the js button number, `value` is `1` pressed / `0` released.
 * Sources may report values outside `0`/`1` (malformed or unmapped js data);
 * the service drops those via `isKnownButtonValue`.
 */
export type ControllerButtonEvent = {
  buttonCode: number;
  value: number;
};

/** Callbacks a source calls to report what happened on `/dev/input`. */
export interface ControllerSourceHandlers {
  /**
   * A js node appeared. `index` is the joystick index from the device path
   * (`js<N>` → `N`) and is the contract index of this device.
   */
  deviceConnected(identity: InputDeviceIdentity, index: number): void;
  /** The js node for `index` disappeared. */
  deviceDisconnected(index: number): void;
  /**
   * A button of the device for `index` changed. `value` is `1` (pressed) or
   * `0` (released). The source may report `value 1` repeatedly while the
   * button is held (hardware auto-repeat); the service ignores those repeats
   * and drives the throttled `repeat` phases itself.
   */
  buttonEvent(index: number, buttonCode: number, value: number): void;
}

/**
 * Port implemented by the Linux js source and by test fakes.
 *
 * `start` must attach whatever watchers the implementation needs and replay
 * devices that are already present before returning, so a service that starts
 * after boot still sees the current state. `stop` releases everything and is
 * idempotent; no handler may fire after it returned.
 */
export interface ControllerSource {
  start(handlers: ControllerSourceHandlers): void | Promise<void>;
  stop(): void | Promise<void>;
}

/** Injectable timer seam so repeat throttling is testable with fake timers. */
export interface ControllerServiceClock {
  /** Monotonic-ish current time in milliseconds. */
  now(): number;
  /** Arm `callback` to run once after `delayMs`. */
  setTimeout(callback: () => void, delayMs: number): unknown;
  /** Cancel a timer previously armed by `setTimeout`. */
  clearTimeout(handle: unknown): void;
}

/** The real clock; the composition root (S06) can pass it straight through. */
export const SYSTEM_CLOCK: ControllerServiceClock = {
  now: () => Date.now(),
  setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/**
 * Raw js button code → semantic action.
 *
 * Codes are js button numbers as they arrive on the js interface
 * (`/dev/input/js*`): for `JS_EVENT_BUTTON` this is the event `code` byte
 * (`EV_KEY`-class events only). The Linux adapter additionally converts
 * left-stick axis deflections into synthesized button events (see
 * `axisButtonTransitions` in `src/server/adapters/linux/controller-source.ts`),
 * so analog navigation needs no special handling here either.
 *
 * Codes verified against the production pad (vpad Slot 1, an Xbox-360-class
 * device): its MENU button reports js 8 and its d-pad is analog axes 6/7
 * (no js buttons 12-15). Y is `power`: it opens the power dialog directly
 * from main mode, and while a game runs the UI gate (B01) drops it.
 *
 * | js button | meaning                          | action  |
 * | --------- | -------------------------------- | ------- |
 * | 0         | A (bottom face)                  | `ok`    |
 * | 1         | B (right face)                   | `back`  |
 * | 3         | Y (top face)                     | `power` |
 * | 8         | MENU                             | `menu`  |
 * | 12        | d-pad up                         | `up`    |
 * | 13        | d-pad down                       | `down`  |
 * | 14        | d-pad left                       | `left`  |
 * | 15        | d-pad right                      | `right` |
 * | 16        | left stick X− (deflected left)   | `left`  |
 * | 17        | left stick X+ (deflected right)  | `right` |
 * | 18        | left stick Y− (deflected up)     | `up`    |
 * | 19        | left stick Y+ (deflected down)   | `down`  |
 * | 20        | dpad axis X− (js11, deflected left)  | `left`  |
 * | 21        | dpad axis X+ (js11, deflected right) | `right` |
 * | 22        | dpad axis Y− (js11, deflected up)    | `up`    |
 * | 23        | dpad axis Y+ (js11, deflected down)  | `down`  |
 * | other     | unknown / unmapped               | —       |
 *
 * All other face/shoulder/trigger/stick-press buttons and the right stick
 * are intentionally unmapped: the launcher UI only needs the eight semantic
 * actions. Unknown codes are ignored. `menu` is mapped but never drives
 * navigation: the game-menu watcher (see `services/game-menu.ts`) turns a
 * press into `game_menu_requested` while a game runs.
 */
export const BUTTON_ACTION_MAP: Readonly<Record<number, ControllerAction>> = Object.freeze({
  0: 'ok',
  1: 'back',
  3: 'power',
  8: 'menu',
  12: 'up',
  13: 'down',
  14: 'left',
  15: 'right',
  16: 'left',
  17: 'right',
  18: 'up',
  19: 'down',
  20: 'left',
  21: 'right',
  22: 'up',
  23: 'down',
});

/** Resolve a raw button code to a semantic action, `null` when unmapped. */
export function mapButtonCodeToAction(buttonCode: number): ControllerAction | null {
  const action = BUTTON_ACTION_MAP[buttonCode];
  return action ?? null;
}

/** Whether `event` is a usable, normalized button transition. */
export function isKnownButtonValue(event: ControllerButtonEvent): boolean {
  return (
    Number.isInteger(event.buttonCode) &&
    event.buttonCode >= 0 &&
    (event.value === 0 || event.value === 1)
  );
}

export interface ControllerServiceOptions {
  bus: ServerBus;
  source: ControllerSource;
  /** `controller.allow` / `controller.deny` from `launcher.yaml`. */
  rules?: ControllerFilterRules;
  clock?: ControllerServiceClock;
  /** Minimum delay between two `repeat` phases of the same button. */
  repeatIntervalMs?: number;
  logger?: Logger;
}

/** One accepted device. */
type ConnectedDevice = {
  identity: InputDeviceIdentity;
  /** button code → the moment its current press started. */
  pressed: Map<number, number>;
};

/** One in-flight throttled repeat for one device/button. */
type ActiveRepeat = {
  /** When the current press started (ms). */
  pressedAt: number;
  /** When the last `press`/`repeat` phase was emitted (ms). */
  emittedAt: number;
  /** Pending timer, or `null` when nothing is armed. */
  timer: unknown;
};

/** Default gap between two auto-repeat phases. */
export const DEFAULT_REPEAT_INTERVAL_MS = 350;

/**
 * See the module header for the full behaviour. Not thread-safe by design:
 * everything runs on the single Node event loop.
 */
export class ControllerService {
  private readonly bus: ServerBus;
  private readonly source: ControllerSource;
  private readonly allow: readonly DeviceMatchRule[];
  private readonly deny: readonly DeviceMatchRule[];
  private readonly clock: ControllerServiceClock;
  private readonly repeatIntervalMs: number;
  private readonly logger: Logger;

  /** Accepted devices, keyed by contract index. */
  private readonly devices = new Map<number, ConnectedDevice>();
  /** Indexes of devices the filter rejected (one debug line each). */
  private readonly ignored = new Set<number>();
  /** Throttled repeat state, flattened as `index:buttonCode`. */
  private readonly repeats = new Map<string, ActiveRepeat>();
  private started = false;

  constructor(options: ControllerServiceOptions) {
    this.bus = options.bus;
    this.source = options.source;
    this.allow = options.rules?.allow ?? [];
    this.deny = options.rules?.deny ?? [];
    this.clock = options.clock ?? SYSTEM_CLOCK;
    this.repeatIntervalMs = options.repeatIntervalMs ?? DEFAULT_REPEAT_INTERVAL_MS;
    if (!Number.isFinite(this.repeatIntervalMs) || this.repeatIntervalMs <= 0) {
      throw new RangeError('repeatIntervalMs must be a positive finite number');
    }
    this.logger = options.logger ?? { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };
  }

  /** Attach the source. Devices already present are reported by the source. */
  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    await this.source.start({
      deviceConnected: (identity, index) => this.onDeviceConnected(identity, index),
      deviceDisconnected: (index) => this.onDeviceDisconnected(index),
      buttonEvent: (index, buttonCode, value) => this.onButtonEvent(index, buttonCode, value),
    });
  }

  /** Detach the source and drop all state (every timer is cancelled). */
  async stop(): Promise<void> {
    if (!this.started) return;
    this.started = false;
    await this.source.stop();
    for (const repeat of this.repeats.values()) {
      if (repeat.timer !== null) this.clock.clearTimeout(repeat.timer);
    }
    this.repeats.clear();
    this.devices.clear();
    this.ignored.clear();
  }

  /** Contract indexes of the currently accepted devices. */
  connectedIndexes(): number[] {
    return [...this.devices.keys()];
  }

  /**
   * Snapshot of the currently accepted controllers as view models. Used to
   * replay `controller_connected` to a client that connects after the devices
   * were already enumerated at startup (before the transport was listening).
   */
  connectedControllers(): ControllerDeviceViewModel[] {
    return [...this.devices.entries()].map(([index, device]) => ({
      index,
      name: device.identity.name,
    }));
  }

  private onDeviceConnected(identity: InputDeviceIdentity, index: number): void {
    if (!Number.isInteger(index) || index < 0) {
      this.logger.warn('controller: ignoring device report with invalid index', { index });
      return;
    }
    if (this.devices.has(index) || this.ignored.has(index)) return;

    if (!isDeviceAccepted(identity, { allow: this.allow, deny: this.deny })) {
      this.ignored.add(index);
      this.logger.debug('controller: device ignored by filter', {
        index,
        name: identity.name,
        vendor: identity.vendor,
        product: identity.product,
        path: identity.path,
      });
      return;
    }

    this.devices.set(index, { identity, pressed: new Map() });
    this.bus.emit('controller_connected', { device: { index, name: identity.name } });
  }

  private onDeviceDisconnected(index: number): void {
    if (this.ignored.delete(index)) return;
    const device = this.devices.get(index);
    if (!device) return;

    this.devices.delete(index);
    this.clearRepeats(index);
    this.bus.emit('controller_disconnected', { index });
  }

  private onButtonEvent(index: number, buttonCode: number, value: number): void {
    const device = this.devices.get(index);
    if (!device) return; // unknown or filtered device → nothing at all
    if (!isKnownButtonValue({ buttonCode, value })) return;

    const action = mapButtonCodeToAction(buttonCode);
    if (action === null) return;

    const key = repeatKey(index, buttonCode);
    if (value === 1) {
      this.pressOrRepeat(device, key, index, action);
    } else {
      this.release(device, key, index, action);
    }
  }

  private pressOrRepeat(
    device: ConnectedDevice,
    key: string,
    index: number,
    action: ControllerAction,
  ): void {
    if (this.repeats.has(key)) {
      // Hardware auto-repeat while held: the timer alone decides when the
      // next `repeat` phase is emitted, so this event is dropped.
      return;
    }
    const now = this.clock.now();
    const [, buttonCode] = splitKey(key);
    device.pressed.set(buttonCode, now);
    const active: ActiveRepeat = { pressedAt: now, emittedAt: now, timer: null };
    this.repeats.set(key, active);
    this.bus.emit('controller_input', { index, action, phase: 'press' });
    this.arm(active, key, index, action, this.repeatIntervalMs);
  }

  private release(
    device: ConnectedDevice,
    key: string,
    index: number,
    action: ControllerAction,
  ): void {
    const active = this.repeats.get(key);
    if (!active) return; // never pressed (or already released) → nothing
    const [, buttonCode] = splitKey(key);
    device.pressed.delete(buttonCode);
    this.repeats.delete(key);
    if (active.timer !== null) this.clock.clearTimeout(active.timer);
    this.bus.emit('controller_input', { index, action, phase: 'release' });
  }

  /** Emit one `repeat` phase and re-arm the timer for the next one. */
  private emitRepeat(
    active: ActiveRepeat,
    key: string,
    index: number,
    action: ControllerAction,
    now: number,
  ): void {
    active.emittedAt = now;
    this.bus.emit('controller_input', { index, action, phase: 'repeat' });
    // Re-arm only while the press is still live (release may have deleted it).
    if (this.repeats.get(key) === active) {
      this.arm(active, key, index, action, this.repeatIntervalMs);
    }
  }

  private arm(
    active: ActiveRepeat,
    key: string,
    index: number,
    action: ControllerAction,
    delayMs: number,
  ): void {
    active.timer = this.clock.setTimeout(() => {
      active.timer = null;
      const device = this.devices.get(index);
      if (!device) return;
      const [, buttonCode] = splitKey(key);
      if (!device.pressed.has(buttonCode)) return;
      this.emitRepeat(active, key, index, action, this.clock.now());
    }, delayMs);
  }

  private clearRepeats(index: number): void {
    for (const [key, repeat] of [...this.repeats]) {
      if (splitKey(key)[0] !== index) continue;
      this.repeats.delete(key);
      if (repeat.timer !== null) this.clock.clearTimeout(repeat.timer);
    }
  }
}

function repeatKey(index: number, buttonCode: number): string {
  return `${index}:${buttonCode}`;
}

function splitKey(key: string): [number, number] {
  const separator = key.indexOf(':');
  return [Number(key.slice(0, separator)), Number(key.slice(separator + 1))];
}
