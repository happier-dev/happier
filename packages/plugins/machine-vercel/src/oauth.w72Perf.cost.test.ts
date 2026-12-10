import { describe, expect, it } from "vitest";
import type {
  ConnectedAccountAuthenticationContext,
  ConnectedAccountCredentialStore,
  ConnectedAccountMutationContext,
  ConnectedAccountReadContext,
} from "@happier-dev/plugin-sdk/connected-accounts";
import type { HttpRequest } from "@happier-dev/plugin-sdk/http";
import { refreshVercelOAuth, revokeVercelOAuth, vercelOAuthMode, vercelOAuthStatus } from "./oauth.js";

const enc = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
const waitTick = () => new Promise((resolve) => setTimeout(resolve, 15));

function createTrackedStore(initial: Record<string, string>) {
  const values = new Map(Object.entries(initial));
  let getInFlight = 0;
  let maxGetInFlight = 0;
  let writeInFlight = 0;
  let maxWriteInFlight = 0;
  const store: ConnectedAccountCredentialStore = {
    async get(key) {
      getInFlight += 1;
      maxGetInFlight = Math.max(maxGetInFlight, getInFlight);
      try {
        await waitTick();
        return values.get(key) ?? null;
      } finally {
        getInFlight -= 1;
      }
    },
    async set(key, value) {
      writeInFlight += 1;
      maxWriteInFlight = Math.max(maxWriteInFlight, writeInFlight);
      try {
        await waitTick();
        values.set(key, value);
      } finally {
        writeInFlight -= 1;
      }
    },
    async delete(key) {
      writeInFlight += 1;
      maxWriteInFlight = Math.max(maxWriteInFlight, writeInFlight);
      try {
        await waitTick();
        values.delete(key);
      } finally {
        writeInFlight -= 1;
      }
    },
  };
  return {
    store,
    values,
    get maxGetInFlight() { return maxGetInFlight; },
    get maxWriteInFlight() { return maxWriteInFlight; },
  };
}

