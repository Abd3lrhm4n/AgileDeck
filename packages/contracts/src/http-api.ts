import { z } from "./zod";
import { errorCodeSchema } from "./room-types";
import { deckValuesSchema, displayNameSchema, roomPasswordSchema } from "./validation";

export const createRoomRequestSchema = z.object({
  displayName: displayNameSchema,
  password: roomPasswordSchema,
  deckValues: deckValuesSchema.optional(),
});
export type CreateRoomRequest = z.input<typeof createRoomRequestSchema>;
export type ParsedCreateRoomRequest = z.output<typeof createRoomRequestSchema>;

export const createRoomResponseSchema = z.object({
  roomCode: z.string(),
  participantId: z.string(),
  reconnectToken: z.string(),
  websocketUrl: z.string(),
});
export type CreateRoomResponse = z.infer<typeof createRoomResponseSchema>;

export const httpErrorResponseSchema = z.object({
  error: z.object({ code: errorCodeSchema, message: z.string() }),
});
export type HttpErrorResponse = z.infer<typeof httpErrorResponseSchema>;
