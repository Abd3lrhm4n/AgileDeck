"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/shared/button";
import { roomShareUrl } from "@/lib/room-link";

/** Shows the room link and code. The link is the room's access key, so it is only copied on request. */
export function ShareRoom({ roomCode, passwordRequired }: { roomCode: string; passwordRequired: boolean }) {
  const [shareUrl, setShareUrl] = useState("");
  const [copied, setCopied] = useState<"link" | "code" | null>(null);

  useEffect(() => {
    setShareUrl(roomShareUrl(window.location.origin, roomCode));
  }, [roomCode]);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(null), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  async function copy(text: string, kind: "link" | "code") {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(kind);
    } catch {
      // Clipboard access can be denied; the link stays selectable in the field below.
    }
  }

  return (
    <div className="space-y-3">
      <label className="block text-sm font-medium text-slate-700" htmlFor="room-share-url">
        Invite link
      </label>
      <div className="flex gap-2">
        <input
          id="room-share-url"
          readOnly
          value={shareUrl}
          onFocus={(event) => event.currentTarget.select()}
          className="min-w-0 flex-1 rounded-lg border-0 bg-slate-50 px-3 py-2 font-mono text-xs text-slate-700 ring-1 ring-inset ring-slate-200"
        />
        <Button variant="secondary" size="sm" onClick={() => copy(shareUrl, "link")} disabled={!shareUrl}>
          {copied === "link" ? "Copied!" : "Copy link"}
        </Button>
      </div>
      <p className="flex flex-wrap items-center gap-2 text-sm text-slate-600">
        Code
        <code data-testid="room-code" className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-slate-900">
          {roomCode}
        </code>
        <Button variant="ghost" size="sm" onClick={() => copy(roomCode, "code")}>
          {copied === "code" ? "Copied!" : "Copy code"}
        </Button>
      </p>
      <p className="text-xs text-slate-500">
        Anyone with this link can join{passwordRequired ? " if they also know the room password" : ""}. Share it only
        with your team.
      </p>
    </div>
  );
}
