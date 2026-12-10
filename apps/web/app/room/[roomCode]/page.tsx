import type { Metadata } from "next";
import Link from "next/link";
import { isValidRoomCode } from "@scrum-poker/contracts";
import { RoomScreen } from "@/components/room/room-screen";
import { Panel } from "@/components/shared/panel";

export const metadata: Metadata = {
  // Never put the room code in the title: titles end up in history, bookmarks and screenshots.
  title: "Room",
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

export default async function RoomPage({ params }: { params: Promise<{ roomCode: string }> }) {
  const { roomCode } = await params;

  if (!isValidRoomCode(roomCode)) {
    return (
      <main className="mx-auto max-w-md px-4 py-10">
        <Panel title="Invalid room link">
          <p role="alert" className="text-sm text-slate-600">
            Room codes are exactly 10 characters (letters, digits, “-” and “_”) and are case-sensitive. Check the link
            you were given.
          </p>
          <Link href="/" className="mt-4 inline-block text-sm font-medium text-indigo-600 hover:underline">
            Back to home
          </Link>
        </Panel>
      </main>
    );
  }

  return <RoomScreen key={roomCode} roomCode={roomCode} />;
}
