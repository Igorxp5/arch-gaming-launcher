/**
 * F02 schema tests: envelope parsing for actions, events and replies.
 * Verification: valid action accepted, unknown action rejected, invalid
 * payload rejected, valid event accepted (plus reply coverage).
 */
import { describe, expect, it } from 'vitest';
import {
  ACTION_NAMES,
  CONTROLLER_ACTIONS,
  EVENT_NAMES,
  buildActionEnvelope,
  buildErrorReply,
  buildEventEnvelope,
  buildSuccessReply,
  createCorrelationId,
  parseActionEnvelope,
  parseActionReply,
  parseEnvelope,
  parseEventEnvelope,
  parseReplyEnvelope,
} from '../../src/contracts';

const validAction = {
  kind: 'action',
  action: 'open_game',
  payload: { gameId: 'steam/hades' },
  correlationId: 'corr-1',
};

describe('action envelopes', () => {
  it('accepts a valid action', () => {
    const result = parseActionEnvelope(validAction);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.action).toBe('open_game');
      expect(result.value.payload).toEqual({ gameId: 'steam/hades' });
      expect(result.value.correlationId).toBe('corr-1');
    }
  });

  it('accepts list_games with an empty payload, close_game and shutdown with confirm', () => {
    expect(
      parseActionEnvelope({ kind: 'action', action: 'list_games', payload: {}, correlationId: 'c' }).ok,
    ).toBe(true);
    expect(
      parseActionEnvelope({
        kind: 'action',
        action: 'close_game',
        payload: { confirm: true },
        correlationId: 'c',
      }).ok,
    ).toBe(true);
    expect(
      parseActionEnvelope({
        kind: 'action',
        action: 'shutdown',
        payload: { confirm: true },
        correlationId: 'c',
      }).ok,
    ).toBe(true);
  });

  it('rejects an unknown action with UNKNOWN_ACTION', () => {
    const result = parseActionEnvelope({ ...validAction, action: 'launch_game' });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('UNKNOWN_ACTION');
  });

  it('rejects payloads that do not match the action schema', () => {
    const cases: unknown[] = [
      { ...validAction, payload: {} }, // open_game needs gameId
      { ...validAction, payload: { gameId: '' } }, // empty id
      { ...validAction, payload: { gameId: 'x', extra: 1 } }, // unknown key
      { ...validAction, payload: 'nope' },
      { kind: 'action', action: 'shutdown', payload: {}, correlationId: 'c' }, // missing confirm
      { kind: 'action', action: 'shutdown', payload: { confirm: false }, correlationId: 'c' },
      // close_game mirrors shutdown: explicit literal-true confirmation only.
      { kind: 'action', action: 'close_game', payload: {}, correlationId: 'c' }, // missing confirm
      { kind: 'action', action: 'close_game', payload: { confirm: false }, correlationId: 'c' },
      { kind: 'action', action: 'close_game', payload: { confirm: true, gameId: 'g' }, correlationId: 'c' },
    ];
    for (const testCase of cases) {
      const result = parseActionEnvelope(testCase);
      expect(result.ok, JSON.stringify(testCase)).toBe(false);
      if (!result.ok) expect(result.code).toBe('INVALID_PAYLOAD');
    }
  });

  it('rejects malformed envelopes and extra keys with INVALID_PAYLOAD', () => {
    const cases: unknown[] = [
      null,
      'string',
      [],
      {}, // no kind
      { ...validAction, kind: 'event' },
      { kind: 'action', action: 'list_games', payload: {} }, // missing correlationId
      { ...validAction, unexpected: true }, // extra envelope key
    ];
    for (const testCase of cases) {
      const result = parseActionEnvelope(testCase);
      expect(result.ok, JSON.stringify(testCase)).toBe(false);
      if (!result.ok) expect(result.code).toBe('INVALID_PAYLOAD');
    }
  });

  it('never throws on garbage input', () => {
    for (const garbage of [undefined, NaN, { kind: 'action' }, { kind: 1 }]) {
      expect(() => parseActionEnvelope(garbage)).not.toThrow();
    }
  });
});

