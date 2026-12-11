import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const fsState = vi.hoisted(() => ({
  openDelayMs: 0,
  unlinkDelayMs: 0,
  lstatDelayMs: 0,
  openInFlight: 0,
  openMaxInFlight: 0,
  unlinkInFlight: 0,
  unlinkMaxInFlight: 0,
  lstatInFlight: 0,
  lstatMaxInFlight: 0,
  lstatCalls: [] as string[],
  reset() {
    this.openDelayMs = 0;
    this.unlinkDelayMs = 0;
    this.lstatDelayMs = 0;
    this.openInFlight = 0;
    this.openMaxInFlight = 0;
    this.unlinkInFlight = 0;
    this.unlinkMaxInFlight = 0;
    this.lstatInFlight = 0;
    this.lstatMaxInFlight = 0;
    this.lstatCalls = [];
  },
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  return {
    ...actual,
    open: vi.fn(async (...args: Parameters<typeof actual.open>) => {
      if (fsState.openDelayMs > 0) {
        fsState.openInFlight += 1;
        fsState.openMaxInFlight = Math.max(fsState.openMaxInFlight, fsState.openInFlight);
        try {
          await sleep(fsState.openDelayMs);
          return await actual.open(...args);
        } finally {
          fsState.openInFlight -= 1;
        }
      }
      return actual.open(...args);
    }),
    unlink: vi.fn(async (...args: Parameters<typeof actual.unlink>) => {
      if (fsState.unlinkDelayMs > 0) {
        fsState.unlinkInFlight += 1;
        fsState.unlinkMaxInFlight = Math.max(fsState.unlinkMaxInFlight, fsState.unlinkInFlight);
        try {
          await sleep(fsState.unlinkDelayMs);
          return await actual.unlink(...args);
        } finally {
          fsState.unlinkInFlight -= 1;
        }
      }
      return actual.unlink(...args);
    }),
    rm: vi.fn(async (...args: Parameters<typeof actual.rm>) => {
      if (fsState.unlinkDelayMs > 0) {
        fsState.unlinkInFlight += 1;
        fsState.unlinkMaxInFlight = Math.max(fsState.unlinkMaxInFlight, fsState.unlinkInFlight);
        try {
          await sleep(fsState.unlinkDelayMs);
          return await actual.rm(...args);
        } finally {
          fsState.unlinkInFlight -= 1;
        }
      }
      return actual.rm(...args);
    }),
    lstat: vi.fn(async (...args: Parameters<typeof actual.lstat>) => {
      const target = String(args[0]);
      if (fsState.lstatDelayMs > 0) {
        fsState.lstatCalls.push(target);
        fsState.lstatInFlight += 1;
        fsState.lstatMaxInFlight = Math.max(fsState.lstatMaxInFlight, fsState.lstatInFlight);
        try {
          await sleep(fsState.lstatDelayMs);
          return await actual.lstat(...args);
        } finally {
          fsState.lstatInFlight -= 1;
        }
      }
      return actual.lstat(...args);
    }),
  };
});

const obsState = vi.hoisted(() => ({
  admitDelayMs: 0,
  admitInFlight: 0,
  admitMaxInFlight: 0,
  discoverDelayMs: 0,
  discoverInFlight: 0,
  discoverMaxInFlight: 0,
  totalInFlight: 0,
  totalMaxInFlight: 0,
  candidates: [] as Array<{ agentId: string; source: { kind: string; id: string }; refusal?: unknown }>,
}));

vi.mock("@/session/external/configuredSourceMaterializer", () => ({
  materializeConfiguredExternalSessionSourceCandidates: vi.fn(() => obsState.candidates),
  resolveConfiguredExternalSessionSourceAtAdmission: vi.fn(async (input: { agentId: string; source: { id: string } }) => {
    obsState.admitInFlight += 1;
    obsState.admitMaxInFlight = Math.max(obsState.admitMaxInFlight, obsState.admitInFlight);
    obsState.totalInFlight += 1;
    obsState.totalMaxInFlight = Math.max(obsState.totalMaxInFlight, obsState.totalInFlight);
    try {
      await new Promise((r) => setTimeout(r, obsState.admitDelayMs));
      return { ok: true, sourceKey: `src:${input.source.id}` };
    } finally {
      obsState.admitInFlight -= 1;
      obsState.totalInFlight -= 1;
    }
  }),
  configuredExternalSessionSourcesUseConnectedProfiles: vi.fn(() => false),
}));

vi.mock("@/usage/collector/nativeUsageSourceDiscovery", () => ({
  discoverNativeUsageSourceMetadata: vi.fn(async () => {
    obsState.discoverInFlight += 1;
    obsState.discoverMaxInFlight = Math.max(obsState.discoverMaxInFlight, obsState.discoverInFlight);
    obsState.totalInFlight += 1;
    obsState.totalMaxInFlight = Math.max(obsState.totalMaxInFlight, obsState.totalInFlight);
    try {
      await new Promise((r) => setTimeout(r, obsState.discoverDelayMs));
      return [];
    } finally {
      obsState.discoverInFlight -= 1;
      obsState.totalInFlight -= 1;
    }
  }),
  resolveNativeUsageSourceMetadata: vi.fn(),
}));

import { createDayPartitionedJsonl } from "./persistence/dayPartitionedJsonl";
import { INITIAL_MEMORY_INVENTORY_STATE, refreshMemoryInventoryOnce } from "./memory/inventory/refreshMemoryInventory";
import { discoverMemoryExternalTranscriptSources } from "./memory/externalTranscriptObservation";
import { createSidecarCdpDiagnosticsEventSource } from "./browser/sidecar/diagnostics/cdpEventSource";
import { resolveAgentIsolationEffectIntentResult } from "./agentIsolation/effectIntent";
import { createAgentIsolationEffectsBoundary } from "./agentIsolation/agentIsolationEffects.testkit";

const tempDirs: string[] = [];
afterEach(async () => {
  fsState.reset();
  obsState.admitDelayMs = 0;
  obsState.admitInFlight = 0;
  obsState.admitMaxInFlight = 0;
  obsState.discoverDelayMs = 0;
  obsState.discoverInFlight = 0;
  obsState.discoverMaxInFlight = 0;
  obsState.totalInFlight = 0;
  obsState.totalMaxInFlight = 0;
  obsState.candidates = [];
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("W87 Pass #5 Daemon Sequential-to-Parallel Cost Contracts", () => {
  it("W1 dayPartitionedJsonl: overlaps read and pruneOlderThan across day partitions while preserving chronological order and symlink refusal", async () => {
    const root = await mkdtemp(join(tmpdir(), "w87-day-jsonl-"));
    tempDirs.push(root);
    const directory = join(root, "journal");
    await mkdir(directory, { mode: 0o700 });
    const store = await createDayPartitionedJsonl({
      directory,
      prefix: "events",
      durability: "cache",
      nowMs: () => Date.UTC(2026, 9, 25, 12),
      timestamp: (row: { at: number; dayIndex: number }) => row.at,
      parse: (value) => {
        if (typeof value !== "object" || value === null || !("at" in value) || !("dayIndex" in value)) return null;
        return { at: Number(value.at), dayIndex: Number(value.dayIndex) };
      },
    });
    for (let i = 1; i <= 10; i += 1) {
      await store.append({ at: Date.UTC(2026, 9, i, 6), dayIndex: i });
    }

    fsState.reset();
    fsState.openDelayMs = 20;
    const records = await store.read(0);
    expect(records.map((r) => r.dayIndex)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(fsState.openMaxInFlight).toBeGreaterThanOrEqual(4);

    fsState.reset();
    fsState.unlinkDelayMs = 20;
    await store.pruneOlderThan(10);
    expect(fsState.unlinkMaxInFlight).toBeGreaterThanOrEqual(4);
    expect(await store.read(0)).toEqual([]);

    if (process.platform !== "win32") {
      const ext = join(root, "ext");
      await writeFile(ext, "{\"at\":1,\"dayIndex\":99}\n", { mode: 0o600 });
      await symlink(ext, join(directory, "events-2026-10-20.jsonl"));
      await expect(store.read(0)).rejects.toThrow(/symbolic link/);
    }
  });

  it("W2 refreshMemoryInventoryOnce: overlaps active & archived scope fetches, preserves exact active-then-archived dedupe order, and aborts sibling on error", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const result = await refreshMemoryInventoryOnce({
      backfillPolicy: "last_30_days",
      includeArchivedSessions: true,
      enabledAtMs: 0,
      pageLimit: 50,
      nowMs: Date.UTC(2026, 9, 20),
      state: INITIAL_MEMORY_INVENTORY_STATE,
      seenSessionIds: new Set(),
      fetchSessionsPage: async ({ scope }) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        try {
          await new Promise((r) => setTimeout(r, scope === "active" ? 30 : 10));
          if (scope === "active") {
            return {
              sessions: [
                { id: "s-shared", seq: 5, updatedAt: Date.UTC(2026, 9, 19) },
                { id: "s-active", seq: 2, updatedAt: Date.UTC(2026, 9, 18) },
              ],
              hasNext: false,
              nextCursor: null,
            } as any;
          }
          return {
            sessions: [
              { id: "s-shared", seq: 99, updatedAt: Date.UTC(2026, 9, 17), archivedAt: Date.UTC(2026, 9, 18) },
              { id: "s-archived", seq: 3, updatedAt: Date.UTC(2026, 9, 16), archivedAt: Date.UTC(2026, 9, 18) },
            ],
            hasNext: false,
            nextCursor: null,
          } as any;
        } finally {
          inFlight -= 1;
        }
      },
    });
    expect(maxInFlight).toBe(2);
    expect(result.sessionIds).toEqual(["s-shared", "s-active", "s-archived"]);
    expect(result.observedSeqBySessionId.get("s-shared")).toBe(5);

    // Linked abort parity: when active fails, sibling archived signal is aborted immediately.
    let siblingAborted = false;
    await expect(refreshMemoryInventoryOnce({
      backfillPolicy: "last_30_days",
      includeArchivedSessions: true,
      enabledAtMs: 0,
      pageLimit: 50,
      nowMs: Date.UTC(2026, 9, 20),
      state: INITIAL_MEMORY_INVENTORY_STATE,
      seenSessionIds: new Set(),
      fetchSessionsPage: async ({ scope, signal }) => {
        if (scope === "active") {
          await new Promise((r) => setTimeout(r, 10));
          throw new Error("active_scope_failed");
        }
        return await new Promise((_resolve, reject) => {
          signal?.addEventListener("abort", () => {
            siblingAborted = true;
            reject(signal.reason ?? new Error("aborted"));
          }, { once: true });
        });
      },
    })).rejects.toThrow("active_scope_failed");
    expect(siblingAborted).toBe(true);
  });

  it("W3 discoverMemoryExternalTranscriptSources: deduplicates resolveBoundary per agentId and overlaps candidate admission with native discovery", async () => {
    obsState.admitDelayMs = 25;
    obsState.discoverDelayMs = 25;
    obsState.candidates = [
      { agentId: "claude", source: { kind: "c", id: "1" } },
      { agentId: "claude", source: { kind: "c", id: "2" } },
      { agentId: "codex", source: { kind: "x", id: "3" } },
      { agentId: "codex", source: { kind: "x", id: "4" } },
      { agentId: "gemini", source: { kind: "g", id: "5" } },
      { agentId: "pi", source: { kind: "p", id: "6" } },
    ];
    const resolveBoundary = vi.fn(async (agentId: string) => {
      await new Promise((r) => setTimeout(r, 15));
      return { catalogEntry: { id: agentId } } as never;
    });

    const out = await discoverMemoryExternalTranscriptSources({
      agents: [],
      account: { connectedServicesV2: [] },
      configuredSettings: {},
      activeServerId: "srv",
      activeServerDir: "/tmp",
      resolveBoundary,
    } as never);

    expect(resolveBoundary).toHaveBeenCalledTimes(4);
    expect(obsState.admitMaxInFlight).toBeGreaterThanOrEqual(4);
    expect(obsState.totalMaxInFlight).toBeGreaterThanOrEqual(5);
    expect([...out.configuredSourceKeys]).toEqual([
      JSON.stringify(["claude", "src:1"]),
      JSON.stringify(["claude", "src:2"]),
      JSON.stringify(["codex", "src:3"]),
      JSON.stringify(["codex", "src:4"]),
      JSON.stringify(["gemini", "src:5"]),
      JSON.stringify(["pi", "src:6"]),
    ]);
  });

  it("W4 cdpEventSource: dispatches CDP domain enables concurrently and overlaps publishTitle + publishStorage while preserving deterministic event order", async () => {
    let domainInFlight = 0;
    let domainMaxInFlight = 0;
    let evalInFlight = 0;
    let evalMaxInFlight = 0;
    const events: unknown[] = [];

    const transport = {
      dispatchPageCommand: vi.fn(async (cmd: { method: string; params?: { expression?: string } }) => {
        if (cmd.method.endsWith(".enable")) {
          domainInFlight += 1;
          domainMaxInFlight = Math.max(domainMaxInFlight, domainInFlight);
          try {
            const delay = cmd.method === "Runtime.enable" ? 30 : 10;
            await new Promise((r) => setTimeout(r, delay));
            return {};
          } finally {
            domainInFlight -= 1;
          }
        }
        if (cmd.method === "Runtime.evaluate") {
          evalInFlight += 1;
          evalMaxInFlight = Math.max(evalMaxInFlight, evalInFlight);
          try {
            await new Promise((r) => setTimeout(r, 20));
            if (cmd.params?.expression === "document.title") {
              return { result: { value: "My Page" } };
            }
            return { result: { value: [{ storageType: "localStorage", keys: ["k1"] }] } };
          } finally {
            evalInFlight -= 1;
          }
        }
        return {};
      }),
      subscribeCdpEvents: vi.fn(() => () => {}),
    };

    const source = createSidecarCdpDiagnosticsEventSource({
      sourceId: "src-1",
      pageHandle: { targetId: "t-1" },
      transport,
      now: () => 1000,
    });
    const sub = source.start({
      onCdpEvent: (e) => events.push(e.event),
      onUnavailable: vi.fn(),
    });
    await vi.waitFor(() => {
      expect(events.some((e) => (e as { kind?: string }).kind === "page.info")).toBe(true);
      expect(events.some((e) => (e as { kind?: string }).kind === "storage.keyInventory")).toBe(true);
    }, { timeout: 2000 });
    sub.stop();

    expect(domainMaxInFlight).toBeGreaterThanOrEqual(3);
    expect(evalMaxInFlight).toBe(2);
    const availableFamilies = events
      .filter((e) => (e as { kind?: string }).kind === "diagnostics.available")
      .map((e) => (e as { family: string }).family);
    expect(availableFamilies).toEqual(["network", "console", "pageError", "pageInfo"]);
  });

  it("W4 cdpEventSource: emits page.info strictly before storage.keyInventory when title probe is slower than storage probe while keeping probes overlapped and honoring dirty follow-ups", async () => {
    let evalInFlight = 0;
    let evalMaxInFlight = 0;
    let storageProbeCount = 0;
    const events: Array<{ kind: string; title?: string; keys?: readonly string[] }> = [];
    let notifyCdpEvent: ((notification: { method: string; params?: Record<string, unknown> }) => void) | null = null;

    const transport = {
      dispatchPageCommand: vi.fn(async (cmd: { method: string; params?: { expression?: string } }) => {
        if (cmd.method.endsWith(".enable")) {
          return {};
        }
        if (cmd.method === "Runtime.evaluate") {
          evalInFlight += 1;
          evalMaxInFlight = Math.max(evalMaxInFlight, evalInFlight);
          try {
            if (cmd.params?.expression === "document.title") {
              await new Promise((r) => setTimeout(r, 35));
              return { result: { value: "Slow Title" } };
            }
            storageProbeCount += 1;
            const probeNum = storageProbeCount;
            await new Promise((r) => setTimeout(r, 5));
            if (probeNum === 1) {
              // Trigger a DOMStorage change while startup title probe is still in flight
              setTimeout(() => {
                notifyCdpEvent?.({ method: "DOMStorage.domStorageItemUpdated", params: {} });
              }, 5);
              return { result: { value: [{ storageType: "localStorage", keys: ["k1"] }] } };
            }
            return { result: { value: [{ storageType: "localStorage", keys: ["k1", "k2"] }] } };
          } finally {
            evalInFlight -= 1;
          }
        }
        return {};
      }),
      subscribeCdpEvents: vi.fn((listener: (notification: { method: string; params?: Record<string, unknown> }) => void) => {
        notifyCdpEvent = listener;
        return () => {
          notifyCdpEvent = null;
        };
      }),
    };

    const source = createSidecarCdpDiagnosticsEventSource({
      sourceId: "src-order",
      pageHandle: { targetId: "t-order" },
      transport,
      now: () => 1000,
    });
    const sub = source.start({
      onCdpEvent: (e) => events.push(e.event as { kind: string; title?: string; keys?: readonly string[] }),
      onUnavailable: vi.fn(),
    });
    await vi.waitFor(() => {
      const storageEvents = events.filter((e) => e.kind === "storage.keyInventory");
      expect(events.some((e) => e.kind === "page.info")).toBe(true);
      expect(storageEvents.length).toBeGreaterThanOrEqual(2);
    }, { timeout: 2000 });
    sub.stop();

    expect(evalMaxInFlight).toBeGreaterThanOrEqual(2);
    const pageInfoIdx = events.findIndex((e) => e.kind === "page.info");
    const firstStorageIdx = events.findIndex((e) => e.kind === "storage.keyInventory");
    expect(pageInfoIdx).toBeGreaterThanOrEqual(0);
    expect(firstStorageIdx).toBeGreaterThan(pageInfoIdx);
    const storageEvents = events.filter((e) => e.kind === "storage.keyInventory");
    expect(storageEvents[0]?.keys).toEqual(["k1"]);
    expect(storageEvents[1]?.keys).toEqual(["k1", "k2"]);
  });

  it.skipIf(process.platform === "win32")("W5 effectIntent: deduplicates shared ancestor lstat calls across workspace roots and overlaps unique ancestor lstats", async () => {
    const root = await mkdtemp(join(tmpdir(), "w87-effect-intent-"));
    tempDirs.push(root);
    const base = join(root, "a", "b", "c");
    const workspaces = await Promise.all(
      Array.from({ length: 6 }, async (_, i) => {
        const dir = join(base, `repo-${i}`, "nested");
        await mkdir(dir, { recursive: true });
        return { rootId: `ws-${i}`, path: dir };
      }),
    );

    const boundary = createAgentIsolationEffectsBoundary({
      installationId: "inst-1",
      installedCli: "/opt/happier/current/happier",
      readRoots: () => workspaces,
      readSessionsToReplace: () => 0,
      publishStatus: async () => {},
    });

    fsState.reset();
    fsState.lstatDelayMs = 15;
    const result = await resolveAgentIsolationEffectIntentResult(true, boundary.effects);
    expect(result.kind).toBe("ready");

    // Shared ancestors (root, a, b, c and everything above tmpdir) must be lstatted ONCE, not 6x!
    const baseCalls = fsState.lstatCalls.filter((p) => p === base);
    expect(baseCalls).toHaveLength(1);
    expect(fsState.lstatMaxInFlight).toBeGreaterThanOrEqual(4);
  });
});
