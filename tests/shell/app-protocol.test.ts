/**
 * Tests for the `app://` router (U09). The router is pure, so no Electron is
 * needed: the protocol handler is exercised with a fake `protocol` object and
 * the platform `Response` implementation.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { beforeEach, beforeAll, afterAll, describe, expect, it } from 'vitest';

import {
  APP_SCHEME,
  attachAppProtocol,
  buildUiUrl,
  parseRange,
  resolveAppUrl,
} from '../../src/shell/app-protocol.js';

const tempDirs: string[] = [];
let uiDir = '';
let assetsDir = '';

beforeAll(() => {
  const root = mkdtempSync(join(tmpdir(), 'u09-protocol-'));
  tempDirs.push(root);
  uiDir = join(root, 'browser');
  assetsDir = join(root, 'assets');
  mkdirSync(join(uiDir, 'media'), { recursive: true });
  mkdirSync(join(assetsDir, 'covers'), { recursive: true });
  writeFileSync(join(uiDir, 'index.html'), '<!doctype html><app-root></app-root>');
  writeFileSync(join(uiDir, 'main-0123456789abcdef.js'), 'console.log(1);');
  writeFileSync(join(uiDir, 'styles.css'), 'body{}');
  writeFileSync(join(uiDir, 'media', 'font.woff2'), 'wOF2');
  writeFileSync(join(assetsDir, 'covers', 'hades.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0x00, 0x01, 0x02]));
  writeFileSync(join(root, 'secret.txt'), 'never serve me');
});

afterAll(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

/** The router's discriminated result, widened for terse assertions. */
interface Resolved {
  status: number;
  filePath?: string;
  contentType?: string;
  cacheControl?: string;
  reason?: string;
}

function resolve(url: string): Resolved {
  return resolveAppUrl(url, { uiDir, assetsDir });
}

describe('resolveAppUrl — ui mount', () => {
  it('serves index.html for the mount root', () => {
    const result = resolve('app://ui/');
    expect(result).toMatchObject({ status: 200, contentType: 'text/html; charset=utf-8' });
    expect(result.filePath).toBe(join(uiDir, 'index.html'));
  });

  it('serves index.html for the bare host and for /index.html', () => {
    expect(resolve('app://ui').filePath).toBe(join(uiDir, 'index.html'));
    expect(resolve('app://ui/index.html').status).toBe(200);
  });

  it('maps nested ui paths and derives content types', () => {
    expect(resolve('app://ui/styles.css')).toMatchObject({
      status: 200,
      contentType: 'text/css; charset=utf-8',
    });
    expect(resolve('app://ui/media/font.woff2')).toMatchObject({
      status: 200,
      contentType: 'font/woff2',
    });
  });

  it('marks hashed bundles immutable and html as revalidating', () => {
    expect(resolve('app://ui/main-0123456789abcdef.js').cacheControl).toContain('immutable');
    expect(resolve('app://ui/index.html').cacheControl).toBe('no-cache');
    expect(resolve('app://ui/styles.css').cacheControl).toBe('public, max-age=86400');
  });
});

describe('resolveAppUrl — assets mount', () => {
  it('maps app://assets/<key> under the assets dir', () => {
    const result = resolve('app://assets/covers/hades.jpg');
    expect(result).toMatchObject({ status: 200, contentType: 'image/jpeg' });
    expect(result.filePath).toBe(join(assetsDir, 'covers', 'hades.jpg'));
  });

  it('decodes percent-encoded segments', () => {
    expect(resolve('app://assets/covers/hades%202.jpg').filePath).toBe(
      join(assetsDir, 'covers', 'hades 2.jpg'),
    );
  });
});

describe('resolveAppUrl — traversal is refused', () => {
  /**
   * Raw and percent-encoded dot segments: the WHATWG URL parser already
   * normalizes them away, so the request can only ever land INSIDE the mount.
   * Either it misses the file (404) or it serves a file of that same mount —
   * it must never resolve to a path outside it.
   */
  const normalized = [
    'app://assets/../secret.txt',
    'app://assets/covers/../../secret.txt',
    'app://assets/%2e%2e/secret.txt',
    'app://assets/%2E%2E%2fsecret.txt',
    'app://ui/../assets/secret.txt',
    'app://ui/./index.html',
  ];

  it.each(normalized)('%s cannot reach outside its mount', (url) => {
    const result = resolve(url);
    if (result.status === 200) {
      const inside =
        result.filePath!.startsWith(`${uiDir}/`) || result.filePath!.startsWith(`${assetsDir}/`);
      expect(inside, `${url} resolved to ${result.filePath}`).toBe(true);
    } else {
      expect([400, 404]).toContain(result.status);
    }
  });

  /**
   * The router's own guard, exercised with pathnames the URL parser would
   * never produce (defense in depth: a hand-built URL, a future parser, …).
   */
  const guarded = [
    { host: 'assets', pathname: '/../secret.txt' },
    { host: 'assets', pathname: '/covers/../../secret.txt' },
    { host: 'assets', pathname: '/./covers/hades.jpg' },
    { host: 'ui', pathname: '/../server/main.js' },
    { host: 'assets', pathname: '/\0covers/hades.jpg' },
  ];

  it.each(guarded)('the router itself refuses $pathname on $host', (spec) => {
    const forged = { protocol: `${APP_SCHEME}:`, host: spec.host, pathname: spec.pathname } as unknown as URL;
    const result = resolveAppUrl(forged, { uiDir, assetsDir });
    expect(result.status).toBe(400);
  });

  it('refuses unknown app hosts and foreign schemes', () => {
    expect(resolve('app://etc/passwd').status).toBe(404);
    expect(resolve('https://example.com/index.html').status).toBe(400);
    expect(resolve('not a url').status).toBe(400);
  });

  it('has no directory index on the assets mount', () => {
    expect(resolve('app://assets/').status).toBe(404);
  });
});

