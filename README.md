# Scrum Poker

Open-source, anonymous, real-time Scrum Poker. Create a room, share its link, vote on estimates together, and reveal the results. No accounts, no application server, and no external database: every room is its own SQLite-backed Cloudflare Durable Object.

The design is described in the [technical specification](./scrum-poker-technical-specification%20(1).md). This README covers running, testing, and deploying the implementation.

## Features

- Anonymous rooms addressed by a 10-character, case-sensitive room code that acts as the access key, with an optional room password.
- Real-time presence, vote progress, and reveal over WebSockets (Durable Objects Hibernation API).
- Everyone is equal: any participant can start, cancel, or reveal a round. The creator has no special role.
- Vote values stay on the server until reveal; other participants only see *who* has voted.
- Late joiners enter the current round; anyone without a vote shows an empty card after reveal.
- Refresh and reconnect with a stable reconnect credential kept in `sessionStorage`.
- Rooms survive hibernation and restarts, stay recoverable for 24 hours after everyone leaves, and are then cleaned up by an alarm.

## Architecture

```mermaid
flowchart LR
  browser["Browser"]
  web["Web Worker<br/>Next.js via OpenNext"]
  subgraph realtime["Realtime Worker"]
    router["HTTP + WebSocket router<br/>rate limits, CORS"]
    directory[("Room Directory DO<br/>SQLite + Drizzle")]
    room[("Room DO, one per room<br/>SQLite + Drizzle")]
  end
  browser -- "pages and assets" --> web
  browser -- "POST /v1/rooms" --> router
  browser -- "WebSocket /v1/rooms/:code/socket" --> router
  router -- "register or look up a code hash" --> directory
  router -- "only for registered codes" --> room
```

- **Room Directory Durable Object**: a single object that stores HMAC hashes of active room codes. The Realtime Worker checks it before routing, so probing unknown codes never creates per-room objects.
- **Room Durable Object**: one per room. It owns participants, rounds, and votes in its own SQLite database and accepts WebSockets through the Hibernation API. Expiry is scheduled with Durable Object alarms.
- **Drizzle ORM** defines both schemas. Generated migrations are applied automatically whenever an object starts.
- **Next.js frontend**: deployed separately with OpenNext. It has no database access and talks only to the Realtime Worker.

### Repository layout

| Path | Contents |
| --- | --- |
| [`packages/contracts`](./packages/contracts) | Shared zod schemas and types for WebSocket events, the HTTP API, and room state |
| [`apps/realtime`](./apps/realtime) | Realtime Worker, Room and Room Directory Durable Objects, Drizzle schemas and migrations |
| [`apps/web`](./apps/web) | Next.js App Router frontend styled with Tailwind CSS |
| [`e2e`](./e2e) | Playwright browser tests for the acceptance flows |
| [`docker`](./docker), [`scripts`](./scripts) | Linux build of the OpenNext bundle, for Windows hosts |
| [`.github/workflows`](./.github/workflows) | CI and deployment pipelines |

## Getting started

Prerequisites: Node.js 22 or newer and pnpm 12. Run `corepack enable` or `npm install --global pnpm@12`.

```sh
pnpm install

# Local secret for the Realtime Worker (at least 32 characters; never commit .dev.vars).
cp apps/realtime/.dev.vars.example apps/realtime/.dev.vars
# Where the browser reaches the Realtime Worker.
cp apps/web/.env.example apps/web/.env.local

pnpm dev
```

`pnpm dev` starts the Realtime Worker on <http://localhost:8787> and the web app on <http://localhost:3000>. Durable Object state is persisted under `apps/realtime/.wrangler/`; delete that folder to start fresh.

### Run with Docker Compose

With Docker Desktop and Docker Compose v2 installed, prepare the local Realtime Worker secret and start both services:

```sh
cp apps/realtime/.dev.vars.example apps/realtime/.dev.vars
docker compose up --build
```

Open <http://localhost:3000>. The Realtime Worker is available on port `8787`; Docker Compose keeps its Durable Object state in a named volume. Stop the services with `Ctrl+C`. Use `docker compose down -v` to also remove the persisted Docker volumes, including room state and dependency caches. Rebuild with `docker compose up --build` after changing dependencies.

If either default port is already in use, set `WEB_PORT` and/or `REALTIME_PORT` before starting. For example, in PowerShell:

```powershell
$env:WEB_PORT = "3001"
$env:REALTIME_PORT = "8788"
docker compose up --build
```

Compose updates the frontend's Realtime URL and the Worker CORS origin to match those ports.

### Scripts

