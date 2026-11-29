/**
 * Asset URL helpers.
 *
 * The Electron shell registers `app://assets/` → the server's assets
 * directory (U09). Game view models carry asset KEYS (e.g.
 * `covers/hades.jpg`, relative to that directory); the UI turns them into
 * URLs with these helpers. Keys must be relative, must not traverse with
 * `..`, and each segment is percent-encoded so the result is always a safe
 * URL under `app://assets/`.
 */
import type { AssetKind } from './view-models';
import type { GameViewModel } from './view-models';

/** The URL prefix registered by the Electron shell. */
export const ASSET_URL_PREFIX = 'app://assets/';

/**
 * Build an `app://assets/...` URL from an asset key.
 *
 * @throws {Error} when the key is empty, absolute, or traverses with `..`.
 */
export function buildAssetUrl(kind: AssetKind, key: string): string {
  void kind; // URL shape is identical for every kind; kept for type safety.
  if (typeof key !== 'string' || key.trim().length === 0) {
    throw new Error('asset key must be a non-empty string');
  }
  if (key.startsWith('/') || key.startsWith('\\') || /^[a-zA-Z]:/.test(key)) {
    throw new Error(`asset key must be relative: ${key}`);
  }
  const normalized = key.replace(/^\.\//, '');
  const segments = normalized.split(/[/\\]+/).filter((segment) => segment.length > 0);
  if (segments.length === 0) {
    throw new Error(`asset key has no path segments: ${key}`);
  }
  for (const segment of segments) {
    if (segment === '..') {
      throw new Error(`asset key must not traverse upwards: ${key}`);
    }
  }
  return ASSET_URL_PREFIX + segments.map((segment) => encodeURIComponent(segment)).join('/');
}

/**
 * URL for a game's `cover`, or null when the game has no cover asset.
 * Never throws on well-formed view models; returns null defensively for a
 * blank key so a bad config cannot crash the renderer.
 */
export function coverUrl(game: Pick<GameViewModel, 'cover'>): string | null {
  return game.cover === null || game.cover.trim().length === 0
    ? null
    : buildAssetUrl('cover', game.cover);
}

/** URL for a game's `background`, or null when absent. See `coverUrl`. */
export function backgroundUrl(game: Pick<GameViewModel, 'background'>): string | null {
  return game.background === null || game.background.trim().length === 0
    ? null
    : buildAssetUrl('background', game.background);
}
