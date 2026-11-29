/**
 * `GameCardComponent` — cover/placeholder rendering, focus class, running
 * badge, click intents (focus vs select) and the feature-detected
 * scroll-into-view (jsdom has no `scrollIntoView`; the card must not crash).
 */
import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GameCardComponent } from '../../src/ui/app/components/game-card.component';
import type { GameViewModel } from '../../src/contracts';
import { makeGame } from './fakes';

describe('GameCardComponent', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({});
  });

  function create(game: GameViewModel = makeGame('steam/hades', 'Hades')) {
    const fixture = TestBed.createComponent(GameCardComponent);
    fixture.componentRef.setInput('game', game);
    fixture.detectChanges();
    return fixture;
  }

  const cardEl = (fixture: ReturnType<typeof create>): HTMLElement =>
    (fixture.nativeElement as HTMLElement).querySelector('.card')!;

  it('renders the title and the cover image URL', () => {
    const fixture = create();
    expect(cardEl(fixture).querySelector('.card-title')?.textContent?.trim()).toBe('Hades');
    const img = cardEl(fixture).querySelector('img.cover');
    expect(img?.getAttribute('src')).toBe('app://assets/covers/steam/hades.jpg');
  });

  it('renders a placeholder (no img) when the game has no cover', () => {
    const fixture = create({ ...makeGame('ps2/ss', 'Shadow of the Colossus'), cover: null });
    expect(cardEl(fixture).querySelector('img.cover')).toBeNull();
    expect(cardEl(fixture).querySelector('.placeholder')).not.toBeNull();
  });

  it('falls back to the placeholder when the cover image fails to load', () => {
    const fixture = create();
    cardEl(fixture).querySelector('img.cover')!.dispatchEvent(new Event('error'));
    fixture.detectChanges();
    expect(cardEl(fixture).querySelector('img.cover')).toBeNull();
    expect(cardEl(fixture).querySelector('.placeholder')).not.toBeNull();
  });

  it('toggles the focus class from the isFocused input', () => {
    const fixture = create();
    expect(cardEl(fixture).classList.contains('focus')).toBe(false);

    fixture.componentRef.setInput('isFocused', true);
    fixture.detectChanges();
    expect(cardEl(fixture).classList.contains('focus')).toBe(true);
  });

  it('shows a running badge only when isRunning is set', () => {
    const fixture = create();
    expect(cardEl(fixture).querySelector('.badge')).toBeNull();

    fixture.componentRef.setInput('isRunning', true);
    fixture.detectChanges();
    expect(cardEl(fixture).querySelector('.badge')?.textContent?.trim()).toBe('Playing');
  });

  it('emits `focused` (not `selected`) when an unfocused card is clicked', () => {
    const fixture = create();
    const focused = vi.fn();
    const selected = vi.fn();
    fixture.componentInstance.focused.subscribe(focused);
    fixture.componentInstance.selected.subscribe(selected);

    cardEl(fixture).click();
    expect(focused).toHaveBeenCalledTimes(1);
    expect(focused.mock.calls[0]![0]).toBe(fixture.componentInstance.game());
    expect(selected).not.toHaveBeenCalled();
  });

  it('emits `selected` (not `focused`) when the already-focused card is clicked', () => {
    const fixture = create();
    fixture.componentRef.setInput('isFocused', true);
    fixture.detectChanges();
    const focused = vi.fn();
    const selected = vi.fn();
    fixture.componentInstance.focused.subscribe(focused);
    fixture.componentInstance.selected.subscribe(selected);

    cardEl(fixture).click();
    expect(selected).toHaveBeenCalledTimes(1);
    expect(selected.mock.calls[0]![0]).toBe(fixture.componentInstance.game());
    expect(focused).not.toHaveBeenCalled();
  });

  it('does not crash in jsdom where scrollIntoView is not implemented', () => {
    const fixture = create();
    expect(typeof cardEl(fixture).scrollIntoView).toBe('undefined');
    expect(() => {
      fixture.componentRef.setInput('isFocused', true);
      fixture.detectChanges();
    }).not.toThrow();
  });

  it('scrolls into view when focus turns on and the browser supports it', async () => {
    const fixture = create();
    const spy = vi.fn();
    cardEl(fixture).scrollIntoView = spy;

    fixture.componentRef.setInput('isFocused', true);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(spy).toHaveBeenCalledWith({ behavior: 'smooth', block: 'nearest', inline: 'center' });
  });

  it('does not scroll while the card is not focused', async () => {
    const fixture = create();
    const spy = vi.fn();
    cardEl(fixture).scrollIntoView = spy;

    fixture.detectChanges();
    await fixture.whenStable();
    expect(spy).not.toHaveBeenCalled();
  });
});
