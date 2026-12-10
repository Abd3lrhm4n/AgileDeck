import type { RevealedCard } from "@scrum-poker/contracts";

export interface VoteBucket {
  value: string;
  count: number;
}

export interface NumericSummary {
  min: number;
  max: number;
  median: number;
  /** Number of cards that contributed to the numeric statistics. */
  count: number;
}

export interface VoteSummary {
  /** Cards on the round, including empty ones. */
  totalCards: number;
  votedCount: number;
  emptyCount: number;
  /** Non-empty values ordered by deck position; values outside the deck come last. */
  distribution: VoteBucket[];
  /** Min/max/median over numeric cards only; null when no numeric cards were played. */
  numeric: NumericSummary | null;
  /** The shared value when at least two participants voted and all agreed. */
  consensus: string | null;
}

const FRACTION_VALUES: Readonly<Record<string, number>> = { "¼": 0.25, "½": 0.5, "¾": 0.75 };
const DECIMAL_PATTERN = /^\d+(?:\.\d+)?$/;

/** Numeric interpretation of a card, or null for symbolic cards such as "?", "☕" or "XL". */
export function numericCardValue(value: string): number | null {
  const fraction = FRACTION_VALUES[value];
  if (fraction !== undefined) return fraction;
  return DECIMAL_PATTERN.test(value) ? Number(value) : null;
}

function median(sorted: number[]): number {
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle] ?? 0;
  return ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

export function summarizeVotes(cards: readonly RevealedCard[], deckValues: readonly string[]): VoteSummary {
  const counts = new Map<string, number>();
  const numbers: number[] = [];
  let emptyCount = 0;

  for (const card of cards) {
    if (card.value === null) {
      emptyCount++;
      continue;
    }
    counts.set(card.value, (counts.get(card.value) ?? 0) + 1);
    const numeric = numericCardValue(card.value);
    if (numeric !== null) numbers.push(numeric);
  }

  const deckOrder = new Map(deckValues.map((value, index) => [value, index]));
  const distribution = [...counts.entries()]
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) => (deckOrder.get(a.value) ?? Infinity) - (deckOrder.get(b.value) ?? Infinity));

  numbers.sort((a, b) => a - b);
  const votedCount = cards.length - emptyCount;
  const onlyBucket = distribution.length === 1 ? distribution[0] : undefined;

  return {
    totalCards: cards.length,
    votedCount,
    emptyCount,
    distribution,
    numeric:
      numbers.length > 0
        ? { min: numbers[0] ?? 0, max: numbers[numbers.length - 1] ?? 0, median: median(numbers), count: numbers.length }
        : null,
    consensus: onlyBucket && votedCount >= 2 ? onlyBucket.value : null,
  };
}

export function formatNumber(value: number): string {
  return String(Math.round(value * 100) / 100);
}
