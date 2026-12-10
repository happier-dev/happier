import { describe, expect, it } from "vitest";
import { boatOAuthMode, refreshBoatOAuth } from "./oauth.js";

function createDelayedStore(initial: Record<string, string>, delayMs = 20) {
  const values = new Map(Object.entries(initial));
  let setInFlight = 0;
  let maxSetInFlight = 0;
  return {
    values,
    stats: () => ({ maxSetInFlight }),
    store: {
      async get(key: string) {
        return values.get(key) ?? null;
      },
      async set(key: string, value: string) {
        setInFlight += 1;
        if (setInFlight > maxSetInFlight) maxSetInFlight = setInFlight;
        await new Promise((r) => setTimeout(r, delayMs));
        values.set(key, value);
        setInFlight -= 1;
      },
      async delete(key: string) {
        values.delete(key);
      },
    },
  };
}

describe("machine-boat OAuth exchange IPC concurrency", () => {
  it("overlaps all 4 credential writes during complete() and refresh()", async () => {
    const completeStore = createDelayedStore({
      oauthClientId: "client-1",
      requiredScopes: "sandboxes:write",
    });
    const tokenReply = (refreshToken: string, url: string) => ({
      finalUrl: url,
      status: 200,
      headers: { "content-type": "application/json" },
      body: new TextEncoder().encode(JSON.stringify({
        token_type: "Bearer",
        access_token: "acc-1",
        refresh_token: refreshToken,
        expires_in: 3600,
        scope: "sandboxes:write",
      })),
    });

    const completed = await boatOAuthMode.complete(
      { code: "code-1", state: "state-1", redirectUri: "https://example.test/cb", pkceVerifier: "ver-1" } as never,
      {
        signal: new AbortController().signal,
        attemptCredentials: completeStore.store,
        services: { http: { request: async (req: { url: string }) => tokenReply("ref-1", req.url) } },
      } as never,
    );
    expect(completed.status).toBe("connected");
    expect(completeStore.values.get("token")).toBe("acc-1");
    expect(completeStore.values.get("refreshToken")).toBe("ref-1");
    expect(completeStore.values.get("scope")).toBe("sandboxes:write");
    expect(completeStore.stats().maxSetInFlight).toBeGreaterThanOrEqual(4);

    const refreshRead = createDelayedStore({
      oauthClientId: "client-1",
      refreshToken: "ref-1",
      scope: "sandboxes:write",
      requiredScopes: "sandboxes:write",
    });
    const refreshStage = createDelayedStore({});
    const refreshed = await refreshBoatOAuth({
      signal: new AbortController().signal,
      credentials: refreshRead.store,
      stagedCredentials: refreshStage.store,
      services: { http: { request: async (req: { url: string }) => tokenReply("ref-2", req.url) } },
    } as never);
    expect(refreshed.status).toBe("connected");
    expect(refreshStage.values.get("refreshToken")).toBe("ref-2");
    expect(refreshStage.stats().maxSetInFlight).toBeGreaterThanOrEqual(4);
  });
});
