import { useState } from 'react';

import { photoSources, type PhotoCrop, type PhotoName } from '../brand';
import './imagery.css';

/**
 * One decorative CDN photo from brand.config.json, for working screens. It
 * fades in and settles once (finished well inside five seconds, so nothing
 * keeps moving beside the work). It never blocks a task: it loads lazily at
 * low priority, is skipped when the device saves data, and falls back to a
 * quiet surface if the CDN is slow, blocked or down.
 */
export function Photo({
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
  const [state, setState] = useState<'loading' | 'loaded' | 'failed'>(
    'loading',
  );
  const source =
    state === 'failed' ? undefined : photoSources(name, crop).at(0);
  const width = crop.widths[crop.widths.length - 1]!;
  return (
    <div
      className={`photo ${className}`}
      data-photo-state={
        !source ? 'fallback' : state === 'loaded' ? 'image' : 'loading'
      }
      aria-hidden="true"
    >
      {source && (
        <img
          className="photo-image"
          src={source.src}
          srcSet={source.srcSet}
          sizes={sizes}
          alt=""
          width={width}
          height={Math.round(width / crop.ratio)}
          loading="lazy"
          fetchPriority="low"
          decoding="async"
          referrerPolicy="no-referrer"
          crossOrigin="anonymous"
          onLoad={() => setState('loaded')}
          onError={() => setState('failed')}
        />
      )}
    </div>
  );
}
