/**
 * `DetailsPanelComponent` — focused-game metadata: cover, title,
 * description, platform/publisher/release/players rows and the online
 * badge; null/unknown games render a calm empty state instead of crashing.
 */
import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  DetailsPanelComponent,
  playersLabel,
} from '../../src/ui/app/components/details-panel.component';
import type { GameViewModel } from '../../src/contracts';
import { makeGame } from './fakes';

function makeFullGame(): GameViewModel {
  return {
    ...makeGame('steam/portal2', 'Portal 2'),
    description: 'Solve mind-bending physics puzzles.',
    publisher: 'Valve',
    release: '2011-04-19',
    players: 'multi',
    online: true,
  };
}

describe('DetailsPanelComponent', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({});
  });

  function create(game: GameViewModel | null = null, platformTitle: string | null = null) {
    const fixture = TestBed.createComponent(DetailsPanelComponent);
    fixture.componentRef.setInput('game', game);
    fixture.componentRef.setInput('platformTitle', platformTitle);
    fixture.detectChanges();
    return fixture;
  }

  const text = (fixture: ReturnType<typeof create>, selector: string): string | undefined =>
    (fixture.nativeElement as HTMLElement).querySelector(selector)?.textContent?.trim();

  it('renders an empty state without crashing when no game is given', () => {
    const fixture = create(null);
    expect(text(fixture, '.empty')).toBe('No game selected');
    expect(fixture.nativeElement.querySelector('h3')).toBeNull();
    expect(fixture.nativeElement.querySelector('.dcover')).toBeNull();
  });

  it('renders cover, title, description and the metadata grid', () => {
    const fixture = create(makeFullGame(), 'Steam');
    expect(text(fixture, 'h3')).toBe('Portal 2');
    expect(text(fixture, 'p')).toBe('Solve mind-bending physics puzzles.');
    expect(text(fixture, '.dcover span')).toBe('Portal 2');
    expect(fixture.nativeElement.querySelector('.dcover img.cover')?.getAttribute('src')).toBe(
      'app://assets/covers/steam/portal2.jpg',
    );

    const rows = [...fixture.nativeElement.querySelectorAll('dl > dt')].map(
      (dt: HTMLElement) => dt.textContent!.trim(),
    );
    expect(rows).toEqual(['Platform', 'Publisher', 'Release', 'Players', 'Network']);
    const values = [...fixture.nativeElement.querySelectorAll('dl > dd')].map(
      (dd: HTMLElement) => dd.textContent!.trim(),
    );
    expect(values).toEqual(['Steam', 'Valve', '2011-04-19', 'Single & Multiplayer', 'Online']);
  });

  it('shows the online badge as .on only for online games', () => {
    const online = create({ ...makeFullGame(), online: true });
    const badge = online.nativeElement.querySelector('.badge') as HTMLElement;
    expect(badge.classList.contains('on')).toBe(true);
    expect(badge.textContent?.trim()).toBe('Online');

    const offline = create({ ...makeFullGame(), online: false });
    const offlineBadge = offline.nativeElement.querySelector('.badge') as HTMLElement;
    expect(offlineBadge.classList.contains('on')).toBe(false);
    expect(offlineBadge.textContent?.trim()).toBe('Offline');
  });

  it('falls back to the platform id and em dashes for missing metadata', () => {
    const fixture = create({ ...makeFullGame(), description: null, publisher: null, release: null });
    expect(text(fixture, 'p')).toBe('No description available.');
    expect(text(fixture, 'dl > dd')).toBe('steam'); // platformTitle not set → id
    const values = [...fixture.nativeElement.querySelectorAll('dl > dd')].map(
      (dd: HTMLElement) => dd.textContent!.trim(),
    );
    expect(values).toEqual(['steam', '—', '—', 'Single & Multiplayer', 'Online']);
  });

  it('updates every field when the game input changes', () => {
    const fixture = create(makeFullGame(), 'Steam');
    expect(text(fixture, 'h3')).toBe('Portal 2');

    fixture.componentRef.setInput('game', makeGame('ps2/ss', 'Shadow of the Colossus'));
    fixture.componentRef.setInput('platformTitle', 'PS2');
    fixture.detectChanges();
    expect(text(fixture, 'h3')).toBe('Shadow of the Colossus');
    expect(text(fixture, '.empty')).toBeUndefined();

    fixture.componentRef.setInput('game', null);
    fixture.detectChanges();
    expect(text(fixture, '.empty')).toBe('No game selected');
  });

  it('maps the players field like the reference', () => {
    expect(playersLabel('single')).toBe('Single player');
    expect(playersLabel('multi')).toBe('Single & Multiplayer');
  });

  it('recreates the .panel wrapper on game change so the slide-in restarts', () => {
    const fixture = create(makeFullGame(), 'Steam');
    const first = fixture.nativeElement.querySelector('.panel');
    expect(first).not.toBeNull();

    fixture.componentRef.setInput('game', makeGame('ps2/ss', 'Shadow of the Colossus'));
    fixture.detectChanges();
    const second = fixture.nativeElement.querySelector('.panel');
    expect(second).not.toBeNull();
    // A brand-new DOM node: the CSS `details-in` animation restarts, mirroring
    // the reference `showDetails()` which replaces the panel element.
    expect(second).not.toBe(first);

    // Same game (id unchanged) must NOT churn the node — no gratuitous re-animation.
    const before = fixture.nativeElement.querySelector('.panel');
    fixture.componentRef.setInput('platformTitle', 'Playstation 2');
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.panel')).toBe(before);
  });
});
