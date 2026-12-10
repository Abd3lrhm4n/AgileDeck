# Scrum Poker — Technical Specification

**Document status:** Proposed architecture  
**Version:** 1.1  
**Last updated:** 2026-11-30  
**Application type:** Open-source, anonymous, real-time Scrum Poker  

---

## 1. Purpose

This document defines the initial technical architecture and functional contracts for a free-to-use Scrum Poker web application.

The application allows a group to create a planning-poker room, invite participants using a room code, vote on work estimates in real time, and reveal the results together. Participants do not need accounts.

The room must remain available when any participant disconnects; it must not depend on the browser or identity of the person who created it. Room state, participants, rounds, and votes must survive Durable Object hibernation and runtime restarts.

### 1.1 Goals

- Anonymous room creation and joining using a 10-character, high-entropy room code that acts as the room access key.
- Optional room password for an additional access-control layer.
- Real-time participant presence and voting over WebSockets.
- No traditional application server to operate.
- No external database server, Redis, or message broker.
- Persistent relational storage using SQLite.
- Use an ORM and generated migrations.
- Keep rooms independent so activity in one room does not block another room.
- Treat the room creator exactly like every other participant; no owner or moderator privileges.
- Allow any authenticated participant to reveal the current round.
- Allow late joiners to enter an in-progress or already-revealed round, with an empty card until they submit a vote in an unrevealed round.
- Support browser refresh and temporary network disconnections without rotating reconnect credentials.
- Keep deployment and operations suitable for a small open-source project.

### 1.2 Non-goals for the first release

- User accounts, email, OAuth, or organization management.
- Jira, Azure DevOps, GitHub, or other issue-tracker integrations.
- Persistent global room discovery or room search.
- Cross-room analytics.
- Chat, voice, video, or screen sharing.
- Owner, moderator, or role-management features.
- Guaranteed unlimited hosting. Cloudflare free-plan quotas and platform limits still apply.

---

## 2. Architecture decisions

| Area | Decision |
|---|---|
| Frontend | Next.js App Router + React + TypeScript |
| Styling | Tailwind CSS |
| Realtime API | Cloudflare Worker |
| Realtime transport | WebSockets using the Durable Objects Hibernation WebSocket API |
| Room isolation | One SQLite-backed Room Durable Object per room |
| Room lookup | One SQLite-backed Room Directory Durable Object, consulted before routing to a room object |
| Database | SQLite embedded in each Durable Object (room databases plus the small directory database) |
| ORM | Drizzle ORM, using `drizzle-orm/durable-sqlite` for both Durable Object classes |
| Schema management | Drizzle Kit-generated migrations, applied by Drizzle's Durable Objects migrator |
| Room access | 10-character cryptographically random room code; optional room password |
| Participant identity | Anonymous participant ID and stable high-entropy reconnect credential |
| Credential rotation | No automatic reconnect-token rotation |
| Permissions | All participants have equal permissions; no owner or moderator role |
| Scheduling | Durable Object Alarms for room expiry and directory reservation cleanup |
| Source control | GitHub monorepo |

### 2.1 Why Drizzle ORM

Drizzle has a dedicated Cloudflare Durable Objects SQLite integration. The application should use:

- `drizzle-orm/durable-sqlite` to create the database instance.
- `drizzle-orm/durable-sqlite/migrator` to apply generated migrations.
- `drizzle-kit` to generate version-controlled SQL migrations from TypeScript schema definitions.

Use the Durable Objects-specific driver, not a file-based SQLite adapter such as `better-sqlite3`. The database is managed by Cloudflare and is attached to each Durable Object.

**ORM rule:** Application repositories and services use Drizzle. Do not write raw SQL in business services. Raw SQL should be limited to cases where Drizzle does not expose a required SQLite feature, and such use must be documented.

### 2.2 Why one Room Durable Object per room

A room is an independent coordination boundary. Its Room Durable Object is responsible for:

- Its own SQLite database.
- Its WebSocket connections.
- Its room, participant, round, and vote rules.
- Its room password verifier, if the room is password-protected.
- Its expiration lifecycle.

The same case-sensitive room code always resolves to the same deterministic Room Durable Object ID. Different room codes resolve to different objects. The room database itself does not need to store the raw code; the Room Durable Object identity and directory registration are sufficient for routing.

### 2.3 Why a Room Directory Durable Object is also required

Calling a method on a Durable Object stub can instantiate that Durable Object. If every arbitrary room-code request is routed directly to `idFromName(roomCode)`, random probing can create many otherwise-useless room objects.

To prevent that, add one small **Room Directory Durable Object** with its own SQLite database. It stores a hash of each registered room code and whether the registration is active or temporarily reserved during room creation.

The Worker must query the directory first. It may call a Room Durable Object only when the directory confirms that the code is registered. Unknown codes therefore cause a directory lookup, not a new per-room Durable Object.

The directory is a control-plane component: it is used for room creation, joining, and room cleanup only. Vote messages and other live room events go directly to the Room Durable Object and do not pass through the directory.

A single directory object is the simplest MVP design. It may become a join/create bottleneck at unusually high scale; if that happens, partition the directory by a deterministic prefix of the room-code hash. Do not introduce sharding pre-emptively.

---

## 3. System context and component responsibilities

```mermaid
flowchart TB
    Browser[Participant browser]
    Next[Next.js application]
    Worker[Realtime Cloudflare Worker]
    Directory[Room Directory Durable Object]
    DirectoryDB[(Directory SQLite)]
    RoomA[Room Durable Object: ABC123]
    RoomB[Room Durable Object: XYZ789]
    RoomADB[(Room ABC123 SQLite)]
    RoomBDB[(Room XYZ789 SQLite)]

    Browser -->|HTTPS| Next
    Browser <-->|WSS| Worker
    Worker -->|create / lookup code hash| Directory
    Directory --> DirectoryDB
    Worker -->|registered code only| RoomA
    Worker -->|registered code only| RoomB
    RoomA --> RoomADB
    RoomB --> RoomBDB
```

### 3.1 Next.js frontend

Responsible for:

- Home page and create-room form.
- Join-room flow using a shared room URL or manually entered room code.
- Optional room-password prompt.
- Room page and estimation cards.
- Participant list, online presence, and per-participant voted/not-voted status.
- Current round and revealed results.
- Browser-side WebSocket lifecycle and reconnection.
- Storing the participant reconnect credential in browser storage.

The frontend must not connect directly to SQLite or access Durable Object storage. It communicates with the Realtime Worker over HTTPS and WSS.

### 3.2 Realtime Worker

Responsible for:

- Validating HTTP routes and WebSocket upgrade requests.
- Validating the room-code character set and exact length without changing its case.
- Applying best-effort edge rate limits before directory lookups.
- Calling the Room Directory Durable Object to verify that a room code is registered.
- Routing only registered room codes to their Room Durable Object.
- Applying request-size and basic abuse protections.
- Keeping environment secrets and deployment configuration.

The Worker should contain minimal business logic. Room-specific decisions belong inside the Room Durable Object.

### 3.3 Room Directory Durable Object

Responsible for:

- A small SQLite registry containing hashes of room codes, not the raw room codes.
- Atomically reserving a candidate room code during room creation.
- Marking a reservation active after the room has been initialized successfully.
- Confirming that a room code exists before the Worker contacts its Room Durable Object.
- Removing a room registration after the room expires.
- Cleaning up abandoned, time-limited creation reservations using a Durable Object Alarm.

