/**
 * S02 — games repository: loading, validation, ordering, asset resolution
 * and sanitization of the `list_games` view model.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

import { listGamesResultSchema } from '../../src/contracts/view-models';
import { normalizeAssetKey } from '../../src/server/services/games-schema';
import {
  GamesConfigError,
  GamesRepository,
  loadGamesRepository,
  parseGamesYaml,
  type CatalogGame,
  type CatalogPlatform,
} from '../../src/server/services/games-repository';

const here = dirname(fileURLToPath(import.meta.url));
const fixturePath = resolve(here, '..', 'fixtures', 'games.yaml');
const examplePath = resolve(here, '..', '..', 'config', 'games.yaml.example');

const tmpRoot = mkdtempSync(join(tmpdir(), 'games-repo-'));
afterAll(() => rmSync(tmpRoot, { recursive: true, force: true }));

/** Write a catalog into its own temp dir so assetsDir resolution differs. */
function writeCatalog(name: string, contents: string): string {
  const dir = join(tmpRoot, name);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, 'games.yaml');
  writeFileSync(path, contents, 'utf8');
  return path;
}

const MINIMAL_CATALOG = `
version: 1
platforms:
  - id: steam
    title: Steam
    games:
      - id: steam/hades
        title: Hades
        players: single
        launch:
          command: steam
`;

/** All object keys, recursively — used to prove nothing leaks. */
function collectKeys(value: unknown, into: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const item of value) {
      collectKeys(item, into);
    }
    return into;
  }
  if (typeof value === 'object' && value !== null) {
    for (const [key, child] of Object.entries(value)) {
      into.push(key);
      collectKeys(child, into);
    }
  }
  return into;
}

describe('GamesRepository — loading', () => {
  it('loads the tests fixture', () => {
    const repo = GamesRepository.load(fixturePath);
    expect(repo.platforms()).toHaveLength(3);
    expect(repo.games()).toHaveLength(4);
    expect(repo.games().map((game) => game.id)).toEqual([
      'steam/hollow-knight',
      'steam/hades',
      'gog/witcher-3',
      'ps2/final-fantasy-x',
    ]);
  });

  it('accepts config/games.yaml.example', () => {
    const repo = GamesRepository.load(examplePath);
    expect(repo.platforms().map((platform) => platform.id)).toEqual(['steam', 'ps2']);
    expect(repo.games().map((game) => game.id)).toEqual([
      'steam/hades',
      'steam/hollow-knight',
      'steam/it-takes-two',
      'ps2/shadow-of-the-colossus',
    ]);
    expect(repo.getLaunch('steam/it-takes-two')?.env).toEqual({ ENABLE_VKBASALT: '1' });
  });

  it('applies defaults for omitted optional fields', () => {
    const repo = GamesRepository.load(writeCatalog('defaults', MINIMAL_CATALOG));
    const game = repo.findGame('steam/hades');
    expect(game).toMatchObject({
      cover: null,
      background: null,
      description: null,
      publisher: null,
      release: null,
      online: false,
    });
    expect(repo.getLaunch('steam/hades')).toEqual({
      command: 'steam',
      args: [],
      cwd: null,
      env: {},
    });
  });

  it('reports the config path and issues on failure', () => {
    const path = writeCatalog('broken', 'version: 2\nplatforms: []\n');
    try {
      GamesRepository.load(path);
      expect.unreachable('loading an invalid catalog must throw');
    } catch (error) {
      expect(error).toBeInstanceOf(GamesConfigError);
      const configError = error as GamesConfigError;
      expect(configError.configPath).toBe(path);
      expect(configError.message).toContain(path);
      expect(configError.issues.join('\n')).toContain('version must be 1');
    }
  });

  it('is exposed through the loadGamesRepository factory', () => {
    expect(loadGamesRepository(fixturePath)).toBeInstanceOf(GamesRepository);
  });
});

