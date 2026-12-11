import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("react-native", async () =>
  (await import("@/dev/testkit/mocks/reactNative")).createReactNativeWebMock(),
);
vi.mock("react-native-unistyles", async () =>
  (await import("@/dev/testkit/mocks/unistyles")).createUnistylesMock(),
);
vi.mock("@/sync/domains/state/browserRecordStorage", async () =>
  (await import("@/dev/testkit/mocks/browserRecordStorage")).createBrowserRecordStorageModuleMock(),
);
vi.mock("@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc", () => ({
  machineRpcWithServerScope: vi.fn(async () => ({ v: 3, existingState: true })),
}));

import { renderHook } from "@/dev/testkit";
import { replayHomeCredentialMutation } from "@/auth/storage/tokenStorage";
import * as homeAccountChange from "@/sync/runtime/orchestration/homeAccountChange";
import FontFaceObserver from "@/platform/shims/fontFaceObserverWebShim";
import {
  applyConnectedAccountCatalogSnapshot,
  getConnectedAccountCatalogSnapshot,
  resetConnectedAccountCatalogSnapshotsForTests,
} from "@/sync/store/settings/connectedAccountCatalogSnapshot";
import {
  applyMcpServerCatalogSnapshot,
  getMcpServerCatalogSnapshot,
  resetMcpServerCatalogSnapshotsForTests,
} from "@/sync/store/settings/mcpServerCatalogSnapshot";
import {
  resetSessionHandoffExistingStateAvailabilityCacheForTests,
  useSessionHandoffExistingStateAvailability,
} from "@/sync/domains/sessionHandoff/useSessionHandoffExistingStateAvailability";
import {
  getLeavingSessionsEntry,
  resetLeavingSessionsResourceForTests,
  retireLeavingSessions,
} from "@/sync/domains/session/retention/leavingSessionsResource";
import * as serverRuntime from "@/sync/domains/server/serverRuntime";
import { machineRpcWithServerScope } from "@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc";

async function forceGcAndSettle(): Promise<void> {
  for (let i = 0; i < 4; i += 1) {
    global.gc?.();
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  }
  global.gc?.();
}

