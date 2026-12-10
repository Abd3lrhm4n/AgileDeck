"use client";

import { type FormEvent, useState } from "react";
import { ROUND_TITLE_MAX_LENGTH, type RoundView, roundTitleSchema } from "@scrum-poker/contracts";
import { Button } from "@/components/shared/button";
import { TextField } from "@/components/shared/text-field";

export function RoundControls({
  round,
  disabled,
  busy,
  onStart,
  onReveal,
  onCancel,
}: {
  round: RoundView | null;
  disabled: boolean;
  busy: { start: boolean; reveal: boolean; cancel: boolean };
  onStart: (title: string | null) => void;
  onReveal: () => void;
  onCancel: () => void;
}) {
  const [title, setTitle] = useState("");
  const [error, setError] = useState<string | null>(null);

  if (round?.status === "voting") {
    return (
      <div className="flex flex-wrap gap-2">
        <Button onClick={onReveal} disabled={disabled || busy.reveal}>
          Reveal cards
        </Button>
        <Button variant="secondary" onClick={onCancel} disabled={disabled || busy.cancel}>
          Cancel round
        </Button>
      </div>
    );
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsed = roundTitleSchema.safeParse(title);
    if (!parsed.success) {
      setError(`Use at most ${ROUND_TITLE_MAX_LENGTH} characters.`);
      return;
    }
    setError(null);
    onStart(parsed.data);
    setTitle("");
  }

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-3 sm:flex-row sm:items-end" aria-label="Start a round">
      <TextField
        className="flex-1"
        label="Story or topic (optional)"
        name="roundTitle"
        autoComplete="off"
        maxLength={ROUND_TITLE_MAX_LENGTH * 2}
        value={title}
        onChange={(event) => setTitle(event.target.value)}
        error={error}
        disabled={disabled}
      />
      <Button type="submit" disabled={disabled || busy.start} className="sm:mb-px">
        {round ? "Start next round" : "Start round"}
      </Button>
    </form>
  );
}
