import { describe, expect, it } from "vitest";
import { createAntigravityQuotaReader } from "./quota.js";

function processResult(stdout: string, exitCode = 0) {
  return {
    termination: { observed: { kind: "exit" as const, exitCode }, requestedBy: { kind: "none" as const } },
    stdout: new TextEncoder().encode(stdout),
    stderr: new Uint8Array(),
    stdoutTruncated: false,
    stderrTruncated: false,
  };
}

describe("W76 Antigravity quota reader credential concurrency cost contract", () => {
  it("reads accessToken, expiresAtMs, and providerEmail concurrently", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const values: Record<string, string> = {
      accessToken: "agy-access",
      expiresAtMs: String(Date.now() + 3_600_000),
      providerEmail: "user@example.com",
    };
    const reader = createAntigravityQuotaReader();
    const res = await reader({
      signal: new AbortController().signal,
      credentials: {
        async get(key: string) {
          inFlight += 1;
          if (inFlight > maxInFlight) maxInFlight = inFlight;
          await new Promise((r) => setTimeout(r, 20));
          inFlight -= 1;
          return values[key] ?? null;
        },
      },
      services: {
        exec: {
          async run(req: { args?: readonly string[] }) {
            if (req.args?.[0] === "--version") return processResult("1.9.0\n");
            return processResult(JSON.stringify({
              status: "SUCCESS",
              command: { name: "usage", data: { groups: [] } },
            }));
          },
        },
      },
    } as never);
    expect(res.limits).toEqual([]);
    expect(maxInFlight).toBe(3);
  });
});
