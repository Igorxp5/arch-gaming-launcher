/**
 * `HeaderComponent` — brand, live clock and power focus state.
 * Time is controlled through a fake `ClockSource`; no real timers run.
 */
import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CLOCK_SOURCE,
  type ClockSource,
  HeaderComponent,
} from '../../src/ui/app/components/header.component';

/** Fully test-controlled clock: tests set the time and fire ticks. */
class FakeClockSource implements ClockSource {
  current = new Date(2026, 10, 28, 9, 5, 30);
  subscribeCalls = 0;

  private readonly listeners = new Set<() => void>();

  now(): Date {
    return this.current;
  }

  subscribe(listener: () => void): () => void {
    this.subscribeCalls += 1;
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Move the fake time forward and notify every active subscriber. */
  advanceTo(date: Date): void {
    this.current = date;
    for (const listener of [...this.listeners]) listener();
  }

  get listenerCount(): number {
    return this.listeners.size;
  }
}

describe('HeaderComponent', () => {
  let clock: FakeClockSource;

  beforeEach(() => {
    clock = new FakeClockSource();
    TestBed.configureTestingModule({
      providers: [{ provide: CLOCK_SOURCE, useValue: clock }],
    });
  });

  function create() {
    const fixture = TestBed.createComponent(HeaderComponent);
    fixture.detectChanges();
    return fixture;
  }

  it('renders the default brand and an initial clock value', () => {
    const fixture = create();
    const el: HTMLElement = fixture.nativeElement;

    expect(el.querySelector('.brand')?.textContent?.trim()).toBe('Games');
    expect(el.querySelector('.clock')?.textContent?.trim()).toBe('09:05');
    expect(clock.subscribeCalls).toBe(1);
  });

  it('uses the brand input when provided', () => {
    const fixture = TestBed.createComponent(HeaderComponent);
    fixture.componentRef.setInput('brand', 'arch-gaming-launcher');
    fixture.detectChanges();

    expect((fixture.nativeElement as HTMLElement).querySelector('.brand')?.textContent?.trim()).toBe(
      'arch-gaming-launcher',
    );
  });

  it('updates the clock when the clock source ticks', () => {
    const fixture = create();
    const clockEl = (fixture.nativeElement as HTMLElement).querySelector('.clock')!;
    expect(clockEl.textContent?.trim()).toBe('09:05');

    clock.advanceTo(new Date(2026, 10, 28, 14, 7, 0));
    fixture.detectChanges();
    expect(clockEl.textContent?.trim()).toBe('14:07');
  });

  it('unsubscribes from the clock source when destroyed', () => {
    const fixture = create();
    expect(clock.listenerCount).toBe(1);

    fixture.destroy();
    expect(clock.listenerCount).toBe(0);
  });

  it('toggles the power-focus visual state from the input signal', () => {
    const fixture = create();
    const power = (fixture.nativeElement as HTMLElement).querySelector('.power')!;
    expect(power.classList.contains('focus')).toBe(false);

    fixture.componentRef.setInput('powerFocused', true);
    fixture.detectChanges();
    expect(power.classList.contains('focus')).toBe(true);

    fixture.componentRef.setInput('powerFocused', false);
    fixture.detectChanges();
    expect(power.classList.contains('focus')).toBe(false);
  });

  it('emits powerSelected when the power button is clicked', () => {
    const fixture = create();
    const selected = vi.fn();
    fixture.componentInstance.powerSelected.subscribe(selected);

    (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('.power')!.click();
    expect(selected).toHaveBeenCalledTimes(1);
  });
});
