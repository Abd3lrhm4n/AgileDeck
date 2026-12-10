import type { PublicParticipant, RoundView } from "@scrum-poker/contracts";
import { formatNumber, summarizeVotes } from "@/lib/vote-summary";

export function RevealedResults({
  round,
  participants,
  deckValues,
  selfParticipantId,
}: {
  round: RoundView;
  participants: readonly PublicParticipant[];
  deckValues: readonly string[];
  selfParticipantId: string;
}) {
  const cards = round.cards ?? [];
  const summary = summarizeVotes(cards, deckValues);
  const names = new Map(participants.map((participant) => [participant.id, participant.displayName]));
  const highest = Math.max(1, ...summary.distribution.map((bucket) => bucket.count));

  return (
    <div className="space-y-6" data-testid="revealed-results">
      {summary.consensus !== null ? (
        <p className="rounded-lg bg-emerald-50 px-3 py-2 text-sm font-medium text-emerald-800 ring-1 ring-emerald-200">
          Consensus: everyone voted {summary.consensus}.
        </p>
      ) : null}

      <ul className="flex flex-wrap gap-3" aria-label="Revealed cards">
        {cards.map((card) => (
          <li
            key={card.participantId}
            data-testid="revealed-card"
            className="flex w-20 flex-col items-center gap-1 text-center"
          >
            <span
              className={`grid h-24 w-16 place-items-center rounded-xl text-lg font-semibold ${
                card.value === null
                  ? "border-2 border-dashed border-slate-300 bg-slate-50 text-slate-400"
                  : "bg-white text-slate-900 shadow-sm ring-1 ring-slate-300"
              }`}
            >
              {card.value ?? "—"}
            </span>
            <span className="w-full truncate text-xs text-slate-600">
              {names.get(card.participantId) ?? "Former participant"}
              {card.participantId === selfParticipantId ? " (you)" : ""}
            </span>
            {card.value === null ? <span className="sr-only">No vote</span> : null}
          </li>
        ))}
      </ul>

      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Votes" value={`${summary.votedCount} / ${summary.totalCards}`} />
        <Stat label="Min" value={summary.numeric ? formatNumber(summary.numeric.min) : "—"} />
        <Stat label="Median" value={summary.numeric ? formatNumber(summary.numeric.median) : "—"} />
        <Stat label="Max" value={summary.numeric ? formatNumber(summary.numeric.max) : "—"} />
      </dl>

      {summary.distribution.length > 0 ? (
        <div>
          <h3 className="text-sm font-medium text-slate-700">Distribution</h3>
          <ul className="mt-2 space-y-1.5" aria-label="Vote distribution">
            {summary.distribution.map((bucket) => (
              <li key={bucket.value} className="flex items-center gap-3 text-sm">
                <span className="w-10 text-right font-semibold text-slate-900">{bucket.value}</span>
                <span className="h-3 flex-1 overflow-hidden rounded-full bg-slate-100">
                  <span
                    className="block h-full rounded-full bg-indigo-500"
                    style={{ width: `${(bucket.count / highest) * 100}%` }}
                  />
                </span>
                <span className="w-16 text-slate-600">
                  {bucket.count} {bucket.count === 1 ? "vote" : "votes"}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <p className="text-sm text-slate-500">Nobody voted in this round.</p>
      )}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg bg-slate-50 px-3 py-2 ring-1 ring-slate-200">
      <dt className="text-xs text-slate-500">{label}</dt>
      <dd className="text-lg font-semibold text-slate-900">{value}</dd>
    </div>
  );
}
