/**
 * S07 — client reconnect.
 *
 * A client drops abruptly (raw socket destroy, no close handshake) while
 * events keep flowing, a fresh client connects in its place, and the server
 * is healthy throughout. A late client sees its replay of CURRENT controller
 * state (so a controller already connected is not lost on reconnect), plus
 * only SUBSEQUENT events from then on. Transient game state is never replayed.
 */
import { afterEach, describe, expect, it } from 'vitest';

import type { ListGamesResult } from '../../../src/contracts/view-models';
import { cleanupSuite, sleep, startHarness } from './harness';

afterEach(async () => {
  await cleanupSuite();
});

describe('abrupt client drop and reconnect', () => {
  it('keeps broadcasting, replays current controller state to the reconnecting client, stays healthy', async () => {
    const harness = await startHarness();
    const dying = await harness.connect();
    const bystander = await harness.connect();

    expect((await dying.call('open_game', { gameId: 'steam/hades' })).ok).toBe(true);
    expect((await dying.nextEvent()).event).toBe('game_started');
    expect((await bystander.nextEvent()).event).toBe('game_started');

    // Abrupt drop: no WebSocket close handshake, just a dead TCP socket.
    dying.killSocket();
    const closeInfo = await dying.whenClosed();
    expect(closeInfo.code).toBe(1006); // abnormal closure, as seen by the client

    await sleep(100); // let the server reap the dead socket

    // Events keep flowing while `dying` is gone.
    harness.runner.exitLatest({ exitCode: 1, signal: null });
    const closed = await bystander.nextEvent();
    expect(closed.event).toBe('game_closed');
    harness.source.connect('vpad', 2);
    expect((await bystander.nextEvent()).event).toBe('controller_connected');

    // Reconnect as a fresh client: it gets a replay of CURRENT controller state
    // (the pad connected at index 2 while it was away), but NOT the transient
    // game events that happened while it was gone.
    const late = await harness.connect();
    expect(late.events()).toEqual([
      { event: 'controller_connected', payload: { device: { index: 2, name: 'vpad' } } },
    ]);

    // …and only subsequent events from here on.
    harness.source.connect('vpad', 3);
    // The replayed pad (index 2) arrives first, then the live connection.
    expect(await late.nextEvent()).toEqual({
      event: 'controller_connected',
      payload: { device: { index: 2, name: 'vpad' } },
    });
    expect(await late.nextEvent()).toEqual({
      event: 'controller_connected',
      payload: { device: { index: 3, name: 'vpad' } },
    });
    await sleep(80);
    // The replayed pad (index 2) + the newly connected one (index 3), nothing else.
    expect(late.events()).toHaveLength(2);

    // The server is fully healthy for the new client: full action surface.
    const games = await late.call('list_games', {});
    expect(games.ok).toBe(true);
    if (games.ok) {
      expect((games.result as ListGamesResult).runningGameId).toBeNull();
    }
    expect((await late.call('open_game', { gameId: 'gog/witcher-3' })).ok).toBe(true);
    expect((await late.nextEvent())).toMatchObject({
      event: 'game_started',
      payload: { gameId: 'gog/witcher-3' },
    });
  }, 20_000);

  it('a dropped client that comes back quickly still works', async () => {
    const harness = await startHarness();
    const client = await harness.connect();

    expect((await client.call('list_games', {})).ok).toBe(true);
    client.killSocket();
    await client.whenClosed();

    const again = await harness.connect();
    expect((await again.call('list_games', {})).ok).toBe(true);
    expect((await again.call('open_game', { gameId: 'steam/hollow-knight' })).ok).toBe(true);
    expect((await again.nextEvent()).event).toBe('game_started');
    expect(again.isOpen).toBe(true);
  });
});
