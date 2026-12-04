const KEY = "horeki-token";

export function getToken(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

export function setToken(token: string | null) {
  try {
    if (token) localStorage.setItem(KEY, token);
    else localStorage.removeItem(KEY);
  } catch {
    /* ignore */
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
  /** True when the request was cancelled by the caller (not a server error). */
  aborted: boolean;
  /** True when the server did not answer in time. */
  timeout: boolean;

  constructor(
    message: string,
    status: number,
    body: Record<string, unknown> = {},
    options: { aborted?: boolean; timeout?: boolean } = {}
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    if (typeof body.code === "string") this.code = body.code;
    if (typeof body.field === "string") this.field = body.field;
    if (Array.isArray(body.hints)) this.hints = body.hints.filter((h): h is string => typeof h === "string");
    this.detail = body;
    this.aborted = options.aborted === true;
    this.timeout = options.timeout === true;
  }
}

/** True when the API refused the call because the seed password is still in use. */
export const isPasswordChangeRequired = (err: unknown) =>
  err instanceof ApiError && err.code === "PASSWORD_CHANGE_REQUIRED";

/** Readable message for any thrown value (ApiError, Error, string, …). */
export function errorMessage(err: unknown, fallback = "Something went wrong"): string {
  if (err instanceof Error && err.message) return err.message;
  if (typeof err === "string" && err) return err;
  return fallback;
}

/** Hints attached to an error, if the backend sent any. */
export function errorHints(err: unknown): string[] {
  return err instanceof ApiError && err.hints ? err.hints : [];
}

/**
 * Default ceilings for one API call.
 *
 * Every request used to hang forever when the server (or Cloudflare, reached
 * from the server) never answered — the spinner spun, the page looked frozen,
 * and the user's only way out was a reload. Reads are short; writes (apt, dpkg,
 * a tunnel create) legitimately take minutes, so they get a much larger budget.
 */
export const DEFAULT_TIMEOUT_MS = 20_000;
export const WRITE_TIMEOUT_MS = 180_000;

const NETWORK_ERROR =
  "Could not reach the panel's API. Check that horeki-api is running (sudo systemctl status horeki-api) and that this page is still online.";

export async function apiFetch<T = any>(
  path: string,
  options: RequestInit & { timeoutMs?: number; signal?: AbortSignal } = {}
): Promise<T> {
  const { timeoutMs, signal: outerSignal, ...init } = options;
  const method = String(init.method || "GET").toUpperCase();
  const budget = timeoutMs ?? (method === "GET" || method === "HEAD" ? DEFAULT_TIMEOUT_MS : WRITE_TIMEOUT_MS);

  const token = getToken();
  const headers: Record<string, string> = {
    ...(init.body ? { "Content-Type": "application/json" } : {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...((init.headers as Record<string, string>) || {}),
  };

  // One controller combines our timeout with the caller's cancellation, so a
  // page that unmounts (or a modal that closes) can abort work in flight.
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, budget);
  const forwardAbort = () => controller.abort();
  if (outerSignal) {
    if (outerSignal.aborted) controller.abort();
    else outerSignal.addEventListener("abort", forwardAbort, { once: true });
  }

  let res: Response;
  try {
    res = await fetch(path, { ...init, headers, signal: controller.signal });
  } catch (err) {
    if (timedOut) {
      throw new ApiError(`The panel API did not answer within ${Math.round(budget / 1000)}s. Nothing was changed — try again.`, 0, {}, { timeout: true });
    }
    if (controller.signal.aborted || (err instanceof DOMException && err.name === "AbortError")) {
      throw new ApiError("Request cancelled", 0, {}, { aborted: true });
    }
    throw new ApiError(NETWORK_ERROR, 0);
  } finally {
    clearTimeout(timer);
    if (outerSignal) outerSignal.removeEventListener("abort", forwardAbort);
  }

  if (res.status === 204) return undefined as T;

  const data = await res.json().catch(() => ({}));

  if (!res.ok) {
    if (res.status === 401 && !String(path).includes("/api/auth/login")) {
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
