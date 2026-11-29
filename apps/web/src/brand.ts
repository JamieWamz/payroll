// Every product, maker and logo name in the UI comes from brand.config.json.
// Swap the accent colour, logo or photos there; no component code changes needed.
import config from '../../../brand.config.json';

export type PhotoName = 'access' | 'setup' | 'about';

export interface PhotoEntry {
  /** Unsplash photo id, e.g. "photo-1531482615713-2afd69097998". */
  id: string;
  /** What the photo shows, for whoever swaps it (photos are decorative). */
  description: string;
}

export interface BrandConfig {
  productName: string;
  makerName: string;
  makerShortName: string;
  attribution: string;
  tagline: string;
  /** Full logo and mark, each with a reversed version for dark mode. */
  logo: {
    src: string | null;
    srcReversed?: string;
    mark?: string;
    markReversed?: string;
    alt: string;
  };
  /** The maker's logo beside the attribution (decorative: the text names it). */
  makerLogo?: { src: string; srcReversed?: string };
  accent: { light: string; dark: string };
  documentAttribution: boolean;
  imagery: {
    enabled: boolean;
    /** Image CDN origin. It must also be allowed by img-src in the CSP. */
    cdn: string;
    /** One or more photos per placement; sign-in shows them as a slideshow. */
    photos: Record<PhotoName, readonly PhotoEntry[]>;
  };
}

export const brand: Readonly<BrandConfig> = Object.freeze(
  config as BrandConfig,
);

const hexColour = /^#[0-9a-f]{6}$/i;

/** Sets the configured accent as CSS variables (CSSOM, allowed by the CSP). */
export function applyBrandAccent(root: HTMLElement = document.documentElement) {
  if (hexColour.test(brand.accent.light))
    root.style.setProperty('--brand-accent-light', brand.accent.light);
  if (hexColour.test(brand.accent.dark))
    root.style.setProperty('--brand-accent-dark', brand.accent.dark);
}

/** An HTTPS origin only: no path, credentials or query. */
function cdnOrigin(value: string): string | undefined {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.origin === value
      ? url.origin
      : undefined;
  } catch {
    return undefined;
  }
}

const photoId = /^photo-[0-9a-f]+-[0-9a-f]+$/;

/** Photos are skipped when the device asks to save data. */
function savingData(): boolean {
  const connection = (
    globalThis.navigator as { connection?: { saveData?: boolean } } | undefined
  )?.connection;
  return connection?.saveData === true;
}

export interface PhotoCrop {
  /** Width / height of the frame the photo fills. */
  ratio: number;
  widths: readonly number[];
}

export interface PhotoSource {
  src: string;
  srcSet: string;
}

/**
 * Responsive CDN sources for a placement's photos, cropped on the CDN to the
 * frame's shape so phones never download pixels they can't show. Only fixed
 * public artwork goes into these URLs: never company or employee data. Empty
 * when photos are off, misconfigured or the device asks to save data.
 */
export function photoSources(
  name: PhotoName,
  crop: PhotoCrop,
  imagery: BrandConfig['imagery'] = brand.imagery,
): PhotoSource[] {
  const origin = cdnOrigin(imagery.cdn);
  if (!imagery.enabled || !origin || savingData()) return [];
  return (imagery.photos[name] ?? [])
    .filter((photo) => photoId.test(photo.id))
    .map(({ id }) => {
      const url = (width: number) =>
        `${origin}/${id}?auto=format&fit=crop&crop=faces,center&q=70&w=${width}&h=${Math.round(width / crop.ratio)}`;
      return {
        src: url(crop.widths[Math.floor((crop.widths.length - 1) / 2)]!),
        srcSet: crop.widths
          .map((width) => `${url(width)} ${width}w`)
          .join(', '),
      };
    });
}
