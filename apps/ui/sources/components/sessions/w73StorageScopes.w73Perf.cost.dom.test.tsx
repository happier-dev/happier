// @vitest-environment jsdom
import * as React from "react";
import { act } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHook, standardCleanup } from "@/dev/testkit";
import { storage } from "@/sync/domains/state/storageStore";
import { projectArtifactInventoryIndex } from "@/sync/store/domains/artifactInventoryIndex";
import { buildSessionApprovalConsentsHeaderV1 } from "@happier-dev/protocol/actions/sessionApprovalConsentsV1";
import type { DecryptedArtifact } from "@/sync/domains/artifacts/artifactTypes";
import type { Machine, Session } from "@/sync/domains/state/storageTypes";
import { useSessionArchivePending } from "@/hooks/session/useSessionArchivePending";
import * as sessionArchiveState from "@/sync/domains/session/listing/sessionArchiveState";
import { useSessionApprovalConsents } from "@/hooks/approvals/useSessionApprovalConsents";
import * as atmosphereContext from "@/components/atmosphere/atmosphereContext";
import { useAtmosphere } from "@/components/atmosphere/useAtmosphere";
import { useWidgetBindingValueLabels } from "@/components/widgets/surface/useWidgetBindingValueLabels";
import { useAccountVoiceFollowReadiness } from "@/components/sessions/follow/useAccountVoiceFollowReadiness";
import * as resolveMachinesActive from "@/sync/store/domains/machines/resolveMachinesForActiveServerFromState";
import * as resolveMachineForSession from "@/sync/domains/session/resolveMachineTargetForSessionFromState";
import { useInputFieldOptions } from "@/components/sessions/actions/useInputFieldOptions";
import * as voiceExecMachine from "@/voice/credentials/useExecutionMachinePresentation";

const baselineState = storage.getState();

afterEach(() => {
    standardCleanup();
    vi.restoreAllMocks();
    storage.setState(baselineState, true);
});

function makeMachine(id: string, name: string): Machine {
    return {
        id,
        seq: 1,
        createdAt: 1_000,
        updatedAt: 1_000,
        active: true,
        activeAt: 1_000,
        metadata: { host: name, platform: "darwin" },
        metadataVersion: 1,
        daemonState: null,
        daemonStateVersion: 1,
    } as unknown as Machine;
}

function makeSession(id: string, serverId: string, name: string): Session {
    return {
        id,
        seq: 1,
        serverId,
        createdAt: 1_000,
        updatedAt: 1_000,
        active: true,
        activeAt: 1_000,
        metadata: { path: `/repo/${id}`, host: "box", name },
        metadataVersion: 1,
        agentState: null,
        agentStateVersion: 1,
        thinking: false,
        thinkingAt: 0,
        presence: "online",
    } as unknown as Session;
}

