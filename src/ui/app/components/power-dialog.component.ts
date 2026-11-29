/**
 * `PowerDialogComponent` — the power-off confirmation dialog.
 *
 * Visual values mirror the `#modal`/`.dlg` blocks of docs/UI_REFERENCE.html:
 * a dimmed, blurred backdrop above the app (z-index 30) and a blue-bordered
 * dialog with the Cancel / Power Off buttons. The focused button carries the
 * `.focus` class — the reference focus treatment: blue fill, light-blue
 * border, glow and a slight scale-up.
 *
 * The component is pure presentation: `dialogFocus` arrives as an input
 * (the U02 focus machine drives it through the store) and clicking a button
 * only emits an intent. It never changes the mode or shuts anything down —
 * the composition layer routes the intents back through the focus machine.
 */
import { Component, input, output } from '@angular/core';

/** Which dialog button carries the focus (mirrors the machine's DialogFocus). */
export type PowerDialogFocus = 'cancel' | 'confirm';

@Component({
  selector: 'app-power-dialog',
  template: `
    <div class="backdrop">
      <div class="dlg" role="dialog" aria-modal="true" aria-label="Power">
        <h3>Power</h3>
        <p>Do you want to power off the system?</p>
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
          >Power Off</button>
        </div>
      </div>
    </div>
  `,
  styles: `
    :host {
      display: block;
    }

    /* Reference #modal: dimmed blurred backdrop, dialog centered. */
    .backdrop {
      position: fixed;
      inset: 0;
      z-index: var(--z-modal);
      display: grid;
      place-items: center;
      background: rgb(0 0 0 / 60%);
      backdrop-filter: blur(0.8rem);
      -webkit-backdrop-filter: blur(0.8rem);
      animation: dialog-fade 0.25s both;
    }

    @keyframes dialog-fade {
      from {
        opacity: 0;
      }
      to {
        opacity: 1;
      }
    }

    /* Reference .dlg. */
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
      transition: 0.2s;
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
export class PowerDialogComponent {
  /** Which button the focus machine points at (cancel by default). */
  readonly dialogFocus = input<PowerDialogFocus>('cancel');
  /** Intent: the user activated the Cancel button. */
  readonly cancelled = output<void>();
  /** Intent: the user activated the Power Off (confirm) button. */
  readonly confirmed = output<void>();

  protected onCancel(): void {
    this.cancelled.emit();
  }

  protected onConfirm(): void {
    this.confirmed.emit();
  }
}
