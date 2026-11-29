/**
 * `CloseGameDialogComponent` — pure presentation of the in-game quit
 * confirmation: the named game in the question, the focused button driven by
 * the `dialogFocus` input, and clicks that only emit intents.
 */
import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CloseGameDialogComponent } from '../../src/ui/app/components/close-game-dialog.component';

describe('CloseGameDialogComponent', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({});
  });

  function create(gameTitle: string | null = 'Hades', dialogFocus: 'cancel' | 'confirm' = 'cancel') {
    const fixture = TestBed.createComponent(CloseGameDialogComponent);
    fixture.componentRef.setInput('gameTitle', gameTitle);
    fixture.componentRef.setInput('dialogFocus', dialogFocus);
    fixture.detectChanges();
    return fixture;
  }

  const buttons = (fixture: ReturnType<typeof create>): Record<string, HTMLElement> => {
    const nodes = [...(fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>('.dlg button')];
    return Object.fromEntries(nodes.map((node) => [node.textContent!.trim(), node]));
  };

  it('renders the dialog with the game title and both buttons', () => {
    const fixture = create();

    expect(fixture.nativeElement.querySelector('.dlg h3')?.textContent?.trim()).toBe('Game');
    expect(fixture.nativeElement.querySelector('.dlg p')?.textContent?.trim()).toBe(
      'Do you want to close Hades and return to the launcher?',
    );
    expect(Object.keys(buttons(fixture))).toEqual(['Cancel', 'Close Game']);
  });

  it('degrades gracefully when the running game is unknown', () => {
    const fixture = create(null);
    expect(fixture.nativeElement.querySelector('.dlg p')?.textContent?.trim()).toBe(
      'Do you want to close the running game and return to the launcher?',
    );
  });

  it('is an accessible modal dialog', () => {
    const dialog = create().nativeElement.querySelector('.dlg');
    expect(dialog.getAttribute('role')).toBe('dialog');
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(dialog.getAttribute('aria-label')).toBe('Close game');
  });

  it('focuses the cancel button when dialogFocus is cancel', () => {
    const fixture = create('Hades', 'cancel');
    expect(buttons(fixture)['Cancel']!.classList.contains('focus')).toBe(true);
    expect(buttons(fixture)['Close Game']!.classList.contains('focus')).toBe(false);
  });

  it('focuses the confirm button when dialogFocus is confirm', () => {
    const fixture = create('Hades', 'confirm');
    expect(buttons(fixture)['Cancel']!.classList.contains('focus')).toBe(false);
    expect(buttons(fixture)['Close Game']!.classList.contains('focus')).toBe(true);
  });

  it('emits cancelled / confirmed intents on button clicks and nothing else', () => {
    const fixture = create();
    const cancelled = vi.fn();
    const confirmed = vi.fn();
    fixture.componentInstance.cancelled.subscribe(cancelled);
    fixture.componentInstance.confirmed.subscribe(confirmed);

    buttons(fixture)['Cancel']!.click();
    buttons(fixture)['Close Game']!.click();

    expect(cancelled).toHaveBeenCalledTimes(1);
    expect(confirmed).toHaveBeenCalledTimes(1);
  });
});