describe("W73 Keyed StorageSubscriptionScope Cost Contracts", () => {
    it("useSessionArchivePending does not wake on archive operations for another Home", async () => {
        const readSpy = vi.spyOn(sessionArchiveState, "readSessionArchivePending");
        const { unmount } = await renderHook(() => useSessionArchivePending({ serverId: "home-a", sessionId: "sess-1" }));
        const baseCalls = readSpy.mock.calls.length;

        await act(async () => {
            for (let i = 0; i < 15; i += 1) {
                storage.setState((prev) => ({
                    sessionArchiveOperations: {
                        ...prev.sessionArchiveOperations,
                        "home-other": {
                            [`sess-other-${i}`]: { serverId: "home-other", sessionId: `sess-other-${i}` },
                        },
                    },
                }));
            }
        });

        expect(readSpy.mock.calls.length - baseCalls).toBe(0);
        await unmount();
    });

    it("useSessionApprovalConsents does not wake on unrelated Account artifact updates", async () => {
        const header = buildSessionApprovalConsentsHeaderV1("sess-target");
        const targetArt = {
            id: "art-consent-1",
            title: "Consents",
            header,
            rawHeader: header,
            body: "{}",
            isDecrypted: true,
            headerVersion: 1,
            bodyVersion: 1,
            seq: 1,
            createdAt: 1_000,
            updatedAt: 1_000,
        } as unknown as DecryptedArtifact;
        const otherArt = {
            ...targetArt,
            id: "art-unrelated",
            header: { kind: "board" },
            rawHeader: { kind: "board" },
        } as unknown as DecryptedArtifact;
        const artifacts = { [targetArt.id]: targetArt, [otherArt.id]: otherArt };
        const index = projectArtifactInventoryIndex(new Map(), {}, artifacts, Object.keys(artifacts));
        storage.setState({ artifacts, artifactInventoryIndex: index });

        let indexLookups = 0;
        const origGet = index.get.bind(index);
        vi.spyOn(index, "get").mockImplementation((k: string) => {
            indexLookups += 1;
            return origGet(k);
        });
        const { unmount } = await renderHook(() => useSessionApprovalConsents({ serverId: "home-a", sessionId: "sess-target" }));
        const baseCalls = indexLookups;

        await act(async () => {
            for (let i = 0; i < 15; i += 1) {
                storage.setState((prev) => ({
                    artifacts: {
                        ...prev.artifacts,
                        [otherArt.id]: { ...otherArt, updatedAt: 2_000 + i },
                    },
                }));
            }
        });

        expect(indexLookups - baseCalls).toBe(0);
        await unmount();
    });

    it("useAtmosphere does not wake readAtmosphereProject on unrelated Home sessionListRowsByServerId writes", async () => {
        const readSpy = vi.spyOn(atmosphereContext, "readAtmosphereProject");
        const target = { session: { serverId: "home-a", sessionId: "sess-1" } } as const;
        const { unmount } = await renderHook(() => useAtmosphere(target, true));
        const baseCalls = readSpy.mock.calls.length;

        await act(async () => {
            for (let i = 0; i < 15; i += 1) {
                storage.setState((prev) => ({
                    sessionListRowsByServerId: {
                        ...prev.sessionListRowsByServerId,
                        "home-other": {
                            [`s-${i}`]: makeSession(`s-${i}`, "home-other", `Other ${i}`) as never,
                        },
                    },
                }));
            }
        });

        expect(readSpy.mock.calls.length - baseCalls).toBe(0);
        await unmount();
    });

    it("useWidgetBindingValueLabels does not wake on unrelated state.machines writes", async () => {
        const mTarget = makeMachine("mach-target", "TargetBox");
        const mOther = makeMachine("mach-other", "OtherBox");
        storage.setState({ machines: { [mTarget.id]: mTarget, [mOther.id]: mOther } });

        let selectorWakes = 0;
        const origValues = Object.values;
        const spy = vi.spyOn(Object, "values").mockImplementation((obj: unknown) => {
            if (obj === storage.getState().machines) selectorWakes += 1;
            return origValues(obj as Record<string, unknown>);
        });

        const bindings = {
            targetMachine: { kind: "value" as const, value: { serverId: "home-a", machineId: "mach-target" } },
        };
        const candidate = {
            inputs: {
                fields: [{ path: "targetMachine", title: "Machine", widget: "text" as const, inputType: { hostType: "machine" as const } }],
            },
        };
        const { unmount } = await renderHook(() => useWidgetBindingValueLabels(bindings, candidate as never));
        const baseWakes = selectorWakes;

        await act(async () => {
            for (let i = 0; i < 15; i += 1) {
                storage.setState((prev) => ({
                    machines: {
                        ...prev.machines,
                        [mOther.id]: { ...mOther, activeAt: 2_000 + i },
                    },
                }));
            }
        });

        spy.mockRestore();
        expect(selectorWakes - baseWakes).toBe(0);
        await unmount();
    });

    it("useAccountVoiceFollowReadiness does not wake on unrelated state.machines writes", async () => {
        vi.spyOn(voiceExecMachine, "useVoiceExecutionMachineId").mockReturnValue("mach-target");
        const mTarget = makeMachine("mach-target", "TargetBox");
        const mOther = makeMachine("mach-other", "OtherBox");
        storage.setState({ machines: { [mTarget.id]: mTarget, [mOther.id]: mOther } });

        const resolveSpy = vi.spyOn(resolveMachinesActive, "resolveMachineForActiveServerFromState");
        const { unmount } = await renderHook(() =>
            useAccountVoiceFollowReadiness({ sessionId: "sess-1", serverId: "home-a", initialSnapshotPending: false }),
        );
        const baseCalls = resolveSpy.mock.calls.length;

        await act(async () => {
            for (let i = 0; i < 15; i += 1) {
                storage.setState((prev) => ({
                    machines: {
                        ...prev.machines,
                        [mOther.id]: { ...mOther, activeAt: 2_000 + i },
                    },
                }));
            }
        });

        expect(resolveSpy.mock.calls.length - baseCalls).toBe(0);
        await unmount();
    });

    it("useInputFieldOptions does not wake sessionMachines selector on unrelated state.sessions writes", async () => {
        const sTarget = makeSession("sess-target", "home-a", "Target");
        const sOther = makeSession("sess-other", "home-a", "Other");
        storage.setState({ sessions: { [sTarget.id]: sTarget, [sOther.id]: sOther } });

        const targetSpy = vi.spyOn(resolveMachineForSession, "resolveMachineTargetForSessionFromState");
        const requests = [{
            actionId: "session.title.set",
            field: { path: "title", title: "Title", widget: "text" as const },
        }] as const;
        const { unmount } = await renderHook(() =>
            useInputFieldOptions({
                enabled: true,
                serverId: "home-a",
                sessionId: "sess-target",
                requests: requests as never,
            }),
        );
        const baseCalls = targetSpy.mock.calls.length;

        await act(async () => {
            for (let i = 0; i < 15; i += 1) {
                storage.setState((prev) => ({
                    sessions: {
                        ...prev.sessions,
                        [sOther.id]: { ...sOther, updatedAt: 2_000 + i },
                    },
                }));
            }
        });

        expect(targetSpy.mock.calls.length - baseCalls).toBe(0);
        await unmount();
    });
});