The directory does not store participants, votes, room passwords, or WebSocket connections.

### 3.4 Room Durable Object

Responsible for:

- Creating and loading room state.
- Applying Drizzle migrations before handling room operations.
- Validating the room password when one is configured.
- Authenticating joins and reconnects.
- Accepting hibernatable WebSocket connections.
- Processing participant, vote, and round commands.
- Persisting state changes through Drizzle.
- Broadcasting authorized events to connected participants.
- Scheduling room expiration through its alarm.

### 3.5 SQLite storage

Each Room Durable Object has a private SQLite database. The Room Directory Durable Object has a separate small SQLite database. Neither database is an externally managed database server.

---

## 4. Room addressing and creation

### 4.1 Room code is the room access key

A room code is both the room locator and the bearer access key. Anyone who knows the code may join the room unless a password was configured when the room was created.

Generate exactly 10 characters using a cryptographically secure random generator and this URL-safe 64-character alphabet:

```text
0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-_
```

This provides 60 bits of random space (`64^10 = 2^60`). The `-` and `_` characters are URL-safe symbols, so codes can be placed in a path without extra encoding. Codes are **case-sensitive**. Do not uppercase or otherwise normalize them.

Validation pattern:

```regex
^[A-Za-z0-9_-]{10}$
```

Use `crypto.getRandomValues()` and a uniform mapping to the 64-character alphabet. Do not use `Math.random()`, sequential IDs, timestamps, or user-selected room codes.

Treat room codes as secrets:

- Do not log raw room codes.
- Do not send room URLs to analytics or third-party tracking services.
- Set `Referrer-Policy: no-referrer` on room pages.
- Avoid third-party resources on room pages where the full URL could be sent as a referrer.
- Do not reveal room existence through an unauthenticated public listing endpoint.

### 4.2 Optional room password

Room creation may include an optional password. If configured, joining requires both the room code and the password. If no password is configured, the room code alone is sufficient.

- The password is an additional access barrier, not a replacement for the room code.
- Never store the password in plaintext.
- Store a salted password hash and KDF parameters in the room's SQLite database.
- Verify the password inside the Room Durable Object before creating a new participant.
- A participant reconnecting with a valid reconnect credential does not need to re-enter the room password.
- Rate-limit failed password attempts.

Use Argon2id for password hashing when the selected Workers-compatible implementation passes a deployment/performance spike. Follow current OWASP minimum guidance (at least 19 MiB memory, 2 iterations, parallelism 1). If Argon2id cannot be implemented safely in the Workers runtime, use PBKDF2-HMAC-SHA-256 with at least 600,000 iterations via Web Crypto, after benchmarking the CPU cost. Never substitute a fast hash such as plain SHA-256.

### 4.3 Room Directory lookup and object routing

The Worker must perform the following checks before routing to a Room Durable Object:

1. Validate the exact 10-character room-code format.
2. Apply a best-effort edge rate limit to the join/lookup request.
3. Compute `HMAC-SHA-256(ROOM_CODE_HASH_SECRET, roomCode)` and ask the Room Directory Durable Object whether the keyed hash has an active registration.
4. If the directory reports no active registration, return a generic room-unavailable response and do not call the Room Durable Object namespace.
5. If the directory confirms the room, derive the Room Durable Object ID from the original case-sensitive code and forward the request.

Conceptually:

```ts
const codeHash = await hmacSha256(env.ROOM_CODE_HASH_SECRET, roomCode);
const registered = await directoryStub.isActive(codeHash);

if (!registered) {
  return genericRoomUnavailableResponse();
}

const roomId = env.ROOMS.idFromName(`room:${roomCode}`);
const roomStub = env.ROOMS.get(roomId);
return roomStub.fetch(request);
```

Creating a stub does not instantiate an object; invoking a method on it does. The directory check prevents unknown codes from reaching a per-room object at all.

### 4.4 Create-room flow

1. The browser sends `POST /v1/rooms` with the creator's display name, optional room password, and optional room settings.
2. The Worker validates the request and generates a candidate 10-character room code.
3. The Worker computes the keyed code hash and asks the Room Directory to reserve it atomically. If it is already registered, generate another candidate and retry a limited number of times.
4. The Worker derives the Room Durable Object ID and invokes an initialization method, passing the keyed code hash (not the raw room code) and the room configuration.
5. The Room Durable Object initializes its SQLite schema, creates the room with the `directoryCodeHash`, stores the optional password verifier, and creates the first participant. The creator is an ordinary participant and receives no special role.
6. The Worker asks the directory to mark the reservation active.
7. The API returns the room code, participant ID, stable reconnect credential, and WebSocket URL.
8. The browser opens the WebSocket and authenticates with `session.resume` using the participant credential returned by room creation.
9. If room initialization fails, release the directory reservation. Reservations that are never activated expire automatically after a short pending-reservation window (for example, 60 seconds).

Room creation must be idempotent within a single request where practical. A failed response must not leave a permanently reserved code.

### 4.5 Join-room flow

1. The browser opens the WebSocket using the room code in the path.
2. The Worker validates the code and checks the Room Directory before contacting the Room Durable Object.
3. The first application message must be either `session.join` or `session.resume`.
4. For `session.join`, the participant sends a display name and the optional room password. The Room Durable Object validates the password if configured and creates a participant.
5. For `session.resume`, the Room Durable Object validates the participant ID and stable reconnect credential. No token rotation occurs.
6. The server sends a complete `room.snapshot` to the authenticated connection.
7. The server broadcasts `participant.joined` or the appropriate presence update to other participants.

Unauthenticated WebSocket connections receive no room snapshot or broadcasts and cannot submit room commands. Close a connection that does not complete its initial session handshake within 10 seconds. See Section 11.4 for how this timeout coexists with WebSocket hibernation.

---

## 5. Equal participant permissions and disconnect rules

There is no room owner role and no moderator role. The participant who creates the room is treated exactly like every participant who joins later. The system must not persist a creator ID or moderator ID.

### 5.1 Equal permissions

Every authenticated participant has the same permissions:

| Action | Any authenticated participant |
|---|---:|
| Join room | Yes, with room code and optional password |
| Rename self | Yes |
| Cast or change own vote | Yes, while the current round is voting |
| Reveal current round | Yes |
| Start the next round | Yes |
| Cancel the current voting round | Yes |
| Leave room | Yes |

There is no moderator transfer, moderator election, creator-only room close, or owner override in the MVP. Automatic room expiration replaces a manual owner-controlled close operation.

Because everyone can reveal, any participant can reveal before every participant has voted. This is intentional and should be reflected in the UI (for example, show the current vote count next to the Reveal button).

### 5.2 Participant disconnect

- A WebSocket disconnect does not delete the participant.
- A disconnect does not delete their previous votes.
- A participant can reconnect using the same stable reconnect credential.
- A participant's online status is derived from active WebSocket connections, not from a persisted `IsOnline` database flag.
- A temporary socket disconnect updates presence to offline.
- The explicit `participant.leave` command marks membership as left and broadcasts `participant.left`; it does not erase that participant's existing card from the current round's history.
- For the MVP, allow one active WebSocket session per participant. A newly authenticated session may replace the old session.

### 5.3 All participants disconnect

When the last WebSocket closes:

