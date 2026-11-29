/**
 * Sanitized view models exchanged over the wire.
 *
 * These are the ONLY game/controller shapes that may cross the boundary to
 * the UI. They deliberately contain no launch command, args, env or cwd —
 * launch data never leaves the server. Every view model is `.strict()`:
 * unknown keys are rejected so a leak or schema drift fails loudly on both
 * sides. Evolving the contract means editing these schemas AND
 * `docs/PROTOCOL.md` together (a test keeps them in sync).
 */
import { z } from 'zod';

/**
 * Semantic controller actions the UI understands.
 *
 * `menu` is the Start/Menu button (js button 9). It is a semantic action
 * only: the server decides what a press means (while a game runs it emits
 * `game_menu_requested`), and the UI never navigates on it directly.
 */
export const CONTROLLER_ACTIONS = [
  'left',
  'right',
  'up',
  'down',
  'ok',
  'back',
  'power',
  'menu',
] as const;
export type ControllerAction = (typeof CONTROLLER_ACTIONS)[number];

/** Input phases: initial press, auto-repeat while held, release. */
export const CONTROLLER_PHASES = ['press', 'repeat', 'release'] as const;
export type ControllerPhase = (typeof CONTROLLER_PHASES)[number];

/** Asset kinds served through `app://assets/` (see assets.ts). */
export const ASSET_KINDS = ['cover', 'background'] as const;
export type AssetKind = (typeof ASSET_KINDS)[number];

/**
 * A game as seen by the UI. `cover`/`background` are asset KEYS relative to
 * the server's assets directory; the UI turns them into `app://assets/...`
 * URLs with the helpers in `assets.ts`. `null` means "no asset configured".
 */
export const gameViewModelSchema = z.strictObject({
  id: z.string().min(1),
  title: z.string().min(1),
  /** Platform id this game belongs to (e.g. `steam`). */
  platform: z.string().min(1),
  cover: z.string().nullable(),
  background: z.string().nullable(),
  description: z.string().nullable(),
  publisher: z.string().nullable(),
  /** Release date as written in games.yaml (typically `YYYY-MM-DD`). */
  release: z.string().nullable(),
  players: z.enum(['single', 'multi']),
  online: z.boolean(),
});
export type GameViewModel = z.infer<typeof gameViewModelSchema>;

/** One platform lane and its games, in display order. */
export const platformViewModelSchema = z.strictObject({
  id: z.string().min(1),
  title: z.string().min(1),
  games: z.array(gameViewModelSchema),
});
export type PlatformViewModel = z.infer<typeof platformViewModelSchema>;

/** Result of `list_games`. */
export const listGamesResultSchema = z.strictObject({
  platforms: z.array(platformViewModelSchema),
  /** Id of the currently running game, or null when none is running. */
  runningGameId: z.string().nullable(),
});
export type ListGamesResult = z.infer<typeof listGamesResultSchema>;

/**
 * Minimal identity of a connected controller. The UI only needs the index
 * and the human-readable device name (for toasts/badges).
 */
export const controllerDeviceViewModelSchema = z.strictObject({
  index: z.number().int().min(0),
  name: z.string(),
});
export type ControllerDeviceViewModel = z.infer<typeof controllerDeviceViewModelSchema>;
