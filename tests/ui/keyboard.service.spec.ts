/** KeyboardService — key → semantic action mapping and emission. */
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ControllerAction } from '../../src/contracts';
import {
  KeyboardService,
  semanticActionFor,
} from '../../src/ui/app/core/keyboard.service';

describe('KeyboardService', () => {
  let service: KeyboardService;
  let emitted: Array<{ action: ControllerAction; phase: string }>;
  let unsub: { unsubscribe(): void };

  beforeEach(() => {
    service = TestBed.inject(KeyboardService);
    emitted = [];
    unsub = service.actions$.subscribe((event) => emitted.push(event));
  });

  afterEach(() => {
    unsub.unsubscribe();
  });

  describe('semanticActionFor mapping', () => {
    const cases: Array<[string, ControllerAction]> = [
      ['ArrowLeft', 'left'],
      ['ArrowRight', 'right'],
      ['ArrowUp', 'up'],
      ['ArrowDown', 'down'],
      ['Enter', 'ok'],
      [' ', 'ok'],
      ['Escape', 'back'],
      ['Backspace', 'back'],
      ['p', 'power'],
      ['P', 'power'],
    ];

    it.each(cases)('maps %s to %s', (key, action) => {
      expect(semanticActionFor(key)).toBe(action);
    });

    it('maps unmapped keys to null', () => {
      expect(semanticActionFor('a')).toBeNull();
      expect(semanticActionFor('Tab')).toBeNull();
    });
  });

  it('emits semantic actions on window keydown and prevents default', () => {
    const event = new KeyboardEvent('keydown', { key: 'ArrowRight', cancelable: true });
    window.dispatchEvent(event);

    expect(emitted).toEqual([{ action: 'right', phase: 'press' }]);
    expect(event.defaultPrevented).toBe(true);
  });

  it('ignores unmapped keys', () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'x' }));
    expect(emitted).toEqual([]);
  });

  it('dispatch() injects controller-side phases', () => {
    service.dispatch('ok', 'release');
    service.dispatch('power', 'press');
    expect(emitted).toEqual([
      { action: 'ok', phase: 'release' },
      { action: 'power', phase: 'press' },
    ]);
  });
});
