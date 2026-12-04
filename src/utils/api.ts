const TOKEN_KEY = 'horeki_auth_token';

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function setToken(token: string | null) {
  if (token) {
    localStorage.setItem(TOKEN_KEY, token);
  } else {
    localStorage.removeItem(TOKEN_KEY);
  }
}

/**
 * A failed API call, carrying the HTTP status and any structured hints the
 * backend sent (a `field` to highlight, `hints[]` to show, a `code` to branch
 * on). Plain `Error.message` is kept so existing callers keep working.
 */
export class ApiError extends Error {
  status: number;
  code?: string;
  field?: string;
  hints?: string[];
  detail?: unknown;

  constructor(message: string, status: number, body: Record<string, unknown> = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    if (typeof body.code === 'string') this.code = body.code;
    if (typeof body.field === 'string') this.field = body.field;
    if (Array.isArray(body.hints)) this.hints = body.hints.filter((h): h is string => typeof h === 'string');
    this.detail = body;
  }
}

/** True when the API refused the call because the seed password is still in use. */
export const isPasswordChangeRequired = (err: unknown) =>
  err instanceof ApiError && err.code === 'PASSWORD_CHANGE_REQUIRED';

/** Readable message for any thrown value (ApiError, Error, string, …). */
export function errorMessage(err: unknown, fallback = 'Something went wrong'): string {
  if (err instanceof Error && err.message) return err.message;
  if (typeof err === 'string' && err) return err;
  return fallback;
}

/** Hints attached to an error, if the backend sent any. */
export function errorHints(err: unknown): string[] {
  return err instanceof ApiError && err.hints ? err.hints : [];
}

export async function apiFetch<T = any>(path: string, options: RequestInit = {}): Promise<T> {
  const token = getToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(options.headers as Record<string, string> || {}),
  };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  const res = await fetch(path, { ...options, headers });
  const data = await res.json().catch(() => ({}));

  if (!res.ok) {
    if (res.status === 401 && !String(path).includes('/api/auth/login')) {
      setToken(null);
    }
    throw new ApiError(data.error || `Request failed (${res.status})`, res.status, data);
  }
  return data as T;
}

/** Small helper for the "copy this command" buttons in the UI. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
