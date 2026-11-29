/**
 * Wire-level error codes shared by server and UI.
 *
 * Every reply failure and every server-side error surfaced to the UI must
 * use one of these codes. `docs/PROTOCOL.md` documents each one; a contract
 * test asserts the two stay in sync.
 */
import { z } from 'zod';

/** All error codes the protocol may carry. Additions require a doc update. */
export const ERROR_CODES = [
  /** The router received an action name that is not in `ACTION_NAMES`. */
  'UNKNOWN_ACTION',
  /** Envelope shape or payload failed schema validation. */
  'INVALID_PAYLOAD',
  /** `open_game` referenced a game id that does not exist. */
  'GAME_NOT_FOUND',
  /** A game is already running; only one game runs at a time. */
  'GAME_ALREADY_RUNNING',
  /** `close_game` was requested while no game was running. */
  'GAME_NOT_RUNNING',
  /** The game process could not be spawned. */
  'SPAWN_FAILED',
  /** Catch-all for unexpected server-side failures; never leaks details. */
  'INTERNAL_ERROR',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export const errorCodeSchema = z.enum(ERROR_CODES);

/** Error object carried by a failed reply envelope. */
export const errorPayloadSchema = z.strictObject({
  code: errorCodeSchema,
  message: z.string().min(1),
});

export type ErrorPayload = z.infer<typeof errorPayloadSchema>;

/** Whether `value` is a known error code. */
export function isErrorCode(value: unknown): value is ErrorCode {
  return (ERROR_CODES as readonly unknown[]).includes(value);
}
