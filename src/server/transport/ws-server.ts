/**
 * WebSocket transport.
 *
 * Binds **explicitly to `127.0.0.1`** (the launcher is reachable from the
 * local machine only) on a configured port, or an ephemeral one when `port`
 * is `0`; the actual port is exposed through {@link WsTransport.port} so the
 * composition root can print the ready handshake (S06).
 *
 * Responsibilities:
 * - accept clients and keep them in a registry;
 * - reject oversized frames at the protocol level (never buffer them): the
 *   offending connection is closed with WebSocket close code 1009, the server
 *   and every other client stay unaffected (S07 hardening guard);
 * - feed every text frame to the {@link ActionRouter} and send the returned
 *   reply back to that client only;
 * - subscribe to the bus and broadcast contract event envelopes to every
 *   connected client;
 * - never crash: malformed input, handler failures and socket errors are
 *   logged, the connection and the server stay alive;
 * - close cleanly (bus subscription, all client sockets, then the listening
 *   socket) so nothing keeps the event loop alive.
 */
import { WebSocket, WebSocketServer, type RawData } from 'ws';

import { buildEventEnvelope } from '../../contracts/envelopes';
import type { EventName, EventPayloadMap } from '../../contracts/events';
import type { ControllerDeviceViewModel } from '../../contracts/view-models';
import type { ServerBus, Unsubscribe } from '../bus';
import type { ActionRouter } from './router';
import { NOOP_LOGGER, type Logger } from './logger';

/** The only interface this server ever binds to. Never a routable address. */
export const WS_BIND_HOST = '127.0.0.1';

/**
 * Hard cap for one inbound (reassembled) message in bytes. Every legitimate
 * action envelope is orders of magnitude smaller; anything above this is
 * garbage or an attack, so the connection is closed (close code 1009) before
 * the frame is ever parsed. `0` disables the cap (not used in production).
 */
export const DEFAULT_MAX_MESSAGE_BYTES = 1_048_576;

export interface WsTransportOptions {
  /** Port to bind. `0` (default) lets the OS pick an ephemeral port. */
  port?: number;
  /**
   * Maximum inbound message size in bytes (default
   * {@link DEFAULT_MAX_MESSAGE_BYTES}; `0` = unlimited). Oversized frames are
   * rejected by the WebSocket layer itself — never buffered, never parsed —
   * and only the offending connection is closed with code 1009.
   */
  maxMessageBytes?: number;
  /** Router that answers client messages. */
  router: ActionRouter;
  /** Bus whose events are broadcast to every client. */
  bus: ServerBus;
  /**
   * Optional provider of the currently-connected controllers. When set, a
   * freshly connected client is replayed one `controller_connected` event per
   * device, so a controller that was present before the transport started
   * listening (enumerated during `bootstrap`) is still visible to it.
   */
  connectedControllersProvider?: () => readonly ControllerDeviceViewModel[];
  logger?: Logger;
}

export class WsTransport {
  private readonly router: ActionRouter;
  private readonly bus: ServerBus;
  private readonly logger: Logger;
  private readonly portOption: number;
  private readonly maxMessageBytes: number;
  private readonly connectedControllersProvider:
    | (() => readonly ControllerDeviceViewModel[])
    | null;

  private wss: WebSocketServer | null = null;
  private starting: Promise<number> | null = null;
  private unsubscribeBus: Unsubscribe | null = null;
  private readonly clients = new Set<WebSocket>();

  constructor(options: WsTransportOptions) {
    this.portOption = options.port ?? 0;
    this.maxMessageBytes = options.maxMessageBytes ?? DEFAULT_MAX_MESSAGE_BYTES;
    this.router = options.router;
    this.bus = options.bus;
    this.logger = options.logger ?? NOOP_LOGGER;
    this.connectedControllersProvider = options.connectedControllersProvider ?? null;
  }

  /** Bound port, or `null` before {@link start} / after {@link close}. */
  get port(): number | null {
    const address = this.wss?.address();
    return typeof address === 'object' && address !== null ? address.port : null;
  }

  /** Bound address, or `null` when not listening. */
  get address(): { host: string; port: number } | null {
    const port = this.port;
    return port === null ? null : { host: WS_BIND_HOST, port };
  }

  /** Currently connected client count. */
  get clientCount(): number {
    return this.clients.size;
  }

