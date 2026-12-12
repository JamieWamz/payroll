import type { APIRequestContext, APIResponse } from '@playwright/test';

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
