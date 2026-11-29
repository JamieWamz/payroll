// Every product, maker and logo name in the UI comes from brand.config.json.
// Swap the accent colour or logo there; no component code changes needed.
import config from '../../../brand.config.json';

export interface BrandConfig {
  productName: string;
  makerName: string;
  makerShortName: string;
  attribution: string;
  tagline: string;
  logo: { src: string | null; alt: string };
  accent: { light: string; dark: string };
  documentAttribution: boolean;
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
