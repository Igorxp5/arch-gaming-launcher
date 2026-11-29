/**
 * F02 doc-sync test: every action, event and error code in `src/contracts`
 * is documented in `docs/PROTOCOL.md`, and every protocol-identifier-shaped
 * token the doc references in backticks exists in `src/contracts`.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ACTION_NAMES, ERROR_CODES, EVENT_NAMES } from '../../src/contracts';

const doc = readFileSync(new URL('../../docs/PROTOCOL.md', import.meta.url), 'utf8');

/** Inline backtick tokens (fenced code blocks stripped). */
function inlineBacktickTokens(markdown: string): string[] {
  const withoutFences = markdown.replace(/```[\s\S]*?```/g, '');
  return [...withoutFences.matchAll(/`([^`\n]+)`/g)].map((match) => match[1]);
}

/**
 * Uppercase constants the doc may legitimately reference that are not
 * error codes (signals; env names kept here for when docs grow).
 */
const NON_ERROR_UPPERCASE = new Set([
  'SIGTERM',
  'SIGINT',
  'GAMELAUNCHER_PORT',
  'GAMELAUNCHER_DRY_RUN',
  'GAMELAUNCHER_CONFIG',
  'GAMELAUNCHER_READY',
  'EVIOCGNAME',
  'EVIOCGID',
  'DEVPATH',
  'USB',
  'TCP',
]);

const protocolLowercaseNames = new Set<string>([...ACTION_NAMES, ...EVENT_NAMES]);

describe('docs/PROTOCOL.md ↔ src/contracts sync', () => {
  it('documents every action, event and error code from src/contracts', () => {
    for (const name of [...ACTION_NAMES, ...EVENT_NAMES, ...ERROR_CODES]) {
      expect(doc, `docs/PROTOCOL.md must document \`${name}\``).toContain(`\`${name}\``);
    }
  });

  it('never references an unknown action/event name', () => {
    const strays = inlineBacktickTokens(doc)
      .filter((token) => /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/.test(token))
      .filter((token) => !protocolLowercaseNames.has(token));
    expect(strays, 'lowercase snake_case names in PROTOCOL.md must be contract actions/events').toEqual([]);
  });

  it('never references an unknown error code', () => {
    const strays = inlineBacktickTokens(doc)
      .filter((token) => /^[A-Z][A-Z0-9_]*$/.test(token))
      .filter((token) => !ERROR_CODES.includes(token as never) && !NON_ERROR_UPPERCASE.has(token));
    expect(strays, 'UPPER_CASE names in PROTOCOL.md must be contract error codes').toEqual([]);
  });

  it('documents the envelope field names', () => {
    for (const field of [
      'kind',
      'action',
      'payload',
      'correlationId',
      'event',
      'ok',
      'result',
      'error',
      'code',
      'message',
    ]) {
      expect(doc, `docs/PROTOCOL.md must document envelope field \`${field}\``).toContain(`\`${field}\``);
    }
  });

  it('documents every controller action and phase', () => {
    for (const name of ['left', 'right', 'up', 'down', 'ok', 'back', 'power', 'menu', 'press', 'repeat', 'release']) {
      expect(doc, `docs/PROTOCOL.md must document \`${name}\``).toContain(`\`${name}\``);
    }
  });
});
