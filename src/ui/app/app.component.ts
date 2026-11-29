import { Component, computed, inject } from '@angular/core';
import type { GameViewModel, PlatformViewModel } from '../../contracts';
import { BackgroundComponent } from './components/background.component';
import { CloseGameDialogComponent } from './components/close-game-dialog.component';
import { DetailsPanelComponent } from './components/details-panel.component';
import { FooterComponent } from './components/footer.component';
import { GameLaneComponent } from './components/game-lane.component';
import { HeaderComponent } from './components/header.component';
import { LaunchOverlayComponent } from './components/launch-overlay.component';
import { PowerDialogComponent, type PowerDialogFocus } from './components/power-dialog.component';
import { ScreenOffComponent } from './components/screen-off.component';
import { ToastComponent } from './components/toast.component';
import { BridgeService } from './core/bridge.service';
import { EffectsService } from './core/effects.service';
import { LauncherStore } from './core/launcher-store';
import { NavigationService } from './core/navigation.service';

/**
 * Composition root of the launcher UI.
 *
 * Wires transport (via `BridgeService`) to the signals store and boots the
 * initial `list_games` request exactly once. Renders the persistent chrome
 * (background, header, footer) around the lane area: one `GameLaneComponent`
 * per platform plus the `DetailsPanelComponent` for the focused game, and a
 * root-level overlay layer (U05) — launch overlay, power dialog, close-game
 * dialog and screen-off screen — whose visibility is a pure `@switch` of
 * `store.mode()`. The toast host is always present and renders
 * `store.toasts()` itself. Components read the store, never the transport.
 *
 * Card click intents are routed through `NavigationService` so ALL focus
 * transitions keep flowing through the pure focus machine:
 * - `focused` (click on an unfocused card): dispatched as the shortest
 *   sequence of semantic nav actions (lanes first, then within the lane);
 * - `selected` (click on the focused card): dispatched as `ok`, which the
 *   machine turns into mode `launching` + an `openGame` EFFECT, executed by
 *   `EffectsService` through `NavigationService.effects$`.
 */
@Component({
  selector: 'app-root',
  imports: [
    BackgroundComponent,
    HeaderComponent,
    GameLaneComponent,
    DetailsPanelComponent,
    FooterComponent,
    LaunchOverlayComponent,
    PowerDialogComponent,
    CloseGameDialogComponent,
    ScreenOffComponent,
    ToastComponent,
  ],
  template: `
    <app-background />
    <div class="app" [class.launching]="store.mode() === 'launching'">
      <app-header [powerFocused]="store.focus().powerFocus" />
      <main class="main">
        <section class="lanes" aria-label="Game library">
          @if (store.loading()) {
            <p class="status">Loading catalog…</p>
          } @else if (store.platforms().length === 0) {
            <p class="status">No platforms configured.</p>
          }
          @for (lane of store.platforms(); track lane.id; let laneIndex = $index) {
            <app-game-lane
              [platform]="lane"
              [focusedGameIndex]="store.focus().lane === laneIndex ? store.focus().gameIndex : -1"
              [runningGameId]="store.runningGameId()"
              (focused)="onCardFocus(lane, $event)"
              (selected)="onCardSelected()"
            />
          }
        </section>
        <app-details-panel [game]="focusedGame()" [platformTitle]="focusedPlatformTitle()" />
      </main>
      <app-footer [controllers]="store.controllers()" />
    </div>
    <!-- Overlay layer: visibility is driven purely by the store mode that
         the focus machine mirrors (back/game_started leave launching mode,
         cancel closes the dialog, any key wakes from the off screen). -->
    @switch (store.mode()) {
      @case ('launching') {
        <app-launch-overlay [game]="focusedGame()" />
      }
      @case ('power') {
        <app-power-dialog
          [dialogFocus]="store.focus().dialogFocus"
          (cancelled)="onDialogButton('cancel')"
          (confirmed)="onDialogButton('confirm')"
        />
      }
      @case ('closing') {
        <app-close-game-dialog
          [gameTitle]="runningGameTitle()"
          [dialogFocus]="store.focus().dialogFocus"
          (cancelled)="onDialogButton('cancel')"
          (confirmed)="onDialogButton('confirm')"
        />
      }
      @case ('off') {
        <app-screen-off />
      }
    }
    <app-toast />
  `,
  styles: `
    :host {
      display: block;
      width: 100%;
      height: 100vh;
      color: var(--color-text, #fff);
    }

    .app {
      position: relative;
      z-index: 1;
      display: grid;
      grid-template-rows: auto 1fr auto;
      width: 100%;
      height: 100vh;
      /* Reference '#app { transition: filter .4s }': the whole app blurs
         behind the launch overlay — reference launch() sets
         'blur(.8rem)' on #app, cleared on back. */
      transition: filter 0.4s;
    }

    .app.launching {
      filter: blur(0.8rem);
    }

    /* Reference .main block: lanes area flexes, details panel fixed width. */
    .main {
      display: flex;
      min-height: 0;
      overflow: hidden;
    }

    .lanes {
      flex: 1;
      min-width: 0;
      overflow: hidden;
      padding: 1rem 0;
    }

    .status {
      padding: 0 4rem;
      color: var(--color-text-muted);
    }
  `,
})
export class AppComponent {
  readonly store = inject(LauncherStore);
  private readonly bridge = inject(BridgeService);
  /** Instantiating it wires keyboard input into the focus machine. */
  private readonly navigation = inject(NavigationService);
  /** Instantiating it executes the machine's emitted effects (U06). */
  private readonly effects = inject(EffectsService);