describe('GamesRepository — rejections', () => {
  it('rejects malformed YAML with the file path in the message', () => {
    const tabbed = writeCatalog('malformed-tab', 'version: 1\n\tplatforms: []\n');
    expect(() => GamesRepository.load(tabbed)).toThrowError(/not valid YAML/);
    expect(() => GamesRepository.load(tabbed)).toThrowError(/malformed-tab/);

    const duplicateYamlKey = writeCatalog('malformed-dupe', 'version: 1\nversion: 1\n');
    expect(() => GamesRepository.load(duplicateYamlKey)).toThrowError(/not valid YAML/);
  });

  it('rejects an empty document and a non-object document', () => {
    expect(() => parseGamesYaml('', 'empty.yaml')).toThrowError(GamesConfigError);
    expect(() => parseGamesYaml('- 1\n- 2\n', 'array.yaml')).toThrowError(/invalid games\.yaml/);
  });

  it('rejects duplicate game ids within one platform', () => {
    const path = writeCatalog(
      'dup-game',
      `${MINIMAL_CATALOG}      - id: steam/hades
        title: Hades Again
        players: single
        launch:
          command: steam
`,
    );
    expect(() => GamesRepository.load(path)).toThrowError(/duplicate game id "steam\/hades"/);
  });

  it('rejects duplicate game ids across platforms', () => {
    const path = writeCatalog(
      'dup-game-cross',
      `${MINIMAL_CATALOG}  - id: gog
    title: GOG
    games:
      - id: steam/hades
        title: Reused Id
        players: single
        launch:
          command: gog
`,
    );
    expect(() => GamesRepository.load(path)).toThrowError(/duplicate game id "steam\/hades"/);
  });

  it('rejects duplicate platform ids', () => {
    const path = writeCatalog(
      'dup-platform',
      `${MINIMAL_CATALOG}  - id: steam
    title: Steam Again
    games: []
`,
    );
    expect(() => GamesRepository.load(path)).toThrowError(/duplicate platform id "steam"/);
  });

  it('rejects a game without a launch block', () => {
    const path = writeCatalog(
      'no-launch',
      `version: 1
platforms:
  - id: steam
    title: Steam
    games:
      - id: steam/hades
        title: Hades
        players: single
`,
    );
    expect(() => GamesRepository.load(path)).toThrowError(
      /launch is required: every game needs a launch\.command/,
    );
  });

  it('rejects a launch block without a command, and a blank command', () => {
    const withoutCommand = writeCatalog(
      'no-command',
      `version: 1
platforms:
  - id: steam
    title: Steam
    games:
      - id: steam/hades
        title: Hades
        players: single
        launch:
          args: ["--alpha"]
`,
    );
    expect(() => GamesRepository.load(withoutCommand)).toThrowError(
      /launch\.command is required and must be a non-empty string/,
    );

    const blankCommand = writeCatalog(
      'blank-command',
      `version: 1
platforms:
  - id: steam
    title: Steam
    games:
      - id: steam/hades
        title: Hades
        players: single
        launch:
          command: ""
`,
    );
    expect(() => GamesRepository.load(blankCommand)).toThrowError(
      /launch\.command must be a non-empty string/,
    );
  });

  it('rejects an unknown top-level key', () => {
    const path = writeCatalog('unknown-top', `favourite: hades\n${MINIMAL_CATALOG}`);
    expect(() => GamesRepository.load(path)).toThrowError(/favourite/);
  });

  it('rejects unknown keys inside games, platforms and launch', () => {
    const cases: [string, string][] = [
      ['unknown-game-key', `version: 1
platforms:
  - id: steam
    title: Steam
    games:
      - id: steam/hades
        title: Hades
        players: single
        genre: roguelike
        launch:
          command: steam
`],
      ['unknown-platform-key', `version: 1
platforms:
  - id: steam
    title: Steam
    icon: steam.png
    games: []
`],
      ['unknown-launch-key', `version: 1
platforms:
  - id: steam
    title: Steam
    games:
      - id: steam/hades
        title: Hades
        players: single
        launch:
          command: steam
          shell: true
`],
    ];
    for (const [name, contents] of cases) {
      const path = writeCatalog(name, contents);
      expect(() => GamesRepository.load(path), name).toThrowError(GamesConfigError);
    }
  });

  it('rejects a bad version, an empty platform list and a bad players value', () => {
    const badVersion = writeCatalog('bad-version', MINIMAL_CATALOG.replace('version: 1', 'version: 7'));
    expect(() => GamesRepository.load(badVersion)).toThrowError(/version must be 1/);

    const noPlatforms = writeCatalog('no-platforms', 'version: 1\nplatforms: []\n');
    expect(() => GamesRepository.load(noPlatforms)).toThrowError(/at least one platform/);

    const badPlayers = writeCatalog(
      'bad-players',
      MINIMAL_CATALOG.replace('players: single', 'players: couch'),
    );
    expect(() => GamesRepository.load(badPlayers)).toThrowError(/players must be "single" or "multi"/);
  });

  it('rejects absolute or traversing asset keys', () => {
    const cases: [string, string][] = [
      ['absolute-asset', 'cover: /etc/passwd'],
      ['traversing-asset', 'cover: ../../etc/passwd'],
      ['windows-asset', 'cover: "C:\\\\Windows\\\\system32"'],
    ];
    for (const [name, asset] of cases) {
      const path = writeCatalog(name, MINIMAL_CATALOG.replace('title: Hades', `title: Hades\n        ${asset}`));
      expect(() => GamesRepository.load(path), name).toThrowError(GamesConfigError);
    }
  });

  it('points at config/games.yaml.example when the catalog is missing', () => {
    const missing = join(tmpRoot, 'absent', 'config', 'games.yaml');
    expect(() => GamesRepository.load(missing)).toThrowError(
      /copy the committed example config\/games\.yaml\.example/,
    );
    expect(() => GamesRepository.load(missing)).toThrowError(GamesConfigError);
  });
});

