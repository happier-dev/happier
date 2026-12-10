import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RPC_METHODS } from "@happier-dev/protocol/rpc";

import {
    CONNECTED_ACCOUNT_PROJECTION_SECTIONS,
    MOUNTED_PLUGIN_UI_SECTIONS,
    PLUGIN_EVENT_AUTOMATION_SECTIONS,
} from "./projectionSections";
import { createMachineAgentInventoryPersistence } from "@/agents/machineAgents/machineAgentInventoryPersistence";
import { createPluginDeviceState } from "@/components/plugins/surfaces/pluginDeviceState";
import { writeStoredSessionPaneUrlState } from "@/components/sessions/panes/url/sessionPaneStoredState";
import { createRootLayoutFeaturesResponse } from "@/dev/testkit/fixtures/featureFixtures";
import { resetAdmittedMachineRpcReadsForTests } from "@/sync/runtime/orchestration/serverScopedRpc/machineRpcReadAdmission";
import { fetchBrowserDiagnosticsSnapshotViaMachineRpc } from "@/sync/domains/browser/diagnostics/machineRpc";
import { listBrowserDaemonViewsViaMachineRpc, watchBrowserDaemonViewsViaMachineRpc } from "@/sync/domains/browser/control/machineRpc";
import { fetchSimulatorPreviewSnapshotViaMachineRpc } from "@/sync/domains/devices/simulator/machineRpc";
import { fetchLocalServicePreviewSnapshotViaMachineRpc, revokeLocalServicePreviewViaMachineRpc } from "@/sync/domains/local/services/preview/machineRpc";
import { fetchLocalServicePublicPreviewStatusViaMachineRpc } from "@/sync/domains/local/services/publicPreview/machineRpc";

const mockMachineRpcWithServerScope = vi.hoisted(() => vi.fn());
const mockGetServerFeaturesSnapshot = vi.hoisted(() => vi.fn());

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
                    key: `${String(params.serverId ?? "")}:${String(params.machineId ?? "")}`,
                    scope: [String(params.serverId ?? ""), String(params.machineId ?? "")],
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

vi.mock("@/sync/api/capabilities/serverFeaturesClient", () => ({
    getServerFeaturesSnapshot: (...args: unknown[]) => mockGetServerFeaturesSnapshot(...args),
}));