describe('event envelopes', () => {
  const validEvents: Array<{ event: string; payload: unknown }> = [
    { event: 'game_started', payload: { gameId: 'ps2/gow2' } },
    {
      event: 'game_closed',
      payload: { gameId: 'ps2/gow2', exitCode: 0, signal: null, durationMs: 1234.5 },
    },
    {
      event: 'game_closed',
      payload: { gameId: 'ps2/gow2', exitCode: null, signal: 'SIGTERM', durationMs: 0 },
    },
    {
      event: 'game_open_failed',
      payload: { gameId: 'ps2/gow2', code: 'SPAWN_FAILED', message: 'boom' },
    },
    { event: 'game_menu_requested', payload: { gameId: 'ps2/gow2' } },
    { event: 'controller_connected', payload: { device: { index: 0, name: 'vpad Slot 1' } } },
    { event: 'controller_disconnected', payload: { index: 0 } },
    { event: 'controller_input', payload: { index: 1, action: 'ok', phase: 'press' } },
    { event: 'controller_input', payload: { index: 1, action: 'power', phase: 'release' } },
    { event: 'controller_input', payload: { index: 1, action: 'menu', phase: 'press' } },
  ];

  it('accepts every valid event payload', () => {
    expect(EVENT_NAMES).toHaveLength(7);
    for (const { event, payload } of validEvents) {
      const result = parseEventEnvelope({ kind: 'event', event, payload });
      expect(result.ok, `${event}: ${JSON.stringify(payload)}`).toBe(true);
    }
  });

  it('accepts menu as a controller_input action', () => {
    expect(CONTROLLER_ACTIONS).toContain('menu');
    const result = parseEventEnvelope({
      kind: 'event',
      event: 'controller_input',
      payload: { index: 0, action: 'menu', phase: 'release' },
    });
    expect(result.ok).toBe(true);
  });

  it('rejects unknown events and invalid payloads with INVALID_PAYLOAD', () => {
    const cases: unknown[] = [
      { kind: 'event', event: 'game_crashed', payload: {} },
      { kind: 'event', event: 'controller_input', payload: { index: 0, action: 'jump', phase: 'press' } },
      { kind: 'event', event: 'controller_input', payload: { index: 0, action: 'ok', phase: 'hold' } },
      { kind: 'event', event: 'game_closed', payload: { gameId: 'g', exitCode: 0, signal: null } }, // no durationMs
      { kind: 'event', event: 'game_started', payload: { gameId: 'g', extra: 1 } },
      { kind: 'event', event: 'game_menu_requested', payload: {} }, // missing gameId
      { kind: 'event', event: 'game_menu_requested', payload: { gameId: '' } },
      { kind: 'event', event: 'game_menu_requested', payload: { gameId: 'g', extra: 1 } },
    ];
    for (const testCase of cases) {
      const result = parseEventEnvelope(testCase);
      expect(result.ok, JSON.stringify(testCase)).toBe(false);
      if (!result.ok) expect(result.code).toBe('INVALID_PAYLOAD');
    }
  });
});

