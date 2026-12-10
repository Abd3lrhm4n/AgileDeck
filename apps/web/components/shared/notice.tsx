import type { ReactNode } from "react";

type Tone = "info" | "warning" | "error" | "success";

const TONES: Record<Tone, string> = {
  info: "bg-sky-50 text-sky-900 ring-sky-200",
  warning: "bg-amber-50 text-amber-900 ring-amber-200",
  error: "bg-rose-50 text-rose-900 ring-rose-200",
  success: "bg-emerald-50 text-emerald-900 ring-emerald-200",
};

export function Notice({
  tone = "info",
  children,
  className = "",
  role,
}: {
  tone?: Tone;
  children: ReactNode;
  className?: string;
  role?: "alert" | "status";
}) {
  return (
    <div role={role} className={`rounded-lg px-3 py-2 text-sm ring-1 ring-inset ${TONES[tone]} ${className}`}>
      {children}
    </div>
  );
}
