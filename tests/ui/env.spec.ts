/**
 * `socketUrlFromSearch` — the Electron shell hands the renderer the ephemeral
 * server port as `?ws=host:port`; the bootstrap maps it onto `SOCKET_URL`.
 */
import { describe, expect, it } from 'vitest';

import { socketUrlFromSearch, WS_QUERY_PARAM } from '../../src/ui/app/core/env';

describe('socketUrlFromSearch', () => {
  it('builds a ws URL from a host:port parameter', () => {
    expect(socketUrlFromSearch('?ws=127.0.0.1:41234')).toBe('ws://127.0.0.1:41234');
    // A bare search string (no leading `?`) parses the same way.
    expect(socketUrlFromSearch('ws=127.0.0.1:41234')).toBe('ws://127.0.0.1:41234');
  });

  it('accepts a host without a port and normalizes the default one away', () => {
    expect(socketUrlFromSearch('?ws=localhost:8080')).toBe('ws://localhost:8080');
    expect(socketUrlFromSearch('?ws=127.0.0.1')).toBe('ws://127.0.0.1');
    expect(socketUrlFromSearch('?ws=127.0.0.1:80')).toBe('ws://127.0.0.1');
  });

  it('accepts a fully spelled ws/wss value', () => {
    expect(socketUrlFromSearch('?ws=ws://localhost:9911')).toBe('ws://localhost:9911');
    expect(socketUrlFromSearch('?ws=wss://example.org:9911')).toBe('wss://example.org:9911');
  });

  it('drops everything but scheme, host and port', () => {
    expect(socketUrlFromSearch('?ws=127.0.0.1:1234/some/path?x=1')).toBe('ws://127.0.0.1:1234');
  });

  it('returns null when the parameter is missing or blank', () => {
    expect(socketUrlFromSearch('')).toBeNull();
    expect(socketUrlFromSearch('?other=1')).toBeNull();
    expect(socketUrlFromSearch('?ws=')).toBeNull();
    expect(socketUrlFromSearch('?ws=%20%20')).toBeNull();
  });

  it('returns null for a malformed value', () => {
    expect(socketUrlFromSearch('?ws=://:')).toBeNull();
    expect(socketUrlFromSearch('?ws=ws://')).toBeNull();
  });

  it('uses the documented query parameter name', () => {
    expect(WS_QUERY_PARAM).toBe('ws');
  });
});
