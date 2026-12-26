import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { request, RequestError, uploadFile } from './api';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

/** Never answers, and stops when told to, as a browser's fetch does. */
const silent = () =>
  vi.fn(
    (_url: string, init: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        const stop = () =>
          reject(new DOMException('The operation was aborted.', 'AbortError'));
        if (init.signal?.aborted) stop();
        init.signal?.addEventListener('abort', stop);
      }),
  );

/** The failure of a request, caught at once so nothing is left unhandled. */
const failureOf = (promise: Promise<unknown>) =>
  promise.then(
    () => {
      throw new Error('Expected the request to fail');
    },
    (failure: unknown) => failure as Error,
  );

const settled = async (promise: Promise<unknown>) => {
  let done = false;
  void promise.finally(() => (done = true)).catch(() => undefined);
  await Promise.resolve();
  await vi.advanceTimersByTimeAsync(0);
  return done;
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('waiting for the server', () => {
  it('gives up on a read after a minute and says what to do', async () => {
    vi.stubGlobal('fetch', silent());
    const failure = failureOf(request('/companies/c'));
    await vi.advanceTimersByTimeAsync(59_000);
    expect(await settled(failure)).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    const error = await failure;
    expect(error).toBeInstanceOf(RequestError);
    expect(error.message).toBe(
      'This is taking too long. Check your connection and try again.',
    );
  });

  it('outlasts the server on a save, then warns it may have been saved', async () => {
    vi.stubGlobal('fetch', silent());
    const failure = failureOf(
      request('/companies/c/payroll-runs/r/calculate', { body: {} }),
    );
    // Nginx allows the API 120 seconds for a large payroll step.
    await vi.advanceTimersByTimeAsync(125_000);
    expect(await settled(failure)).toBe(false);
    await vi.advanceTimersByTimeAsync(25_000);
    expect((await failure).message).toBe(
      'This is taking too long. Check your connection. Your change may still have been saved, so reload and check before trying again.',
    );
  });

  it('gives a file time to upload over a slow connection', async () => {
    vi.stubGlobal('fetch', silent());
    const file = new File([new Uint8Array(4_000_000)], 'staff.xlsx');
    const failure = failureOf(uploadFile('/import', file, 'token'));
    // 4 MB at 8 KB a second is over eight minutes of sending.
    await vi.advanceTimersByTimeAsync(600_000);
    expect(await settled(failure)).toBe(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect((await failure).message).toContain('taking too long');
  });

  it('also limits an answer that starts but never finishes', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async (_url: string, init: RequestInit) =>
          new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(new TextEncoder().encode('{"half":'));
                init.signal?.addEventListener('abort', () =>
                  controller.error(
                    new DOMException(
                      'The operation was aborted.',
                      'AbortError',
                    ),
                  ),
                );
              },
            }),
          ),
      ),
    );
    const failure = failureOf(request('/companies/c'));
    await vi.advanceTimersByTimeAsync(60_000);
    expect((await failure).message).toContain('taking too long');
  });

  it('leaves no timer behind once an answer arrives', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json({ ok: true })),
    );
    await expect(request('/companies/c')).resolves.toEqual({ ok: true });
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('a lost connection', () => {
  const unreachable = () =>
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      }),
    );

  it('is explained in plain words, not the browser’s', async () => {
    unreachable();
    expect((await failureOf(request('/companies/c'))).message).toBe(
      'ZamPayroll can’t be reached. Check your connection and try again.',
    );
  });

  it('warns that a change may have been saved, but not when signing in', async () => {
    unreachable();
    const put = await failureOf(
      request('/companies/c/employees/e', { method: 'PATCH', body: {} }),
    );
    expect(put.message).toContain('may still have been saved');
    const login = await failureOf(request('/auth/login', { body: {} }));
    expect(login.message).toBe(
      'ZamPayroll can’t be reached. Check your connection and try again.',
    );
  });
});

describe('answers and cancelling', () => {
  it('stays quiet when the screen itself cancels', async () => {
    vi.stubGlobal('fetch', silent());
    const controller = new AbortController();
    const failure = failureOf(
      request('/companies/c', { signal: controller.signal }),
    );
    controller.abort();
    const error = await failure;
    expect(error).not.toBeInstanceOf(RequestError);
    expect(error.name).toBe('AbortError');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps the server’s own message and status', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json({ message: 'Payroll is busy.' }, 409)),
    );
    const error = (await failureOf(request('/companies/c'))) as RequestError;
    expect(error.message).toBe('Payroll is busy.');
    expect(error.status).toBe(409);
  });

  it('announces an ended session, except from the sign-in routes', async () => {
    const ended = vi.fn();
    window.addEventListener('payroll-session-expired', ended);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json({ message: 'Sign in' }, 401)),
    );
    await failureOf(request('/auth/session'));
    expect(ended).not.toHaveBeenCalled();
    await failureOf(request('/companies/c'));
    expect(ended).toHaveBeenCalledOnce();
    window.removeEventListener('payroll-session-expired', ended);
  });

  it('explains a file the proxy refuses as too large', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('<html>', { status: 413 })),
    );
    const failure = await failureOf(
      uploadFile('/import', new File(['x'], 'staff.csv'), 'token'),
    );
    expect(failure.message).toBe('Choose a file smaller than 5 MB.');
  });
});
