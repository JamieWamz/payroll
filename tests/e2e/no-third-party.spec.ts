import { expect, test } from '@playwright/test';

// Weak mobile data and privacy: the app loads nothing from other origins,
// and the deployed policy allows images only from this site.
test('sign-in loads only same-origin resources on a phone', async ({
  page,
  baseURL,
}) => {
  const origin = new URL(baseURL ?? 'http://127.0.0.1:5173').origin;
  const external: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.protocol.startsWith('http') && url.origin !== origin)
      external.push(url.origin);
  });
  await page.setViewportSize({ width: 360, height: 740 });
  const response = await page.goto('/');
  await expect(
    page.getByRole('heading', { name: 'Welcome back.' }),
  ).toBeVisible();
  await page.waitForLoadState('networkidle');
  expect(external).toEqual([]);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  // The CSP header is sent by `vite preview` and Nginx (not `vite dev`).
  const policy = response?.headers()['content-security-policy'];
  if (policy) {
    expect(policy).toContain("img-src 'self' data:;");
    expect(policy).toContain("script-src 'self'");
  }
});
