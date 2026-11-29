/**
 * AppComponent (composition root) — renders the shell and boots exactly one
 * `list_games` request through the bridge, using a fake WsClient.
 */
import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { AppComponent } from '../../src/ui/app/app.component';
import { LauncherStore } from '../../src/ui/app/core/launcher-store';
import { WsClientService } from '../../src/ui/app/core/ws-client.service';
import { FakeWsClient, makeListGamesResult } from './fakes';

describe('AppComponent (composition root)', () => {
  let ws: FakeWsClient;
  let store: LauncherStore;

  beforeEach(() => {
    ws = new FakeWsClient();
    TestBed.configureTestingModule({
      providers: [{ provide: WsClientService, useValue: ws }],
    });
    store = TestBed.inject(LauncherStore);
  });

  it('renders the launcher shell title', () => {
    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    const title: unknown = fixture.nativeElement.querySelector('.title');
    expect((title as HTMLElement | null)?.textContent?.trim()).toBe(
      'arch-gaming-launcher',
    );
  });

  it('triggers list_games exactly once on boot', () => {
    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    fixture.detectChanges(); // a second change detection must not re-request

    expect(ws.requestCalls).toEqual([{ action: 'list_games', payload: {} }]);
    expect(ws.connectCalls).toBe(1);
    expect(store.loading()).toBe(true);
  });

  it('renders catalog state from the store once the reply lands', async () => {
    const result = makeListGamesResult();
    ws.requestHandler = async () => result;

    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    fixture.detectChanges();

    const subtitle: HTMLElement = fixture.nativeElement.querySelector('.subtitle');
    expect(subtitle.textContent).toContain('2 platform(s)');
    expect(subtitle.textContent).toContain('2 game(s)');
  });
});