describe('reply envelopes', () => {
  it('accepts success and error replies', () => {
    expect(
      parseReplyEnvelope({ kind: 'reply', ok: true, correlationId: 'c', result: { gameId: 'g' } }).ok,
    ).toBe(true);
    const errorResult = parseReplyEnvelope({
      kind: 'reply',
      ok: false,
      correlationId: 'c',
      error: { code: 'GAME_NOT_FOUND', message: 'no such game' },
    });
    expect(errorResult.ok).toBe(true);
  });

  it('rejects malformed replies, unknown error codes and missing result', () => {
    const cases: unknown[] = [
      { kind: 'reply', ok: true, correlationId: 'c' }, // result required
      { kind: 'reply', ok: false, correlationId: 'c', error: { code: 'NOPE', message: 'x' } },
      { kind: 'reply', ok: false, correlationId: 'c', error: { code: 'SPAWN_FAILED' } },
      { kind: 'reply', ok: true, correlationId: '', result: {} },
    ];
    for (const testCase of cases) {
      expect(parseReplyEnvelope(testCase).ok, JSON.stringify(testCase)).toBe(false);
    }
  });

  it('parseActionReply validates the result against the action schema', () => {
    const good = parseActionReply(
      { kind: 'reply', ok: true, correlationId: 'c', result: { gameId: 'steam/hades' } },
      'open_game',
    );
    expect(good.ok).toBe(true);

    const badResult = parseActionReply(
      { kind: 'reply', ok: true, correlationId: 'c', result: { game: 'wrong field' } },
      'open_game',
    );
    expect(badResult.ok).toBe(false);

    const listResult = parseActionReply(
      {
        kind: 'reply',
        ok: true,
        correlationId: 'c',
        result: { platforms: [], runningGameId: null },
      },
      'list_games',
    );
    expect(listResult.ok).toBe(true);

    // Error replies pass through without result validation.
    const failed = parseActionReply(
      {
        kind: 'reply',
        ok: false,
        correlationId: 'c',
        error: { code: 'GAME_ALREADY_RUNNING', message: 'busy' },
      },
      'open_game',
    );
    expect(failed.ok).toBe(true);
  });

  it('parseActionReply accepts a close_game acknowledgement', () => {
    const good = parseActionReply(
      { kind: 'reply', ok: true, correlationId: 'c', result: { gameId: 'steam/hades' } },
      'close_game',
    );
    expect(good.ok).toBe(true);

    const badResult = parseActionReply(
      { kind: 'reply', ok: true, correlationId: 'c', result: { confirm: true } },
      'close_game',
    );
    expect(badResult.ok).toBe(false);

    const idle = parseActionReply(
      {
        kind: 'reply',
        ok: false,
        correlationId: 'c',
        error: { code: 'GAME_NOT_RUNNING', message: 'no game running' },
      },
      'close_game',
    );
    expect(idle.ok).toBe(true);
  });
});

describe('parseEnvelope dispatch', () => {
  it('routes by kind and rejects unknown kinds', () => {
    expect(parseEnvelope(validAction).ok).toBe(true);
    expect(parseEnvelope({ kind: 'event', event: 'game_started', payload: { gameId: 'g' } }).ok).toBe(true);
    expect(
      parseEnvelope({ kind: 'reply', ok: true, correlationId: 'c', result: {} }).ok,
    ).toBe(true);
    expect(parseEnvelope({ kind: 'bogus' }).ok).toBe(false);
  });
});

describe('builders', () => {
  it('round-trip through the parsers', () => {
    const correlationId = createCorrelationId();
    expect(correlationId).toMatch(/[0-9a-f-]{36}/);

    const action = buildActionEnvelope('open_game', { gameId: 'steam/hades' }, correlationId);
    expect(parseActionEnvelope(action).ok).toBe(true);

    const event = buildEventEnvelope('controller_input', { index: 0, action: 'up', phase: 'repeat' });
    expect(parseEventEnvelope(event).ok).toBe(true);

    const okReply = buildSuccessReply(correlationId, 'open_game', { gameId: 'steam/hades' });
    expect(parseActionReply(okReply, 'open_game').ok).toBe(true);

    const errReply = buildErrorReply(correlationId, 'SPAWN_FAILED', 'no binary');
    expect(parseReplyEnvelope(errReply).ok).toBe(true);
  });

  it('throw on invalid builder input (programming errors fail fast)', () => {
    expect(() => buildActionEnvelope('open_game', {} as never, 'c')).toThrow();
    expect(() => buildEventEnvelope('controller_input', { index: 0, action: 'nope' } as never)).toThrow();
    expect(() => buildSuccessReply('c', 'open_game', {} as never)).toThrow();
    expect(() => buildActionEnvelope('open_game', { gameId: 'g' }, '')).toThrow();
  });

  it('exposes exactly the contract action and event names', () => {
    expect([...ACTION_NAMES]).toEqual(['list_games', 'open_game', 'close_game', 'shutdown']);
    expect([...EVENT_NAMES]).toEqual([
      'game_started',
      'game_closed',
      'game_open_failed',
      'game_menu_requested',
      'controller_connected',
      'controller_disconnected',
      'controller_input',
    ]);
  });
});
