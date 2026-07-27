// Keeps the sprite awake while Claude is generating, using the platform Tasks API.
//
// A task is a hold on the current run: while at least one task is live the sprite
// runs, and it may pause again once the task is released or expires.
// See https://docs.sprites.dev/keeping-sprites-running/
//
// This replaces scripts/session-keepalive.sh, which echoed a line every 10s and
// relied on that output keeping the sprite active. Output is not a hold - the
// script's stdout went to a pipe with no reader - so it had no effect on pause
// behavior. The Tasks API is the supported mechanism.
//
// The hold is scoped to active generation rather than taken at boot: an
// unreleased task keeps the sprite billing, so it is acquired when a user
// message is sent and released as soon as the hub reports nothing generating.

import { existsSync } from "fs";

const SOCKET = process.env.SPRITE_API_SOCKET || "/.sprite/api.sock";
const TASK_NAME = "claude-generating";

// The docs' suggested default: a 5 minute expiry renewed every 60s leaves four
// missed heartbeats of margin while keeping an abandoned task from lingering.
// One hour is the per-task ceiling, so long runs must renew regardless.
const EXPIRE = "5m";
const RENEW_MS = 60 * 1000;

// The hub is proxied over WebSocket but its health endpoint is plain HTTP.
const HUB_HTTP_URL = (process.env.GO_HUB_URL || "ws://localhost:9090").replace(/^ws/, "http");

let renewTimer: ReturnType<typeof setInterval> | null = null;
let holding = false;
let ticking = false;

// Plain HTTP with a JSON body over the management socket, virtual host "sprite".
async function taskApi(method: string, path: string, body?: unknown): Promise<Response> {
  return fetch(`http://sprite${path}`, {
    method,
    unix: SOCKET,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  } as RequestInit & { unix: string });
}

// PUT upserts, so this both acquires the hold and renews it.
async function holdTask(): Promise<void> {
  const res = await taskApi("PUT", `/v1/tasks/${TASK_NAME}`, { expire: EXPIRE });
  if (!res.ok) {
    throw new Error(`Task upsert failed: ${res.status} ${await res.text()}`);
  }
}

async function deleteTask(): Promise<void> {
  const res = await taskApi("DELETE", `/v1/tasks/${TASK_NAME}`);
  // 404 means it already lapsed, which is the same end state we want.
  if (!res.ok && res.status !== 404) {
    throw new Error(`Task delete failed: ${res.status} ${await res.text()}`);
  }
}

// True while the hub reports at least one session generating.
async function isGenerating(): Promise<boolean> {
  try {
    const res = await fetch(`${HUB_HTTP_URL}/health`);
    if (!res.ok) return false;
    const health = await res.json();
    return health.keep_sprite_awake === true;
  } catch {
    // Hub unreachable: nothing we can keep awake for. Matches the old script,
    // which exited in this case.
    return false;
  }
}

function stopRenewing(): void {
  if (renewTimer) {
    clearInterval(renewTimer);
    renewTimer = null;
  }
}

// Renew while generation continues, release once it stops.
async function tick(): Promise<void> {
  if (ticking) return;
  ticking = true;
  try {
    if (await isGenerating()) {
      await holdTask();
      holding = true;
      return;
    }
    stopRenewing();
    if (holding) {
      // Cleared before the await: if the delete fails we must not wedge in a
      // state that blocks re-acquiring. The task lapses on its own anyway.
      holding = false;
      await deleteTask();
      console.log("[Keepalive] Generation finished, released sprite hold");
    }
  } catch (err) {
    console.error("[Keepalive] Renew failed:", err);
  } finally {
    ticking = false;
  }
}

// Called when a user message is sent. Takes the hold immediately rather than
// waiting for the first renew, because generation starts right away.
export async function holdSpriteDuringGeneration(): Promise<void> {
  if (!existsSync(SOCKET)) {
    // Not running inside a sprite (local dev): nothing to hold.
    return;
  }

  try {
    if (!holding) {
      await holdTask();
      holding = true;
      console.log(`[Keepalive] Holding sprite awake (task=${TASK_NAME}, expire=${EXPIRE})`);
    }
    if (!renewTimer) {
      renewTimer = setInterval(() => {
        tick().catch((err) => console.error("[Keepalive] Tick failed:", err));
      }, RENEW_MS);
    }
  } catch (err) {
    console.error("[Keepalive] Failed to hold sprite awake:", err);
  }
}

// Release on shutdown so a restart does not leave the sprite billing.
export async function releaseSpriteHold(): Promise<void> {
  stopRenewing();
  if (!holding) return;
  holding = false;
  try {
    await deleteTask();
    console.log("[Keepalive] Released sprite hold");
  } catch (err) {
    console.error("[Keepalive] Failed to release sprite hold:", err);
  }
}
