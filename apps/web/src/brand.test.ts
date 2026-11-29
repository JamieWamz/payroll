import { afterEach, describe, expect, it } from 'vitest';
import nginx from '../docker/default.conf?raw';
import { brand, photoSources, type BrandConfig } from './brand';

const crop = { ratio: 2, widths: [400, 800] };
const imagery = (
  changes: Partial<BrandConfig['imagery']>,
): BrandConfig['imagery'] => ({ ...brand.imagery, ...changes });

afterEach(() => {
  delete (navigator as { connection?: unknown }).connection;
});

describe('CDN photos', () => {
  it('asks the CDN for responsive crops of fixed photos only', () => {
    const sources = photoSources('access', crop);
    expect(sources).toHaveLength(brand.imagery.photos.access.length);
    const base = `${brand.imagery.cdn}/${brand.imagery.photos.access[0]!.id}?auto=format&fit=crop&crop=faces,center&q=70`;
    expect(sources[0]).toEqual({
      src: `${base}&w=400&h=200`,
      srcSet: `${base}&w=400&h=200 400w, ${base}&w=800&h=400 800w`,
    });
  });

  it('gives every placement at least one photo', () => {
    for (const name of ['access', 'setup', 'about'] as const)
      expect(photoSources(name, crop).length).toBeGreaterThan(0);
    expect(photoSources('access', crop).length).toBeGreaterThan(1);
  });

  it('turns off when disabled or misconfigured', () => {
    expect(photoSources('access', crop, imagery({ enabled: false }))).toEqual(
      [],
    );
    for (const cdn of [
      'http://images.unsplash.com',
      'https://images.unsplash.com/photos',
      'https://user:secret@images.unsplash.com',
      'javascript:alert(1)',
      '',
    ])
      expect(photoSources('access', crop, imagery({ cdn }))).toEqual([]);
  });

  it('skips a photo id that could carry anything but a photo', () => {
    const sources = photoSources(
      'access',
      crop,
      imagery({
        photos: {
          ...brand.imagery.photos,
          access: [
            { id: '../account?email=x', description: '' },
            brand.imagery.photos.access[0]!,
          ],
        },
      }),
    );
    expect(sources).toHaveLength(1);
    expect(sources[0]!.src).toContain(brand.imagery.photos.access[0]!.id);
  });

  it('downloads nothing when the device asks to save data', () => {
    Object.defineProperty(navigator, 'connection', {
      configurable: true,
      value: { saveData: true },
    });
    expect(photoSources('access', crop)).toEqual([]);
  });

  it('uses a CDN the deployed content security policy allows', () => {
    const imageSources = /img-src ([^;]+);/.exec(nginx)?.[1]?.split(' ');
    expect(imageSources).toContain(brand.imagery.cdn);
    expect(nginx).toContain("script-src 'self';");
    expect(nginx).toContain("connect-src 'self';");
  });
});
