import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { SiteHeader } from "@/components/shared/site-header";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "Scrum Poker", template: "%s · Scrum Poker" },
  description: "Anonymous, real-time planning poker. No accounts, no tracking.",
  applicationName: "Scrum Poker",
  // Room URLs contain the room access key; never send them to other sites.
  referrer: "no-referrer",
};

export const viewport: Viewport = {
  themeColor: "#4f46e5",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-dvh bg-slate-50 font-sans text-slate-900 antialiased">
        <SiteHeader />
        {children}
      </body>
    </html>
  );
}
