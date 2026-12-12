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
  const response = await fetch(`/api${path}`, {
    credentials: 'same-origin',
    cache: 'no-store',
    headers: {
      accept: options.text ? 'text/csv' : 'application/json',
      ...(options.body === undefined
        ? {}
        : { 'content-type': 'application/json' }),
      ...(options.csrf ? { 'x-csrf-token': options.csrf } : {}),
    },
    method: options.method ?? (options.body === undefined ? 'GET' : 'POST'),
    ...(options.body === undefined
      ? {}
      : { body: JSON.stringify(options.body) }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });
  if (!response.ok) {
    const payload = (await response.json().catch(() => ({}))) as {
      message?: string;
    };
    if (response.status === 401 && !path.startsWith('/auth/'))
      window.dispatchEvent(new Event('payroll-session-expired'));
    throw new RequestError(
      payload.message ?? `Request failed (${response.status})`,
      response.status,
    );
  }
  if (response.status === 204) return undefined as T;
  return (
    options.blob
      ? await response.blob()
      : options.text
        ? await response.text()
        : await response.json()
  ) as T;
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
  const response = await fetch(`/api${path}`, {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: {
      accept: 'application/json',
      'content-type': type,
      'x-csrf-token': csrf,
      'x-import-file-name': encodeURIComponent(file.name.slice(0, 160)),
    },
    body: file,
  });
  if (!response.ok) {
    const payload = (await response.json().catch(() => ({}))) as {
      message?: string;
    };
    if (response.status === 401)
      window.dispatchEvent(new Event('payroll-session-expired'));
    throw new RequestError(
      payload.message ??
        (response.status === 413
          ? 'Choose a file smaller than 5 MB.'
          : `Upload failed (${response.status})`),
      response.status,
    );
  }
  return (await response.json()) as T;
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
  const response = await fetch(`/api${path}`, {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: {
      accept: 'application/json',
      'content-type': file.type || 'application/octet-stream',
      'x-csrf-token': csrf,
      'x-file-name': encodeURIComponent(file.name.slice(0, 150)),
      'x-document-title': encodeURIComponent(details.title.slice(0, 120)),
      'x-document-category': details.category,
      'x-document-share': String(details.share),
      'x-document-acknowledge': String(details.share && details.acknowledge),
    },
    body: file,
  });
  if (!response.ok) {
    const payload = (await response.json().catch(() => ({}))) as {
      message?: string;
    };
    if (response.status === 401)
      window.dispatchEvent(new Event('payroll-session-expired'));
    throw new RequestError(
      payload.message ??
        (response.status === 413
          ? 'Documents can be at most 5 MB.'
          : `Upload failed (${response.status})`),
      response.status,
    );
  }
  return (await response.json()) as { id: string };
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
