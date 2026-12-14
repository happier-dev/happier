import { performance } from "node:perf_hooks";
import { describe, expect, it, vi } from "vitest";
import { renderHook } from "@/dev/testkit";

const uiMocks = vi.hoisted(() => ({
    permissionDecisionCalls: 0,
    captureInFlight: 0,
    maxCaptureInFlight: 0,
    captureDelayMs: 0,
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

vi.mock("@/sync/domains/permissions/permissionDefaults", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/sync/domains/permissions/permissionDefaults")>();
    return {
        ...actual,
        resolveNewSessionDefaultPermissionModeDecision: (...args: Parameters<typeof actual.resolveNewSessionDefaultPermissionModeDecision>) => {
            uiMocks.permissionDecisionCalls += 1;
            return actual.resolveNewSessionDefaultPermissionModeDecision(...args);
        },
    };
});

vi.mock("@/sync/domains/transfers/runtime/transferRuntime/families/composerMediaStageTransfers", () => ({
    captureComposerContentSubmission: async (handle: any) => {
        uiMocks.captureInFlight += 1;
        uiMocks.maxCaptureInFlight = Math.max(uiMocks.maxCaptureInFlight, uiMocks.captureInFlight);
        if (uiMocks.captureDelayMs > 0) await new Promise((r) => setTimeout(r, uiMocks.captureDelayMs));
        uiMocks.captureInFlight -= 1;
        return { status: "claimed", handle: { ...handle, id: `${handle.id}-captured` }, newlyAcquired: true };
    },
    claimComposerContent: async () => ({ status: "claimed" }),
    inspectComposerContent: async () => ({ success: true, result: { offset: 0, bytesBase64: "" } }),
    releaseComposerContent: async () => ({ success: true }),
    uploadComposerMediaStageFromReader: async () => ({ success: false }),
}));

vi.mock('@/sync/domains/state/storage', async (importOriginal) => {
    const { createPartialStorageModuleMock } = await import('@/dev/testkit/mocks/storage');
    return createPartialStorageModuleMock(importOriginal, {
    useSetting: () => ({}),
});
});

import { useNewSessionPermissionModeState } from "./useNewSessionPermissionModeState";
import { useNewSessionPreflightSessionModesState } from "./useNewSessionPreflightSessionModesState";
import { useNewSessionPreflightConfigOptionsState } from "./useNewSessionPreflightConfigOptionsState";
import { prepareTargetComposerAttachments } from "@/sync/domains/transfers/ops/prepareTargetComposerAttachments";

function summarize(times: number[]) {
    const s = [...times].sort((a, b) => a - b);
    return { median: Number(s[Math.floor(s.length / 2)]!.toFixed(2)), min: Number(s[0]!.toFixed(2)), max: Number(s[s.length - 1]!.toFixed(2)) };
}

describe("W84-P3 UI New Session & First-Prompt Send cost contracts", () => {
    it("U1: useNewSessionPermissionModeState memoizes permission decision across 10 unchanged re-renders (was 11 evaluations)", async () => {
        uiMocks.permissionDecisionCalls = 0;
        const backendTarget = { kind: "builtInAgent" as const, agentId: "claude" as const };
        const profileMap = new Map();
        const enabledAgentIds = ["claude" as const];
        const sessionDefaultPermissionModeByTargetKey = {};
        const hook = await renderHook(
            ({ tick }: { tick: number }) => {
                void tick;
                return useNewSessionPermissionModeState({
                    agentType: "claude",
                    backendTarget,
                    hydratedTempAuthoringDraft: null,
                    hydratedPersistedAuthoringDraft: null,
                    selectedProfileId: null,
                    profileMap,
                    enabledAgentIds,
                    sessionDefaultPermissionModeByTargetKey,
                } as any);
            },
            { initialProps: { tick: 0 } },
        );
        for (let i = 1; i <= 10; i += 1) {
            await hook.rerender({ tick: i });
        }
        await hook.unmount();
        expect(uiMocks.permissionDecisionCalls).toBe(1);
    });

    it("U2: useNewSessionPreflightSessionModesState returns a stable probe reference across 10 unchanged re-renders (was 11 distinct)", async () => {
        const backendTarget = { kind: "builtInAgent" as const, agentId: "claude" as const };
        const probeRefs = new Set<unknown>();
        const hook = await renderHook(
            ({ tick }: { tick: number }) => {
                void tick;
                return useNewSessionPreflightSessionModesState({
                    backendTarget: backendTarget as any,
                    selectedMachineId: "m-1",
                    capabilityServerId: "srv-1",
                    cwd: "/repo",
                    probeEnabled: false,
                } as any);
            },
            { initialProps: { tick: 0 } },
        );
        probeRefs.add(hook.getCurrent().probe);
        for (let i = 1; i <= 10; i += 1) {
            await hook.rerender({ tick: i });
            probeRefs.add(hook.getCurrent().probe);
        }
        await hook.unmount();
        expect(probeRefs.size).toBe(1);
    });

    it("U3: useNewSessionPreflightConfigOptionsState returns a stable probe reference across 10 unchanged re-renders (was 11 distinct)", async () => {
        const backendTarget = { kind: "builtInAgent" as const, agentId: "claude" as const };
        const probeRefs = new Set<unknown>();
        const hook = await renderHook(
            ({ tick }: { tick: number }) => {
                void tick;
                return useNewSessionPreflightConfigOptionsState({
                    backendTarget: backendTarget as any,
                    selectedMachineId: "m-1",
                    capabilityServerId: "srv-1",
                    cwd: "/repo",
                    probeEnabled: false,
                } as any);
            },
            { initialProps: { tick: 0 } },
        );
        probeRefs.add(hook.getCurrent().probe);
        for (let i = 1; i <= 10; i += 1) {
            await hook.rerender({ tick: i });
            probeRefs.add(hook.getCurrent().probe);
        }
        await hook.unmount();
        expect(probeRefs.size).toBe(1);
    });

    it("U4: prepareTargetComposerAttachments overlaps 4 attachments in 1 wave (was 4 serial) and preserves deterministic order", async () => {
        const makeAttachments = () => Array.from({ length: 4 }, (_, i) => ({
            instanceId: `att-${i}`,
            kind: "image" as const,
            content: {
                kind: "stagedMedia" as const,
                handle: {
                    id: `h-${i}`,
                    executionTarget: { serverId: "srv-1", machineId: "m-1" },
                    sizeBytes: 128,
                    owner: { kind: "account", accountId: "acc-1" },
                    mediaKind: "image",
                    mimeType: "image/png",
                    name: `img-${i}.png`,
                    sha256: "a".repeat(64),
                },
            },
        })) as any;

        uiMocks.captureInFlight = 0;
        uiMocks.maxCaptureInFlight = 0;
        uiMocks.captureDelayMs = 15;

        const times: number[] = [];
        let lastRes: any = null;
        for (let t = 0; t < 5; t++) {
            const t0 = performance.now();
            lastRes = await prepareTargetComposerAttachments({
                attachments: makeAttachments(),
                sourceComposerRef: { kind: "draft", draftId: "d-1" } as any,
                targetComposerRef: { kind: "session", sessionId: "s-1" } as any,
                executionTarget: { serverId: "srv-1", machineId: "m-1" },
                messageLocalId: `msg-bench-${t}`,
                isCurrent: () => true,
            });
            times.push(performance.now() - t0);
        }
        console.log("W84_UI_ATTACHMENTS_BENCH_JSON=" + JSON.stringify(summarize(times)));
        expect(lastRes?.attachments).toHaveLength(4);
        expect(lastRes?.attachments.map((a: any) => a.instanceId)).toEqual(["att-0", "att-1", "att-2", "att-3"]);
        expect(uiMocks.maxCaptureInFlight).toBe(4);
    });
});
