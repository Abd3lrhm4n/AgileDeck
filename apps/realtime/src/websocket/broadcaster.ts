import type { ServerEvent } from "@scrum-poker/contracts";
import { type ParticipantAttachment, type SocketAttachment, WS_OPEN, readAttachment, sendEvent } from "./protocol";

export interface TrackedSocket {
  ws: WebSocket;
  attachment: SocketAttachment;
}

/**
 * View over the Durable Object's hibernatable sockets. Presence is always derived from live sockets
 * (restored from attachments after hibernation), never from persisted state.
 */
export class Broadcaster {
  constructor(private readonly ctx: DurableObjectState) {}

  all(): TrackedSocket[] {
    const sockets: TrackedSocket[] = [];
    for (const ws of this.ctx.getWebSockets()) {
      const attachment = readAttachment(ws);
      if (attachment) sockets.push({ ws, attachment });
    }
    return sockets;
  }

  /** Open, authenticated sockets, optionally excluding one socket (e.g. the one that is closing). */
  participants(excludeSocketId?: string): Array<{ ws: WebSocket; attachment: ParticipantAttachment }> {
    return this.all().filter(
      (socket): socket is { ws: WebSocket; attachment: ParticipantAttachment } =>
        socket.attachment.kind === "participant" &&
        socket.attachment.socketId !== excludeSocketId &&
        socket.ws.readyState === WS_OPEN,
    );
  }

  /** Open sockets that have not completed the session handshake yet. */
  pending(): Array<{ ws: WebSocket; attachment: Extract<SocketAttachment, { kind: "pending" }> }> {
    return this.all().filter(
      (socket): socket is { ws: WebSocket; attachment: Extract<SocketAttachment, { kind: "pending" }> } =>
        socket.attachment.kind === "pending" && socket.ws.readyState === WS_OPEN,
    );
  }

  onlineParticipantIds(excludeSocketId?: string): Set<string> {
    return new Set(this.participants(excludeSocketId).map((socket) => socket.attachment.participantId));
  }

  socketsFor(participantId: string, excludeSocketId?: string): WebSocket[] {
    return this.participants(excludeSocketId)
      .filter((socket) => socket.attachment.participantId === participantId)
      .map((socket) => socket.ws);
  }

  /** Sends an event to every authenticated participant socket except `excludeSocketId`. */
  broadcast(event: ServerEvent, excludeSocketId?: string): void {
    const payload = JSON.stringify(event);
    for (const { ws } of this.participants(excludeSocketId)) {
      try {
        ws.send(payload);
      } catch {
        // A failing socket will be cleaned up by its close/error handler.
      }
    }
  }

  send(ws: WebSocket, event: ServerEvent): void {
    sendEvent(ws, event);
  }
}
