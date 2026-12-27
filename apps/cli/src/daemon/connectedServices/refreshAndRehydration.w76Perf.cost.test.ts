import { describe, expect, it } from "vitest";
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
