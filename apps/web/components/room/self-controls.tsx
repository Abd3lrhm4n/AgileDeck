"use client";

import { type FormEvent, useState } from "react";
import { DISPLAY_NAME_MAX_LENGTH, displayNameSchema } from "@scrum-poker/contracts";
import { Button } from "@/components/shared/button";
import { saveDisplayName } from "@/lib/session-storage";

export function SelfControls({
  displayName,
  disabled,
  onRename,
  onLeave,
}: {
  displayName: string;
  disabled: boolean;
  onRename: (displayName: string) => void;
  onLeave: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(displayName);
  const [error, setError] = useState<string | null>(null);
  const [confirmingLeave, setConfirmingLeave] = useState(false);

  function handleRename(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsed = displayNameSchema.safeParse(draft);
    if (!parsed.success) {
      setError(`Use 1–${DISPLAY_NAME_MAX_LENGTH} characters.`);
      return;
    }
    if (parsed.data !== displayName) {
      onRename(parsed.data);
      saveDisplayName(parsed.data);
    }
    setError(null);
    setEditing(false);
  }

  if (editing) {
    return (
      <form onSubmit={handleRename} className="flex flex-wrap items-start gap-2" aria-label="Rename">
        <div>
          <label htmlFor="rename-input" className="sr-only">
            New display name
          </label>
          <input
            id="rename-input"
            autoFocus
            maxLength={64}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            aria-invalid={error ? true : undefined}
            className="w-44 rounded-lg border-0 px-3 py-1.5 text-sm ring-1 ring-inset ring-slate-300 focus:ring-2 focus:ring-indigo-600"
          />
          {error ? <p className="mt-1 text-xs text-rose-600">{error}</p> : null}
        </div>
        <Button type="submit" size="sm" disabled={disabled}>
          Save
        </Button>
        <Button variant="ghost" size="sm" onClick={() => setEditing(false)}>
          Cancel
        </Button>
      </form>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-sm text-slate-600">
        You are <strong className="font-semibold text-slate-900">{displayName}</strong>
      </span>
      <Button
        variant="ghost"
        size="sm"
        disabled={disabled}
        onClick={() => {
          setDraft(displayName);
          setEditing(true);
        }}
      >
        Rename
      </Button>
      {confirmingLeave ? (
        <>
          <Button variant="danger" size="sm" disabled={disabled} onClick={onLeave}>
            Confirm leave
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setConfirmingLeave(false)}>
            Stay
          </Button>
        </>
      ) : (
        <Button variant="secondary" size="sm" disabled={disabled} onClick={() => setConfirmingLeave(true)}>
          Leave room
        </Button>
      )}
    </div>
  );
}
