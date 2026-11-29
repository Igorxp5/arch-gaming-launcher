/**
 * Internal typed event bus.
 *
 * Services (`game-session`, `power-service`, `controller-service`) publish
 * contract events here; the WebSocket transport subscribes and broadcasts the
 * matching event envelopes to every connected client. Nothing else talks to
 * the bus, so the flow stays one-directional:
 *
 *   service ──▶ bus ──▶ transport ──▶ all UI clients
 *
 * The bus is deliberately tiny and framework-light: `on` / `once` / `off` /
 * `onAny` / `emit`, typed over the six event names in `src/contracts/events`.
 * A throwing listener never breaks the emitter nor the other listeners; the
 * error is handed to the optional `onListenerError` hook instead.
 */
import { isEventName, type EventName, type EventPayloadMap } from '../contracts/events';

/** Listener for one event's payload. */
export type BusListener<E extends EventName> = (payload: EventPayloadMap[E]) => void;

/** Listener invoked for every emitted event, event name included. */
export type AnyBusListener = <E extends EventName>(event: E, payload: EventPayloadMap[E]) => void;

/** Called when a listener throws, so the emitter can keep going. */
export type BusErrorListener = (event: EventName, error: unknown) => void;

/** Removes the listener it was returned for. */
export type Unsubscribe = () => void;

export interface BusOptions {
  /** Receives any error thrown by a listener. Defaults to ignoring it. */
  onListenerError?: BusErrorListener;
}

/** The bus surface services and transport depend on (inject this interface). */
export interface ServerBus {
  /** Subscribe `listener` to `event`. Returns an unsubscribe function. */
  on<E extends EventName>(event: E, listener: BusListener<E>): Unsubscribe;
  /** Subscribe for exactly the next emission of `event`. */
  once<E extends EventName>(event: E, listener: BusListener<E>): Unsubscribe;
  /** Remove a previously registered `listener`. */
  off<E extends EventName>(event: E, listener: BusListener<E>): void;
  /** Subscribe to every event, event name included. */
  onAny(listener: AnyBusListener): Unsubscribe;
  /** Publish `payload` for `event` to all current listeners. */
  emit<E extends EventName>(event: E, payload: EventPayloadMap[E]): void;
}

/** Payload-erased listener as stored internally (registration re-validates). */
type StoredListener = (payload: never) => void;

/**
 * In-process event bus over the six contract event names.
 * Synchronous delivery, single process, no backpressure.
 */
export class EventBus implements ServerBus {
  private readonly listeners = new Map<EventName, Set<StoredListener>>();
  private readonly anyListeners = new Set<AnyBusListener>();
  private readonly onListenerError: BusErrorListener;

  constructor(options: BusOptions = {}) {
    this.onListenerError = options.onListenerError ?? (() => {});
  }

  on<E extends EventName>(event: E, listener: BusListener<E>): Unsubscribe {
    const set = this.listenersFor(event);
    const stored = requireFunction(listener) as unknown as StoredListener;
    set.add(stored);
    return () => set.delete(stored);
  }

  once<E extends EventName>(event: E, listener: BusListener<E>): Unsubscribe {
    const set = this.listenersFor(event);
    const target = requireFunction(listener);
    const stored = ((payload: never) => {
      set.delete(stored);
      (target as unknown as (value: never) => void)(payload);
    }) as StoredListener;
    set.add(stored);
    return () => set.delete(stored);
  }

  off<E extends EventName>(event: E, listener: BusListener<E>): void {
    this.listeners.get(assertEvent(event))?.delete(
      requireFunction(listener) as unknown as StoredListener,
    );
  }

  onAny(listener: AnyBusListener): Unsubscribe {
    const stored = requireFunction(listener);
    this.anyListeners.add(stored);
    return () => this.anyListeners.delete(stored);
  }

  emit<E extends EventName>(event: E, payload: EventPayloadMap[E]): void {
    const name = assertEvent(event);
    // Iterate snapshots: listeners may unsubscribe while being notified.
    const set = this.listeners.get(name);
    if (set) {
      for (const listener of [...set]) {
        try {
          (listener as unknown as (value: EventPayloadMap[E]) => void)(payload);
        } catch (error) {
          this.onListenerError(name, error);
        }
      }
    }
    for (const listener of [...this.anyListeners]) {
      try {
        listener(name, payload);
      } catch (error) {
        this.onListenerError(name, error);
      }
    }
  }

  /** Listeners for `event` (without `any` listeners), for diagnostics/tests. */
  listenerCount(event: EventName): number {
    return this.listeners.get(assertEvent(event))?.size ?? 0;
  }

  /** Drop every listener (shutdown). */
  clear(): void {
    this.listeners.clear();
    this.anyListeners.clear();
  }

  private listenersFor(event: EventName): Set<StoredListener> {
    const name = assertEvent(event);
    let set = this.listeners.get(name);
    if (!set) {
      set = new Set<StoredListener>();
      this.listeners.set(name, set);
    }
    return set;
  }
}

function assertEvent(event: EventName): EventName {
  if (!isEventName(event)) {
    throw new TypeError(`unknown event name: ${String(event)}`);
  }
  return event;
}

function requireFunction<T extends Function>(listener: T): T {
  if (typeof listener !== 'function') {
    throw new TypeError('bus listener must be a function');
  }
  return listener;
}
