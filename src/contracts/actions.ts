/**
 * Client → server actions: names, payload schemas and reply result schemas.
 *
 * Action names are imperative. Payloads are `.strict()` so unknown keys are
 * rejected. Each action also declares the shape of its SUCCESS reply result,
 * so replies are typed end-to-end.
 */
import { z } from 'zod';
import { listGamesResultSchema } from './view-models';

/** All action names the server accepts. Additions require a doc update. */
export const ACTION_NAMES = ['list_games', 'open_game', 'close_game', 'shutdown'] as const;
export type ActionName = (typeof ACTION_NAMES)[number];

/** `list_games` takes no parameters. */
export const listGamesPayloadSchema = z.strictObject({});
export type ListGamesPayload = z.infer<typeof listGamesPayloadSchema>;

/** `open_game` starts the game with this id. */
export const openGamePayloadSchema = z.strictObject({
  gameId: z.string().min(1),
});
export type OpenGamePayload = z.infer<typeof openGamePayloadSchema>;

/** `close_game` requires an explicit confirmation in the payload. */
export const closeGamePayloadSchema = z.strictObject({
  confirm: z.literal(true),
});
export type CloseGamePayload = z.infer<typeof closeGamePayloadSchema>;

/** `shutdown` requires an explicit confirmation in the payload. */
export const shutdownPayloadSchema = z.strictObject({
  confirm: z.literal(true),
});
export type ShutdownPayload = z.infer<typeof shutdownPayloadSchema>;

/** Per-action payload schema lookup used by the parsers. */
export const actionPayloadSchemas = {
  list_games: listGamesPayloadSchema,
  open_game: openGamePayloadSchema,
  close_game: closeGamePayloadSchema,
  shutdown: shutdownPayloadSchema,
} as const satisfies Record<ActionName, z.ZodType>;

/** Per-action success-reply result schema lookup. */
export const actionResultSchemas = {
  list_games: listGamesResultSchema,
  /** Acknowledged immediately; lifecycle follows via events. */
  open_game: z.strictObject({ gameId: z.string().min(1) }),
  /** Acknowledged immediately; `game_closed` follows as an event. */
  close_game: z.strictObject({ gameId: z.string().min(1) }),
  /** Acknowledged; power-off follows after a short delay. */
  shutdown: z.strictObject({}),
} as const satisfies Record<ActionName, z.ZodType>;

/** Maps each action name to its payload type. */
export type ActionPayloadMap = {
  [A in ActionName]: z.infer<(typeof actionPayloadSchemas)[A]>;
};

/** Maps each action name to its success-reply result type. */
export type ActionResultMap = {
  [A in ActionName]: z.infer<(typeof actionResultSchemas)[A]>;
};

/** Whether `value` is a known action name. */
export function isActionName(value: unknown): value is ActionName {
  return (ACTION_NAMES as readonly unknown[]).includes(value);
}