  /** Game under the current store focus (null when lanes/cards are empty). */
  readonly focusedGame = computed<GameViewModel | null>(() => {
    const { lane, gameIndex } = this.store.focus();
    return this.store.platforms()[lane]?.games[gameIndex] ?? null;
  });

  /** Display title of the focused lane, or null. */
  readonly focusedPlatformTitle = computed<string | null>(() => {
    return this.store.platforms()[this.store.focus().lane]?.title ?? null;
  });

  /** Title of the running game for the close-game dialog, null when unknown. */
  readonly runningGameTitle = computed<string | null>(() => {
    const runningGameId = this.store.runningGameId();
    if (runningGameId === null) return null;
    return this.store.gameById().get(runningGameId)?.title ?? null;
  });

  ngOnInit(): void {
    // Boot: connect and request the catalog exactly once (guarded in the
    // bridge), so the shell renders as soon as the server replies.
    this.bridge.loadGames();
  }

  /** Route a click on an unfocused card into a focus move via the machine. */
  onCardFocus(lane: PlatformViewModel, game: GameViewModel): void {
    if (this.store.mode() !== 'main') return; // other modes own the input
    const laneIndex = this.store.platforms().indexOf(lane);
    const cardIndex = lane.games.indexOf(game);
    if (laneIndex < 0 || cardIndex < 0) return;

    if (this.navigation.state.powerFocus) this.navigation.handleAction('down');
    // Vertical moves first: entering a lane clamps gameIndex, so horizontal
    // navigation is computed against the state AFTER the lane change.
    while (this.navigation.state.lane < laneIndex) this.navigation.handleAction('down');
    while (this.navigation.state.lane > laneIndex) this.navigation.handleAction('up');
    while (this.navigation.state.gameIndex < cardIndex) this.navigation.handleAction('right');
    while (this.navigation.state.gameIndex > cardIndex) this.navigation.handleAction('left');
  }

  /** Route a click on the focused card as `ok`: machine emits `openGame`. */
  onCardSelected(): void {
    // The machine enters mode `launching` and EMITS the `openGame` effect;
    // `EffectsService` executes it (one `open_game` action, U06).
    this.navigation.handleAction('ok');
  }

  /**
   * Route a mouse click on a dialog button through the machine, mirroring the
   * reference: focus the clicked button (left/right), then press `ok` — so
   * cancel closes and confirm emits the dialog's effects. Shared by the power
   * and the close-game dialog: both are driven by `dialogFocus`.
   */
  onDialogButton(button: PowerDialogFocus): void {
    const mode = this.store.mode();
    if (mode !== 'power' && mode !== 'closing') return;
    if (this.navigation.state.dialogFocus !== button) {
      this.navigation.handleAction(button === 'confirm' ? 'right' : 'left');
    }
    this.navigation.handleAction('ok');
  }
}
