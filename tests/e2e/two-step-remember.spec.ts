/*
 * ADR 0037: two-step setup by QR code, and "Remember this device for 30
 * days" so the code isn't asked at every sign-in. Fictional data only.
 */
import { expect, test, type Page } from '@playwright/test';

import { cleanUpCompany } from './helpers/cleanup';
import { registerWorkspace } from './helpers/register';
import { enterTwoStepCode, freshCode } from './helpers/two-step';

const password = 'Fictional remembered device passphrase';

async function signOut(page: Page) {
  // On phones, sign-out lives in the account menu.
  await page.getByRole('button', { name: 'Account and settings' }).click();
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(
    page.getByRole('button', { name: 'Sign in', exact: true }),
  ).toBeVisible();
}

async function signIn(page: Page, email: string) {
  await page.getByLabel('Email address').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
}

test('a remembered device skips the code until it is forgotten', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route('https://images.unsplash.com/**', (route) => route.abort());
  // The QR code is drawn in the browser: nothing but the photo CDN (blocked
  // above) may be contacted.
  const origin = new URL(baseURL ?? 'http://127.0.0.1:5173').origin;
  const external: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (
      url.protocol.startsWith('http') &&
      url.origin !== origin &&
      url.hostname !== 'images.unsplash.com'
    )
      external.push(url.origin);
  });

  const marker = `remember-${Date.now().toString(36)}`;
  const email = `${marker}@example.com`;
  const registered = await registerWorkspace(page.request, {
    companyCode: marker,
    companyName: 'Kabwata Fixture Bakery (sample)',
    displayName: 'Natasha Fixture',
    email,
    password,
  });
  expect(registered.status(), await registered.text()).toBe(201);
  const owner = (await registered.json()) as {
    companies: { id: string }[];
    user: { id: string };
  };

  try {
    await page.goto('/');
    await expect(
      page.getByRole('heading', { name: 'Turn on two-step sign-in.' }),
    ).toBeVisible();
    await page
      .getByRole('button', { name: 'Set up my authenticator app' })
      .click();
    const qr = page.getByRole('img', {
      name: 'QR code for your authenticator app',
    });
    await expect(qr).toBeVisible();
    expect(
      (await qr.locator('path').getAttribute('d'))?.length,
    ).toBeGreaterThan(100);
    await expect(
      page.getByRole('link', { name: 'open it on this phone' }),
    ).toHaveAttribute('href', /^otpauth:\/\/totp\//);
    const secret = (await page.getByLabel('Setup key').innerText()).trim();
    await page.getByLabel('Six-digit code').fill(await freshCode(secret));
    // Remembering is on unless the person unticks it.
    await expect(
      page.getByLabel('Remember this device for 30 days'),
    ).toBeChecked();
    await page
      .getByRole('button', { name: 'Turn on two-step sign-in' })
      .click();
    await expect(page.getByText('Save these recovery codes')).toBeVisible();
    await page.getByRole('button', { name: 'I’ve saved my codes' }).click();
    await expect(
      page.getByRole('navigation', { name: 'Main navigation' }),
    ).toBeVisible();

    // Same browser, next sign-in: the password is enough.
    await signOut(page);
    await signIn(page, email);
    await expect(
      page.getByRole('navigation', { name: 'Main navigation' }),
    ).toBeVisible();
    await expect(
      page.getByRole('heading', { name: 'Enter your code.' }),
    ).toHaveCount(0);

    // The device is listed, and can be forgotten.
    await page.goto('/#Security');
    await expect(
      page.getByRole('heading', { name: 'Remembered devices' }),
    ).toBeVisible();
    await expect(
      page
        .getByRole('list', { name: 'Remembered devices' })
        .getByText('This device'),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Forget all devices' }).click();
    await expect(page.getByText('Forgot 1 device.')).toBeVisible();
    await expect(
      page.getByText('None. Every sign-in asks for a code.'),
    ).toBeVisible();

    // Forgotten: the code is asked again.
    await signOut(page);
    await signIn(page, email);
    await enterTwoStepCode(page, secret);
    await expect(
      page.getByRole('navigation', { name: 'Main navigation' }),
    ).toBeVisible();
    expect(external).toEqual([]);
  } finally {
    await cleanUpCompany(owner.companies[0]!.id, [owner.user.id]);
  }
});
