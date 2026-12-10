import Link from "next/link";

export function SiteHeader() {
  return (
    <header className="border-b border-slate-200 bg-white">
      <div className="mx-auto flex h-14 max-w-6xl items-center justify-between px-4">
        <Link href="/" className="flex items-center gap-2 font-semibold text-slate-900">
          <span aria-hidden className="grid h-7 w-6 place-items-center rounded-md bg-indigo-600 text-xs font-bold text-white">
            SP
          </span>
          Scrum Poker
        </Link>
        <p className="hidden text-sm text-slate-500 sm:block">Anonymous · No accounts · No tracking</p>
      </div>
    </header>
  );
}
