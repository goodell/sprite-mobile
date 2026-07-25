// Origin checks for WebSocket upgrades and CORS.
//
// Browsers always send an Origin header on a WebSocket handshake and scripts
// cannot forge it, so comparing Origin against the Host the request arrived on
// is enough to stop cross-site WebSocket hijacking: an attacker's page has a
// different origin, and /ws hands whatever it receives to claude-hub, which
// runs Claude with --dangerously-skip-permissions.
//
// A request with no Origin at all is allowed. Those are non-browser clients
// (curl, native app shells), and they are not a hijacking vector - anything
// that can open a raw socket to this port could connect no matter what we
// check here.
//
// Env is read on every call rather than at import time because server.ts loads
// .env after module initialization, so values are not available yet at import.

function toOrigin(value: string): string | null {
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

// Origins that are allowed even when they do not match the request Host.
// Needed when a reverse proxy (e.g. Tailscale Serve) rewrites Host to the
// local address while the browser still sends the external origin.
export function allowedOrigins(): string[] {
  const configured = [
    process.env.TAILSCALE_SERVE_URL,
    process.env.SPRITE_PUBLIC_URL,
    ...(process.env.ALLOWED_ORIGINS || "").split(","),
  ];

  const origins: string[] = [];
  for (const value of configured) {
    const trimmed = value?.trim();
    if (!trimmed) continue;
    const origin = toOrigin(trimmed);
    if (origin) origins.push(origin);
  }
  return origins;
}

export function isAllowedOrigin(req: Request): boolean {
  const origin = req.headers.get("origin");

  // Non-browser client. See note above.
  if (!origin) return true;

  // Opaque origin: sandboxed iframe, or a document loaded from a data: URL.
  if (origin === "null") return false;

  const normalized = toOrigin(origin);
  if (!normalized) return false;

  // Same-origin: the page was served by this host, so it is our own UI.
  // Host is compared rather than any X-Forwarded-* header, which a client
  // could set freely.
  const host = req.headers.get("host");
  if (host) {
    try {
      if (new URL(normalized).host === host) return true;
    } catch {}
  }

  return allowedOrigins().includes(normalized);
}
