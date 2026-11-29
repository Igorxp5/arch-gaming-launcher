/**
 * `ToastComponent` — renders `LauncherStore.toasts()` (info vs error styles)
 * and dismisses each toast itself after the TTL through the injectable
 * `TOAST_TIMER` seam (never a real timer). Toast content itself is pushed by
 * the composition layer (U06), so the tests drive the store directly.
 */
import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { ToastComponent, TOAST_TIMER, TOAST_TTL_MS } from '../../src/ui/app/components/toast.component';
import { LauncherStore } from '../../src/ui/app/core/launcher-store';
import { FakeToastTimer } from './fakes';

describe('ToastComponent', () => {
  let store: LauncherStore;
  let timer: FakeToastTimer;

  beforeEach(() => {
    timer = new FakeToastTimer();
    TestBed.configureTestingModule({
      providers: [{ provide: TOAST_TIMER, useValue: timer }],
    });
    store = TestBed.inject(LauncherStore);
  });

  function create() {
    const fixture = TestBed.createComponent(ToastComponent);
    fixture.detectChanges();
    return fixture;
  }

  const toasts = (fixture: ReturnType<typeof create>): HTMLElement[] => [
    ...(fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>('.toast'),
  ];

  it('renders nothing while the store has no toasts', () => {
    const fixture = create();
    expect(toasts(fixture)).toHaveLength(0);
    expect(timer.pendingCount).toBe(0);
  });

  it('renders an info toast with the info style and schedules its dismissal', () => {
    store.pushToast('info', 'Controller connected');
    const fixture = create();

    expect(toasts(fixture)).toHaveLength(1);
    expect(toasts(fixture)[0]!.textContent?.trim()).toBe('Controller connected');
    expect(toasts(fixture)[0]!.classList.contains('toast-error')).toBe(false);
    expect(timer.scheduled).toEqual([{ delayMs: TOAST_TTL_MS }]);
  });

  it('renders error toasts with the error style, stacked in order', () => {
    store.pushToast('info', 'First');
    store.pushToast('error', 'binary not found');
    const fixture = create();

    expect(toasts(fixture)).toHaveLength(2);
    expect(toasts(fixture)[0]!.textContent?.trim()).toBe('First');
    expect(toasts(fixture)[0]!.classList.contains('toast-error')).toBe(false);
    expect(toasts(fixture)[1]!.textContent?.trim()).toBe('binary not found');
    expect(toasts(fixture)[1]!.classList.contains('toast-error')).toBe(true);
    expect(timer.scheduled).toEqual([
      { delayMs: TOAST_TTL_MS },
      { delayMs: TOAST_TTL_MS },
    ]);
  });

  it('renders toasts pushed while mounted (store-driven, no re-create)', () => {
    const fixture = create();
    expect(toasts(fixture)).toHaveLength(0);

    store.pushToast('error', 'socket is not open');
    fixture.detectChanges();

    expect(toasts(fixture)).toHaveLength(1);
    expect(toasts(fixture)[0]!.classList.contains('toast-error')).toBe(true);
    expect(timer.scheduled).toEqual([{ delayMs: TOAST_TTL_MS }]);
  });

  it('auto-dismisses each toast once its timer fires', () => {
    store.pushToast('info', 'Controller connected');
    const fixture = create();

    timer.runAll(); // the TTL elapsed
    fixture.detectChanges();

    expect(store.toasts()).toEqual([]);
    expect(toasts(fixture)).toHaveLength(0);
  });

  it('schedules a separate dismissal per toast and only removes the fired one', () => {
    const first = store.pushToast('info', 'First');
    const fixture = create();
    const second = store.pushToast('error', 'Second');
    fixture.detectChanges();

    timer.runFirst(); // only the first toast's timer elapses
    fixture.detectChanges();

    expect(second).not.toBe(first);
    expect(store.toasts().map((toast) => toast.id)).toEqual([second]);
    expect(toasts(fixture).map((node) => node.textContent?.trim())).toEqual(['Second']);
    expect(timer.pendingDelays()).toEqual([TOAST_TTL_MS]); // second still pending
  });

  it('cancels the dismissal timer of toasts dismissed elsewhere', () => {
    const id = store.pushToast('info', 'Controller connected');
    const fixture = create();
    expect(timer.pendingCount).toBe(1);

    store.dismissToast(id); // e.g. composition layer dismisses it
    fixture.detectChanges();

    expect(timer.pendingCount).toBe(0);
    expect(toasts(fixture)).toHaveLength(0);
  });
});
