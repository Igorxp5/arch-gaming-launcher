/**
 * Shared fakes for the UI tests: an in-memory WebSocket double and fixtures.
 * No real sockets are ever opened in the UI suite.
 */
import { signal } from '@angular/core';
import { Subject } from 'rxjs';
import {
  buildActionEnvelope,
  type ActionName,
  type ActionPayloadMap,
  type ControllerDeviceViewModel,
  type GameViewModel,
  type ListGamesResult,
} from '../../src/contracts';
import type { SocketLike } from '../../src/ui/app/core/ws-client.service';
import type { ToastTimer } from '../../src/ui/app/components/toast.component';

export class FakeSocket implements SocketLike {
  readyState = 0;
  readonly sent: string[] = [];
  private readonly listeners = new Map<string, Set<Function>>();

  addEventListener(type: 'open', listener: () => void): void;
  addEventListener(type: 'close', listener: () => void): void;
  addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
  addEventListener(type: string, listener: (...args: never[]) => void): void {
    const set = this.listeners.get(type) ?? new Set();
    set.add(listener);
    this.listeners.set(type, set);
  }

  removeEventListener(type: 'open', listener: () => void): void;
  removeEventListener(type: 'close', listener: () => void): void;
  removeEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
  removeEventListener(type: string, listener: (...args: never[]) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.readyState = 3;
    this.dispatch('close');
  }

  // --- test-side simulation -------------------------------------------------

  simulateOpen(): void {
    this.readyState = 1;
    this.dispatch('open');
  }

  simulateMessage(envelope: unknown): void {
    this.dispatch('message', { data: JSON.stringify(envelope) });
  }

  simulateRawMessage(data: string): void {
    this.dispatch('message', { data });
  }

  simulateClose(): void {
    this.readyState = 3;
    this.dispatch('close');
  }

  /** Parse the last action envelope the client sent. */
  lastAction(): { action: ActionName; payload: unknown; correlationId: string } {
    const envelope = JSON.parse(this.sent[this.sent.length - 1]!) as Record<string, unknown>;
    return {
      action: envelope['action'] as ActionName,
      payload: envelope['payload'],
      correlationId: envelope['correlationId'] as string,
    };
  }

  private dispatch(type: string, event?: unknown): void {
    for (const listener of this.listeners.get(type) ?? []) (listener as (e?: unknown) => void)(event);
  }
}

/**
 * Controllable `ToastTimer` double: nothing runs until a test calls
 * `runDue()`/`runAll()`, so toast dismissal is fully test-driven.
 */
export class FakeToastTimer implements ToastTimer {
  private readonly pending = new Map<number, { callback: () => void; delayMs: number }>();
  private nextId = 0;

  /** Every schedule call, in order: [delayMs, fired]. */
  readonly scheduled: Array<{ delayMs: number }> = [];

  schedule(callback: () => void, delayMs: number): () => void {
    const id = this.nextId++;
    this.pending.set(id, { callback, delayMs });
    this.scheduled.push({ delayMs });
    return () => this.pending.delete(id);
  }

  /** Run all pending callbacks (as if every timeout elapsed). */
  runAll(): void {
    const due = [...this.pending.entries()];
    this.pending.clear();
    for (const [, { callback }] of due) callback();
  }

  /** Run the oldest pending callback only (as if that timeout elapsed). */
  runFirst(): void {
    const oldest = this.pending.keys().next();
    if (oldest.done) return;
    const entry = this.pending.get(oldest.value)!;
    this.pending.delete(oldest.value);
    entry.callback();
  }

  /** Delays of the still-pending timers, in scheduling order. */
  pendingDelays(): number[] {
    return [...this.pending.values()].map((entry) => entry.delayMs);
  }

  get pendingCount(): number {
    return this.pending.size;
  }
}

/** Records every socket the client creates so tests drive them by hand. */
export class FakeSocketFactory {
  readonly sockets: FakeSocket[] = [];
  readonly urls: string[] = [];

  readonly create = (url: string): SocketLike => {
    this.urls.push(url);
    const socket = new FakeSocket();
    this.sockets.push(socket);
    return socket;
  };
}

/** A minimal WsClientService stand-in for Bridge/AppComponent tests. */
export class FakeWsClient {
  readonly eventsSubject = new Subject<unknown>();
  readonly events$ = this.eventsSubject.asObservable();
  readonly requestCalls: Array<{ action: ActionName; payload: unknown }> = [];
  connectCalls = 0;
  requestHandler: (action: ActionName) => Promise<unknown> = () => new Promise(() => {});
  /** Connection signal, mirroring `WsClientService.connected()`. */
  readonly connected = signal(false);

  connect(): void {
    this.connectCalls += 1;
  }

  /** Simulate a connection state change (for reconnect-refresh tests). */
  setConnected(connected: boolean): void {
    this.connected.set(connected);
  }

  request<A extends ActionName>(action: A, payload: ActionPayloadMap[A]): Promise<unknown> {
    this.requestCalls.push({ action, payload });
    return this.requestHandler(action);
  }
}

// --- fixtures ---------------------------------------------------------------

export function makeGame(id: string, title: string): GameViewModel {
  return {
    id,
    title,
    platform: 'steam',
    cover: `covers/${id}.jpg`,
    background: null,
    description: null,
    publisher: null,
    release: null,
    players: 'single',
    online: false,
  };
}

export function makeListGamesResult(): ListGamesResult {
  return {
    platforms: [
      { id: 'steam', title: 'Steam', games: [makeGame('steam/hades', 'Hades')] },
      { id: 'ps2', title: 'PS2', games: [makeGame('ps2/ds', 'Dark Souls')] },
    ],
    runningGameId: null,
  };
}

export function makeController(index: number, name = `Controller ${index}`): ControllerDeviceViewModel {
  return { index, name };
}

export function actionEnvelope(action: ActionName, payload: ActionPayloadMap[ActionName], correlationId: string) {
  return buildActionEnvelope(action, payload as never, correlationId);
}
