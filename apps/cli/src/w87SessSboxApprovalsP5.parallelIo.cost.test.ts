import { performance } from "node:perf_hooks";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RPC_ERROR_CODES, RpcError } from "@happier-dev/protocol/rpcErrors";
import { markRpcRequestDisposition } from "@happier-dev/sync-client";
import type { ActionExecutorContext } from "@happier-dev/protocol/actions";

function delay(ms: number) { return new Promise((resolve) => setTimeout(resolve, ms)); }
function median(values: number[]) {
  const s = [...values].sort((a, b) => a - b);
  return Number(s[Math.floor(s.length / 2)]!.toFixed(3));
}

const mocks = vi.hoisted(() => ({
  // W3 boundaries
  callSessionRpc: vi.fn(),
  listExecutionRunMarkers: vi.fn(),
  reconcileRetainedExecutionRunRecords: vi.fn(),
  readRawSessionHistoryRows: vi.fn(),
  // W9 boundaries
  readProjectAccountRows: vi.fn(),
  readProjectLastOpenedMemoryMap: vi.fn(),
  listCurrentAccountMachines: vi.fn(),
  // W2b boundaries
  readAuthoringMemoryLastUsedProfile: vi.fn(),
  refreshActiveProfileCatalog: vi.fn(),
  createCliProfileStoreForOperation: vi.fn(),
  // W12 boundaries
  readdir: vi.fn(),
  resolveExternalSessionHookPhysicalTargetPath: vi.fn(),
  readAgentHookConfigurationBytes: vi.fn(),
}));

vi.mock("@/session/transport/rpc/sessionRpc", () => ({
  callSessionRpc: mocks.callSessionRpc,
}));
vi.mock("@/daemon/executionRunRegistry", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/daemon/executionRunRegistry")>(),
  listExecutionRunMarkers: mocks.listExecutionRunMarkers,
  reconcileRetainedExecutionRunRecords: mocks.reconcileRetainedExecutionRunRecords,
}));
vi.mock("@/session/services/getSessionHistory", () => ({
  readRawSessionHistoryRows: mocks.readRawSessionHistoryRows,
}));
vi.mock("@/workspaces/projectAccountRows", () => ({
  readProjectAccountRows: mocks.readProjectAccountRows,
}));
vi.mock("@/workspaces/projectLastOpenedMemory", () => ({
  readProjectLastOpenedMemoryMap: mocks.readProjectLastOpenedMemoryMap,
}));
vi.mock("@/api/machine/resolveCurrentAccountMachineTarget", () => ({
  listCurrentAccountMachines: mocks.listCurrentAccountMachines,
}));
vi.mock("@/settings/profiles/readAuthoringMemoryLastUsedProfile", () => ({
  readAuthoringMemoryLastUsedProfile: mocks.readAuthoringMemoryLastUsedProfile,
}));
vi.mock("@/settings/profiles/hydrateProfileCatalog", () => ({
  refreshActiveProfileCatalog: mocks.refreshActiveProfileCatalog,
}));
vi.mock("@/settings/profiles/profileStore", () => ({
  createCliProfileStoreForOperation: mocks.createCliProfileStoreForOperation,
  createCliProfileStore: mocks.createCliProfileStoreForOperation,
}));
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, readdir: (...args: unknown[]) => mocks.readdir(...args) };
});
vi.mock("@/session/actions/externalSessions/hookInstallationConfiguration", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/session/actions/externalSessions/hookInstallationConfiguration")>();
  return {
    ...actual,
    resolveExternalSessionHookPhysicalTargetPath: (...args: unknown[]) => mocks.resolveExternalSessionHookPhysicalTargetPath(...args),
    readAgentHookConfigurationBytes: (...args: unknown[]) => mocks.readAgentHookConfigurationBytes(...args),
  };
});

import { listExecutionRuns } from "@/session/services/executionRuns";
import { createCliProjectActionDeps } from "@/session/actions/cliActionDeps/projects";
import { createCliProfileActionExecuteV1 } from "@/session/actions/cliActionDeps/createCliProfileActionDeps";
import { createManagedSessionHookFileOperations } from "@/session/actions/externalSessions/managedSessionHookFiles";
import { createCliRolesActionDeps } from "@/session/actions/cliActionDeps/roles";
import { runWithServerHttpBaseUrl } from "@/api/client/serverHttpBaseUrl";
import { resolveAccountSettingsScopeKey } from "@/settings/accountSettings/accountSettingsScopeKey";

afterEach(() => {
  vi.clearAllMocks();
});

