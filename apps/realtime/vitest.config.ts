import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { type Plugin, defineConfig } from "vitest/config";

/** Drizzle Kit migration bundles import `.sql` files; Wrangler loads them via a Text rule, Vite needs this. */
function sqlAsText(): Plugin {
  return {
    name: "sql-as-text",
    enforce: "pre",
    transform(code, id) {
      if (!id.split("?")[0]?.endsWith(".sql")) return null;
      return { code: `export default ${JSON.stringify(code)};`, map: null };
    },
  };
}

export const TEST_ROOM_CODE_HASH_SECRET = "test-room-code-hash-secret-0123456789abcdef";

export default defineConfig({
  plugins: [
    sqlAsText(),
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          ROOM_CODE_HASH_SECRET: TEST_ROOM_CODE_HASH_SECRET,
          ALLOWED_ORIGINS: "http://localhost:3000",
          ROOM_CAPACITY: "5",
          HANDSHAKE_TIMEOUT_MS: "1500",
        },
      },
    }),
  ],
  test: {
    include: ["test/**/*.test.ts"],
    testTimeout: 20_000,
    // Structured operational logs are useful when a test fails, noise otherwise.
    silent: "passed-only",
  },
});