afterEach(() => {
  vi.useRealTimers();
  resetConnectedAccountCatalogSnapshotsForTests();
  resetMcpServerCatalogSnapshotsForTests();
  resetSessionHandoffExistingStateAvailabilityCacheForTests();
  resetLeavingSessionsResourceForTests();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("w86 UI lifecycle memory leak closure pass #3", () => {
  it("U1: FontFaceObserver.load clears its timeout timer once font loading settles", async () => {
    vi.useFakeTimers();
    const loadMock = vi.fn(async () => []);
    vi.stubGlobal("document", { fonts: { load: loadMock } });

    const CYCLES = 100;
    for (let i = 0; i < CYCLES; i += 1) {
      const obs = new FontFaceObserver(`Font-${i}`);
      await obs.load(null, 30_000);
    }

    const danglingTimers = vi.getTimerCount();
    console.log(`[METRIC][U1] cycles=${CYCLES} danglingTimers=${danglingTimers}`);
    expect(danglingTimers).toBe(0);
  });

  it("U2: connectedAccountCatalogSnapshot evicts departed Home snapshots on accountLeft and tears down subscription", async () => {
    let activeCredentialObservers = 0;
    const origSubscribe = homeAccountChange.subscribeHomeCredentialChange;
    vi.spyOn(homeAccountChange, "subscribeHomeCredentialChange").mockImplementation((observer) => {
      activeCredentialObservers += 1;
      const unsub = origSubscribe(observer);
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        activeCredentialObservers -= 1;
        unsub();
      };
    });

    const HOMES = 100;
    const valueRefs: WeakRef<object>[] = [];

    const populateAndDepart = (i: number) => {
      const serverId = `conn-home-${i}`;
      const scope = { serverId, accountId: `conn-acct-${i}` };
      const value = { v: 1 as const, entries: [{ id: `cfg-${i}`, blob: "c".repeat(16 * 1024) }] };
      valueRefs.push(new WeakRef(value));
      applyConnectedAccountCatalogSnapshot(
        scope,
        "configurations",
        { status: "ready", revision: 1, record: { key: "configurations", value: value as never } },
        true,
      );
      replayHomeCredentialMutation({
        kind: "credentials_removed",
        serverId,
        serverUrl: `https://${serverId}.example.test`,
      });
    };
    for (let i = 0; i < HOMES; i += 1) {
      populateAndDepart(i);
    }

    let readableAfterDeparture = 0;
    for (let i = 0; i < HOMES; i += 1) {
      const scope = { serverId: `conn-home-${i}`, accountId: `conn-acct-${i}` };
      if (getConnectedAccountCatalogSnapshot(scope, "configurations") !== null) {
        readableAfterDeparture += 1;
      }
    }

    await forceGcAndSettle();
    const retainedValues = valueRefs.filter((ref) => ref.deref() !== undefined).length;
    console.log(
      `[METRIC][U2] homes=${HOMES} readableAfterDeparture=${readableAfterDeparture} retainedValues=${retainedValues} activeObservers=${activeCredentialObservers}`,
    );

    expect(readableAfterDeparture).toBe(0);
    expect(activeCredentialObservers).toBe(0);
    if (typeof global.gc === "function") {
      expect(retainedValues).toBe(0);
    }
  });

  it("U3: mcpServerCatalogSnapshot evicts departed Home snapshots on accountLeft and tears down subscription", async () => {
    let activeCredentialObservers = 0;
    const origSubscribe = homeAccountChange.subscribeHomeCredentialChange;
    vi.spyOn(homeAccountChange, "subscribeHomeCredentialChange").mockImplementation((observer) => {
      activeCredentialObservers += 1;
      const unsub = origSubscribe(observer);
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        activeCredentialObservers -= 1;
        unsub();
      };
    });

    const HOMES = 100;
    const catalogRefs: WeakRef<object>[] = [];

    const populateAndDepart = (i: number) => {
      const serverId = `mcp-home-${i}`;
      const scope = { serverId, accountId: `mcp-acct-${i}` };
      const catalog = {
        v: 1 as const,
        strictMode: false,
        servers: [{ id: `srv-${i}`, name: `server-${i}`, title: `Server ${i}`, transport: "stdio", stdio: { command: "echo", args: ["x".repeat(16 * 1024)] }, env: {}, createdAt: 1, updatedAt: 1 }],
        bindings: [],
      };
      catalogRefs.push(new WeakRef(catalog));
      applyMcpServerCatalogSnapshot(
        scope,
        { status: "ready", catalog: catalog as never, revision: 1, authority: "active", diagnostics: [] },
        true,
      );
      replayHomeCredentialMutation({
        kind: "credentials_removed",
        serverId,
        serverUrl: `https://${serverId}.example.test`,
      });
    };
    for (let i = 0; i < HOMES; i += 1) {
      populateAndDepart(i);
    }

    let readableAfterDeparture = 0;
    for (let i = 0; i < HOMES; i += 1) {
      const scope = { serverId: `mcp-home-${i}`, accountId: `mcp-acct-${i}` };
      if (getMcpServerCatalogSnapshot(scope).status !== "loading") {
        readableAfterDeparture += 1;
      }
    }

    await forceGcAndSettle();
    const retainedCatalogs = catalogRefs.filter((ref) => ref.deref() !== undefined).length;
    console.log(
      `[METRIC][U3] homes=${HOMES} readableAfterDeparture=${readableAfterDeparture} retainedCatalogs=${retainedCatalogs} activeObservers=${activeCredentialObservers}`,
    );

    expect(readableAfterDeparture).toBe(0);
    expect(activeCredentialObservers).toBe(0);
    if (typeof global.gc === "function") {
      expect(retainedCatalogs).toBe(0);
    }
  });

  it("U4: useSessionHandoffExistingStateAvailability evicts peerCapabilityCache entries on accountLeft", async () => {
    const rpcMock = vi.mocked(machineRpcWithServerScope);
    rpcMock.mockClear();

    const HOMES = 50;
    for (let i = 0; i < HOMES; i += 1) {
      const serverId = `handoff-home-${i}`;
      const hook = await renderHook(() =>
        useSessionHandoffExistingStateAvailability({
          serverId,
          sourceMachineId: `src-${i}`,
          targetMachineId: `dst-${i}`,
        }),
      );
      await hook.unmount();
      replayHomeCredentialMutation({
        kind: "credentials_removed",
        serverId,
        serverUrl: `https://${serverId}.example.test`,
      });
    }

    const callsBeforeReprobe = rpcMock.mock.calls.length;
    let cacheHitsAfterDeparture = 0;
    for (let i = 0; i < HOMES; i += 1) {
      const before = rpcMock.mock.calls.length;
      const hook = await renderHook(() =>
        useSessionHandoffExistingStateAvailability({
          serverId: `handoff-home-${i}`,
          sourceMachineId: `src-${i}`,
          targetMachineId: `dst-${i}`,
        }),
      );
      await hook.unmount();
      if (rpcMock.mock.calls.length === before) {
        cacheHitsAfterDeparture += 1;
      }
    }
    console.log(
      `[METRIC][U4] homes=${HOMES} callsBeforeReprobe=${callsBeforeReprobe} staleCacheHitsAfterDeparture=${cacheHitsAfterDeparture}`,
    );
    expect(cacheHitsAfterDeparture).toBe(0);
  });

  it("U5: retireLeavingSessions also evicts idleEntries for departed Homes", async () => {
    const HOMES = 100;
    const refs: WeakRef<object>[] = [];
    let currentServerId = "idle-home-0";
    vi.spyOn(serverRuntime, "getActiveServerSnapshot").mockImplementation(() => ({
      serverId: currentServerId,
      serverUrl: `https://${currentServerId}.example.test`,
      generation: 1,
    }));

    const firstEntries: object[] = [];
    for (let i = 0; i < HOMES; i += 1) {
      currentServerId = `idle-home-${i}`;
      const idle = getLeavingSessionsEntry();
      firstEntries.push(idle);
      refs.push(new WeakRef(idle));
      retireLeavingSessions(currentServerId);
    }

    let retainedIdentical = 0;
    for (let i = 0; i < HOMES; i += 1) {
      currentServerId = `idle-home-${i}`;
      if (getLeavingSessionsEntry() === firstEntries[i]) {
        retainedIdentical += 1;
      }
    }
    console.log(`[METRIC][U5] homes=${HOMES} retainedRetiredIdleEntries=${retainedIdentical}`);
    expect(retainedIdentical).toBe(0);
  });
});
