import { z } from "./zod";

export const PROTOCOL_VERSION = 1 as const;

/** URL-safe 64-character alphabet; 10 characters give 60 bits of entropy. */
export const ROOM_CODE_ALPHABET =
  "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-_";
export const ROOM_CODE_LENGTH = 10;
export const ROOM_CODE_PATTERN = /^[A-Za-z0-9_-]{10}$/;

export const DEFAULT_DECK: readonly string[] = ["0", "1", "2", "3", "5", "8", "13", "21", "?", "☕"];

export const DISPLAY_NAME_MAX_LENGTH = 24;
export const ROUND_TITLE_MAX_LENGTH = 120;
export const ROOM_PASSWORD_MAX_LENGTH = 128;
export const DECK_MIN_VALUES = 2;
export const DECK_MAX_VALUES = 20;
export const DECK_VALUE_MAX_LENGTH = 8;
export const MAX_MESSAGE_BYTES = 16 * 1024;
export const HANDSHAKE_TIMEOUT_MS = 10_000;

/** Case-sensitive exact-format check. Never normalize the case of a room code. */
export function isValidRoomCode(value: unknown): value is string {
  return typeof value === "string" && ROOM_CODE_PATTERN.test(value);
}

export const ErrorCode = {
  ROOM_NOT_FOUND: "ROOM_NOT_FOUND",
  ROOM_UNAVAILABLE: "ROOM_UNAVAILABLE",
  ROOM_EXPIRED: "ROOM_EXPIRED",
  ROOM_PASSWORD_REQUIRED: "ROOM_PASSWORD_REQUIRED",
  INVALID_ROOM_PASSWORD: "INVALID_ROOM_PASSWORD",
  INVALID_ROOM_CODE: "INVALID_ROOM_CODE",
  INVALID_MESSAGE: "INVALID_MESSAGE",
  UNSUPPORTED_PROTOCOL_VERSION: "UNSUPPORTED_PROTOCOL_VERSION",
  INVALID_SESSION: "INVALID_SESSION",
  INVALID_RECONNECT_TOKEN: "INVALID_RECONNECT_TOKEN",
  PARTICIPANT_NOT_FOUND: "PARTICIPANT_NOT_FOUND",
  NOT_A_ROOM_PARTICIPANT: "NOT_A_ROOM_PARTICIPANT",
  NOT_ELIGIBLE_FOR_ROUND: "NOT_ELIGIBLE_FOR_ROUND",
  ROUND_NOT_FOUND: "ROUND_NOT_FOUND",
  ROUND_NOT_VOTING: "ROUND_NOT_VOTING",
  ROUND_ALREADY_REVEALED: "ROUND_ALREADY_REVEALED",
  ROUND_IN_PROGRESS: "ROUND_IN_PROGRESS",
  INVALID_VOTE_VALUE: "INVALID_VOTE_VALUE",
  ROOM_CAPACITY_REACHED: "ROOM_CAPACITY_REACHED",
  RATE_LIMITED: "RATE_LIMITED",
  INTERNAL_ERROR: "INTERNAL_ERROR",
} as const;
export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];
export const errorCodeSchema = z.enum(Object.values(ErrorCode) as [ErrorCode, ...ErrorCode[]]);

/** Errors after which the client must stop reconnecting automatically. */
export const TERMINAL_ERROR_CODES: readonly ErrorCode[] = [
  ErrorCode.ROOM_NOT_FOUND,
  ErrorCode.ROOM_UNAVAILABLE,
  ErrorCode.ROOM_EXPIRED,
  ErrorCode.INVALID_ROOM_CODE,
  ErrorCode.INVALID_RECONNECT_TOKEN,
  ErrorCode.PARTICIPANT_NOT_FOUND,
  ErrorCode.NOT_A_ROOM_PARTICIPANT,
  ErrorCode.ROOM_CAPACITY_REACHED,
  ErrorCode.UNSUPPORTED_PROTOCOL_VERSION,
];

/** Application WebSocket close codes (4000–4999 are reserved for applications). */
export const CloseCode = {
  NORMAL: 1000,
  MESSAGE_TOO_BIG: 1009,
  INTERNAL_ERROR: 1011,
  HANDSHAKE_TIMEOUT: 4000,
  SESSION_REPLACED: 4001,
  LEFT_ROOM: 4003,
  ROOM_UNAVAILABLE: 4004,
  ROOM_CAPACITY_REACHED: 4009,
  INVALID_SESSION: 4010,
  PROTOCOL_ERROR: 4011,
  RATE_LIMITED: 4029,
} as const;
export type CloseCode = (typeof CloseCode)[keyof typeof CloseCode];

/** Close codes after which the client must not reconnect automatically. */
export const TERMINAL_CLOSE_CODES: readonly number[] = [
  CloseCode.SESSION_REPLACED,
  CloseCode.LEFT_ROOM,
  CloseCode.ROOM_UNAVAILABLE,
  CloseCode.ROOM_CAPACITY_REACHED,
  CloseCode.INVALID_SESSION,
  CloseCode.PROTOCOL_ERROR,
];

export const roomStatusSchema = z.enum(["active", "expired"]);
export type RoomStatus = z.infer<typeof roomStatusSchema>;

export const roundStatusSchema = z.enum(["voting", "revealed", "cancelled"]);
export type RoundStatus = z.infer<typeof roundStatusSchema>;

export const publicParticipantSchema = z.object({
  id: z.string(),
  displayName: z.string(),
  joinedAt: z.number(),
  isOnline: z.boolean(),
  hasLeft: z.boolean(),
});
export type PublicParticipant = z.infer<typeof publicParticipantSchema>;

export const rosterEntrySchema = z.object({
  participantId: z.string(),
  hasVoted: z.boolean(),
});
export type RosterEntry = z.infer<typeof rosterEntrySchema>;

export const revealedCardSchema = z.object({
  participantId: z.string(),
  value: z.string().nullable(),
});
export type RevealedCard = z.infer<typeof revealedCardSchema>;

export const roundViewSchema = z.object({
  id: z.string(),
  roundNumber: z.number().int(),
  title: z.string().nullable(),
  status: roundStatusSchema,
  startedAt: z.number(),
  revealedAt: z.number().nullable(),
  roster: z.array(rosterEntrySchema),
  eligibleCount: z.number().int(),
  submittedCount: z.number().int(),
  /** Present only when status is `revealed`; `value: null` is an empty card. */
  cards: z.array(revealedCardSchema).nullable(),
});
export type RoundView = z.infer<typeof roundViewSchema>;

export const publicRoomSchema = z.object({
  status: roomStatusSchema,
  passwordRequired: z.boolean(),
  deckValues: z.array(z.string()),
  createdAt: z.number(),
  capacity: z.number().int(),
  emptyRoomRetentionMs: z.number().int(),
});
export type PublicRoom = z.infer<typeof publicRoomSchema>;

export const roomSnapshotSchema = z.object({
  room: publicRoomSchema,
  selfParticipantId: z.string(),
  participants: z.array(publicParticipantSchema),
  currentRound: roundViewSchema.nullable(),
  /** The receiving participant's own hidden vote, only while the round is voting. */
  myVote: z.string().nullable(),
});
export type RoomSnapshot = z.infer<typeof roomSnapshotSchema>;
