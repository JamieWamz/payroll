import { describe, expect, it } from 'vitest';

import { brand } from '../brand';
import tokens from './tokens.css?raw';

/** Custom properties declared in the first block matching `selector`. */
function block(selector: string): Record<string, string> {
  const start = tokens.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`No ${selector} block`);
  const body = tokens.slice(start, tokens.indexOf('\n}', start));
  const values: Record<string, string> = {};
  for (const match of body.matchAll(/(--[\w-]+):\s*([^;]+);/g))
    values[match[1]!] = match[2]!.trim();
  return values;
}

function resolve(values: Record<string, string>, name: string): string {
  let value = values[name];
  for (let depth = 0; value?.startsWith('var('); depth++) {
    if (depth > 5) throw new Error(`${name} does not resolve`);
    value = values[/var\((--[\w-]+)\)/.exec(value)![1]!];
  }
  if (!value || !/^#[0-9a-f]{6}$/i.test(value))
    throw new Error(`${name} is not a hex colour: ${String(value)}`);
  return value;
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

const light: Record<string, string> = {
  ...block(':root'),
  // The running app takes the accent from brand.config.json.
  '--brand-accent-light': brand.accent.light,
  '--brand-accent-dark': brand.accent.dark,
};
const dark = { ...light, ...block(":root[data-theme='dark']") };

const textPairs: [string, string][] = [
  ['--text', '--bg'],
  ['--text', '--surface'],
  ['--text', '--surface-sunken'],
  ['--text-muted', '--bg'],
  ['--text-muted', '--surface'],
  ['--text-muted', '--surface-sunken'],
  ['--accent', '--bg'],
  ['--accent', '--surface'],
  ['--accent-contrast', '--accent'],
  ['--success-text', '--success-bg'],
  ['--warning-text', '--warning-bg'],
  ['--danger-text', '--danger-bg'],
  ['--info-text', '--info-bg'],
  ['--danger-text', '--surface'],
  ['--on-panel', '--brand-panel'],
  ['--on-panel-muted', '--brand-panel'],
  ['--on-panel-accent', '--brand-panel'],
];

describe.each([
  ['light', light],
  ['dark', dark],
] as const)('%s theme contrast', (_, values) => {
  it.each(textPairs)('%s on %s is at least 4.5:1', (fg, bg) => {
    expect(
      contrast(resolve(values, fg), resolve(values, bg)),
    ).toBeGreaterThanOrEqual(4.5);
  });

  it('keeps control outlines and focus at least 3:1 (WCAG 1.4.11)', () => {
    for (const bg of ['--surface', '--bg'])
      for (const fg of ['--border-strong', '--accent'])
        expect(
          contrast(resolve(values, fg), resolve(values, bg)),
          `${fg} on ${bg}`,
        ).toBeGreaterThanOrEqual(3);
  });
});

describe('brand', () => {
  it('uses the owner’s palette', () => {
    expect(resolve(light, '--accent').toLowerCase()).toBe('#0f5c46');
    expect(resolve(light, '--text').toLowerCase()).toBe('#14201b');
    expect(resolve(light, '--bg').toLowerCase()).toBe('#f6f4ef');
    expect(resolve(light, '--brand-panel').toLowerCase()).toBe('#0f2a22');
  });

  it('draws headings in Fraunces and text in Inter, with system fallbacks', () => {
    expect(light['--font-display']).toMatch(/^'Fraunces Variable',.*serif$/s);
    expect(light['--font-sans']).toMatch(/^'Inter Variable',.*sans-serif$/s);
  });
});
