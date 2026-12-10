import type { ErrorCode } from "@scrum-poker/contracts";

const MESSAGES: Record<ErrorCode, string> = {
  ROOM_NOT_FOUND: "This room is unavailable. It may have expired, or the code may be wrong.",
  ROOM_UNAVAILABLE: "This room is unavailable. It may have expired, or the code may be wrong.",
  ROOM_EXPIRED: "This room is unavailable. It may have expired, or the code may be wrong.",
  ROOM_PASSWORD_REQUIRED: "This room requires a password.",
  INVALID_ROOM_PASSWORD: "That password is not correct.",
  INVALID_ROOM_CODE: "That room code is not valid. Room codes are 10 characters and case-sensitive.",
  INVALID_MESSAGE: "The request was not valid.",
  UNSUPPORTED_PROTOCOL_VERSION: "This page is out of date. Reload to get the latest version.",
  INVALID_SESSION: "Your session is not valid. Join the room again.",
  INVALID_RECONNECT_TOKEN: "Your previous session has ended. Join the room again.",
  PARTICIPANT_NOT_FOUND: "Your previous session has ended. Join the room again.",
  NOT_A_ROOM_PARTICIPANT: "You are no longer a participant in this room.",
  NOT_ELIGIBLE_FOR_ROUND: "You are not part of the current round.",
  ROUND_NOT_FOUND: "There is no active round.",
  ROUND_NOT_VOTING: "This round is no longer accepting votes.",
  ROUND_ALREADY_REVEALED: "The cards have already been revealed.",
  ROUND_IN_PROGRESS: "A round is already in progress.",
  INVALID_VOTE_VALUE: "That card is not part of this room's deck.",
  ROOM_CAPACITY_REACHED: "This room is full.",
  RATE_LIMITED: "Too many attempts. Please wait a minute and try again.",
  INTERNAL_ERROR: "Something went wrong. Please try again.",
};

export function describeError(code: ErrorCode): string {
  return MESSAGES[code] ?? MESSAGES.INTERNAL_ERROR;
}
