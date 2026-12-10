import { ErrorCode } from "@scrum-poker/contracts";

const PUBLIC_MESSAGES: Record<ErrorCode, string> = {
  ROOM_NOT_FOUND: "This room is unavailable.",
  ROOM_UNAVAILABLE: "This room is unavailable.",
  ROOM_EXPIRED: "This room is unavailable.",
  ROOM_PASSWORD_REQUIRED: "This room requires a password.",
  INVALID_ROOM_PASSWORD: "The room password is incorrect.",
  INVALID_ROOM_CODE: "The room code is invalid.",
  INVALID_MESSAGE: "The message is invalid.",
  UNSUPPORTED_PROTOCOL_VERSION: "Unsupported protocol version.",
  INVALID_SESSION: "Join or resume a session before sending room commands.",
  INVALID_RECONNECT_TOKEN: "Your session could not be resumed.",
  PARTICIPANT_NOT_FOUND: "Your session could not be resumed.",
  NOT_A_ROOM_PARTICIPANT: "You are no longer a participant in this room.",
  NOT_ELIGIBLE_FOR_ROUND: "You are not part of the current round.",
  ROUND_NOT_FOUND: "There is no current round.",
  ROUND_NOT_VOTING: "The current round is not accepting votes.",
  ROUND_ALREADY_REVEALED: "The current round has already been revealed.",
  ROUND_IN_PROGRESS: "A round is already in progress.",
  INVALID_VOTE_VALUE: "That card is not in this room's deck.",
  ROOM_CAPACITY_REACHED: "This room is full.",
  RATE_LIMITED: "Too many attempts. Please wait and try again.",
  INTERNAL_ERROR: "Something went wrong.",
};

export function publicMessage(code: ErrorCode): string {
  return PUBLIC_MESSAGES[code];
}

/** An expected, client-safe business rule failure. */
export class DomainError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string = publicMessage(code),
  ) {
    super(message);
    this.name = "DomainError";
  }
}

export function isDomainError(error: unknown): error is DomainError {
  return error instanceof DomainError;
}
