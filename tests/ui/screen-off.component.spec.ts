/**
 * `ScreenOffComponent` — pure presentation of the off screen: the black
 * full-screen layer with the reference wake hint. Waking is the focus
 * machine's job (any key → main), tested in the integration spec.
 */
import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { ScreenOffComponent } from '../../src/ui/app/components/screen-off.component';

describe('ScreenOffComponent', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({});
  });

  it('renders the black off screen with the reference wake hint', () => {
    const fixture = TestBed.createComponent(ScreenOffComponent);
    fixture.detectChanges();

    const off = fixture.nativeElement.querySelector('.off');
    expect(off).not.toBeNull();
    expect(off.textContent?.trim()).toBe('System is off — press any key to power on');
  });
});
