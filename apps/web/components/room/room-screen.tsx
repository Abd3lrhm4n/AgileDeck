"use client";

import type { ReactNode } from "react";
import type { RoundView } from "@scrum-poker/contracts";
import { Button } from "@/components/shared/button";
import { Notice } from "@/components/shared/notice";
import { Panel } from "@/components/shared/panel";
import { useRoomSocket } from "@/hooks/use-room-socket";
import { formatDuration } from "@/lib/format";
import type { RoomConnection } from "@/lib/room-client";
import { findParticipant, isOnCurrentRoster } from "@/lib/room-state";
import type { ConnectionState, RoomState } from "@/types/room";
import { ConnectionBadge } from "./connection-status";
import { JoinPanel } from "./join-panel";
import { ParticipantList } from "./participant-list";
import { RevealedResults } from "./revealed-results";
import { RoomClosed } from "./room-closed";
import { RoundControls } from "./round-controls";
import { SelfControls } from "./self-controls";
import { ShareRoom } from "./share-room";
import { VoteStatus } from "./vote-status";
import { VotingCards } from "./voting-cards";

function CenteredMessage({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <main className="mx-auto max-w-md px-4 py-16 text-center">
      <p role="status" className="text-lg font-medium text-slate-700">
        {title}
      </p>
      {children ? <div className="mt-4">{children}</div> : null}
    </main>
  );
}

function roundHeading(round: RoundView | null): string {
  if (!round) return "No round in progress";
  return round.status === "revealed" ? `Round ${round.roundNumber} · Results` : `Round ${round.roundNumber} · Voting`;
}

export function RoomScreen({ roomCode }: { roomCode: string }) {
  const { state, connection } = useRoomSocket(roomCode);

  if (state.status === "initializing") return <CenteredMessage title="Loading room…" />;

  if (state.status === "closed" && state.closedReason) {
    return (
      <RoomClosed
        reason={state.closedReason}
        onReconnect={() => connection.reconnect()}
        onJoinAgain={() => connection.showJoinForm()}
      />
    );
  }

  if (!state.room) {
    if (state.status === "idle" || state.intent === "join") {
      return (
        <JoinPanel
          roomCode={roomCode}
          passwordRequired={state.passwordRequired}
          joinError={state.joinError}
          busy={state.status === "connecting"}
          onJoin={(displayName, password) => connection.join(displayName, password)}
        />
      );
    }
    return (
      <CenteredMessage title={state.status === "reconnecting" ? "Reconnecting to the room…" : "Connecting to the room…"}>
        {state.status === "reconnecting" ? (
          <Button variant="secondary" onClick={() => connection.reconnect()}>
            Retry now
          </Button>
        ) : null}
      </CenteredMessage>
    );
  }

  return <RoomView roomCode={roomCode} state={state} room={state.room} connection={connection} />;
}

function RoomView({
  roomCode,
  state,
  room,
  connection,
}: {
  roomCode: string;
  state: ConnectionState;
  room: RoomState;
  connection: RoomConnection;
}) {
  const connected = state.status === "connected";
  const self = findParticipant(room, room.selfParticipantId);
  const round = room.currentRound;
  const inFlight = new Set(state.inFlight);
  const selectedVote = state.pendingVote ?? room.myVote;

  return (
    <main className="mx-auto max-w-6xl px-4 py-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-xl font-semibold text-slate-900">Planning room</h1>
          <ConnectionBadge status={state.status} />
          {room.room.passwordRequired ? (
            <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs text-slate-600">Password protected</span>
          ) : null}
        </div>
        {self ? (
          <SelfControls
            displayName={self.displayName}
            disabled={!connected}
            onRename={(displayName) => connection.rename(displayName)}
            onLeave={() => connection.leave()}
          />
        ) : null}
      </div>

      {state.status === "reconnecting" ? (
        <Notice tone="warning" role="status" className="mt-4 flex flex-wrap items-center justify-between gap-2">
          <span>Connection lost. Reconnecting{state.reconnectAttempt > 1 ? ` (attempt ${state.reconnectAttempt})` : ""}…</span>
          <Button variant="secondary" size="sm" onClick={() => connection.reconnect()}>
            Retry now
          </Button>
        </Notice>
      ) : null}

      {state.commandError ? (
        <Notice tone="error" role="alert" className="mt-4 flex items-center justify-between gap-2">
          <span>{state.commandError.message}</span>
          <Button variant="ghost" size="sm" onClick={() => connection.dismissCommandError()}>
            Dismiss
          </Button>
        </Notice>
      ) : null}

      <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <Panel title={roundHeading(round)} className={connected ? "" : "opacity-75"}>
          {round?.title ? (
            <p data-testid="round-title" className="-mt-2 mb-4 break-words text-sm text-slate-700">
              {round.title}
            </p>
          ) : null}

          <div className="space-y-6">
            {round?.status === "voting" ? (
              <>
                <VoteStatus round={round} />
                {isOnCurrentRoster(room, room.selfParticipantId) ? (
                  <VotingCards
                    deckValues={room.room.deckValues}
                    selectedValue={selectedVote}
                    disabled={!connected}
                    onSelect={(value) => connection.castVote(value)}
                  />
                ) : (
                  <Notice>You are not part of this round. You can vote in the next one.</Notice>
                )}
              </>
            ) : null}

            {round?.status === "revealed" ? (
              <RevealedResults
                round={round}
                participants={room.participants}
                deckValues={room.room.deckValues}
                selfParticipantId={room.selfParticipantId}
              />
            ) : null}

            {!round ? (
              <p className="text-sm text-slate-600">
                Anyone in the room can start a round. Cards stay hidden until someone reveals them.
              </p>
            ) : null}

            <div className={round ? "border-t border-slate-100 pt-4" : ""}>
              <RoundControls
                round={round}
                disabled={!connected}
                busy={{
                  start: inFlight.has("round.start"),
                  reveal: inFlight.has("round.reveal"),
                  cancel: inFlight.has("round.cancel"),
                }}
                onStart={(title) => connection.startRound(title)}
                onReveal={() => connection.revealRound()}
                onCancel={() => connection.cancelRound()}
              />
            </div>
          </div>
        </Panel>

        <aside className="space-y-6">
          <ParticipantList
            participants={room.participants}
            round={round}
            selfParticipantId={room.selfParticipantId}
            capacity={room.room.capacity}
          />
          <Panel title="Invite">
            <ShareRoom roomCode={roomCode} passwordRequired={room.room.passwordRequired} />
          </Panel>
          <p className="px-1 text-xs text-slate-500">
            This room and its votes are deleted automatically after {formatDuration(room.room.emptyRoomRetentionMs)} with
            nobody connected.
          </p>
        </aside>
      </div>
    </main>
  );
}
