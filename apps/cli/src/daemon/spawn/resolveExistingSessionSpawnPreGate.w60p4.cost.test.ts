import { describe, expect, it, vi } from "vitest";
import { resolveExistingSessionSpawnPreGate } from "./resolveExistingSessionSpawnPreGate";
import { legacyPidSessionTrackingKey } from "@/daemon/sessions/sessionTrackingKey";

describe("W60-P4 resolveExistingSessionSpawnPreGate probe cost contract", () => {
  it("probes runner presence once (not twice) when already running and no stop was requested", async () => {
    const probeSessionRunnerPresence = vi.fn(async () => ({ state: "runner_present" as const, pid: 12345 }));
    const onAlreadyRunning = vi.fn(async () => {});

    const res = await resolveExistingSessionSpawnPreGate({
      existingSessionId: "sess-live-1",
      trackedSessionsByKey: new Map(),
      probeSessionRunnerPresence,
      waitForExitTimeoutMs: 250,
      waitForExitPollIntervalMs: 25,
      logDebug: vi.fn(),
      logWarn: vi.fn(),
      onAlreadyRunning,
    });

    expect(res).toEqual({ shortCircuitResult: { type: "success", sessionId: "sess-live-1" } });
    // BEFORE: 2 probes (initial + redundant post-no-op-wait probe); AFTER: 1 probe!
    expect(probeSessionRunnerPresence).toHaveBeenCalledTimes(1);
    expect(onAlreadyRunning).toHaveBeenCalledTimes(1);
  });

  it("still waits and re-probes when a matching tracked session has stopRequestedAtMs", async () => {
    const key = legacyPidSessionTrackingKey(22222);
    const tracked = new Map([[key, {
      trackingKey: key,
      pid: 22222,
      startedBy: "daemon" as const,
      happySessionId: "sess-stopping-1",
      stopRequestedAtMs: Date.now(),
    }]]);
    let calls = 0;
    const probeSessionRunnerPresence = vi.fn(async () => {
      calls++;
      if (calls === 1) {
        setTimeout(() => tracked.delete(key), 15);
        return { state: "runner_present" as const, pid: 22222 };
      }
      return { state: "runner_absent" as const };
    });

    const res = await resolveExistingSessionSpawnPreGate({
      existingSessionId: "sess-stopping-1",
      trackedSessionsByKey: tracked,
      probeSessionRunnerPresence,
      waitForExitTimeoutMs: 250,
      waitForExitPollIntervalMs: 10,
      logDebug: vi.fn(),
      logWarn: vi.fn(),
    });

    expect(res).toEqual({ shortCircuitResult: null, waitedForRunnerExit: true });
    expect(probeSessionRunnerPresence).toHaveBeenCalledTimes(2);
  });
});