  /**
   * Start listening on `127.0.0.1` and subscribe to the bus. Concurrent calls
   * share the same startup.
   *
   * @returns the actual port (useful when `port: 0` was requested).
   */
  start(): Promise<number> {
    if (this.starting) {
      return this.starting;
    }
    const wss = new WebSocketServer({
      host: WS_BIND_HOST,
      port: this.portOption,
      // Oversized frames fail inside the WebSocket layer (close 1009) before
      // they are buffered or parsed; see DEFAULT_MAX_MESSAGE_BYTES. The
      // failing socket then reports 'error' on the per-socket handler below.
      maxPayload: this.maxMessageBytes,
    });
    wss.on('connection', (socket) => this.onConnection(socket));

    this.starting = new Promise<number>((resolve, reject) => {
      const onListening = (): void => {
        wss.removeListener('error', onFailed);
        this.wss = wss;
        this.subscribeBus();
        const port = this.port ?? 0;
        this.logger.info(`websocket transport listening on ws://${WS_BIND_HOST}:${port}`);
        resolve(port);
      };
      const onFailed = (error: Error): void => {
        wss.removeListener('listening', onListening);
        this.starting = null;
        wss.close();
        reject(error);
      };
      wss.once('error', onFailed);
      wss.once('listening', onListening);
    });

    return this.starting;
  }

  /**
   * Broadcast one contract event to every connected client. An invalid payload
   * is rejected by the contract builder and logged, never thrown.
   */
  broadcast<E extends EventName>(event: E, payload: EventPayloadMap[E]): void {
    let frame: string;
    try {
      frame = JSON.stringify(buildEventEnvelope(event, payload));
    } catch (error) {
      this.logger.error(`invalid payload for event '${event}'`, error);
      return;
    }
    for (const client of this.clients) {
      this.send(client, frame);
    }
  }

  /**
   * Close the transport: bus subscription, every client socket, then the
   * listening socket. Resolves once the server is fully closed.
   */
  close(): Promise<void> {
    this.unsubscribeBus?.();
    this.unsubscribeBus = null;
    this.starting = null;

    const wss = this.wss;
    this.wss = null;
    if (!wss) {
      return Promise.resolve();
    }

    for (const client of this.clients) {
      client.terminate();
    }
    this.clients.clear();

    return new Promise<void>((resolve, reject) => {
      wss.close((error) => {
        if (error) {
          this.logger.debug('websocket transport close failed', error);
          reject(error);
          return;
        }
        this.logger.info('websocket transport closed');
        resolve();
      });
    });
  }

  private subscribeBus(): void {
    this.unsubscribeBus = this.bus.onAny((event, payload) => {
      this.broadcast(event, payload);
    });
  }

  private onConnection(socket: WebSocket): void {
    this.clients.add(socket);
    this.logger.debug(`client connected (${this.clients.size} total)`);

    this.replayConnectedControllers(socket);

    socket.on('message', (data: RawData, isBinary: boolean) => {
      void this.onMessage(socket, data, isBinary);
    });
    socket.on('error', (error: Error) => {
      // A broken socket must never take the server down.
      this.logger.debug('client socket error', error);
    });
    socket.on('close', () => {
      this.clients.delete(socket);
      this.logger.debug(`client disconnected (${this.clients.size} total)`);
    });
  }

  /**
   * Replay `controller_connected` to a single freshly-connected client for
   * every currently-accepted controller. Controllers enumerated during
   * `bootstrap` (before this socket existed) are otherwise invisible to it.
   */
  private replayConnectedControllers(socket: WebSocket): void {
    if (!this.connectedControllersProvider) return;
    let devices: readonly ControllerDeviceViewModel[];
    try {
      devices = this.connectedControllersProvider();
    } catch (error) {
      this.logger.debug('controller replay provider failed', error);
      return;
    }
    for (const device of devices) {
      try {
        this.send(socket, JSON.stringify(buildEventEnvelope('controller_connected', { device })));
      } catch (error) {
        this.logger.debug(`controller replay failed for index ${device.index}`, error);
      }
    }
  }

  private async onMessage(socket: WebSocket, data: RawData, isBinary: boolean): Promise<void> {
    if (isBinary) {
      this.logger.debug('dropped binary frame: only JSON text frames are accepted');
      return;
    }
    try {
      const reply = await this.router.handle(data.toString());
      if (reply) {
        this.send(socket, JSON.stringify(reply));
      }
    } catch (error) {
      this.logger.error('unexpected failure while handling a message', error);
    }
  }

  private send(socket: WebSocket, frame: string): void {
    if (socket.readyState !== WebSocket.OPEN) {
      return;
    }
    try {
      socket.send(frame);
    } catch (error) {
      this.logger.debug('failed to send to client', error);
    }
  }
}

/** Convenience factory used by the composition root and tests. */
export function createWsTransport(options: WsTransportOptions): WsTransport {
  return new WsTransport(options);
}
