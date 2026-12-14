import { expect, test, type Page, type Request } from '@playwright/test';
import brand from '../../brand.config.json';

// Weak mobile data and privacy: the only other origin the app may contact is
// the image CDN in brand.config.json, for decorative photos, with no referrer.
const cdn = brand.imagery.cdn;
const pixel = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

/** Keeps the suite offline: the CDN answers locally, or fails on purpose. */
async function stubCdn(page: Page, answer: 'image' | 'failure') {
  await page.route(`${cdn}/**`, (route) =>
    answer === 'failure'
      ? route.abort('failed')
      : route.fulfill({
          status: 200,
          contentType: 'image/png',
          headers: { 'access-control-allow-origin': '*' },
          body: pixel,
        }),
  );
}

function externalRequests(page: Page, baseURL: string | undefined) {
  const origin = new URL(baseURL ?? 'http://127.0.0.1:5173').origin;
  const requests: Request[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.protocol.startsWith('http') && url.origin !== origin)
      requests.push(request);
  });
  return requests;
}

const fitsWidth = (page: Page) =>
  page.evaluate(
    () => document.documentElement.scrollWidth <= window.innerWidth,
  );

test('sign-in on a phone fetches small portrait photos one at a time', async ({
  page,
  baseURL,
}) => {
  const external = externalRequests(page, baseURL);
  await stubCdn(page, 'image');
  await page.setViewportSize({ width: 360, height: 740 });
  const response = await page.goto('/');
  await expect(
    page.getByRole('heading', { name: 'Welcome back.' }),
  ).toBeVisible();
  await expect(page.locator('.auth-photo--tall')).toHaveAttribute(
    'data-photo-state',
    'image',
  );
  await page.waitForLoadState('networkidle');

  // The photo on show plus the next one; never the wide-screen crops.
  expect(external.length).toBeGreaterThanOrEqual(1);
  expect(external.length).toBeLessThanOrEqual(2);
  for (const photo of external) {
    const url = new URL(photo.url());
    expect(url.origin).toBe(cdn);
    expect(photo.resourceType()).toBe('image');
    expect([...url.searchParams.keys()].sort()).toEqual([
      'auto',
      'crop',
      'fit',
      'h',
      'q',
      'w',
    ]);
    expect(
      Number(url.searchParams.get('w')) / Number(url.searchParams.get('h')),
    ).toBeCloseTo(0.6, 1);
    // Weak mobile data: a phone never downloads more than the 720px crop.
    expect(Number(url.searchParams.get('w'))).toBeLessThanOrEqual(720);
    const headers = await photo.allHeaders();
    expect(headers['referer']).toBeUndefined();
    expect(headers['cookie']).toBeUndefined();
  }
  expect(await fitsWidth(page)).toBe(true);

  // The CSP header is sent by `vite preview` and Nginx (not `vite dev`).
  const policy = response?.headers()['content-security-policy'];
  if (policy) {
    expect(policy).toContain(`img-src 'self' data: ${cdn};`);
    expect(policy).toContain("script-src 'self'");
    expect(policy).toContain("connect-src 'self'");
  }
});

test('sign-in stays usable when the photo CDN fails', async ({ page }) => {
  await stubCdn(page, 'failure');
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/');
  const band = page.locator('.auth-photo--tall');
  await expect(band).toHaveAttribute('data-photo-state', 'fallback');
  await expect(band).toBeHidden();
  await page.getByLabel('Email address').fill('photo-fallback@example.com');
  await page
    .getByLabel('Password', { exact: true })
    .fill('Synthetic photo fallback password');
  await expect(
    page.getByRole('button', { name: 'Sign in', exact: true }),
  ).toBeEnabled();
  expect(await fitsWidth(page)).toBe(true);

  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(page.locator('.auth-photo--wide')).toHaveAttribute(
    'data-photo-state',
    'fallback',
  );
  await expect(
    page.getByRole('heading', { name: 'Welcome back.' }),
  ).toBeVisible();
  await expect(
    page.getByRole('list', { name: 'Covered every month' }),
  ).toBeVisible();
});

test('a phone that saves data downloads no photos', async ({
  page,
  baseURL,
}) => {
  await page.addInitScript(() =>
    Object.defineProperty(navigator, 'connection', {
      configurable: true,
      value: { saveData: true },
    }),
  );
  const external = externalRequests(page, baseURL);
  await stubCdn(page, 'image');
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/');
  await expect(
    page.getByRole('heading', { name: 'Welcome back.' }),
  ).toBeVisible();
  await expect(page.locator('.auth-photo--tall')).toHaveAttribute(
    'data-photo-state',
    'fallback',
  );
  await page.waitForLoadState('networkidle');
  expect(external).toEqual([]);
});

test('the sign-in photos change on their own', async ({ page }) => {
  await page.clock.install();
  await stubCdn(page, 'image');
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  const panel = page.locator('.auth-photo--wide');
  await expect(panel).toHaveAttribute('data-photo-state', 'image');
  const first = await panel
    .locator('.slide[data-slide="current"] img')
    .getAttribute('src');
  await expect(panel.locator('.slide')).toHaveCount(2);
  await page.clock.runFor(7500);
  await expect(
    panel.locator('.slide[data-slide="current"] img'),
  ).not.toHaveAttribute('src', first!);
  await expect(panel.locator('.slide[data-slide="previous"]')).toHaveCount(1);
  await expect(page.getByRole('button', { name: /photos/i })).toHaveCount(0);
});

test('people who ask for less motion see one still photo', async ({
  page,
  baseURL,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.clock.install();
  const external = externalRequests(page, baseURL);
  await stubCdn(page, 'image');
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/');
  const band = page.locator('.auth-photo--tall');
  await expect(band).toHaveAttribute('data-photo-state', 'image');
  await expect(band).toHaveAttribute('data-moving', 'false');
  await page.clock.runFor(30000);
  await expect(band.locator('.slide')).toHaveCount(1);
  expect(external).toHaveLength(1);
});

test('the live CDN serves the sign-in photo', async ({ page }) => {
  test.skip(
    process.env['E2E_LIVE_CDN'] !== '1',
    'Set E2E_LIVE_CDN=1 to check the real image CDN (needs internet).',
  );
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  const photo = page.locator('.auth-photo--wide');
  await expect(photo).toHaveAttribute('data-photo-state', 'image', {
    timeout: 30000,
  });
  expect(
    await photo
      .locator('.slide[data-slide="current"] img')
      .evaluate((image: HTMLImageElement) => image.naturalWidth),
  ).toBeGreaterThan(0);
});
