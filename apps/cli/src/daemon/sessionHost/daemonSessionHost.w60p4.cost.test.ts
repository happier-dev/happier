import { describe, expect, it, vi } from "vitest";
import { legacyPidSessionTrackingKey } from "@/daemon/sessions/sessionTrackingKey";

const overlap = vi.hoisted(() => ({
  inFlight: 0,
  peak: 0,
  release: null as null | (() => void),
  gate: null as null | Promise<void>,
}));

vi.mock("@/session/transport/rpc/localSessionRpcChannel", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/session/transport/rpc/localSessionRpcChannel")>();
  return {
    ...actual,
    watchLocalSessionHostSession: () => ({
      admitted: Promise.resolve(true),
      ended: new Promise(() => {}),
    }),
    readLocalSessionHostLiveWork: async () => {
      overlap.inFlight++;
      overlap.peak = Math.max(overlap.peak, overlap.inFlight);
      if (overlap.inFlight >= 2) overlap.release?.();
      await Promise.race([overlap.gate!, new Promise<void>(r => setTimeout(r, 40))]);
      overlap.inFlight--;
      return { session: "settled", input: "settled" };
    },
  };
});

import { createDaemonSessionHost } from "./daemonSessionHost";

describe("W60-P4 daemonSessionHost reattach reconciliation overlap cost contract", () => {
  it("overlaps readLocalSessionHostLiveWork and readPersistedLifecycle concurrently per reattached session", async () => {
    overlap.inFlight = 0;
    overlap.peak = 0;
    overlap.gate = new Promise<void>(resolve => { overlap.release = resolve; });
    const order: string[] = [];
    let resolveStop!: () => void;
    const stopped = new Promise<void>(resolve => { resolveStop = resolve; });

    const host = createDaemonSessionHost({ processEnv: process.env, directory: process.cwd(), logDebug: vi.fn() });
    const adopted = host.adoptReattachedSessions({
      trackedSessions: [{
        trackingKey: legacyPidSessionTrackingKey(55555),
        pid: 55555,
        startedBy: "daemon",
        happySessionId: "sess-reattach-1",
        reattachedFromDiskMarker: true,
        processCommand: "happier session-host",
      }],
      observeExit: async () => {},
      readPersistedLifecycle: async () => {
        overlap.inFlight++;
        overlap.peak = Math.max(overlap.peak, overlap.inFlight);
        if (overlap.inFlight >= 2) overlap.release?.();
        await Promise.race([overlap.gate!, new Promise<void>(r => setTimeout(r, 40))]);
        overlap.inFlight--;
        return { metadata: {}, archivedAt: Date.now() };
      },
      stopReattachedSession: async () => {
        order.push("stop");
        resolveStop();
      },
      observeLiveWork: () => {
        order.push("liveWork");
      },
    });

    expect(adopted).toBe(1);
    await stopped;
    // BEFORE: peak === 1 (serial IPC then HTTP); AFTER: peak === 2!
    expect(overlap.peak).toBe(2);
    expect(order).toEqual(["liveWork", "stop"]);
  });
});
