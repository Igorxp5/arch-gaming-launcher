/**
 * Shared fakes for the UI tests: an in-memory WebSocket double and fixtures.
 * No real sockets are ever opened in the UI suite.
 */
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

  connect(): void {
    this.connectCalls += 1;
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
