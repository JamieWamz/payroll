/*
 * Visual checks for the signed-out account screens: sign-in, create
 * workspace and choose a new password, at 360px and 1280px. No data is
 * needed, CDN photos are blocked and motion is reduced, so the pictures are
 * stable. Update the stored snapshots on purpose with
 * `npx playwright test tests/e2e/account-visual.spec.ts --update-snapshots`.
 */
import { expect, test, type Page } from '@playwright/test';

test.use({ reducedMotion: 'reduce' });

async function settle(page: Page) {
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.waitForTimeout(200);
}

for (const width of [360, 1280] as const) {
  test.describe(`account screens at ${width}px`, () => {
    test.beforeEach(async ({ page }) => {
      await page.route('https://images.unsplash.com/**', (route) =>
        route.abort(),
      );
      await page.setViewportSize({ width, height: width === 360 ? 780 : 860 });
    });

    test('sign-in and create workspace', async ({ page }) => {
      await page.goto('/');
      await expect(
        page.getByRole('heading', { name: 'Welcome back.' }),
      ).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(`sign-in-${width}.png`, {
        fullPage: true,
        maxDiffPixelRatio: 0.01,
      });
      await page.getByRole('button', { name: 'Create your workspace' }).click();
      await settle(page);
      await expect(page).toHaveScreenshot(`sign-up-${width}.png`, {
        fullPage: true,
        maxDiffPixelRatio: 0.01,
      });
    });

    test('choose a new password', async ({ page }) => {
      await page.goto(`/#reset=${'A'.repeat(43)}`);
      await expect(
        page.getByRole('heading', { name: 'Choose a new password.' }),
      ).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(`reset-password-${width}.png`, {
        fullPage: true,
        maxDiffPixelRatio: 0.01,
      });
    });
  });
}