- Persist `emptySinceAt` and `expiresAt`.
- Set the room expiration to 24 hours after the last disconnect.
- Keep the room, participants, rounds, and votes in SQLite.
- Do not destroy the Durable Object or delete data immediately.

When a participant reconnects before expiration:

- Clear `emptySinceAt` and `expiresAt`.
- Cancel or reschedule the expiration alarm.
- Restore the room from SQLite.

The 24-hour value is an initial product policy, not a platform requirement. It can be changed later without changing the architecture.

**Terminology:** The room remains persisted and reachable; it does not need to remain continuously executing in memory. Cloudflare can hibernate the Durable Object while preserving healthy WebSocket connections and persistent storage.

---

## 6. Persistence and Durable Object lifecycle

### 6.1 Source of truth

SQLite is the source of truth for all durable business state.

| State | Storage |
|---|---|
| Room identity, settings, and optional password verifier | Room SQLite |
| Participant identity and reconnect credential hash | Room SQLite |
| Round history and round membership | Room SQLite |
| Votes | Room SQLite |
| Room expiration deadline | Room SQLite |
| Registered room-code hashes and pending reservations | Directory SQLite |
| Active WebSocket connections | Durable Object WebSocket runtime |
| WebSocket-to-participant association | Serialized WebSocket attachment |
| Temporary caches | In-memory only; safe to rebuild |

Never rely on an in-memory `Map` as the only copy of room or participant state.

### 6.2 WebSocket Hibernation API

Use the Durable Objects Hibernation WebSocket API for authenticated room sockets:

- Accept the server-side socket with `ctx.acceptWebSocket(serverSocket)`.
- Do not use `serverSocket.accept()` for room sockets that should hibernate.
- Implement `webSocketMessage`, `webSocketClose`, and `webSocketError` handlers.
- Store only minimal connection metadata using `serializeAttachment`, such as `participantId`, `sessionId`, and protocol version.
- Restore connection metadata from `deserializeAttachment` and `ctx.getWebSockets()` after hibernation.
- Never store reconnect credentials, room passwords, or vote values in WebSocket attachments.
- After hibernation or reinitialization, load authoritative room state from SQLite.

### 6.3 Drizzle initialization and migrations

- Define the Room and Directory schemas in TypeScript using Drizzle's SQLite schema API.
- Generate migration files with Drizzle Kit.
- Bundle migration files with the Realtime Worker.
- Initialize each database with `drizzle-orm/durable-sqlite`.
- Run the Durable Objects Drizzle migrator before handling operations for that object.
- Use a startup concurrency barrier so requests cannot query an unmigrated schema.
- Await migration completion. Do not fire-and-forget migration work.
- Keep migrations backward-compatible where possible because existing rooms may first wake after a deployment.
- The Room Directory has its own migration set and schema version. Do not assume a room database migration automatically migrates the directory database.

Each new Room Durable Object database receives the current Room migration set. The Room Directory database is migrated once when the directory object is initialized.

### 6.4 Alarms

The Room Durable Object needs one scheduled alarm for room expiration. There is no moderator timeout or failover alarm because the product has no moderator role.

The Room Directory Durable Object needs an alarm to remove abandoned `reserved` registrations whose short reservation deadline has passed. Active registrations are removed when their Room Durable Object expires and calls the directory's unregister operation.

Room expiration alarm behavior:

1. Reload the room from SQLite.
2. Re-check connected sockets; never assume the state that originally scheduled the alarm is still current.
3. If a participant reconnected and the room is no longer empty, clear the expiration deadline and stop.
4. If the room is still empty and expiration is due, mark it expired and delete its room data transactionally (or retain only a minimal tombstone if required for error reporting).
5. Unregister the room-code hash from the Room Directory.
6. Ensure cleanup is idempotent. If unregistering fails, retry safely; the directory must never make an expired room joinable again.

For an abandoned `reserved` directory row, the directory alarm should use its stored opaque `roomObjectId` to call a cleanup method on the corresponding Room Durable Object. That method deletes any partially initialized room data and does nothing if the room was already activated. Then remove the stale reservation. This closes the crash window between room initialization and directory activation.

Alarm handlers must re-check current state and deadlines because alarm execution can be retried or delayed.

### 6.5 Handshake timeout and hibernation are complementary

Use a 10-second authentication handshake timeout for unauthenticated WebSocket connections, then use WebSocket hibernation for authenticated connections.

A short-lived `setTimeout` may be used only while a connection is unauthenticated. Clear it immediately after successful `session.join` or `session.resume`. Cloudflare documents that timers such as `setTimeout` and `setInterval` prevent Durable Object hibernation, so do not leave timers or periodic keepalive intervals running for authenticated room sockets.

The timeout is intentionally short and limits how long unauthenticated sockets can occupy a room object. The Worker should also apply rate limits before forwarding a socket request. Authenticated sockets should be accepted using the Hibernation WebSocket API and allowed to hibernate naturally.

---

## 7. Database design

There are two SQLite database scopes:

1. A small Room Directory database shared by the single Room Directory Durable Object.
2. One independent Room database inside each Room Durable Object.

Use UTC Unix epoch milliseconds for timestamps. Use `TEXT` for identifiers and estimation values.

### 7.1 Room Directory: `RoomRegistration`

The directory stores only a keyed hash of the room code, never the raw room code. Use an HMAC secret stored as a Worker secret (not in either SQLite database) so a directory database disclosure does not enable straightforward offline guessing of room codes.

| Column | SQLite type | Rules / purpose |
|---|---|---|
| `codeHash` | TEXT | Primary key; HMAC-SHA-256 of the exact case-sensitive room code |
| `roomObjectId` | TEXT | Opaque Durable Object ID; used only to clean up abandoned reservations |
| `status` | TEXT | `reserved` or `active` |
| `createdAt` | INTEGER | UTC milliseconds |
| `reservationExpiresAt` | INTEGER | Nullable; used only while status is `reserved` |

Rules:

- `reserved` records are temporary and expire after approximately 60 seconds if room initialization does not activate them.
- A reservation stores the opaque Room Durable Object ID so the directory alarm can ask that object to discard partially initialized data if the creation workflow was interrupted.
- `active` records remain until the Room Durable Object expires and unregisters the hash.
- The Room Durable Object stores the same `directoryCodeHash` in its Room row so it can unregister without needing the raw room code or the HMAC secret.
- Directory lookup returns true only for `active` registrations.
- The directory must not store room passwords, participant credentials, participant names, or votes.
- Add an index on `(status, reservationExpiresAt)` for pending-reservation cleanup.

### 7.2 Room

| Column | SQLite type | Rules / purpose |
|---|---|---|
| `id` | TEXT | Primary key; fixed value such as `room` (do not duplicate the secret room code in the room database) |
| `directoryCodeHash` | TEXT | Required; HMAC-SHA-256 code hash used to unregister this room from the directory |
| `createdAt` | INTEGER | Required; UTC milliseconds |
| `status` | TEXT | `active` or `expired` |
| `passwordSalt` | TEXT | Nullable; encoded per-room salt |
| `passwordHash` | TEXT | Nullable; password verifier; never plaintext |
| `passwordKdf` | TEXT | Nullable; algorithm and parameter-version identifier |
| `deckValuesJson` | TEXT | JSON array of allowed estimation values |
| `currentRoundId` | TEXT | Nullable foreign key/reference to current round |
| `lastActivityAt` | INTEGER | Last meaningful room activity |
| `emptySinceAt` | INTEGER | Nullable; set when last socket disconnects |
| `expiresAt` | INTEGER | Nullable; room expiration deadline |

