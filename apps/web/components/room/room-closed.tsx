"use client";

import Link from "next/link";
import { Button } from "@/components/shared/button";
import { Panel } from "@/components/shared/panel";
import type { ClosedReason } from "@/types/room";

const CONTENT: Record<ClosedReason, { title: string; body: string }> = {
  left: { title: "You left the room", body: "Your seat and reconnect credential were removed. Join again with the same name to get your seat back." },
  replaced: {
    title: "Opened in another tab",
    body: "This room is now active in another tab or window. Only one connection per participant is kept.",
  },
  "room-unavailable": {
    title: "Room unavailable",
    body: "This room does not exist or has expired. Rooms are deleted automatically after nobody has been connected for a while.",
  },
  "room-full": { title: "Room is full", body: "This room has reached its participant limit. Try again later." },
  protocol: { title: "Update required", body: "This page is out of date. Reload to get the latest version." },
};

export function RoomClosed({
  reason,
  onReconnect,
  onJoinAgain,
}: {
  reason: ClosedReason;
  onReconnect: () => void;
  onJoinAgain: () => void;
}) {
  const content = CONTENT[reason];
  return (
    <main className="mx-auto max-w-md px-4 py-10">
      <Panel title={content.title}>
        <p role="alert" className="text-sm text-slate-600">
          {content.body}
        </p>
        <div className="mt-5 flex flex-wrap gap-2">
          {reason === "replaced" ? <Button onClick={onReconnect}>Use this tab instead</Button> : null}
          {reason === "left" || reason === "room-full" ? <Button onClick={onJoinAgain}>Join again</Button> : null}
          {reason === "protocol" ? <Button onClick={() => window.location.reload()}>Reload</Button> : null}
          <Link
            href="/"
            className="inline-flex items-center rounded-lg px-4 py-2 text-sm font-medium text-indigo-600 hover:bg-indigo-50"
          >
            {reason === "room-unavailable" ? "Create a new room" : "Back to home"}
          </Link>
        </div>
      </Panel>
    </main>
  );
}
