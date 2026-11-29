/**
 * Pure `list_games` view-model builders (S02).
 *
 * This module is the ONLY place where catalog data (which contains launch
 * `command`/`args`/`env`/`cwd`) crosses into the wire shape. It maps field by
 * field — never by spread — so launch data cannot leak, and it re-validates
 * the result with the strict contract schema so a future drift fails loudly
 * on the server instead of confusing the UI.
 *
 * No coupling to the WebSocket router: S01/S03/S06 call these functions and
 * put the returned payload into a reply envelope themselves.
 */
import {
  gameViewModelSchema,
  listGamesResultSchema,
  type GameViewModel,
  type ListGamesResult,
  type PlatformViewModel,
} from '../../contracts/view-models';
/**
 * What the builders need from a game: exactly the view-model fields. Catalog
 * entries (which carry resolved asset paths) and validated config objects
 * (which additionally carry `launch`) are both assignable to this, and extra
 * fields are simply never read.
 */
export type GameViewSource = Pick<
  GameViewModel,
  'id' | 'title' | 'cover' | 'background' | 'description' | 'publisher' | 'release' | 'players' | 'online'
>;

/** One platform lane as the builders see it. */
export type PlatformViewSource = {
  readonly id: string;
  readonly title: string;
  readonly games: readonly GameViewSource[];
};

/**
 * Sanitized view model of one game. `platform` is the id of the platform lane
 * the game belongs to. Only whitelisted fields are copied; `launch` is not.
 */
export function toGameViewModel(game: GameViewSource, platformId: string): GameViewModel {
  const viewModel = {
    id: game.id,
    title: game.title,
    platform: platformId,
    cover: game.cover,
    background: game.background,
    description: game.description,
    publisher: game.publisher,
    release: game.release,
    players: game.players,
    online: game.online,
  };
  return gameViewModelSchema.parse(viewModel);
}

/** One platform lane with its games, in configured (display) order. */
export function toPlatformViewModel(platform: PlatformViewSource): PlatformViewModel {
  return {
    id: platform.id,
    title: platform.title,
    games: platform.games.map((game) => toGameViewModel(game, platform.id)),
  };
}

/**
 * Build the exact `list_games` result payload: `{ platforms, runningGameId }`.
 *
 * `runningGameId` is a parameter so S03 can pass the real running game id;
 * it defaults to `null` (nothing running). Platforms and games keep the
 * configured order, which is the display order (see `docs/PROTOCOL.md`).
 */
export function buildListGamesResult(
  platforms: readonly PlatformViewSource[],
  runningGameId: string | null = null,
): ListGamesResult {
  const result = {
    platforms: platforms.map(toPlatformViewModel),
    runningGameId,
  };
  return listGamesResultSchema.parse(result);
}
