import { useEffect, useState } from 'react';

import { photoSources, type PhotoCrop, type PhotoName } from '../brand';
import { usePageVisible, usePrefersReducedMotion } from './motion';
import './imagery.css';

/** How long each photo shows before the next fades in. */
const SLIDE_MS = 7000;

/**
 * Sign-in and sign-up photography. Each photo drifts slowly while it shows,
 * then crossfades into the next. The motion is decorative: it never runs for
 * people who ask their device for less motion and rests while the tab is in
 * the background. By the product owner's decision there is no pause control
 * (a recorded WCAG 2.2.2 exception, see docs/design/README.md). The next
 * photo downloads only while the current one shows: a phone pays for one
 * photo before it can sign in, and Save-Data skips photos entirely.
 */
export function PhotoSlideshow({
  name,
  crop,
  sizes,
  className = '',
}: {
  name: PhotoName;
  crop: PhotoCrop;
  sizes: string;
  className?: string;
}) {
  const sources = photoSources(name, crop);
  const reducedMotion = usePrefersReducedMotion();
  const pageVisible = usePageVisible();
  const [current, setCurrent] = useState(0);
  const [previous, setPrevious] = useState<number>();
  const [loaded, setLoaded] = useState<ReadonlySet<number>>(() => new Set());
  const [broken, setBroken] = useState<ReadonlySet<number>>(() => new Set());
  // Another turn for the current photo while the next is still downloading.
  const [turn, setTurn] = useState(0);

  const working = sources.flatMap((_, index) =>
    broken.has(index) ? [] : [index],
  );
  const following = (index: number, pool = working) =>
    pool.find((candidate) => candidate > index) ?? pool[0] ?? index;
  const upcoming = following(current);
  const showing = loaded.has(current) && !broken.has(current);
  const moving = !reducedMotion && working.length > 1;
  const state =
    working.length === 0 ? 'fallback' : showing ? 'image' : 'loading';
  const width = crop.widths[crop.widths.length - 1]!;

  const rendered = (index: number) =>
    !broken.has(index) &&
    (index === current ||
      index === previous ||
      loaded.has(index) ||
      (moving && showing && index === upcoming));

  const playing = moving && showing && pageVisible;
  useEffect(() => {
    if (!playing) return;
    const timer = window.setTimeout(() => {
      if (upcoming !== current && loaded.has(upcoming)) {
        setPrevious(current);
        setCurrent(upcoming);
      } else {
        setTurn((value) => value + 1);
      }
    }, SLIDE_MS);
    return () => window.clearTimeout(timer);
  }, [playing, current, upcoming, loaded, turn]);

  const fail = (index: number) => {
    setBroken((set) => new Set(set).add(index));
    if (index === current)
      setCurrent(
        following(
          index,
          working.filter((candidate) => candidate !== index),
        ),
      );
  };

  return (
    <div
      className={`photo slideshow ${className}`}
      data-photo-state={state}
      data-moving={moving ? 'true' : 'false'}
      aria-hidden="true"
    >
      <div className="slideshow-frames">
        {sources.map((source, index) =>
          rendered(index) ? (
            <div
              key={index}
              className="slide"
              data-slide={
                index === current && showing
                  ? 'current'
                  : index === previous
                    ? 'previous'
                    : undefined
              }
            >
              <img
                src={source.src}
                srcSet={source.srcSet}
                sizes={sizes}
                alt=""
                width={width}
                height={Math.round(width / crop.ratio)}
                loading={index === 0 ? 'lazy' : 'eager'}
                fetchPriority="low"
                decoding="async"
                referrerPolicy="no-referrer"
                crossOrigin="anonymous"
                onLoad={() => setLoaded((set) => new Set(set).add(index))}
                onError={() => fail(index)}
              />
            </div>
          ) : null,
        )}
      </div>
    </div>
  );
}
