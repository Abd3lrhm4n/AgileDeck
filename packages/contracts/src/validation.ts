import { z } from "./zod";
import {
  DECK_MAX_VALUES,
  DECK_MIN_VALUES,
  DECK_VALUE_MAX_LENGTH,
  DISPLAY_NAME_MAX_LENGTH,
  ROOM_PASSWORD_MAX_LENGTH,
  ROUND_TITLE_MAX_LENGTH,
} from "./room-types";

// Control characters and bidirectional overrides are rejected to prevent invisible or spoofed text.
const FORBIDDEN_TEXT_CHARACTERS = /[\p{Cc}\u202A-\u202E\u2066-\u2069]/u;

let segmenter: Intl.Segmenter | undefined;

/** Counts user-perceived characters (grapheme clusters), falling back to code points. */
export function countVisibleCharacters(value: string): number {
  if (typeof Intl !== "undefined" && typeof Intl.Segmenter === "function") {
    segmenter ??= new Intl.Segmenter(undefined, { granularity: "grapheme" });
    let count = 0;
    for (const _ of segmenter.segment(value)) count++;
    return count;
  }
  return Array.from(value).length;
}

/** Normalizes free text: NFC, collapsed whitespace, trimmed. */
export function normalizeText(value: string): string {
  return value.normalize("NFC").replace(/\s+/gu, " ").trim();
}

function isAcceptableText(value: string, min: number, max: number): boolean {
  if (FORBIDDEN_TEXT_CHARACTERS.test(value)) return false;
  const length = countVisibleCharacters(value);
  return length >= min && length <= max;
}

export function isValidDisplayName(normalized: string): boolean {
  return isAcceptableText(normalized, 1, DISPLAY_NAME_MAX_LENGTH);
}

export const displayNameSchema = z
  .string()
  .max(512)
  .transform(normalizeText)
  .refine(isValidDisplayName, {
    message: `Display name must be 1–${DISPLAY_NAME_MAX_LENGTH} visible characters.`,
  });

export const roundTitleSchema = z
  .string()
  .max(2048)
  .transform(normalizeText)
  .refine((value) => isAcceptableText(value, 0, ROUND_TITLE_MAX_LENGTH), {
    message: `Round title must be at most ${ROUND_TITLE_MAX_LENGTH} characters.`,
  })
  .transform((value) => (value.length === 0 ? null : value));

/** Optional room password. An empty string is treated as "no password". */
export const roomPasswordSchema = z
  .string()
  .max(ROOM_PASSWORD_MAX_LENGTH)
  .nullish()
  .transform((value) => (value === undefined || value === null || value === "" ? null : value));

export const deckValueSchema = z
  .string()
  .max(64)
  .transform(normalizeText)
  .refine((value) => isAcceptableText(value, 1, DECK_VALUE_MAX_LENGTH), {
    message: `Each deck value must be 1–${DECK_VALUE_MAX_LENGTH} visible characters.`,
  });

export const deckValuesSchema = z
  .array(deckValueSchema)
  .min(DECK_MIN_VALUES)
  .max(DECK_MAX_VALUES)
  .refine((values) => new Set(values).size === values.length, {
    message: "Deck values must be unique.",
  });

export const voteValueSchema = z.string().min(1).max(64);
