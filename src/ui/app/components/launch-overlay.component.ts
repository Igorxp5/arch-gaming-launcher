/**
 * `LaunchOverlayComponent` — the full-screen "launching" overlay.
 *
 * Visual values mirror the `#launch`/`#clone`/`#loading`/`.spin` blocks of
 * docs/UI_REFERENCE.html: a dark blurred backdrop above the app, the focused
 * card rendered as an enlarged clone centered in the viewport and, at 78%
 * height, a spinner with the `Loading <title>...` text.
 *
 * The reference animates the clone from the card's real rectangle to the
 * center with JS-measured fixed positions. Since this overlay only exists
 * while the store is in `launching` mode (the composition layer gates it
 * from `store.mode()`), the same enter motion is expressed as a pure CSS
 * animation: the clone fades in while scaling up from roughly the card size
 * to the centered enlarged size, on the reference easing curve.
 *
 * The clone reuses `GameCardComponent` (markup + styles) with `isFocused`
 * forced, so the enlarged card keeps the reference focus glow. The component
 * is pure presentation: the game arrives as an input and visibility is
 * decided entirely by the store-driven structural `@if` in the composition
 * layer — it never changes the mode itself (`back`/`game_started` close it
 * through the focus machine).
 */
import { Component, computed, input } from '@angular/core';
import type { GameViewModel } from '../../../contracts';
import { GameCardComponent } from './game-card.component';

@Component({
  selector: 'app-launch-overlay',
  imports: [GameCardComponent],
  template: `
    <div class="overlay" role="status" aria-live="polite">
      <div class="card-stage">
        @if (game(); as selected) {
          <app-game-card [game]="selected" [isFocused]="true" />
        }
      </div>
      <div class="loading">
        <div class="spin" aria-hidden="true"></div>
        <p class="loading-text">{{ loadingText() }}</p>
      </div>
    </div>
  `,
  styles: `
    :host {
      display: block;
    }

    /* Reference #launch: dark blurred backdrop over the whole app. */
    .overlay {
      position: fixed;
      inset: 0;
      z-index: var(--z-launch);
      display: flex;
      justify-content: center;
      align-items: flex-start;
      /* Reference clone target: top edge at 14% of the viewport height. */
      padding-top: var(--launch-clone-top);
      background: rgb(0 0 0 / 45%);
      backdrop-filter: blur(1.4rem);
      -webkit-backdrop-filter: blur(1.4rem);
      animation: launch-fade 0.45s both;
    }

    @keyframes launch-fade {
      from {
        opacity: 0;
      }
      to {
        opacity: 1;
      }
    }

    /*
      Reference #clone: the card enlarged to 52% of the viewport height,
      horizontally centered with its top edge at 14% of the viewport height.
      The inner game card is 11.5rem wide (3:4) and adds its own scale(1.1)
      focus transform, so this wrapper scales it to the reference size with
      --launch-clone-scale (see tokens.css for the derivation). The scale
      origin is the top center, so the top edge stays pinned at the
      reference position while the enter animation grows the clone on the
      reference cubic-bezier(.2,.8,.2,1) curve.
    */
    .card-stage {
      transform-origin: top center;
      transform: scale(var(--launch-clone-scale));
      filter:
        drop-shadow(0 1rem 4rem rgb(0 0 0 / 70%)),
        drop-shadow(0 0 4rem rgb(47 123 255 / 50%));
      animation: clone-in 0.65s cubic-bezier(0.2, 0.8, 0.2, 1) both;
    }

    @keyframes clone-in {
      from {
        transform: scale(1);
        opacity: 0.35;
      }
      to {
        transform: scale(var(--launch-clone-scale));
        opacity: 1;
      }
    }

    /* Reference #loading: spinner + text column centered at 78% height. */
    .loading {
      position: fixed;
      left: 0;
      right: 0;
      top: 78%;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 1.2rem;
      font-size: 1.7rem;
      animation: loading-fade 0.4s 0.4s both;
    }

    @keyframes loading-fade {
      from {
        opacity: 0;
      }
      to {
        opacity: 1;
      }
    }

    /* Reference .spin + @keyframes s. */
    .spin {
      width: 3.6rem;
      height: 3.6rem;
      border-radius: 50%;
      border: 0.35rem solid rgb(255 255 255 / 20%);
      border-top-color: var(--color-primary);
      animation: launch-spin 1s linear infinite;
    }

    @keyframes launch-spin {
      to {
        transform: rotate(360deg);
      }
    }

    .loading-text {
      margin: 0;
    }
  `,
})
export class LaunchOverlayComponent {
  /** The game being launched (the focused card at launch time). */
  readonly game = input<GameViewModel | null>(null);

  /** `Loading <title>...`, matching the reference text. */
  readonly loadingText = computed<string>(() => {
    const game = this.game();
    return game === null ? 'Loading...' : `Loading ${game.title}...`;
  });
}