describe("machine-vercel OAuth IPC & HTTP concurrency cost contracts", () => {
  it("overlaps identify/probe HTTP calls and staged credential writes during complete()", async () => {
    let httpInFlight = 0;
    let maxHttpInFlight = 0;
    const attempt = createTrackedStore({ oauthClientId: "cid_1" });
    const ctx = {
      signal: new AbortController().signal,
      attempt: { kind: "connect" },
      configuration: { target: { modeId: "oauth" }, values: { teamId: "team_1" } },
      attemptCredentials: attempt.store,
      services: {
        http: {
          async request(req: HttpRequest) {
            httpInFlight += 1;
            maxHttpInFlight = Math.max(maxHttpInFlight, httpInFlight);
            try {
              await waitTick();
              const path = new URL(req.url).pathname;
              if (path === "/login/oauth/token") {
                return { status: 200, finalUrl: req.url, headers: {}, body: enc({ token_type: "bearer", access_token: "tok_new", refresh_token: "ref_new", expires_in: 3600 }) };
              }
              if (path === "/login/oauth/userinfo") {
                return { status: 200, finalUrl: req.url, headers: {}, body: enc({ sub: "user_1", email: "user@example.com" }) };
              }
              if (path === "/v2/teams/team_1") {
                return { status: 200, finalUrl: req.url, headers: {}, body: enc({ id: "team_1", name: "Team 1" }) };
              }
              throw new Error(`Unexpected path ${path}`);
            } finally {
              httpInFlight -= 1;
            }
          },
        },
      },
    } as unknown as ConnectedAccountAuthenticationContext;

    const result = await vercelOAuthMode.complete(
      { callbackUrl: "https://home.test/cb", state: "s1", code: "c1", pkceVerifier: "v1" },
      ctx,
    );
    expect(result.status).toBe("connected");
    expect(maxHttpInFlight).toBeGreaterThanOrEqual(2);
    expect(attempt.maxWriteInFlight).toBeGreaterThanOrEqual(3);
  });

  it("overlaps credential reads and staged writes/deletes during refreshVercelOAuth()", async () => {
    const retained = createTrackedStore({
      token: "tok_1",
      refreshToken: "ref_1",
      expiresAtMs: String(Date.now() + 3_600_000),
      oauthClientId: "cid_1",
      subject: "user_1",
      email: "user@example.com",
    });
    const staged = createTrackedStore({ projectChoiceTeamId: "team_1" });
    const ctx = {
      signal: new AbortController().signal,
      configuration: { target: { modeId: "oauth" }, values: { teamId: "team_1" } },
      credentials: retained.store,
      stagedCredentials: staged.store,
      services: {
        http: {
          async request(req: HttpRequest) {
            return { status: 200, finalUrl: req.url, headers: {}, body: enc({ token_type: "bearer", access_token: "tok_2", refresh_token: "ref_2", expires_in: 3600 }) };
          },
        },
      },
    } as unknown as ConnectedAccountMutationContext;

    const result = await refreshVercelOAuth(ctx);
    expect(result.status).toBe("connected");
    expect(retained.maxGetInFlight).toBeGreaterThanOrEqual(3);
    expect(staged.maxWriteInFlight).toBeGreaterThanOrEqual(4);
    expect(staged.values.has("projectChoiceTeamId")).toBe(false);
  });

  it("overlaps identity reads with probe in vercelOAuthStatus() and overlaps clientId+refreshToken reads in revokeVercelOAuth()", async () => {
    let combinedInFlight = 0;
    let maxCombinedInFlight = 0;
    const base = createTrackedStore({
      token: "tok_1",
      refreshToken: "ref_1",
      expiresAtMs: String(Date.now() + 3_600_000),
      oauthClientId: "cid_1",
      subject: "user_1",
      email: "user@example.com",
    });
    const wrappedStore: ConnectedAccountCredentialStore = {
      async get(key, opts) {
        const track = key === "subject" || key === "email";
        if (track) {
          combinedInFlight += 1;
          maxCombinedInFlight = Math.max(maxCombinedInFlight, combinedInFlight);
        }
        try {
          return await base.store.get(key, opts);
        } finally {
          if (track) combinedInFlight -= 1;
        }
      },
      set: base.store.set,
      delete: base.store.delete,
    };
    const ctx = {
      signal: new AbortController().signal,
      configuration: { target: { modeId: "oauth" }, values: { teamId: "team_1" } },
      credentials: wrappedStore,
      services: {
        http: {
          async request(req: HttpRequest) {
            const path = new URL(req.url).pathname;
            if (path === "/v2/teams/team_1") {
              combinedInFlight += 1;
              maxCombinedInFlight = Math.max(maxCombinedInFlight, combinedInFlight);
              try {
                await waitTick();
                return { status: 200, finalUrl: req.url, headers: {}, body: enc({ id: "team_1", name: "Team 1" }) };
              } finally {
                combinedInFlight -= 1;
              }
            }
            return { status: 200, finalUrl: req.url, headers: {}, body: enc({}) };
          },
        },
      },
    } as unknown as ConnectedAccountReadContext;

    const status = await vercelOAuthStatus(ctx);
    expect(status.status).toBe("connected");
    expect(maxCombinedInFlight).toBeGreaterThanOrEqual(3);

    const revokeStore = createTrackedStore({
      refreshToken: "ref_1",
      oauthClientId: "cid_1",
    });
    const revokeCtx = {
      ...ctx,
      credentials: revokeStore.store,
    } as unknown as ConnectedAccountReadContext;
    const revoked = await revokeVercelOAuth(revokeCtx);
    expect(revoked.status).toBe("remoteRevoked");
    expect(revokeStore.maxGetInFlight).toBeGreaterThanOrEqual(2);
  });
});
