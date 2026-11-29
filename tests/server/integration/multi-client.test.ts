/**
 * S07 — multiple concurrent clients.
 *
 * Every client receives every broadcast, in the same order; a slow client
 * (socket paused) and a vanished client never stall or break the others.
 */
import { afterEach, describe, expect, it } from 'vitest';

import { cleanupSuite, sleep, startHarness, waitUntil } from './harness';

afterEach(async () => {
  await cleanupSuite();
});

describe('broadcast fan-out to concurrent clients', () => {
  it('every client receives every event, in the same order', async () => {
    const harness = await startHarness();
    const clients = await Promise.all([harness.connect(), harness.connect(), harness.connect(), harness.connect()]);

    // A realistic mixed stream: controller traffic around a game session.
    harness.source.connect('vpad Slot 0', 0);
    harness.source.button(0, 0, 1); // A pressed → ok/press
    harness.source.button(0, 0, 0); // A released → ok/release

    const opened = await clients[0]!.call('open_game', { gameId: 'ps2/final-fantasy-x' });
    expect(opened.ok).toBe(true);

    harness.source.disconnect(0);
    harness.runner.exitLatest({ exitCode: 0, signal: null });

    const expected = [
      { event: 'controller_connected', payload: { device: { index: 0, name: 'vpad Slot 0' } } },
      { event: 'controller_input', payload: { index: 0, action: 'ok', phase: 'press' } },
      { event: 'controller_input', payload: { index: 0, action: 'ok', phase: 'release' } },
      { event: 'game_started', payload: { gameId: 'ps2/final-fantasy-x' } },
      { event: 'controller_disconnected', payload: { index: 0 } },
      {
        event: 'game_closed',
        payload: {
          gameId: 'ps2/final-fantasy-x',
          exitCode: 0,
          signal: null,
          durationMs: expect.any(Number),
        },
      },
    ];

    for (const client of clients) {
      const events = await client.eventsUntil(expected.length);
      // Exact sequence per client, payload-for-payload.
      expect(events).toEqual(expected);
    }

    // A reply to one client is never delivered to another.
    for (const client of clients.slice(1)) {
      expect(client.strays()).toEqual([]);
    }
  });

  it('a slow (paused) client does not stall the others', async () => {
    const harness = await startHarness();
    const fast1 = await harness.connect();
    const slow = await harness.connect();
    const fast2 = await harness.connect();

    slow.pauseSocket();

    // 20 events while `slow` is not reading at all.
    harness.source.connect('vpad', 1);
    for (let press = 0; press < 9; press += 1) {
      harness.source.button(1, 0, 1);
      harness.source.button(1, 0, 0);
    }
    harness.source.disconnect(1);

    // The fast clients get everything immediately, in order.
    const fastEvents = await fast1.eventsUntil(20, 3000);
    const fast2Events = await fast2.eventsUntil(20, 3000);
    expect(fast1.events()).toHaveLength(20);
    expect(fast2Events.map((event) => event.event)).toEqual(fastEvents.map((event) => event.event));
    expect(fastEvents.map((event) => event.event)).toEqual([
      'controller_connected',
      ...Array.from({ length: 9 }, () => ['controller_input', 'controller_input']).flat(),
      'controller_disconnected',
    ]);

    // The paused client received nothing yet (its socket is not reading).
    expect(slow.events()).toHaveLength(0);

    // Resume: the slow client gets the full backlog, same order, nothing lost.
    slow.resumeSocket();
    const lateEvents = await slow.eventsUntil(20, 3000);
    expect(lateEvents.map((event) => event.event)).toEqual(fastEvents.map((event) => event.event));
  });

  it('a disconnected client is dropped without affecting the stream', async () => {
    const harness = await startHarness();
    const first = await harness.connect();
    const doomed = await harness.connect();
    const second = await harness.connect();

    expect((await first.call('open_game', { gameId: 'steam/hades' })).ok).toBe(true);
    await Promise.all([first.nextEvent(), doomed.nextEvent(), second.nextEvent()]);

    doomed.terminate();
    await sleep(80);

    // Subsequent events and actions keep flowing to everyone else.
    harness.runner.exitLatest({ exitCode: 0, signal: null });
    const closed = await first.nextEvent();
    expect(closed.event).toBe('game_closed');
    expect((await second.nextEvent()).event).toBe('game_closed');

    expect((await second.call('list_games', {})).ok).toBe(true);
    harness.source.connect('vpad', 2);
    expect((await first.nextEvent()).event).toBe('controller_connected');
    await waitUntil(() => doomed.raw.readyState === 3, 1000, 'doomed socket to be gone');
  });
});
