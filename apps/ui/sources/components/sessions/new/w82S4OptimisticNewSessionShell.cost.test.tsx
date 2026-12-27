import * as React from "react";
import { Platform } from "react-native";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, standardCleanup } from "@/dev/testkit";
import type { ServerCredentialAccountScopeBinding } from "@/sync/domains/scope/useServerCredentialAccountScopes";
import type { ScmWorkingSnapshot } from "@/sync/domains/state/storageTypes";

const rpcCalls = vi.hoisted(() => [] as Array<{ machineId: string; method: string; signal?: AbortSignal }>);
vi.mock("@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc", () => ({
  machineRpcWithServerScope: (req: { machineId: string; method: string; signal?: AbortSignal }) => {
    rpcCalls.push(req);
    if (req.method.includes("directoryPreflight") || req.method.includes("directory")) {
      return Promise.resolve({
        ok: true,
        directory: "/repo",
        directoryKind: "path",
        directoryCreationRequired: false,
        checkout: null,
      });
    }
    return new Promise((_res, rej) => req.signal?.addEventListener("abort", () => rej(new Error("aborted")), { once: true }));
  },
}));

const scmMocks = vi.hoisted(() => ({
  readCached: vi.fn(),
  fetchSnapshot: vi.fn(),
  readEnrichment: vi.fn(() => null),
  fetchEnrichment: vi.fn(async () => null),
}));
vi.mock("@/scm/scmRepositoryService", async () => {
  const actual = await vi.importActual<typeof import("@/scm/scmRepositoryService")>("@/scm/scmRepositoryService");
  return {
    ...actual,
    scmRepositoryService: {
      readCachedSnapshotForMachinePath: scmMocks.readCached,
      fetchSnapshotForMachinePath: scmMocks.fetchSnapshot,
      readCachedWorktreesEnrichment: scmMocks.readEnrichment,
      fetchWorktreesEnrichment: scmMocks.fetchEnrichment,
    },
  };
});

vi.mock("expo-router/build/react-navigation/native/index", async (importOriginal) => ({
  ...await importOriginal<typeof import("expo-router/build/react-navigation/native/index")>(),
  useIsFocused: () => true,
  useFocusEffect: () => {},
}));

const listArtifactsMock = vi.hoisted(() => vi.fn(async () => ({ artifacts: [{ id: "art-1" }] })));
vi.mock("@/hooks/server/useFeatureDecision", () => ({
  useFeatureDecision: () => ({ state: "enabled" }),
}));
vi.mock("@/sync/http/client", () => ({
  createServerFetchAtEndpoint: () => vi.fn(),
}));
vi.mock("@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope", () => ({
  createServerRequestForServerAccountScope: () => vi.fn(),
}));
vi.mock("@/sync/api/ephemeralRunner/runnerActivationClient", () => ({
  createRunnerActivationClient: () => ({ listArtifacts: listArtifactsMock }),
}));

import { useNewSessionIntent } from "./hooks/screenModel/useNewSessionIntent";
import { useNewSessionDirectoryPreflight } from "./hooks/screenModel/useNewSessionDirectoryPreflight";
import { useNewSessionRepoScmSnapshot } from "./hooks/screenModel/useNewSessionRepoScmSnapshot";
import { useTemporaryComputerAvailability } from "./hooks/useTemporaryComputerAvailability";

function installManualRaf() {
  (Platform as { OS: string }).OS = "web";
  const queue = new Map<number, FrameRequestCallback>();
  let nextId = 1;
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    const id = nextId++;
    queue.set(id, cb);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    queue.delete(id);
  });
  return {
    pendingCount: () => queue.size,
    flushOneFrame: async () => {
      const entries = [...queue.entries()];
      queue.clear();
      await act(async () => {
        for (const [, cb] of entries) cb(16);
        await Promise.resolve();
      });
    },
  };
}

const fakeBinding = {
  serverId: "server-1",
  accountId: "account-1",
  scope: "server-1:account-1",
  revision: 1,
  isCurrent: () => true,
} as unknown as ServerCredentialAccountScopeBinding;

