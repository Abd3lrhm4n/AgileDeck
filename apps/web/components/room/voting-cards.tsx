export function VotingCards({
  deckValues,
  selectedValue,
  disabled,
  onSelect,
}: {
  deckValues: readonly string[];
  selectedValue: string | null;
  disabled: boolean;
  onSelect: (value: string) => void;
}) {
  return (
    <div>
      <div role="group" aria-label="Estimation cards" className="flex flex-wrap gap-2 sm:gap-3">
        {deckValues.map((value) => {
          const selected = value === selectedValue;
          return (
            <button
              key={value}
              type="button"
              aria-pressed={selected}
              disabled={disabled}
              onClick={() => onSelect(value)}
              className={`grid h-20 w-14 place-items-center rounded-xl text-lg font-semibold shadow-sm ring-1 transition sm:h-24 sm:w-16 ${
                selected
                  ? "-translate-y-1 bg-indigo-600 text-white ring-indigo-600"
                  : "bg-white text-slate-900 ring-slate-300 hover:-translate-y-0.5 hover:ring-indigo-400"
              } focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 disabled:translate-y-0 disabled:cursor-not-allowed disabled:opacity-60`}
            >
              {value}
            </button>
          );
        })}
      </div>
      <p className="mt-3 text-sm text-slate-500" aria-live="polite">
        {selectedValue === null
          ? "Pick a card. Others will only see that you have voted."
          : `Your vote: ${selectedValue}. You can change it until the cards are revealed.`}
      </p>
    </div>
  );
}
