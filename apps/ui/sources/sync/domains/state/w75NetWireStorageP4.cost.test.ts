import { afterEach, describe, expect, it, vi } from "vitest";

const mockMachineRpcWithServerScope = vi.hoisted(() => vi.fn());
const mockPersistenceMap = vi.hoisted(() => new Map<string, string>());
const mockPersistenceSpies = vi.hoisted(() => ({
    set: vi.fn((k: string, v: string) => { mockPersistenceMap.set(k, v); }),
    getString: vi.fn((k: string) => mockPersistenceMap.get(k)),
    delete: vi.fn((k: string) => { mockPersistenceMap.delete(k); }),
    getAllKeys: vi.fn(() => Array.from(mockPersistenceMap.keys())),
    clearAll: vi.fn(() => { mockPersistenceMap.clear(); }),
}));
const mockMmkvInstances = vi.hoisted(() => [] as Array<{
    store: Map<string, unknown>;
    set: ReturnType<typeof vi.fn>;
    getString: ReturnType<typeof vi.fn>;
    delete: ReturnType<typeof vi.fn>;
    contains: ReturnType<typeof vi.fn>;
}>);

vi.mock("@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc", async () => {
    const { runAdmittedMachineRpcRead } = await import("@/sync/runtime/orchestration/serverScopedRpc/machineRpcReadAdmission");
    return {
        machineRpcWithServerScope: (params: Record<string, unknown>) => {
            const admission = params.readAdmission as Parameters<typeof runAdmittedMachineRpcRead>[0]["admission"] | undefined;
            const invoke = () => mockMachineRpcWithServerScope(params);
            if (!admission) return invoke();
            return runAdmittedMachineRpcRead({
                admission,
                binding: {
                    key: `${String(params.serverId ?? "")}:${String(params.machineId ?? "")}:${String(params.accountId ?? "")}`,
                    scope: [String(params.serverId ?? ""), String(params.machineId ?? ""), String(params.accountId ?? "")],
                    assertCurrent: () => {},
                },
                signal: params.signal as AbortSignal | undefined,
                resolve: async (_signal, onIssued) => {
                    onIssued();
                    return await invoke();
                },
                onPhysicalAcquire: () => () => {},
            });
        },
    };
});

vi.mock("react-native-mmkv", () => {
    class MockMMKV {
        readonly store = new Map<string, unknown>();
        readonly set = vi.fn((key: string, value: unknown) => { this.store.set(key, value); });
        readonly getString = vi.fn((key: string) => {
            const v = this.store.get(key);
            return typeof v === "string" ? v : undefined;
        });
        readonly getNumber = vi.fn((key: string) => {
            const v = this.store.get(key);
            return typeof v === "number" ? v : undefined;
        });
        readonly contains = vi.fn((key: string) => this.store.has(key));
        readonly delete = vi.fn((key: string) => { this.store.delete(key); });
        readonly getAllKeys = vi.fn(() => Array.from(this.store.keys()));
        readonly clearAll = vi.fn(() => { this.store.clear(); });
        constructor() {
            mockMmkvInstances.push(this);
        }
    }
    return { MMKV: MockMMKV };
});

vi.mock("@/sync/domains/state/persistenceStorage", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/sync/domains/state/persistenceStorage")>();
    return {
        ...actual,
        getPersistenceStorage: () => mockPersistenceSpies,
    };
});