describe("W82-S4 zero-RPC optimistic New-Session composer shell cost contracts", () => {
  afterEach(async () => {
    rpcCalls.length = 0;
    scmMocks.readCached.mockReset();
    scmMocks.fetchSnapshot.mockReset();
    listArtifactsMock.mockClear();
    (Platform as { OS: string }).OS = "ios";
    vi.unstubAllGlobals();
    await standardCleanup();
  });

  it("defers DAEMON_SESSION_CREATION_INTENT RPC past first paint and cancels if unmounted before paint", async () => {
    const raf = installManualRaf();
    const hook = await renderHook(useNewSessionIntent, {
      initialProps: { machineId: "m-1", binding: fakeBinding, enabled: true },
    });
    // Frame 1: ZERO RPCs before initial composer paint!
    expect(rpcCalls).toHaveLength(0);
    await raf.flushOneFrame();
    expect(rpcCalls).toHaveLength(1);
    await hook.unmount();

    // Unmount before paint -> 0 RPCs ever sent
    rpcCalls.length = 0;
    const quick = await renderHook(useNewSessionIntent, {
      initialProps: { machineId: "m-2", binding: fakeBinding, enabled: true },
    });
    expect(rpcCalls).toHaveLength(0);
    await quick.unmount();
    await raf.flushOneFrame();
    expect(rpcCalls).toHaveLength(0);
  });

  it("renders cached SCM snapshot immediately on frame 1 with 0 live git RPCs before first paint", async () => {
    const raf = installManualRaf();
    const cached = {
      projectKey: "m-1:/repo", fetchedAt: 1,
      repo: { isRepo: true, rootPath: "/repo", backendId: "git", mode: ".git", worktrees: [] },
      capabilities: {}, branch: { head: "main", upstream: null, ahead: 0, behind: 0, detached: false },
      stashCount: 0, hasConflicts: false, entries: [], totals: {},
    } as unknown as ScmWorkingSnapshot;
    scmMocks.readCached.mockReturnValue(cached);
    scmMocks.fetchSnapshot.mockResolvedValue(cached);

    const hook = await renderHook(() => useNewSessionRepoScmSnapshot({
      serverId: "server-1", machineId: "m-1", path: "/repo", enabled: true,
    }));
    // Cached chip data visible immediately on frame 1 (0 flash!), 0 live RPCs!
    expect(hook.getCurrent().snapshot).toBe(cached);
    expect(scmMocks.fetchSnapshot).toHaveBeenCalledTimes(0);

    await raf.flushOneFrame();
    expect(scmMocks.fetchSnapshot).toHaveBeenCalledTimes(1);
    await hook.unmount();
  });

  it("defers directory preflight RPC past first paint while staying fail-closed (ready: false)", async () => {
    const raf = installManualRaf();
    const hook = await renderHook(useNewSessionDirectoryPreflight, {
      initialProps: { machineId: "m-1", binding: fakeBinding, enabled: true, requesterReady: true, path: "/repo" },
    });
    // Frame 1: fail-closed pending, 0 RPCs!
    expect(hook.getCurrent()).toEqual({ ready: false, code: null });
    expect(rpcCalls).toHaveLength(0);

    await raf.flushOneFrame();
    expect(rpcCalls).toHaveLength(1);
    expect(hook.getCurrent()).toEqual({ ready: true, code: null });
    await hook.unmount();
  });

  it("defers Temporary Computer artifact list HTTP fetch past first paint", async () => {
    const raf = installManualRaf();
    const hook = await renderHook(() => useTemporaryComputerAvailability({
      serverId: "server-1",
      accountScope: { serverId: "server-1", accountId: "account-1" } as any,
      profile: {
        id: "server-1", serverUrl: "https://home.test",
        homeConnectionDescriptor: { homeServerIdentityId: "home-id-1" },
      } as any,
      interactive: true,
      enabled: true,
    }));
    expect(hook.getCurrent().status).toBe("loading");
    expect(listArtifactsMock).toHaveBeenCalledTimes(0);

    await raf.flushOneFrame();
    expect(listArtifactsMock).toHaveBeenCalledTimes(1);
    expect(hook.getCurrent().status).toBe("available");
    await hook.unmount();
  });
});
