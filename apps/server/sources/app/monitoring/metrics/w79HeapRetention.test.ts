import v8 from "node:v8";
import vm from "node:vm";
import { describe, expect, it, vi } from "vitest";
import { SOCKET_RPC_EVENTS } from "@happier-dev/protocol/socketRpc";

vi.mock("@/app/machines/machineStateGuards", () => ({
  readMachineAvailabilityStates: async ({ machineIds }: { machineIds: string[] }) =>
    new Map(machineIds.map((id) => [id, "available"] as const)),
}));

import {
  trackWebSocketConnection,
  untrackWebSocketConnection,
} from "./socketMetrics";
import { machineTransferHandler } from "@/app/api/socket/machineTransferHandler";
import { transferRelayLifecycle } from "@/app/api/socket/transferRelayLifecycle";
import { createLocalServicePublicRuntime } from "@/app/local/services/public/runtime";

function forceGc(): void {
  if (typeof globalThis.gc === "function") {
    globalThis.gc();
    return;
  }
  v8.setFlagsFromString("--expose_gc");
  const gc = vm.runInNewContext("gc") as (() => void) | undefined;
  gc?.();
}

function measureRetainedHeapBytes(work: () => void): number {
  forceGc();
  forceGc();
  const before = v8.getHeapStatistics().used_heap_size;
  work();
  forceGc();
  forceGc();
  return v8.getHeapStatistics().used_heap_size - before;
}

