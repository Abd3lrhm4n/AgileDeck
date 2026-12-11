import { z } from "./zod";
import { ErrorCode, MAX_MESSAGE_BYTES, PROTOCOL_VERSION } from "./room-types";
import { displayNameSchema, roomPasswordSchema, roundTitleSchema, voteValueSchema } from "./validation";

export const requestIdSchema = z.string().min(1).max(64);

const emptyPayloadSchema = z.object({}).optional().transform(() => ({}));

function clientCommand<TType extends string, TPayload extends z.ZodType>(type: TType, payload: TPayload) {
  return z.object({
    version: z.literal(PROTOCOL_VERSION),
    type: z.literal(type),
    requestId: requestIdSchema.optional(),
    payload,
  });
}

export const sessionJoinEventSchema = clientCommand(
  "session.join",
  z.object({
    displayName: displayNameSchema,
    password: roomPasswordSchema,
  }),
);

export const sessionResumeEventSchema = clientCommand(
  "session.resume",
  z.object({
    participantId: z.string().min(1).max(64),
    reconnectToken: z.string().min(16).max(128),
  }),
);

export const participantRenameEventSchema = clientCommand(
  "participant.rename",
  z.object({ displayName: displayNameSchema }),
);

export const participantLeaveEventSchema = clientCommand("participant.leave", emptyPayloadSchema);

export const voteCastEventSchema = clientCommand("vote.cast", z.object({ value: voteValueSchema }));

export const roundStartEventSchema = clientCommand(
  "round.start",
  z
    .object({ title: roundTitleSchema.nullish().transform((value) => value ?? null) })
    .optional()
    .transform((value) => ({ title: value?.title ?? null })),
);

export const roundRevealEventSchema = clientCommand("round.reveal", emptyPayloadSchema);

export const roundCancelEventSchema = clientCommand("round.cancel", emptyPayloadSchema);

export const clientEventSchema = z.discriminatedUnion("type", [
  sessionJoinEventSchema,
  sessionResumeEventSchema,
  participantRenameEventSchema,
  participantLeaveEventSchema,
  voteCastEventSchema,
  roundStartEventSchema,
  roundRevealEventSchema,
  roundCancelEventSchema,
]);

export type ClientEvent = z.output<typeof clientEventSchema>;
export type ClientEventInput = z.input<typeof clientEventSchema>;
export type ClientEventType = ClientEvent["type"];
export type ClientEventOf<T extends ClientEventType> = Extract<ClientEvent, { type: T }>;
export type ClientPayloadInput<T extends ClientEventType> = Extract<ClientEventInput, { type: T }>["payload"];

export const CLIENT_EVENT_TYPES: readonly ClientEventType[] = [
  "session.join",
  "session.resume",
  "participant.rename",
  "participant.leave",
  "vote.cast",
  "round.start",
  "round.reveal",
  "round.cancel",
];

export const SESSION_EVENT_TYPES: readonly ClientEventType[] = ["session.join", "session.resume"];

export type ClientEventParseResult =
  | { ok: true; event: ClientEvent }
  | {
      ok: false;
      code: typeof ErrorCode.INVALID_MESSAGE | typeof ErrorCode.UNSUPPORTED_PROTOCOL_VERSION;
      message: string;
      requestId?: string;
    };

function byteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

/**
 * Parses and validates a raw client WebSocket message. Error messages never echo field values,
 * so passwords and tokens cannot leak back through error responses or logs.
 */
export function parseClientEvent(raw: string | ArrayBuffer): ClientEventParseResult {
  if (typeof raw !== "string") {
    return { ok: false, code: ErrorCode.INVALID_MESSAGE, message: "Binary messages are not supported." };
  }
  if (raw.length > MAX_MESSAGE_BYTES || byteLength(raw) > MAX_MESSAGE_BYTES) {
    return { ok: false, code: ErrorCode.INVALID_MESSAGE, message: "Message is too large." };
  }

  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return { ok: false, code: ErrorCode.INVALID_MESSAGE, message: "Message is not valid JSON." };
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    return { ok: false, code: ErrorCode.INVALID_MESSAGE, message: "Message must be a JSON object." };
  }

  const envelope = data as Record<string, unknown>;
  const requestId = requestIdSchema.safeParse(envelope.requestId).success
    ? (envelope.requestId as string)
    : undefined;
  const withRequestId = requestId === undefined ? {} : { requestId };

  if (typeof envelope.version !== "number") {
    return { ok: false, code: ErrorCode.INVALID_MESSAGE, message: "Missing protocol version.", ...withRequestId };
  }
  if (envelope.version !== PROTOCOL_VERSION) {
    return {
      ok: false,
      code: ErrorCode.UNSUPPORTED_PROTOCOL_VERSION,
      message: `Unsupported protocol version. Expected ${PROTOCOL_VERSION}.`,
      ...withRequestId,
    };
  }
  if (typeof envelope.type !== "string" || !CLIENT_EVENT_TYPES.includes(envelope.type as ClientEventType)) {
    return { ok: false, code: ErrorCode.INVALID_MESSAGE, message: "Unknown event type.", ...withRequestId };
  }

  const parsed = clientEventSchema.safeParse(envelope);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const path = issue && issue.path.length > 0 ? issue.path.join(".") : "message";
    const detail = issue?.code === "custom" ? ` ${issue.message}` : "";
    return {
      ok: false,
      code: ErrorCode.INVALID_MESSAGE,
      message: `Invalid field: ${path}.${detail}`,
      ...withRequestId,
    };
  }
  return { ok: true, event: parsed.data };
}
