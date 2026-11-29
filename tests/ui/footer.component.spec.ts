/**
 * `FooterComponent` — legend switching on controller state and the
 * controller-connected badge. Inputs come from the caller (fed by
 * `LauncherStore.controllers()`), never from global DOM state.
 */
import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { FooterComponent } from '../../src/ui/app/components/footer.component';
import { makeController } from './fakes';

describe('FooterComponent', () => {
  function create() {
    const fixture = TestBed.createComponent(FooterComponent);
    fixture.detectChanges();
    return fixture;
  }

  const classes = (fixture: ReturnType<typeof create>) => {
    const el: HTMLElement = fixture.nativeElement;
    return {
      kb: el.querySelector('.legend.kb')!,
      gp: el.querySelector('.legend.gp')!,
      conn: el.querySelector('.conn')!,
    };
  };

  beforeEach(() => {
    TestBed.configureTestingModule({});
  });

  it('shows the keyboard legend and hides the gamepad legend and badge by default', () => {
    const { kb, gp, conn } = classes(create());
    expect(kb.classList.contains('hidden')).toBe(false);
    expect(gp.classList.contains('hidden')).toBe(true);
    expect(conn.classList.contains('hidden')).toBe(true);
  });

  it('switches to the gamepad legend and shows the badge when a controller connects', () => {
    const fixture = create();
    fixture.componentRef.setInput('controllers', [makeController(0, 'Xbox Wireless Controller')]);
    fixture.detectChanges();

    const { kb, gp, conn } = classes(fixture);
    expect(kb.classList.contains('hidden')).toBe(true);
    expect(gp.classList.contains('hidden')).toBe(false);
    expect(conn.classList.contains('hidden')).toBe(false);
    expect(conn.textContent).toContain('Controller connected');
    expect(conn.textContent).toContain('Xbox Wireless Controller');
  });

  it('lists every connected device name in the badge', () => {
    const fixture = create();
    fixture.componentRef.setInput('controllers', [
      makeController(0, 'Xbox pad'),
      makeController(1, 'DualSense'),
    ]);
    fixture.detectChanges();

    expect(classes(fixture).conn.textContent).toContain('Xbox pad');
    expect(classes(fixture).conn.textContent).toContain('DualSense');
  });

  it('switches back to the keyboard legend when controllers disconnect', () => {
    const fixture = create();
    fixture.componentRef.setInput('controllers', [makeController(0, 'Xbox pad')]);
    fixture.detectChanges();
    expect(classes(fixture).kb.classList.contains('hidden')).toBe(true);

    fixture.componentRef.setInput('controllers', []);
    fixture.detectChanges();

    const { kb, gp, conn } = classes(fixture);
    expect(kb.classList.contains('hidden')).toBe(false);
    expect(gp.classList.contains('hidden')).toBe(true);
    expect(conn.classList.contains('hidden')).toBe(true);
  });

  it('renders the keyboard shortcuts and gamepad buttons of the reference', () => {
    const el: HTMLElement = create().nativeElement;
    expect(el.querySelector('.legend.kb')?.textContent).toContain('Navigate');
    expect(el.querySelector('.legend.kb')?.textContent).toContain('Enter');
    expect(el.querySelector('.legend.kb')?.textContent).toContain('Esc');
    expect(el.querySelector('.legend.kb')?.textContent).toContain('P');
    expect(el.querySelector('.legend.gp .btn.a')).not.toBeNull();
    expect(el.querySelector('.legend.gp .btn.b')).not.toBeNull();
    expect(el.querySelector('.legend.gp .btn.y')).not.toBeNull();
    expect(el.querySelector('.legend.gp .btn.dpad')).not.toBeNull();
  });
});
