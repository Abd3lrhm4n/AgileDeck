import { expect, it, vi } from "vitest";

it("builds and runs schemas without evaluating strings as code", async () => {
  // Zod skips its probe when the user agent contains "Cloudflare"; make sure that is not why this passes.
  vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0" });
  const evaluated = vi.fn();
  vi.stubGlobal(
    "Function",
    new Proxy(Function, {
      construct(_target, args) {
        evaluated(...args);
        throw new EvalError("Blocked by Content Security Policy");
      },
    }),
  );
  try {
    const { createRoomRequestSchema, parseServerEvent } = await import("../src/index");
    expect(createRoomRequestSchema.safeParse({ displayName: "Ada" }).success).toBe(true);
    expect(
      parseServerEvent(
        JSON.stringify({ version: 1, type: "command.ack", payload: { requestId: "r1", success: true } }),
      ).ok,
    ).toBe(true);
    expect(evaluated).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});
