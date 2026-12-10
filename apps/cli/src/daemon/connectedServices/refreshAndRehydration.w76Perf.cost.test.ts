import { describe, expect, it, vi } from "vitest";
import { settleConnectedServiceCredentialDeletion } from "./refresh/settleConnectedServiceCredentialDeletion";

describe("W76 Daemon connected-service credential deletion settlement concurrency cost contract", () => {
  it("stops multiple affected sessions concurrently while preserving deterministic failure precedence", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const stopped: string[] = [];
    const affectedTargets = [1, 2, 3, 4].map((i) => ({
      pid: 1000 + i,
      agentId: "claude" as const,
      sessionId: `sess-${i}`,
      materializationKey: `mat-${i}`,
    }));
    await settleConnectedServiceCredentialDeletion({
      binding: { serviceId: "anthropic", profileId: "default" },
      affectedTargets,
      async stopSession(sessionId) {
        inFlight += 1;
        if (inFlight > maxInFlight) maxInFlight = inFlight;
        await new Promise((r) => setTimeout(r, 25));
        inFlight -= 1;
        stopped.push(sessionId);
        return { status: "stopped" };
      },
      isCredentialTargetPresent: () => false,
    });
    expect(stopped.sort()).toEqual(["sess-1", "sess-2", "sess-3", "sess-4"]);
    expect(maxInFlight).toBe(4);
  });

  it("throws the first session failure in deterministic target order even when a later session finishes faster", async () => {
    const affectedTargets = [
      { pid: 101, agentId: "claude" as const, sessionId: "sess-first", materializationKey: "m1" },
      { pid: 102, agentId: "claude" as const, sessionId: "sess-second", materializationKey: "m2" },
    ];
    await expect(settleConnectedServiceCredentialDeletion({
      binding: { serviceId: "anthropic", profileId: "default" },
      affectedTargets,
      async stopSession(sessionId) {
        await new Promise((r) => setTimeout(r, sessionId === "sess-first" ? 30 : 5));
        return { status: sessionId === "sess-first" ? "timeout" : "failed" } as never;
      },
      isCredentialTargetPresent: () => false,
    })).rejects.toThrow("connected_service_credential_deletion_not_settled:timeout");
  });
});

vi.mock("@/session/runtime/control/transport", () => ({
  createSessionConnectedServiceAuthTransport: vi.fn(),
}));

describe("W76 Daemon connected-service runtime identity reconnect rehydration concurrency cost contract", () => {
  it("probes multiple connected-service targets concurrently and records snapshots in deterministic target order", async () => {
    const { createSessionConnectedServiceAuthTransport } = await import("@/session/runtime/control/transport");
    const { rehydrateConnectedServiceRuntimeIdentityForSessionReport } = await import("./runtimeAuth/rehydration");
    let inFlight = 0;
    let maxInFlight = 0;
    const delays: Record<string, number> = {
      anthropic: 35,
      "openai-codex": 15,
      gemini: 25,
    };
    vi.mocked(createSessionConnectedServiceAuthTransport).mockReturnValue({
      readConnectedServiceRuntimeIdentity: vi.fn(async (req: { serviceId: string }) => {
        inFlight += 1;
        if (inFlight > maxInFlight) maxInFlight = inFlight;
        await new Promise((r) => setTimeout(r, delays[req.serviceId] ?? 15));
        inFlight -= 1;
        return {
          ok: true as const,
          value: {
            ok: true as const,
            serviceId: req.serviceId,
            identity: {
              proofStrength: "exact" as const,
              strategy: "provider_account_id" as const,
              providerAccountId: `acct-${req.serviceId}`,
              accountLabel: `label-${req.serviceId}`,
            },
            runtime: {
              safeToProbe: true,
              profileId: "default",
              groupId: null,
              generation: 1,
            },
          },
        };
      }),
    } as never);

    const recordedOrder: string[] = [];
    const quotaCoordinator = {
      recordRuntimeAccountIdentityFromSnapshot: vi.fn((snap: { serviceId: string }) => {
        recordedOrder.push(snap.serviceId);
      }),
      invalidateRuntimeAccountIdentityForSession: vi.fn(),
      flushInBandQuotaPersistence: vi.fn(async () => {}),
    };

    await rehydrateConnectedServiceRuntimeIdentityForSessionReport({
      credentials: { token: "tok" } as never,
      quotaCoordinator: quotaCoordinator as never,
      sessionId: "sess-rehyd",
      tracked: {
        pid: 123,
        startedBy: "daemon",
        spawnOptions: {
          connectedServices: {
            v: 1,
            bindingsByServiceId: {
              anthropic: { source: "connected", profileId: "p-ant" },
              "openai-codex": { source: "connected", profileId: "p-codex" },
              gemini: { source: "connected", profileId: "p-gem" },
            },
          },
        },
      } as never,
    });

    expect(maxInFlight).toBe(3);
    expect(recordedOrder).toEqual(["happier.agent.claude/anthropic", "happier.agent.codex/openai-codex", "happier.agent.gemini/gemini-account"]);
  });
});
