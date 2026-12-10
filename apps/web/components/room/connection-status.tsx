import type { ConnectionStatus } from "@/types/room";

const LABELS: Partial<Record<ConnectionStatus, { text: string; dot: string }>> = {
  connected: { text: "Connected", dot: "bg-emerald-500" },
  connecting: { text: "Connecting…", dot: "bg-amber-400" },
  reconnecting: { text: "Reconnecting…", dot: "bg-amber-400 animate-pulse" },
};

export function ConnectionBadge({ status }: { status: ConnectionStatus }) {
  const label = LABELS[status] ?? { text: "Disconnected", dot: "bg-slate-400" };
  return (
    <span
      data-testid="connection-status"
      className="inline-flex items-center gap-1.5 rounded-full bg-white px-2.5 py-1 text-xs font-medium text-slate-700 ring-1 ring-slate-200"
    >
      <span aria-hidden className={`h-2 w-2 rounded-full ${label.dot}`} />
      {label.text}
    </span>
  );
}
