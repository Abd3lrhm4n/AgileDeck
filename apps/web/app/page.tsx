import { CreateRoomForm } from "@/components/home/create-room-form";
import { JoinRoomForm } from "@/components/home/join-room-form";
import { Panel } from "@/components/shared/panel";

export default function HomePage() {
  return (
    <main className="mx-auto max-w-6xl px-4 py-10">
      <div className="max-w-2xl">
        <h1 className="text-3xl font-bold tracking-tight text-slate-900 sm:text-4xl">Estimate together, in real time.</h1>
        <p className="mt-3 text-slate-600">
          Create a room, share the link, and vote with hidden cards until everyone is ready to reveal. No sign-up and
          no tracking: rooms are deleted automatically after nobody has been connected for a while.
        </p>
      </div>

      <div className="mt-8 grid gap-6 lg:grid-cols-[3fr_2fr]">
        <Panel title="Create a room">
          <CreateRoomForm />
        </Panel>
        <div className="space-y-6">
          <Panel title="Join a room">
            <JoinRoomForm />
          </Panel>
          <Panel title="How it works">
            <ol className="list-decimal space-y-2 pl-5 text-sm text-slate-600">
              <li>Create a room and share its link with your team.</li>
              <li>Anyone in the room can start a round, optionally with a story title.</li>
              <li>Everyone picks a card. Others only see that you have voted.</li>
              <li>Reveal the cards to see every vote with the distribution, min, max and median.</li>
            </ol>
            <p className="mt-4 text-xs text-slate-500">
              The room link is the key to the room: anyone who has it can join unless the room has a password.
            </p>
          </Panel>
        </div>
      </div>
    </main>
  );
}
