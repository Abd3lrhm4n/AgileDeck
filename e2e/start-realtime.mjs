// Starts an isolated Realtime Worker for the Playwright suite: fresh local Durable Object and
// rate-limit state, a throwaway room-code hash secret, and only the e2e web origin allowed.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

function requiredEnv(name) {
  const value = process.env[name];
  if (!value) {
    console.error(`${name} must be set; run this script through playwright.config.ts.`);
    process.exit(1);
  }
  return value;
}

const stateDir = requiredEnv("E2E_REALTIME_STATE_DIR");
const port = requiredEnv("E2E_REALTIME_PORT");
const allowedOrigins = requiredEnv("E2E_ALLOWED_ORIGINS");

const realtimeDir = fileURLToPath(new URL("../apps/realtime/", import.meta.url));
const wranglerBin = path.join(realtimeDir, "node_modules", "wrangler", "bin", "wrangler.js");

rmSync(stateDir, { recursive: true, force: true });

const child = spawn(
  process.execPath,
  [
    wranglerBin,
    "dev",
    "--port",
    port,
    "--ip",
    "127.0.0.1",
    "--persist-to",
    stateDir,
    "--show-interactive-dev-session=false",
    "--var",
    `ALLOWED_ORIGINS:${allowedOrigins}`,
  ],
  {
    cwd: realtimeDir,
    stdio: "inherit",
    env: {
      ...process.env,
      // Wrangler reads required secrets from the environment when no .dev.vars file defines them.
      ROOM_CODE_HASH_SECRET: process.env.ROOM_CODE_HASH_SECRET ?? randomBytes(32).toString("base64url"),
      WRANGLER_SEND_METRICS: "false",
    },
  },
);

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => child.kill(signal));
}
child.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
