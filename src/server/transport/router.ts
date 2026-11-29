/**
 * Action router — envelope validation, dispatch and replies.
 *
 * One instance is shared by the WebSocket transport. It is deliberately
 * transport-agnostic and framework-light: `handle(rawJson)` takes the raw text
 * of one socket message and returns the reply envelope to send back, or
 * `null` when nothing can be answered (garbage without a `correlationId`).
 *
 * Rules (see docs/PROTOCOL.md):
 * - every accepted action gets exactly one reply, matched by `correlationId`;
 * - unknown action name → `UNKNOWN_ACTION`; bad envelope/payload →
 *   `INVALID_PAYLOAD`; both without closing the connection;
 * - a handler may fail with a wire code by throwing `RouterError`; any other
 *   thrown/rejected value becomes `INTERNAL_ERROR` and never leaks details;
 * - `handle` never throws and never rejects.
 *
 * Handlers for `list_games` / `open_game` / `shutdown` are registered by the
 * composition root (S03–S06); this module knows nothing about games, power or
 * controllers.
 */
import {
  isActionName,
  type ActionName,
  type ActionPayloadMap,
  type ActionResultMap,
} from '../../contracts/actions';
import {
  buildErrorReply,
  buildSuccessReply,
  parseActionEnvelope,
  type ReplyEnvelope,
} from '../../contracts/envelopes';
import type { ErrorCode } from '../../contracts/errors';
import { NOOP_LOGGER, type Logger } from './logger';

/**
 * A failure a handler raises on purpose to answer with a specific wire code
 * (e.g. `GAME_NOT_FOUND`). The message is user-facing and must not contain
 * secrets or internals. Any other thrown value maps to `INTERNAL_ERROR`.
 */
export class RouterError extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode, message: string) {
    super(message);
    this.name = 'RouterError';
    this.code = code;
  }
}

/**
 * One action handler: receives the already-validated payload and resolves with
 * the result matching that action's result schema (validated again before the
 * reply is built). Throw `RouterError` to answer with a specific error code.
 */
export type ActionHandler<A extends ActionName = ActionName> = (
  payload: ActionPayloadMap[A],
) => ActionResultMap[A] | Promise<ActionResultMap[A]>;

/** Handler as stored in the registry (payload/result erased to `unknown`). */
type StoredHandler = (payload: unknown) => unknown | Promise<unknown>;

export interface RouterOptions {
  logger?: Logger;
}

export class ActionRouter {
  private readonly handlers = new Map<ActionName, StoredHandler>();
  private readonly logger: Logger;

  constructor(options: RouterOptions = {}) {
    this.logger = options.logger ?? NOOP_LOGGER;
  }

  /** Register the handler for `action`. Registering twice replaces it. */
  register<A extends ActionName>(action: A, handler: ActionHandler<A>): void {
    if (!isActionName(action)) {
      throw new TypeError(`cannot register handler for unknown action: ${String(action)}`);
    }
    if (typeof handler !== 'function') {
      throw new TypeError(`handler for '${action}' must be a function`);
    }
    this.handlers.set(action, handler as StoredHandler);
  }

  /** Whether a handler exists for `action`. */
  has(action: ActionName): boolean {
    return this.handlers.has(action);
  }

  /** Action names with a registered handler. */
  registeredActions(): ActionName[] {
    return [...this.handlers.keys()];
  }

  /**
   * Handle one raw socket message.
   *
   * @returns the reply envelope to send back to this client, or `null` when
   * the message cannot be attributed to a `correlationId` (garbage, non-object
   * JSON) — in that case the message is dropped and logged.
   */
  async handle(raw: string): Promise<ReplyEnvelope | null> {
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      this.logger.debug('dropped non-JSON message');
      return null;
    }

    const parsed = parseActionEnvelope(json);
    if (!parsed.ok) {
      const correlationId = extractCorrelationId(json);
      if (correlationId === null) {
        this.logger.debug(`dropped invalid envelope: ${parsed.message}`);
        return null;
      }
      this.logger.debug(`rejected envelope: ${parsed.message}`, parsed.issues);
      return buildErrorReply(correlationId, parsed.code, parsed.message);
    }

    const { action, payload, correlationId } = parsed.value;
    const handler = this.handlers.get(action);
    if (!handler) {
      this.logger.error(`no handler registered for action '${action}'`);
      return buildErrorReply(correlationId, 'INTERNAL_ERROR', 'Internal error');
    }

    try {
      const result = await handler(payload);
      // `buildSuccessReply` validates the result against the action schema.
      return buildSuccessReply(correlationId, action, result as ActionResultMap[ActionName]);
    } catch (error) {
      if (error instanceof RouterError) {
        return buildErrorReply(correlationId, error.code, error.message);
      }
      this.logger.error(`handler for '${action}' failed`, error);
      return buildErrorReply(correlationId, 'INTERNAL_ERROR', 'Internal error');
    }
  }
}

/** Best-effort `correlationId` extraction so a bad envelope can be answered. */
function extractCorrelationId(input: unknown): string | null {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return null;
  }
  const correlationId = (input as Record<string, unknown>)['correlationId'];
  return typeof correlationId === 'string' && correlationId.length > 0 ? correlationId : null;
}
