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
    if (res.status === 401) {
      setToken(null);
    }
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data as T;
}

export function errorMessage(err: unknown, fallback = "Something went wrong"): string {
  if (err instanceof Error && err.message) return err.message;
  if (typeof err === "string" && err) return err;
  if (err && typeof err === "object" && "message" in err && typeof (err as { message: unknown }).message === "string") {
    return (err as { message: string }).message;
  }
  return fallback;
}

export function errorHints(err: unknown): string[] {
  const msg = errorMessage(err, "").toLowerCase();
  const hints: string[] = [];
  if (msg.includes("401") || msg.includes("unauthorized") || msg.includes("invalid credentials") || msg.includes("invalid token")) {
    hints.push("Check the token is valid and has Zone:Read, DNS:Edit, Cloudflare Tunnel:Edit and Analytics:Read permissions.");
    hints.push("If you rotated the token in Cloudflare, disconnect and paste the new one.");
  }
  if (msg.includes("analytics")) {
    hints.push("Traffic monitoring GraphQL needs the Analytics:Read permission on the token — DNS reads can work fine without it, which is why the DNS table loads but traffic shows an error.");
  }
  if (msg.includes("dns:edit") || msg.includes("dns_records") || msg.includes("dns: edit")) {
    hints.push("Adding/updating DNS records needs DNS:Edit on this zone — a read-only token loads the table but every write fails with 403.");
  }
  if (msg.includes("403") || msg.includes("forbidden") || msg.includes("permission")) {
    hints.push("The token is authenticated but lacks a required permission for this zone/account.");
  }
  if (msg.includes("404") || msg.includes("not found")) {
    hints.push("Make sure horeki-api is running and the Cloudflare routes are proxied under /api/cloudflare.");
  }
  if (msg.includes("failed to fetch") || msg.includes("network") || msg.includes("load failed")) {
    hints.push("Cannot reach the Horeki API — check that horeki-api (127.0.0.1:8091) is running.");
  }
  return hints;
}

export async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    return;
  } catch { /* fall through to legacy path */ }
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.select();
  try { document.execCommand("copy"); } catch { /* ignore */ }
  document.body.removeChild(ta);
}
