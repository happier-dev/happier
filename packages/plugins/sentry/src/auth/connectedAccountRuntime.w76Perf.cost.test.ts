import { describe, expect, it } from "vitest";
import { sentryConnectedAccountRuntime } from "./connectedAccountRuntime.js";

describe("W76 Sentry connected account credential write concurrency cost contract", () => {
  it("complete() writes token and confirmed-origin concurrently", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const mode = sentryConnectedAccountRuntime.authentication.modes["auth-token"];
    if (mode?.kind !== "manual") throw new Error("expected manual mode");
    const res = await mode.complete(
      { fields: { token: "sntrys_valid_test_token" } },
      {
        signal: new AbortController().signal,
        configuration: { target: { modeId: "auth-token" }, values: { region: "us" } },
        attemptCredentials: {
          async set() {
            inFlight += 1;
            if (inFlight > maxInFlight) maxInFlight = inFlight;
            await new Promise((r) => setTimeout(r, 20));
            inFlight -= 1;
          },
        },
        services: {
          http: {
            async request() {
              return {
                status: 200,
                headers: { "content-type": "application/json" },
                body: new TextEncoder().encode(JSON.stringify([{ id: "1", slug: "acme", name: "Acme" }])),
              };
            },
          },
        },
      } as never,
    );
    expect(res.status).toBe("connected");
    expect(maxInFlight).toBe(2);
  });
});
