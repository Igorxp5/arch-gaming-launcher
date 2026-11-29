/**
 * `WsClientService` — the only place in the UI that opens a WebSocket.
 *
 * Responsibilities:
 *  - connect to the server with automatic reconnect + exponential backoff;
 *  - request/reply correlation: `request()` resolves on the matching `ok`
 *    reply (result validated by `parseActionReply`) and rejects on an error
 *    reply or a reply whose result fails validation;
 *  - expose the server's broadcast events as a stream of PARSED contract
 *    events (`events$`) plus a `lastEvent` signal.
 *
 * Malformed frames NEVER crash the client: every incoming message goes
 * through the contract parsers, and unparseable frames are dropped.
 *
 * The WebSocket constructor and connection URL are injected (via tokens) so
 * tests can plug a fake socket with no real network at all.
 */
import { Injectable, InjectionToken, inject, signal } from '@angular/core';
import { Observable, Subject } from 'rxjs';
import {
  buildActionEnvelope,
  createCorrelationId,
  parseActionReply,
  parseEnvelope,
  type ActionName,
  type ActionPayloadMap,
  type ActionResultMap,
  type ErrorCode,
  type EventEnvelope,
  type EventName,
  type ReplyErrorEnvelope,
  type ReplyOkEnvelope,
} from '../../../contracts';

/** Minimal structural view of a WebSocket, so fakes need not extend it. */
export interface SocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(): void;
  addEventListener(type: 'open', listener: () => void): void;
  addEventListener(type: 'close', listener: () => void): void;
  addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
  removeEventListener(type: 'open', listener: () => void): void;
  removeEventListener(type: 'close', listener: () => void): void;
  removeEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
}

/** Factory that opens a socket to `url`. Injectable for tests. */
export type SocketFactory = (url: string) => SocketLike;

export const SOCKET_FACTORY = new InjectionToken<SocketFactory>('SOCKET_FACTORY', {
  providedIn: 'root',
  factory: () => (url: string) => new WebSocket(url) as unknown as SocketLike,
});

export const SOCKET_URL = new InjectionToken<string>('SOCKET_URL', {
  providedIn: 'root',
  /** Default dev URL; the Electron shell overrides it with the real port (U09). */
  factory: () => 'ws://127.0.0.1:8765',
});

/** Rejection for a failed reply: carries the wire error code. */
export class ReplyError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'ReplyError';
  }
}

/**
 * Distributive union of event envelopes: `event.event` discriminates the
 * `payload` (the contracts' `EventEnvelope<EventName>` does not).
 * Runtime payloads are schema-validated per event name by the parsers, so
 * the cast in `onMessage` is sound.
 */
export type ServerEvent = { [E in EventName]: EventEnvelope<E> }[EventName];

interface PendingRequest {
  action: ActionName;
  /** Serialized action envelope, flushed once the socket is open. */
  envelope: string;
  sent: boolean;
  resolve: (result: unknown) => void;
  reject: (err: Error) => void;
}

const INITIAL_BACKOFF_MS = 250;
const MAX_BACKOFF_MS = 8_000;

@Injectable({ providedIn: 'root' })
export class WsClientService {
  private readonly socketFactory = inject(SOCKET_FACTORY);
  private readonly socketUrl = inject(SOCKET_URL);

  private readonly eventSubject = new Subject<ServerEvent>();
  private readonly pending = new Map<string, PendingRequest>();

  private socket: SocketLike | null = null;
  private backoffMs = INITIAL_BACKOFF_MS;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private closedByClient = false;

  /** Whether the socket is currently open. */
  readonly connected = signal(false);

  /** Parsed broadcast events from the server. */
  readonly events$: Observable<ServerEvent> = this.eventSubject.asObservable();

  /** The most recent parsed event (handy for effects/tests). */
  readonly lastEvent = signal<ServerEvent | null>(null);

  /** Open the socket (idempotent while connected/connecting). */
  connect(): void {
    if (this.socket) return;
    this.closedByClient = false;
    this.openSocket();
  }