All password fields are null when the room has no password. The password hashing algorithm and parameters must be explicit and versioned so they can be upgraded later.

Recommended default deck:

```json
["0", "1", "2", "3", "5", "8", "13", "21", "?", "☕"]
```

The deck is room configuration. Validate every vote against the room's current deck on the server.

### 7.3 Participant

| Column | SQLite type | Rules / purpose |
|---|---|---|
| `id` | TEXT | Primary key; random UUID |
| `displayName` | TEXT | Required, trimmed, length-limited |
| `reconnectTokenHash` | TEXT | Nullable; hash of a high-entropy stable bearer credential; set to null after explicit leave/revocation |
| `joinedAt` | INTEGER | Required; UTC milliseconds |
| `lastSeenAt` | INTEGER | Nullable; last successful connection/activity |
| `leftAt` | INTEGER | Nullable; explicit membership departure, not a socket disconnect |

Display names are not unique. Two participants may choose the same name; the UI should distinguish them using participant identity or an avatar/color.

### 7.4 Round

| Column | SQLite type | Rules / purpose |
|---|---|---|
| `id` | TEXT | Primary key; random UUID |
| `roundNumber` | INTEGER | Required; unique within the room |
| `title` | TEXT | Optional story/task title |
| `status` | TEXT | `voting`, `revealed`, or `cancelled` |
| `startedAt` | INTEGER | Required; UTC milliseconds |
| `revealedAt` | INTEGER | Nullable; set on reveal |

### 7.5 RoundParticipant

| Column | SQLite type | Rules / purpose |
|---|---|---|
| `roundId` | TEXT | Foreign key to `Round` |
| `participantId` | TEXT | Foreign key to `Participant` |
| `addedAt` | INTEGER | UTC milliseconds; when participant became part of this round |

Primary key: `(roundId, participantId)`.

Unlike a fixed round-start snapshot, membership in the current round is dynamic. A participant joining while a round is voting or already revealed is added to the current round. A participant joining after reveal has a RoundParticipant row but no Vote row, so the UI displays an empty card.

When a new round starts, add every participant whose `leftAt` is null. Disconnected participants remain room members until they explicitly leave or the room expires; they may therefore appear with an empty card if they do not vote.

### 7.6 Vote

| Column | SQLite type | Rules / purpose |
|---|---|---|
| `roundId` | TEXT | Foreign key to `Round` |
| `participantId` | TEXT | Foreign key to `Participant` |
| `value` | TEXT | Required estimation value |
| `submittedAt` | INTEGER | UTC milliseconds |

Primary key: `(roundId, participantId)`.

A participant can change their vote while the round is in `voting` state. Use an upsert to replace the participant's current vote. Once a round is revealed, votes are immutable. A participant who has not voted has no Vote row; that absence represents an empty card.

### 7.7 Indexes and constraints

Create at least:

- Unique index on `Round.roundNumber`.
- Index on `Participant.joinedAt` for stable participant ordering.
- Index on `Vote.roundId` for retrieving a round's results.
- Index on `RoundParticipant.roundId` for loading round cards.
- Index on `Participant.leftAt` for selecting room members for a new round.
- Foreign keys from `Room.currentRoundId` to `Round` where supported by the final migration ordering, or enforce the reference in the Room repository if circular table creation is inconvenient.
- Foreign keys from `RoundParticipant` to `Round` and `Participant`.
- Foreign keys from `Vote` to `Round` and `Participant`.
- Check constraints for valid room and round statuses.

Use Drizzle schema definitions to declare constraints and indexes. Generate migrations from those definitions.

### 7.8 Data retention

- Room data is retained while the room is active.
- When the room is empty for 24 hours, mark it expired and delete its application rows transactionally, or retain a minimal tombstone if required for a clear `ROOM_EXPIRED` response.
- After room cleanup, unregister the code hash from the Room Directory so future probes do not reach the old Room Durable Object.
- A missing room and an expired room may return the same public response to avoid leaking room history.
- Do not keep an unbounded global history of guest participant credentials.

---

## 8. Domain rules and state transitions

### 8.1 Room state

```mermaid
stateDiagram-v2
    [*] --> Active: create room
    Active --> Active: join / vote / reveal / new round
    Active --> Expired: empty for retention period
    Expired --> [*]
```

- `active`: participants may join and use the room.
- `expired`: room retention elapsed and room data has been deleted or tombstoned.

### 8.2 Round state

```mermaid
stateDiagram-v2
    [*] --> Voting: participant starts round
    Voting --> Revealed: any participant reveals
    Voting --> Cancelled: any participant cancels
    Revealed --> [*]
    Cancelled --> [*]
```

A revealed or cancelled round cannot accept more votes. Only one round may be in `voting` state at a time. Starting another round creates a new `Round` row and initially adds every participant who has not explicitly left. Late joiners may still be added to that current round while it is voting or after it has been revealed.

### 8.3 Voting rules

- Only participants in the current round's `RoundParticipant` roster may vote.
- A vote must be one of the room's configured deck values.
- A participant may change their vote while the round is voting.
- The server persists a vote before broadcasting voting progress.
- Before reveal, other participants may see who has voted, but not the selected value.
- Any authenticated participant may reveal the current round.
- Reveal returns one card entry for every participant in the round roster. A participant who did not vote has `value: null` and is rendered as an empty card.
- The server must never send unrevealed vote values in snapshots, progress events, errors, logs, or presence messages.
- Reveal is manual in the MVP. Do not automatically reveal just because everyone has voted.
- Any participant may reveal with missing votes. Missing votes must be visibly represented as empty cards.

### 8.4 Late joiners and disconnects

Late joining is intentionally unrestricted. A participant may join at any point during a room's current round.

- If a participant joins while the current round is `voting`, insert them into `RoundParticipant` immediately. They may vote in that round.
- If they do not vote before reveal, their card is included with an empty value (`null`).
- If a participant joins after the current round has been revealed, insert them into `RoundParticipant` for that round and show an empty card. Do not allow them to submit a vote for an already-revealed round.
- If there is no current round, the participant joins the room and is added when the next round starts.
- A participant who disconnects after voting keeps their vote.
- A participant who disconnects before voting remains in the round roster; if the round is revealed before they vote, show an empty card.
- Starting a new round includes every participant who has not explicitly left the room, whether currently online or temporarily disconnected.

The roster is therefore dynamic for the current round, not frozen at round creation. This is deliberate and must be covered by tests.

---

## 9. WebSocket protocol

All WebSocket messages use JSON envelopes. Version the protocol from the first release.

### 9.1 Envelope

```json
{
  "version": 1,
  "type": "vote.cast",
  "requestId": "optional-client-generated-uuid",
  "payload": {
    "value": "8"
  }
}
```

Rules:

- `version` is required.
- `type` is required.
- `payload` is event-specific.
- `requestId` is recommended for client commands so errors and acknowledgements can be correlated.
- Reject unsupported versions and malformed payloads.
- Enforce a maximum message size (initial suggestion: 16 KB).
- Ignore unknown optional payload fields, but reject missing or invalid required fields.

### 9.2 Client-to-server events

