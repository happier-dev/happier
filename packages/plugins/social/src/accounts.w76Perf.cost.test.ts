import { describe, expect, it } from "vitest";
import { connectedAccounts } from "./accounts.js";

describe("W76 Social connected account OAuth begin concurrency cost contract", () => {
  it("oauth.begin writes oauthClientId and oauthClientSecret concurrently", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const mode = connectedAccounts.linkedin.runtime.authentication.modes.oauth;
    if (mode?.kind !== "oauthAuthorizationCode") throw new Error("expected oauthAuthorizationCode");
    const res = await mode.begin(
      { callbackUrl: "https://example.com/cb", state: "st-1", pkce: { challenge: "cc-1", method: "S256" } },
      {
        signal: new AbortController().signal,
        configuration: {
          values: { clientId: "cid-1" },
          async getSecret(name: string) { return name === "clientSecret" ? "csec-1" : null; },
        },
        services: { http: { async request() { throw new Error("unused"); } } },
        attemptCredentials: {
          async set() {
            inFlight += 1;
            if (inFlight > maxInFlight) maxInFlight = inFlight;
            await new Promise((r) => setTimeout(r, 20));
            inFlight -= 1;
          },
        },
      } as never,
    );
    expect(res.status).toBe("awaitingOAuthRedirect");
    expect(maxInFlight).toBe(2);
  });
});
