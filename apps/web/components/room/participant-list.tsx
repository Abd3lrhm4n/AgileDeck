import type { PublicParticipant, RoundView } from "@scrum-poker/contracts";
import { Panel } from "@/components/shared/panel";

function StatusChip({ participant, round }: { participant: PublicParticipant; round: RoundView | null }) {
  if (participant.hasLeft) {
    return <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-500">Left</span>;
  }
  const entry = round?.roster.find((candidate) => candidate.participantId === participant.id);
  if (!round || !entry) return null;
  if (round.status === "revealed") {
    const value = round.cards?.find((card) => card.participantId === participant.id)?.value ?? null;
    return (
      <span className="min-w-8 rounded-md bg-indigo-600 px-2 py-0.5 text-center text-sm font-semibold text-white">
        {value ?? "—"}
      </span>
    );
  }
  return entry.hasVoted ? (
    <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700 ring-1 ring-emerald-200">
      ✓ Voted
    </span>
  ) : (
    <span className="rounded-full bg-slate-50 px-2 py-0.5 text-xs text-slate-500 ring-1 ring-slate-200">Not voted</span>
  );
}

export function ParticipantList({
  participants,
  round,
  selfParticipantId,
  capacity,
}: {
  participants: readonly PublicParticipant[];
  round: RoundView | null;
  selfParticipantId: string;
  capacity: number;
}) {
  const members = participants.filter((participant) => !participant.hasLeft).length;
  return (
    <Panel
      title="Participants"
      actions={
        <span className="text-xs text-slate-500">
          {members} / {capacity}
        </span>
      }
    >
      <ul className="divide-y divide-slate-100" aria-label="Participants">
        {participants.map((participant) => (
          <li
            key={participant.id}
            data-testid="participant"
            data-participant-name={participant.displayName}
            className={`flex items-center justify-between gap-3 py-2 ${participant.hasLeft ? "opacity-60" : ""}`}
          >
            <span className="flex min-w-0 items-center gap-2">
              <span
                aria-hidden
                className={`h-2.5 w-2.5 shrink-0 rounded-full ${participant.isOnline ? "bg-emerald-500" : "bg-slate-300"}`}
              />
              <span className="truncate text-sm text-slate-900">
                {participant.displayName}
                {participant.id === selfParticipantId ? <span className="text-slate-500"> (you)</span> : null}
              </span>
              <span className="sr-only">{participant.isOnline ? "online" : "offline"}</span>
            </span>
            <StatusChip participant={participant} round={round} />
          </li>
        ))}
      </ul>
    </Panel>
  );
}
