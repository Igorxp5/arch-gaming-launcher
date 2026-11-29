/**
 * The `app://` protocol for the Electron shell (U09).
 *
 * Two read-only, sandboxed mounts:
 *  - `app://ui/<path>`      → `dist/ui/browser` (the built Angular app;
 *                             `app://ui/` serves `index.html`);
 *  - `app://assets/<key>`   → `<assetsDir>/<key>` (the directory the server
 *                             reported in its ready handshake, matching
 *                             `ASSET_URL_PREFIX` in `src/contracts/assets.ts`).
 *
 * The router ({@link resolveAppUrl}) is a PURE function — no Electron imports —
 * so it is unit-testable (including path-traversal rejection). Only
 * {@link attachAppProtocol} touches Electron's `protocol` object.
 *
 * Range requests are answered for single `bytes=` ranges, which is what
 * Chromium may ask for when loading large images.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';

/** The custom scheme this module registers. */
export const APP_SCHEME = 'app';
/** Host that serves the built UI. */
export const UI_HOST = 'ui';
/** Host that serves the server's asset directory. */
export const ASSETS_HOST = 'assets';

/** Extension → Content-Type table (no `mime` dependency). */
export const MIME_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
});

/**
 * Call BEFORE `app.whenReady()`: the scheme must be privileged for Chromium to
 * treat `app://` as a standard, secure scheme that `protocol.handle` can serve.
 *
 * @param {{ registerSchemesAsPrivileged: (specs: unknown[]) => void }} protocol
 */
export function registerAppSchemePrivileges(protocol) {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: APP_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportStandardSchemeProcessor: true,
        supportRangeHeaders: true,
        stream: true,
      },
    },
  ]);
}

/**
 * URL the shell loads. The bound port is ALSO passed here as the `ws` query
 * parameter — the sandboxed preload (`preload.js`) uses it as a fallback
 * source when `GAMELAUNCHER_WS_PORT` is unavailable. The renderer itself never
 * reads the URL: it only sees `window.__GL_BRIDGE`.
 *
 * @param {number} port
 * @param {string} [host]
 * @returns {string}
 */
export function buildUiUrl(port, host = '127.0.0.1') {
  const url = new URL(`${APP_SCHEME}://${UI_HOST}/index.html`);
  url.searchParams.set('ws', `${host}:${port}`);
  return url.toString();
}

/**
 * Route an `app://` URL to a file on disk. Pure and side-effect free.
 *
 * @param {string | URL} url
 * @param {{ uiDir: string, assetsDir: string }} dirs
 * @returns {{ status: 200, filePath: string, contentType: string, cacheControl: string }
 *          | { status: 400 | 404, reason: string }}
 */
export function resolveAppUrl(url, dirs) {
  let parsed;
  try {
    parsed = typeof url === 'string' ? new URL(url) : url;
  } catch {
    return { status: 400, reason: 'unparseable url' };
  }
  if (parsed.protocol !== `${APP_SCHEME}:`) {
    return { status: 400, reason: `not an ${APP_SCHEME}:// url` };
  }

  const base =
    parsed.host === UI_HOST ? dirs.uiDir : parsed.host === ASSETS_HOST ? dirs.assetsDir : null;
  if (base === null || base === undefined || base === '') {
    return { status: 404, reason: `unknown ${APP_SCHEME} host '${parsed.host}'` };
  }

  let decoded;
  try {
    decoded = decodeURIComponent(parsed.pathname);
  } catch {
    return { status: 400, reason: 'invalid percent-encoding' };
  }
  if (decoded.includes('\0')) {
    return { status: 400, reason: 'nul byte in path' };
  }

  const segments = decoded.split('/').filter((segment) => segment.length > 0);
  if (segments.some((segment) => segment === '..' || segment === '.')) {
    return { status: 400, reason: 'path traversal is not allowed' };
  }

  // `app://ui/` (and any directory-ish path) serves index.html; the asset
  // mount has no directory index.
  if (parsed.host === UI_HOST && (segments.length === 0 || decoded.endsWith('/'))) {
    segments.push('index.html');
  }
  if (segments.length === 0) {
    return { status: 404, reason: 'empty path' };
  }

  const filePath = path.resolve(base, ...segments);
  const relative = path.relative(base, filePath);
  if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) {
    return { status: 400, reason: 'path escapes the mounted directory' };
  }

  const extension = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[extension] ?? 'application/octet-stream';

  // Angular hashes production output filenames (`main-ABC12345.js`): those are
  // immutable. HTML must always revalidate; everything else caches for a day.
  let cacheControl = 'public, max-age=86400';
  if (extension === '.html') {
    cacheControl = 'no-cache';
  } else if (parsed.host === UI_HOST && /(?:^|[.-])[0-9a-f]{16,}\.js$/.test(path.basename(filePath))) {
    cacheControl = 'public, max-age=31536000, immutable';
  }

  return { status: 200, filePath, contentType, cacheControl };
}