describe('buildUiUrl', () => {
  it('carries the bound port in the ws query parameter', () => {
    const url = new URL(buildUiUrl(41234));
    expect(url.protocol).toBe(`${APP_SCHEME}:`);
    expect(url.host).toBe('ui');
    expect(url.pathname).toBe('/index.html');
    expect(url.searchParams.get('ws')).toBe('127.0.0.1:41234');
  });
});

describe('parseRange', () => {
  it('serves the whole file without a header or with unsupported syntax', () => {
    expect(parseRange(null, 100)).toEqual({ status: 200 });
    expect(parseRange('', 100)).toEqual({ status: 200 });
    expect(parseRange('bytes=0-1,4-8', 100)).toEqual({ status: 200 });
  });

  it('computes closed, open-ended and suffix ranges', () => {
    expect(parseRange('bytes=0-9', 100)).toEqual({ status: 206, start: 0, end: 9 });
    expect(parseRange('bytes=90-', 100)).toEqual({ status: 206, start: 90, end: 99 });
    expect(parseRange('bytes=-10', 100)).toEqual({ status: 206, start: 90, end: 99 });
    expect(parseRange('bytes=10-500', 100)).toEqual({ status: 206, start: 10, end: 99 });
  });

  it('rejects unsatisfiable ranges', () => {
    expect(parseRange('bytes=100-', 100)).toEqual({ status: 416, reason: 'bytes */100' });
    expect(parseRange('bytes=20-10', 100)).toEqual({ status: 416, reason: 'bytes */100' });
  });
});

// ---------------------------------------------------------------------------
// attachAppProtocol — fake protocol, real Response, real files
// ---------------------------------------------------------------------------

interface FakeRequest {
  url: string;
  headers: { get(name: string): string | null };
}

function makeFakeProtocol() {
  let handler: ((request: FakeRequest) => Promise<unknown>) | null = null;
  const protocol = {
    handle: (_scheme: string, fn: (request: FakeRequest) => Promise<unknown>): void => {
      handler = fn;
    },
  };
  return {
    protocol,
    /** Dispatch a request; throws when the handler was never registered. */
    async request(url: string, headers: Record<string, string> = {}): Promise<Response> {
      expect(handler, 'protocol.handle must have been called').not.toBeNull();
      const response = await handler!({
        url,
        headers: {
          get: (name: string) => {
            const hit = Object.entries(headers).find(
              ([key]) => key.toLowerCase() === name.toLowerCase(),
            );
            return hit ? hit[1] : null;
          },
        },
      });
      return response as Response;
    },
  };
}

describe('attachAppProtocol', () => {
  let fake: ReturnType<typeof makeFakeProtocol>;

  beforeEach(() => {
    fake = makeFakeProtocol();
  });

  function attach() {
    attachAppProtocol({ protocol: fake.protocol }, { uiDir, getAssetsDir: () => assetsDir });
  }

  it('returns the file with content type and cache headers', async () => {
    attach();
    const response = await fake.request('app://assets/covers/hades.jpg');
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('image/jpeg');
    expect(response.headers.get('Cache-Control')).toBe('public, max-age=86400');
    expect(response.headers.get('Accept-Ranges')).toBe('bytes');
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(
      new Uint8Array([0xff, 0xd8, 0xff, 0x00, 0x01, 0x02]),
    );
  });

  it('404s missing files and keeps dot-segment paths inside the mount', async () => {
    attach();
    expect((await fake.request('app://assets/covers/nope.jpg')).status).toBe(404);
    // The URL parser normalized the `..` away: it can only miss inside the mount.
    expect((await fake.request('app://assets/../../../etc/passwd')).status).toBe(404);
    expect((await fake.request('app://unknown/x')).status).toBe(404);
  });

  it('answers single byte ranges with 206 and Content-Range', async () => {
    attach();
    const response = await fake.request('app://assets/covers/hades.jpg', { Range: 'bytes=2-4' });
    expect(response.status).toBe(206);
    expect(response.headers.get('Content-Range')).toBe('bytes 2-4/6');
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([0xff, 0x00, 0x01]));
  });

  it('answers 416 for an unsatisfiable range', async () => {
    attach();
    const response = await fake.request('app://assets/covers/hades.jpg', { Range: 'bytes=99-' });
    expect(response.status).toBe(416);
    expect(response.headers.get('Content-Range')).toBe('bytes */6');
  });

  it('picks up the assets dir per request (server restart)', async () => {
    const other = makeFakeProtocol();
    let current = assetsDir;
    attachAppProtocol({ protocol: other.protocol }, { uiDir, getAssetsDir: () => current });
    expect((await other.request('app://assets/covers/hades.jpg')).status).toBe(200);
    current = join(tmpdir(), 'u09-assets-that-does-not-exist');
    expect((await other.request('app://assets/covers/hades.jpg')).status).toBe(404);
  });
});