describe('GamesRepository — ordering', () => {
  it('keeps the configured platform order (not an alphabetical one)', () => {
    const repo = GamesRepository.load(fixturePath);
    expect(repo.platforms().map((platform) => platform.id)).toEqual(['steam', 'gog', 'ps2']);
    expect(repo.platforms().map((platform) => platform.title)).toEqual([
      'Steam',
      'GOG',
      'Playstation 2',
    ]);
  });

  it('keeps the configured game order inside a platform', () => {
    const repo = GamesRepository.load(fixturePath);
    const steam = repo.platforms()[0] as CatalogPlatform;
    expect(steam.games.map((game) => game.id)).toEqual(['steam/hollow-knight', 'steam/hades']);
  });

  it('exposes immutable catalog structures', () => {
    const repo = GamesRepository.load(fixturePath);
    const platforms = repo.platforms() as CatalogPlatform[];
    expect(Object.isFrozen(platforms)).toBe(true);
    expect(() => platforms.push({ id: 'x', title: 'X', games: [] })).toThrowError(TypeError);
    const games = repo.games() as CatalogGame[];
    expect(() => games.push(games[0] as CatalogGame)).toThrowError(TypeError);
  });
});

describe('GamesRepository — asset resolution', () => {
  it("resolves assetsDir relative to the catalog file's directory", () => {
    const repo = GamesRepository.load(fixturePath);
    expect(repo.assetsDir).toBe(resolve(here, '..', 'assets'));
  });

  it('normalizes asset keys and exposes absolute asset paths', () => {
    const repo = GamesRepository.load(fixturePath);
    const hades = repo.findGame('steam/hades') as CatalogGame;
    expect(hades.cover).toBe('covers/hades.jpg');
    expect(hades.coverPath).toBe(join(repo.assetsDir, 'covers', 'hades.jpg'));
    expect(hades.backgroundPath).toBe(join(repo.assetsDir, 'backgrounds', 'hades.jpg'));
  });

  it('leaves missing assets as null instead of inventing paths', () => {
    const repo = GamesRepository.load(fixturePath);
    const witcher = repo.findGame('gog/witcher-3') as CatalogGame;
    expect(witcher.cover).toBeNull();
    expect(witcher.coverPath).toBeNull();
    expect(witcher.backgroundPath).toBeNull();
  });

  it('resolves arbitrary keys inside assetsDir and refuses escapes', () => {
    const repo = GamesRepository.load(fixturePath);
    expect(repo.resolveAssetPath('covers/x.png')).toBe(join(repo.assetsDir, 'covers', 'x.png'));
    expect(repo.resolveAssetPath('./covers//sub\\y.png')).toBe(
      join(repo.assetsDir, 'covers', 'sub', 'y.png'),
    );
    expect(() => repo.resolveAssetPath('../outside.png')).toThrowError(/must not traverse/);
    expect(() => repo.resolveAssetPath('/etc/passwd')).toThrowError(/must not traverse/);
    expect(() => repo.resolveAssetPath('')).toThrowError(/invalid asset key/);
  });
});

describe('GamesRepository — launch data stays server-side', () => {
  it('hands launch specs to server services through getLaunch only', () => {
    const repo = GamesRepository.load(fixturePath);
    expect(repo.getLaunch('ps2/final-fantasy-x')).toEqual({
      command: 'pcsx2',
      args: ['-fullscreen', '/roms/ps2/Final Fantasy X.iso'],
      cwd: '/roms/ps2',
      env: { LIBGL_ALWAYS_SOFTWARE: '1' },
    });
    expect(repo.getLaunch('nope')).toBeUndefined();
    const hadesLaunch = repo.getLaunch('steam/hades');
    if (!hadesLaunch) {
      expect.unreachable('steam/hades must have a launch spec');
    }
    expect(() => (hadesLaunch.args as string[]).push('--nope')).toThrowError(TypeError);
    expect(() => Object.assign(hadesLaunch, { command: 'rm' })).toThrowError(TypeError);
  });

  it('never puts launch data on catalog entries', () => {
    const repo = GamesRepository.load(fixturePath);
    for (const game of repo.games()) {
      expect(Object.keys(game)).not.toContain('launch');
      expect(JSON.stringify(game)).not.toMatch(/command|"args"|"env"|"cwd"/);
    }
  });
});

