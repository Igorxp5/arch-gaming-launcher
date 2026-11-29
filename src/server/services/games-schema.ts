/**
 * Zod schema for `config/games.yaml` — the server-side game catalog (S02).
 *
 * This schema is SERVER-ONLY on purpose: it is the only place that describes
 * launch data (`command`, `args`, `env`, `cwd`). The wire contract
 * (`src/contracts/view-models.ts`) deliberately has no launch fields, so a
 * repository bug can never leak them through a shared type.
 *
 * Rules enforced here (all fail loudly with human-readable issues):
 * - `version` must be `GAMES_CONFIG_VERSION`.
 * - every object is `.strict()`: unknown keys (typos, or a `launch` field
 *   misspelled as `lunch`) are rejected instead of silently ignored.
 * - `players` is `single` | `multi`; `online` defaults to false.
 * - a game MUST declare `launch.command` (a game the server cannot start is
 *   a configuration error, not a runtime one).
 * - platform ids and game ids must be unique across the whole file.
 * - asset keys must be relative paths that do not traverse with `..`
 *   (same rules as `buildAssetUrl` in `src/contracts/assets.ts`); they are
 *   normalized to `segment/segment/...` so the view model always carries a
 *   canonical key.
 */
import { z } from 'zod';
import { fail, formatIssues, ok, type ParseResult } from '../../contracts/result';

/** Current `games.yaml` schema version. Bump on breaking changes. */
export const GAMES_CONFIG_VERSION = 1;

/**
 * Normalize an asset key: drop `./` and empty segments, unify separators.
 * Returns `null` when the key is unsafe (absolute, or traversing with `..`).
 */
export function normalizeAssetKey(key: string): string | null {
  if (key.startsWith('/') || key.startsWith('\\') || /^[a-zA-Z]:/.test(key)) {
    return null;
  }
  const segments = key.split(/[/\\]+/).filter((segment) => segment.length > 0 && segment !== '.');
  if (segments.length === 0) {
    return null;
  }
  if (segments.some((segment) => segment === '..')) {
    return null;
  }
  return segments.join('/');
}

/** An asset key relative to `assetsDir` (e.g. `covers/hades.jpg`). */
const assetKeySchema = z
  .string({ error: 'must be a string' })
  .min(1, { error: 'must be a non-empty asset path relative to assetsDir' })
  .transform((value, ctx) => {
    const normalized = normalizeAssetKey(value);
    if (normalized === null) {
      ctx.addIssue({
        code: 'custom',
        message: 'must be a relative path without "." or ".." segments',
      });
      return z.NEVER;
    }
    return normalized;
  });

const optionalAssetSchema = assetKeySchema.nullable().default(null);

/**
 * Release date as written in the YAML. Unquoted ISO dates are parsed as JS
 * `Date` by the YAML spec (`!!timestamp`), so they are normalized back to
 * `YYYY-MM-DD` (the YAML timestamp resolves at UTC midnight).
 */
const releaseSchema = z
  .union([
    z.string().min(1, { error: 'must be a non-empty string' }),
    z.date({ error: 'must be a date or a date string' }),
  ])
  .transform((value) =>
    typeof value === 'string' ? value : value.toISOString().slice(0, 10),
  )
  .nullable()
  .default(null);

/** Text metadata that may be omitted (rendered as "—" by the UI). */
const optionalTextSchema = z
  .string()
  .min(1, { error: 'must be a non-empty string' })
  .nullable()
  .default(null);

/** How to start the game. NEVER serialized to the UI. */
export const gameLaunchSchema = z.strictObject({
  command: z
    .string({ error: 'launch.command is required and must be a non-empty string' })
    .min(1, { error: 'launch.command must be a non-empty string' }),
  args: z.array(z.string()).default([]),
  cwd: z
    .string()
    .min(1, { error: 'launch.cwd must be a non-empty path or null' })
    .nullable()
    .default(null),
  env: z.record(z.string(), z.string()).default({}),
});
export type GameLaunch = z.infer<typeof gameLaunchSchema>;