describe("W74-NETWORK-WIRE-STORAGE-P3: UI wire right-sizing, RPC coalescing & persistence cost contracts", () => {
    afterEach(() => {
        resetAdmittedMachineRpcReadsForTests();
        mockMachineRpcWithServerScope.mockReset();
        mockGetServerFeaturesSnapshot.mockReset();
        vi.restoreAllMocks();
        delete (globalThis as { sessionStorage?: unknown }).sessionStorage;
    });

    it("narrows PLUGIN_EVENT_AUTOMATION_SECTIONS and widget/workflow action projection section demands", () => {
        const eventSections = new Set<string>(PLUGIN_EVENT_AUTOMATION_SECTIONS);
        for (const required of [...MOUNTED_PLUGIN_UI_SECTIONS, ...CONNECTED_ACCOUNT_PROJECTION_SECTIONS, "automationEligibleEvents"]) {
            expect(eventSections.has(required)).toBe(true);
        }
        for (const unrelated of [
            "familiesById.pluginBrowser",
            "familiesById.voiceProviders",
            "familiesById.storeKinds",
            "familiesById.registrySources",
            "familiesById.themes",
            "familiesById.backupDestinations",
        ]) {
            expect(eventSections.has(unrelated)).toBe(false);
        }

        const uiRoot = resolve(__dirname, "../../../../..");
        const widgetSrc = readFileSync(resolve(uiRoot, "sources/sync/ops/actions/widgetCatalogActionDeps.ts"), "utf8");
        expect(widgetSrc).not.toMatch(/\bsections\s*:\s*PLUGIN_UI_SECTIONS\b/);

        const workflowSrc = readFileSync(resolve(uiRoot, "sources/sync/ops/actions/workflowActionDeps.ts"), "utf8");
        expect(workflowSrc).not.toMatch(/\bsections\s*:\s*pluginUiSections\s*\(/);
        expect(workflowSrc).toMatch(/\bmountedPluginUiSections\s*\(/);
    });

    it("coalesces concurrent identical read-only machine RPCs via createMachineRpcReadAdmission while keeping writes/watches uncoalesced", async () => {


        mockGetServerFeaturesSnapshot.mockResolvedValue({
            status: "ready",
            features: createRootLayoutFeaturesResponse({
                features: { localServices: { publicPreview: { enabled: true }, temporaryPreview: { enabled: true, quickTunnel: { enabled: true } } } },
            }),
        });

        let releaseGate!: () => void;
        const gate = new Promise<void>((r) => { releaseGate = r; });
        mockMachineRpcWithServerScope.mockImplementation(async (params: { method: string }) => {
            await gate;
            if (params.method === RPC_METHODS.DAEMON_BROWSER_DIAGNOSTICS_SNAPSHOT) {
                return { snapshot: { v: 1, machineId: "m1", views: [], activeViewId: null, updatedAtMs: 1 } };
            }
            if (params.method === RPC_METHODS.DAEMON_BROWSER_VIEW_LIST) {
                return { views: [] };
            }
            return { ok: true };
        });

        // 1. Browser diagnostics snapshot burst: 4 concurrent -> 1 physical RPC
        const diagPromises = Array.from({ length: 4 }, () =>
            fetchBrowserDiagnosticsSnapshotViaMachineRpc({ machineId: "m1", serverId: "s1" }),
        );
        // 2. Browser daemon views list burst: 4 concurrent -> 1 physical RPC
        const viewPromises = Array.from({ length: 4 }, () =>
            listBrowserDaemonViewsViaMachineRpc({ machineId: "m1", serverId: "s1", browserSessionId: "bs1" }),
        );
        // 3. Simulator preview snapshot burst: 4 concurrent -> 1 physical RPC
        const simReadPromises = Array.from({ length: 4 }, () =>
            fetchSimulatorPreviewSnapshotViaMachineRpc({ machineId: "m1", serverId: "s1" }),
        );
        // 4. Local service preview snapshot burst: 4 concurrent -> 1 physical RPC
        const previewPromises = Array.from({ length: 4 }, () =>
            fetchLocalServicePreviewSnapshotViaMachineRpc({ machineId: "m1", serverId: "s1" }),
        );
        // 5. Local service public preview status burst: 4 concurrent -> 1 physical RPC
        const pubPreviewPromises = Array.from({ length: 4 }, () =>
            fetchLocalServicePublicPreviewStatusViaMachineRpc({
                serverId: "s1",
                request: { machineId: "m1", sessionId: "sess-1", previewId: "prev-1" },
            }),
        );

        await new Promise((r) => setTimeout(r, 10));
        releaseGate();
        await Promise.all([
            ...diagPromises,
            ...viewPromises,
            ...simReadPromises,
            ...previewPromises,
            ...pubPreviewPromises,
        ]);

        const countByMethod = (method: string) =>
            mockMachineRpcWithServerScope.mock.calls.filter((c) => c[0]?.method === method).length;

        expect(countByMethod(RPC_METHODS.DAEMON_BROWSER_DIAGNOSTICS_SNAPSHOT)).toBe(1);
        expect(countByMethod(RPC_METHODS.DAEMON_BROWSER_VIEW_LIST)).toBe(1);
        expect(countByMethod(RPC_METHODS.DAEMON_LOCAL_SERVICES_PREVIEW_SNAPSHOT)).toBe(1);
        expect(countByMethod(RPC_METHODS.DAEMON_LOCAL_SERVICES_PUBLIC_PREVIEW_STATUS)).toBe(1);
        const simCalls = mockMachineRpcWithServerScope.mock.calls.filter((c) => String(c[0]?.method).includes("simulator"));
        expect(simCalls.length).toBe(1);

        // Verify writes AND watches stay uncoalesced (2 concurrent revokes + 2 concurrent watches -> 4 physical RPCs)
        mockMachineRpcWithServerScope.mockReset();
        let releaseWrite!: () => void;
        const writeGate = new Promise<void>((r) => { releaseWrite = r; });
        mockMachineRpcWithServerScope.mockImplementation(async () => {
            await writeGate;
            return { ok: true };
        });
        const uncoalesced = [
            revokeLocalServicePreviewViaMachineRpc({ serverId: "s1", request: { machineId: "m1", previewId: "prev-1" } }),
            revokeLocalServicePreviewViaMachineRpc({ serverId: "s1", request: { machineId: "m1", previewId: "prev-1" } }),
            watchBrowserDaemonViewsViaMachineRpc({ machineId: "m1", serverId: "s1", accountId: "a1", browserSessionId: "bs1", knownViewIds: [], signal: new AbortController().signal }),
            watchBrowserDaemonViewsViaMachineRpc({ machineId: "m1", serverId: "s1", accountId: "a1", browserSessionId: "bs1", knownViewIds: [], signal: new AbortController().signal }),
        ];
        await new Promise((r) => setTimeout(r, 5));
        releaseWrite();
        await Promise.all(uncoalesced);
        expect(mockMachineRpcWithServerScope).toHaveBeenCalledTimes(4);
    });

    it("skips redundant MMKV and sessionStorage writes/deletes in UI persistence writers", () => {
        // 1. Machine agent inventory persistence
        const invMap = new Map<string, string>();
        let invSets = 0;
        const invPersistence = createMachineAgentInventoryPersistence({
            getString: (k) => invMap.get(k),
            set: (k, v) => { invSets += 1; invMap.set(k, v); },
        });
        const scope = { serverId: "s1", accountId: "a1" } as const;
        const snapshot: Parameters<typeof invPersistence.write>[2] = {
            lastCheckedAt: 1000,
            items: [{
                agentId: "claude",
                title: "Claude",
                installed: true,
                version: "1.0.0",
                latestVersion: "1.0.0",
                update: { supported: true, command: "claude update" },
                signIn: { status: "signedIn" as const, loginSupport: "status_only" as const },
                platform: { supported: true as const },
                install: { available: false, mode: "none" as const, sizeBytes: null, guideUrl: null },
                dependencies: [],
            }],
        };
        invPersistence.write(scope, "m1", snapshot);
        expect(invSets).toBe(1);
        for (let i = 0; i < 10; i += 1) invPersistence.write(scope, "m1", snapshot);
        expect(invSets).toBe(1);

        // 2. Plugin device state
        const devMap = new Map<string, string>();
        let devSets = 0;
        let devDeletes = 0;
        const deviceState = createPluginDeviceState({
            getString: (k) => devMap.get(k),
            set: (k, v) => { devSets += 1; devMap.set(k, v); },
            delete: (k) => { devDeletes += 1; devMap.delete(k); },
        }, ["s1", "a1", "p1"], "c1");
        deviceState({ operation: "write", key: "k", value: { a: 1 } });
        expect(devSets).toBe(1);
        for (let i = 0; i < 10; i += 1) {
            deviceState({ operation: "write", key: "k", value: { a: 1 } });
        }
        expect(devSets).toBe(1);
        deviceState({ operation: "remove", key: "missing" });
        expect(devDeletes).toBe(0);
        deviceState({ operation: "remove", key: "k" });
        expect(devDeletes).toBe(1);
        deviceState({ operation: "remove", key: "k" });
        expect(devDeletes).toBe(1);

        // 3. Session pane stored URL state
        const paneMap = new Map<string, string>();
        let paneSets = 0;
        let paneRemoves = 0;
        (globalThis as { sessionStorage?: Storage }).sessionStorage = {
            get length() { return paneMap.size; },
            clear: () => paneMap.clear(),
            key: () => null,
            getItem: (k: string) => paneMap.get(k) ?? null,
            setItem: (k: string, v: string) => {
                if (!k.endsWith("__probe__")) paneSets += 1;
                paneMap.set(k, v);
            },
            removeItem: (k: string) => {
                if (!k.endsWith("__probe__")) paneRemoves += 1;
                paneMap.delete(k);
            },
        };
        const paneState = { rightTabId: "files" } as Parameters<typeof writeStoredSessionPaneUrlState>[1];
        writeStoredSessionPaneUrlState("scope-1", paneState);
        expect(paneSets).toBe(1);
        for (let i = 0; i < 10; i += 1) writeStoredSessionPaneUrlState("scope-1", paneState);
        expect(paneSets).toBe(1);
        writeStoredSessionPaneUrlState("scope-missing", null);
        expect(paneRemoves).toBe(0);
    });
});