import { resetAdmittedMachineRpcReadsForTests } from "@/sync/runtime/orchestration/serverScopedRpc/machineRpcReadAdmission";
import {
    fetchLocalServiceInventorySnapshotViaMachineRpc,
    fetchLocalServiceInventorySummaryViaMachineRpc,
    watchLocalServiceInventorySnapshotViaMachineRpc,
} from "@/sync/domains/local/services/inventory/machineRpc";
import { fetchLocalServiceLauncherSnapshotViaMachineRpc } from "@/sync/domains/local/services/launch/machineRpc";
import { machineNpmRegistryProfilesGet, machineNpmRegistryProfilesMutate } from "@/sync/ops/machineNpmRegistryProfiles";
import { resolveWorkspaceAnchors } from "@/sync/ops/workspaceAnchors";
import { listWorkspaceSyncRelationshipsOnController } from "@/sync/ops/workspaceSyncRelationshipsListRpc";
import { readPluginInvocationLogsOnMachine } from "@/sync/ops/pluginInvocationLogs";
import { machinePluginSessionHookEnable, machinePluginSessionHookStatusGet } from "@/sync/ops/machinePluginSessionHooks";
import { saveSideChatDeviceState } from "@/components/sessions/sideChat/sideChatDeviceState";
import { saveLocalPetSourcesBySourceKey } from "@/sync/domains/state/localPetSourcePersistence";
import { clearCachedMachineDoctorSnapshot, writeCachedMachineDoctorSnapshot } from "@/components/machines/doctorSnapshot/machineDoctorSnapshotCache";
import { pinWorkflowOutput, unpinWorkflowOutput } from "@/sync/domains/workflows/workflowPinnedOutputs";

