import { z } from "./zod";
import {
  PROTOCOL_VERSION,
  errorCodeSchema,
  publicParticipantSchema,
  roomSnapshotSchema,
  roundViewSchema,
} from "./room-types";

function serverEvent<TType extends string, TPayload extends z.ZodType>(type: TType, payload: TPayload) {
  return z.object({
    version: z.literal(PROTOCOL_VERSION),
    type: z.literal(type),
    payload,
  });
}

export const sessionReadyEventSchema = serverEvent(
  "session.ready",
  z.object({
    participantId: z.string(),
    resumed: z.boolean(),
    /** Included only on initial join; omitted on resume (the credential is never rotated). */
    reconnectToken: z.string().optional(),
  }),
);

export const roomSnapshotEventSchema = serverEvent("room.snapshot", roomSnapshotSchema);

export const participantJoinedEventSchema = serverEvent(
  "participant.joined",
  z.object({
    participant: publicParticipantSchema,
    currentRound: z.object({ roundId: z.string(), hasVoted: z.boolean() }).nullable(),
  }),
);

export const participantPresenceChangedEventSchema = serverEvent(
  "participant.presenceChanged",
  z.object({ participantId: z.string(), isOnline: z.boolean() }),
);

export const participantUpdatedEventSchema = serverEvent(
  "participant.updated",
  z.object({ participant: publicParticipantSchema }),
);

export const participantLeftEventSchema = serverEvent(
  "participant.left",
  z.object({ participantId: z.string() }),
);

export const participantVoteStatusChangedEventSchema = serverEvent(
  "participant.voteStatusChanged",
  z.object({ roundId: z.string(), participantId: z.string(), hasVoted: z.boolean() }),
);

export const voteProgressEventSchema = serverEvent(
  "vote.progress",
  z.object({ roundId: z.string(), eligibleCount: z.number().int(), submittedCount: z.number().int() }),
);

export const roundStartedEventSchema = serverEvent("round.started", z.object({ round: roundViewSchema }));

export const roundRevealedEventSchema = serverEvent("round.revealed", z.object({ round: roundViewSchema }));

export const roundCancelledEventSchema = serverEvent("round.cancelled", z.object({ roundId: z.string() }));

export const commandAckEventSchema = serverEvent(
  "command.ack",
  z.object({ requestId: z.string(), success: z.boolean() }),
);

export const errorEventSchema = serverEvent(
  "error",
  z.object({ code: errorCodeSchema, message: z.string(), requestId: z.string().optional() }),
);

export const serverEventSchema = z.discriminatedUnion("type", [
  sessionReadyEventSchema,
  roomSnapshotEventSchema,
  participantJoinedEventSchema,
  participantPresenceChangedEventSchema,
  participantUpdatedEventSchema,
  participantLeftEventSchema,
  participantVoteStatusChangedEventSchema,
  voteProgressEventSchema,
  roundStartedEventSchema,
  roundRevealedEventSchema,
  roundCancelledEventSchema,
  commandAckEventSchema,
  errorEventSchema,
]);

export type ServerEvent = z.infer<typeof serverEventSchema>;
export type ServerEventType = ServerEvent["type"];
export type ServerEventOf<T extends ServerEventType> = Extract<ServerEvent, { type: T }>;
export type ServerPayload<T extends ServerEventType> = ServerEventOf<T>["payload"];

export function createServerEvent<T extends ServerEventType>(type: T, payload: ServerPayload<T>): ServerEventOf<T> {
  return { version: PROTOCOL_VERSION, type, payload } as ServerEventOf<T>;
}

export type ServerEventParseResult = { ok: true; event: ServerEvent } | { ok: false; message: string };

/** Validates an incoming server message on the client, keeping parsing out of UI components. */
export function parseServerEvent(raw: unknown): ServerEventParseResult {
  if (typeof raw !== "string") return { ok: false, message: "Unsupported message type." };
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return { ok: false, message: "Message is not valid JSON." };
  }
  const parsed = serverEventSchema.safeParse(data);
  if (!parsed.success) return { ok: false, message: "Message failed validation." };
  return { ok: true, event: parsed.data };
}