describe("W87 CLI Parallel I/O P5 cost contracts (Part 2: W2a, W2b, W3, W9, W12)", () => {
  it("W2a: createCliRolesActionDeps overlaps readRoleSources and readReadyAccountRoleOverrides for session callers while preserving error precedence", async () => {
    const token = `header.${Buffer.from(JSON.stringify({ sub: "acct-w87" })).toString("base64url")}.sig`;
    const runOnce = async (latencyMs: number, opts?: { failSources?: boolean; failOverrides?: boolean }) => {
      let inFlight = 0;
      let maxInFlight = 0;
      const deps = createCliRolesActionDeps(
        {
          token,
          credentials: { token, encryption: null },
          sessionId: "sess-1",
          savedSecretOperationContext: { isCurrent: async () => true },
          getCurrentSessionMetadata: () => ({}),
        } as never,
        {
          updateSessionCrewMetadata: async () => { throw new Error('No Session crew update'); },
          artifactCallerContext: (ctx) => ctx,
          callSessionActionRpc: async () => ({}),
          prepareAccountRoleOverrides: async () => {},
          readRawRoleSettings: async () => ({}),
          mutateRawAccountSettings: async () => ({ ok: true, version: 1, settings: {} }) as never,
          readAccountRoleOverrides: () => ({ status: "ready", overrides: {} }),
          readRoleSources: async () => {
            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            try {
              if (latencyMs > 0) await delay(latencyMs);
              if (opts?.failSources) throw new Error("sources_failed");
              return { status: "ready", entries: [], diagnostics: [] };
            } finally {
              inFlight -= 1;
            }
          },
          readReadyAccountRoleOverrides: async () => {
            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            try {
              if (latencyMs > 0) await delay(latencyMs);
              if (opts?.failOverrides) throw new Error("overrides_failed");
              return { status: "ready", overrides: {} };
            } finally {
              inFlight -= 1;
            }
          },
          resolveActionCallerSession: async () => ({
            sessionId: "sess-1",
            metadata: { sessionRolesV1: { v: 1, roleId: "role-missing-local", sessionRoles: {} } },
          }) as never,
          resolveAgentStartContext: async () => ({ ok: false, errorCode: "unavailable", details: { reason: "none" } }) as never,
          resolveServerRequestHeaders: () => null,
          resolveTransportForSession: async () => ({ ok: false, code: "unavailable" }),
          roleAccountLifetimeToken: 0,
          roleAccountScopeKey: "scope-w87",
          roleArtifactStore: undefined,
          sessionList: undefined,
          sessionRead: undefined,
        },
        () => ({}) as never,
      );
      const t0 = performance.now();
      const res = await deps.roleActionExecute!({
        actionId: "roles.list",
        input: {},
        context: {
          surface: "agent",
          authority: "account_automation",
          actionCaller: { kind: "session", sessionId: "sess-1", starterDepth: 0, turnDepth: 0 },
        } as ActionExecutorContext,
      });
      return { elapsed: performance.now() - t0, maxInFlight, res };
    };

    await runOnce(5);
    const times: number[] = [];
    let observedMaxInFlight = 0;
    for (let i = 0; i < 5; i++) {
      const out = await runOnce(25);
      times.push(out.elapsed);
      observedMaxInFlight = Math.max(observedMaxInFlight, out.maxInFlight);
    }
    console.log("W87_BENCH_W2A=" + JSON.stringify({ medianMs: median(times), maxInFlight: observedMaxInFlight, samples: times.map(t => Number(t.toFixed(2))) }));

    // Negative parity: when BOTH fail, readRoleSources error takes precedence over readReadyAccountRoleOverrides
    await expect(runOnce(0, { failSources: true, failOverrides: true })).rejects.toThrow("sources_failed");

    expect(observedMaxInFlight).toBeGreaterThanOrEqual(2);
  });

  it("W2b: createCliProfileActionExecuteV1 overlaps readAuthoringMemoryLastUsedProfile and readSourceSnapshot while preserving scope-retired checks", async () => {
    const token = `header.${Buffer.from(JSON.stringify({ sub: "acct-w87" })).toString("base64url")}.sig`;
    const credentials = { token, encryption: null };
    const serverHttpBaseUrl = "https://home-w87.test";
    const scopeKey = runWithServerHttpBaseUrl(serverHttpBaseUrl, () => resolveAccountSettingsScopeKey(credentials));

    const runOnce = async (latencyMs: number, opts?: { failLastUsed?: boolean; failSource?: boolean; retired?: boolean }) => {
      let inFlight = 0;
      let maxInFlight = 0;
      mocks.refreshActiveProfileCatalog.mockResolvedValue(undefined);
      mocks.readAuthoringMemoryLastUsedProfile.mockImplementation(async () => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        try {
          if (latencyMs > 0) await delay(latencyMs);
          if (opts?.failLastUsed) throw new Error("last_used_failed");
          return null;
        } finally {
          inFlight -= 1;
        }
      });
      mocks.createCliProfileStoreForOperation.mockReturnValue({
        assertCurrent: () => {},
        readCatalog: async () => ({ catalog: { status: "ready", source: "legacy", records: [] }, artifactsById: new Map() }),
        readSourceSnapshot: async () => {
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          try {
            if (latencyMs > 0) await delay(latencyMs);
            if (opts?.failSource) throw new Error("source_snapshot_failed");
            return { raw: {} };
          } finally {
            inFlight -= 1;
          }
        },
      });
      let snapshotCalls = 0;
      const execute = createCliProfileActionExecuteV1({
        credentials,
        serverId: "home-w87",
        serverHttpBaseUrl,
        operationContext: {
          isCurrent: async () => true,
          readSnapshot: () => {
            snapshotCalls += 1;
            if (opts?.retired && snapshotCalls > 4) return null;
            return { scopeKey, settings: {} };
          },
        } as never,
        callMachineAction: async () => ({}),
      });
      const t0 = performance.now();
      const res = await execute(
        { actionId: "launch_profiles.search", input: {} } as never,
        { surface: "cli", authority: "present_user" } as ActionExecutorContext,
      );
      return { elapsed: performance.now() - t0, maxInFlight, res };
    };

    await runOnce(5);
    const times: number[] = [];
    let observedMaxInFlight = 0;
    for (let i = 0; i < 5; i++) {
      const out = await runOnce(25);
      expect(out.res.ok).toBe(true);
      times.push(out.elapsed);
      observedMaxInFlight = Math.max(observedMaxInFlight, out.maxInFlight);
    }
    console.log("W87_BENCH_W2B=" + JSON.stringify({ medianMs: median(times), maxInFlight: observedMaxInFlight, samples: times.map(t => Number(t.toFixed(2))) }));

    // Negative parity: lastUsedProfile failure wins over sourceSnapshot failure
    await expect(runOnce(0, { failLastUsed: true, failSource: true })).rejects.toThrow("last_used_failed");

    expect(observedMaxInFlight).toBeGreaterThanOrEqual(2);
  });

  it("W3: listExecutionRuns fallback runs marker, transcript, and retained reads concurrently (maxInFlight >= 3) with exact error/merge parity", async () => {
    const runOnce = async (latencyMs: number, opts?: { failMarkers?: boolean; failRetained?: boolean }) => {
      let inFlight = 0;
      let maxInFlight = 0;
      mocks.callSessionRpc.mockRejectedValueOnce(
        markRpcRequestDisposition(new RpcError("RPC method not available", RPC_ERROR_CODES.METHOD_NOT_AVAILABLE), "notSent"),
      );
      mocks.listExecutionRunMarkers.mockImplementation(async () => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        try {
          if (latencyMs > 0) await delay(latencyMs);
          if (opts?.failMarkers) throw new Error("markers_boom");
          return [{
            runId: "run-marker", callId: "c1", sidechainId: "s1", happySessionId: "sess-w87",
            intent: "review", backendTarget: { kind: "builtInAgent", agentId: "codex" },
            runClass: "bounded", ioMode: "request_response", retentionPolicy: "ephemeral",
            permissionMode: "read_only", status: "succeeded", startedAtMs: 100, finishedAtMs: 150, pid: 123,
          }];
        } finally {
          inFlight -= 1;
        }
      });
      mocks.readRawSessionHistoryRows.mockImplementation(async () => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        try {
          if (latencyMs > 0) await delay(latencyMs);
          return [];
        } finally {
          inFlight -= 1;
        }
      });
      mocks.reconcileRetainedExecutionRunRecords.mockImplementation(async () => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        try {
          if (latencyMs > 0) await delay(latencyMs);
          if (opts?.failRetained) throw new Error("retained_boom");
          return [{
            state: {
              runId: "run-retained", callId: "c2", sidechainId: "s2", sessionId: "sess-w87",
              intent: "review", backendTarget: { kind: "builtInAgent", agentId: "codex" },
              runClass: "bounded", ioMode: "request_response", retentionPolicy: "ephemeral",
              permissionMode: "read_only", status: "succeeded", startedAtMs: 200, finishedAtMs: 250,
            },
          }];
        } finally {
          inFlight -= 1;
        }
      });
      const t0 = performance.now();
      const res = await listExecutionRuns({
        token: "token", sessionId: "sess-w87", mode: "plain", ctx: null, request: {},
      });
      return { elapsed: performance.now() - t0, maxInFlight, res };
    };

    await runOnce(5);
    const times: number[] = [];
    let observedMaxInFlight = 0;
    for (let i = 0; i < 5; i++) {
      const out = await runOnce(25);
      expect(out.res.ok).toBe(true);
      if (out.res.ok) {
        expect((out.res.data as { runs: Array<{ runId: string }> }).runs.map(r => r.runId)).toEqual(["run-retained", "run-marker"]);
      }
      times.push(out.elapsed);
      observedMaxInFlight = Math.max(observedMaxInFlight, out.maxInFlight);
    }
    console.log("W87_BENCH_W3=" + JSON.stringify({ medianMs: median(times), maxInFlight: observedMaxInFlight, samples: times.map(t => Number(t.toFixed(2))) }));

    // Negative parity: when BOTH markers and retained throw, marker error propagates first
    await expect(runOnce(0, { failMarkers: true, failRetained: true })).rejects.toThrow("markers_boom");

    expect(observedMaxInFlight).toBeGreaterThanOrEqual(3);
  });

  it("W9: projectsList overlaps readProjectAccountRows, readProjectLastOpenedMemoryMap, and listCurrentAccountMachines and indexes machines in O(1)", async () => {
    const token = `header.${Buffer.from(JSON.stringify({ sub: "acct-w87" })).toString("base64url")}.sig`;
    const nowMs = Date.now();
    const machines = Array.from({ length: 120 }, (_, i) => ({
      id: `mach-${i}`,
      active: i % 2 === 0,
      activeAt: nowMs,
      revokedAt: null,
      replacedByMachineId: null,
    }));
    const workspaceRefs = Array.from({ length: 60 }, (_, i) => ({
      v: 1,
      id: `ws-${i}`,
      serverId: "home-w87",
      machineId: `mach-${i * 2}`,
      rootPath: `/work/p-${i}`,
      projectKey: `proj-${i}`,
      displayName: `Project ${i}`,
      createdAtMs: 1000,
      updatedAtMs: 1000,
    }));

    const runOnce = async (latencyMs: number, opts?: { failMachines?: boolean; failRows?: boolean }) => {
      let inFlight = 0;
      let maxInFlight = 0;
      mocks.readProjectAccountRows.mockImplementation(async () => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        try {
          if (latencyMs > 0) await delay(latencyMs);
          if (opts?.failRows) throw new Error("rows_boom");
          return { workspaceRefs, organizations: [] };
        } finally {
          inFlight -= 1;
        }
      });
      mocks.readProjectLastOpenedMemoryMap.mockImplementation(async () => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        try {
          if (latencyMs > 0) await delay(latencyMs);
          return new Map([[`home-w87::proj-0`, nowMs - 1000]]);
        } finally {
          inFlight -= 1;
        }
      });
      mocks.listCurrentAccountMachines.mockImplementation(async () => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        try {
          if (latencyMs > 0) await delay(latencyMs);
          if (opts?.failMachines) throw new Error("machines_unavailable");
          return machines;
        } finally {
          inFlight -= 1;
        }
      });

      const deps = createCliProjectActionDeps(
        {
          token,
          credentials: { token, encryption: null },
          serverId: "home-w87",
          serverHttpBaseUrl: "https://home-w87.test",
        },
        {
          admitProjectRows: async () => ({
            ok: true as const,
            input: {
              credentials: { token, encryption: null },
              token,
              signal: undefined,
            },
            assertCurrent: async () => {},
          }),
          resolveProjectHomeIdentity: async () => "home-w87",
          projectHomeId: "home-w87",
          todoHomeBaseUrl: "https://home-w87.test",
          todoHomeServerId: "home-w87",
          homeAccountId: "acct-w87",
          callMachineAction: async () => ({}),
        } as never,
      );
      const t0 = performance.now();
      const res = await deps.projectsList!({ serverId: "home-w87", includeUnlisted: true }, { surface: "cli", authority: "present_user" });
      return { elapsed: performance.now() - t0, maxInFlight, res };
    };

    await runOnce(5);
    const times: number[] = [];
    let observedMaxInFlight = 0;
    for (let i = 0; i < 5; i++) {
      const out = await runOnce(25);
      const listRes = out.res as { items: Array<{ reachable: boolean | null }> };
      expect(listRes.items.length).toBe(60);
      expect(listRes.items.every(item => item.reachable === true)).toBe(true);
      times.push(out.elapsed);
      observedMaxInFlight = Math.max(observedMaxInFlight, out.maxInFlight);
    }
    console.log("W87_BENCH_W9=" + JSON.stringify({ medianMs: median(times), maxInFlight: observedMaxInFlight, samples: times.map(t => Number(t.toFixed(2))) }));

    // Negative parity: machine listing failure degrades reachable -> null without failing projectsList
    const degraded = await runOnce(0, { failMachines: true });
    expect((degraded.res as { items: Array<{ reachable: boolean | null }> }).items.every(item => item.reachable === null)).toBe(true);
    // Negative parity: rows failure propagates
    await expect(runOnce(0, { failRows: true })).rejects.toThrow("rows_boom");

    expect(observedMaxInFlight).toBeGreaterThanOrEqual(3);
  });

  it("W12: createManagedSessionHookFileOperations.list() reads hook locations and config files concurrently while preserving deterministic order and fail-closed errors", async () => {
    const runList = async (latencyMs: number, opts?: { badJsonIndex?: number; abort?: boolean }) => {
      let inFlight = 0;
      let maxInFlight = 0;
      const controller = new AbortController();
      if (opts?.abort) controller.abort(new Error("hooks_aborted"));

      mocks.readdir.mockImplementation(async (dirPath: string) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        try {
          if (latencyMs > 0) await delay(latencyMs);
          if (dirPath === "/hooks/managed") {
            return [
              { name: "b.json", isFile: () => true },
              { name: "a.json", isFile: () => true },
            ];
          }
          if (dirPath === "/hooks/plugin") {
            return [
              { name: "p1.json", isFile: () => true },
              { name: "p2.json", isFile: () => true },
            ];
          }
          return [];
        } finally {
          inFlight -= 1;
        }
      });
      mocks.resolveExternalSessionHookPhysicalTargetPath.mockImplementation(async (p: string) => p);
      mocks.readAgentHookConfigurationBytes.mockImplementation(async (p: string) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        try {
          if (latencyMs > 0) await delay(latencyMs);
          if (opts?.badJsonIndex !== undefined && p.includes("a.json")) {
            return { kind: "found", bytes: Buffer.from("{bad-json") };
          }
          const label = p.split("/").pop()!.replace(".json", "");
          return { kind: "found", bytes: Buffer.from(JSON.stringify({ hooks: [{ name: label, event: "Stop" }] })) };
        } finally {
          inFlight -= 1;
        }
      });

      const ops = createManagedSessionHookFileOperations({
        launchScope: { cwd: "/work", env: {} },
        definition: {
          locations: () => [
            { kind: "file", path: "/hooks/workspace.json", scope: "workspace" },
            { kind: "directory", path: "/hooks/managed", scope: "managed" },
            { kind: "directory", path: "/hooks/plugin", scope: "plugin" },
          ],
          readDocument(doc) {
            if (!doc || typeof doc !== "object" || Array.isArray(doc) || !Array.isArray((doc as { hooks?: unknown }).hooks)) return null;
            return ((doc as { hooks: Array<{ name: string; event: string }> }).hooks).map((h, idx) => ({
              key: String(idx), name: h.name, event: h.event, definition: h,
            }));
          },
        },
      });
      const t0 = performance.now();
      const res = await ops.list({ signal: controller.signal });
      return { elapsed: performance.now() - t0, maxInFlight, res };
    };

    await runList(5);
    const times: number[] = [];
    let observedMaxInFlight = 0;
    for (let i = 0; i < 5; i++) {
      const out = await runList(25);
      expect(out.res.ok).toBe(true);
      if (out.res.ok) {
        // Exact deterministic order: workspace.json, then managed (a.json sorted before b.json), then plugin (p1.json, p2.json)
        expect(out.res.hooks.map(h => h.name)).toEqual(["workspace", "a", "b", "p1", "p2"]);
      }
      times.push(out.elapsed);
      observedMaxInFlight = Math.max(observedMaxInFlight, out.maxInFlight);
    }
    console.log("W87_BENCH_W12=" + JSON.stringify({ medianMs: median(times), maxInFlight: observedMaxInFlight, samples: times.map(t => Number(t.toFixed(2))) }));

    // One malformed file is shown as unreadable and hides no other hook; aborted returns canceled
    expect((await runList(0, { badJsonIndex: 0 })).res).toMatchObject({ ok: true, hooks: expect.arrayContaining([
      expect.objectContaining({ readOnlyReason: "unreadable" }), expect.objectContaining({ name: "p2" })]) });
    expect((await runList(0, { abort: true })).res).toMatchObject({ ok: false, diagnostic: { code: "canceled" } });

    // Cost contract: 5 hook config files read concurrently (maxInFlight >= 5, was 1)
    expect(observedMaxInFlight).toBeGreaterThanOrEqual(5);
  });
});
