/**
 * S8 game-menu watcher tests: a Menu press becomes `game_menu_requested`
 * exactly once, only while a game runs. Real EventBus, no OS access.
 */
import { describe, expect, it, vi } from 'vitest';

import { EventBus } from '../../src/server/bus';
import {
  eventPayloadSchemas,
  type ControllerInputPayload,
  type EventName,
} from '../../src/contracts/events';
import { createGameMenuWatcher, type GameMenuWatcher } from '../../src/server/services/game-menu';
import type { Logger } from '../../src/server/transport/logger';

type BusEvent = { event: EventName; payload: unknown };

function makeBus() {
  const bus = new EventBus();
  const events: BusEvent[] = [];
  // The watcher's own trigger is recorded too; assertions look at what the
  // watcher ADDED to the bus, so `controller_input` is filtered out.
  bus.onAny((event, payload) => {
    if (event !== 'controller_input') events.push({ event, payload });
  });
  return { bus, events };
}

function makeLogger(): Logger {
  return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

function press(bus: EventBus, overrides: Partial<ControllerInputPayload> = {}): void {
  const payload: ControllerInputPayload = { index: 0, action: 'menu', phase: 'press', ...overrides };
  bus.emit('controller_input', payload);
}

function setup(runningGameId: string | null = 'steam/hades') {
  const { bus, events } = makeBus();
  let current: string | null = runningGameId;
  const accessor = vi.fn(() => current);
  const logger = makeLogger();
  const watcher: GameMenuWatcher = createGameMenuWatcher({ bus, runningGameId: accessor, logger });
  return { bus, events, watcher, accessor, setRunning: (gameId: string | null) => (current = gameId) };
}

describe('createGameMenuWatcher', () => {
  it('emits game_menu_requested once per Menu press while a game runs', () => {
    const h = setup();

    press(h.bus);

    expect(h.events).toEqual([{ event: 'game_menu_requested', payload: { gameId: 'steam/hades' } }]);
    expect(h.accessor).toHaveBeenCalledTimes(1);
  });

  it('ignores repeat and release phases', () => {
    const h = setup();

    press(h.bus, { phase: 'repeat' });
    press(h.bus, { phase: 'release' });

    expect(h.events).toEqual([]);
    expect(h.accessor).not.toHaveBeenCalled();
  });

  it('ignores every other semantic action', () => {
    const h = setup();

    for (const action of ['ok', 'back', 'up', 'down', 'left', 'right', 'power'] as const) {
      press(h.bus, { action });
    }

    expect(h.events).toEqual([]);
  });

  it('ignores a Menu press when no game runs, and reacts once one starts', () => {
    const h = setup(null);

    press(h.bus);
    expect(h.events).toEqual([]);

    h.setRunning('ps2/gow2');
    press(h.bus);
    expect(h.events).toEqual([{ event: 'game_menu_requested', payload: { gameId: 'ps2/gow2' } }]);
  });

  it('reads the running game lazily, so a closed game emits nothing', () => {
    const h = setup('steam/hades');

    h.setRunning(null);
    press(h.bus);

    expect(h.events).toEqual([]);
  });

  it('reports each press separately (the UI owns the dialog, not the watcher)', () => {
    const h = setup();

    press(h.bus);
    press(h.bus);

    expect(h.events).toHaveLength(2);
    expect(h.events.every((entry) => entry.event === 'game_menu_requested')).toBe(true);
  });

  it('stop() detaches the listener and is idempotent', () => {
    const h = setup();

    h.watcher.stop();
    h.watcher.stop();
    press(h.bus);

    expect(h.events).toEqual([]);
    expect(h.accessor).not.toHaveBeenCalled();
  });

  it('rejects missing collaborators instead of failing later', () => {
    const { bus } = makeBus();
    expect(() => createGameMenuWatcher({ bus: undefined as never, runningGameId: () => null })).toThrow(TypeError);
    expect(() => createGameMenuWatcher({ bus, runningGameId: undefined as never })).toThrow(TypeError);
  });

  it('every emitted payload validates as the contract payload', () => {
    const h = setup('steam/hades');
    press(h.bus);
    const entry = h.events[0]!;
    expect(eventPayloadSchemas[entry.event].safeParse(entry.payload).success).toBe(true);
  });
});
