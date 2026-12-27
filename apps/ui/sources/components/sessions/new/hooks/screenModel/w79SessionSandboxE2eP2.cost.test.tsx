import * as React from "react";
import { DestinationInstanceContext } from "@/components/appShell/workspace/destinationInstanceContext";
import { afterEach, describe, expect, it, vi } from "vitest";
import { flushHookEffects, renderHook } from "@/dev/testkit";

const mocks = vi.hoisted(() => ({
    listArtifacts: vi.fn(),
    fetchSnapshotForMachinePath: vi.fn(),
    readCachedSnapshotForMachinePath: vi.fn(),
    readCachedWorktreesEnrichment: vi.fn(),
    fetchWorktreesEnrichment: vi.fn(),
    executeProjectWorkerActionV1: vi.fn(),
    resolveMachinePickerPresence: vi.fn(),
    withNewSessionConfigOptionOverrides: vi.fn(),
    subscribeMachineRequestReachability: vi.fn((_listener?: unknown) => () => {}),
    currentBinding: null as any,
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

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
    createRunnerActivationClient: () => ({
        listArtifacts: (...args: unknown[]) => mocks.listArtifacts(...args),
    }),
}));

vi.mock("expo-router/build/react-navigation/native/index", () => ({
    useIsFocused: () => true,
}));

vi.mock("@/scm/scmRepositoryService", async () => {
    const actual = await vi.importActual<typeof import("@/scm/scmRepositoryService")>("@/scm/scmRepositoryService");
    return {
        ...actual,
        scmRepositoryService: {
            readCachedSnapshotForMachinePath: (...args: unknown[]) => mocks.readCachedSnapshotForMachinePath(...args),
            fetchSnapshotForMachinePath: (...args: unknown[]) => mocks.fetchSnapshotForMachinePath(...args),
            readCachedWorktreesEnrichment: (...args: unknown[]) => mocks.readCachedWorktreesEnrichment(...args),
            fetchWorktreesEnrichment: (...args: unknown[]) => mocks.fetchWorktreesEnrichment(...args),
        },
    };
});

vi.mock("@/sync/domains/scope/useServerCredentialAccountScopes", () => ({
    useServerCredentialAccountScopeBinding: () => ({ binding: mocks.currentBinding }),
}));

vi.mock("@/sync/ops/actions/projectWorkerActions", () => ({
    executeProjectWorkerActionV1: (...args: unknown[]) => mocks.executeProjectWorkerActionV1(...args),
}));

vi.mock("@/components/sessions/new/components/resolveMachinePickerPresence", () => ({
    resolveMachinePickerPresence: (...args: unknown[]) => mocks.resolveMachinePickerPresence(...args),
}));

vi.mock('@/sync/domains/state/storage', async () => {
    const { createStorageModuleStub } = await import('@/dev/testkit/mocks/storage');
    return createStorageModuleStub({
    useMachineListForServer: () => [],
});
});

vi.mock("@/sync/domains/machines/reachability/machineReachability", () => ({
    subscribeMachineRequestReachability: (listener: unknown) => mocks.subscribeMachineRequestReachability(listener),
}));

vi.mock("@/sync/domains/workspaces/projectAccountRows", () => ({
    useProjectWorkerCopyStatusRevisions: () => new Map(),
}));

vi.mock("@/sync/domains/actionOperations/actionOperationStore", () => ({
    actionOperationStore: {
        subscribeWorkerStatus: () => () => {},
        readWorkerStatusRevision: () => 0,
    },
}));

vi.mock("@/sync/store/hooks", () => ({
    useSettingsSelector: (selector: (s: Record<string, unknown>) => unknown) => selector({}),
}));

vi.mock("@/agents/catalog/useAgentUiSettings", () => ({
    getAgentUiSettingsKeys: () => ["k1"],
}));

vi.mock("@/agents/backendCatalog/getResolvedBackendCatalogEntries", () => ({
    resolveCatalogAgentIdForBackendTarget: () => "claude",
}));

const STABLE_BASE_CTX = Object.freeze({ cacheKeySuffixParts: ["base"], capabilityParams: {} });
const STABLE_MODEL_CTX = Object.freeze({ cacheKeySuffixParts: ["model"], capabilityParams: {} });
vi.mock("@/components/sessions/new/modules/newSessionCapabilityProbeContext", () => ({
    resolveNewSessionOperationalBackendTarget: ({ backendTarget }: any) => backendTarget,
    resolveNewSessionCapabilityProbeContext: () => STABLE_BASE_CTX,
    resolveNewSessionModelCapabilityProbeContext: () => STABLE_MODEL_CTX,
    withNewSessionConfigOptionOverrides: (...args: unknown[]) => {
        mocks.withNewSessionConfigOptionOverrides(...args);
        return args[0] ?? null;
    },
}));

