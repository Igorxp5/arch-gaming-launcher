/**
 * `PowerDialogComponent` — pure presentation of the power-off confirmation:
 * the focused button follows the `dialogFocus` input (`.focus` class) and
 * clicking a button emits an intent without touching any state.
 */
import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PowerDialogComponent } from '../../src/ui/app/components/power-dialog.component';

describe('PowerDialogComponent', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({});
  });

  function create(dialogFocus: 'cancel' | 'confirm' = 'cancel') {
    const fixture = TestBed.createComponent(PowerDialogComponent);
    fixture.componentRef.setInput('dialogFocus', dialogFocus);
    fixture.detectChanges();
    return fixture;
  }

  const buttons = (fixture: ReturnType<typeof create>): Record<string, HTMLElement> => {
    const nodes = [...(fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>('.dlg button')];
    return Object.fromEntries(nodes.map((node) => [node.textContent!.trim(), node]));
  };

  it('renders the dialog with the reference copy and both buttons', () => {
    const fixture = create();

    expect(fixture.nativeElement.querySelector('.dlg h3')?.textContent?.trim()).toBe('Power');
    expect(fixture.nativeElement.querySelector('.dlg p')?.textContent?.trim()).toBe(
      'Do you want to power off the system?',
    );
    expect(Object.keys(buttons(fixture))).toEqual(['Cancel', 'Power Off']);
  });

  it('focuses the cancel button when dialogFocus is cancel', () => {
    const fixture = create('cancel');
    expect(buttons(fixture)['Cancel']!.classList.contains('focus')).toBe(true);
    expect(buttons(fixture)['Power Off']!.classList.contains('focus')).toBe(false);
  });

  it('focuses the confirm button when dialogFocus is confirm', () => {
    const fixture = create('confirm');
    expect(buttons(fixture)['Cancel']!.classList.contains('focus')).toBe(false);
    expect(buttons(fixture)['Power Off']!.classList.contains('focus')).toBe(true);
  });

  it('emits cancelled / confirmed intents on button clicks', () => {
    const fixture = create();
    const cancelled = vi.fn();
    const confirmed = vi.fn();
    fixture.componentInstance.cancelled.subscribe(cancelled);
    fixture.componentInstance.confirmed.subscribe(confirmed);

    buttons(fixture)['Cancel']!.click();
    buttons(fixture)['Power Off']!.click();

    expect(cancelled).toHaveBeenCalledTimes(1);
    expect(confirmed).toHaveBeenCalledTimes(1);
  });
});
