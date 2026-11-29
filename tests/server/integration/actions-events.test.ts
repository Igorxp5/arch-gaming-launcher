/**
 * S07 — full action/event matrix through a real WebSocket against
 * `bootstrap()` with fake adapters only.
 *
 * Every contract action gets its success path AND every error path, with the
 * exact wire code and the exact event sequence asserted. All names match
 * `docs/PROTOCOL.md` (which `tests/contracts/protocol-doc.test.ts` keeps in
 * sync with `src/contracts`).
 */
import { afterEach, describe, expect, it } from 'vitest';

import { cleanupSuite, startHarness, sleep, type HarnessClient } from './harness';

afterEach(async () => {
  await cleanupSuite();
});

describe('list_games', () => {
  it('answers with the sanitized catalog and runningGameId null', async () => {
    const harness = await startHarness();
    const client = await harness.connect();

    const reply = await client.call('list_games', {});
    expect(reply).toMatchObject({ kind: 'reply', ok: true });
    if (reply.ok) {
      const result = reply.result as { platforms: Array<{ id: string }>; runningGameId: string | null };
      expect(result.runningGameId).toBeNull();
      expect(result.platforms.map((platform) => platform.id)).toEqual(['steam', 'gog', 'ps2']);
    }
    // list_games never broadcasts anything.
    expect(client.events()).toEqual([]);
  });
});

describe('open_game — success', () => {
  it('replies with the ack and emits game_started, then game_closed exactly once', async () => {
    const harness = await startHarness();
    const client = await harness.connect();

    const reply = await client.call('open_game', { gameId: 'steam/hades' });
    expect(reply).toMatchObject({ kind: 'reply', ok: true });
    if (reply.ok) {
      expect(reply.result).toEqual({ gameId: 'steam/hades' });
    }

    harness.runner.exitLatest({ exitCode: 0, signal: null });
    const events = await client.eventsUntil(2);
    expect(events).toHaveLength(2);
    expect(events[0]).toEqual({ event: 'game_started', payload: { gameId: 'steam/hades' } });
    expect(events[1]).toMatchObject({
      event: 'game_closed',
      payload: { gameId: 'steam/hades', exitCode: 0, signal: null },
    });
    expect((events[1]!.payload as { durationMs: unknown }).durationMs).toBeTypeOf('number');

    // Exactly once: nothing further arrives.
    await sleep(60);
    expect(client.events()).toHaveLength(2);

    // Launch data never crossed the wire.
    const wire = JSON.stringify(client.envelopes());
    expect(wire).not.toContain('rungameid');
    expect(wire).not.toContain('steam://');
    expect(wire).not.toContain('command');
  });

  it('emits game_started BEFORE the reply reaches the client', async () => {
    const harness = await startHarness();
    const client = await harness.connect();

    await client.fire('open_game', { gameId: 'steam/hades' }).reply;
    const log = client.envelopes();
    expect(log[0]).toMatchObject({ kind: 'event', event: 'game_started' });
    expect(log[1]).toMatchObject({ kind: 'reply', ok: true });
  });
});

