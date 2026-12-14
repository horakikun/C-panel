const TOKEN_ALLOWED = /^[\x21-\x7E]+$/;

export function sanitizeToken(raw: string): string {
  return String(raw ?? "")
    .trim()
    .replace(/^Bearer\s+/i, "")
    .replace(/[\r\n"']/g, "");
}

export function validateToken(token: string): { ok: boolean; message?: string } {
  if (!token) {
    return { ok: false, message: "Cloudflare API token is required." };
  }
  if (!TOKEN_ALLOWED.test(token)) {
    return {
      ok: false,
      message: "Invalid token format — check for extra spaces or hidden characters",
    };
  }
  return { ok: true };
}