| Event | Payload | Permission | Behavior |
|---|---|---|---|
| `session.join` | `{ displayName, password? }` | Unauthenticated connection only | Validates optional room password, creates participant, and issues a stable reconnect credential |
| `session.resume` | `{ participantId, reconnectToken }` | Unauthenticated connection only | Validates the existing credential; does not rotate it |
| `participant.rename` | `{ displayName }` | Authenticated participant | Updates own display name |
| `participant.leave` | `{}` | Authenticated participant | Explicitly leaves room membership |
| `vote.cast` | `{ value }` | Authenticated round participant | Creates or replaces current-round vote while round is voting |
| `round.start` | `{ title? }` | Any authenticated participant | Creates a round and adds all non-left room members |
| `round.reveal` | `{}` | Any authenticated participant | Reveals all current-round cards, including empty cards |
| `round.cancel` | `{}` | Any authenticated participant | Cancels a voting round |

There is no `moderator.transfer`, `room.close`, creator-only command, or moderator-only command in the MVP.

### 9.3 Server-to-client events

| Event | Payload | Visibility |
|---|---|---|
| `session.ready` | `{ participantId, resumed, reconnectToken? }` | Current connection only; include the credential on initial join, omit it on resume |
| `room.snapshot` | Sanitized room, participants, current round, vote statuses | Authenticated participants |
| `participant.joined` | Public participant fields and current-round `hasVoted` | All room participants |
| `participant.presenceChanged` | `{ participantId, isOnline }` | All room participants |
| `participant.updated` | Public participant fields | All room participants |
| `participant.voteStatusChanged` | `{ participantId, hasVoted }` | All room participants; never includes the vote value before reveal |
| `vote.progress` | `{ roundId, eligibleCount, submittedCount }` | All room participants |
| `round.started` | Round metadata and current roster | All room participants |
| `round.revealed` | Round metadata and `cards: [{ participantId, value: string \| null }]` | All room participants |
| `round.cancelled` | `{ roundId }` | All room participants |
| `command.ack` | `{ requestId, success }` | Requesting connection |
| `error` | `{ code, message, requestId? }` | Requesting connection |

### 9.4 Who has voted

The server must expose voting status per participant without exposing the selected value before reveal.

- The initial `room.snapshot` includes `hasVoted` for every participant in the current round.
- On a successful vote, persist the vote first, then broadcast `participant.voteStatusChanged` with `hasVoted: true` and update `vote.progress`.
- The UI displays a voted indicator/checkmark next to each participant who has voted.
- A participant with no Vote row has `hasVoted: false` and an empty/unselected card.
- If a participant changes a vote, `hasVoted` stays true; do not broadcast the new value before reveal.
- After reveal, `round.revealed` includes every participant in `RoundParticipant`, with `value: null` for anyone who did not vote.

### 9.5 Snapshot rules

The initial `room.snapshot` must be sufficient for a participant to render the room without replaying earlier events.

It may include:

- Room code and public settings, including whether a password is required (never the password verifier).
- Room status.
- Public participant list and current online indicators.
- Current round metadata.
- Current-round participant list and each participant's `hasVoted` status.
- Eligible participant count and number of submitted votes.
- The current user's vote value, only to that participant, if the round is still hidden.
- All card values, including null/empty cards, only when the round status is `revealed`.

It must not contain reconnect token hashes, room password hashes, another participant's reconnect credential, or unrevealed vote values.

### 9.6 Error codes

Use stable machine-readable codes, including:

- `ROOM_NOT_FOUND`
- `ROOM_UNAVAILABLE`
- `ROOM_EXPIRED`
- `ROOM_PASSWORD_REQUIRED`
- `INVALID_ROOM_PASSWORD`
- `INVALID_ROOM_CODE`
- `INVALID_MESSAGE`
- `UNSUPPORTED_PROTOCOL_VERSION`
- `INVALID_SESSION`
- `INVALID_RECONNECT_TOKEN`
- `PARTICIPANT_NOT_FOUND`
- `NOT_A_ROOM_PARTICIPANT`
- `NOT_ELIGIBLE_FOR_ROUND`
- `ROUND_NOT_FOUND`
- `ROUND_NOT_VOTING`
- `ROUND_ALREADY_REVEALED`
- `INVALID_VOTE_VALUE`
- `ROOM_CAPACITY_REACHED`
- `RATE_LIMITED`
- `INTERNAL_ERROR`

Do not expose internal exception messages or SQL details to clients. Use a generic public response for unknown room codes to avoid creating a room-existence oracle.

---

## 10. HTTP API