describe('open_game — error paths', () => {
  it('unknown game id → GAME_NOT_FOUND, no events at all', async () => {
    const harness = await startHarness();
    const client = await harness.connect();

    const reply = await client.call('open_game', { gameId: 'steam/does-not-exist' });
    expect(reply).toMatchObject({
      kind: 'reply',
      ok: false,
      error: { code: 'GAME_NOT_FOUND' },
    });
    if (!reply.ok) {
      expect(reply.error.message).toContain('steam/does-not-exist');
    }
    expect(harness.runner.launches).toHaveLength(0);
    await sleep(60);
    expect(client.events()).toEqual([]);
  });

  it('second game while one runs → GAME_ALREADY_RUNNING; slot frees after exit', async () => {
    const harness = await startHarness();
    const client = await harness.connect();

    expect((await client.call('open_game', { gameId: 'steam/hades' })).ok).toBe(true);
    await client.nextEvent(); // game_started

    const blocked = await client.call('open_game', { gameId: 'gog/witcher-3' });
    expect(blocked).toMatchObject({ ok: false, error: { code: 'GAME_ALREADY_RUNNING' } });

    expect(harness.runner.sessionCount).toBe(1);
    expect(client.events()).toEqual([{ event: 'game_started', payload: { gameId: 'steam/hades' } }]);

    harness.runner.exitLatest({ exitCode: null, signal: 'SIGKILL' });
    await client.nextEvent(); // game_closed

    const after = await client.call('open_game', { gameId: 'gog/witcher-3' });
    expect(after).toMatchObject({ ok: true });
    if (after.ok) {
      expect(after.result).toEqual({ gameId: 'gog/witcher-3' });
    }
  });

  it('spawn failure → SPAWN_FAILED reply + game_open_failed event, no details leak', async () => {
    const harness = await startHarness();
    const client = await harness.connect();
    harness.runner.failNextWith = 'ENOENT';
    harness.runner.failMessage = 'spawn /home/player/secret-launcher --token=s3cr3t failed';

    const reply = await client.call('open_game', { gameId: 'steam/hades' });
    expect(reply).toMatchObject({
      kind: 'reply',
      ok: false,
      error: { code: 'SPAWN_FAILED' },
    });
    if (!reply.ok) {
      expect(reply.error.message).toBe("Failed to start game 'steam/hades'");
      expect(reply.error.message).not.toContain('s3cr3t');
      expect(reply.error.message).not.toContain('/home');
    }

    // The event precedes the reply on the wire and carries the same failure.
    const events = await client.eventsUntil(1);
    expect(events[0]).toEqual({
      event: 'game_open_failed',
      payload: { gameId: 'steam/hades', code: 'SPAWN_FAILED', message: "Failed to start game 'steam/hades'" },
    });
    const log = client.envelopes();
    expect(log[0]).toMatchObject({ kind: 'event', event: 'game_open_failed' });
    expect(log[1]).toMatchObject({ kind: 'reply', ok: false });

    // The slot was released: the next open succeeds (started + closed flow).
    expect((await client.call('open_game', { gameId: 'steam/hades' })).ok).toBe(true);
    await client.nextEvent(); // game_started
  });

  it('bad open_game payloads → INVALID_PAYLOAD, handler untouched', async () => {
    const harness = await startHarness();
    const client = await harness.connect();

    const badPayloads: unknown[] = [
      {}, // missing gameId
      { gameId: '' }, // empty
      { gameId: 42 }, // wrong type
      { gameId: 'steam/hades', extra: true }, // strict: unknown key
      'steam/hades', // not an object
    ];
    for (const payload of badPayloads) {
      const reply = await client.callRaw('open_game', payload);
      expect(reply, `payload ${JSON.stringify(payload)}`).toMatchObject({
        ok: false,
        error: { code: 'INVALID_PAYLOAD' },
      });
    }
    // Replies matched by correlationId must be the only ones on the wire.
    expect(client.strays()).toEqual([]);
    expect(harness.runner.launches).toHaveLength(0);
  });
});

describe('shutdown', () => {
  it('confirm:true → ok ack; power-off runs only when the scheduled task runs, once', async () => {
    const harness = await startHarness();
    const client = await harness.connect();

    const reply = await client.call('shutdown', { confirm: true });
    expect(reply).toMatchObject({ kind: 'reply', ok: true });
    if (reply.ok) {
      expect(reply.result).toEqual({});
    }

    // Scheduled, not executed: the reply goes out before any power-off.
    expect(harness.powerTasks).toHaveLength(1);
    expect(harness.executor.calls).toBe(0);

    harness.powerTasks[0]!();
    await sleep(20);
    expect(harness.executor.calls).toBe(1);

    // Duplicate requests are acknowledged but never schedule twice.
    const second = await client.call('shutdown', { confirm: true });
    expect(second.ok).toBe(true);
    expect(harness.powerTasks).toHaveLength(1);

    // No contract events belong to shutdown.
    expect(client.events()).toEqual([]);
  });

  it('missing or falsy confirm → INVALID_PAYLOAD and nothing is scheduled', async () => {
    const harness = await startHarness();
    const client = await harness.connect();

    for (const payload of [{}, { confirm: false }, { confirm: 'yes' }, null, 'confirm']) {
      const reply = await client.callRaw('shutdown', payload);
      expect(reply, `payload ${JSON.stringify(payload)}`).toMatchObject({
        ok: false,
        error: { code: 'INVALID_PAYLOAD' },
      });
    }
    expect(harness.powerTasks).toHaveLength(0);
    expect(harness.executor.calls).toBe(0);
    expect(client.strays()).toEqual([]);
  });
});

