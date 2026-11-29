/**
 * Envelope builders and parsers — the authoritative wire format.
 *
 * Three envelope kinds, discriminated by the `kind` field:
 *
 *   client → server  { kind: 'action', action, payload, correlationId }
 *   server → client  { kind: 'event',  event, payload }
 *   server → client  { kind: 'reply',  ok, correlationId, result }      (ok)
 *   server → client  { kind: 'reply',  ok, correlationId, error }       (error)
 *
 * Builders are for TRUSTED code paths and throw on invalid data (a bug in
 * our own code must fail fast). Parsers are for UNTRUSTED input (JSON from
 * the socket) and never throw: they return a typed `ParseResult`.
 */
import { z } from 'zod';
import {
  actionPayloadSchemas,
  actionResultSchemas,
  isActionName,
  type ActionName,
  type ActionPayloadMap,
  type ActionResultMap,
} from './actions';
import {
  eventPayloadSchemas,
  isEventName,
  type EventName,
  type EventPayloadMap,
} from './events';
import { errorPayloadSchema, isErrorCode, type ErrorCode, type ErrorPayload } from './errors';
import { fail, formatIssues, ok, type ParseResult } from './result';

/** The three envelope kinds. */
export const ENVELOPE_KINDS = ['action', 'event', 'reply'] as const;
export type EnvelopeKind = (typeof ENVELOPE_KINDS)[number];

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type ActionEnvelope<A extends ActionName = ActionName> = {
  kind: 'action';
  action: A;
  payload: ActionPayloadMap[A];
  correlationId: string;
};

export type EventEnvelope<E extends EventName = EventName> = {
  kind: 'event';
  event: E;
  payload: EventPayloadMap[E];
};

export type ReplyOkEnvelope = {
  kind: 'reply';
  ok: true;
  correlationId: string;
  result: unknown;
};

export type ReplyErrorEnvelope = {
  kind: 'reply';
  ok: false;
  correlationId: string;
  error: ErrorPayload;
};

export type ReplyEnvelope = ReplyOkEnvelope | ReplyErrorEnvelope;

/** Any valid envelope, in either direction. */
export type Envelope = ActionEnvelope | EventEnvelope | ReplyEnvelope;

/** Reply envelope with the result validated against the action's schema. */
export type TypedReplyEnvelope<A extends ActionName> =
  | (ReplyOkEnvelope & { result: ActionResultMap[A] })
  | ReplyErrorEnvelope;

// ---------------------------------------------------------------------------
// Builders (trusted paths — throw on programming errors)
// ---------------------------------------------------------------------------

/** Generate a correlation id usable from Node and the browser. */
export function createCorrelationId(): string {
  return crypto.randomUUID();
}

/** Build a validated client → server action envelope. */
export function buildActionEnvelope<A extends ActionName>(
  action: A,
  payload: ActionPayloadMap[A],
  correlationId: string,
): ActionEnvelope<A> {
  return {
    kind: 'action',
    action,
    payload: actionPayloadSchemas[action].parse(payload) as ActionPayloadMap[A],
    correlationId: assertCorrelationId(correlationId),
  };
}

/** Build a validated server → client event envelope. */
export function buildEventEnvelope<E extends EventName>(
  event: E,
  payload: EventPayloadMap[E],
): EventEnvelope<E> {
  return { kind: 'event', event, payload: eventPayloadSchemas[event].parse(payload) as EventPayloadMap[E] };
}

/** Build a validated success reply. `result` must match the action's result schema. */
export function buildSuccessReply<A extends ActionName>(
  correlationId: string,
  action: A,
  result: ActionResultMap[A],
): ReplyOkEnvelope {
  return {
    kind: 'reply',
    ok: true,
    correlationId: assertCorrelationId(correlationId),
    result: actionResultSchemas[action].parse(result),
  };
}

/** Build a validated error reply. */
export function buildErrorReply(
  correlationId: string,
  code: ErrorCode,
  message: string,
): ReplyErrorEnvelope {
  return {
    kind: 'reply',
    ok: false,
    correlationId: assertCorrelationId(correlationId),
    error: errorPayloadSchema.parse({ code, message }),
  };
}

function assertCorrelationId(correlationId: string): string {
  if (typeof correlationId !== 'string' || correlationId.length === 0) {
    throw new TypeError('correlationId must be a non-empty string');
  }
  return correlationId;
}

// ---------------------------------------------------------------------------
// Parsers (untrusted input — never throw)
// ---------------------------------------------------------------------------

/** Shared envelope frame validation (kind + correlationId presence). */
function parseFrame(
  input: unknown,
  expectedKind: EnvelopeKind,
): ParseResult<{ correlationId?: unknown; rest: Record<string, unknown> }> {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return fail('INVALID_PAYLOAD', 'envelope must be a JSON object');
  }
  const record = input as Record<string, unknown>;
  if (record['kind'] !== expectedKind) {
    return fail('INVALID_PAYLOAD', `envelope.kind must be '${expectedKind}'`);
  }
  if (expectedKind === 'action' || expectedKind === 'reply') {
    if (typeof record['correlationId'] !== 'string' || record['correlationId'].length === 0) {
      return fail('INVALID_PAYLOAD', 'correlationId must be a non-empty string');
    }
  }
  return ok({ correlationId: record['correlationId'], rest: record });
}

