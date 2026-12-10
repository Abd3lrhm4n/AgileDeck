import Link from "next/link";
import { Panel } from "@/components/shared/panel";

export default function NotFound() {
  return (
    <main className="mx-auto max-w-md px-4 py-10">
      <Panel title="Page not found">
        <p className="text-sm text-slate-600">This page does not exist.</p>
        <Link href="/" className="mt-4 inline-block text-sm font-medium text-indigo-600 hover:underline">
          Back to home
        </Link>
      </Panel>
    </main>
  );
}
