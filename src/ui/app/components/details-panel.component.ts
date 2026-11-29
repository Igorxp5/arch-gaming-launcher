/**
 * `DetailsPanelComponent` — metadata panel for the focused game.
 *
 * Visual values mirror the `.details`/`.dcover`/`.badge` blocks of
 * docs/UI_REFERENCE.html (32rem glass panel with slide-in, 13rem cover,
 * description text and the Platform/Publisher/Release/Players/Network
 * definition grid). The panel is a pure reader: the focused game arrives
 * as an input (null when the focus points at nothing) and renders a calm
 * empty state instead of crashing. It never touches the store or focus.
 *
 * The reference re-runs the slide-in animation on every game change by
 * replacing the panel node (`details.replaceWith(clone)`). The Angular
 * equivalent is declarative: the visual wrapper `.panel` lives inside a
 * `@for` tracked by the game id, so a game change destroys and recreates
 * the element — restarting the CSS animation — without any DOM cloning.
 */
import { Component, computed, input, signal } from '@angular/core';
import { coverUrl, type GameViewModel } from '../../../contracts';

/** Human label for the `players` field, matching the reference wording. */
export function playersLabel(players: GameViewModel['players']): string {
  return players === 'multi' ? 'Single & Multiplayer' : 'Single player';
}

@Component({
  selector: 'app-details-panel',
  template: `
    @for (selected of selectedGames(); track selected.id) {
      <div class="panel">
        <div class="dcover">
          @if (coverSrc(); as url) {
            <img class="cover" [src]="url" [alt]="selected.title" (error)="onCoverError()" />
          } @else {
            <div class="placeholder" aria-hidden="true"></div>
          }
          <span>{{ selected.title }}</span>
        </div>
        <h3>{{ selected.title }}</h3>
        <p>{{ selected.description ?? 'No description available.' }}</p>
        <dl>
          <dt>Platform</dt>
          <dd>{{ platformTitle() ?? selected.platform }}</dd>
          <dt>Publisher</dt>
          <dd>{{ selected.publisher ?? '—' }}</dd>
          <dt>Release</dt>
          <dd>{{ selected.release ?? '—' }}</dd>
          <dt>Players</dt>
          <dd>{{ playersLabel(selected.players) }}</dd>
          <dt>Network</dt>
          <dd>
            <span class="badge" [class.on]="selected.online">{{ selected.online ? 'Online' : 'Offline' }}</span>
          </dd>
        </dl>
      </div>
    } @empty {
      <div class="panel">
        <p class="empty">No game selected</p>
      </div>
    }
  `,
  styles: `
    /* Reference '.details' as a flex item of '.main': fixed width, own
       margins. The visuals live on the recreated '.panel' wrapper below. */
    :host {
      display: block;
      flex: none;
      width: 32rem;
      margin: 1.2rem 4rem 1.2rem 1rem;
    }

    .panel {
      width: 100%;
      height: 100%;
      padding: 2rem;
      border-radius: 1rem;
      background: rgb(0 0 0 / 38%);
      border: 0.1rem solid rgb(255 255 255 / 14%);
      overflow: hidden;
      animation: details-in 0.4s;
    }

    @keyframes details-in {
      from {
        opacity: 0;
        transform: translateX(1.5rem);
      }
      to {
        opacity: 1;
        transform: none;
      }
    }

    .dcover {
      width: 13rem;
      aspect-ratio: 3 / 4;
      border-radius: 0.8rem;
      display: flex;
      align-items: flex-end;
      padding: 1rem;
      position: relative;
      overflow: hidden;
      font-weight: 800;
      font-size: 1.4rem;
      line-height: 1.1;
      box-shadow:
        0 0.6rem 2rem rgb(0 0 0 / 60%),
        0 0 1.6rem rgb(47 123 255 / 50%);
      margin-bottom: 1.4rem;
      background: linear-gradient(160deg, var(--color-bg-elevated), var(--color-bg));
    }

    .dcover::after {
      content: '';
      position: absolute;
      inset: 0;
      background: linear-gradient(transparent 45%, rgb(0 0 0 / 65%));
    }

    .dcover .cover {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      object-fit: cover;
    }

    .dcover .placeholder {
      position: absolute;
      inset: 0;
      background: radial-gradient(circle at 75% 25%, rgb(47 123 255 / 35%), transparent 55%),
        linear-gradient(160deg, var(--color-bg-elevated), var(--color-bg));
    }

    .dcover span {
      position: relative;
      z-index: 1;
    }

    h3 {
      font-size: 2rem;
      margin-bottom: 0.7rem;
    }

    p {
      font-size: 1.2rem;
      line-height: 1.45;
      color: var(--color-text-details);
      margin-bottom: 1.3rem;
    }

    .empty {
      color: var(--color-text-muted);
    }

    dl {
      display: grid;
      grid-template-columns: auto 1fr;
      gap: 0.7rem 1.2rem;
      font-size: 1.15rem;
    }

    dt {
      color: var(--color-primary-light);
      font-weight: 600;
    }

    dd {
      margin: 0;
    }

    .badge {
      display: inline-block;
      padding: 0.1rem 0.8rem;
      border-radius: 2rem;
      font-weight: 700;
      font-size: 1.05rem;
      background: rgb(255 255 255 / 14%);
    }

    .badge.on {
      background: var(--color-badge-online);
    }
  `,
})
export class DetailsPanelComponent {
  /** Focused game, or null when the focus points at nothing. */
  readonly game = input<GameViewModel | null>(null);
  /** Display title of the focused game's lane (falls back to its id). */
  readonly platformTitle = input<string | null>(null);

  /**
   * Single-item view of `game` for the `@for`-tracked `.panel` wrapper:
   * when the game id changes Angular recreates the element, which restarts
   * the slide-in animation (reference behavior: node replacement in
   * `showDetails`). The empty state is the same list being empty.
   */
  protected readonly selectedGames = computed<GameViewModel[]>(() => {
    const game = this.game();
    return game === null ? [] : [game];
  });

  private readonly failedCover = signal<string | null>(null);

  readonly coverSrc = computed<string | null>(() => {
    const game = this.game();
    if (game === null) return null;
    const url = coverUrl(game);
    return url !== null && this.failedCover() === url ? null : url;
  });

  protected playersLabel = playersLabel;

  protected onCoverError(): void {
    this.failedCover.set(this.coverSrc());
  }
}
