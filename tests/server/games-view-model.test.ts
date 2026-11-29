/**
 * S02 — pure `list_games` view-model builder: sanitization, ordering and the
 * `runningGameId` parameter S03 will use.
 */
import { describe, expect, it } from 'vitest';

import {
  buildListGamesResult,
  toGameViewModel,
  toPlatformViewModel,
  type GameViewSource,
} from '../../src/server/services/games-view-model';

/** A config-shaped game: view-model fields PLUS the internal launch block. */
const gameWithLaunch = {
  id: 'ps2/final-fantasy-x',
  title: 'Final Fantasy X',
  cover: 'covers/ffx.jpg',
  background: null,
  description: null,
  publisher: 'Square Enix',
  release: '2001-07-19',
  players: 'multi' as const,
  online: true,
  launch: {
    command: 'pcsx2',
    args: ['-fullscreen', '/roms/ps2/Final Fantasy X.iso'],
    cwd: '/roms/ps2',
    env: { LIBGL_ALWAYS_SOFTWARE: '1' },
  },
};

const expectedViewModel = {
  id: 'ps2/final-fantasy-x',
  title: 'Final Fantasy X',
  platform: 'ps2',
  cover: 'covers/ffx.jpg',
  background: null,
  description: null,
  publisher: 'Square Enix',
  release: '2001-07-19',
  players: 'multi',
  online: true,
};

describe('toGameViewModel', () => {
  it('copies exactly the view-model fields and drops launch data', () => {
    const viewModel = toGameViewModel(gameWithLaunch, 'ps2');
    expect(viewModel).toEqual(expectedViewModel);
    expect(Object.keys(viewModel).sort()).toEqual(
      [
        'background',
        'cover',
        'description',
        'id',
        'online',
        'platform',
        'players',
        'publisher',
        'release',
        'title',
      ].sort(),
    );
  });

  it('never throws away unrelated extra fields into the payload', () => {
    const viewModel = toGameViewModel(
      { ...(gameWithLaunch as unknown as GameViewSource), note: 'internal' } as GameViewSource,
      'ps2',
    );
    expect(viewModel).toEqual(expectedViewModel);
  });

  it('rejects a source that violates the contract', () => {
    expect(() =>
      toGameViewModel({ ...gameWithLaunch, id: '' } as unknown as GameViewSource, 'ps2'),
    ).toThrowError();
  });
});

describe('toPlatformViewModel', () => {
  it('stamps each game with its platform id and keeps the order', () => {
    const platform = toPlatformViewModel({
      id: 'steam',
      title: 'Steam',
      games: [
        { ...gameWithLaunch, id: 'steam/z-last' } as unknown as GameViewSource,
        { ...gameWithLaunch, id: 'steam/a-first' } as unknown as GameViewSource,
      ],
    });
    expect(platform.id).toBe('steam');
    expect(platform.title).toBe('Steam');
    expect(platform.games.map((game) => game.id)).toEqual(['steam/z-last', 'steam/a-first']);
    expect(platform.games.map((game) => game.platform)).toEqual(['steam', 'steam']);
  });
});

describe('buildListGamesResult', () => {
  const platforms = [
    { id: 'steam', title: 'Steam', games: [] },
    {
      id: 'ps2',
      title: 'Playstation 2',
      games: [gameWithLaunch as unknown as GameViewSource],
    },
  ];

  it('returns the exact result envelope payload shape', () => {
    expect(buildListGamesResult(platforms)).toEqual({
      platforms: [
        { id: 'steam', title: 'Steam', games: [] },
        { id: 'ps2', title: 'Playstation 2', games: [expectedViewModel] },
      ],
      runningGameId: null,
    });
  });

  it('defaults runningGameId to null and accepts an override', () => {
    expect(buildListGamesResult(platforms).runningGameId).toBeNull();
    expect(buildListGamesResult(platforms, 'ps2/final-fantasy-x').runningGameId).toBe(
      'ps2/final-fantasy-x',
    );
  });

  it('contains no launch details anywhere', () => {
    const serialized = JSON.stringify(buildListGamesResult(platforms));
    expect(serialized).not.toMatch(/launch|command|args|env|cwd|pcsx2/i);
  });

  it('keeps configured platform order and allows an empty catalog', () => {
    expect(buildListGamesResult(platforms).platforms.map((p) => p.id)).toEqual(['steam', 'ps2']);
    expect(buildListGamesResult([])).toEqual({ platforms: [], runningGameId: null });
  });
});
