import type { NextConfig } from "next";

const isDevelopment = process.env.NODE_ENV !== "production";
const realtimeUrl = process.env.NEXT_PUBLIC_REALTIME_URL ?? "http://localhost:8787";

/** HTTP and WebSocket origins of the Realtime Worker, which are the only cross-origin connections allowed. */
function realtimeConnectSources(url: string): string[] {
  const parsed = new URL(url);
  const socketProtocol = parsed.protocol === "https:" ? "wss:" : "ws:";
  return [parsed.origin, `${socketProtocol}//${parsed.host}`];
}

const contentSecurityPolicy = [
  "default-src 'self'",
  // Next.js inlines bootstrap scripts; development additionally needs eval for React debugging and HMR.
  `script-src 'self' 'unsafe-inline'${isDevelopment ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  `connect-src 'self' ${realtimeConnectSources(realtimeUrl).join(" ")}${isDevelopment ? " ws://localhost:* ws://127.0.0.1:*" : ""}`,
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const nextConfig: NextConfig = {
  poweredByHeader: false,
  reactStrictMode: true,
  transpilePackages: ["@scrum-poker/contracts"],
  // Do not let `next dev` write AI-agent instruction files into the repository.
  agentRules: false,
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          // Room URLs contain the room access key; never leak them through the Referer header.
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "Content-Security-Policy", value: contentSecurityPolicy },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), interest-cohort=()" },
        ],
      },
      {
        source: "/room/:roomCode",
        headers: [
          { key: "Cache-Control", value: "private, no-store" },
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
        ],
      },
    ];
  },
};

export default nextConfig;
