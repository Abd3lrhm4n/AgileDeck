"use client";

import Link from "next/link";
import { type FormEvent, useEffect, useState } from "react";
import { DISPLAY_NAME_MAX_LENGTH, ROOM_PASSWORD_MAX_LENGTH, displayNameSchema } from "@scrum-poker/contracts";
import { Button } from "@/components/shared/button";
import { Notice } from "@/components/shared/notice";
import { Panel } from "@/components/shared/panel";
import { TextField } from "@/components/shared/text-field";
import { loadDisplayName, saveDisplayName } from "@/lib/session-storage";

export function JoinPanel({
  roomCode,
  passwordRequired,
  joinError,
  busy,
  onJoin,
}: {
  roomCode: string;
  passwordRequired: boolean;
  joinError: string | null;
  busy: boolean;
  onJoin: (displayName: string, password: string | null) => void;
}) {
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [nameError, setNameError] = useState<string | null>(null);

  useEffect(() => {
    setDisplayName((current) => current || loadDisplayName());
  }, []);

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = displayNameSchema.safeParse(displayName);
    if (!name.success) {
      setNameError(`Enter a name of 1–${DISPLAY_NAME_MAX_LENGTH} characters.`);
      return;
    }
    setNameError(null);
    saveDisplayName(name.data);
    onJoin(name.data, passwordRequired ? password : null);
  }

  return (
    <main className="mx-auto max-w-md px-4 py-10">
      <Panel title="Join room">
        <p className="mb-4 text-sm text-slate-600">
          Room <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-slate-900">{roomCode}</code>
        </p>
        <form onSubmit={handleSubmit} noValidate className="space-y-4" aria-label="Join room">
          <TextField
            label="Your display name"
            name="displayName"
            autoComplete="nickname"
            maxLength={64}
            value={displayName}
            onChange={(event) => setDisplayName(event.target.value)}
            error={nameError}
            disabled={busy}
            required
          />
          {passwordRequired ? (
            <TextField
              label="Room password"
              name="roomPassword"
              type="password"
              autoComplete="current-password"
              maxLength={ROOM_PASSWORD_MAX_LENGTH}
              hint="This room requires a password."
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              disabled={busy}
              autoFocus
            />
          ) : null}
          {joinError ? (
            <Notice tone="error" role="alert">
              {joinError}
            </Notice>
          ) : null}
          <Button type="submit" className="w-full" disabled={busy}>
            {busy ? "Joining…" : "Join room"}
          </Button>
        </form>
      </Panel>
      <p className="mt-4 text-center text-sm">
        <Link href="/" className="text-indigo-600 hover:underline">
          Create a new room instead
        </Link>
      </p>
    </main>
  );
}
