/**
 * Hygiene guard for U03 chrome components: components must never reach for
 * global DOM state (`getElementById`, `document.querySelector`, …) — all
 * state arrives through signals/inputs, per AGENTS.md §7.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const COMPONENTS_DIR = join(process.cwd(), 'src', 'ui', 'app', 'components');

function collectTsFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const absolute = join(dir, entry);
    if (statSync(absolute).isDirectory()) return collectTsFiles(absolute);
    return entry.endsWith('.ts') ? [absolute] : [];
  });
}

const GLOBAL_DOM_PATTERNS = [
  /\bdocument\s*\./,
  /\bgetElementById\s*\(/,
  /\bquerySelector(All)?\s*\(/,
  /\bgetElementsBy(Name|ClassName|TagName)\s*\(/,
  /\bwindow\s*\./,
];

describe('component sources use no global DOM lookups', () => {
  const files = collectTsFiles(COMPONENTS_DIR);

  it('finds the U03 component sources to check', () => {
    expect(files.length).toBeGreaterThanOrEqual(3);
  });

  it.each(files)('%s contains no global DOM access', (file) => {
    const source = readFileSync(file, 'utf8');
    const violations = GLOBAL_DOM_PATTERNS.filter((pattern) => pattern.test(source)).map(
      (pattern) => `${file}: matches ${pattern}`,
    );
    expect(violations).toEqual([]);
  });
});
