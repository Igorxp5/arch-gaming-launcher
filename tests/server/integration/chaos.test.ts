/**
 * S07 — chaos and hardening.
 *
 * Garbage in every shape (malformed JSON, empty frames, wrong JSON types,
 * binary frames, unknown envelope fields, oversized payloads) plus rapid-fire
 * duplicate `open_game` bursts: the server never crashes, the offending or
 * dead client is at worst dropped, and every other client is unaffected.
 */
import { randomUUID } from 'node:crypto';

import { afterEach, describe, expect, it } from 'vitest';

import { EventBus } from '../../../src/server/bus';
import { ActionRouter } from '../../../src/server/transport/router';
import { createWsTransport, DEFAULT_MAX_MESSAGE_BYTES } from '../../../src/server/transport/ws-server';
import { cleanupSuite, sleep, startHarness } from './harness';

afterEach(async () => {
  await cleanupSuite();
});

const GARBAGE_FRAMES: string[] = [
  'not json at all',
  '', // empty frame
  '   ', // whitespace only
  '{"kind":"action",', // truncated JSON
  '{"kind":"action","action":"list_games"', // truncated, no closing braces
  'null',
  '42',
  '4.5',
  'true',
  '"a plain string"',
  '[]',
  '[1,2,3]',
  '[{"kind":"action","action":"list_games","payload":{},"correlationId":"x"}]',
  '{}', // object without kind
  '{"kind":42}', // wrong kind type
  '{"kind":"action"}', // no action, no payload, no correlationId
  '{"kind":"action","action":"list_games","payload":{},"correlationId":"no-reply-shape-check","extra":"smuggled"}', // unknown envelope field
];

describe('garbage input never hurts the server', () => {
  it('survives a battery of malformed frames and keeps serving the same connection', async () => {
    const harness = await startHarness();
    const attacker = await harness.connect();
    const bystander = await harness.connect();

    for (const frame of GARBAGE_FRAMES) {
      attacker.sendRaw(frame);
    }
    // Binary frames, including invalid UTF-8 and random bytes.
    attacker.sendBinary(new Uint8Array([0xff, 0xfe, 0x00, 0x01, 0x80, 0xc3]));
    attacker.sendBinary(Buffer.from('{"kind":"action"}', 'utf8')); // valid JSON, sent BINARY
    await sleep(120);

    // The only answerable garbage was the strict-envelope violation: it must
    // have produced exactly one INVALID_PAYLOAD reply, and nothing else may
    // have produced ANY reply.
    const strays = attacker.strays();
    expect(strays).toHaveLength(1);
    expect(strays[0]).toMatchObject({
      ok: false,
      correlationId: 'no-reply-shape-check',
      error: { code: 'INVALID_PAYLOAD' },
    });

    // Both clients still fully functional, events still broadcast.
    expect(attacker.isOpen).toBe(true);
    expect((await attacker.call('list_games', {})).ok).toBe(true);
    expect((await bystander.call('list_games', {})).ok).toBe(true);
    harness.source.connect('vpad', 0);
    expect((await bystander.nextEvent()).event).toBe('controller_connected');
    expect((await attacker.eventsUntil(1)).map((event) => event.event)).toEqual(['controller_connected']);
  });

  it('unknown fields inside otherwise valid envelopes are strict-rejected', async () => {
    const harness = await startHarness();
    const client = await harness.connect();

    const cases: Array<Record<string, unknown>> = [
      { kind: 'action', action: 'list_games', payload: {}, extra: 1, correlationId: 'env-extra' },
      { kind: 'action', action: 'list_games', payload: { nope: true }, correlationId: 'payload-extra' },
      { kind: 'action', action: 'shutdown', payload: { confirm: true, admin: 1 }, correlationId: 'confirm-extra' },
    ];
    for (const envelope of cases) {
      client.sendActionRaw(envelope);
      const reply = await client.awaitReply(envelope['correlationId'] as string);
      expect(reply, JSON.stringify(envelope)).toMatchObject({
        ok: false,
        correlationId: envelope['correlationId'],
        error: { code: 'INVALID_PAYLOAD' },
      });
    }
    expect((await client.call('list_games', {})).ok).toBe(true);
  });

  it('oversized frames (default 1 MiB cap) close only the sender; everyone else is unaffected', async () => {
    const harness = await startHarness();
    const attacker = await harness.connect();
    const bystander = await harness.connect();

    // A frame well above the cap: rejected before buffering/parsing.
    attacker.sendRaw(JSON.stringify({ big: 'x'.repeat(DEFAULT_MAX_MESSAGE_BYTES * 2) }));
    const closed = await attacker.whenClosed();
    expect(closed.code).toBe(1009); // WebSocket "Message Too Big"

    await sleep(80);
    expect((await bystander.call('list_games', {})).ok).toBe(true);
    expect((await bystander.call('open_game', { gameId: 'steam/hades' })).ok).toBe(true);
    expect((await bystander.nextEvent()).event).toBe('game_started');
    harness.runner.exitLatest({ exitCode: 0, signal: null });
    expect((await bystander.nextEvent()).event).toBe('game_closed');
  });

  it('a second oversized burst from a re-created attacker still cannot hurt the server', async () => {
    const harness = await startHarness();
    const bystander = await harness.connect();

    for (let attempt = 0; attempt < 3; attempt += 1) {
      const attacker = await harness.connect();
      attacker.sendRaw('x'.repeat(DEFAULT_MAX_MESSAGE_BYTES + 1024));
      expect((await attacker.whenClosed()).code).toBe(1009);
    }

    expect((await bystander.call('list_games', {})).ok).toBe(true);
    harness.source.connect('vpad', 9);
    expect((await bystander.nextEvent()).event).toBe('controller_connected');
  });
});

