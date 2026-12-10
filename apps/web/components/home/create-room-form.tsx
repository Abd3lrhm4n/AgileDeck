"use client";

import { useRouter } from "next/navigation";
import { type FormEvent, useEffect, useId, useState } from "react";
import { DISPLAY_NAME_MAX_LENGTH, ROOM_PASSWORD_MAX_LENGTH, displayNameSchema } from "@scrum-poker/contracts";
import { Button } from "@/components/shared/button";
import { Notice } from "@/components/shared/notice";
import { TextField } from "@/components/shared/text-field";
import { DECK_PRESETS, DEFAULT_DECK_PRESET_ID, parseCustomDeck } from "@/lib/decks";
import { CreateRoomError, createRoom } from "@/lib/room-client";
import { roomPath } from "@/lib/room-link";
import { loadDisplayName, saveDisplayName, saveSession } from "@/lib/session-storage";

const CUSTOM_DECK_ID = "custom";

interface FormErrors {
  displayName?: string;
  deck?: string;
  password?: string;
  form?: string;
}

export function CreateRoomForm() {
  const router = useRouter();
  const deckLegendId = useId();
  const [displayName, setDisplayName] = useState("");
  const [deckId, setDeckId] = useState(DEFAULT_DECK_PRESET_ID);
  const [customDeck, setCustomDeck] = useState("1, 2, 3, 5, 8, ?");
  const [protect, setProtect] = useState(false);
  const [password, setPassword] = useState("");
  const [errors, setErrors] = useState<FormErrors>({});
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    setDisplayName((current) => current || loadDisplayName());
  }, []);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const nextErrors: FormErrors = {};

    const name = displayNameSchema.safeParse(displayName);
    if (!name.success) nextErrors.displayName = `Enter a name of 1–${DISPLAY_NAME_MAX_LENGTH} characters.`;

    let deckValues: string[] | undefined;
    if (deckId === CUSTOM_DECK_ID) {
      const parsed = parseCustomDeck(customDeck);
      if (parsed.ok) deckValues = parsed.values;
      else nextErrors.deck = parsed.message;
    } else if (deckId !== DEFAULT_DECK_PRESET_ID) {
      deckValues = [...(DECK_PRESETS.find((preset) => preset.id === deckId)?.values ?? [])];
    }

    if (protect && password.length === 0) nextErrors.password = "Enter a password, or turn off password protection.";

    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0 || !name.success) return;

    setSubmitting(true);
    try {
      const created = await createRoom({
        displayName: name.data,
        password: protect ? password : null,
        ...(deckValues ? { deckValues } : {}),
      });
      saveSession(created.roomCode, { participantId: created.participantId, reconnectToken: created.reconnectToken });
      saveDisplayName(name.data);
      router.push(roomPath(created.roomCode));
    } catch (error) {
      setErrors({ form: error instanceof CreateRoomError ? error.message : "Something went wrong. Please try again." });
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} noValidate className="space-y-5" aria-label="Create a room">
      <TextField
        label="Your display name"
        name="displayName"
        autoComplete="nickname"
        maxLength={64}
        value={displayName}
        onChange={(event) => setDisplayName(event.target.value)}
        error={errors.displayName}
        required
      />

      <fieldset aria-labelledby={deckLegendId}>
        <legend id={deckLegendId} className="text-sm font-medium text-slate-700">
          Card deck
        </legend>
        <div className="mt-2 grid gap-2 sm:grid-cols-2">
          {[...DECK_PRESETS, { id: CUSTOM_DECK_ID, label: "Custom", values: [] as readonly string[] }].map((preset) => (
            <label
              key={preset.id}
              className="flex cursor-pointer flex-col gap-1 rounded-lg p-3 ring-1 ring-slate-200 has-checked:bg-indigo-50 has-checked:ring-2 has-checked:ring-indigo-600"
            >
              <span className="flex items-center gap-2 text-sm font-medium">
                <input
                  type="radio"
                  name="deck"
                  value={preset.id}
                  checked={deckId === preset.id}
                  onChange={() => setDeckId(preset.id)}
                  className="accent-indigo-600"
                />
                {preset.label}
              </span>
              <span className="truncate text-xs text-slate-500">
                {preset.id === CUSTOM_DECK_ID ? "Your own comma-separated values" : preset.values.join("  ")}
              </span>
            </label>
          ))}
        </div>
        {deckId === CUSTOM_DECK_ID ? (
          <TextField
            className="mt-3"
            label="Custom card values"
            name="customDeck"
            hint="2–20 unique values separated by commas, each up to 8 characters."
            value={customDeck}
            onChange={(event) => setCustomDeck(event.target.value)}
            error={errors.deck}
          />
        ) : null}
      </fieldset>

      <div>
        <label className="flex items-center gap-2 text-sm font-medium text-slate-700">
          <input
            type="checkbox"
            checked={protect}
            onChange={(event) => setProtect(event.target.checked)}
            className="h-4 w-4 accent-indigo-600"
          />
          Require a password to join
        </label>
        {protect ? (
          <TextField
            className="mt-3"
            label="Room password"
            name="roomPassword"
            type="password"
            autoComplete="new-password"
            maxLength={ROOM_PASSWORD_MAX_LENGTH}
            hint="Share it separately from the room link. It cannot be recovered or changed later."
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            error={errors.password}
          />
        ) : null}
      </div>

      {errors.form ? (
        <Notice tone="error" role="alert">
          {errors.form}
        </Notice>
      ) : null}

      <Button type="submit" className="w-full" disabled={submitting}>
        {submitting ? "Creating room…" : "Create room"}
      </Button>
    </form>
  );
}
