import { createHmac } from 'node:crypto';
import { expect, type APIRequestContext, type Page } from '@playwright/test';

// A test authenticator app: RFC 6238 codes from a base32 setup key.
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function decode(secret: string): Buffer {
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const character of secret.replace(/\s/g, '').toUpperCase()) {
    value = (value << 5) | alphabet.indexOf(character);
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

const step = () => Math.floor(Date.now() / 30_000);

function codeFor(secret: string, at: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(at));
  const hmac = createHmac('sha1', decode(secret)).update(counter).digest();
  const offset = hmac[hmac.length - 1]! & 0x0f;
  const binary =
    ((hmac[offset]! & 0x7f) << 24) |
    (hmac[offset + 1]! << 16) |
    (hmac[offset + 2]! << 8) |
    hmac[offset + 3]!;
  return String(binary % 1_000_000).padStart(6, '0');
}

const lastStep = new Map<string, number>();

/** A code the server hasn't seen yet; waits for the next step if needed. */
export async function freshCode(secret: string): Promise<string> {
  while (step() <= (lastStep.get(secret) ?? -1))
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  const now = step();
  lastStep.set(secret, now);
  return codeFor(secret, now);
}

/** Sets up two-step through the API for a session the request context holds. */
export async function enrolTwoStepByApi(
  request: APIRequestContext,
  csrfToken: string,
): Promise<string> {
  const headers = { 'x-csrf-token': csrfToken };
  const enrol = await request.post('/api/auth/mfa/enrol', { headers });
  expect(enrol.status(), await enrol.text()).toBe(200);
  const secret = ((await enrol.json()) as { setupKey: string }).setupKey;
  const confirm = await request.post('/api/auth/mfa/enrol/confirm', {
    headers,
    data: { code: await freshCode(secret) },
  });
  expect(confirm.status(), await confirm.text()).toBe(200);
  return secret;
}

/**
 * Completes the "Turn on two-step sign-in" screen like a person would.
 * "Remember this device" is ticked on screen; specs untick it unless they
 * ask, so later sign-ins in the same browser still ask for a code
 * (two-step-remember.spec.ts covers remembering).
 */
export async function enrolTwoStepInPage(
  page: Page,
  { remember = false }: { remember?: boolean } = {},
): Promise<string> {
  await expect(
    page.getByRole('heading', { name: 'Turn on two-step sign-in.' }),
  ).toBeVisible();
  await page
    .getByRole('button', { name: 'Set up my authenticator app' })
    .click();
  const secret = (await page.getByLabel('Setup key').innerText()).trim();
  await page.getByLabel('Six-digit code').fill(await freshCode(secret));
  await page
    .getByLabel('Remember this device for 30 days')
    .setChecked(remember);
  await page.getByRole('button', { name: 'Turn on two-step sign-in' }).click();
  await expect(page.getByText('Save these recovery codes')).toBeVisible();
  await page.getByRole('button', { name: 'I’ve saved my codes' }).click();
  return secret;
}

/** Answers the "Enter your code." screen after a password sign-in. */
export async function enterTwoStepCode(
  page: Page,
  secret: string,
  { remember = false }: { remember?: boolean } = {},
) {
  await expect(
    page.getByRole('heading', { name: 'Enter your code.' }),
  ).toBeVisible();
  await page.getByLabel('Six-digit code').fill(await freshCode(secret));
  await page
    .getByLabel('Remember this device for 30 days')
    .setChecked(remember);
  await page.getByRole('button', { name: 'Continue' }).click();
}
