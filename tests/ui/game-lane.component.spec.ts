/**
 * `GameLaneComponent` — one platform lane: title, cards in platform order,
 * per-card focus from `focusedGameIndex`, running badge forwarding and the
 * re-emitted focus/select intents.
 */
import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GameLaneComponent } from '../../src/ui/app/components/game-lane.component';
import type { PlatformViewModel } from '../../src/contracts';
import { makeGame } from './fakes';

function makeLane(): PlatformViewModel {
  return {
    id: 'steam',
    title: 'Steam',
    games: [makeGame('steam/hades', 'Hades'), makeGame('steam/celeste', 'Celeste')],
  };
}

describe('GameLaneComponent', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({});
  });

  function create(lane: PlatformViewModel = makeLane()) {
    const fixture = TestBed.createComponent(GameLaneComponent);
    fixture.componentRef.setInput('platform', lane);
    fixture.detectChanges();
    return fixture;
  }

  const cardEls = (fixture: ReturnType<typeof create>): HTMLElement[] => [
    ...(fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>('app-game-card'),
  ];

  it('renders the platform title and one card per game, in order', () => {
    const fixture = create();
    expect((fixture.nativeElement as HTMLElement).querySelector('h2')?.textContent?.trim()).toBe(
      'Steam',
    );
    const cards = cardEls(fixture);
    expect(cards).toHaveLength(2);
    expect(cards[0]!.textContent).toContain('Hades');
    expect(cards[1]!.textContent).toContain('Celeste');
  });

  it('renders zero cards for an empty lane', () => {
    const fixture = create({ id: 'empty', title: 'Empty', games: [] });
    expect(cardEls(fixture)).toHaveLength(0);
  });

  it('focuses only the card at focusedGameIndex, and none for -1', () => {
    const fixture = create();

    fixture.componentRef.setInput('focusedGameIndex', 1);
    fixture.detectChanges();
    const focusedCards = cardEls(fixture).filter((card) =>
      card.querySelector('.card')!.classList.contains('focus'),
    );
    expect(focusedCards).toHaveLength(1);
    expect(focusedCards[0]!.textContent).toContain('Celeste');

    fixture.componentRef.setInput('focusedGameIndex', -1);
    fixture.detectChanges();
    expect(
      cardEls(fixture).some((card) => card.querySelector('.card')!.classList.contains('focus')),
    ).toBe(false);
  });

  it('marks the running game with the badge', () => {
    const fixture = create();
    fixture.componentRef.setInput('runningGameId', 'steam/hades');
    fixture.detectChanges();
    const cards = cardEls(fixture);
    expect(cards[0]!.querySelector('.badge')).not.toBeNull();
    expect(cards[1]!.querySelector('.badge')).toBeNull();
  });

  it("re-emits the card's `focused` intent with the clicked game", () => {
    const fixture = create();
    fixture.componentRef.setInput('focusedGameIndex', 0);
    fixture.detectChanges();
    const focused = vi.fn();
    fixture.componentInstance.focused.subscribe(focused);

    cardEls(fixture)[1]!.querySelector<HTMLElement>('.card')!.click();
    expect(focused).toHaveBeenCalledTimes(1);
    expect(focused.mock.calls[0]![0]).toMatchObject({ id: 'steam/celeste' });
  });

  it("re-emits the card's `selected` intent when the focused card is clicked", () => {
    const fixture = create();
    fixture.componentRef.setInput('focusedGameIndex', 0);
    fixture.detectChanges();
    const selected = vi.fn();
    fixture.componentInstance.selected.subscribe(selected);

    cardEls(fixture)[0]!.querySelector<HTMLElement>('.card')!.click();
    expect(selected).toHaveBeenCalledTimes(1);
    expect(selected.mock.calls[0]![0]).toMatchObject({ id: 'steam/hades' });
  });
});
