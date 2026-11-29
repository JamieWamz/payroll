import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { brand } from '../brand';
import { PhotoSlideshow } from './PhotoSlideshow';

const photoCount = brand.imagery.photos.access.length;

const show = () =>
  render(
    <PhotoSlideshow
      name="access"
      className="access-band"
      crop={{ ratio: 2.4, widths: [480, 720] }}
      sizes="100vw"
    />,
  );
const frame = () => document.querySelector<HTMLElement>('.slideshow')!;
const slides = () => [...document.querySelectorAll<HTMLElement>('.slide')];
const current = () =>
  document.querySelector<HTMLElement>('.slide[data-slide="current"]');
const load = (index: number) =>
  fireEvent.load(slides()[index]!.querySelector('img')!);
const wait = (ms: number) =>
  act(() => {
    vi.advanceTimersByTime(ms);
  });

function reduceMotion(matches: boolean) {
  vi.stubGlobal(
    'matchMedia',
    (query: string) =>
      ({
        matches: query.includes('reduce') && matches,
        media: query,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      }) as unknown as MediaQueryList,
  );
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('sign-in photo slideshow', () => {
  it('has several photos to show', () => {
    expect(photoCount).toBeGreaterThan(1);
  });

  it('shows one photo first and downloads the next only once it shows', () => {
    reduceMotion(false);
    show();
    expect(frame()).toHaveAttribute('aria-hidden', 'true');
    expect(frame()).toHaveAttribute('data-photo-state', 'loading');
    expect(slides()).toHaveLength(1);

    load(0);
    expect(frame()).toHaveAttribute('data-photo-state', 'image');
    expect(current()).toBe(slides()[0]);
    expect(slides()).toHaveLength(2);
    expect(slides()[0]!.querySelector('img')).toHaveAttribute(
      'referrerpolicy',
      'no-referrer',
    );
  });

  it('crossfades to the next photo every few seconds, never to one still downloading', () => {
    reduceMotion(false);
    show();
    load(0);
    wait(7000);
    expect(current()).toBe(slides()[0]);

    load(1);
    wait(7000);
    expect(current()).toBe(slides()[1]);
    expect(slides()[0]).toHaveAttribute('data-slide', 'previous');
    expect(slides()).toHaveLength(3);
  });

  it('skips a photo the CDN cannot serve', () => {
    reduceMotion(false);
    show();
    fireEvent.error(slides()[0]!.querySelector('img')!);
    expect(frame()).toHaveAttribute('data-photo-state', 'loading');
    load(0);
    expect(frame()).toHaveAttribute('data-photo-state', 'image');
    expect(current()?.querySelector('img')?.getAttribute('src')).toContain(
      brand.imagery.photos.access[1]!.id,
    );
  });

  it('holds one still photo for people who ask for less motion', () => {
    reduceMotion(true);
    show();
    load(0);
    wait(30000);
    expect(frame()).toHaveAttribute('data-moving', 'false');
    expect(slides()).toHaveLength(1);
    expect(current()).toBe(slides()[0]);
  });
});
