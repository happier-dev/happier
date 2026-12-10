import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ManagedConnectionTransport } from "@happier-dev/connection-supervisor";
import { createSocketConnectionSupervisor } from "./createSocketConnectionSupervisor";

function createControllableTransport() {
  const onConnectedSet = new Set<() => void>();
  const onDisconnectedSet = new Set<(e: any) => void>();
  const onErrorSet = new Set<(e: unknown) => void>();
  let isConn = false;
  const transport: ManagedConnectionTransport = {
    async connect() { isConn = true; onConnectedSet.forEach((fn) => fn()); },
    async disconnect() { isConn = false; },
    async destroy() { isConn = false; },
    isConnected: () => isConn,
    onConnected(fn) { onConnectedSet.add(fn); return () => onConnectedSet.delete(fn); },
    onDisconnected(fn) { onDisconnectedSet.add(fn); return () => onDisconnectedSet.delete(fn); },
    onError(fn) { onErrorSet.add(fn); return () => onErrorSet.delete(fn); },
  };
  return {
    transport,
    emitDisconnect() {
      isConn = false;
      onDisconnectedSet.forEach((fn) => fn({ intentional: false, reason: "transport close" }));
    },
  };
}

describe("W82-U3 socket reconnect first-frame & recovery cost contracts", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
    vi.spyOn(Math, "random").mockReturnValue(0);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it("reconnects on first unexpected drop with 0ms fast-retry delay instead of 250ms while keeping exponential backoff on attempt >= 2", async () => {
    let created = 0;
    let firstCtrl!: ReturnType<typeof createControllableTransport>;
    let secondCtrl!: ReturnType<typeof createControllableTransport>;
    const supervisor = createSocketConnectionSupervisor({
      createTransport: () => {
        created += 1;
        if (created === 1) { firstCtrl = createControllableTransport(); return firstCtrl.transport; }
        secondCtrl = createControllableTransport();
        // Second transport fails immediately to test backoff on attempt 2
        secondCtrl.transport.connect = async () => { throw new Error("still down"); };
        return secondCtrl.transport;
      },
    });
    await supervisor.start();
    expect(supervisor.getState().phase).toBe("online");

    firstCtrl.emitDisconnect();
    await Promise.resolve();
    const state1 = supervisor.getState();
    expect(state1.phase).toBe("offline");
    expect(state1.attempt).toBe(1);
    // Must not sleep 250ms before the first immediate retry when Home is online!
    expect((state1.nextRetryAt ?? 999_999) - Date.now()).toBe(0);

    await vi.advanceTimersByTimeAsync(1);
    const state2 = supervisor.getState();
    expect(state2.phase).toBe("offline");
    expect(state2.attempt).toBe(2);
    // Exponential backoff still preserved on attempt >= 2
    expect((state2.nextRetryAt ?? 0) - Date.now()).toBeGreaterThanOrEqual(800);
    await supervisor.stop();
  });

  it("does not drop an explicit browser online recovery (supersede: true) arriving within 250ms of a failure recheck", async () => {
    const fetchPort = await import("@/utils/system/runtimeFetch");
    const fetchSpy = vi.fn(async () => new Response(null, { status: 200 }));
    fetchPort.setRuntimeFetch(fetchSpy);
    const {
      startServerReachabilitySupervisor,
      invalidateServerReachabilitySupervisor,
      invalidateAllServerReachabilitySupervisors,
      subscribeServerReachabilityState,
      resetServerReachabilitySupervisors,
    } = await import("./serverReachabilitySupervisorPool");

    const phases: string[] = [];
    const unsub = subscribeServerReachabilityState("https://example.test", (s) => phases.push(s.phase), "tok");
    try {
      await startServerReachabilitySupervisor({ serverUrl: "https://example.test", token: "tok" });
      phases.length = 0;
      fetchSpy.mockClear();

      // Failure-driven recheck at t=10000
      await invalidateServerReachabilitySupervisor({ serverUrl: "https://example.test", token: "tok" });
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      phases.length = 0;

      // Explicit recovery signal 40ms later (< 250ms failure-coalesce window!)
      vi.advanceTimersByTime(40);
      await invalidateAllServerReachabilitySupervisors();
      // Must NOT be dropped by the 250ms failure-coalesce guard!
      expect(fetchSpy).toHaveBeenCalledTimes(2);
      expect(phases).toEqual(["online"]);
    } finally {
      unsub();
      await resetServerReachabilitySupervisors();
      fetchPort.resetRuntimeFetch();
    }
  });
});
