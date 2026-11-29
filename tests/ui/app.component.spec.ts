/**
 * AppComponent (composition root) — renders the shell, boots exactly one
 * `list_games` request through the bridge (fake WsClient), renders one lane
 * per platform, routes card click intents through the focus machine and
 * feeds the details panel from the store focus.
 */
import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import type { ListGamesResult } from '../../src/contracts';
import { AppComponent } from '../../src/ui/app/app.component';
import { LauncherStore } from '../../src/ui/app/core/launcher-store';
import { WsClientService } from '../../src/ui/app/core/ws-client.service';
import { FakeWsClient, makeGame } from './fakes';

function makeCatalog(): ListGamesResult {
  return {
    platforms: [
      {
        id: 'steam',
        title: 'Steam',
        games: [makeGame('steam/hades', 'Hades'), makeGame('steam/celeste', 'Celeste')],
      },
      {
        id: 'ps2',
        title: 'PS2',
        games: [
          makeGame('ps2/gow', 'God of War II'),
          makeGame('ps2/ss', 'Shadow of the Colossus'),
          makeGame('ps2/ok', 'Okami'),
        ],
      },
    ],
    runningGameId: 'steam/celeste',
  };
}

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

  /** Render the app and let the (fake) list_games reply land. */
  async function createWithCatalog(result: ListGamesResult = makeCatalog()) {
    ws.requestHandler = async () => result;
    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    fixture.detectChanges();
    return fixture;
  }

  const lanes = (fixture: Awaited<ReturnType<typeof createWithCatalog>>) => [
    ...(fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>('app-game-lane'),
  ];

  const cardsIn = (
    fixture: Awaited<ReturnType<typeof createWithCatalog>>,
    laneIndex: number,
  ): HTMLElement[] => [
    ...(lanes(fixture)[laneIndex]!.querySelectorAll<HTMLElement>('app-game-card')),
  ];

  it('triggers list_games exactly once on boot', () => {
    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    fixture.detectChanges(); // a second change detection must not re-request

    expect(ws.requestCalls).toEqual([{ action: 'list_games', payload: {} }]);
    expect(ws.connectCalls).toBe(1);
    expect(store.loading()).toBe(true);
  });

  it('renders exactly one lane per platform with the correct cards', async () => {
    const fixture = await createWithCatalog();

    expect(lanes(fixture)).toHaveLength(2);
    expect(lanes(fixture)[0]!.querySelector('h2')?.textContent?.trim()).toBe('Steam');
    expect(lanes(fixture)[1]!.querySelector('h2')?.textContent?.trim()).toBe('PS2');
    expect(cardsIn(fixture, 0)).toHaveLength(2);
    expect(cardsIn(fixture, 0)[0]!.textContent).toContain('Hades');
    expect(cardsIn(fixture, 1)).toHaveLength(3);
    expect(cardsIn(fixture, 1)[2]!.textContent).toContain('Okami');
  });

  it('marks exactly the store-focused card and the running game', async () => {
    const fixture = await createWithCatalog();
    store.setFocus({ lane: 1, gameIndex: 2 });
    fixture.detectChanges();

    const focused = [...fixture.nativeElement.querySelectorAll('.card.focus')];
    expect(focused).toHaveLength(1);
    expect(focused[0]!.textContent).toContain('Okami');
    const badges = [...fixture.nativeElement.querySelectorAll('app-game-card .badge')];
    expect(badges).toHaveLength(1); // runningGameId === steam/celeste
    expect(badges[0]!.textContent?.trim()).toBe('Playing');
  });

  it('moves focus through the machine when an unfocused card is clicked', async () => {
    const fixture = await createWithCatalog();
    expect(store.focus()).toMatchObject({ lane: 0, gameIndex: 0 });

    cardsIn(fixture, 1)[2]!.querySelector<HTMLElement>('.card')!.click();
    fixture.detectChanges();

    expect(store.focus()).toMatchObject({ lane: 1, gameIndex: 2, powerFocus: false });
    const focused = [...fixture.nativeElement.querySelectorAll('.card.focus')];
    expect(focused).toHaveLength(1);
    expect(focused[0]!.textContent).toContain('Okami');
  });

  it('routes the select intent of the focused card as `ok` (launching)', async () => {
    const fixture = await createWithCatalog();
    expect(store.mode()).toBe('main');

    cardsIn(fixture, 0)[0]!.querySelector<HTMLElement>('.card')!.click(); // already focused
    fixture.detectChanges();

    // NavigationService.handleAction('ok'): machine emits `openGame` and
    // mirrors mode `launching` into the store; U05/U06 run the effect.
    expect(store.mode()).toBe('launching');
  });

  it('blurs the app chrome only while the launch overlay is up (U08 parity)', async () => {
    const fixture = await createWithCatalog();
    const app = () => (fixture.nativeElement as HTMLElement).querySelector('.app')!;
    expect(app().classList.contains('launching')).toBe(false);

    cardsIn(fixture, 0)[0]!.querySelector<HTMLElement>('.card')!.click(); // ok → launching
    fixture.detectChanges();
    expect(store.mode()).toBe('launching');
    expect(app().classList.contains('launching')).toBe(true); // reference `launch()` blur

    store.setMode('main'); // back / game_started closes the overlay → blur cleared
    fixture.detectChanges();
    expect(app().classList.contains('launching')).toBe(false);
  });

  it('updates the details panel when the store focus changes', async () => {
    const fixture = await createWithCatalog();
    const details = () =>
      (fixture.nativeElement as HTMLElement).querySelector('app-details-panel');
    expect(details()!.querySelector('h3')?.textContent?.trim()).toBe('Hades');

    store.setFocus({ lane: 1, gameIndex: 1 });
    fixture.detectChanges();
    expect(details()!.querySelector('h3')?.textContent?.trim()).toBe('Shadow of the Colossus');
    expect(details()!.querySelector('dl > dd')?.textContent?.trim()).toBe('PS2');
  });

  it('shows the details empty state and no lanes with an empty catalog', async () => {
    const fixture = await createWithCatalog({ platforms: [], runningGameId: null });

    expect(lanes(fixture)).toHaveLength(0);
    const details = (fixture.nativeElement as HTMLElement).querySelector('app-details-panel')!;
    expect(details.querySelector('.empty')?.textContent?.trim()).toBe('No game selected');
  });
});
