import { describe, expect, it } from 'vitest';

import { brand } from '../brand';
import base from './base.css?raw';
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

function hex(value: string): string {
  // #abc is shorthand for #aabbcc.
  const full = /^#[0-9a-f]{3}$/i.test(value)
    ? `#${[...value.slice(1)].map((c) => c + c).join('')}`
    : value;
  if (!/^#[0-9a-f]{6}$/i.test(full))
    throw new Error(`Not a hex colour: ${value}`);
  return full;
}

/** `color-mix(in srgb, A p%, B)`: channel-wise mix of the sRGB values. */
function mix(a: string, share: number, b: string): string {
  const channel = (colour: string, i: number) =>
    parseInt(colour.slice(i, i + 2), 16);
  return `#${[1, 3, 5]
    .map((i) =>
      Math.round(channel(a, i) * share + channel(b, i) * (1 - share))
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;
}

function resolve(
  values: Record<string, string>,
  name: string,
  depth = 0,
): string {
  if (depth > 6) throw new Error(`${name} does not resolve`);
  const value = values[name];
  if (!value) throw new Error(`${name} is not defined`);
  const term = (text: string) => {
    const reference = /^var\((--[\w-]+)\)$/.exec(text.trim());
    return reference
      ? resolve(values, reference[1]!, depth + 1)
      : hex(text.trim());
  };
  const mixed = /^color-mix\(in srgb,\s*(.+?)\s+(\d+)%,\s*(.+)\)$/.exec(value);
  if (mixed)
    return mix(term(mixed[1]!), Number(mixed[2]) / 100, term(mixed[3]!));
  return term(value);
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
  ['--accent-contrast', '--accent-hover'],
  ['--accent', '--accent-subtle'],
  ['--accent', '--surface-sunken'],
  ['--success-text', '--success-bg'],
  ['--warning-text', '--warning-bg'],
  ['--danger-text', '--danger-bg'],
  ['--info-text', '--info-bg'],
  ['--danger-text', '--surface'],
  // The red button: button.danger in base.css, checked below.
  ['--accent-contrast', '--danger-text'],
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

  it.each(['--text', '--text-muted', '--accent', '--danger-text'])(
    '%s on the sign-in glass is at least 4.5:1 over any photo',
    (fg) => {
      // --glass is the page colour mixed with transparency; whatever shows
      // through, the worst cases are a black and a white photo.
      const glass =
        /^color-mix\(in srgb,\s*var\((--[\w-]+)\)\s+(\d+)%,\s*transparent\)$/.exec(
          values['--glass'] ?? '',
        );
      expect(glass, '--glass keeps its color-mix form').not.toBeNull();
      for (const photo of ['#000000', '#ffffff'])
        expect(
          contrast(
            resolve(values, fg),
            mix(resolve(values, glass![1]!), Number(glass![2]) / 100, photo),
          ),
          `over ${photo}`,
        ).toBeGreaterThanOrEqual(4.5);
    },
  );

  it('keeps control outlines and focus at least 3:1 (WCAG 1.4.11)', () => {
    for (const bg of ['--surface', '--bg'])
      for (const fg of ['--border-strong', '--accent'])
        expect(
          contrast(resolve(values, fg), resolve(values, bg)),
          `${fg} on ${bg}`,
        ).toBeGreaterThanOrEqual(3);
  });
});

it('gives the red button a text colour that follows the theme', () => {
  const rule = /button\.danger \{([^}]*)\}/.exec(base)?.[1];
  expect(rule).toContain('background: var(--danger-text);');
  expect(rule).toContain('color: var(--accent-contrast);');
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
