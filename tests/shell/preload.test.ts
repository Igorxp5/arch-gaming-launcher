/**
 * Contract tests for the sandboxed preload bridge (U09b).
 *
 * The preload is a CommonJS script executed by Electron inside the sandboxed
 * renderer, so it is evaluated here in a `node:vm` context with stubbed
 * `electron` / `location` / `process`: exactly the surface it exposes to the
 * main world, and nothing else.
 */
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

import { describe, expect, it } from 'vitest';

interface Bridge {
  wsUrl: string | null;
  quit: () => void;
  raise: () => void;
  lower: () => void;
}

const PRELOAD_URL = new URL('../../src/shell/preload.js', import.meta.url);

interface RunResult {
  exposed: Record<string, unknown>;
  sent: string[];
  requiredModules: string[];
}

function runPreload(
  env: Record<string, string>,
  search: string,
  options: { withLocation?: boolean } = {},
): RunResult {
  const exposed: Record<string, unknown> = {};
  const sent: string[] = [];
  const requiredModules: string[] = [];

  const sandbox: Record<string, unknown> = {
    require: (name: string) => {
      requiredModules.push(name);
      if (name !== 'electron') throw new Error(`sandboxed preload may not require '${name}'`);
      return {
        contextBridge: {
          exposeInMainWorld: (key: string, value: unknown) => {
            exposed[key] = value;
          },
        },
        ipcRenderer: { send: (channel: string) => void sent.push(channel) },
      };
    },
    process: { env },
    URLSearchParams,
    URL,
    console,
  };
  if (options.withLocation !== false) sandbox['location'] = { search };

  vm.runInContext(readFileSync(PRELOAD_URL, 'utf8'), vm.createContext(sandbox), {
    filename: 'preload.js',
  });
  return { exposed, sent, requiredModules };
}

const bridgeOf = (run: RunResult): Bridge => run.exposed['__GL_BRIDGE'] as Bridge;

describe('preload bridge', () => {
  it('exposes only __GL_BRIDGE with wsUrl, quit, raise and lower, and needs nothing but electron', () => {
    const run = runPreload({ GAMELAUNCHER_WS_PORT: '41234' }, '');
    expect(Object.keys(run.exposed)).toEqual(['__GL_BRIDGE']);
    expect(Object.keys(bridgeOf(run)).sort()).toEqual(['lower', 'quit', 'raise', 'wsUrl']);
    expect(run.requiredModules).toEqual(['electron']);
  });

  it('builds the ws url from GAMELAUNCHER_WS_PORT (no hard-coded port)', () => {
    expect(bridgeOf(runPreload({ GAMELAUNCHER_WS_PORT: '41234' }, '')).wsUrl).toBe(
      'ws://127.0.0.1:41234',
    );
  });

  it('ignores a non-numeric port and falls back to the query parameter', () => {
    expect(bridgeOf(runPreload({ GAMELAUNCHER_WS_PORT: 'not-a-port' }, '?ws=127.0.0.1:5555')).wsUrl).toBe(
      'ws://127.0.0.1:5555',
    );
    expect(bridgeOf(runPreload({}, 'ws=127.0.0.1:5555')).wsUrl).toBe('ws://127.0.0.1:5555');
    expect(bridgeOf(runPreload({}, '?ws=wss://example.org:9911')).wsUrl).toBe(
      'wss://example.org:9911',
    );
  });

  it('exposes null when neither source is usable', () => {
    expect(bridgeOf(runPreload({}, '')).wsUrl).toBeNull();
    expect(bridgeOf(runPreload({}, '?ws=')).wsUrl).toBeNull();
    expect(bridgeOf(runPreload({}, '?ws=://:')).wsUrl).toBeNull();
    expect(bridgeOf(runPreload({}, '', { withLocation: false })).wsUrl).toBeNull();
  });

  it('quit() is an intent sent over IPC, not a capability', () => {
    const run = runPreload({ GAMELAUNCHER_WS_PORT: '1' }, '');
    bridgeOf(run).quit();
    bridgeOf(run).quit();
    expect(run.sent).toEqual(['shell:quit', 'shell:quit']);
  });

  it('raise() is an intent sent over IPC, and repeated raises are not collapsed', () => {
    const run = runPreload({ GAMELAUNCHER_WS_PORT: '1' }, '');
    bridgeOf(run).raise();
    bridgeOf(run).raise();
    bridgeOf(run).raise();
    expect(run.sent).toEqual(['shell:raise', 'shell:raise', 'shell:raise']);
  });

  it('lower() is an intent sent over IPC and does not touch the raise channel', () => {
    const run = runPreload({ GAMELAUNCHER_WS_PORT: '1' }, '');
    bridgeOf(run).lower();
    bridgeOf(run).lower();
    expect(run.sent).toEqual(['shell:lower', 'shell:lower']);
  });
});
