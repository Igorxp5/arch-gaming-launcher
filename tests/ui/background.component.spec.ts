/**
 * `BackgroundComponent` — two crossfading cover layers driven by the
 * focused game in `LauncherStore`. Covers the placeholder fallback (no
 * broken images) and the layer swap on focus changes.
 */
import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import type { GameViewModel, ListGamesResult } from '../../src/contracts';
import { BackgroundComponent } from '../../src/ui/app/components/background.component';
import { LauncherStore } from '../../src/ui/app/core/launcher-store';
import { makeGame, makeListGamesResult } from './fakes';

function makeCatalog(): ListGamesResult {
  const withBackground: GameViewModel = {
    ...makeGame('steam/hades', 'Hades'),
    background: 'backgrounds/hades.png',
  };
  const coverOnly: GameViewModel = { ...makeGame('steam/celeste', 'Celeste'), background: null };
  return {
    platforms: [{ id: 'steam', title: 'Steam', games: [withBackground, coverOnly] }],
    runningGameId: null,
  };
}

describe('BackgroundComponent', () => {
  let store: LauncherStore;

  beforeEach(() => {
    TestBed.configureTestingModule({});
    store = TestBed.inject(LauncherStore);
  });

  function create() {
    const fixture = TestBed.createComponent(BackgroundComponent);
    fixture.detectChanges();
    return fixture;
  }

  function layerElements(fixture: ReturnType<typeof create>): HTMLElement[] {
    return [...(fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>('.bg')];
  }

  it('renders two layers plus a shade', () => {
    const el: HTMLElement = create().nativeElement;
    expect(el.querySelectorAll('.bg').length).toBe(2);
    expect(el.querySelector('.shade')).not.toBeNull();
  });

  it('shows a gradient placeholder (no image url) while no game is focused', () => {
    const fixture = create();
    const layers = fixture.componentInstance.layers();
    const activeImage = layers.active === 'a' ? layers.a : layers.b;

    expect(activeImage).toContain('linear-gradient');
    expect(activeImage).not.toContain('url(');
    expect(layerElements(fixture).filter((layer) => layer.classList.contains('on')).length).toBe(1);
  });

  it('applies the focused game background and keeps exactly one layer on', () => {
    store.setCatalog(makeCatalog());
    const fixture = create();

    const layers = fixture.componentInstance.layers();
    const activeImage = layers.active === 'a' ? layers.a : layers.b;
    expect(activeImage).toContain('app://assets/backgrounds/hades.png');
    expect(layerElements(fixture).filter((layer) => layer.classList.contains('on')).length).toBe(1);
  });

  it('crossfades: focus change moves the on-class to the other layer', () => {
    store.setCatalog(makeCatalog());
    const fixture = create();

    const [layerA, layerB] = layerElements(fixture);
    const before = fixture.componentInstance.layers();

    store.setFocus({ gameIndex: 1 });
    fixture.detectChanges();

    const after = fixture.componentInstance.layers();
    expect(after.active).not.toBe(before.active);
    expect(after.active === 'a' ? after.a : after.b).toContain('app://assets/covers/steam/celeste.jpg');
    // The previous layer keeps the old image so it can fade out visually.
    expect(after.active === 'a' ? after.b : after.a).toBe(before.active === 'a' ? before.a : before.b);
    expect(layersWithOn(fixture)).toEqual([before.active === 'a' ? 'b' : 'a']);
    expect(layerA.classList.contains('on') !== layerB.classList.contains('on')).toBe(true);
  });

  it('falls back to the cover url when a game has no background asset', () => {
    store.setCatalog(makeCatalog());
    store.setFocus({ gameIndex: 1 });
    const fixture = create();

    const layers = fixture.componentInstance.layers();
    const activeImage = layers.active === 'a' ? layers.a : layers.b;
    expect(activeImage).toContain('app://assets/covers/steam/celeste.jpg');
    expect(activeImage).toContain('linear-gradient');
  });

  it('ignores repeated focus events on the same game (no pointless swap)', () => {
    store.setCatalog(makeCatalog());
    const fixture = create();
    const before = fixture.componentInstance.layers();

    store.setFocus({ gameIndex: 0 });
    store.setFocus({ gameIndex: 0 });
    fixture.detectChanges();

    expect(fixture.componentInstance.layers()).toBe(before);
  });

  function layersWithOn(fixture: ReturnType<typeof create>): string[] {
    return layerElements(fixture)
      .map((layer, index) => (layer.classList.contains('on') ? String.fromCharCode(97 + index) : null))
      .filter((value): value is string => value !== null);
  }
});