/**
 * Parse a client → server action envelope.
 * Unknown action names are reported with `UNKNOWN_ACTION`; everything else
 * malformed is `INVALID_PAYLOAD`.
 */
export function parseActionEnvelope(input: unknown): ParseResult<ActionEnvelope> {
  const frame = parseFrame(input, 'action');
  if (!frame.ok) return frame;
  const record = frame.value.rest;

  if (!isActionName(record['action'])) {
    return fail('UNKNOWN_ACTION', `unknown action: ${String(record['action'])}`);
  }
  const action = record['action'];

  if (!('payload' in record)) {
    return fail('INVALID_PAYLOAD', `action '${action}' is missing 'payload'`);
  }
  const payloadResult = actionPayloadSchemas[action].safeParse(record['payload']);
  if (!payloadResult.success) {
    return fail('INVALID_PAYLOAD', `invalid payload for '${action}'`, formatIssues(payloadResult.error));
  }

  const extraKeys = Object.keys(record).filter(
    (key) => !['kind', 'action', 'payload', 'correlationId'].includes(key),
  );
  if (extraKeys.length > 0) {
    return fail('INVALID_PAYLOAD', `unexpected envelope keys: ${extraKeys.join(', ')}`);
  }

  return ok({
    kind: 'action',
    action,
    payload: payloadResult.data as ActionPayloadMap[ActionName],
    correlationId: frame.value.correlationId as string,
  });
}

/**
 * Parse a server → client event envelope. Unknown event names are a
 * protocol violation reported as `INVALID_PAYLOAD` (the UI must not crash).
 */
export function parseEventEnvelope(input: unknown): ParseResult<EventEnvelope> {
  const frame = parseFrame(input, 'event');
  if (!frame.ok) return frame;
  const record = frame.value.rest;

  if (!isEventName(record['event'])) {
    return fail('INVALID_PAYLOAD', `unknown event: ${String(record['event'])}`);
  }
  const event = record['event'];

  if (!('payload' in record)) {
    return fail('INVALID_PAYLOAD', `event '${event}' is missing 'payload'`);
  }
  const payloadResult = eventPayloadSchemas[event].safeParse(record['payload']);
  if (!payloadResult.success) {
    return fail('INVALID_PAYLOAD', `invalid payload for '${event}'`, formatIssues(payloadResult.error));
  }

  const extraKeys = Object.keys(record).filter((key) => !['kind', 'event', 'payload'].includes(key));
  if (extraKeys.length > 0) {
    return fail('INVALID_PAYLOAD', `unexpected envelope keys: ${extraKeys.join(', ')}`);
  }

  return ok({ kind: 'event', event, payload: payloadResult.data as EventPayloadMap[EventName] });
}

const replyFrameSchema = z.discriminatedUnion('ok', [
  z.strictObject({ kind: z.literal('reply'), ok: z.literal(true), correlationId: z.string().min(1), result: z.unknown() }),
  z.strictObject({ kind: z.literal('reply'), ok: z.literal(false), correlationId: z.string().min(1), error: errorPayloadSchema }),
]);

/** Parse a server → client reply envelope (result left untyped). */
export function parseReplyEnvelope(input: unknown): ParseResult<ReplyEnvelope> {
  const parsed = replyFrameSchema.safeParse(input);
  if (!parsed.success) {
    return fail('INVALID_PAYLOAD', 'invalid reply envelope', formatIssues(parsed.error));
  }
  const reply = parsed.data;
  if (reply.ok) {
    return ok({ kind: 'reply', ok: true, correlationId: reply.correlationId, result: reply.result });
  }
  if (!isErrorCode(reply.error.code)) {
    return fail('INVALID_PAYLOAD', `unknown error code: ${String(reply.error.code)}`);
  }
  return ok({ kind: 'reply', ok: false, correlationId: reply.correlationId, error: reply.error });
}

/**
 * Parse a reply envelope AND validate its result against the given action's
 * result schema. Use this when the awaiting side knows which action the
 * correlation id belongs to.
 */
export function parseActionReply<A extends ActionName>(
  input: unknown,
  action: A,
): ParseResult<TypedReplyEnvelope<A>> {
  const frame = parseReplyEnvelope(input);
  if (!frame.ok) return frame;
  const reply = frame.value;
  if (!reply.ok) return ok(reply);

  const resultParsed = actionResultSchemas[action].safeParse(reply.result);
  if (!resultParsed.success) {
    return fail(
      'INVALID_PAYLOAD',
      `invalid result for '${action}' reply`,
      formatIssues(resultParsed.error),
    );
  }
  return ok({
    kind: 'reply',
    ok: true,
    correlationId: reply.correlationId,
    result: resultParsed.data as ActionResultMap[A],
  });
}

/** Parse any JSON value and dispatch to the matching envelope parser. */
export function parseEnvelope(input: unknown): ParseResult<Envelope> {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return fail('INVALID_PAYLOAD', 'envelope must be a JSON object');
  }
  switch ((input as Record<string, unknown>)['kind']) {
    case 'action':
      return parseActionEnvelope(input);
    case 'event':
      return parseEventEnvelope(input);
    case 'reply':
      return parseReplyEnvelope(input);
    default:
      return fail('INVALID_PAYLOAD', "envelope.kind must be one of: 'action', 'event', 'reply'");
  }
}