The HTTP API is intentionally small. Room interaction after joining happens through WebSockets.

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/v1/rooms` | Create a room and its first participant |
| `GET` | `/v1/rooms/:roomCode/socket` | Validate code through the directory, then upgrade and forward to the Room Durable Object |

Do not expose a public room-existence endpoint in the MVP. The WebSocket route performs the directory lookup and returns a generic unavailable response when the code is unknown.

### 10.1 Create request

```json
{
  "displayName": "Alex",
  "password": "optional-room-password",
  "deckValues": ["0", "1", "2", "3", "5", "8", "13", "21", "?", "☕"]
}
```

Omit `password` or send `null` to create a room without a password.

### 10.2 Create response

```json
{
  "roomCode": "7K2m9_Qx4P",
  "participantId": "participant-uuid",
  "reconnectToken": "high-entropy-secret",
  "websocketUrl": "wss://realtime.example.com/v1/rooms/7K2m9_Qx4P/socket"
}
```

The room code is the room access key. Share the URL only with intended participants. The reconnect token is a separate credential that restores an existing participant identity; it must never be included in the room URL.

A joiner sends `session.join` with their display name and optional password as the first WebSocket application message. A returning participant sends `session.resume` with the stable reconnect credential.

---

## 11. Authentication and security

The application has no user accounts, but room access and participant resumption still require credentials.

### 11.1 Room code as access key

- A room code is exactly 10 cryptographically random characters from `0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-_`.
- The code is case-sensitive and contains 60 bits of entropy.
- Knowing the code grants the ability to join the room unless an optional room password is configured.
- Do not treat the room code as a public identifier. Treat it as a bearer access key.
- Do not log raw codes. Redact the path segment in application logs and tracing.
- Set `Referrer-Policy: no-referrer` on room pages and avoid third-party analytics/scripts that could receive the room URL.
- Never expose a public list/search endpoint for rooms.

### 11.2 Optional room password

- A room may be created with or without a password.
- If configured, a new participant must provide the password in `session.join` over WSS.
- A valid existing reconnect credential may resume the same participant without re-entering the room password.
- Store only a salted, slow password hash and its algorithm/parameter version in Room SQLite.
- Prefer Argon2id with at least 19 MiB memory, 2 iterations, and parallelism 1. If a Workers-compatible implementation is not viable, use PBKDF2-HMAC-SHA-256 with at least 600,000 iterations via Web Crypto after benchmarking.
- Never use plaintext, reversible encryption, or a fast hash such as SHA-256 for the room password.
- Rate-limit invalid password attempts.

### 11.3 Reconnect credentials — no rotation

- Generate a cryptographically random credential with at least 256 bits of entropy.
- Return the raw credential only to the participant that owns it, on initial join or room creation.
- Store only a SHA-256 hash of the credential in SQLite. A fast hash is appropriate here because the token is already high-entropy and random; this is not a human-chosen password.
- Do **not** rotate the credential after successful resume. The same credential remains valid for that participant until the participant leaves or the room expires.
- Store the raw credential in `sessionStorage` by default. Do not put it in a URL or log it.
- If the participant explicitly leaves, set `leftAt` and clear `reconnectTokenHash` to revoke the credential while preserving round history.

No automatic token rotation is part of this design. The trade-off is that a stolen reconnect credential remains usable until it is revoked or the room expires. Keep it out of URLs, logs, analytics, and shared room links.

### 11.4 WebSocket handshake timeout and hibernation

Handshake timeout and hibernation solve different problems; use both:

- Require the first application message to be `session.join` or `session.resume`.
- Close unauthenticated sockets after 10 seconds.
- A short-lived `setTimeout` may enforce this only while a socket is unauthenticated. Clear it immediately after authentication.
- Cloudflare documents that `setTimeout` and `setInterval` prevent Durable Object hibernation. Do not leave timers or periodic keepalive intervals running for authenticated sockets.
- After authentication, accept the socket through the Hibernation WebSocket API so the Durable Object can hibernate while the connection remains open.
- Apply Worker-edge rate limits before routing WebSocket upgrades to room objects.

This is the recommended balance: short protection against abandoned unauthenticated sockets, without disabling hibernation for real participants.

### 11.5 Server-side validation

The server is authoritative for:

- Room-code validity and room existence.
- Optional room-password validation.
- Participant identity and membership.
- Vote values and round state.
- Whether a participant may still vote.
- Whether the room has expired.

There are no creator or moderator permissions. Every authenticated participant may reveal, start, or cancel a round.

### 11.6 Input and abuse controls

Initial limits to implement:

- Display name: 1–24 visible characters after trimming.
- Room capacity: configurable; initial default 20 participants.
- WebSocket message size: 16 KB maximum.
- Reject unknown event types and malformed JSON.
- Validate room-code format before directory lookup.
- Apply a Cloudflare Worker Rate Limiting binding to room creation, directory lookups, and failed password attempts. Treat this as best-effort friction: Cloudflare documents that these limits are approximate and local to each Cloudflare location, not a strict global security boundary.
- Use multiple keys where practical (for example, route + room-code hash, and a coarse unauthenticated source signal); avoid relying on IP address as the sole identity because many legitimate users can share an IP.
- The Room Directory is the strict existence gate: unknown codes must never reach the Room Durable Object namespace.
- Add Cloudflare Turnstile only if abuse becomes a real problem; do not make it a required MVP dependency.

### 11.7 Privacy

- Do not ask for email or personal identity.
- Avoid collecting or retaining IP addresses in application tables.
- Do not log raw room codes, reconnect tokens, room passwords, the `ROOM_CODE_HASH_SECRET`, or unrevealed vote values.
- Provide a clear room expiration policy in the UI.
- Do not send hidden vote values in any pre-reveal event.

---

## 12. Frontend structure

Suggested route structure:

```text
apps/web/
├── app/
│   ├── page.tsx
│   ├── room/
│   │   └── [roomCode]/
│   │       └── page.tsx
│   └── layout.tsx
├── components/
│   ├── room/
│   │   ├── participant-list.tsx
│   │   ├── voting-cards.tsx
│   │   ├── vote-status.tsx
│   │   ├── revealed-results.tsx
│   │   └── round-controls.tsx
│   └── shared/
├── hooks/
│   └── use-room-socket.ts
├── lib/
│   ├── room-client.ts
│   └── session-storage.ts
└── types/
```

### 12.1 Main screens

1. **Home:** Create a room or enter a room code.
2. **Create room:** Enter display name and optionally choose a deck.
3. **Room:** Show participants, connection status, current round, voting cards, and shared round controls.
4. **Revealed results:** Show each vote and a simple summary (distribution, min, max, and median where meaningful).
5. **Reconnect state:** Show reconnecting/connected/disconnected feedback without silently losing the participant's identity.

### 12.2 WebSocket client behavior

- Use one reusable `useRoomSocket` hook or a small client service.
- Reconnect with exponential backoff and jitter.
- Stop reconnecting for terminal errors such as `ROOM_EXPIRED` or `ROOM_UNAVAILABLE`.
- After reconnect, authenticate with `session.resume` and render the new `room.snapshot`.
- Do not assume the UI's previous in-memory state is current after reconnect.
- Keep WebSocket event parsing and validation separate from React components.
- Show the user's own selected card while voting, but show other participants only as voted/not voted until reveal.

---

## 13. Suggested repository layout

Use a small monorepo. Avoid adding unnecessary packages or framework layers.

```text
scrum-poker/
├── apps/
│   ├── web/                         # Next.js frontend
│   └── realtime/                    # Cloudflare Worker + Durable Objects
│       ├── src/
│       │   ├── index.ts
│       │   ├── directory/
│       │   │   ├── room-directory-durable-object.ts
│       │   │   ├── directory-repository.ts
│       │   │   └── directory-schema.ts
│       │   ├── rooms/
│       │   │   ├── room-durable-object.ts
│       │   │   ├── room-service.ts
│       │   │   ├── room-repository.ts
│       │   │   └── room-schema.ts
│       │   ├── participants/
│       │   │   └── participant-service.ts
│       │   ├── voting/
│       │   │   └── voting-service.ts
│       │   └── websocket/
│       │       ├── message-handler.ts
│       │       ├── broadcaster.ts
│       │       └── protocol.ts
│       ├── drizzle/
│       │   ├── room-migrations/
│       │   └── directory-migrations/
│       └── wrangler.jsonc
├── packages/
│   └── contracts/                    # Shared event and DTO types
│       └── src/
│           ├── client-events.ts
│           ├── server-events.ts
│           └── room-types.ts
├── package.json
├── pnpm-workspace.yaml
└── README.md
```

### 13.1 Dependency direction

- `packages/contracts` contains shared TypeScript types and runtime schemas only.
- `apps/web` depends on `packages/contracts`.
- `apps/realtime` depends on `packages/contracts` and owns all room and directory business logic.
- The frontend must not import database schema, Drizzle, or Durable Object classes.
- The Room Durable Object should orchestrate room services and persistence; it should not become a single file containing every rule. The Room Directory should remain limited to room-code registration and lookup.

---

## 14. Testing strategy

### 14.1 Domain and service tests

Test without a real WebSocket where practical:

- Room-code generation uses exactly 10 characters from the configured 64-character alphabet and is case-sensitive.
- Duplicate room-code reservation is rejected by the directory.
- A room with no password accepts a valid room-code join.
- A password-protected room rejects missing or incorrect passwords and accepts the correct password.
- Reconnect succeeds with the original credential after multiple reconnects; the credential does not rotate.
- A vote can be created and replaced while the round is voting.
- Vote values are immutable after reveal.
- Every authenticated participant can reveal, start, and cancel a round.
- A creator has no additional permissions.
- A new participant joining during voting is added to the current round and can vote.
- A participant joining after reveal is added with an empty card and cannot vote in that revealed round.
- A participant who does not vote is represented by `hasVoted: false` before reveal and `value: null` after reveal.
- Every participant receives accurate per-participant voted status without seeing hidden vote values.
- The final disconnect starts the room-retention deadline; reconnect clears it.

### 14.2 Durable Object integration tests

Run against the Workers test runtime/local simulator and verify:

- The Room Directory is queried before every room-object lookup.
- An unknown random room code does not invoke or instantiate a Room Durable Object.
- Room-code hashes are stored in the directory; raw codes are not.
- Two browser clients join the same room and receive events.
- Clients in different rooms do not receive each other's events.
- A vote is persisted before progress/status is broadcast.
- Hidden vote values never reach another client before reveal.
- A room can be loaded after Durable Object reinitialization.
- A hibernated WebSocket resumes with the correct participant attachment.
- An unauthenticated socket is closed after the 10-second handshake timeout.
- Clearing the handshake timeout allows the authenticated Durable Object to hibernate.
- An empty room expires only after its retention deadline.
- A reconnect cancels or invalidates a stale expiration deadline.
- Directory reservations that are not activated are removed after their short reservation timeout.
- Room expiration unregisters the code hash from the directory.
- Duplicate commands do not create duplicate rounds or votes.

### 14.3 Browser end-to-end tests

Use Playwright for the main flows:

1. Create an unprotected room in Browser A.
2. Join from Browser B and Browser C using the shared URL/code.
3. Create a password-protected room and verify the password gate.
4. Start a round from any participant.
5. Submit votes from all browsers.
6. Verify every participant's voted/not-voted indicator updates while values remain hidden.
7. Reveal from a non-creator participant and verify every client receives the same results.
8. Join a participant while voting is in progress; verify they can vote in that round.
9. Join a participant after reveal; verify they appear with an empty card.
10. Close the original creator browser and verify the room continues normally.
11. Refresh a participant browser and verify session resume uses the same credential.
12. Verify an unknown room code does not create a room Durable Object.
## 15. Non-functional requirements

### Reliability

- Durable state must be committed before the server broadcasts success.
- Reconnection must reconstruct the current view from a server snapshot.
- Room business operations must be safe to retry where practical.
- Alarm handlers must be idempotent.

### Performance

- Keep all room reads and writes inside that room's Durable Object.
- Batch related database reads into one Durable Object method call rather than making multiple Worker-to-DO RPC calls for individual queries.
- Send compact event payloads.
- Do not broadcast a full snapshot for every vote; use small incremental events after the initial snapshot.

### Scalability

- Different rooms scale independently because they use separate Durable Objects.
- A single room is coordinated by one Durable Object. This is intentional and appropriate for a planning-poker session.
- Set a room participant cap to protect a room from accidental or abusive load.
- Do not introduce sharding or a message broker unless real usage demonstrates a need.

### Availability expectations

- A room is persisted across Durable Object hibernation and reinitialization.
- A temporary disconnect by any participant does not destroy the room.
- A room with no connected participants remains recoverable during its retention period.
- The application does not promise permanent room availability or unlimited free usage. Hosting quotas, platform incidents, and room expiration still apply.

---

## 16. Deployment and operations

### 16.1 Cloudflare resources

- One Realtime Worker.
- One SQLite-backed Durable Object class binding for rooms.
- One SQLite-backed Room Directory Durable Object binding.
- Separate Durable Object migration declarations for the SQLite-backed room and directory classes.
- Worker environment variables/secrets, including `ROOM_CODE_HASH_SECRET`, only where required. Use a high-entropy secret and keep the same value across deployments and all Realtime Worker environments that share the same Directory database.
- Optional custom domains for the frontend and realtime endpoint.

The Next.js frontend is deployed separately from the Realtime Worker so the WebSocket backend can remain stable while the UI changes.

### 16.2 Next.js deployment note

The UI does not require server-side database access. Keep room data and realtime logic in the Realtime Worker. This prevents the frontend hosting adapter from becoming coupled to the room database.

Cloudflare's current documentation recommends evaluating `vinext` for new Next.js-style applications on Workers and documents OpenNext as a supported path for existing Next.js applications. Before selecting the frontend adapter, run a small deployment proof of concept using the exact Next.js features required by this project. Do not place WebSocket server logic in Next.js route handlers; use the dedicated Realtime Worker and Durable Objects.

### 16.3 Environments

Maintain at least:

- Local development using Wrangler and the Workers test/runtime tooling.
- Preview environment for pull requests or manual testing.
- Production environment.

Do not share production Durable Object bindings or production secrets with local or preview environments.

### 16.4 Monitoring

Track:

- Room creation and join counts.
- Active WebSocket count (aggregate only where possible).
- WebSocket close/error codes.
- Reconnect success and failure counts.
- Room expiration count.
- Invalid message and permission-denied counts.
- Durable Object CPU, request, and storage usage.
- Drizzle migration failures.

Never log raw reconnect tokens or unrevealed vote values.

### 16.5 Cost controls

The architecture avoids a continuously running server and external database. It is designed to use Durable Object hibernation when rooms are idle.

Free-plan allowances and billing rules can change. Verify current Cloudflare limits before production launch and monitor usage in the Cloudflare dashboard. Do not describe the application as having unlimited free hosting.

---

## 17. MVP acceptance criteria

The MVP is considered complete when all of the following are true:

- [ ] A visitor can create a room without registering.
- [ ] A visitor can join a room using its 10-character case-sensitive room code and a display name.
- [ ] A room may optionally require a password in addition to the room code.
- [ ] The Room Directory checks room-code registration before any Room Durable Object is invoked, so unknown-code probing does not create per-room objects.
- [ ] A room has a persistent SQLite database managed through Drizzle ORM.
- [ ] Drizzle migrations are generated from TypeScript schema definitions and applied automatically to every room database and the Room Directory database.
- [ ] Multiple participants see join/leave and vote-progress events in real time.
- [ ] A participant can change their vote before reveal.
- [ ] Vote values are hidden from other participants until reveal.
- [ ] Every authenticated participant can start, cancel, and reveal rounds.
- [ ] The room creator has no additional permissions or special status.
- [ ] The participant list shows exactly who has voted without exposing vote values before reveal.
- [ ] The current round roster accepts late joiners while voting is in progress.
- [ ] A participant joining after reveal appears with an empty card; a non-voter also appears with an empty card after reveal.
- [ ] The creator can disconnect without closing or deleting the room.
- [ ] No moderator or owner role exists.
- [ ] A participant can refresh and resume with the same reconnect credential; reconnect does not rotate the token.
- [ ] Room state survives Durable Object hibernation and reinitialization.
- [ ] An empty room remains recoverable for the configured retention period.
- [ ] Expired rooms are cleaned up using Durable Object Alarms.
- [ ] Different rooms cannot read or broadcast each other's data.
- [ ] The optional room password is stored only as a salted password verifier.
- [ ] The frontend and realtime backend can be deployed independently.

---

## 18. Implementation phases

### Phase 1 — Workspace and platform spike

- Create the monorepo.
- Set up Next.js, TypeScript, Tailwind, Wrangler, and the Realtime Worker.
- Create SQLite-backed Room and Room Directory Durable Objects.
- Prove Drizzle can connect, generate migrations, migrate, and query both database scopes.
- Prove a WebSocket can hibernate and wake while remaining connected.
- Prove a 10-second unauthenticated handshake timeout can be enforced and cleared after authentication.

**Exit condition:** A local test creates a room record with Drizzle, confirms the directory registration, and reads room data after Durable Object reinitialization.

### Phase 2 — Room-code directory and access

- Implement 10-character URL-safe code generation and validation.
- Implement atomic directory reservation, activation, lookup, and unregister.
- Ensure unknown codes never invoke the Room Durable Object.
- Implement room creation with optional password hashing.
- Implement join and password validation.

**Exit condition:** Create a room, join it by code, reject incorrect passwords, and prove random room-code probes do not instantiate per-room objects.

### Phase 3 — Participant lifecycle and WebSockets

- Implement participant join, stable reconnect credential, and resume.
- Do not rotate credentials on resume.
- Implement participant presence and room snapshots.
- Add WebSocket Hibernation API and connection attachments.

**Exit condition:** Multiple clients can join one room, and a client can refresh and resume using the original credential.

### Phase 4 — Voting engine

- Add round creation and participant roster.
- Allow late joiners to join the current round.
- Add vote casting and replacement.
- Add per-participant voted indicators without leaking values.
- Allow every authenticated participant to reveal or cancel a round.
- Render no-vote participants as empty cards after reveal.

**Exit condition:** Votes stay private until any participant reveals; late joiners behave as specified.

### Phase 5 — Retention and cleanup

- Add room-empty retention and expiration.
- Add Room Durable Object Alarm scheduling and idempotent cleanup.
- Unregister expired room codes from the directory.
- Add directory cleanup for abandoned pending reservations.

**Exit condition:** Empty rooms expire correctly and expired room codes no longer reach their Room Durable Objects.

### Phase 6 — Frontend and release

- Implement home, create-room, join-room, and voting screens.
- Add reconnect UX, password prompt, vote indicators, and revealed results.
- Add browser tests.
- Add documentation, license, contribution guide, and deployment workflow.
- Deploy preview and production environments.

**Exit condition:** The end-to-end acceptance criteria pass in a deployed preview environment.

---

## 19. Risks and decisions to revisit

| Topic | Initial decision | Revisit when |
|---|---|---|
| Room code | 10-character case-sensitive URL-safe code with 60 bits of entropy | Usability testing shows manual entry is difficult |
| Optional password | Argon2id preferred; Workers-compatible hashing spike required | Password hashing latency or runtime compatibility is unacceptable |
| Room retention | 24 hours after all participants disconnect | Users request longer-lived rooms |
| Room capacity | 20 participants | Real usage requires larger rooms |
| Reconnect credential | Stable token; no automatic rotation; `sessionStorage` by default | Users request cross-browser recovery or credential-revocation UX |
| Permissions | All participants are equal; everyone can reveal/start/cancel | Product feedback requests collaborative moderation or voting controls |
| Directory | One SQLite-backed Room Directory Durable Object | Room creation/join traffic makes the directory a measured bottleneck |
| Room discovery | No global room listing/search | Users request room history or discovery |
| Persistent history | Retain rounds until room expiration | Users request export or long-term history |
| Frontend adapter | Prove current Cloudflare Next.js deployment path before committing | Next.js feature compatibility or adapter maturity changes |

### 19.1 Persistence and hibernation

SQLite persistence protects room data when the Durable Object is hibernated or reinitialized. It does not mean that the room's JavaScript process runs continuously. With the Hibernation WebSocket API, healthy WebSocket clients can remain connected while the Durable Object is evicted from memory. When a message arrives, the Durable Object is initialized again and restores required state from SQLite and WebSocket attachments.

### 19.2 Room Directory trade-off

The Room Directory prevents arbitrary room-code probes from creating a large number of per-room Durable Objects. It adds one metadata lookup to room creation and connection establishment, but vote messages do not pass through it. A single directory object is sufficient for the MVP; partition it only when measured traffic requires it.

### 19.3 Room code and password trade-off

A 10-character code from a 64-character alphabet has 60 bits of entropy and acts as a bearer access key. Anyone who obtains the code can join an unprotected room. An optional room password adds a second barrier. Because the code appears in the shared URL, treat it as secret and prevent it from leaking through logs, referrers, and analytics.

### 19.4 Equal permissions trade-off

Since any participant can reveal a round, a participant can reveal before everyone has voted. This is the requested product behavior. The UI should show voting progress and communicate that reveal is available to everyone; the server should not add a hidden owner/moderator override.

### 19.5 No token rotation trade-off

A stable reconnect credential is simpler for anonymous users and avoids rotating tokens across reconnects. If it is stolen, it can be used to resume that participant until the participant leaves or the room expires. Do not place it in the room URL or expose it to other participants.

---

## 20. Official references

The following documentation informed the platform and ORM decisions. Re-check it when implementation starts because Cloudflare and Drizzle APIs, adapters, and free-plan limits can change.

1. [Drizzle ORM — Cloudflare Durable Objects SQLite](https://orm.drizzle.team/docs/sqlite/connect-cloudflare-do) — Durable Objects-specific Drizzle driver and migration example.
2. [Drizzle ORM — Get started with SQLite Durable Objects](https://orm.drizzle.team/docs/get-started/do-new) — project setup and schema/migration workflow.
3. [Drizzle ORM — Transactions](https://orm.drizzle.team/docs/transactions) — transaction API.
4. [Cloudflare — SQLite-backed Durable Object Storage](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/) — SQLite storage, transactional behavior, isolation, and persistence.
5. [Cloudflare — Use WebSockets](https://developers.cloudflare.com/durable-objects/best-practices/websockets/) — Hibernation WebSocket API, connection attachments, and lifecycle.
6. [Cloudflare — Build a WebSocket server with Hibernation](https://developers.cloudflare.com/durable-objects/examples/websocket-hibernation-server/) — reference implementation.
7. [Cloudflare — Durable Object Alarms](https://developers.cloudflare.com/durable-objects/api/alarms/) — scheduled cleanup and alarm execution.
8. [Cloudflare — Durable Object Namespace](https://developers.cloudflare.com/durable-objects/api/namespace/) — deterministic routing and lazy object instantiation.
9. [Cloudflare — Rate Limiting API](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/) — best-effort Worker-edge rate limiting and its consistency limitations.
10. [Cloudflare — Durable Object Limits](https://developers.cloudflare.com/durable-objects/platform/limits/) — current platform limits.
11. [Cloudflare — OpenNext adapter](https://developers.cloudflare.com/workers/framework-guides/web-apps/opennext/) — current Cloudflare guidance for Next.js deployment adapters.
12. [OWASP — Password Storage Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html) — password hashing recommendations and parameters.

---

## 21. Final architecture summary

The application is a collection of independent, persistent rooms. Each room is represented by one SQLite-backed Room Durable Object. Drizzle ORM owns schema definitions, queries, and migrations. A separate SQLite-backed Room Directory Durable Object stores hashes of active room codes and prevents unknown-code probes from reaching or creating per-room objects. The Realtime Worker checks the directory before routing a WebSocket connection. Vote messages and room events go directly to the Room Durable Object.

A 10-character, case-sensitive code from a 64-character URL-safe alphabet is the room's access key. A room may optionally require a password as an additional barrier. Anonymous participants receive a stable reconnect credential that is not rotated on resume.

Every participant has equal permissions. There is no owner or moderator role: the person who created the room has no special advantage, and any authenticated participant can start, cancel, or reveal a round. The participant list shows exactly who has voted without exposing vote values before reveal.

The current-round roster is dynamic. Participants may join during voting and vote in that round. A participant who joins after reveal appears in the current round with an empty card; any participant who has not voted also appears with an empty card after reveal.

The room is independent of the creator's browser. When all participants disconnect, the room remains persisted for its retention period and is eventually cleaned up by a Durable Object Alarm. Authenticated WebSockets use the Hibernation API; unauthenticated sockets have a short 10-second handshake timeout. This keeps the first release small while meeting the requested behavior without a traditional server or external database service.
