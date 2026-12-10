// Builds the OpenNext bundle inside Linux Docker and writes it to apps/web/.open-next.
// Usage: NEXT_PUBLIC_REALTIME_URL=https://realtime.example.com pnpm build:web:docker
import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const outputDirectory = join(repositoryRoot, "apps", "web", ".open-next");
const realtimeUrl = process.env.NEXT_PUBLIC_REALTIME_URL;

if (!realtimeUrl || !URL.canParse(realtimeUrl)) {
  console.error("Set NEXT_PUBLIC_REALTIME_URL to the absolute URL of the Realtime Worker.");
  process.exit(1);
}

rmSync(outputDirectory, { recursive: true, force: true });

const result = spawnSync(
  "docker",
  [
    "build",
    "--file",
    join("docker", "web.Dockerfile"),
    "--target",
    "artifact",
    "--build-arg",
    `NEXT_PUBLIC_REALTIME_URL=${realtimeUrl}`,
    "--output",
    `type=local,dest=${outputDirectory}`,
    ".",
  ],
  { cwd: repositoryRoot, stdio: "inherit" },
);

if (result.error) {
  console.error(`Could not run docker: ${result.error.message}`);
  process.exit(1);
}
process.exit(result.status ?? 1);