describe('UNKNOWN_ACTION', () => {
  it('answers unknown action names with UNKNOWN_ACTION and keeps the connection', async () => {
    const harness = await startHarness();
    const client = await harness.connect();

    for (const action of ['launch_game', 'OPEN_GAME', '', 'power_off']) {
      client.sendActionRaw({ kind: 'action', action, payload: {}, correlationId: `ua-${action}` });
      const reply = await client.awaitReply(`ua-${action}`);
      expect(reply, `action '${action}'`).toMatchObject({
        kind: 'reply',
        ok: false,
        correlationId: `ua-${action}`,
        error: { code: 'UNKNOWN_ACTION' },
      });
    }

    // Connection survived the whole battery.
    expect(client.isOpen).toBe(true);
    expect((await client.call('list_games', {})).ok).toBe(true);
  });
});

describe('INVALID_PAYLOAD — envelope variants', () => {
  /** Envelopes that ARE answerable: correlationId present, shape/payload wrong. */
  it('bad envelope shape → INVALID_PAYLOAD with the correlationId echoed', async () => {
    const harness = await startHarness();
    const client = await harness.connect();

    const badEnvelopes: Array<Record<string, unknown>> = [
      { kind: 'event', action: 'list_games', payload: {}, correlationId: 'bad-kind' },
      { kind: 'reply', ok: true, correlationId: 'bad-kind-2', result: {} },
      { kind: 'bogus', payload: {}, correlationId: 'bad-kind-3' },
      { kind: 'action', action: 'list_games', correlationId: 'missing-payload' },
      { kind: 'action', action: 'list_games', payload: {}, extra: 1, correlationId: 'extra-field' },
      { kind: 'action', action: 'shutdown', payload: { confirm: true, extra: 2 }, correlationId: 'extra-payload' },
    ];
    for (const envelope of badEnvelopes) {
      client.sendActionRaw(envelope);
      const reply = await client.awaitReply(envelope['correlationId'] as string);
      expect(reply, JSON.stringify(envelope)).toMatchObject({
        kind: 'reply',
        ok: false,
        correlationId: envelope['correlationId'],
        error: { code: 'INVALID_PAYLOAD' },
      });
    }
    expect(client.strays()).toEqual([]);
  });

  it('missing or empty correlationId → dropped silently (nothing to correlate)', async () => {
    const harness = await startHarness();
    const client = await harness.connect();

    const unanswerable: unknown[] = [
      { kind: 'action', action: 'list_games', payload: {} }, // no correlationId
      { kind: 'action', action: 'list_games', payload: {}, correlationId: '' }, // empty
      { kind: 'action', action: 'list_games', payload: {}, correlationId: 7 }, // wrong type
      { kind: 'event', event: 'game_started', payload: { gameId: 'steam/hades' } }, // client cannot send events
      'plain text',
      '',
      '   ',
      '{"kind":"action",',
      '[1,2,3]',
      'null',
      '42',
      '"a string"',
    ];
    for (const message of unanswerable) {
      client.sendRaw(typeof message === 'string' ? message : JSON.stringify(message));
    }
    await sleep(100);

    // Exactly one reply may arrive: the probe below. Nothing else.
    expect(client.strays()).toEqual([]);
    const probe = await client.call('list_games', {});
    expect(probe.ok).toBe(true);
    await sleep(100);
    expect(client.strays()).toEqual([]);
    expect(client.isOpen).toBe(true);
  });
});
