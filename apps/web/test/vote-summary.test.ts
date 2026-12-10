import { DEFAULT_DECK, type RevealedCard } from "@scrum-poker/contracts";
import { describe, expect, it } from "vitest";
import { formatDuration } from "@/lib/format";
import { formatNumber, numericCardValue, summarizeVotes } from "@/lib/vote-summary";

function cards(...values: Array<string | null>): RevealedCard[] {
  return values.map((value, index) => ({ participantId: `p${index}`, value }));
}

describe("numericCardValue", () => {
  it("parses integers, decimals and fractions", () => {
    expect(numericCardValue("13")).toBe(13);
    expect(numericCardValue("0.5")).toBe(0.5);
    expect(numericCardValue("½")).toBe(0.5);
    expect(numericCardValue("¼")).toBe(0.25);
  });

  it("treats symbolic cards as non-numeric", () => {
    for (const value of ["?", "☕", "XL", "-1", "1e3", ""]) expect(numericCardValue(value)).toBeNull();
  });
});

describe("summarizeVotes", () => {
  it("computes min, max and an odd median over numeric cards only", () => {
    const summary = summarizeVotes(cards("8", "3", "?", "5", null), DEFAULT_DECK);
    expect(summary).toMatchObject({ totalCards: 5, votedCount: 4, emptyCount: 1, consensus: null });
    expect(summary.numeric).toEqual({ min: 3, max: 8, median: 5, count: 3 });
  });

  it("averages the two middle values for an even median", () => {
    expect(summarizeVotes(cards("2", "3", "5", "8"), DEFAULT_DECK).numeric?.median).toBe(4);
  });

  it("orders the distribution by deck position, with unknown values last", () => {
    const summary = summarizeVotes(cards("?", "13", "1", "13", "legacy"), DEFAULT_DECK);
    expect(summary.distribution).toEqual([
      { value: "1", count: 1 },
      { value: "13", count: 2 },
      { value: "?", count: 1 },
      { value: "legacy", count: 1 },
    ]);
  });

  it("returns no numeric statistics when only symbolic cards were played", () => {
    expect(summarizeVotes(cards("?", "☕"), DEFAULT_DECK).numeric).toBeNull();
  });

  it("reports consensus only when at least two participants agree", () => {
    expect(summarizeVotes(cards("5", "5", null), DEFAULT_DECK).consensus).toBe("5");
    expect(summarizeVotes(cards("5"), DEFAULT_DECK).consensus).toBeNull();
    expect(summarizeVotes(cards("5", "8"), DEFAULT_DECK).consensus).toBeNull();
    expect(summarizeVotes(cards(null, null), DEFAULT_DECK).consensus).toBeNull();
  });
});

describe("formatting", () => {
  it("rounds numbers to two decimals", () => {
    expect(formatNumber(4)).toBe("4");
    expect(formatNumber(2 / 3)).toBe("0.67");
  });

  it("formats retention durations", () => {
    expect(formatDuration(86_400_000)).toBe("24 hours");
    expect(formatDuration(3_600_000)).toBe("1 hour");
    expect(formatDuration(90 * 60_000)).toBe("90 minutes");
    expect(formatDuration(60_000)).toBe("1 minute");
    expect(formatDuration(5_000)).toBe("5 seconds");
  });
});
