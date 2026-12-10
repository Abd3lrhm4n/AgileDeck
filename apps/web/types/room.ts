import type { ClientEventType, ErrorCode, PublicParticipant, PublicRoom, RoundView } from "@scrum-poker/contracts";

/** Authoritative room state as last reported by the Room Durable Object. */
export interface RoomState {
  room: PublicRoom;
  selfParticipantId: string;
  participants: PublicParticipant[];
  currentRound: RoundView | null;
  /** The participant's own accepted vote while the current round is voting. */
  myVote: string | null;
}

export type ConnectionStatus =
  /** Server render and first client render, before browser storage has been read. */
  | "initializing"
  /** No session yet: the participant must choose a display name to join. */
  | "idle"
  | "connecting"
  | "connected"
  | "reconnecting"
  /** Terminal: automatic reconnection has stopped. See `closedReason`. */
  | "closed";

export type ClosedReason = "left" | "replaced" | "room-unavailable" | "room-full" | "protocol";

export interface CommandError {
  id: number;
  code: ErrorCode;
  message: string;
}

export interface ConnectionState {
  status: ConnectionStatus;
  /** Whether the current or next connection joins as a new participant or resumes a stored session. */
  intent: "join" | "resume" | null;
  room: RoomState | null;
  /** True once the server reported that this room requires a password. */
  passwordRequired: boolean;
  /** Why the latest join attempt failed, shown on the join form. */
  joinError: string | null;
  /** The latest rejected command, shown as a dismissible notice. */
  commandError: CommandError | null;
  closedReason: ClosedReason | null;
  reconnectAttempt: number;
  nextRetryAt: number | null;
  /** A vote sent to the server but not yet acknowledged. */
  pendingVote: string | null;
  /** Command types currently awaiting acknowledgement. */
  inFlight: readonly ClientEventType[];
}
