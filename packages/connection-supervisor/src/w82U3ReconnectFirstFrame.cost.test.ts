import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createManagedConnectionSupervisor } from "./createManagedConnectionSupervisor.js";
import type { ManagedConnectionTransport } from "./managedConnectionTypes.js";

function createFakeTransport(connected = true): ManagedConnectionTransport {
  const onConnectedSet = new Set<() => void>();
  const onDisconnectedSet = new Set<(e: any) => void>();
  const onErrorSet = new Set<(e: unknown) => void>();
  let isConn = connected;
  return {
    async connect() { isConn = true; onConnectedSet.forEach((fn) => fn()); },
    async disconnect() { isConn = false; },
    async destroy() { isConn = false; },
    isConnected: () => isConn,
    onConnected(fn) { onConnectedSet.add(fn); return () => onConnectedSet.delete(fn); },
    onDisconnected(fn) { onDisconnectedSet.add(fn); return () => onDisconnectedSet.delete(fn); },
    onError(fn) { onErrorSet.add(fn); return () => onErrorSet.delete(fn); },
  };
}

describe("W82-U3 verifyOnlineTransport dead-incumbent first-frame latency contract", () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(0); });
  afterEach(() => { vi.useRealTimers(); });

  it("dials replacement candidate immediately when verifyIncumbent rejects instead of sleeping out graceMs (150ms -> 0ms)", async () => {
    const incumbent = createFakeTransport(false);
    const supervisor = createManagedConnectionSupervisor({
      initialFastRetryDelayMs: 250,
      maxFastRetries: 1,
      backoffMinMs: 1_000,
      backoffMaxMs: 60_000,
      jitterRatio: 0,
      probeReadiness: async () => ({ status: "ready" }),
      createTransport: () => incumbent,
    });
    await supervisor.start();
    expect(supervisor.getState().phase).toBe("online");

    let candidateDialAt: number | null = null;
    let candidateCreated = 0;
    let activated = 0;

    supervisor.verifyOnlineTransport!({
      graceMs: 150,
      isCurrent: () => true,
      verifyIncumbent: async () => {
        await new Promise((r) => setTimeout(r, 5));
        throw new Error("incumbent socket dead");
      },
      createCandidate: () => {
        candidateCreated += 1;
        candidateDialAt = Date.now();
        const replacement = createFakeTransport(false);
        return {
          transport: replacement,
          verify: async () => {},
          isReady: () => true,
          activate: () => { activated += 1; },
          discard: () => {},
        };
      },
    });

    // Advance only 10ms (far below the 150ms graceMs!)
    await vi.advanceTimersByTimeAsync(10);
    expect(candidateCreated).toBe(1);
    expect(candidateDialAt).toBe(5);
    expect(activated).toBe(1);

    // Advancing past graceMs must never double-dial!
    await vi.advanceTimersByTimeAsync(200);
    expect(candidateCreated).toBe(1);
    await supervisor.stop();
  });
});