  /** Close permanently; no reconnect follows. */
  disconnect(): void {
    this.closedByClient = true;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.teardownSocket();
    this.connected.set(false);
    this.rejectAllPending(new ReplyError('INTERNAL_ERROR', 'connection closed'));
  }

  /**
   * Send an action and await its typed reply result. The envelope is queued
   * while the socket is still opening and flushed on `open`. Rejects with a
   * `ReplyError` on an error reply, on a reply whose result fails schema
   * validation, or when the socket closes before the reply arrives.
   */
  request<A extends ActionName>(
    action: A,
    payload: ActionPayloadMap[A],
  ): Promise<ActionResultMap[A]> {
    const correlationId = createCorrelationId();
    const envelope = buildActionEnvelope(action, payload, correlationId);
    return new Promise<ActionResultMap[A]>((resolve, reject) => {
      const entry: PendingRequest = {
        action,
        envelope: JSON.stringify(envelope),
        sent: false,
        resolve: (result) => resolve(result as ActionResultMap[A]),
        reject,
      };
      this.pending.set(correlationId, entry);
      if (this.connected()) this.flush(entry);
    });
  }

  // --- internals -------------------------------------------------------------

  private openSocket(): void {
    const socket = this.socketFactory(this.socketUrl);
    this.socket = socket;
    socket.addEventListener('open', this.onOpen);
    socket.addEventListener('close', this.onClose);
    socket.addEventListener('message', this.onMessage);
  }

  private readonly onOpen = (): void => {
    this.connected.set(true);
    this.backoffMs = INITIAL_BACKOFF_MS;
    for (const entry of this.pending.values()) this.flush(entry);
  };

  private readonly onClose = (): void => {
    this.teardownSocket();
    this.connected.set(false);
    this.rejectAllPending(new ReplyError('INTERNAL_ERROR', 'connection lost'));
    if (!this.closedByClient) this.scheduleReconnect();
  };

  private readonly onMessage = (event: { data: unknown }): void => {
    const parsed = parseEnvelope(parseJson(String(event.data)));
    if (!parsed.ok) return; // malformed frame: drop it, keep the connection.

    const envelope = parsed.value;
    if (envelope.kind === 'reply') {
      this.handleReply(envelope);
    } else if (envelope.kind === 'event') {
      const event = envelope as ServerEvent;
      this.lastEvent.set(event);
      this.eventSubject.next(event);
    }
    // 'action' envelopes never reach the client; ignore defensively.
  };

  private handleReply(reply: ReplyOkEnvelope | ReplyErrorEnvelope): void {
    const entry = this.pending.get(reply.correlationId);
    if (!entry) return; // unknown correlation id: ignore.
    this.pending.delete(reply.correlationId);

    if (!reply.ok) {
      entry.reject(new ReplyError(reply.error.code, reply.error.message));
      return;
    }

    // Validate the success result against the awaiting action's schema.
    const typed = parseActionReply(reply, entry.action);
    if (typed.ok && typed.value.ok) {
      entry.resolve(typed.value.result);
    } else {
      entry.reject(
        new ReplyError('INVALID_PAYLOAD', typed.ok ? 'invalid reply result' : typed.message),
      );
    }
  }

  private flush(entry: PendingRequest): void {
    if (entry.sent || !this.socket || !this.connected()) return;
    this.socket.send(entry.envelope);
    entry.sent = true;
  }

  private scheduleReconnect(): void {
    const delay = this.backoffMs;
    this.backoffMs = Math.min(this.backoffMs * 2, MAX_BACKOFF_MS);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.closedByClient) this.openSocket();
    }, delay);
  }

  private teardownSocket(): void {
    if (!this.socket) return;
    const socket = this.socket;
    this.socket = null;
    socket.removeEventListener('open', this.onOpen);
    socket.removeEventListener('close', this.onClose);
    socket.removeEventListener('message', this.onMessage);
    socket.close(); // after removing listeners, so close doesn't re-enter
  }

  private rejectAllPending(err: Error): void {
    for (const entry of this.pending.values()) entry.reject(err);
    this.pending.clear();
  }
}

/** Parse JSON without ever throwing (returns undefined on failure). */
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
