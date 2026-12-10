import { describe, expect, it } from "vitest";
import { createMcpSignInRuntime } from "./mcpSignInRuntime";

describe("W71 mcpSignInRuntime concurrency cost contract", () => {
  it("overlaps independent credential store reads in status()", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const store: Record<string, string> = {
      accessToken: "tok-1",
      expiresAtMs: String(Date.now() + 60_000),
    };
    const runtime = createMcpSignInRuntime();
    const result = await runtime.status({
      signal: new AbortController().signal,
      configuration: { values: {}, getSecret: async () => null },
      credentials: {
        get: async (key: string) => {
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          await new Promise<void>((r) => setTimeout(r, 25));
          inFlight -= 1;
          return store[key] ?? null;
        },
      },
    } as unknown as Parameters<typeof runtime.status>[0]);
    expect(result).toEqual({ status: "connected" });
    expect(maxInFlight).toBeGreaterThan(1);
  });
});
