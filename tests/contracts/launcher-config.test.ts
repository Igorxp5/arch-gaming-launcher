/**
 * F02 launcher.yaml schema tests.
 * Verification: valid config accepted; bad version, unknown keys, malformed
 * rules and vendor without product rejected.
 */
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LAUNCHER_CONFIG,
  LAUNCHER_CONFIG_VERSION,
  parseLauncherConfig,
} from '../../src/contracts';

describe('launcher config schema', () => {
  it('accepts a full valid configuration', () => {
    const result = parseLauncherConfig({
      version: 1,
      server: { port: 8765, dryRun: true },
      logging: { level: 'debug' },
      controller: {
        deny: [{ name: 'DualShock*' }],
        allow: [
          { name: 'vpad*' },
          { vendor: '0x045e', product: '0x028d' },
          { path: '/devices/pci0000:00/0000:00:14.0/usb1/1-3/*' },
        ],
      },
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.server).toEqual({ port: 8765, dryRun: true });
      expect(result.value.logging).toEqual({ level: 'debug' });
      // Hex strings are normalized to numbers.
      expect(result.value.controller.allow[1]).toEqual({ vendor: 0x045e, product: 0x028d });
    }
  });

  it('accepts a minimal config and applies defaults', () => {
    const result = parseLauncherConfig({ version: LAUNCHER_CONFIG_VERSION });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value).toEqual(DEFAULT_LAUNCHER_CONFIG);
      expect(result.value.server).toEqual({ port: 0, dryRun: false });
      expect(result.value.controller).toEqual({ deny: [], allow: [] });
    }
  });

  it('rejects a bad version', () => {
    for (const version of [2, '1', 0, null, undefined]) {
      const result = parseLauncherConfig({ version });
      expect(result.ok, `version=${String(version)}`).toBe(false);
    }
  });

  it('rejects unknown keys at every level', () => {
    const cases: unknown[] = [
      { version: 1, extraTopLevel: true },
      { version: 1, server: { port: 1, nope: 2 } },
      { version: 1, logging: { level: 'info', color: true } },
      { version: 1, controller: { allow: [], deny: [], maybe: [] } },
      { version: 1, controller: { allow: [{ name: 'x', mode: 'strict' }] } },
    ];
    for (const testCase of cases) {
      expect(parseLauncherConfig(testCase).ok, JSON.stringify(testCase)).toBe(false);
    }
  });

  it('rejects bad scalar values', () => {
    const cases: unknown[] = [
      { version: 1, server: { port: -1 } },
      { version: 1, server: { port: 70000 } },
      { version: 1, server: { port: 'not-a-port' } },
      { version: 1, server: { dryRun: 'yes' } },
      { version: 1, logging: { level: 'trace' } },
      { version: 1, controller: { allow: 'vpad*' } },
      'not an object',
      null,
    ];
    for (const testCase of cases) {
      expect(parseLauncherConfig(testCase).ok, JSON.stringify(testCase)).toBe(false);
    }
  });

  it('rejects vendor without product and product without vendor', () => {
    for (const rule of [{ vendor: '0x045e' }, { product: '0x028d' }]) {
      const result = parseLauncherConfig({ version: 1, controller: { allow: [rule] } });
      expect(result.ok, JSON.stringify(rule)).toBe(false);
      if (!result.ok) {
        expect(result.issues.join('\n')).toMatch(/vendor and product must be specified together/);
      }
    }
  });

  it('rejects malformed device match rules', () => {
    const cases: unknown[] = [
      {}, // empty rule matches nothing meaningful
      { name: '' },
      { path: '' },
      { name: 'vpad*', unknownField: 1 },
      { vendor: 'not-hex', product: '0x028d' },
      { vendor: 70000, product: 1 }, // VID out of range
    ];
    for (const rule of cases) {
      expect(
        parseLauncherConfig({ version: 1, controller: { deny: [rule] } }).ok,
        JSON.stringify(rule),
      ).toBe(false);
    }
  });

  it('yields clear issues for a malformed config', () => {
    const result = parseLauncherConfig({ version: 99 });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues.join('\n')).toMatch(/version must be 1/);
    }
  });
});
