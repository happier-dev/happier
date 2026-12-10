import { describe, expect, it } from "vitest";
import { boatOAuthStatus } from "./oauth.js";

describe("machine-boat OAuth W71 credential IPC concurrency cost contract", () => {
  it("overlaps independent credential.get reads in boatOAuthStatus()", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const values: Record<string, string> = {
      expiresAtMs: String(Date.now() + 60_000),
      scope: "sandboxes:write",
      requiredScopes: "sandboxes:write",
    };
    const res = await boatOAuthStatus({
      signal: new AbortController().signal,
      credentials: {
        get: async (key: string) => {
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          await new Promise<void>((r) => setTimeout(r, 20));
          inFlight -= 1;
          return values[key] ?? null;
        },
      },
    } as Parameters<typeof boatOAuthStatus>[0]);
    expect(res.status).toBe("connected");
    expect(maxInFlight).toBeGreaterThan(1);
  });
});
