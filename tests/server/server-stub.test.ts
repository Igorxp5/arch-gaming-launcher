/**
 * Smoke test for the server entry module (replaces the F01 stub test).
 *
 * `main.ts` self-starts only when it is the process entry point
 * (`import.meta.main`), so importing it here must be side-effect free: no
 * bootstrap, no socket, no stdout. If that guard ever breaks, this import
 * would try to boot the real composition and fail the whole suite loudly.
 */
import { describe, expect, it } from 'vitest';

import { formatReadyLine, READY_LINE_PREFIX } from '../../src/server/main';

describe('server entry (S06 replacement of the F01 stub)', () => {
  it('imports cleanly without booting the server (entry-point guard)', () => {
    expect(READY_LINE_PREFIX).toBe('GAMELAUNCHER_READY ');
  });

  it('formats the exact ready line: prefix + one-line JSON {port, assetsDir}', () => {
    const line = formatReadyLine(4321, '/home/user/launcher/assets');
    expect(line).toBe('GAMELAUNCHER_READY {"port":4321,"assetsDir":"/home/user/launcher/assets"}');
    expect(line).toMatch(/^GAMELAUNCHER_READY \{"port":\d+,"assetsDir":"\/[^"]*"\}$/);
    // Single line: no embedded newlines.
    expect(line.includes('\n')).toBe(false);
  });
});
