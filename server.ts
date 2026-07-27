import { readFileSync, existsSync } from "fs";
import { join } from "path";
import { ensureDirectories, getSession } from "./lib/storage";
import { handleApi } from "./routes/api";
import { websocketHandlers, allClients } from "./routes/websocket";
import { initNetwork, registerSprite, updateHeartbeat, buildSpriteRegistration, isNetworkEnabled } from "./lib/network";
import { isAllowedOrigin } from "./lib/origin";
import { releaseSpriteHold } from "./lib/keepalive";

// Load .env file if present
const ENV_FILE = join(import.meta.dir, ".env");
if (existsSync(ENV_FILE)) {
  const envContent = readFileSync(ENV_FILE, "utf-8");
  for (const line of envContent.split("\n")) {
    const [key, ...valueParts] = line.split("=");
    if (key && valueParts.length > 0) {
      process.env[key.trim()] = valueParts.join("=").trim();
    }
  }
}

// Configuration
const PORT = parseInt(process.env.PORT || "8081");
const PUBLIC_DIR = join(import.meta.dir, "public");

// Ensure data directories exist
ensureDirectories();

// CORS headers for cross-origin requests.
//
// The API has no authentication, so a wildcard Access-Control-Allow-Origin let
// any site the user visited read chat transcripts, memories and the sprite
// roster, and issue writes. Headers are only sent for an origin that passes
// isAllowedOrigin, and the origin is echoed rather than wildcarded.
//
// The app's own UI is same-origin and needs none of this; the only cross-origin
// requests it makes are no-cors wake pings, whose responses are never read.
function corsHeadersFor(req: Request): Record<string, string> {
  const origin = req.headers.get("origin");
  if (!origin || !isAllowedOrigin(req)) return { Vary: "Origin" };

  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    Vary: "Origin",
  };
}

function addCorsHeaders(response: Response, req: Request): Response {
  const newHeaders = new Headers(response.headers);
  for (const [key, value] of Object.entries(corsHeadersFor(req))) {
    newHeaders.set(key, value);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: newHeaders,
  });
}

function getContentType(path: string): string {
  if (path.endsWith(".html")) return "text/html";
  if (path.endsWith(".css")) return "text/css";
  if (path.endsWith(".js")) return "text/javascript";
  if (path.endsWith(".json")) return "application/json";
  if (path.endsWith(".svg")) return "image/svg+xml";
  if (path.endsWith(".png")) return "image/png";
  return "text/plain";
}

// Start server
const server = Bun.serve({
  port: PORT,
  idleTimeout: 120, // seconds - needed for Claude summarization endpoints

  async fetch(req, server) {
    const url = new URL(req.url);

    // Handle CORS preflight
    if (req.method === "OPTIONS") {
      if (!isAllowedOrigin(req)) return new Response(null, { status: 403 });
      return new Response(null, { headers: corsHeadersFor(req) });
    }

    // API routes
    if (url.pathname.startsWith("/api/")) {
      // CORS keeps a foreign page from reading responses, but simple requests
      // are still delivered, so writes need an origin check of their own.
      if (req.method !== "GET" && req.method !== "HEAD" && !isAllowedOrigin(req)) {
        console.warn(`Rejected ${req.method} ${url.pathname} from origin: ${req.headers.get("origin")}`);
        return addCorsHeaders(new Response("Forbidden origin", { status: 403 }), req);
      }

      const response = await handleApi(req, url);
      if (response) return addCorsHeaders(response, req);
    }

    // Keepalive WebSocket
    if (url.pathname === "/ws/keepalive") {
      if (!isAllowedOrigin(req)) {
        console.warn(`Rejected keepalive WebSocket from origin: ${req.headers.get("origin")}`);
        return new Response("Forbidden origin", { status: 403 });
      }
      const upgraded = server.upgrade(req, { data: { type: "keepalive" } });
      if (!upgraded) return new Response("WebSocket upgrade failed", { status: 400 });
      return undefined;
    }

    // Chat WebSocket
    if (url.pathname === "/ws") {
      // Anything sent over this socket is forwarded to claude-hub, which runs
      // Claude with --dangerously-skip-permissions. Without this check any page
      // in the user's browser could open the socket and run commands here.
      if (!isAllowedOrigin(req)) {
        console.warn(`Rejected chat WebSocket from origin: ${req.headers.get("origin")}`);
        return new Response("Forbidden origin", { status: 403 });
      }

      const sessionId = url.searchParams.get("session");
      if (!sessionId) return new Response("Missing session ID", { status: 400 });

      const session = getSession(sessionId);
      if (!session) return new Response("Session not found", { status: 404 });

      const upgraded = server.upgrade(req, {
        data: { sessionId, cwd: session.cwd, claudeSessionId: session.claudeSessionId }
      });
      if (!upgraded) return new Response("WebSocket upgrade failed", { status: 400 });
      return undefined;
    }

    // Static files
    let filePath = url.pathname === "/" ? "/index.html" : url.pathname;
    try {
      const content = readFileSync(join(PUBLIC_DIR, filePath));
      return new Response(content, {
        headers: { "Content-Type": getContentType(filePath) },
      });
    } catch {
      return new Response("Not found", { status: 404 });
    }
  },

  websocket: websocketHandlers,
});

// Initialize sprite network for discovery
const networkEnabled = initNetwork();
if (networkEnabled) {
  // Register this sprite on startup
  const spriteInfo = buildSpriteRegistration();
  registerSprite(spriteInfo)
    .then(() => console.log(`Registered in sprite network as: ${spriteInfo.hostname}`))
    .catch((err) => console.error("Failed to register in sprite network:", err));

  // Heartbeat every 5 minutes to update lastSeen
  setInterval(() => {
    updateHeartbeat().catch((err) => console.error("Heartbeat failed:", err));
  }, 5 * 60 * 1000);
}

// Hot-reloading disabled to prevent constant app refreshes during conversations
// If you need hot-reload during development, uncomment this block:
// let reloadDebounce: ReturnType<typeof setTimeout> | null = null;
// watch(PUBLIC_DIR, { recursive: true }, (event, filename) => {
//   if (reloadDebounce) clearTimeout(reloadDebounce);
//   reloadDebounce = setTimeout(() => {
//     console.log(`File changed: ${filename}, notifying ${allClients.size} clients to reload`);
//     const msg = JSON.stringify({ type: "reload" });
//     for (const ws of allClients) {
//       try {
//         if (ws.readyState === 1) ws.send(msg);
//       } catch {}
//     }
//   }, 300);
// });

console.log(`Claude Mobile server running on http://localhost:${PORT}`);

// Release any sprite hold on shutdown. An unreleased task would keep the sprite
// billing until it expires, for a run that no longer exists.
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    releaseSpriteHold().finally(() => process.exit(0));
  });
}
