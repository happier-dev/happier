import { describe, expect, it } from "vitest";
import { openAiCodexConnectedAccountRuntime } from "./openAiCodexRuntime.js";

function createTrackedStore(initial: Record<string, string>, delayMs = 20) {
  const values = new Map(Object.entries(initial));
  let readInFlight = 0;
  let maxReadInFlight = 0;
  let writeInFlight = 0;
  let maxWriteInFlight = 0;
  return {
    values,
    get maxReadInFlight() { return maxReadInFlight; },
    get maxWriteInFlight() { return maxWriteInFlight; },
    store: {
      async get(key: string) {
        readInFlight += 1;
        if (readInFlight > maxReadInFlight) maxReadInFlight = readInFlight;
        await new Promise((r) => setTimeout(r, delayMs));
        readInFlight -= 1;
        return values.get(key) ?? null;
      },
      async set(key: string, value: string) {
        writeInFlight += 1;
        if (writeInFlight > maxWriteInFlight) maxWriteInFlight = writeInFlight;
        await new Promise((r) => setTimeout(r, delayMs));
        writeInFlight -= 1;
        values.set(key, value);
      },
      async delete(key: string) {
        values.delete(key);
      },
    },
  };
}

describe("W76 OpenAI Codex connected account credential concurrency cost contracts", () => {
  it("status() reads accessToken, expiresAtMs, and idToken concurrently", async () => {
    const tracked = createTrackedStore({
      accessToken: "codex-access",
      expiresAtMs: String(Date.now() + 3_600_000),
      idToken: "header.e30.sig",
    });
    const res = await openAiCodexConnectedAccountRuntime.status({
      credentials: tracked.store,
      signal: new AbortController().signal,
    } as never);
    expect(res.status).toBe("connected");
    expect(tracked.maxReadInFlight).toBe(3);
  });

  it("device.begin() writes deviceAuthId, userCode, and pollIntervalMs concurrently", async () => {
    const tracked = createTrackedStore({});
    const mode = openAiCodexConnectedAccountRuntime.authentication.modes.device;
    if (mode?.kind !== "oauthDeviceCode") throw new Error("expected oauthDeviceCode");
    const res = await mode.begin({
      attemptCredentials: tracked.store,
      signal: new AbortController().signal,
      services: {
        http: {
          async request() {
            return {
              status: 200,
              headers: { "content-type": "application/json" },
              body: new TextEncoder().encode(JSON.stringify({
                device_auth_id: "dev-1",
                user_code: "ABCD-EFGH",
                interval: 5,
              })),
            };
          },
        },
      },
    } as never);
    expect(res.status).toBe("awaitingDeviceAuthorization");
    expect(tracked.maxWriteInFlight).toBe(3);
  });

  it("device.poll() reads deviceAuthId, userCode, and pollIntervalMs concurrently", async () => {
    const tracked = createTrackedStore({
      deviceAuthId: "dev-1",
      deviceUserCode: "ABCD-EFGH",
      devicePollIntervalMs: "5000",
    });
    const mode = openAiCodexConnectedAccountRuntime.authentication.modes.device;
    if (mode?.kind !== "oauthDeviceCode") throw new Error("expected oauthDeviceCode");
    const res = await mode.poll({
      attemptCredentials: tracked.store,
      signal: new AbortController().signal,
      services: {
        http: {
          async request() {
            return {
              status: 403,
              headers: { "content-type": "application/json" },
              body: new TextEncoder().encode(JSON.stringify({ error: "authorization_pending" })),
            };
          },
        },
      },
    } as never);
    expect(res.status).toBe("pending");
    expect(tracked.maxReadInFlight).toBe(3);
  });

  it("quota() reads accessToken and providerAccountId concurrently", async () => {
    const tracked = createTrackedStore({
      accessToken: "codex-access",
      providerAccountId: "acct-1",
    });
    const res = await openAiCodexConnectedAccountRuntime.quota!({
      credentials: tracked.store,
      signal: new AbortController().signal,
      services: {
        http: {
          async request() {
            return {
              status: 200,
              headers: { "content-type": "application/json" },
              body: new TextEncoder().encode(JSON.stringify({ plan_type: "plus", rate_limit: {} })),
            };
          },
        },
      },
    } as never);
    expect(Array.isArray(res.limits)).toBe(true);
    expect(tracked.maxReadInFlight).toBe(2);
  });
});
