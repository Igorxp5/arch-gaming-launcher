/**
 * F02 device match rule tests: validation, glob matching, AND/OR semantics
 * and the pure accept decision reused by S05.
 */
import { describe, expect, it } from 'vitest';
import {
  deviceMatchesRule,
  deviceMatchesRules,
  globMatch,
  isDeviceAccepted,
  validateDeviceMatchRule,
  type InputDeviceIdentity,
} from '../../src/contracts';

const vpad: InputDeviceIdentity = {
  name: 'vpad Slot 1',
  vendor: 0x1234,
  product: 0x5678,
  path: '/devices/virtual/input/input7',
};

const logitech: InputDeviceIdentity = {
  name: 'Logitech Dual Action',
  vendor: 0x046d,
  product: 0xc216,
  path: '/devices/pci0000:00/0000:00:14.0/usb1/1-3/1-3:1.0/input/input5',
};

const xbox: InputDeviceIdentity = {
  name: 'Microsoft X-Box 360 pad',
  vendor: 0x045e,
  product: 0x028d,
  path: '/devices/pci0000:00/0000:00:14.0/usb1/1-2/1-2:1.0/input/input3',
};

describe('validateDeviceMatchRule', () => {
  it('accepts valid rules and normalizes hex ids', () => {
    for (const rule of [
      { name: 'vpad*' },
      { vendor: '0x045e', product: '0x028d' },
      { vendor: '045e', product: '028d' },
      { vendor: 0x045e, product: 0x028d },
      { path: '/devices/pci*/*' },
      { name: 'x*', vendor: '0x045e', product: '0x028d', path: '/devices/virtual/*' },
    ]) {
      expect(validateDeviceMatchRule(rule).ok, JSON.stringify(rule)).toBe(true);
    }
    const parsed = validateDeviceMatchRule({ vendor: '0x045e', product: '0x028d' });
    expect(parsed.ok && parsed.value).toEqual({ vendor: 0x045e, product: 0x028d });
  });

  it('rejects vendor without product (and vice versa) and malformed rules', () => {
    for (const rule of [
      { vendor: '0x045e' },
      { product: '0x028d' },
      {},
      { name: '' },
      { vendor: 'zzzz', product: '0x028d' },
      { name: 'vpad*', extra: 1 },
    ]) {
      expect(validateDeviceMatchRule(rule).ok, JSON.stringify(rule)).toBe(false);
    }
    const result = validateDeviceMatchRule({ vendor: '0x045e' });
    expect(!result.ok && result.issues.join(' ')).toMatch(/must be specified together/);
  });
});

describe('globMatch', () => {
  it('is case-insensitive and supports * and ?', () => {
    expect(globMatch('vpad*', 'vpad Slot 1')).toBe(true);
    expect(globMatch('VPAD*', 'vpad Slot 1')).toBe(true);
    expect(globMatch('?Vpad', ' vpad')).toBe(true);
    expect(globMatch('vpad?', 'vpad')).toBe(false);
    expect(globMatch('vpad*', 'Logitech Dual Action')).toBe(false);
    expect(globMatch('/devices/pci*/*', '/devices/pci0000:00/x/y')).toBe(true);
    // Special characters stay literal.
    expect(globMatch('pad+ (x)', 'pad+ (x)')).toBe(true);
    expect(globMatch('a.c', 'abc')).toBe(false);
  });
});

describe('deviceMatchesRule / deviceMatchesRules', () => {
  it('ANDs fields inside one rule', () => {
    expect(deviceMatchesRule(vpad, { name: 'vpad*', vendor: 0x1234, product: 0x5678 })).toBe(true);
    expect(deviceMatchesRule(vpad, { name: 'vpad*', vendor: 0x1234, product: 0x9999 })).toBe(false);
    expect(deviceMatchesRule(vpad, { name: 'other*', vendor: 0x1234, product: 0x5678 })).toBe(false);
  });

  it('ORs multiple rules and treats an empty list as no match', () => {
    expect(deviceMatchesRules(xbox, [{ name: 'nope*' }, { vendor: 0x045e, product: 0x028d }])).toBe(true);
    expect(deviceMatchesRules(xbox, [])).toBe(false);
  });

  it('does not match VID/PID rules against devices with unknown ids', () => {
    const unknownIds: InputDeviceIdentity = { name: 'mystery', vendor: null, product: null, path: null };
    expect(deviceMatchesRule(unknownIds, { vendor: 0x045e, product: 0x028d })).toBe(false);
    expect(deviceMatchesRule(unknownIds, { path: '*' })).toBe(false);
    expect(deviceMatchesRule(unknownIds, { name: 'Mystery' })).toBe(true);
  });
});

describe('isDeviceAccepted', () => {
  it('deny wins over allow', () => {
    expect(
      isDeviceAccepted(vpad, { allow: [{ name: 'vpad*' }], deny: [{ name: 'vpad Slot 1' }] }),
    ).toBe(false);
  });

  it('empty allow fails open; non-empty allow filters', () => {
    expect(isDeviceAccepted(vpad, { allow: [], deny: [] })).toBe(true);
    expect(isDeviceAccepted(logitech, { allow: [], deny: [] })).toBe(true);
    expect(isDeviceAccepted(vpad, { allow: [{ name: 'vpad*' }], deny: [] })).toBe(true);
    expect(isDeviceAccepted(logitech, { allow: [{ name: 'vpad*' }], deny: [] })).toBe(false);
  });

  it('matches vendor/product only when both equal', () => {
    const rules = { allow: [{ name: 'x*' }, { vendor: 0x045e, product: 0x028d }], deny: [] };
    expect(isDeviceAccepted(xbox, rules)).toBe(true);
    expect(isDeviceAccepted({ ...xbox, product: 0x028e }, rules)).toBe(false);
  });
});
