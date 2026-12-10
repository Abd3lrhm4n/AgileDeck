/** Participant credential for one room. The reconnect token is a secret and never belongs in a URL. */
export interface StoredSession {
  participantId: string;
  reconnectToken: string;
}

/** Minimal storage surface, so tests can substitute an in-memory implementation. */
export type KeyValueStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const SESSION_KEY_PREFIX = "scrum-poker:session:";
const DISPLAY_NAME_KEY = "scrum-poker:display-name";

function browserStorage(kind: "sessionStorage" | "localStorage"): KeyValueStorage | null {
  try {
    return typeof window === "undefined" ? null : window[kind];
  } catch {
    // Storage can throw when disabled by browser privacy settings.
    return null;
  }
}

function sessionKey(roomCode: string): string {
  return `${SESSION_KEY_PREFIX}${roomCode}`;
}

function isStoredSession(value: unknown): value is StoredSession {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.participantId === "string" &&
    candidate.participantId.length > 0 &&
    typeof candidate.reconnectToken === "string" &&
    candidate.reconnectToken.length > 0
  );
}

/** Reads the per-tab credential for a room. Stored in `sessionStorage` so it never outlives the tab. */
export function loadSession(
  roomCode: string,
  storage: KeyValueStorage | null = browserStorage("sessionStorage"),
): StoredSession | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(sessionKey(roomCode));
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (isStoredSession(parsed)) return { participantId: parsed.participantId, reconnectToken: parsed.reconnectToken };
    storage.removeItem(sessionKey(roomCode));
    return null;
  } catch {
    return null;
  }
}

export function saveSession(
  roomCode: string,
  session: StoredSession,
  storage: KeyValueStorage | null = browserStorage("sessionStorage"),
): void {
  try {
    storage?.setItem(
      sessionKey(roomCode),
      JSON.stringify({ participantId: session.participantId, reconnectToken: session.reconnectToken }),
    );
  } catch {
    // Without storage the participant cannot resume after a reload, but the live session still works.
  }
}

export function clearSession(
  roomCode: string,
  storage: KeyValueStorage | null = browserStorage("sessionStorage"),
): void {
  try {
    storage?.removeItem(sessionKey(roomCode));
  } catch {
    // Ignore unavailable storage.
  }
}

/** The last display name used on this device; a convenience preference, not a credential. */
export function loadDisplayName(storage: KeyValueStorage | null = browserStorage("localStorage")): string {
  try {
    return storage?.getItem(DISPLAY_NAME_KEY) ?? "";
  } catch {
    return "";
  }
}

export function saveDisplayName(
  displayName: string,
  storage: KeyValueStorage | null = browserStorage("localStorage"),
): void {
  try {
    storage?.setItem(DISPLAY_NAME_KEY, displayName);
  } catch {
    // Ignore unavailable storage.
  }
}
