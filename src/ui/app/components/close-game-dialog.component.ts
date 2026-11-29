/**
 * `CloseGameDialogComponent` — the "close the running game?" confirmation.
 *
 * There is no `docs/UI_REFERENCE.html` block for this dialog, so it reuses the
 * established treatment of the power dialog verbatim: a dimmed, blurred
 * backdrop above the app (`--z-modal`) and a blue-bordered `.dlg` whose
 * focused button carries the reference focus ring (blue fill, light-blue
 * border, glow, slight scale-up).
 *
 * Like `PowerDialogComponent` it is pure presentation: `dialogFocus` arrives as
 * an input (the focus machine drives it through the store) and clicking a
 * button only emits an intent. It never changes the mode and never talks to
 * the server — the composition layer routes the intents back through the
 * focus machine.
 */
import { Component, computed, input, output } from '@angular/core';
import type { DialogFocus } from '../core/launcher-store';

@Component({
  selector: 'app-close-game-dialog',
  template: `
    <div class="backdrop">
      <div class="dlg" role="dialog" aria-modal="true" aria-label="Close game">
        <h3>Game</h3>
        <p>{{ question() }}</p>
        <div class="btns">
          <button
            type="button"
            [class.focus]="dialogFocus() === 'cancel'"
            (click)="onCancel()"
          >Cancel</button>
          <button
            type="button"
            [class.focus]="dialogFocus() === 'confirm'"
            (click)="onConfirm()"
          >Close Game</button>
        </div>
      </div>
    </div>
  `,
  styles: `
    :host {
      display: block;
    }

    /* Same backdrop as the power dialog: dimmed, blurred, dialog centered. */
    .backdrop {
      position: fixed;
      inset: 0;
      z-index: var(--z-modal);
      display: grid;
      place-items: center;
      background: rgb(0 0 0 / 60%);
      backdrop-filter: blur(0.8rem);
      -webkit-backdrop-filter: blur(0.8rem);
      animation: close-game-dialog-fade 0.25s both;
    }

    @keyframes close-game-dialog-fade {
      from {
        opacity: 0;
      }
      to {
        opacity: 1;
      }
    }

    /* Same dialog box as the power dialog. */
    .dlg {
      width: 44rem;
      padding: 3rem;
      border-radius: 1.2rem;
      background: var(--color-dialog-bg);
      border: 0.1rem solid var(--color-primary);
      box-shadow: 0 0 3rem rgb(47 123 255 / 40%);
      text-align: center;
    }

    .dlg h3 {
      font-size: 2.2rem;
      margin: 0 0 0.8rem;
    }

    .dlg p {
      font-size: 1.4rem;
      color: var(--color-dialog-text);
      margin: 0 0 2.2rem;
    }

    .dlg .btns {
      display: flex;
      gap: 1.4rem;
      justify-content: center;
    }

    .dlg button {
      font: inherit;
      font-size: 1.4rem;
      color: #fff;
      padding: 0.9rem 2.4rem;
      border-radius: 0.6rem;
      border: 0.15rem solid rgb(255 255 255 / 30%);
      background: rgb(255 255 255 / 8%);
      cursor: pointer;
    }

    /* Reference .dlg button.focus — the focus ring treatment. */
    .dlg button.focus {
      background: var(--color-primary);
      border-color: var(--color-primary-light);
      box-shadow: 0 0 1.4rem var(--color-primary);
      transform: scale(1.07);
    }
  `,
})
export class CloseGameDialogComponent {
  /** Title of the running game; `null` when the catalog does not know it. */
  readonly gameTitle = input<string | null>(null);
  /** Which button the focus machine points at (cancel by default). */
  readonly dialogFocus = input<DialogFocus>('cancel');
  /** Intent: the user activated the Cancel button. */
  readonly cancelled = output<void>();
  /** Intent: the user activated the Close Game (confirm) button. */
  readonly confirmed = output<void>();

  /** Dialog body, degrading gracefully when the title is unknown. */
  protected readonly question = computed<string>(() =>
    this.gameTitle() === null
      ? 'Do you want to close the running game and return to the launcher?'
      : `Do you want to close ${this.gameTitle()} and return to the launcher?`,
  );

  protected onCancel(): void {
    this.cancelled.emit();
  }

  protected onConfirm(): void {
    this.confirmed.emit();
  }
}
