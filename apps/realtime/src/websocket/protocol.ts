import {
  CloseCode,
  type ErrorCode,
  MAX_MESSAGE_BYTES,
  PROTOCOL_VERSION,
  type ServerEvent,
  createServerEvent,
} from "@scrum-poker/contracts";
import { publicMessage } from "../shared/errors";

export const WS_OPEN = 1;
/** Upper bound on simultaneously unauthenticated sockets per room, to limit handshake abuse. */
export const MAX_PENDING_SOCKETS = 32;

/** Minimal, secret-free metadata persisted with each hibernatable socket. */
export type SocketAttachment =
  | { kind: "pending"; socketId: string; connectedAt: number }
  | { kind: "participant"; socketId: string; participantId: string; sessionId: string; protocolVersion: number; authenticatedAt: number };

export type ParticipantAttachment = Extract<SocketAttachment, { kind: "participant" }>;

export function pendingAttachment(now: number): SocketAttachment {
  return { kind: "pending", socketId: crypto.randomUUID(), connectedAt: now };
}

export function participantAttachment(socketId: string, participantId: string, now: number): ParticipantAttachment {
  return {
    kind: "participant",
    socketId,
    participantId,
    sessionId: crypto.randomUUID(),
    protocolVersion: PROTOCOL_VERSION,
    authenticatedAt: now,
  };
}

export function readAttachment(ws: WebSocket): SocketAttachment | null {
  try {
    const value = ws.deserializeAttachment() as SocketAttachment | null;
    return value && (value.kind === "pending" || value.kind === "participant") ? value : null;
  } catch {
    return null;
  }
}

export function sendEvent(ws: WebSocket, event: ServerEvent): boolean {
  if (ws.readyState !== WS_OPEN) return false;
  try {
    ws.send(JSON.stringify(event));
    return true;
  } catch {
    return false;
  }
}

export function sendError(ws: WebSocket, code: ErrorCode, requestId?: string, message?: string): void {
  sendEvent(
    ws,
    createServerEvent("error", {
      code,
      message: message ?? publicMessage(code),
      ...(requestId === undefined ? {} : { requestId }),
    }),
  );
}

export function sendAck(ws: WebSocket, requestId: string | undefined): void {
  if (requestId === undefined) return;
  sendEvent(ws, createServerEvent("command.ack", { requestId, success: true }));
}

export function closeSocket(ws: WebSocket, code: number, reason: string): void {
  try {
    ws.close(code, reason);
  } catch {
    // Already closing or closed.
  }
}

export function isOversized(message: string): boolean {
  return message.length > MAX_MESSAGE_BYTES || new TextEncoder().encode(message).byteLength > MAX_MESSAGE_BYTES;
}

/** Maps terminal domain errors to the close code the client uses to stop reconnecting. */
export function closeCodeForError(code: ErrorCode): number | null {
  switch (code) {
    case "ROOM_NOT_FOUND":
    case "ROOM_UNAVAILABLE":
    case "ROOM_EXPIRED":
      return CloseCode.ROOM_UNAVAILABLE;
    case "ROOM_CAPACITY_REACHED":
      return CloseCode.ROOM_CAPACITY_REACHED;
    case "INVALID_RECONNECT_TOKEN":
    case "PARTICIPANT_NOT_FOUND":
    case "NOT_A_ROOM_PARTICIPANT":
      return CloseCode.INVALID_SESSION;
    case "UNSUPPORTED_PROTOCOL_VERSION":
      return CloseCode.PROTOCOL_ERROR;
    default:
      return null;
  }
}

/**
 * Rejects a WebSocket upgrade with a definitive application-level signal. Browsers cannot read HTTP
 * error bodies on failed upgrades, so the socket is accepted, sent one `error` event, then closed.
 */
export function rejectWebSocket(code: ErrorCode, closeCode: number): Response {
  const pair = new WebSocketPair();
  const client = pair[0];
  const server = pair[1];
  server.accept();
  sendError(server, code);
  closeSocket(server, closeCode, publicMessage(code));
  return new Response(null, { status: 101, webSocket: client });
}
