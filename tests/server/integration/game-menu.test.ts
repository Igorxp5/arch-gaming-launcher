/**
 * S8 — the in-game quit path over a real WebSocket: the Menu button (js 8)
 * becomes `game_menu_requested` while a game runs, and `close_game` terminates
 * it. Everything runs through `bootstrap()` with fake adapters only.
 */
import { afterEach, describe, expect, it } from 'vitest';

import { cleanupSuite, sleep, startHarness, waitUntil, type HarnessClient } from './harness';

afterEach(async () => {
  await cleanupSuite();
});

/** Only the menu events the client received, in arrival order. */
function menuEvents(client: HarnessClient): unknown[] {
  return client.events().filter((entry) => entry.event === 'game_menu_requested');
}

/** Boot a client with one connected pad and one running fake game. */
async function withRunningGame(gameId = 'steam/hades') {
  const harness = await startHarness();
  const client = await harness.connect();
  harness.source.connect('vpad Slot 1', 0);
  await waitUntil(() => client.events().some((e) => e.event === 'controller_connected'), 2000, 'controller_connected');

  const reply = await client.call('open_game', { gameId });
  expect(reply.ok).toBe(true);
  await waitUntil(() => client.events().some((e) => e.event === 'game_started'), 2000, 'game_started');
  return { harness, client };
}

describe('game_menu_requested', () => {
  it('broadcasts exactly one event per Menu press while a game runs', async () => {
    const { harness, client } = await withRunningGame();

    harness.source.button(0, 8, 1);
    await waitUntil(() => menuEvents(client).length === 1, 2000, 'game_menu_requested');
    expect(menuEvents(client)).toEqual([{ event: 'game_menu_requested', payload: { gameId: 'steam/hades' } }]);

    // Held Menu: hardware auto-repeat and the service's throttled `repeat`
    // phases must not open a second dialog.
    harness.source.button(0, 8, 1);
    await sleep(450); // > repeatIntervalMs (350ms)
    harness.source.button(0, 8, 0);
    await sleep(60);
    expect(menuEvents(client)).toHaveLength(1);

    // Every broadcast is a valid contract payload.
    const wire = JSON.stringify(client.envelopes());
    expect(wire).not.toContain('command');
  });

  it('emits nothing when no game runs, and works again once one starts', async () => {
    const harness = await startHarness();
    const client = await harness.connect();
    harness.source.connect('vpad Slot 1', 0);
    await waitUntil(() => client.events().some((e) => e.event === 'controller_connected'), 2000, 'controller_connected');

    harness.source.button(0, 8, 1);
    harness.source.button(0, 8, 0);
    await sleep(80);
    expect(menuEvents(client)).toEqual([]);

    await client.call('open_game', { gameId: 'gog/witcher-3' });
    await waitUntil(() => client.events().some((e) => e.event === 'game_started'), 2000, 'game_started');

    harness.source.button(0, 8, 1);
    await waitUntil(() => menuEvents(client).length === 1, 2000, 'game_menu_requested');
    expect(menuEvents(client)[0]).toEqual({
      event: 'game_menu_requested',
      payload: { gameId: 'gog/witcher-3' },
    });
  });

  it('stops broadcasting after the game closed', async () => {
    const { harness, client } = await withRunningGame();

    harness.runner.exitLatest({ exitCode: 0, signal: null });
    await waitUntil(() => client.events().some((e) => e.event === 'game_closed'), 2000, 'game_closed');

    harness.source.button(0, 8, 1);
    await sleep(80);
    expect(menuEvents(client)).toEqual([]);
  });
});

describe('close_game over the wire', () => {
  it('acknowledges, terminates the game and emits game_closed exactly once', async () => {
    const { client } = await withRunningGame();

    const reply = await client.call('close_game', { confirm: true });
    expect(reply).toMatchObject({ kind: 'reply', ok: true });
    if (reply.ok) {
      expect(reply.result).toEqual({ gameId: 'steam/hades' });
    }

    await waitUntil(() => client.events().some((e) => e.event === 'game_closed'), 2000, 'game_closed');
    await sleep(80);
    expect(client.events().filter((e) => e.event === 'game_closed')).toHaveLength(1);

    const list = await client.call('list_games', {});
    expect(list.ok && list.result).toMatchObject({ runningGameId: null });
  });

  it('answers GAME_NOT_RUNNING when nothing runs', async () => {
    const harness = await startHarness();
    const client = await harness.connect();

    const reply = await client.call('close_game', { confirm: true });
    expect(reply).toMatchObject({ ok: false, error: { code: 'GAME_NOT_RUNNING' } });
    expect(client.events()).toEqual([]);
  });

  it('rejects an unconfirmed close_game with INVALID_PAYLOAD', async () => {
    const { client } = await withRunningGame();

    const reply = await client.callRaw('close_game', {});
    expect(reply).toMatchObject({ ok: false, error: { code: 'INVALID_PAYLOAD' } });

    // The game is untouched and can still be closed properly.
    const closed = await client.call('close_game', { confirm: true });
    expect(closed.ok).toBe(true);
    await waitUntil(() => client.events().some((e) => e.event === 'game_closed'), 2000, 'game_closed');
  });
});
