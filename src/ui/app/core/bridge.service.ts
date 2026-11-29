/**
 * `BridgeService` — maps transport traffic to store updates.
 *
 * Subscribes to the parsed event stream of `WsClientService` and writes the
 * resulting state into `LauncherStore`; exposes the one boot action
 * (`loadGames`) plus typed action helpers. Components never talk to the
 * transport — they read the store (and, from U06 on, emit intents that the
 * composition layer routes here).
 */
import { Injectable, inject } from '@angular/core';
import type { ListGamesResult } from '../../../contracts';
import { LauncherStore } from './launcher-store';
import { WsClientService, type ServerEvent } from './ws-client.service';

@Injectable({ providedIn: 'root' })
export class BridgeService {
  private readonly ws = inject(WsClientService);
  private readonly store = inject(LauncherStore);
  private booted = false;

  constructor() {
    this.ws.events$.subscribe((event) => this.applyEvent(event));
  }

  /** Connect the socket and request the catalog — exactly once per boot. */
  loadGames(): void {
    if (this.booted) return;
    this.booted = true;
    this.ws.connect();
    void this.refreshGames();
  }

  /** Re-request the catalog without the once-guard (used after reconnects). */
  async refreshGames(): Promise<void> {
    this.store.setLoading(true);
    try {
      const result: ListGamesResult = await this.ws.request('list_games', {});
      this.store.setCatalog(result);
    } catch (err) {
      this.store.setLoading(false);
      this.store.pushToast('error', describeError(err));
    }
  }

  private applyEvent(event: ServerEvent): void {
    switch (event.event) {
      case 'game_started':
        this.store.setRunningGameId(event.payload.gameId);
        break;
      case 'game_closed':
        this.store.setRunningGameId(null);
        break;
      case 'game_open_failed':
        this.store.setRunningGameId(null);
        this.store.pushToast('error', event.payload.message);
        break;
      case 'controller_connected':
        this.store.addController(event.payload.device);
        break;
      case 'controller_disconnected':
        this.store.removeController(event.payload.index);
        break;
      case 'controller_input':
        this.store.setControllerInput(event.payload);
        break;
    }
  }
}

function describeError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
