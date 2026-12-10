import { describe, expect, it } from "vitest";
import { createClaudeSubscriptionConnectedAccountRuntime } from "./claudeSubscriptionRuntime.js";

function createDelayedCredentials(entries: Record<string, string>, delayMs = 20) {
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
        return entries[key] ?? null;
      },
    },
  };
}

const oauthConfig = { target: { kind: "account", modeId: "oauth" }, revision: "r1", values: {} };
const mockExec = {
  agentCli: {
    async checkReadiness() {
      return { launchable: [{ agentId: "claude", version: "2.1.0" }] };
    },
  },
};

describe("W76 Claude subscription connected account credential concurrency cost contracts", () => {
  it("status() reads OAuth expiry, scopes, and providerEmail concurrently", async () => {
    const runtime = createClaudeSubscriptionConnectedAccountRuntime();
    const creds = createDelayedCredentials({
      accessToken: "claude-access",
      expiresAtMs: String(Date.now() + 3_600_000),
      scopes: JSON.stringify(["user:inference", "user:sessions:claude_code"]),
      providerEmail: "user@example.com",
    });
    const result = await runtime.status({
      account: { service: { pluginId: "claude", localId: "subscription" }, accountId: "acc-1" },
      configuration: oauthConfig,
      credentials: creds.store,
      signal: new AbortController().signal,
    } as never);
    expect(result.status).toBe("connected");
    expect(creds.maxInFlight).toBeGreaterThanOrEqual(3);
  });

  it("quota() reads plan metadata and organizationUuid concurrently", async () => {
    const runtime = createClaudeSubscriptionConnectedAccountRuntime();
    const creds = createDelayedCredentials({
      accessToken: "claude-access",
      subscriptionType: "max",
      rateLimitTier: "default_claude_max_5x",
      organizationUuid: "org-123",
    });
    const quota = await runtime.quota!({
      account: { service: { pluginId: "claude", localId: "subscription" }, accountId: "acc-1" },
      configuration: oauthConfig,
      credentials: creds.store,
      signal: new AbortController().signal,
      services: {
        exec: mockExec,
        http: {
          async request() {
            return {
              status: 200,
              headers: { "content-type": "application/json" },
              body: new TextEncoder().encode(JSON.stringify({ five_hour: { utilization: 10, resets_at: "2026-12-10T15:00:00Z" } })),
            };
          },
        },
      },
    } as never);
    expect(quota.providerOrganizationId).toBe("org-123");
    expect(creds.maxInFlight).toBeGreaterThanOrEqual(3);
  });

  it("recoveryCredits.consume() reads expected providerAccountId and organizationUuid concurrently", async () => {
    const runtime = createClaudeSubscriptionConnectedAccountRuntime();
    const creds = createDelayedCredentials({
      accessToken: "claude-access",
      scopes: JSON.stringify(["user:inference", "user:sessions:claude_code"]),
      providerAccountId: "acct-uuid",
      organizationUuid: "org-uuid",
    });
    const out = await runtime.recoveryCredits!.consume({ creditId: "cred-1", providerCreditId: "cred-1" } as never, {
      account: { service: { pluginId: "claude", localId: "subscription" }, accountId: "acc-1" },
      configuration: oauthConfig,
      credentials: creds.store,
      signal: new AbortController().signal,
      services: {
        exec: mockExec,
        http: {
          async request() {
            return {
              status: 200,
              headers: { "content-type": "application/json" },
              body: new TextEncoder().encode(JSON.stringify({ status: "consumed" })),
            };
          },
        },
      },
    } as never);
    expect(out).toBeDefined();
    expect(creds.maxInFlight).toBeGreaterThanOrEqual(2);
  });
});
