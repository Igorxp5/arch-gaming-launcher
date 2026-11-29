/**
 * `LaunchOverlayComponent` — pure presentation of the launching overlay:
 * the enlarged card clone (a focused `GameCardComponent`), the spinner and
 * the `Loading <title>...` text. Visibility itself is store-driven and is
 * covered in the overlay integration spec.
 */
import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import type { GameViewModel } from '../../src/contracts';
import { LaunchOverlayComponent } from '../../src/ui/app/components/launch-overlay.component';
import { makeGame } from './fakes';

describe('LaunchOverlayComponent', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({});
  });

  function create(game: GameViewModel | null = makeGame('steam/hades', 'Hades')) {
    const fixture = TestBed.createComponent(LaunchOverlayComponent);
    fixture.componentRef.setInput('game', game);
    fixture.detectChanges();
    return fixture;
  }

  const root = (fixture: ReturnType<typeof create>): HTMLElement =>
    fixture.nativeElement as HTMLElement;

  it('renders the enlarged card clone of the game, focused', () => {
    const fixture = create();

    expect(root(fixture).querySelector('.overlay')).not.toBeNull();
    const card = root(fixture).querySelector('app-game-card .card');
    expect(card).not.toBeNull();
    expect(card!.classList.contains('focus')).toBe(true); // focus glow on the clone
    expect(card!.textContent).toContain('Hades');
  });

  it('renders the spinner and the reference loading text', () => {
    const fixture = create();

    expect(root(fixture).querySelector('.spin')).not.toBeNull();
    expect(root(fixture).querySelector('.loading-text')?.textContent?.trim()).toBe(
      'Loading Hades...',
    );
  });

  it('still renders backdrop, spinner and a generic text without a game', () => {
    const fixture = create(null);

    expect(root(fixture).querySelector('.overlay')).not.toBeNull();
    expect(root(fixture).querySelector('.spin')).not.toBeNull();
    expect(root(fixture).querySelector('app-game-card')).toBeNull();
    expect(root(fixture).querySelector('.loading-text')?.textContent?.trim()).toBe('Loading...');
  });
});
