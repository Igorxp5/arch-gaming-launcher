/**
 * `BackgroundComponent` — two stacked, blurred cover layers that crossfade
 * whenever the focused game changes.
 *
 * Visual values mirror the `.bg`/`.shade` blocks of docs/UI_REFERENCE.html
 * (inset bleed, blur(2.2rem) saturate(1.2), 0.7s opacity crossfade). The
 * reference swaps `#bg1`/`#bg2` classes via global DOM ids; here the same
 * behavior is pure signal state: `linkedSignal` keeps the previous image on
 * the outgoing layer while the incoming layer fades in, and the focused
 * game arrives from `LauncherStore` (never from a DOM lookup).
 */
import { Component, computed, inject, linkedSignal } from '@angular/core';
import { backgroundUrl, coverUrl, type GameViewModel } from '../../../contracts';
import { LauncherStore } from '../core/launcher-store';

/** State of the two layers: which one is visible and its background image. */
export interface BackgroundLayers {
  readonly a: string | null;
  readonly b: string | null;
  readonly active: 'a' | 'b';
}

/** Placeholder gradient for games without a background/cover asset. */
export const BACKGROUND_PLACEHOLDER =
  'linear-gradient(160deg, var(--color-bg-elevated), var(--color-bg))';

/** CSS `background-image` stack for a game: blurred image over a gradient. */
export function backgroundStackFor(game: GameViewModel | null): string {
  const url = game === null ? null : backgroundUrl(game) ?? coverUrl(game);
  return url === null ? BACKGROUND_PLACEHOLDER : `url("${url}"), ${BACKGROUND_PLACEHOLDER}`;
}

@Component({
  selector: 'app-background',
  template: `
    <div
      class="bg"
      [class.on]="layers().active === 'a'"
      [style.background-image]="layers().a"
    ></div>
    <div
      class="bg"
      [class.on]="layers().active === 'b'"
      [style.background-image]="layers().b"
    ></div>
    <div class="shade"></div>
  `,
  styles: `
    :host {
      display: block;
      position: fixed;
      inset: 0;
      z-index: 0;
      pointer-events: none;
    }

    .bg {
      position: absolute;
      inset: var(--bg-inset);
      background-size: cover;
      background-position: center;
      filter: blur(var(--bg-blur)) saturate(1.2);
      opacity: 0;
      transition: opacity var(--bg-crossfade);
    }

    .bg.on {
      opacity: 1;
    }

    .shade {
      position: absolute;
      inset: 0;
      background: linear-gradient(rgb(0 0 0 / 55%), rgb(0 0 0 / 72%));
    }
  `,
})
export class BackgroundComponent {
  private readonly store = inject(LauncherStore);

  /** Game under the current focus (empty lanes resolve to null). */
  readonly focusedGame = computed<GameViewModel | null>(() => {
    const { lane, gameIndex } = this.store.focus();
    return this.store.platforms()[lane]?.games[gameIndex] ?? null;
  });

  /**
   * Crossfade state: on every focused-game change the image is written to
   * the hidden layer and the active flag flips, so the old layer (keeping
   * its image) fades out while the new one fades in via CSS.
   */
  readonly layers = linkedSignal({
    source: () => {
      const game = this.focusedGame();
      return { key: game?.id ?? null, image: backgroundStackFor(game) };
    },
    computation: (next, previous): BackgroundLayers => {
      const current = previous?.value ?? { a: null, b: null, active: 'a' as const };
      if (previous !== undefined && next.key === previous.source.key) return current;
      return current.active === 'a'
        ? { a: current.a, b: next.image, active: 'b' }
        : { a: next.image, b: current.b, active: 'a' };
    },
  });
}
