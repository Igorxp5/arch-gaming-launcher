/**
 * S07 — event ordering.
 *
 * `game_started` strictly precedes `game_closed` for a session, whatever
 * makes the game end (immediate natural exit or `stop()`), and controller
 * connect → input → disconnect arrive in causal order.
 */
import { afterEach, describe, expect, it } from 'vitest';

import { cleanupSuite, sleep, startHarness } from './harness';

afterEach(async () => {
  await cleanupSuite();
});

describe('game session ordering', () => {
  it('game_started strictly precedes game_closed even when the process exits immediately', async () => {
    const harness = await startHarness();
    const client = await harness.connect();
    harness.runner.exitImmediately = true;

    // The fake process exits via microtask right after spawn: `game_closed`
    // could in principle overtake the ack — the service must forbid that.
    const reply = await client.call('open_game', { gameId: 'steam/hades' });
    expect(reply.ok).toBe(true);

    const events = await client.eventsUntil(2);
    expect(events[0]).toEqual({ event: 'game_started', payload: { gameId: 'steam/hades' } });
    expect(events[1]).toMatchObject({
      event: 'game_closed',
      payload: { gameId: 'steam/hades', exitCode: 0, signal: null },
    });

    // Wire order: both events precede the reply (handler emits before returning).
    const kinds = client.envelopes().map((envelope) => (envelope.kind === 'event' ? envelope.event : envelope.kind));
    expect(kinds).toEqual(['game_started', 'game_closed', 'reply']);

    await sleep(80);
    expect(client.events()).toHaveLength(2); // exactly-once game_closed
  });

  it('stop() closes the running game with game_closed after game_started', async () => {
    const harness = await startHarness();
    const client = await harness.connect();

    expect((await client.call('open_game', { gameId: 'ps2/final-fantasy-x' })).ok).toBe(true);
    expect((await client.nextEvent()).event).toBe('game_started');

    await harness.handle.stop();

    const closed = await client.nextEvent();
    expect(closed).toMatchObject({
      event: 'game_closed',
      payload: { gameId: 'ps2/final-fantasy-x', signal: 'SIGTERM' },
    });
    expect(client.events().map((event) => event.event)).toEqual(['game_started', 'game_closed']);
  });

  it('sequential sessions keep strict started/closed pairing', async () => {
    const harness = await startHarness();
    const client = await harness.connect();

    for (const gameId of ['steam/hades', 'gog/witcher-3', 'steam/hollow-knight']) {
      expect((await client.call('open_game', { gameId })).ok).toBe(true);
      expect((await client.nextEvent()).event).toBe('game_started');
      harness.runner.exitLatest({ exitCode: 0, signal: null });
      const closed = await client.nextEvent();
      expect(closed).toMatchObject({ event: 'game_closed', payload: { gameId } });
    }
    expect(client.events().map((event) => event.event)).toEqual([
      'game_started',
      'game_closed',
      'game_started',
      'game_closed',
      'game_started',
      'game_closed',
    ]);
  });
});

describe('controller ordering', () => {
  it('connect → press → repeat-free release → disconnect arrive in order', async () => {
    const harness = await startHarness();
    const client = await harness.connect();

    harness.source.connect('Logitech Dual Action', 1, { vendor: 0x046d, product: 0xc218 });
    harness.source.button(1, 15, 1); // d-pad right pressed
    harness.source.button(1, 15, 0); // d-pad right released
    harness.source.disconnect(1);

    expect(await client.eventsUntil(4)).toEqual([
      { event: 'controller_connected', payload: { device: { index: 1, name: 'Logitech Dual Action' } } },
      { event: 'controller_input', payload: { index: 1, action: 'right', phase: 'press' } },
      { event: 'controller_input', payload: { index: 1, action: 'right', phase: 'release' } },
      { event: 'controller_disconnected', payload: { index: 1 } },
    ]);
  });

  it('inputs interleaved with game events keep global order on every client', async () => {
    const harness = await startHarness();
    const first = await harness.connect();
    const second = await harness.connect();

    harness.source.connect('vpad', 0);
    harness.source.button(0, 0, 1);
    expect((await first.call('open_game', { gameId: 'steam/hades' })).ok).toBe(true);
    harness.source.button(0, 0, 0);
    harness.source.disconnect(0);
    // Exit last: `game_closed` resolves via microtask, so it must not race a
    // synchronous fake-source call that came right after it.
    harness.runner.exitLatest({ exitCode: 0, signal: null });

    const expected = [
      'controller_connected',
      'controller_input',
      'game_started',
      'controller_input',
      'controller_disconnected',
      'game_closed',
    ];
    expect((await first.eventsUntil(6)).map((event) => event.event)).toEqual(expected);
    expect((await second.eventsUntil(6)).map((event) => event.event)).toEqual(expected);
  });
});
