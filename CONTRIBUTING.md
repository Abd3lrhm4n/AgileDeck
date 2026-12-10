# Contributing

Thanks for helping improve Scrum Poker. This guide covers the local workflow and the rules every change must follow. The architecture and domain rules are defined in the [technical specification](./scrum-poker-technical-specification%20(1).md). If a change departs from it, update the specification or the deviations list in the [README](./README.md#implementation-notes-and-deviations-from-the-specification) in the same pull request.

## Setup

Follow [Getting started](./README.md#getting-started), then install the e2e browser once:

```sh
pnpm exec playwright install chromium
```

## Before opening a pull request

```sh
pnpm typecheck
pnpm test
pnpm test:e2e   # required for changes to the protocol, the room flow, or the UI
```

CI runs the same checks, plus dry-run bundles of the Realtime Worker and an OpenNext build of the web app.

## Where code goes

- **`packages/contracts`** is the single source of truth for WebSocket events, HTTP DTOs, and shared room types. Change the zod schema there first, then update both apps. It must not depend on either app.
- **`apps/realtime`** keeps Durable Object classes thin. Domain rules live in the services (`rooms/`, `participants/`, `voting/`), persistence in the repositories, and the wire protocol in `websocket/`.
- **`apps/web`** never talks to a database and never hosts WebSocket logic in Next.js route handlers. It reaches the Realtime Worker only through the shared contracts.

## Rules that protect privacy and security

- Never log, persist in plain text, or broadcast room codes, passwords, reconnect tokens, or unrevealed vote values. Use the structured `logEvent` helper and redact paths.
- Never send a vote value to anyone except its owner before the round is revealed. The tests check this; add a test when you touch voting or snapshots.
- Validate every client message on the server with the contract schemas, and authorize it against the socket's participant.
- All participants have equal permissions. Do not add owner or moderator checks.
- Do not commit secrets. `.dev.vars`, `.env*` (except the examples), and Wrangler state are gitignored. Keep it that way.

## Database changes

Schemas live in `apps/realtime/src/rooms/room-schema.ts` and `apps/realtime/src/directory/directory-schema.ts`. After changing one:

```sh
pnpm db:generate
```

Commit the generated SQL, journal, and `migrations.js` under `apps/realtime/drizzle/`. Never edit an applied migration; add a new one. Migrations run automatically on every Durable Object start, so they must be safe for rooms that already exist.

## Tests

- Prefer integration tests in `apps/realtime/test` that use real Durable Objects, WebSockets, and alarms through the Workers Vitest pool, over mocks.
- Add or update a Playwright flow in `e2e/` for user-visible behaviour. Wait for hydration with the helpers in `e2e/support/room.ts`, and keep the room count per run low: the local worker enforces production rate limits.
- Every bug fix comes with a test that fails without it.

## Pull request checklist

- [ ] `pnpm typecheck`, `pnpm test`, and (where relevant) `pnpm test:e2e` pass locally.
- [ ] Contract changes are reflected in both apps and their tests.
- [ ] No secrets, room codes, tokens, or vote values are logged or committed.
- [ ] Documentation is updated (README, specification, or deviations list) when behaviour or deployment changes.

By contributing, you agree that your contributions are licensed under the [MIT License](./LICENSE).
