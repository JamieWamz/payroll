import type {
  APIRequestContext,
  APIResponse,
  Locator,
  Page,
} from '@playwright/test';

/**
 * Registers a workspace through the API, waiting out the per-route rate
 * limit (3 a minute) when earlier specs in the same run have used it up.
 * Any other answer, success or failure, is returned to the caller.
 */
export async function registerWorkspace(
  request: APIRequestContext,
  data: Record<string, string>,
): Promise<APIResponse> {
  for (let attempt = 1; ; attempt += 1) {
    const response = await request.post('/api/auth/register', { data });
    if (response.status() !== 429 || attempt === 4) return response;
    const retryAfter = Number(response.headers()['retry-after']);
    const seconds =
      Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : 20;
    await new Promise((resolve) =>
      setTimeout(resolve, Math.min(seconds, 60) * 1000 + 500),
    );
  }
}

/**
 * The same for a sign-up submitted through the screens: when the sign-up
 * limit answers, waits the seconds the message names and submits again,
 * until `done` appears.
 */
export async function submitThroughRateLimit(
  page: Page,
  submit: Locator,
  done: Locator,
): Promise<void> {
  const limited = page
    .getByRole('alert')
    .filter({ hasText: /Rate limit exceeded, retry in \d+ second/ });
  for (let attempt = 1; ; attempt += 1) {
    await submit.click();
    const outcome = await Promise.race([
      done.waitFor().then(
        () => 'done' as const,
        () => 'done' as const,
      ),
      limited.waitFor().then(
        () => 'limited' as const,
        () => 'done' as const,
      ),
    ]);
    if (outcome === 'done' || attempt === 4) return;
    const text = (await limited.textContent()) ?? '';
    const seconds = Number(/retry in (\d+)/.exec(text)?.[1] ?? 20);
    await page.waitForTimeout((Math.min(seconds, 60) + 1) * 1000);
  }
}
