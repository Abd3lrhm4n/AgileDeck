import { DEFAULT_DECK, deckValuesSchema } from "@scrum-poker/contracts";

export interface DeckPreset {
  id: string;
  label: string;
  values: readonly string[];
}

export const DECK_PRESETS: readonly DeckPreset[] = [
  { id: "fibonacci", label: "Fibonacci", values: DEFAULT_DECK },
  {
    id: "modified-fibonacci",
    label: "Modified Fibonacci",
    values: ["0", "½", "1", "2", "3", "5", "8", "13", "20", "40", "100", "?", "☕"],
  },
  { id: "t-shirt", label: "T-shirt sizes", values: ["XS", "S", "M", "L", "XL", "XXL", "?", "☕"] },
  { id: "powers-of-two", label: "Powers of 2", values: ["1", "2", "4", "8", "16", "32", "64", "?", "☕"] },
];

export const DEFAULT_DECK_PRESET_ID = "fibonacci";

export type CustomDeckResult = { ok: true; values: string[] } | { ok: false; message: string };

/** Parses a comma-separated custom deck using the same rules the server enforces. */
export function parseCustomDeck(input: string): CustomDeckResult {
  const values = input
    .split(",")
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
  const parsed = deckValuesSchema.safeParse(values);
  if (parsed.success) return { ok: true, values: parsed.data };
  const issue = parsed.error.issues[0];
  const isDeckLevel = issue !== undefined && issue.path.length === 0;
  if (isDeckLevel && issue.code === "too_small") return { ok: false, message: "Add at least 2 card values." };
  if (isDeckLevel && issue.code === "too_big") return { ok: false, message: "Use at most 20 card values." };
  if (isDeckLevel) return { ok: false, message: issue.message };
  return { ok: false, message: "Each card value must be 1–8 visible characters." };
}
