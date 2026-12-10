import path from "node:path";

/**
 * By default the e2e suite runs its own Realtime Worker and web server on dedicated ports, so it
 * never reuses (or pollutes) a local `pnpm dev` session.
 */
export const REALTIME_PORT = 8790;
export const WEB_PORT = 3100;
export const REALTIME_URL = `http://127.0.0.1:${REALTIME_PORT}`;

/**
 * Origin of an already-deployed web app (for example the preview environment). When
 * `E2E_BASE_URL` is set, no local servers are started and local-only assertions are skipped.
 */
export const REMOTE_WEB_URL = process.env.E2E_BASE_URL ? new URL(process.env.E2E_BASE_URL).origin : undefined;
export const WEB_URL = REMOTE_WEB_URL ?? `http://localhost:${WEB_PORT}`;

const REPO_ROOT = path.resolve(__dirname, "..", "..");

/** Wrangler's local persistence for the e2e Realtime Worker. It is wiped every time the server starts. */
export const REALTIME_STATE_DIR = path.join(REPO_ROOT, "apps", "realtime", ".wrangler", "e2e-state");

/** Wrangler stores one SQLite file per Room Durable Object instance in this directory. */
export const ROOM_DURABLE_OBJECT_STATE_DIR = path.join(
  REALTIME_STATE_DIR,
  "v3",
  "do",
  "scrum-poker-realtime-dev-RoomDurableObject",
);