/**
 * Parse a single `Range: bytes=...` header.
 *
 * @param {string | null | undefined} header
 * @param {number} size total byte size of the file
 * @returns {{ status: 200 } | { status: 206, start: number, end: number } | { status: 416, reason: string }}
 */
export function parseRange(header, size) {
  if (header === null || header === undefined || header.trim().length === 0) {
    return { status: 200 };
  }
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (match === null || (match[1] === '' && match[2] === '')) {
    return { status: 200 }; // unsupported/unsatisfiable syntax: serve the whole file
  }
  const [, rawStart, rawEnd] = match;
  let start;
  let end;
  if (rawStart === '') {
    const suffix = Number.parseInt(rawEnd, 10);
    if (!Number.isFinite(suffix) || suffix <= 0) return { status: 200 };
    start = Math.max(size - suffix, 0);
    end = size - 1;
  } else {
    start = Number.parseInt(rawStart, 10);
    end = rawEnd === '' ? size - 1 : Math.min(Number.parseInt(rawEnd, 10), size - 1);
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) {
    return { status: 416, reason: `bytes */${size}` };
  }
  return { status: 206, start, end };
}

/**
 * Register the `app` scheme handler. Call AFTER `app.whenReady()` and once the
 * server handshake produced an assets directory (`getAssetsDir` is called per
 * request so a restart with a different assets dir is picked up).
 *
 * @param {{ protocol: { handle: (scheme: string, handler: (request: any) => Promise<unknown>) => void }, Response?: typeof Response }} electronParts
 * @param {{ uiDir: string, getAssetsDir: () => string }} config
 */
export function attachAppProtocol({ protocol, Response: ResponseCtor = globalThis.Response }, config) {
  protocol.handle(APP_SCHEME, async (request) => {
    const target = resolveAppUrl(request.url, {
      uiDir: config.uiDir,
      assetsDir: config.getAssetsDir(),
    });
    if (target.status !== 200) {
      return textResponse(ResponseCtor, target.status === 404 ? 'Not found' : 'Bad request', target.status);
    }

    let body;
    try {
      body = await readFile(target.filePath);
    } catch (error) {
      const code = /** @type {NodeJS.ErrnoException} */ (error).code;
      const status = code === 'ENOENT' || code === 'ENOTDIR' || code === 'EISDIR' ? 404 : 500;
      return textResponse(ResponseCtor, status === 404 ? 'Not found' : 'Internal error', status);
    }

    const range = parseRange(request.headers?.get?.('range'), body.byteLength);
    if (range.status === 416) {
      return textResponse(ResponseCtor, 'Range not satisfiable', 416, {
        'Content-Range': range.reason,
        'Accept-Ranges': 'bytes',
      });
    }

    const payload = range.status === 206 ? body.subarray(range.start, range.end + 1) : body;
    const headers = {
      'Content-Type': target.contentType,
      'Content-Length': String(payload.byteLength),
      'Cache-Control': target.cacheControl,
      'Accept-Ranges': 'bytes',
    };
    if (range.status === 206) {
      headers['Content-Range'] = `bytes ${range.start}-${range.end}/${body.byteLength}`;
    }
    return new ResponseCtor(payload, { status: range.status, headers });
  });
}

function textResponse(ResponseCtor, text, status, extraHeaders = {}) {
  return new ResponseCtor(text, {
    status,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', ...extraHeaders },
  });
}
