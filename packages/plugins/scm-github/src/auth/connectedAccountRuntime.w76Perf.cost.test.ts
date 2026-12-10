import { describe, expect, it } from "vitest";
import { githubConnectedAccountRuntime } from "./connectedAccountRuntime.js";

describe("W76 SCM-GitHub connected account credential read concurrency cost contract", () => {
  it("status() reads credentialKind and expiresAtMs concurrently", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const values: Record<string, string> = {
      token: "gho_test_token",
      credentialKind: "oauth",
      expiresAtMs: String(Date.now() + 3_600_000),
    };
    const res = await githubConnectedAccountRuntime.status({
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
        http: {
          async request() {
            return {
              status: 200,
              headers: { "content-type": "application/json", "x-oauth-scopes": "repo, read:user" },
              body: new TextEncoder().encode(JSON.stringify({ id: 42, login: "octocat", name: "Octo", email: "octo@example.com" })),
            };
          },
        },
      },
    } as never);
    expect(res.status).toBe("connected");
    expect(maxInFlight).toBe(2);
  });
});