| Command | Description |
| --- | --- |
| `pnpm dev` | Run the Realtime Worker and the web app together (`dev:realtime` and `dev:web` run one each) |
| `pnpm test` | Unit and integration tests for every package. Realtime tests run inside the Workers runtime |
| `pnpm typecheck` | Type-check every package and the e2e suite |
| `pnpm test:e2e` | Build the web app and run the Playwright suite against fresh local servers |
| `pnpm build` | Production `next build` of the web app |
| `pnpm build:web:docker` | Build the deployable OpenNext bundle inside Linux Docker (see [Windows](#building-the-web-app-on-windows)) |
| `pnpm db:generate` | Generate Drizzle migrations after changing a schema in `apps/realtime/src/**/*-schema.ts` |

## Testing

- **Contracts and web** (`vitest`): schema validation, the client room-state reducer, the WebSocket connection client (handshake, reconnect, and backoff), vote summaries, session storage, and link handling.
- **Realtime** (`@cloudflare/vitest-plugin`): real Durable Objects, SQLite, WebSockets, and alarms inside workerd. Covers room creation and lookup, passwords, reconnect without token rotation, voting privacy, late joiners, capacity, handshake timeouts, hibernation, expiry, and room isolation. The tests provide their own bindings, so no `.dev.vars` is needed.
- **End-to-end** (Playwright): the browser flows of §14.3 of the specification. `pnpm test:e2e` starts a dedicated Realtime Worker on port 8790 with fresh state and a production web build on port 3100, so it never touches a running `pnpm dev`. Install the browser once with `pnpm exec playwright install chromium`.

To run the browser suite against a deployed environment instead, set `E2E_BASE_URL`:

```sh
E2E_BASE_URL=https://scrum-poker-web-preview.<account>.workers.dev pnpm test:e2e
```

In that mode no local servers are started. The check that counts local Room Durable Object files is skipped; everything else still runs. Each run creates three rooms, so run it against preview, not production.

## Configuration

### Realtime Worker ([`apps/realtime/wrangler.jsonc`](./apps/realtime/wrangler.jsonc))

| Name | Kind | Default | Purpose |
| --- | --- | --- | --- |
| `ROOM_CODE_HASH_SECRET` | secret, required | none | HMAC key for room-code hashes, at least 32 characters. It must never change once rooms exist, otherwise every existing room becomes unreachable. Use a different value for each environment |
| `ALLOWED_ORIGINS` | var | local web origins | Comma-separated browser origins allowed for CORS and WebSockets. Values must match exactly (scheme, host, port, no trailing slash) |
| `ROOM_CAPACITY` | var | `20` | Maximum participants per room |
| `EMPTY_ROOM_RETENTION_MS` | var | `86400000` | How long a room survives after its last participant disconnects |
| `HANDSHAKE_TIMEOUT_MS` | var | `10000` | Time an unauthenticated socket has to join or resume |
| `RESERVATION_TTL_MS` | var | `60000` | Lifetime of a pending directory reservation during room creation |

Rate limits are bindings (`CREATE_ROOM_LIMITER` 10/min, `ROOM_LOOKUP_LIMITER` 120/min, `PASSWORD_FAILURE_LIMITER` 5/min). Each environment has its own namespace IDs.

Generate a secret with:

```sh
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

### Web app

| Name | Purpose |
| --- | --- |
| `NEXT_PUBLIC_REALTIME_URL` | Absolute URL of the Realtime Worker. It is inlined into the browser bundle **and** the Content Security Policy at build time, so rebuild after changing it |

## Deployment

The frontend and the realtime backend deploy independently to Cloudflare Workers. Each has `preview` and `production` environments; the top-level wrangler configuration is for local development only. Environments never share Durable Object data, rate-limit namespaces, or secrets.

| Worker | Preview | Production |
| --- | --- | --- |
| Realtime | `scrum-poker-realtime-preview` | `scrum-poker-realtime` |
| Web | `scrum-poker-web-preview` | `scrum-poker-web` |

### With GitHub Actions

[`deploy.yml`](./.github/workflows/deploy.yml) runs the full [CI](./.github/workflows/ci.yml) first. It then deploys the Realtime Worker, then the web app. After a preview deploy, it runs the Playwright suite against the deployed preview. Pushes to `main` deploy **preview**. Run the workflow manually to choose `preview` or `production`.

Create GitHub Environments named `preview` and `production`. Adding required reviewers on `production` is recommended. Configure each environment with:

| Name | Kind | Value |
| --- | --- | --- |
| `CLOUDFLARE_API_TOKEN` | secret | API token with the *Edit Cloudflare Workers* permission |
| `CLOUDFLARE_ACCOUNT_ID` | secret | Cloudflare account ID |
| `ROOM_CODE_HASH_SECRET` | secret | The environment's stable room-code secret. Uploaded with every Realtime deployment. If omitted, the secret already stored on the Worker is kept |
| `WEB_URL` | variable | Public URL of the web app, for example `https://scrum-poker-web-preview.<account>.workers.dev` |
| `REALTIME_URL` | variable | Public URL of the Realtime Worker, for example `https://scrum-poker-realtime-preview.<account>.workers.dev` |
| `ALLOWED_ORIGINS` | variable, optional | Overrides the allowed origins (for example a custom domain plus `workers.dev`). Defaults to the origin of `WEB_URL` |

`workers.dev` URLs follow the pattern `https://<worker-name>.<account-subdomain>.workers.dev`, so both URLs are known before the first deployment.

### Manually

```sh
# Once per environment: store the room-code secret.
cd apps/realtime
pnpm exec wrangler secret put ROOM_CODE_HASH_SECRET --env preview

# Realtime Worker. Allow the web app's origin.
pnpm exec wrangler deploy --env preview --var "ALLOWED_ORIGINS:https://scrum-poker-web-preview.<account>.workers.dev"

# Web app.
cd ../web
NEXT_PUBLIC_REALTIME_URL=https://scrum-poker-realtime-preview.<account>.workers.dev pnpm run deploy:preview
```

Use `production` and `deploy:production` for production. You can also replace the placeholder `ALLOWED_ORIGINS` values in `apps/realtime/wrangler.jsonc` instead of passing `--var`.

### Building the web app on Windows

OpenNext does not build reliably on native Windows. Build the bundle in Linux Docker, then deploy it from the host:

```powershell
$env:NEXT_PUBLIC_REALTIME_URL = "https://scrum-poker-realtime-preview.<account>.workers.dev"
pnpm build:web:docker                       # writes apps/web/.open-next
cd apps/web
pnpm exec wrangler deploy --env preview     # deploys the prebuilt bundle without rebuilding
```

### Operations

- Workers invocation logs are disabled because request URLs contain room codes. Application logs are structured events that never include room codes, passwords, reconnect tokens, or unrevealed votes. Observe them with `wrangler tail --env <environment>` or Workers Logs.
- Durable Object CPU, requests, and storage are visible in the Cloudflare dashboard. Free-plan limits change, so check them before launch. This project does not promise unlimited free hosting.

## Security and privacy

- Room codes come from a CSPRNG: 10 characters from a 64-character URL-safe alphabet, giving 60 bits of entropy. The directory stores only `HMAC-SHA-256(ROOM_CODE_HASH_SECRET, code)`, and a Room Durable Object is reached only after that hash is found there.
- Room URLs are bearer secrets. The web app sends `Referrer-Policy: no-referrer`, marks room pages `no-store` and `noindex`, and uses a strict Content Security Policy that allows connections only to its own origin and the Realtime Worker.
- Room passwords are stored only as a salted verifier: PBKDF2-SHA-256, 100,000 iterations, 16-byte salt, versioned format. Failed attempts are rate-limited.
- Reconnect tokens have 256 bits of entropy. Only their SHA-256 hash is stored. They are never placed in URLs or sent to other participants, and they are not rotated on resume.
- All client messages are validated with the shared zod schemas. Every command is authorized against the socket's participant.

## Implementation notes and deviations from the specification

- **Password hashing**: the specification prefers Argon2id pending a Workers spike. The implementation uses PBKDF2-SHA-256 because the Workers WebCrypto PBKDF2 implementation caps iterations at 100,000, which is below the 600,000 OWASP recommends. The verifier string records the algorithm and iteration count, so it can be upgraded later.
- **Protocol additions**: a `participant.left` event and a `ROUND_IN_PROGRESS` error code. A rejected socket receives an `error` event before it is closed. The last 512 successful command `requestId`s per room are retained in SQLite, scoped to each participant and committed atomically with the command. Retries within that window are acknowledged without re-applying the command, even after hibernation or reconnect. Receipts expire with the room.
- **Missing or wrong passwords** keep the unauthenticated socket open until its handshake timeout. The web client still closes it and opens a fresh socket for every attempt.
- **Rosters**: a participant who leaves during voting without having voted is removed from the current round. Offline participants stay on it.
- **Expiry**: an expired room deletes its participants, rounds, and votes. It keeps a minimal tombstone so late connections get a clean "unavailable" response. A created room that nobody ever connects to also expires after the retention period.
- **Rate limits** are best-effort, as the Cloudflare Rate Limiting API is per location and eventually consistent. Password lockout is therefore best-effort too.
- **Client behaviour**: joins are never retried automatically. Opening the same session in a second tab replaces the first, which offers *Use this tab instead*.
- **Content Security Policy** allows `'unsafe-inline'` scripts because Next.js inlines its bootstrap scripts. `'unsafe-eval'` is added only in development.
- **Frontend adapter**: OpenNext was selected. The deployment proof of concept was done locally: the full Playwright suite passes against the OpenNext bundle running in workerd. `vinext` was not evaluated.
- **Release**: preview and production environments are configured, but deploying them requires Cloudflare credentials (see [Deployment](#deployment)).

## Contributing

See [CONTRIBUTING.md](./CONTRIBUTING.md).

## License

[MIT](./LICENSE)
