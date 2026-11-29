/**
 * F02 asset URL helper tests.
 */
import { describe, expect, it } from 'vitest';
import { ASSET_URL_PREFIX, backgroundUrl, buildAssetUrl, coverUrl } from '../../src/contracts';

describe('buildAssetUrl', () => {
  it('builds app://assets/ URLs from asset keys', () => {
    expect(buildAssetUrl('cover', 'covers/hades.jpg')).toBe('app://assets/covers/hades.jpg');
    expect(buildAssetUrl('background', 'backgrounds/hades.jpg')).toBe(
      'app://assets/backgrounds/hades.jpg',
    );
    expect(buildAssetUrl('cover', './covers/x.png')).toBe('app://assets/covers/x.png');
  });

  it('percent-encodes segments but keeps path separators', () => {
    expect(buildAssetUrl('cover', 'covers/shadow of the colossus.jpg')).toBe(
      'app://assets/covers/shadow%20of%20the%20colossus.jpg',
    );
  });

  it('rejects empty, absolute and traversing keys', () => {
    for (const key of ['', '   ', '/etc/passwd', '/../etc/passwd', 'covers/../../etc/passwd', 'C:\\windows']) {
      expect(() => buildAssetUrl('cover', key), key).toThrow();
    }
  });
});

describe('coverUrl / backgroundUrl', () => {
  it('returns URLs for present assets and null for absent ones', () => {
    expect(coverUrl({ cover: 'covers/a.jpg' })).toBe('app://assets/covers/a.jpg');
    expect(backgroundUrl({ background: 'bg/a.jpg' })).toBe('app://assets/bg/a.jpg');
    expect(coverUrl({ cover: null })).toBeNull();
    expect(backgroundUrl({ background: null })).toBeNull();
  });

  it('exposes the prefix used by the Electron shell registration', () => {
    expect(ASSET_URL_PREFIX).toBe('app://assets/');
  });
});