describe('rapid-fire duplicate open_game bursts', () => {
  it('exactly one game starts when five opens race on one connection', async () => {
    const harness = await startHarness();
    const client = await harness.connect();

    const burst = Array.from({ length: 5 }, () => client.fire('open_game', { gameId: 'steam/hades' }));
    const replies = await Promise.all(burst.map((call) => call.reply));

    const successes = replies.filter((reply) => reply.ok);
    expect(successes).toHaveLength(1);
    expect(replies.filter((reply) => !reply.ok && reply.error.code === 'GAME_ALREADY_RUNNING')).toHaveLength(4);

    // Exactly one process ever reached the runner, exactly one event pair.
    expect(harness.runner.sessionCount).toBe(1);
    const events = await client.eventsUntil(1);
    expect(events[0]).toEqual({ event: 'game_started', payload: { gameId: 'steam/hades' } });
    await sleep(80);
    expect(client.events()).toHaveLength(1);
  });

  it('exactly one game starts when two clients burst the same game at once', async () => {
    const harness = await startHarness();
    const first = await harness.connect();
    const second = await harness.connect();

    const burst = [
      ...Array.from({ length: 3 }, () => first.fire('open_game', { gameId: 'gog/witcher-3' })),
      ...Array.from({ length: 3 }, () => second.fire('open_game', { gameId: 'gog/witcher-3' })),
    ];
    const replies = await Promise.all(burst.map((call) => call.reply));

    expect(replies.filter((reply) => reply.ok)).toHaveLength(1);
    expect(replies.filter((reply) => !reply.ok && reply.error.code === 'GAME_ALREADY_RUNNING')).toHaveLength(5);
    expect(harness.runner.sessionCount).toBe(1);

    // Both clients see exactly one game_started (broadcast).
    expect((await first.eventsUntil(1))[0]).toMatchObject({ event: 'game_started' });
    expect((await second.eventsUntil(1))[0]).toMatchObject({ event: 'game_started' });
    await sleep(80);
    expect(first.events()).toHaveLength(1);
    expect(second.events()).toHaveLength(1);
  });

  it('chaos interleaved with a burst: garbage, events and replies all stay consistent', async () => {
    const harness = await startHarness();
    const noisy = await harness.connect();
    const clean = await harness.connect();

    // Spam garbage while racing an open burst on the same connection.
    for (const frame of GARBAGE_FRAMES.slice(0, 8)) {
      noisy.sendRaw(frame);
    }
    const burst = Array.from({ length: 4 }, () => noisy.fire('open_game', { gameId: 'steam/hollow-knight' }));
    const replies = await Promise.all(burst.map((call) => call.reply));
    // Emit the controller event only AFTER the game started, so the expected
    // broadcast order at `clean` is deterministic.
    harness.source.connect('vpad', 4);

    expect(replies.filter((reply) => reply.ok)).toHaveLength(1);
    expect(harness.runner.sessionCount).toBe(1);

    expect((await clean.nextEvent()).event).toBe('game_started');
    expect((await clean.nextEvent()).event).toBe('controller_connected');
    expect((await clean.call('list_games', {})).ok).toBe(true);

    noisy.sendBinary(new Uint8Array([0xde, 0xad, 0xbe, 0xef]));
    expect(noisy.isOpen).toBe(true);
    expect((await noisy.call('list_games', {})).ok).toBe(true);
  });
});

describe('transport unit-level hardening (no full stack)', () => {
  it('maxMessageBytes: 0 disables the cap for exotic deployments', async () => {
    const router = new ActionRouter();
    router.register('list_games', () => ({ platforms: [], runningGameId: null }));
    const transport = createWsTransport({
      port: 0,
      router,
      bus: new EventBus(),
      maxMessageBytes: 0,
      logger: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
    });
    const port = await transport.start();
    try {
      // The same client keeps working after a >1 MiB frame: not capped.
      const { HarnessClient } = await import('./harness');
      const client = new HarnessClient(port);
      await client.opened;
      client.sendRaw(`"${'x'.repeat(DEFAULT_MAX_MESSAGE_BYTES + 4096)}"`); // huge but valid JSON (a string)
      const probe = randomUUID();
      client.sendRaw(JSON.stringify({ kind: 'action', action: 'list_games', payload: {}, correlationId: probe }));
      const reply = await client.awaitReply(probe);
      expect(reply.ok).toBe(true);
      client.terminate();
    } finally {
      await transport.close();
    }
  });
});
