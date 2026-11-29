/**
 * Unit tests for the action router (S01).
 */
import { describe, expect, it, vi } from 'vitest';

import { buildActionEnvelope, type ReplyEnvelope } from '../../../src/contracts/envelopes';
import { ERROR_CODES, type ErrorCode } from '../../../src/contracts/errors';
import type { ListGamesResult } from '../../../src/contracts/view-models';
import { ActionRouter, RouterError } from '../../../src/server/transport/router';
import { NOOP_LOGGER, type Logger } from '../../../src/server/transport/logger';

const LIST_RESULT: ListGamesResult = { platforms: [], runningGameId: null };

function fakeLogger(): Logger {
  return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

function listGamesHandler(result: ListGamesResult = LIST_RESULT) {
  return vi.fn(async () => result);
}

async function expectError(reply: ReplyEnvelope | null, code: ErrorCode, correlationId: string) {
  expect(reply).not.toBeNull();
  expect(reply!.kind).toBe('reply');
  expect(reply!.ok).toBe(false);
  if (reply!.ok === false) {
    expect(reply!.correlationId).toBe(correlationId);
    expect(reply!.error.code).toBe(code);
    expect(typeof reply!.error.message).toBe('string');
    expect(reply!.error.message.length).toBeGreaterThan(0);
  }
}

describe('ActionRouter.register', () => {
  it('registers handlers and reports them', () => {
    const router = new ActionRouter();
    router.register('list_games', listGamesHandler());

    expect(router.has('list_games')).toBe(true);
    expect(router.has('open_game')).toBe(false);
    expect(router.registeredActions()).toEqual(['list_games']);
  });

  it('replaces a handler registered twice for the same action', async () => {
    const router = new ActionRouter();
    const first = listGamesHandler();
    const second = listGamesHandler({ ...LIST_RESULT, runningGameId: 'steam/hades' });

    router.register('list_games', first);
    router.register('list_games', second);
    const reply = await router.handle(
      JSON.stringify(buildActionEnvelope('list_games', {}, 'corr-1')),
    );

    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
    expect(reply).toMatchObject({ kind: 'reply', ok: true, correlationId: 'corr-1' });
  });

  it('rejects unknown action names and non-function handlers', () => {
    const router = new ActionRouter();
    const asAny = router as unknown as {
      register: (action: string, handler: unknown) => void;
    };

    expect(() => asAny.register('launch_game', async () => ({}))).toThrow(TypeError);
    expect(() => asAny.register('list_games', 'nope')).toThrow(TypeError);
  });
});

describe('ActionRouter.handle — success path', () => {
  it('dispatches a valid action and replies with the validated result', async () => {
    const handler = listGamesHandler({ ...LIST_RESULT, runningGameId: 'steam/hades' });
    const router = new ActionRouter();
    router.register('list_games', handler);

    const reply = await router.handle(
      JSON.stringify(buildActionEnvelope('list_games', {}, 'corr-42')),
    );

    expect(handler).toHaveBeenCalledWith({});
    expect(reply).toEqual({
      kind: 'reply',
      ok: true,
      correlationId: 'corr-42',
      result: { platforms: [], runningGameId: 'steam/hades' },
    });
  });

  it('passes the validated payload to the handler and awaits async handlers', async () => {
    const handler = vi.fn(async (payload: { gameId: string }) => ({ gameId: payload.gameId }));
    const router = new ActionRouter();
    router.register('open_game', handler);

    const reply = await router.handle(
      JSON.stringify(buildActionEnvelope('open_game', { gameId: 'steam/hades' }, 'corr-7')),
    );

    expect(handler).toHaveBeenCalledWith({ gameId: 'steam/hades' });
    expect(reply).toEqual({
      kind: 'reply',
      ok: true,
      correlationId: 'corr-7',
      result: { gameId: 'steam/hades' },
    });
  });
});

describe('ActionRouter.handle — validation errors', () => {
  it('answers an unknown action name with UNKNOWN_ACTION', async () => {
    const router = new ActionRouter();
    router.register('list_games', listGamesHandler());

    const reply = await router.handle(
      JSON.stringify({
        kind: 'action',
        action: 'launch_game',
        payload: {},
        correlationId: 'corr-1',
      }),
    );

    await expectError(reply, 'UNKNOWN_ACTION', 'corr-1');
  });

  it('answers an invalid payload with INVALID_PAYLOAD', async () => {
    const handler = vi.fn(async (payload: { gameId: string }) => ({ gameId: payload.gameId }));
    const router = new ActionRouter();
    router.register('open_game', handler);

    const reply = await router.handle(
      JSON.stringify({ kind: 'action', action: 'open_game', payload: {}, correlationId: 'c-2' }),
    );

    await expectError(reply, 'INVALID_PAYLOAD', 'c-2');
    expect(handler).not.toHaveBeenCalled();
  });

  it('rejects unknown payload keys (strict schema)', async () => {
    const handler = listGamesHandler();
    const router = new ActionRouter();
    router.register('list_games', handler);

    const reply = await router.handle(
      JSON.stringify({
        kind: 'action',
        action: 'list_games',
        payload: { extra: true },
        correlationId: 'c-3',
      }),
    );

    await expectError(reply, 'INVALID_PAYLOAD', 'c-3');
    expect(handler).not.toHaveBeenCalled();
  });

  it('answers a wrong envelope kind with INVALID_PAYLOAD', async () => {
    const router = new ActionRouter();

    const reply = await router.handle(
      JSON.stringify({ kind: 'event', event: 'game_started', correlationId: 'c-4' }),
    );

    await expectError(reply, 'INVALID_PAYLOAD', 'c-4');
  });

  it('answers a missing or empty correlationId with null (nothing to correlate)', async () => {
    const router = new ActionRouter();

    expect(
      await router.handle(JSON.stringify({ kind: 'action', action: 'list_games', payload: {} })),
    ).toBeNull();
    expect(
      await router.handle(
        JSON.stringify({
          kind: 'action',
          action: 'list_games',
          payload: {},
          correlationId: '',
        }),
      ),
    ).toBeNull();
  });
});

describe('ActionRouter.handle — malformed input never crashes', () => {
  const garbage: Array<[string, string]> = [
    ['not json at all', 'this is not json'],
    ['truncated JSON', '{"kind":"action","correlationId":"c-1",'],
    ['JSON string', '"hello"'],
    ['JSON array', '[1,2,3]'],
    ['JSON number', '42'],
    ['JSON null', 'null'],
    [
      'object without correlationId',
      JSON.stringify({ kind: 'action', action: 'list_games', payload: {} }),
    ],
  ];

  for (const [label, raw] of garbage) {
    it(`drops ${label} and resolves to null`, async () => {
      const logger = fakeLogger();
      const router = new ActionRouter({ logger });

      await expect(router.handle(raw)).resolves.toBeNull();
      expect(logger.debug).toHaveBeenCalled();
      expect(logger.error).not.toHaveBeenCalled();
    });
  }

  it('keeps working after malformed input', async () => {
    const router = new ActionRouter();
    router.register('list_games', listGamesHandler());

    await router.handle('{{{ not json');
    const reply = await router.handle(
      JSON.stringify(buildActionEnvelope('list_games', {}, 'corr-after')),
    );

    expect(reply).toMatchObject({ ok: true, correlationId: 'corr-after' });
  });
});

describe('ActionRouter.handle — handler failures', () => {
  it('maps a thrown RouterError to its wire code', async () => {
    const router = new ActionRouter();
    router.register('open_game', async () => {
      throw new RouterError('GAME_NOT_FOUND', 'Game not found: steam/nope');
    });

    const reply = await router.handle(
      JSON.stringify(buildActionEnvelope('open_game', { gameId: 'steam/nope' }, 'c-5')),
    );

    await expectError(reply, 'GAME_NOT_FOUND', 'c-5');
    if (reply && !reply.ok) {
      expect(reply.error.message).toBe('Game not found: steam/nope');
    }
  });

  it('maps any other thrown error to INTERNAL_ERROR without leaking details', async () => {
    const logger = fakeLogger();
    const router = new ActionRouter({ logger });
    router.register('open_game', async () => {
      throw new Error('secret /home/user path and env var detail');
    });

    const reply = await router.handle(
      JSON.stringify(buildActionEnvelope('open_game', { gameId: 'steam/hades' }, 'c-6')),
    );

    await expectError(reply, 'INTERNAL_ERROR', 'c-6');
    if (reply && !reply.ok) {
      expect(reply.error.message).not.toContain('secret');
      expect(reply.error.message).not.toContain('/home');
    }
    // the real error is kept for the logs only
    expect(logger.error).toHaveBeenCalledWith(
      "handler for 'open_game' failed",
      expect.any(Error),
    );
  });

  it('maps a rejected promise to INTERNAL_ERROR', async () => {
    const router = new ActionRouter();
    router.register('list_games', () => Promise.reject(new Error('boom')));

    await expectError(
      await router.handle(JSON.stringify(buildActionEnvelope('list_games', {}, 'c-8'))),
      'INTERNAL_ERROR',
      'c-8',
    );
  });

  it('maps a result violating the action result schema to INTERNAL_ERROR', async () => {
    const router = new ActionRouter();
    router.register('open_game', async () => ({ wrong: true }) as never);

    await expectError(
      await router.handle(JSON.stringify(buildActionEnvelope('open_game', { gameId: 'x' }, 'c-9'))),
      'INTERNAL_ERROR',
      'c-9',
    );
  });

  it('answers INTERNAL_ERROR when a contract action has no handler yet', async () => {
    const logger = fakeLogger();
    const router = new ActionRouter({ logger });

    await expectError(
      await router.handle(JSON.stringify(buildActionEnvelope('shutdown', { confirm: true }, 'c-10'))),
      'INTERNAL_ERROR',
      'c-10',
    );
    expect(logger.error).toHaveBeenCalledWith("no handler registered for action 'shutdown'");
  });

  it('never throws for any action name in the contract', async () => {
    const router = new ActionRouter({ logger: fakeLogger() });
    router.register('list_games', async () => {
      throw new Error('boom');
    });

    const replies = await Promise.all([
      router.handle(JSON.stringify(buildActionEnvelope('list_games', {}, 'c-11'))),
      router.handle(JSON.stringify(buildActionEnvelope('open_game', { gameId: 'x' }, 'c-12'))),
      router.handle(JSON.stringify(buildActionEnvelope('shutdown', { confirm: true }, 'c-13'))),
    ]);

    for (const reply of replies) {
      expect(reply).not.toBeNull();
      if (reply && !reply.ok) {
        expect(ERROR_CODES).toContain(reply.error.code);
      }
    }
  });
});

describe('ActionRouter logging', () => {
  it('defaults to a silent logger', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const router = new ActionRouter();
    router.register('list_games', async () => {
      throw new Error('boom');
    });

    await router.handle(JSON.stringify(buildActionEnvelope('list_games', {}, 'c-14')));

    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
    expect(NOOP_LOGGER).toBeDefined();
  });
});
