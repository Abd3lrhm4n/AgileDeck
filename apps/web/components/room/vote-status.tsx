import type { RoundView } from "@scrum-poker/contracts";

export function VoteStatus({ round }: { round: RoundView }) {
  const { submittedCount, eligibleCount } = round;
  const percent = eligibleCount === 0 ? 0 : Math.round((submittedCount / eligibleCount) * 100);
  const everyoneVoted = eligibleCount > 0 && submittedCount === eligibleCount;
  return (
    <div>
      <div className="flex items-baseline justify-between text-sm">
        <span role="status" aria-live="polite" data-testid="vote-progress" className="font-medium text-slate-700">
          {submittedCount} of {eligibleCount} voted
        </span>
        {everyoneVoted ? <span className="text-emerald-700">Everyone has voted</span> : null}
      </div>
      <div
        className="mt-2 h-2 overflow-hidden rounded-full bg-slate-100"
        role="progressbar"
        aria-label="Votes submitted"
        aria-valuemin={0}
        aria-valuemax={eligibleCount}
        aria-valuenow={submittedCount}
      >
        <div className="h-full rounded-full bg-indigo-600 transition-all" style={{ width: `${percent}%` }} />
      </div>
    </div>
  );
}
