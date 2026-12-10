import { describe, expect, it } from "vitest";
import { museConnectedAccountRuntime } from "./museAccountRuntime.js";

describe("W76 Muse connected account device flow concurrency cost contracts", () => {
  it("device.begin writes deviceCode and devicePollIntervalMs concurrently", async () => {
    let writeInFlight = 0;
    let maxWriteInFlight = 0;
    const mode = museConnectedAccountRuntime.authentication.modes.device;
    if (mode?.kind !== "oauthDeviceCode") throw new Error("expected oauthDeviceCode");
    const res = await mode.begin({
      signal: new AbortController().signal,
      attemptCredentials: {
        async set() {
          writeInFlight += 1;
          if (writeInFlight > maxWriteInFlight) maxWriteInFlight = writeInFlight;
          await new Promise((r) => setTimeout(r, 20));
          writeInFlight -= 1;
        },
      },
      services: {
        http: {
          async request() {
            return {
              status: 200,
              headers: { "content-type": "application/json" },
              body: new TextEncoder().encode(JSON.stringify({
                device_code: "dev-code",
                user_code: "USER-CODE",
                verification_uri: "https://auth.meta.com/device",
                expires_in: 600,
                interval: 5,
              })),
            };
          },
        },
      },
    } as never);
    expect(res.status).toBe("awaitingDeviceAuthorization");
    expect(maxWriteInFlight).toBe(2);
  });

  it("device.poll reads credentialMode, mintStarted, deviceCode, and devicePollIntervalMs concurrently", async () => {
    let readInFlight = 0;
    let maxReadInFlight = 0;
    const values: Record<string, string> = {
      deviceCode: "dev-code",
      devicePollIntervalMs: "5000",
    };
    const mode = museConnectedAccountRuntime.authentication.modes.device;
    if (mode?.kind !== "oauthDeviceCode") throw new Error("expected oauthDeviceCode");
    const res = await mode.poll({
      signal: new AbortController().signal,
      attemptCredentials: {
        async get(key: string) {
          readInFlight += 1;
          if (readInFlight > maxReadInFlight) maxReadInFlight = readInFlight;
          await new Promise((r) => setTimeout(r, 20));
          readInFlight -= 1;
          return values[key] ?? null;
        },
        async set() {},
      },
      services: {
        http: {
          async request() {
            return {
              status: 400,
              headers: { "content-type": "application/json" },
              body: new TextEncoder().encode(JSON.stringify({ error: "authorization_pending" })),
            };
          },
        },
      },
    } as never);
    expect(res.status).toBe("pending");
    expect(maxReadInFlight).toBe(4);
  });
});
