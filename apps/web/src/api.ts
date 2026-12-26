export interface MfaStatus {
  enrolled: boolean;
  verified: boolean;
  required: boolean;
  recoveryCodesLeft: number;
}
export interface Session {
  companies: { id: string; code: string; name: string; membershipId: string }[];
  csrfToken: string;
  user: { id: string; displayName: string; email: string };
  /** Two-step sign-in state for this session (ADR 0017). */
  mfa?: MfaStatus;
}
/** The session still has to set up or pass two-step sign-in. */
export const needsTwoStep = (session: Session) =>
  session.mfa !== undefined && session.mfa.required && !session.mfa.verified;
export class RequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}
/** Longest waits, in milliseconds: for an answer, then for its contents. */
const waits = {
  /** Reading a screen. */
  read: { answer: 60_000, contents: 60_000 },
  /** Saving, calculating and building files; the server allows 120 s. */
  work: { answer: 150_000, contents: 600_000 },
} as const;
/** The slowest upload speed waited for: 8 KB a second. */
const slowestUploadBytesPerMs = 8;

/**
 * One request with a limit on every wait, so a lost connection ends in a
 * message instead of a button that never comes back. `uncertain` marks a
 * change that may have reached the server although no answer came back: the
 * message says to check before doing it again.
 */
async function exchange<T>(
  path: string,
  init: RequestInit,
  options: {
    wait: { answer: number; contents: number };
    uncertain: boolean;
    signal?: AbortSignal | undefined;
  },
  finish: (response: Response) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const { signal } = options;
  const cancel = () => controller.abort();
  if (signal?.aborted) cancel();
  else signal?.addEventListener('abort', cancel, { once: true });
  let late = false;
  const limit = (ms: number) =>
    window.setTimeout(() => {
      late = true;
      controller.abort();
    }, ms);
  let timer = limit(options.wait.answer);
  try {
    const response = await fetch(`/api${path}`, {
      credentials: 'same-origin',
      cache: 'no-store',
      ...init,
      signal: controller.signal,
    });
    window.clearTimeout(timer);
    timer = limit(options.wait.contents);
    return await finish(response);
  } catch (failure) {
    // Cancelled by the screen itself, or an answer already explained.
    if (signal?.aborted || failure instanceof RequestError) throw failure;
    // Browsers report a lost connection as a TypeError.
    if (!late && !(failure instanceof TypeError)) throw failure;
    throw new RequestError(
      `${late ? 'This is taking too long.' : 'ZamPayroll can’t be reached.'} Check your connection${
        options.uncertain
          ? '. Your change may still have been saved, so reload and check before trying again.'
          : ' and try again.'
      }`,
      0,
    );
  } finally {
    window.clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
}

/** Turns a refusal into its message; an ended session returns to sign-in. */
async function refuse(
  response: Response,
  fallback: string,
  signsOut: boolean,
): Promise<never> {
  const payload = (await response.json().catch(() => ({}))) as {
    message?: string;
  };
  if (response.status === 401 && signsOut)
    window.dispatchEvent(new Event('payroll-session-expired'));
  throw new RequestError(payload.message ?? fallback, response.status);
}

export async function request<T>(
  path: string,
  options: {
    body?: unknown;
    csrf?: string;
    method?: string;
    signal?: AbortSignal;
    text?: boolean;
    blob?: boolean;
  } = {},
): Promise<T> {
  const method =
    options.method ?? (options.body === undefined ? 'GET' : 'POST');
  const reads = method === 'GET';
  return exchange<T>(
    path,
    {
      headers: {
        accept: options.text ? 'text/csv' : 'application/json',
        ...(options.body === undefined
          ? {}
          : { 'content-type': 'application/json' }),
        ...(options.csrf ? { 'x-csrf-token': options.csrf } : {}),
      },
      method,
      ...(options.body === undefined
        ? {}
        : { body: JSON.stringify(options.body) }),
    },
    {
      wait: reads && !options.blob && !options.text ? waits.read : waits.work,
      // Signing in changes nothing a person would need to check.
      uncertain: !reads && path !== '/auth/login',
      signal: options.signal,
    },
    async (response) => {
      if (!response.ok)
        await refuse(
          response,
          `Request failed (${response.status})`,
          !path.startsWith('/auth/'),
        );
      if (response.status === 204) return undefined as T;
      return (
        options.blob
          ? await response.blob()
          : options.text
            ? await response.text()
            : await response.json()
      ) as T;
    },
  );
}

/** Sends a file's raw bytes, waiting longer for bigger files. */
function sendFile<T>(
  path: string,
  file: File,
  headers: Record<string, string>,
  tooLarge: string,
): Promise<T> {
  return exchange<T>(
    path,
    {
      method: 'POST',
      headers: { accept: 'application/json', ...headers },
      body: file,
    },
    {
      wait: {
        answer: waits.work.answer + file.size / slowestUploadBytesPerMs,
        contents: waits.work.contents,
      },
      uncertain: true,
    },
    async (response) => {
      if (!response.ok)
        await refuse(
          response,
          response.status === 413
            ? tooLarge
            : `Upload failed (${response.status})`,
          true,
        );
      return (await response.json()) as T;
    },
  );
}

/** Sends a file's raw bytes (not JSON) with the session's CSRF token. */
export async function uploadFile<T>(
  path: string,
  file: File,
  csrf: string,
): Promise<T> {
  const type = /\.csv$/i.test(file.name)
    ? 'text/csv'
    : /\.docx$/i.test(file.name)
      ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
      : /\.pdf$/i.test(file.name)
        ? 'application/pdf'
        : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  return sendFile<T>(
    path,
    file,
    {
      'content-type': type,
      'x-csrf-token': csrf,
      'x-import-file-name': encodeURIComponent(file.name.slice(0, 160)),
    },
    'Choose a file smaller than 5 MB.',
  );
}

/**
 * Uploads an employee document (ADR 0027). The server checks the content;
 * the declared type only selects the body parser.
 */
export async function uploadDocument(
  path: string,
  file: File,
  csrf: string,
  details: {
    title: string;
    category: string;
    share: boolean;
    acknowledge: boolean;
  },
): Promise<{ id: string }> {
  return sendFile<{ id: string }>(
    path,
    file,
    {
      'content-type': file.type || 'application/octet-stream',
      'x-csrf-token': csrf,
      'x-file-name': encodeURIComponent(file.name.slice(0, 150)),
      'x-document-title': encodeURIComponent(details.title.slice(0, 120)),
      'x-document-category': details.category,
      'x-document-share': String(details.share),
      'x-document-acknowledge': String(details.share && details.acknowledge),
    },
    'Documents can be at most 5 MB.',
  );
}

export function message(error: unknown): string {
  return error instanceof Error
    ? error.message
    : 'The request could not be completed.';
}

export function saveFile(content: Blob | string, filename: string) {
  const url = URL.createObjectURL(
    typeof content === 'string'
      ? new Blob([content], { type: 'text/csv;charset=utf-8' })
      : content,
  );
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export async function download(path: string, filename: string) {
  saveFile(await request<Blob>(path, { blob: true }), filename);
}
