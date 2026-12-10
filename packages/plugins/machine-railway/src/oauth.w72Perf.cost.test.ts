import { describe, expect, it } from "vitest";
import type { ConnectedAccountCredentialStore, ConnectedAccountReadContext } from "@happier-dev/plugin-sdk/connected-accounts";
import type { HttpRequest } from "@happier-dev/plugin-sdk/http";
import { railwayOAuthStatus } from "./oauth.js";

const enc = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

describe("machine-railway OAuth status IPC concurrency cost contract", () => {
  it("overlaps expiresAtMs and token credential reads in railwayOAuthStatus()", async () => {
    const values = new Map(Object.entries({
      token: "tok_1",
      expiresAtMs: String(Date.now() + 3_600_000),
    }));
    let inFlight = 0;
    let maxInFlight = 0;
    const store: ConnectedAccountCredentialStore = {
      async get(key) {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        try {
          await new Promise((resolve) => setTimeout(resolve, 15));
          return values.get(key) ?? null;
        } finally {
          inFlight -= 1;
        }
      },
      async set(key, value) { values.set(key, value); },
      async delete(key) { values.delete(key); },
    };
    const ctx = {
      signal: new AbortController().signal,
      configuration: { target: { modeId: "oauth" }, values: { workspaceId: "ws_1" } },
      credentials: store,
      services: {
        http: {
          async request(req: HttpRequest) {
            return { status: 200, finalUrl: req.url, headers: {}, body: enc({ sub: "sub_1", name: "User 1", email: "u@example.com" }) };
          },
        },
      },
    } as unknown as ConnectedAccountReadContext;

    const result = await railwayOAuthStatus(ctx);
    expect(result.status).toBe("connected");
    expect(maxInFlight).toBeGreaterThanOrEqual(2);
  });
});