describe('GamesRepository — list_games view model', () => {
  const expectedPlatforms = [
    {
      id: 'steam',
      title: 'Steam',
      games: [
        {
          id: 'steam/hollow-knight',
          title: 'Hollow Knight',
          platform: 'steam',
          cover: 'covers/hollow-knight.jpg',
          background: 'backgrounds/hollow-knight.jpg',
          description:
            'Explore a vast, haunted insect kingdom in a hand-drawn action-adventure full of hard bosses.',
          publisher: 'Team Cherry',
          release: '2017-02-24',
          players: 'single',
          online: false,
        },
        {
          id: 'steam/hades',
          title: 'Hades',
          platform: 'steam',
          cover: 'covers/hades.jpg',
          background: 'backgrounds/hades.jpg',
          description:
            'Fight out of the Underworld as the immortal prince Zagreus in this fast, story-rich action roguelike.',
          publisher: 'Supergiant Games',
          release: '2020-09-17',
          players: 'single',
          online: false,
        },
      ],
    },
    {
      id: 'gog',
      title: 'GOG',
      games: [
        {
          id: 'gog/witcher-3',
          title: 'The Witcher 3: Wild Hunt',
          platform: 'gog',
          cover: null,
          background: null,
          description: null,
          publisher: null,
          release: null,
          players: 'single',
          online: false,
        },
      ],
    },
    {
      id: 'ps2',
      title: 'Playstation 2',
      games: [
        {
          id: 'ps2/final-fantasy-x',
          title: 'Final Fantasy X',
          platform: 'ps2',
          cover: 'covers/final-fantasy-x.jpg',
          background: null,
          description: 'Journey across Spira with summoners and guardians in this turn-based classic.',
          publisher: 'Square Enix',
          release: '2001-07-19',
          players: 'multi',
          online: true,
        },
      ],
    },
  ];

  it('produces the exact list_games payload', () => {
    const repo = GamesRepository.load(fixturePath);
    expect(repo.listGamesResult()).toEqual({ platforms: expectedPlatforms, runningGameId: null });
  });

  it('passes the running game id through for S03', () => {
    const repo = GamesRepository.load(fixturePath);
    expect(repo.listGamesResult('steam/hades').runningGameId).toBe('steam/hades');
  });

  it('validates against the strict contract schema', () => {
    const repo = GamesRepository.load(fixturePath);
    expect(() => listGamesResultSchema.parse(repo.listGamesResult())).not.toThrow();
  });

  it('contains no launch details anywhere', () => {
    const repo = GamesRepository.load(fixturePath);
    const payload = repo.listGamesResult() as unknown;
    const leaked = collectKeys(payload).filter((key) =>
      ['launch', 'command', 'args', 'env', 'cwd'].includes(key),
    );
    expect(leaked).toEqual([]);
    expect(JSON.stringify(payload)).not.toMatch(/pcsx2|steam:\/\/|LIBGL_ALWAYS_SOFTWARE|\/roms\/ps2/);
  });

  it('builds a single-game view model on request', () => {
    const repo = GamesRepository.load(fixturePath);
    expect(repo.viewModelFor('ps2/final-fantasy-x')).toEqual(expectedPlatforms[2].games[0]);
    expect(repo.viewModelFor('nope')).toBeNull();
  });
});

describe('normalizeAssetKey', () => {
  const cases: [string, string | null][] = [
    ['covers/hades.jpg', 'covers/hades.jpg'],
    ['./covers/hades.jpg', 'covers/hades.jpg'],
    ['covers//sub\\hades.jpg', 'covers/sub/hades.jpg'],
    ['../outside.jpg', null],
    ['/etc/passwd', null],
    ['C:\\Windows\\system32', null],
    ['', null],
    ['.//', null],
  ];
  it.each(cases)('normalizes %j to %j', (input, expected) => {
    expect(normalizeAssetKey(input)).toBe(expected);
  });
});
