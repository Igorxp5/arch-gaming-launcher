/**
 * Unit tests for the shell's launcher env forwarding (U09). The shell must
 * forward every documented launcher config var to the server child — including
 * GAMELAUNCHER_GAMES — and must never forward vars it does not know.
 */
import { describe, expect, it } from 'vitest';

import { FORWARDED_ENV, forwardedEnv } from '../../src/shell/forwarded-env.js';

describe('forwardedEnv', () => {
  it('forwards the documented launcher vars (including GAMELAUNCHER_GAMES)', () => {
    expect(FORWARDED_ENV).toContain('GAMELAUNCHER_CONFIG');
    expect(FORWARDED_ENV).toContain('GAMELAUNCHER_GAMES');
    expect(FORWARDED_ENV).toContain('GAMELAUNCHER_DRY_RUN');
  });

  it('picks only the forwarded vars that are set', () => {
    const env = {
      GAMELAUNCHER_CONFIG: '/x/launcher.yaml',
      GAMELAUNCHER_GAMES: '/x/games.yaml',
      GAMELAUNCHER_DRY_RUN: '1',
      GAMELAUNCHER_PORT: '8123', // not forwarded: the shell sets it itself
      PATH: '/usr/bin',
    };
    expect(forwardedEnv(env)).toEqual({
      GAMELAUNCHER_CONFIG: '/x/launcher.yaml',
      GAMELAUNCHER_GAMES: '/x/games.yaml',
      GAMELAUNCHER_DRY_RUN: '1',
    });
  });

  it('omits forwarded vars that are unset (no empty-string leakage)', () => {
    expect(forwardedEnv({ GAMELAUNCHER_GAMES: '/only/games.yaml' })).toEqual({
      GAMELAUNCHER_GAMES: '/only/games.yaml',
    });
    expect(forwardedEnv({})).toEqual({});
  });
});
