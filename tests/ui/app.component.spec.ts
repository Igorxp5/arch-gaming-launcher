import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';

import { AppComponent } from '../../src/ui/app/app.component';

describe('AppComponent (smoke)', () => {
  it('renders the launcher scaffold title', () => {
    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    const title: unknown = fixture.nativeElement.querySelector('.title');
    expect((title as HTMLElement | null)?.textContent?.trim()).toBe(
      'arch-gaming-launcher',
    );
  });
});
