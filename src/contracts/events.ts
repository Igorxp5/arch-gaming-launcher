/**
 * Server → client broadcast events: names and payload schemas.
 *
 * Event names are past tense. Every event is broadcast to all connected
 * clients; events never reference a correlation id (replies do).
 */
import { z } from 'zod';
import { errorCodeSchema } from './errors';
import {
  CONTROLLER_ACTIONS,
  CONTROLLER_PHASES,
  controllerDeviceViewModelSchema,
} from './view-models';

/** All event names the server emits. Additions require a doc update. */
export const EVENT_NAMES = [
  'game_started',
  'game_closed',
  'game_open_failed',
  'game_menu_requested',
  'controller_connected',
  'controller_disconnected',
  'controller_input',
] as const;
export type EventName = (typeof EVENT_NAMES)[number];

export const gameStartedPayloadSchema = z.strictObject({
  gameId: z.string().min(1),
});
export type GameStartedPayload = z.infer<typeof gameStartedPayloadSchema>;

/** Emitted exactly once when the game process exits. */
export const gameClosedPayloadSchema = z.strictObject({
  gameId: z.string().min(1),
  /** Exit code, or null when terminated by a signal. */
  exitCode: z.number().int().nullable(),
  /** Signal name (e.g. `SIGTERM`), or null on normal exit. */
  signal: z.string().nullable(),
  /** Wall-clock run time in milliseconds. */
  durationMs: z.number().nonnegative(),
});
export type GameClosedPayload = z.infer<typeof gameClosedPayloadSchema>;

/** Emitted when a game failed to start (also the reply error's companion). */
export const gameOpenFailedPayloadSchema = z.strictObject({
  gameId: z.string().min(1),
  code: errorCodeSchema,
  message: z.string(),
});
export type GameOpenFailedPayload = z.infer<typeof gameOpenFailedPayloadSchema>;

/** Emitted when the Start/Menu button is pressed while a game runs. */
export const gameMenuRequestedPayloadSchema = z.strictObject({
  gameId: z.string().min(1),
});
export type GameMenuRequestedPayload = z.infer<typeof gameMenuRequestedPayloadSchema>;

export const controllerConnectedPayloadSchema = z.strictObject({
  device: controllerDeviceViewModelSchema,
});
export type ControllerConnectedPayload = z.infer<typeof controllerConnectedPayloadSchema>;

export const controllerDisconnectedPayloadSchema = z.strictObject({
  index: z.number().int().min(0),
});
export type ControllerDisconnectedPayload = z.infer<typeof controllerDisconnectedPayloadSchema>;

export const controllerInputPayloadSchema = z.strictObject({
  index: z.number().int().min(0),
  action: z.enum(CONTROLLER_ACTIONS),
  phase: z.enum(CONTROLLER_PHASES),
});
export type ControllerInputPayload = z.infer<typeof controllerInputPayloadSchema>;

/** Per-event payload schema lookup used by the parsers. */
export const eventPayloadSchemas = {
  game_started: gameStartedPayloadSchema,
  game_closed: gameClosedPayloadSchema,
  game_open_failed: gameOpenFailedPayloadSchema,
  game_menu_requested: gameMenuRequestedPayloadSchema,
  controller_connected: controllerConnectedPayloadSchema,
  controller_disconnected: controllerDisconnectedPayloadSchema,
  controller_input: controllerInputPayloadSchema,
} as const satisfies Record<EventName, z.ZodType>;

/** Maps each event name to its payload type. */
export type EventPayloadMap = {
  [E in EventName]: z.infer<(typeof eventPayloadSchemas)[E]>;
};

/** Whether `value` is a known event name. */
export function isEventName(value: unknown): value is EventName {
  return (EVENT_NAMES as readonly unknown[]).includes(value);
}
