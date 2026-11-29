/**
 * `GamesRepository` — loads and owns the game catalog (S02).
 *
 * Loads `config/games.yaml` ONCE (path injectable for tests), validates it
 * against the server-only schema in `./games-schema`, resolves asset paths
 * against `assetsDir` and keeps platforms/games in the configured (display)
 * order.
 *
 * Leak safety: the catalog objects handed out by `platforms()` / `games()`
 * contain NO launch data at all. Launch specs (`command`, `args`, `env`,
 * `cwd`) live in a private map inside the repository and are only reachable
 * through `getLaunch(gameId)`, which is for server-side services (S03), never
 * for serialization. Everything that goes to the UI is built by
 * `listGamesResult()` / `viewModelFor()` in `./games-view-model.ts`.
 */
import { readFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve as resolvePath, sep } from 'node:path';
import { parse as parseYaml } from 'yaml';

import type { GameViewModel, ListGamesResult } from '../../contracts/view-models';
import { normalizeAssetKey, parseGamesConfig, type GameConfig, type GameLaunch, type GamesConfig } from './games-schema';
import { buildListGamesResult, toGameViewModel } from './games-view-model';

/** Default catalog path, relative to the server's working directory. */
export const DEFAULT_GAMES_CONFIG_PATH = 'config/games.yaml';

/** A game as the server knows it. Contains no launch data by construction. */
export interface CatalogGame {
  readonly id: string;
  /** Id of the platform lane this game belongs to. */
  readonly platformId: string;
  readonly title: string;
  /** Normalized asset key relative to `assetsDir`, or null when absent. */
  readonly cover: string | null;
  readonly background: string | null;
  /** Absolute filesystem path of the asset, or null when absent. */
  readonly coverPath: string | null;
  readonly backgroundPath: string | null;
  readonly description: string | null;
  readonly publisher: string | null;
  readonly release: string | null;
  readonly players: 'single' | 'multi';
  readonly online: boolean;
}

/** One platform lane, in display order. */
export interface CatalogPlatform {
  readonly id: string;
  readonly title: string;
  readonly games: readonly CatalogGame[];
}

/** All catalog load failures carry the offending path and readable issues. */
export class GamesConfigError extends Error {
  readonly configPath: string;
  readonly issues: readonly string[];

  constructor(message: string, configPath: string, issues: readonly string[] = []) {
    super(`${message} (${configPath})${issues.length > 0 ? `\n  - ${issues.join('\n  - ')}` : ''}`);
    this.name = 'GamesConfigError';
    this.configPath = configPath;
    this.issues = issues;
  }
}

/** Deep-frozen view of a launch spec, handed out by `getLaunch`. */
export type FrozenGameLaunch = {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string | null;
  readonly env: Readonly<Record<string, string>>;
};

/** Deep-frozen copy of a launch spec, so nothing can mutate the catalog. */
function freezeLaunch(launch: GameLaunch): FrozenGameLaunch {
  return Object.freeze({
    command: launch.command,
    args: Object.freeze([...launch.args]),
    cwd: launch.cwd,
    env: Object.freeze({ ...launch.env }),
  });
}

/**
 * Read and validate a games YAML document (UTF-8 text). Throws
 * `GamesConfigError` for malformed YAML or schema violations.
 */
export function parseGamesYaml(text: string, configPath: string): GamesConfig {
  let document: unknown;
  try {
    document = parseYaml(text);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new GamesConfigError(`games.yaml is not valid YAML: ${reason}`, configPath);
  }
  const parsed = parseGamesConfig(document);
  if (!parsed.ok) {
    throw new GamesConfigError(parsed.message, configPath, parsed.issues);
  }
  return parsed.value;
}

/** Load, validate and index a games catalog from disk. */
export class GamesRepository {
  /** Absolute path of the catalog file this repository was loaded from. */
  readonly configPath: string;
  /** Absolute assets base directory (`assetsDir`, relative to `configPath`). */
  readonly assetsDir: string;

  private readonly catalog: readonly CatalogPlatform[];
  private readonly allGames: readonly CatalogGame[];
  private readonly index: ReadonlyMap<string, CatalogGame>;
  /** Server-only: launch specs, keyed by game id. Never serialized. */
  private readonly launches: Map<string, FrozenGameLaunch>;

