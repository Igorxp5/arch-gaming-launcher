/**
 * Architecture guard: `src/ui` components (anything outside `app/core/` and
 * the `AppComponent` composition root) must never import the WebSocket
 * transport, and nothing in `src/ui` may import `src/server`.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const UI_ROOT = join(process.cwd(), 'src', 'ui') + '/';

/** Files allowed to touch the transport (composition layer only). */
const TRANSPORT_ALLOWED = [
  'main.ts', // bootstrap composition root: provides SOCKET_URL from the shell's `?ws=` param (U09)
  'app/core/ws-client.service.ts',
  'app/core/bridge.service.ts',
  'app/core/effects.service.ts',
  'app/app.component.ts',
];

function collectTsFiles(dir: string, base = ''): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const relative = base === '' ? entry : `${base}/${entry}`;
    const absolute = `${dir}${entry}`;
    if (statSync(absolute).isDirectory()) return collectTsFiles(`${absolute}/`, relative);
    return entry.endsWith('.ts') && !entry.endsWith('.spec.ts') ? [relative] : [];
  });
}

/** Extract module specifiers from import/export-from statements. */
function importedModules(source: string): string[] {
  const patterns = [
    /import\s+[^'"]*?from\s*['"]([^'"]+)['"]/g,
    /import\s+['"]([^'"]+)['"]/g,
    /export\s+[^'"]*?from\s*['"]([^'"]+)['"]/g,
  ];
  return patterns.flatMap((pattern) => [...source.matchAll(pattern)].map((m) => m[1]!));
}

describe('src/ui import boundaries', () => {
  const files = collectTsFiles(UI_ROOT);

  it('finds the ui sources to check', () => {
    expect(files.length).toBeGreaterThan(0);
  });

  it.each(files)('%s only imports from ui/contracts/allowlisted modules', (file) => {
    const modules = importedModules(readFileSync(`${UI_ROOT}${file}`, 'utf8'));
    const violations: string[] = [];

    for (const specifier of modules) {
      if (specifier.includes('src/server') || /(\.\.\/)+server(\/|['"])/.test(specifier)) {
        violations.push(`${file}: imports server module '${specifier}'`);
      }
      const touchesTransport = /ws-client/.test(specifier);
      if (touchesTransport && !TRANSPORT_ALLOWED.includes(file)) {
        violations.push(`${file}: imports transport '${specifier}' outside the composition layer`);
      }
    }

    expect(violations).toEqual([]);
  });
});
