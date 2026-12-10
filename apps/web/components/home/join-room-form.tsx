"use client";

import { useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";
import { Button } from "@/components/shared/button";
import { TextField } from "@/components/shared/text-field";
import { extractRoomCode, roomPath } from "@/lib/room-link";

export function JoinRoomForm() {
  const router = useRouter();
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const roomCode = extractRoomCode(value);
    if (!roomCode) {
      setError("Enter a 10-character room code or a room link. Codes are case-sensitive.");
      return;
    }
    setError(null);
    router.push(roomPath(roomCode));
  }

  return (
    <form onSubmit={handleSubmit} noValidate className="space-y-4" aria-label="Join a room">
      <TextField
        label="Room code or link"
        name="roomCode"
        placeholder="e.g. 7K2m9_Qx4P"
        autoComplete="off"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        value={value}
        onChange={(event) => setValue(event.target.value)}
        error={error}
        className="font-mono"
      />
      <Button type="submit" variant="secondary" className="w-full">
        Join room
      </Button>
    </form>
  );
}
