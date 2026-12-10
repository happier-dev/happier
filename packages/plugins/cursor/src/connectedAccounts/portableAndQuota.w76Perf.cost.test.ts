import { describe, expect, it } from "vitest";
import { cursorPortableAccountRuntime } from "./portableRuntime.js";
import { readCursorQuota } from "./quota.js";

function createDelayedCredentials(values: Record<string, string>, delayMs = 20) {
  let inFlight = 0;
  let maxInFlight = 0;
  return {
    get maxInFlight() { return maxInFlight; },
    store: {
      async get(key: string) {
        inFlight += 1;
        if (inFlight > maxInFlight) maxInFlight = inFlight;
        await new Promise((r) => setTimeout(r, delayMs));
        inFlight -= 1;
        return values[key] ?? null;
      },
    },
  };
}

describe("W76 Cursor connected account & quota credential concurrency cost contracts", () => {
  it("readCursorQuota reads credentialKind and accessToken concurrently", async () => {
    const creds = createDelayedCredentials({ credentialKind: "oauth", accessToken: "cursor-tok" });
    const quota = await readCursorQuota({
      credentials: creds.store,
      signal: new AbortController().signal,
      invokedAtMs: Date.now(),
      services: {
        http: {
          async request() {
            return {
              status: 200,
              headers: { "content-type": "application/json" },
              body: new TextEncoder().encode(JSON.stringify({ enabled: true, planUsage: { totalSpend: 100, limit: 1000 } })),
            };
          },
        },
      },
    } as never);
    expect(quota.limits.length).toBeGreaterThanOrEqual(0);
    expect(creds.maxInFlight).toBe(2);
  });

  it("testConnection reads credentialKind and token concurrently", async () => {
    const creds = createDelayedCredentials({ credentialKind: "oauth", accessToken: "cursor-tok" });
    const res = await cursorPortableAccountRuntime.testConnection!({
      credentials: creds.store,
      signal: new AbortController().signal,
      services: {
        http: {
          async request() {
            return { status: 200, headers: {}, body: new Uint8Array() };
          },
        },
      },
    } as never);
    expect(res.status).toBe("ok");
    expect(creds.maxInFlight).toBeGreaterThanOrEqual(2);
  });
});