const STABLE_REFRESH = () => {};
vi.mock("@/components/sessions/new/hooks/screenModel/useNewSessionPreflightModelsState", () => ({
    useNewSessionPreflightModelsState: () => ({
        usesNativeCatalog: true,
        connectedAccountSelected: false,
        preflightModels: null,
        preflightModelsTargetKey: null,
        unavailableConfiguredDefaultModel: null,
        modelOptions: [],
        probe: { phase: "idle", failed: false, refreshedAt: null, spawnFailure: null, namesPending: false },
    }),
}));

vi.mock("@/components/sessions/new/hooks/screenModel/useNewSessionPreflightSessionModesState", () => ({
    useNewSessionPreflightSessionModesState: () => ({
        preflightModes: null,
        modeOptions: [],
        probe: { phase: "idle", onRefresh: STABLE_REFRESH },
    }),
}));

vi.mock("@/components/sessions/new/hooks/screenModel/useNewSessionPreflightConfigOptionsState", () => ({
    useNewSessionPreflightConfigOptionsState: () => ({
        configOptions: null,
        unavailable: false,
        modelConfigOptionId: undefined,
        probe: { phase: "idle", failed: false, refreshedAt: null, onRefresh: STABLE_REFRESH },
    }),
}));

import { useTemporaryComputerAvailability } from "../useTemporaryComputerAvailability";
import { useNewSessionRepoScmSnapshot } from "./useNewSessionRepoScmSnapshot";
import { useNewSessionScreenPreflightState } from "./useNewSessionScreenPreflightState";
import { useMachineDestinationWorkerStatus } from "../machines/useMachineDestinationWorkerStatus";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("W79 UI new-session & sandbox picker cost contracts", () => {
    afterEach(() => {
        vi.clearAllMocks();
        mocks.currentBinding = null;
    });

    it("useTemporaryComputerAvailability does not abort/refetch artifacts when profile wrapper rebuilds with identical fields", async () => {
        mocks.listArtifacts.mockResolvedValue({ artifacts: [{ id: "art-1" }] });
        const makeProfile = () => ({
            id: "srv-1",
            serverUrl: "https://home.test",
            homeConnectionDescriptor: { homeServerIdentityId: "home-id-1" },
        }) as any;
        const makeScope = () => ({ serverId: "srv-1", accountId: "acct-1" }) as any;

        const hook = await renderHook(
            (props: { profile: any; accountScope: any }) =>
                useTemporaryComputerAvailability({
                    serverId: "srv-1",
                    accountScope: props.accountScope,
                    profile: props.profile,
                    interactive: true,
                    enabled: true,
                }),
            { initialProps: { profile: makeProfile(), accountScope: makeScope() } },
        );
        await flushHookEffects();
        // The read is scheduled after the composer's first paint, so wait for it.
        await vi.waitFor(() => expect(mocks.listArtifacts).toHaveBeenCalledTimes(1));

        for (let i = 0; i < 10; i += 1) {
            await hook.rerender({ profile: makeProfile(), accountScope: makeScope() });
        }
        await flushHookEffects();

        expect(mocks.listArtifacts).toHaveBeenCalledTimes(1);
        await hook.unmount();
    });

    it("useNewSessionRepoScmSnapshot fetches once (not twice) on mount, path change and destination refocus", async () => {
        mocks.readCachedSnapshotForMachinePath.mockReturnValue(null);
        mocks.readCachedWorktreesEnrichment.mockReturnValue(null);
        mocks.fetchSnapshotForMachinePath.mockResolvedValue(null);
        mocks.fetchWorktreesEnrichment.mockResolvedValue(null);

        let focused = true;
        const isFocused = () => focused;
        function Wrapper({ children }: React.PropsWithChildren) {
            return <DestinationInstanceContext.Provider value={{
                tabId: "new-session",
                ref: { kind: "newSession", params: {} },
                pathname: "/new",
                focused,
                visible: true,
                isFocused,
            }}>{children}</DestinationInstanceContext.Provider>;
        }

        const hook = await renderHook(
            (props: { path: string }) =>
                useNewSessionRepoScmSnapshot({
                    serverId: "srv-1",
                    machineId: "m1",
                    path: props.path,
                    enabled: true,
                }),
            { initialProps: { path: "/repo-a" }, wrapper: Wrapper },
        );
        await flushHookEffects();

        // The focused destination also activates the refresh on mount.
        // The read is scheduled after the composer's first paint, so wait for it.
        await vi.waitFor(() => expect(mocks.fetchSnapshotForMachinePath).toHaveBeenCalledTimes(1));

        // Changing path must fire exactly 1 new RPC, not 2.
        await hook.rerender({ path: "/repo-b" });
        await flushHookEffects();
        await vi.waitFor(() => expect(mocks.fetchSnapshotForMachinePath).toHaveBeenCalledTimes(2));

        // Genuine screen refocus later still refreshes (+1).
        focused = false;
        await hook.rerender();
        expect(mocks.fetchSnapshotForMachinePath).toHaveBeenCalledTimes(2);
        focused = true;
        await hook.rerender();
        await flushHookEffects();
        await vi.waitFor(() => expect(mocks.fetchSnapshotForMachinePath).toHaveBeenCalledTimes(3));

        await hook.unmount();
    });

    it("useNewSessionScreenPreflightState memoizes configOptionOverrides probe contexts and acpSessionModeProbeState across re-renders", async () => {
        const backendTarget = { kind: "backend" as const, backendId: "claude", sourceKind: "built_in" as const };
        const overrides = { effort: "high" };

        const hook = await renderHook(
            (props: { tick: number }) => {
                void props.tick;
                return useNewSessionScreenPreflightState({
                    backendTarget,
                    selectedMachineId: "m1",
                    capabilityServerId: "srv-1",
                    cwd: "/repo",
                    configOptionOverrides: overrides,
                    machineProbesEnabled: true,
                });
            },
            { initialProps: { tick: 0 } },
        );

        const firstModeProbeState = hook.getCurrent().acpSessionModeProbeState;
        const callsAfterMount = mocks.withNewSessionConfigOptionOverrides.mock.calls.length;
        expect(callsAfterMount).toBe(2);

        for (let tick = 1; tick <= 10; tick += 1) {
            await hook.rerender({ tick });
            expect(hook.getCurrent().acpSessionModeProbeState).toBe(firstModeProbeState);
        }
        // Re-renders with unchanged probe context & overrides must NOT recompute withNewSessionConfigOptionOverrides.
        expect(mocks.withNewSessionConfigOptionOverrides).toHaveBeenCalledTimes(2);
        await hook.unmount();
    });

    it("useMachineDestinationWorkerStatus does not refire RPCs on identical-revision binding rebuilds and evaluates presence once per machine per render", async () => {
        mocks.executeProjectWorkerActionV1.mockResolvedValue({ kind: "ready" });
        mocks.resolveMachinePickerPresence.mockReturnValue({ selectable: true });

        const makeBinding = (revision = 1) => ({
            scope: { serverId: "srv-1", accountId: "acct-1" },
            revision,
            serverId: "srv-1",
            accountId: "acct-1",
            isCurrent: () => true,
            onRetire: () => ({ dispose: () => {} }),
        });

        const machines = Array.from({ length: 5 }, (_, idx) => ({
            id: `m-${idx}`,
            metadataVersion: 1,
            isShared: false,
        })) as any[];
        const groups = [{ serverId: "srv-1", machines, loading: false, signedOut: false }];
        const workerPlacement = { workspace: { serverId: "srv-1", refId: "ws-1" } } as any;

        mocks.currentBinding = makeBinding(1);
        const hook = await renderHook(
            (props: { tick: number }) => {
                void props.tick;
                return useMachineDestinationWorkerStatus({
                    purpose: "finite",
                    workerPlacement,
                    groups,
                });
            },
            { initialProps: { tick: 0 } },
        );
        await flushHookEffects();
        expect(mocks.executeProjectWorkerActionV1).toHaveBeenCalledTimes(5);

        mocks.resolveMachinePickerPresence.mockClear();
        for (let tick = 1; tick <= 10; tick += 1) {
            mocks.currentBinding = makeBinding(1);
            await hook.rerender({ tick });
        }
        await flushHookEffects();

        // Identical (scope, revision) binding rebuilds must NOT cancel/re-fire worker status RPCs.
        expect(mocks.executeProjectWorkerActionV1).toHaveBeenCalledTimes(5);
        // Identical-scope binding rebuilds must NOT tear down & re-subscribe reachability store (1 subscription, not 11).
        expect(mocks.subscribeMachineRequestReachability).toHaveBeenCalledTimes(1);
        // Candidates & wakes reuse render snapshot instead of re-scanning presence per machine (<= 150 vs 200 before under React 19 dev useSyncExternalStore 3x snapshot check).
        expect(mocks.resolveMachinePickerPresence.mock.calls.length).toBeLessThanOrEqual(150);

        await hook.unmount();
    });
});
