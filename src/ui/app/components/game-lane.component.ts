/**
 * `GameLaneComponent` — one platform lane: a title row plus a horizontal
 * row of game cards.
 *
 * Visual values mirror the `.lane`/`.row` blocks of
 * docs/UI_REFERENCE.html (1.7rem lane title padded 4rem, card row with
 * 1.6rem gaps and 3rem trailing spacer). The component is a pure renderer:
 * the platform view model arrives as an input, games render in the given
 * order, and per-card focus/select intents are re-emitted upward with the
 * clicked game as payload. Focus state for the cards is expressed as
 * `focusedGameIndex` (the index inside THIS lane, `-1` when another lane
 * holds the focus) so this component never needs the global focus state.
 */
import { Component, input, output } from '@angular/core';
import type { GameViewModel, PlatformViewModel } from '../../../contracts';
import { GameCardComponent } from './game-card.component';

@Component({
  selector: 'app-game-lane',
  imports: [GameCardComponent],
  template: `
    <h2>{{ platform().title }}</h2>
    <div class="row">
      @for (game of platform().games; track game.id; let cardIndex = $index) {
        <app-game-card
          [game]="game"
          [isFocused]="focusedGameIndex() === cardIndex"
          [isRunning]="runningGameId() !== null && runningGameId() === game.id"
          (focused)="focused.emit($event)"
          (selected)="selected.emit($event)"
        />
      }
    </div>
  `,
  styles: `
    :host {
      display: block;
      padding-top: 0.8rem;
    }

    h2 {
      font-size: 1.7rem;
      font-weight: 600;
      color: #fff;
      padding: 0 4rem;
      letter-spacing: 0.03em;
    }

    .row {
      display: flex;
      gap: 1.6rem;
      overflow: hidden;
      padding: 3rem 4rem;
      margin: -1.3rem 0;
    }

    .row::after {
      content: '';
      flex: none;
      width: 3rem;
    }
  `,
})
export class GameLaneComponent {
  /** The platform lane to render (title + games in display order). */
  readonly platform = input.required<PlatformViewModel>();
  /**
   * Index of the focused card INSIDE this lane, or -1 when this lane does
   * not hold the focus. Computed by the composition layer from store focus.
   */
  readonly focusedGameIndex = input(-1);
  /** Id of the running game, or null (forwarded to the cards' badges). */
  readonly runningGameId = input<string | null>(null);
  /** Intent: an unfocused card in this lane was clicked (payload = game). */
  readonly focused = output<GameViewModel>();
  /** Intent: the already-focused card in this lane was clicked. */
  readonly selected = output<GameViewModel>();
}
