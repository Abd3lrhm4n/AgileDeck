import type { Env } from "../env";

export function parseAllowedOrigins(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);
}

export function isOriginAllowed(origin: string, env: Pick<Env, "ALLOWED_ORIGINS">): boolean {
  const allowed = parseAllowedOrigins(env.ALLOWED_ORIGINS);
  return allowed.includes("*") || allowed.includes(origin);
}

/** CORS headers for an allowed browser origin; empty when the request has no or a disallowed Origin. */
export function corsHeaders(request: Request, env: Pick<Env, "ALLOWED_ORIGINS">): Record<string, string> {
  const origin = request.headers.get("Origin");
  if (!origin || !isOriginAllowed(origin, env)) return {};
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "600",
    Vary: "Origin",
  };
}

export function handlePreflight(request: Request, env: Pick<Env, "ALLOWED_ORIGINS">): Response {
  const headers = corsHeaders(request, env);
  if (!headers["Access-Control-Allow-Origin"]) return new Response(null, { status: 403 });
  return new Response(null, { status: 204, headers });
}
