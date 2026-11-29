/**
 * Composition-root environment reading for the Electron shell handoff (U09).
 *
 * The shell loads the UI as `app://ui/index.html?ws=127.0.0.1:<port>` — the
 * only channel through which the renderer learns the real, ephemeral WS port.
 * This module turns that query parameter into a `ws://host:port` URL for the
 * `SOCKET_URL` token (see `src/ui/main.ts`).
 *
 * Pure function, no `location` access, so it is trivially testable.
 */

/** Query parameter the Electron shell sets with the bound server port. */
export const WS_QUERY_PARAM = 'ws';

/**
 * Parse the `ws` query parameter of a location search string.
 *
 * Accepts `?ws=host:port`, `?ws=host` and a fully spelled `ws://`/`wss://`
 * value. Returns `null` when the parameter is absent or malformed, so the
 * `SOCKET_URL` token falls back to its default (plain `ng serve` dev flow).
 */
export function socketUrlFromSearch(search: string): string | null {
  const raw = new URLSearchParams(search).get(WS_QUERY_PARAM)?.trim();
  if (raw === undefined || raw.length === 0) return null;

  const candidate = /^wss?:\/\//i.test(raw) ? raw : `ws://${raw}`;
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return null;
  }
  if (url.hostname.length === 0) return null;

  const scheme = url.protocol.toLowerCase() === 'wss:' ? 'wss' : 'ws';
  return url.port.length > 0
    ? `${scheme}://${url.hostname}:${url.port}`
    : `${scheme}://${url.hostname}`;
}