describe("W75-NETWORK-WIRE-STORAGE-P4: UI read-only RPC coalescing & persistence write-amplification cost contracts", () => {
    afterEach(() => {
        resetAdmittedMachineRpcReadsForTests();
        mockMachineRpcWithServerScope.mockReset();
        mockPersistenceMap.clear();
        mockPersistenceSpies.set.mockClear();
        mockPersistenceSpies.delete.mockClear();
        for (const inst of mockMmkvInstances) {
            inst.store.clear();
            inst.set.mockClear();
            inst.delete.mockClear();
        }
        vi.restoreAllMocks();
    });

    it("coalesces 4 concurrent identical read-only machine RPCs to 1 physical RPC across 7 read paths while keeping refreshes/writes/watches uncoalesced", async () => {
        const makeDeferred = <T,>() => {
            let resolve!: (v: T) => void;
            const promise = new Promise<T>((r) => { resolve = r; });
            return { promise, resolve };
        };

        // 1. Local Service Inventory Summary
        {
            const d = makeDeferred<unknown>();
            mockMachineRpcWithServerScope.mockImplementation(() => d.promise);
            const calls = Array.from({ length: 4 }, () => fetchLocalServiceInventorySummaryViaMachineRpc({
                machineId: "m-1", serverId: "s-1", accountId: "a-1",
            }));
            d.resolve({ protocolVersion: 1, summary: { v: 1, machineId: "m-1", generatedAt: 100, runningCount: 2, totalCount: 3 } });
            await Promise.all(calls);
            expect(mockMachineRpcWithServerScope).toHaveBeenCalledTimes(1);
        }

        // 2. Local Service Inventory Snapshot (non-refresh coalesces; refresh & watch stay uncoalesced)
        mockMachineRpcWithServerScope.mockReset();
        {
            const d = makeDeferred<unknown>();
            mockMachineRpcWithServerScope.mockImplementation(() => d.promise);
            const snapshot = { v: 1, machineId: "m-1", generatedAt: 100, refreshState: "idle", entries: [], diagnostics: [] };
            const calls = Array.from({ length: 4 }, () => fetchLocalServiceInventorySnapshotViaMachineRpc({
                machineId: "m-1", serverId: "s-1", accountId: "a-1", refresh: false,
            }));
            d.resolve({ protocolVersion: 1, snapshot });
            await Promise.all(calls);
            expect(mockMachineRpcWithServerScope).toHaveBeenCalledTimes(1);

            mockMachineRpcWithServerScope.mockReset();
            mockMachineRpcWithServerScope.mockResolvedValue({ protocolVersion: 1, snapshot });
            await Promise.all([
                fetchLocalServiceInventorySnapshotViaMachineRpc({ machineId: "m-1", serverId: "s-1", accountId: "a-1", refresh: true }),
                fetchLocalServiceInventorySnapshotViaMachineRpc({ machineId: "m-1", serverId: "s-1", accountId: "a-1", refresh: true }),
            ]);
            expect(mockMachineRpcWithServerScope).toHaveBeenCalledTimes(2);

            mockMachineRpcWithServerScope.mockReset();
            mockMachineRpcWithServerScope.mockResolvedValue({ protocolVersion: 1, changed: false });
            await Promise.all([
                watchLocalServiceInventorySnapshotViaMachineRpc({ machineId: "m-1", serverId: "s-1", accountId: "a-1", sinceGeneratedAt: 100 }),
                watchLocalServiceInventorySnapshotViaMachineRpc({ machineId: "m-1", serverId: "s-1", accountId: "a-1", sinceGeneratedAt: 100 }),
            ]);
            expect(mockMachineRpcWithServerScope).toHaveBeenCalledTimes(2);
        }

        // 3. Local Service Launcher Snapshot
        mockMachineRpcWithServerScope.mockReset();
        {
            const d = makeDeferred<unknown>();
            mockMachineRpcWithServerScope.mockImplementation(() => d.promise);
            const calls = Array.from({ length: 4 }, () => fetchLocalServiceLauncherSnapshotViaMachineRpc({
                machineId: "m-1", serverId: "s-1", accountId: "a-1", workspaceRoot: "/repo",
            }));
            d.resolve({ protocolVersion: 1, snapshot: { v: 1, machineId: "m-1", updatedAt: 100, targets: [] } });
            await Promise.all(calls);
            expect(mockMachineRpcWithServerScope).toHaveBeenCalledTimes(1);
        }

        // 4. NPM Registry Profiles Get vs Mutate
        mockMachineRpcWithServerScope.mockReset();
        {
            const d = makeDeferred<unknown>();
            mockMachineRpcWithServerScope.mockImplementation(() => d.promise);
            const calls = Array.from({ length: 4 }, () => machineNpmRegistryProfilesGet("m-1", { serverId: "s-1", accountId: "a-1" }));
            d.resolve({ status: "success", snapshot: { protocolVersion: 1, revision: 0, profiles: [], pausedSources: [] } });
            await Promise.all(calls);
            expect(mockMachineRpcWithServerScope).toHaveBeenCalledTimes(1);

            mockMachineRpcWithServerScope.mockReset();
            mockMachineRpcWithServerScope.mockResolvedValue({ status: "success", snapshot: { protocolVersion: 1, revision: 1, profiles: [], pausedSources: [] } });
            const req = { action: "remove" as const, machineId: "m-1", profileId: "p-1", expectedRevision: 0, mutationId: "mut-1" };
            await Promise.all([
                machineNpmRegistryProfilesMutate("m-1", req, { serverId: "s-1", accountId: "a-1" }),
                machineNpmRegistryProfilesMutate("m-1", req, { serverId: "s-1", accountId: "a-1" }),
            ]);
            expect(mockMachineRpcWithServerScope).toHaveBeenCalledTimes(2);
        }

        // 5. Workspace Anchors Resolve
        mockMachineRpcWithServerScope.mockReset();
        {
            const d = makeDeferred<unknown>();
            mockMachineRpcWithServerScope.mockImplementation(() => d.promise);
            const calls = Array.from({ length: 4 }, () => resolveWorkspaceAnchors({
                machineId: "m-1", serverId: "s-1", workspacePath: "/repo", comments: [],
            }));
            d.resolve({ success: true, resolutions: [] });
            await Promise.all(calls);
            expect(mockMachineRpcWithServerScope).toHaveBeenCalledTimes(1);
        }

        // 6. Workspace Sync Relationships List
        mockMachineRpcWithServerScope.mockReset();
        {
            const d = makeDeferred<unknown>();
            mockMachineRpcWithServerScope.mockImplementation(() => d.promise);
            const account = { serverId: "s-1", accountId: "a-1", assertCurrent: () => {} } as never;
            const calls = Array.from({ length: 4 }, () => listWorkspaceSyncRelationshipsOnController({
                input: { controllerMachineId: "m-1" } as never,
                account,
            }));
            d.resolve({ relationships: [] });
            await Promise.all(calls);
            expect(mockMachineRpcWithServerScope).toHaveBeenCalledTimes(1);
        }

        // 7. Plugin Invocation Logs Read (plain read coalesces; waitForChanges watch stays uncoalesced)
        mockMachineRpcWithServerScope.mockReset();
        {
            const d = makeDeferred<unknown>();
            mockMachineRpcWithServerScope.mockImplementation(() => d.promise);
            const target = { serverId: "s-1", serverIdentityId: "srv_plugin_logs", machineId: "m-1" };
            const resp = { version: 1, kind: "available", records: [], cursor: 0, hasMore: false, logId: "log-1", cursorReset: false };
            const calls = Array.from({ length: 4 }, () => readPluginInvocationLogsOnMachine({
                target,
                query: { pluginId: "example.plugin", limit: 10 },
            }));
            d.resolve(resp);
            await Promise.all(calls);
            expect(mockMachineRpcWithServerScope).toHaveBeenCalledTimes(1);

            mockMachineRpcWithServerScope.mockReset();
            mockMachineRpcWithServerScope.mockResolvedValue(resp);
            await Promise.all([
                readPluginInvocationLogsOnMachine({ target, query: { pluginId: "example.plugin", limit: 10 }, waitForChanges: true }),
                readPluginInvocationLogsOnMachine({ target, query: { pluginId: "example.plugin", limit: 10 }, waitForChanges: true }),
            ]);
            expect(mockMachineRpcWithServerScope).toHaveBeenCalledTimes(2);
        }

        // 8. Plugin Session Hooks Status Get vs Install
        mockMachineRpcWithServerScope.mockReset();
        {
            const d = makeDeferred<unknown>();
            mockMachineRpcWithServerScope.mockImplementation(() => d.promise);
            const calls = Array.from({ length: 4 }, () => machinePluginSessionHookStatusGet({
                machineId: "m-1", serverId: "s-1", accountId: "a-1", intent: "passive_inventory",
                agent: { pluginId: "com.example.external-agent", localId: "assistant" }, limit: 50,
            }));
            d.resolve({ ok: true, rows: [], nextCursor: null, diagnostics: [] });
            await Promise.all(calls);
            expect(mockMachineRpcWithServerScope).toHaveBeenCalledTimes(1);

            mockMachineRpcWithServerScope.mockReset();
            mockMachineRpcWithServerScope.mockResolvedValue({ ok: true, status: { state: "installed_enabled", installationId: "inst-1" } });
            const enableReq = {
                machineId: "m-1", serverId: "s-1", accountId: "a-1",
                agent: { pluginId: "com.example.external-agent", localId: "assistant" },
                installationId: "inst-1",
            };
            await Promise.all([
                machinePluginSessionHookEnable(enableReq),
                machinePluginSessionHookEnable(enableReq),
            ]);
            expect(mockMachineRpcWithServerScope).toHaveBeenCalledTimes(2);
        }
    });

    it("skips redundant identical MMKV writes and absent-key deletes across sideChat and localPetSource stores", () => {
        const scope = { serverId: "s-1", accountId: "a-1" };

        const state = { recents: [{ serverId: "s-1", sessionId: "sess-1" }], placement: "docked" as const, rects: {} };
        for (let i = 0; i < 10; i += 1) saveSideChatDeviceState(scope, state);
        expect(mockPersistenceSpies.set).toHaveBeenCalledTimes(1);

        mockPersistenceSpies.set.mockClear();
        mockPersistenceSpies.delete.mockClear();
        const petSources = {
            "src-1": {
                sourceKey: "src-1",
                kind: "happierManagedLocal" as const,
                displayName: "Neko",
                petId: "pet-1",
                spriteVersionNumber: 1 as const,
                digest: null,
                sizeBytes: null,
                daemonTarget: { serverId: "s-1", machineId: "m-1" },
            },
        };
        for (let i = 0; i < 5; i += 1) saveLocalPetSourcesBySourceKey(petSources);
        expect(mockPersistenceSpies.set).toHaveBeenCalledTimes(1);
        saveLocalPetSourcesBySourceKey({});
        expect(mockPersistenceSpies.delete).toHaveBeenCalledTimes(1);
        for (let i = 0; i < 5; i += 1) saveLocalPetSourcesBySourceKey({});
        expect(mockPersistenceSpies.delete).toHaveBeenCalledTimes(1);
    });

    it("skips redundant identical writes and absent-key deletes across standalone MMKV stores (doctorSnapshot, workflowPinnedOutputs, pushTokenRegistration)", async () => {
        const countSets = () => mockMmkvInstances.reduce((sum, i) => sum + i.set.mock.calls.length, 0);
        const countDeletes = () => mockMmkvInstances.reduce((sum, i) => sum + i.delete.mock.calls.length, 0);

        const doctorInput = {
            serverId: "s-1", machineId: "m-1", accountId: "a-1", cachedAt: 1000,
            snapshot: {
                capturedAt: "2026-12-10T00:00:00.000Z",
                server: { activeServerId: "s-1", serverUrl: "https://example.test", publicServerUrl: "https://example.test", webappUrl: "https://example.test" },
                accountId: "a-1",
                settings: { activeServerId: "s-1", servers: [], knownAccountIds: [] },
                warnings: [],
            },
        };
        const setsBefore = countSets();
        for (let i = 0; i < 5; i += 1) writeCachedMachineDoctorSnapshot(doctorInput);
        expect(countSets() - setsBefore).toBe(1);
        clearCachedMachineDoctorSnapshot({ serverId: "s-1", machineId: "m-1", accountId: "a-1" });
        const delsAfterFirst = countDeletes();
        for (let i = 0; i < 5; i += 1) clearCachedMachineDoctorSnapshot({ serverId: "s-1", machineId: "m-1", accountId: "a-1" });
        expect(countDeletes()).toBe(delsAfterFirst);

        const scope = { serverId: "s-1", accountId: "a-1" };
        const setsBeforePin = countSets();
        const pin = { occurrencePath: { blockId: "step-1", scope: [{ kind: "workflow" as const, blockId: "wf-1" }] }, output: { ok: true } };
        for (let i = 0; i < 5; i += 1) pinWorkflowOutput(scope, "wf-1", pin);
        expect(countSets() - setsBeforePin).toBe(1);
        unpinWorkflowOutput(scope, "wf-1", pin.occurrencePath);
        const delsAfterPinClear = countDeletes();
        for (let i = 0; i < 5; i += 1) unpinWorkflowOutput(scope, "wf-1", pin.occurrencePath);
        expect(countDeletes()).toBe(delsAfterPinClear);

        const webStore = new Map<string, string>();
        const webSet = vi.fn((k: string, v: string) => { webStore.set(String(k), String(v)); });
        const webRemove = vi.fn((k: string) => { webStore.delete(String(k)); });
        const localStorageStub = { getItem: (k: string) => webStore.get(k) ?? null, setItem: webSet, removeItem: webRemove };
        vi.resetModules();
        vi.stubGlobal("window", { localStorage: localStorageStub });
        vi.stubGlobal("document", {});
        vi.stubGlobal("localStorage", localStorageStub);
        try {
            const pushMod = await import("@/sync/domains/state/pushTokenRegistration");
            for (let i = 0; i < 5; i += 1) pushMod.saveLastRegisteredExpoPushToken("ExponentPushToken[w75]");
            expect(webSet).toHaveBeenCalledTimes(1);
            expect(webRemove).toHaveBeenCalledTimes(0);
            pushMod.clearLastRegisteredExpoPushToken();
            expect(webRemove).toHaveBeenCalledTimes(1);
            for (let i = 0; i < 5; i += 1) pushMod.clearLastRegisteredExpoPushToken();
            expect(webRemove).toHaveBeenCalledTimes(1);
        } finally {
            vi.unstubAllGlobals();
        }
    });
});