/**
 * `launch` as a game field: a missing block gets a dedicated message before
 * the launch schema reports its own, deeper issues.
 */
const launchFieldSchema = z
  .unknown()
  .superRefine((value, ctx) => {
    if (value === undefined || value === null) {
      ctx.addIssue({
        code: 'custom',
        message: 'launch is required: every game needs a launch.command',
      });
    }
  })
  .pipe(gameLaunchSchema);

/** One game, as configured. NEVER serialized to the UI as a whole. */
export const gameConfigSchema = z.strictObject({
  id: z
    .string({ error: 'id is required and must be a non-empty string' })
    .min(1, { error: 'id is required and must be a non-empty string' }),
  title: z
    .string({ error: 'title is required and must be a non-empty string' })
    .min(1, { error: 'title is required and must be a non-empty string' }),
  cover: optionalAssetSchema,
  background: optionalAssetSchema,
  description: optionalTextSchema,
  publisher: optionalTextSchema,
  release: releaseSchema,
  players: z.enum(['single', 'multi'], {
    error: 'players must be "single" or "multi"',
  }),
  online: z.boolean().default(false),
  launch: launchFieldSchema,
});
export type GameConfig = z.infer<typeof gameConfigSchema>;

/** One platform lane and its games, in display order. */
export const platformConfigSchema = z.strictObject({
  id: z
    .string({ error: 'platform id is required and must be a non-empty string' })
    .min(1, { error: 'platform id is required and must be a non-empty string' }),
  title: z
    .string({ error: 'platform title is required and must be a non-empty string' })
    .min(1, { error: 'platform title is required and must be a non-empty string' }),
  games: z.array(gameConfigSchema),
});
export type PlatformConfig = z.infer<typeof platformConfigSchema>;

/** Authoritative schema for the parsed `config/games.yaml` object. */
export const gamesConfigSchema = z
  .strictObject({
    version: z.literal(GAMES_CONFIG_VERSION, {
      error: `version must be ${GAMES_CONFIG_VERSION}`,
    }),
    /** Assets base dir, resolved relative to this file's directory. */
    assetsDir: z.string().min(1).default('.'),
    platforms: z.array(platformConfigSchema, {
      error: 'platforms must be a non-empty list',
    }),
  })
  .superRefine((config, ctx) => {
    if (config.platforms.length === 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['platforms'],
        message: 'games.yaml must declare at least one platform',
      });
      return;
    }

    const seenPlatforms = new Map<string, number>();
    config.platforms.forEach((platform, platformIndex) => {
      const first = seenPlatforms.get(platform.id);
      if (first !== undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['platforms', platformIndex, 'id'],
          message: `duplicate platform id "${platform.id}" (also used by platforms[${first}])`,
        });
      } else {
        seenPlatforms.set(platform.id, platformIndex);
      }
    });

    const seenGames = new Map<string, string>();
    config.platforms.forEach((platform, platformIndex) => {
      platform.games.forEach((game, gameIndex) => {
        const where = `platforms[${platformIndex}].games[${gameIndex}]`;
        const first = seenGames.get(game.id);
        if (first !== undefined) {
          ctx.addIssue({
            code: 'custom',
            path: ['platforms', platformIndex, 'games', gameIndex, 'id'],
            message: `duplicate game id "${game.id}" (also used by ${first})`,
          });
        } else {
          seenGames.set(game.id, where);
        }
      });
    });
  });

export type GamesConfig = z.infer<typeof gamesConfigSchema>;

/**
 * Validate a parsed YAML object against the games schema. Never throws;
 * failures carry flattened, human-readable issues (same shape as
 * `parseLauncherConfig` in the contracts).
 */
export function parseGamesConfig(input: unknown): ParseResult<GamesConfig> {
  const parsed = gamesConfigSchema.safeParse(input);
  if (parsed.success) {
    return ok(parsed.data);
  }
  const issues = formatIssues(parsed.error);
  return fail('INVALID_PAYLOAD', 'invalid games.yaml configuration', issues);
}
