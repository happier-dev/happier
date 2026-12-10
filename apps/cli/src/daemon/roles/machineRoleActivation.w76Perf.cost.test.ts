import { describe, expect, it, vi } from "vitest";
import { RpcHandlerManager } from "@/api/rpc/RpcHandlerManager";
import type { MemoryWorkerHandle } from "@/daemon/memory/memoryWorker";
import { buildUnavailableMemoryEmbeddingsDiagnostics } from "@/daemon/memory/resolveOperationalMemoryEmbeddingsSettings";
import { DEFAULT_MEMORY_SETTINGS } from "@/settings/memorySettings";
import { createMachineRoleActivationRuntime } from "./machineRoleActivation";
import { createMachineRolesRuntime } from "./machineRolesRuntime";

function createDelayedMemoryWorker(onStop: () => Promise<void>): MemoryWorkerHandle {
  return {
    stop: vi.fn(onStop),
    waitForReady: async () => {},
    reloadSettings: vi.fn(async () => {}),
    clearIndex: vi.fn(async () => {}),
    ensureUpToDate: vi.fn(async () => {}),
    removeSessions: vi.fn(async () => {}),
    reconcileRetainedSessionAccess: vi.fn(async () => {}),
    listIndexedSessionIds: vi.fn(() => []),
    applySessionArchivedState: vi.fn(async () => {}),
    getSettings: vi.fn(() => DEFAULT_MEMORY_SETTINGS),
    getEmbeddingsDiagnostics: vi.fn(() => buildUnavailableMemoryEmbeddingsDiagnostics(DEFAULT_MEMORY_SETTINGS.embeddings)),
    getWorkerStatus: vi.fn(() => ({ state: "idle" as const, lastTickAtMs: null, lastInventoryAtMs: null, currentSessionId: null, currentPhase: null })),
    borrowSearchIndexReaders: () => { throw new Error("unused"); },
    getTier1DbPath: vi.fn(() => null),
    getDeepDbPath: vi.fn(() => null),
  };
}

describe("W76 Daemon machine role activation & shutdown concurrency cost contract", () => {
  it("activates and stops memory and voice roles concurrently", async () => {
    // Preload role entry modules so concurrency reflects reconcile/stop rather than cold module transform skew.
    await Promise.all([import("./memory/entry"), import("./voice/entry")]);

    let startInFlight = 0;
    let maxStartInFlight = 0;
    let stopInFlight = 0;
    let maxStopInFlight = 0;

    const trackStart = async () => {
      startInFlight += 1;
      if (startInFlight > maxStartInFlight) maxStartInFlight = startInFlight;
      await new Promise((r) => setTimeout(r, 30));
      startInFlight -= 1;
    };
    const trackStop = async () => {
      stopInFlight += 1;
      if (stopInFlight > maxStopInFlight) maxStopInFlight = stopInFlight;
      await new Promise((r) => setTimeout(r, 30));
      stopInFlight -= 1;
    };

    const rpcHandlerManager = new RpcHandlerManager({ scopePrefix: "machine", localMachineId: "m1", encryptionMode: "plain" });
    const roles = createMachineRolesRuntime({
      port: {
        read: async () => ({ status: "ready" as const, metadata: { host: "box" }, metadataVersion: 1 }),
        compareAndSwap: async () => ({ status: "conflict" as const, metadata: { host: "box" }, metadataVersion: 1 }),
      },
    });
    await roles.reload();

    const sharedContext = {
      machineId: "m1",
      accountId: null,
      startMemoryWorkerForMachine: vi.fn(async () => {
        await trackStart();
        return createDelayedMemoryWorker(trackStop);
      }),
      startVoiceInferenceWorkerForMachine: vi.fn(async () => {
        await trackStart();
        return {
          stop: vi.fn(trackStop),
          registerRpcHandlers: vi.fn(),
        };
      }),
      memorySessionEvents: {
        onSessionDeletedChange: () => () => {},
        onSessionAccessRevoked: () => () => {},
        onSessionAccessReset: () => () => {},
        onSessionArchivedStateChange: () => () => {},
      },
    };

    const runtime = createMachineRoleActivationRuntime({
      rpcHandlerManager,
      roles,
      contexts: { memory: sharedContext as never, voice: sharedContext as never },
    });

    await runtime.start();
    await runtime.stop();

    expect(maxStartInFlight).toBe(2);
    expect(maxStopInFlight).toBe(2);
  });
});