describe("server heap retention & canonical lifecycle contracts", () => {
  it("S1: socketMetrics does not accumulate lazy-deleted disconnect heap tombstones during flapping", () => {
    const baseNow = 2_000_000;
    const windowMs = 60_000;
    // Pin one older unexpired disconnect at the min-heap head.
    trackWebSocketConnection({
      socketId: "pin-head-1",
      userId: "user-pin-head",
      clientType: "user-scoped",
      transport: "websocket",
      nowMs: baseNow,
      reconnectWindowMs: windowMs,
    });
    untrackWebSocketConnection({
      socketId: "pin-head-1",
      nowMs: baseNow,
      reconnectWindowMs: windowMs,
    });

    const retained = measureRetainedHeapBytes(() => {
      for (let i = 0; i < 20_000; i += 1) {
        const sid = `flap-${i}`;
        const t = baseNow + 100 + (i % 10_000);
        trackWebSocketConnection({
          socketId: sid,
          userId: `flapper-${i % 16}`,
          clientType: "user-scoped",
          transport: "websocket",
          nowMs: t,
          reconnectWindowMs: windowMs,
        });
        untrackWebSocketConnection({
          socketId: sid,
          nowMs: t + 1,
          reconnectWindowMs: windowMs,
        });
      }
      // Reconnect the 16 flappers so only the pinned head remains disconnected.
      for (let k = 0; k < 16; k += 1) {
        trackWebSocketConnection({
          socketId: `flap-settle-${k}`,
          userId: `flapper-${k}`,
          clientType: "user-scoped",
          transport: "websocket",
          nowMs: baseNow + 15_000,
          reconnectWindowMs: windowMs,
        });
      }
    });

    // Clean up settled sockets
    for (let k = 0; k < 16; k += 1) {
      untrackWebSocketConnection({
        socketId: `flap-settle-${k}`,
        nowMs: baseNow + 200_000,
        reconnectWindowMs: windowMs,
      });
    }

    // With indexed min-heap, 0 tombstones remain; unmodified lazy heap retains ~1.5-2.0 MB.
    expect(retained).toBeLessThan(350_000);
  });

  it("S2: machineTransferHandler uses canonical transferRelayLifecycle.hasActiveTransfer without per-socket leak", async () => {
    const lifecycle = transferRelayLifecycle as unknown as {
      hasActiveTransfer?: (identity: Readonly<{
        namespace: "machine-transfer-v1";
        userId: string;
        transferId: string;
        participants: readonly [string, string];
      }>) => boolean;
    };
    expect(typeof lifecycle.hasActiveTransfer).toBe("function");

    const createFakeSocket = (id: string, machineId: string) => {
      const listeners = new Map<string, Array<(...args: any[]) => any>>();
      return {
        id,
        data: { clientType: "machine-scoped", machineId },
        on(event: string, fn: (...args: any[]) => any) {
          const list = listeners.get(event) ?? [];
          list.push(fn);
          listeners.set(event, list);
        },
        emit() {},
        async trigger(event: string, ...args: any[]) {
          for (const fn of listeners.get(event) ?? []) {
            await fn(...args);
          }
        },
      };
    };

    const io = { to: () => ({ emit: () => {} }) } as any;
    const sockA = createFakeSocket("s2-sock-a", "machine-a");
    const sockB = createFakeSocket("s2-sock-b", "machine-b");
    machineTransferHandler("user-s2", sockA as any, { io });
    machineTransferHandler("user-s2", sockB as any, { io });

    const identity = {
      namespace: "machine-transfer-v1" as const,
      userId: "user-s2",
      transferId: "tx-canonical-1",
      participants: ["machine:machine-a", "machine:machine-b"] as const,
    };

    expect(lifecycle.hasActiveTransfer!(identity)).toBe(false);
    await sockA.trigger(SOCKET_RPC_EVENTS.MACHINE_TRANSFER_ENVELOPE, {
      targetMachineId: "machine-b",
      envelope: { transferId: "tx-canonical-1", kind: "chunk", sequence: 1, payloadBase64: "YQ==" },
    });
    expect(lifecycle.hasActiveTransfer!(identity)).toBe(true);

    // Peer socket B finishes transfer; canonical lifecycle clears active state for BOTH sockets.
    await sockB.trigger(SOCKET_RPC_EVENTS.MACHINE_TRANSFER_ENVELOPE, {
      targetMachineId: "machine-a",
      envelope: { transferId: "tx-canonical-1", kind: "abort", reason: "done" },
    });
    expect(lifecycle.hasActiveTransfer!(identity)).toBe(false);

    // Endurance check: 5,000 transfers opened by A and finished by peer B must not leak on A.
    forceGc();
    forceGc();
    const before = v8.getHeapStatistics().used_heap_size;
    for (let i = 0; i < 5_000; i += 1) {
      const transferId = `tx-peer-finish-${i}-${"x".repeat(48)}`;
      await sockA.trigger(SOCKET_RPC_EVENTS.MACHINE_TRANSFER_ENVELOPE, {
        targetMachineId: "machine-b",
        envelope: { transferId, kind: "chunk", sequence: 1, payloadBase64: "YQ==" },
      });
      await sockB.trigger(SOCKET_RPC_EVENTS.MACHINE_TRANSFER_ENVELOPE, {
        targetMachineId: "machine-a",
        envelope: { transferId, kind: "abort", reason: "done" },
      });
    }
    forceGc();
    forceGc();
    const retained = v8.getHeapStatistics().used_heap_size - before;
    expect(retained).toBeLessThan(600_000);

    await sockA.trigger("disconnect");
    await sockB.trigger("disconnect");
  });

  it("S3: localServicePublicRuntime releases admission and viewer token hashes when exposures retire", async () => {
    let clock = 1_700_000_000_000;
    const runtime = createLocalServicePublicRuntime({
      publicBaseUrl: "https://public.happier.test",
      hostOriginBaseDomain: "preview.other.test",
      tokenSecret: "s3-test-secret-0123456789abcdef",
      nowMs: () => clock,
      auditSinkDurable: true,
      maxExposureAuditEventIds: 16,
      recordAuditEvent: () => {},
      checkRateLimit: () => true,
      policy: {
        enabled: true,
        allowedModes: ["people"],
        maxTtlMs: 3_600_000,
        maxConcurrentExposures: 100,
        dnsTlsRequired: false,
        auditRequired: true,
        rateLimitProfileIds: ["default"],
      },
      peopleAdmission: {
        isInAudience: async () => true,
        sharerHoldsService: async () => true,
      },
    });

    const preview = {
      previewId: "prev-s3",
      sessionId: "sess-s3",
      machineId: "mach-s3",
      owner: { kind: "session" as const, id: "sess-s3" },
      target: { scheme: "http" as const, host: "127.0.0.1", port: 3000 },
      initialPath: { pathname: "/", search: "" },
      display: { title: "App", addressLabel: "127.0.0.1:3000" },
      originMode: "host" as const,
    };

    // Warmup
    const warm = runtime.createExposure({
      preview,
      requestedMode: "people",
      requestedTtlMs: 600_000,
      actorId: "actor-s3",
      sessionAuthorized: true,
      dnsTlsValid: true,
      rateLimitProfileId: "default",
      audience: [{ kind: "account" as const, accountId: "viewer-1" }],
      landingBaseUrl: "https://app.happier.test",
    });
    expect(warm.ok).toBe(true);
    if (warm.ok) {
      const a = await runtime.admitViewer({ exposureId: warm.exposure.exposureId, viewerAccountId: "viewer-w" });
      if (a.ok) runtime.exchangeAccessToken({ exposureId: warm.exposure.exposureId, rawToken: new URL(a.admissionUrl).searchParams.get("publicToken") });
      runtime.revokeExposure(warm.exposure.exposureId, { actorId: "actor-s3" });
    }

    forceGc();
    forceGc();
    const before = v8.getHeapStatistics().used_heap_size;
    const created = runtime.createExposure({
      preview,
      requestedMode: "people",
      requestedTtlMs: 600_000,
      actorId: "actor-s3",
      sessionAuthorized: true,
      dnsTlsValid: true,
      rateLimitProfileId: "default",
      audience: [{ kind: "account" as const, accountId: "viewer-1" }],
      landingBaseUrl: "https://app.happier.test",
    });
    if (!created.ok) throw new Error(created.reasonCode);
    const exposureId = created.exposure.exposureId;
    let lastCookieToken = "";
    for (let v = 0; v < 8_000; v += 1) {
      const admitted = await runtime.admitViewer({ exposureId, viewerAccountId: `viewer-${v}` });
      if (!admitted.ok) throw new Error(admitted.reasonCode);
      const rawAdmission = new URL(admitted.admissionUrl).searchParams.get("publicToken");
      const exchanged = runtime.exchangeAccessToken({ exposureId, rawToken: rawAdmission });
      if (!exchanged.ok) throw new Error(exchanged.reasonCode);
      lastCookieToken = exchanged.rawToken;
    }
    runtime.revokeExposure(exposureId, { actorId: "actor-s3" });
    forceGc();
    forceGc();
    const retained = v8.getHeapStatistics().used_heap_size - before;

    const denied = runtime.validateAccess({ exposureId, rawToken: lastCookieToken, clientKey: "c1" });
    // An ended exposure leaves the active owner completely (d3658a389cd).
    expect(denied).toEqual({ ok: false, reasonCode: "exposure_not_found" });

    // Unmodified runtime retains all 8,000 SHA-256 hashes (~1.2-1.5 MB) in viewerTokenHashes forever.
    expect(retained).toBeLessThan(350_000);
  });
});
