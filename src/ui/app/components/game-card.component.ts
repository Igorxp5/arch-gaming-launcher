/**
 * `GameCardComponent` — one selectable game card inside a lane.
 *
 * Visual values mirror the `.card` block of docs/UI_REFERENCE.html
 * (11.5rem 3:4 tile, bottom gradient, `.card.focus` scale(1.1) + blue
 * outline/glow). Unfocused cards are dimmed with a brightness filter so the
 * focused one pops, matching the reference feel.
 *
 * The component is passive: focus/running state arrive as inputs (the U02
 * focus machine drives them through the store) and a click only emits an
 * intent. Click semantics (simplified from the reference, where one click
 * focuses AND launches): clicking an UNFOCUSED card emits `focused`
 * (intent: move focus here); clicking the ALREADY-FOCUSED card emits
 * `selected` (intent: open it — the keyboard equivalent is ok/Enter).
 * The card never mutates focus itself.
 *
 * When the focused input turns true the card scrolls itself into view with
 * `scrollIntoView({behavior:'smooth', block:'nearest', inline:'center'})`.
 * jsdom does not implement `scrollIntoView`, so the call is
 * feature-detected on the element.
 */
import { Component, ElementRef, computed, effect, input, output, signal, viewChild } from '@angular/core';
import { coverUrl, type GameViewModel } from '../../../contracts';

@Component({
  selector: 'app-game-card',
  template: `
    <div #card class="card" [class.focus]="isFocused()" (click)="onClick()">
      @if (coverSrc(); as url) {
        <img class="cover" [src]="url" [alt]="game().title" (error)="onCoverError()" />
      } @else {
        <div class="placeholder" aria-hidden="true"></div>
      }
      @if (isRunning()) {
        <span class="badge">Playing</span>
      }
      <span class="card-title">{{ game().title }}</span>
    </div>
  `,
  styles: `
    :host {
      display: block;
      flex: none;
    }

    .card {
      width: 11.5rem;
      aspect-ratio: 3 / 4;
      border-radius: 0.8rem;
      position: relative;
      overflow: hidden;
      padding: 1rem;
      display: flex;
      align-items: flex-end;
      font-weight: 800;
      font-size: 1.25rem;
      line-height: 1.1;
      text-shadow: 0 0.1rem 0.5rem rgb(0 0 0 / 60%);
      box-shadow: 0 0.5rem 1.4rem rgb(0 0 0 / 50%);
      transition:
        transform 0.2s,
        box-shadow 0.2s,
        filter 0.2s;
      outline: 0 solid transparent;
      cursor: pointer;
      background: linear-gradient(160deg, var(--color-bg-elevated), var(--color-bg));
      filter: brightness(0.75) saturate(0.92);
    }

    .card.focus {
      transform: scale(1.1);
      outline: 0.26rem solid var(--color-primary-light);
      box-shadow:
        0 0 0 0.1rem var(--color-primary),
        0 0 1.8rem rgb(47 123 255 / 90%);
      filter: none;
    }

    .card::after {
      content: '';
      position: absolute;
      inset: 0;
      background: linear-gradient(transparent 45%, rgb(0 0 0 / 65%));
    }

    .cover {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      object-fit: cover;
    }

    .placeholder {
      position: absolute;
      inset: 0;
      background: radial-gradient(circle at 75% 25%, rgb(47 123 255 / 35%), transparent 55%),
        linear-gradient(160deg, var(--color-bg-elevated), var(--color-bg));
    }

    .card-title {
      position: relative;
      z-index: 1;
    }

    .badge {
      position: absolute;
      top: 0.7rem;
      left: 0.7rem;
      z-index: 2;
      padding: 0.15rem 0.8rem;
      border-radius: 2rem;
      font-size: 0.85rem;
      font-weight: 700;
      text-shadow: none;
      background: var(--color-badge-online);
    }
  `,
})
export class GameCardComponent {
  /** The game rendered by this card. */
  readonly game = input.required<GameViewModel>();
  /** True when the focus machine points at this card. */
  readonly isFocused = input(false);
  /** True when this game is the running one (shows the Playing badge). */
  readonly isRunning = input(false);
  /** Intent: the user clicked this not-yet-focused card (focus it). */
  readonly focused = output<GameViewModel>();
  /** Intent: the user clicked the already-focused card (open it). */
  readonly selected = output<GameViewModel>();

  /** Cover key whose image failed to load, so we fall back to the placeholder. */
  private readonly failedCover = signal<string | null>(null);
  private readonly cardElement = viewChild<ElementRef<HTMLElement>>('card');

  readonly coverSrc = computed<string | null>(() => {
    const url = coverUrl(this.game());
    return url !== null && this.failedCover() === url ? null : url;
  });

  constructor() {
    effect(() => {
      if (!this.isFocused()) return;
      const element = this.cardElement()?.nativeElement;
      if (element === undefined || typeof element.scrollIntoView !== 'function') return;
      element.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
    });
  }

  protected onClick(): void {
    if (this.isFocused()) this.selected.emit(this.game());
    else this.focused.emit(this.game());
  }

  protected onCoverError(): void {
    this.failedCover.set(this.coverSrc());
  }
}
