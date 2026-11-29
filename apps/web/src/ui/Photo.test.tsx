import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Photo } from './Photo';

const crop = { ratio: 2.4, widths: [480, 720, 1080] };
const renderPhoto = () => {
  const { container } = render(
    <Photo name="access" crop={crop} sizes="100vw" className="access-band" />,
  );
  return container.querySelector('.photo')!;
};

afterEach(() => {
  cleanup();
  delete (navigator as { connection?: unknown }).connection;
});

describe('decorative photo', () => {
  it('loads a lazy, private image that assistive technology skips', () => {
    const frame = renderPhoto();
    const image = frame.querySelector('img')!;
    expect(frame).toHaveAttribute('aria-hidden', 'true');
    expect(frame).toHaveAttribute('data-photo-state', 'loading');
    expect(image).toHaveAttribute('alt', '');
    expect(image).toHaveAttribute('loading', 'lazy');
    expect(image).toHaveAttribute('referrerpolicy', 'no-referrer');
    expect(image).toHaveAttribute('crossorigin', 'anonymous');
    expect(image).toHaveAttribute('width', '1080');
    expect(image).toHaveAttribute('height', '450');
    fireEvent.load(image);
    expect(frame).toHaveAttribute('data-photo-state', 'image');
  });

  it('falls back quietly when the CDN fails', () => {
    const frame = renderPhoto();
    fireEvent.error(frame.querySelector('img')!);
    expect(frame).toHaveAttribute('data-photo-state', 'fallback');
    expect(frame.querySelector('img')).toBeNull();
  });

  it('requests nothing on a device that saves data', () => {
    Object.defineProperty(navigator, 'connection', {
      configurable: true,
      value: { saveData: true },
    });
    const frame = renderPhoto();
    expect(frame).toHaveAttribute('data-photo-state', 'fallback');
    expect(frame.querySelector('img')).toBeNull();
  });
});