  constructor(config: GamesConfig, configPath: string) {
    this.configPath = resolvePath(configPath);
    this.assetsDir = resolvePath(dirname(this.configPath), config.assetsDir);
    this.launches = new Map<string, FrozenGameLaunch>();

    const index = new Map<string, CatalogGame>();
    const flat: CatalogGame[] = [];
    this.catalog = config.platforms.map((platform) => {
      const games = platform.games.map((game) => {
        const entry = Object.freeze(this.toCatalogGame(game, platform.id));
        index.set(entry.id, entry);
        flat.push(entry);
        this.launches.set(entry.id, freezeLaunch(game.launch));
        return entry;
      });
      return Object.freeze({ id: platform.id, title: platform.title, games: Object.freeze(games) });
    });
    this.index = index;
    this.allGames = Object.freeze(flat);
    Object.freeze(this.catalog);
  }

  /**
   * Load the catalog once from `configPath` (default `config/games.yaml`).
   * A missing file throws a clear error pointing at the committed example.
   */
  static load(configPath: string = DEFAULT_GAMES_CONFIG_PATH): GamesRepository {
    const absolute = resolvePath(configPath);
    let text: string;
    try {
      text = readFileSync(absolute, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new GamesConfigError(
          `games.yaml not found — copy the committed example config/games.yaml.example ` +
            `to ${absolute} and adjust it for this machine`,
          absolute,
        );
      }
      const reason = error instanceof Error ? error.message : String(error);
      throw new GamesConfigError(`could not read games.yaml: ${reason}`, absolute);
    }
    return new GamesRepository(parseGamesYaml(text, absolute), absolute);
  }

  /** Platform lanes in configured (display) order. */
  platforms(): readonly CatalogPlatform[] {
    return this.catalog;
  }

  /** All games, flattened in platform order then configured order. */
  games(): readonly CatalogGame[] {
    return this.allGames;
  }

  /** Catalog entry for a game id, or undefined when unknown. */
  findGame(gameId: string): CatalogGame | undefined {
    return this.index.get(gameId);
  }

  /**
   * Launch spec for a game (server-side only, for S03's process runner).
   * MUST NEVER be serialized or logged. Returns undefined for unknown ids.
   */
  getLaunch(gameId: string): FrozenGameLaunch | undefined {
    return this.launches.get(gameId);
  }

  /** Sanitized view model for a game id, or null when unknown. */
  viewModelFor(gameId: string): GameViewModel | null {
    const game = this.index.get(gameId);
    if (game === undefined) {
      return null;
    }
    return toGameViewModel(game, game.platformId);
  }

  /**
   * Exact `list_games` result payload. `runningGameId` is a parameter so S03
   * can pass the real running game id; `null` (the default) means none.
   */
  listGamesResult(runningGameId: string | null = null): ListGamesResult {
    return buildListGamesResult(this.catalog, runningGameId);
  }

  /**
   * Absolute filesystem path for an asset key, guaranteed to stay inside
   * `assetsDir`. Throws on absolute keys or `..` traversal.
   */
  resolveAssetPath(key: string): string {
    const normalized = normalizeAssetKey(key);
    if (normalized === null) {
      throw new Error(`invalid asset key "${key}": must be relative and must not traverse upwards`);
    }
    const resolved = resolvePath(this.assetsDir, ...normalized.split('/'));
    const inside = relative(this.assetsDir, resolved);
    if (inside === '' || inside.startsWith('..') || isAbsolute(inside)) {
      throw new Error(`invalid asset key "${key}": escapes the assets directory`);
    }
    return resolved;
  }

  private toCatalogGame(game: GameConfig, platformId: string): CatalogGame {
    return {
      id: game.id,
      platformId,
      title: game.title,
      cover: game.cover,
      background: game.background,
      coverPath: game.cover === null ? null : this.resolveAssetPath(game.cover),
      backgroundPath: game.background === null ? null : this.resolveAssetPath(game.background),
      description: game.description,
      publisher: game.publisher,
      release: game.release,
      players: game.players,
      online: game.online,
    };
  }
}

/** Convenience factory mirroring `GamesRepository.load`. */
export function loadGamesRepository(configPath: string = DEFAULT_GAMES_CONFIG_PATH): GamesRepository {
  return GamesRepository.load(configPath);
}
