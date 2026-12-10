// @vitest-environment jsdom
import { act } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/sync/sync", () => ({
    sync: {
        ensureSessionVisibleForMessageRoute: vi.fn(() => new Promise(() => {})),
        getSessionEncryption: vi.fn(() => null),
    },
}));
import { renderHook, standardCleanup } from "@/dev/testkit";
import * as storageSubscriptions from "@/sync/domains/state/storageSubscriptions";
import { storage } from "@/sync/domains/state/storageStore";
import type { Machine, Session } from "@/sync/domains/state/storageTypes";
import { useHydrateSessionForRoute } from "@/hooks/session/useHydrateSessionForRoute";
import { useSessionAudienceContext } from "@/hooks/teams/useSessionAudienceContext";
import { useAskUserQuestionHandler } from "@/components/tools/renderers/workflow/useAskUserQuestionHandler";
import { useSessionSkillApplicationFacts } from "@/sync/domains/capabilities/session/useSessionCapabilities";
import { useBulkSessionMachineLabels } from "@/components/sessions/bulkCompose/useBulkSessionTargetIdentities";

const baselineState = storage.getState();

afterEach(() => {
    standardCleanup();
    vi.restoreAllMocks();
    storage.setState(baselineState, true);
});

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

function makeMachine(id: string, host: string): Machine {
    return {
        id,
        seq: 1,
        createdAt: 1_000,
        updatedAt: 1_000,
        active: true,
        activeAt: 1_000,
        metadata: { host, platform: "linux", happyCliVersion: "0.3.0", homeDir: "/home/dev", happyHomeDir: "/home/dev/.happier" },
        metadataVersion: 1,
        daemonState: null,
        daemonStateVersion: 1,
    } as unknown as Machine;
}

function spyRealStoragePathWakes(targetField?: PropertyKey): {
    startCounting: () => void;
    getWakes: () => number;
} {
    let counting = false;
    let wakes = 0;
    const orig = storageSubscriptions.subscribeStoragePaths;
    vi.spyOn(storageSubscriptions, "subscribeStoragePaths").mockImplementation((paths, listener) => {
        const matchesField = targetField === undefined || paths.some((p) => p[1] === targetField);
        return orig(paths, (event) => {
            if (counting && matchesField) wakes += 1;
            listener(event);
        });
    });
    return {
        startCounting: () => { counting = true; },
        getWakes: () => wakes,
    };
}

describe("W75 Keyed StorageSubscriptionScope Cost Contracts", () => {
    it("useHydrateSessionForRoute wakes 0 times on 15 unrelated Home sessionListRowsByServerId writes", async () => {
        storage.setState((prev) => ({
            sessions: { ...prev.sessions, "sess-target": makeSession("sess-target", "home-a", "Target") },
            sessionListRowsByServerId: {
                ...prev.sessionListRowsByServerId,
                "home-a": { "sess-target": makeSession("sess-target", "home-a", "Target") as never },
            },
        }));
        const counter = spyRealStoragePathWakes("sessionListRowsByServerId");
        const { unmount } = await renderHook(() =>
            useHydrateSessionForRoute("sess-target", "w75-test", { serverId: "home-a", hydrateMessages: false }),
        );
        counter.startCounting();

        await act(async () => {
            for (let i = 0; i < 15; i += 1) {
                storage.setState((prev) => ({
                    sessionListRowsByServerId: {
                        ...prev.sessionListRowsByServerId,
                        "home-other": { [`s-${i}`]: makeSession(`s-${i}`, "home-other", `Other ${i}`) as never },
                    },
                }));
            }
        });

        expect(counter.getWakes()).toBe(0);
        await unmount();
    });

    it("useSessionAudienceContext wakes 0 times on unrelated Home writes and uses 0 JSON.stringify/parse for address stabilization", async () => {
        const stringifySpy = vi.spyOn(JSON, "stringify");
        const parseSpy = vi.spyOn(JSON, "parse");
        const counter = spyRealStoragePathWakes("sessionListRowsByServerId");
        const addresses = [{ serverId: "home-a", sessionId: "sess-1" }] as const;
        const { rerender, unmount } = await renderHook(
            ({ list }: { list: readonly { serverId: string; sessionId: string }[] }) => useSessionAudienceContext(list),
            { initialProps: { list: addresses } },
        );
        for (let i = 0; i < 5; i += 1) {
            await rerender({ list: [{ serverId: "home-a", sessionId: "sess-1" }] });
        }
        counter.startCounting();

        await act(async () => {
            for (let i = 0; i < 15; i += 1) {
                storage.setState((prev) => ({
                    sessionListRowsByServerId: {
                        ...prev.sessionListRowsByServerId,
                        "home-other": { [`s-${i}`]: makeSession(`s-${i}`, "home-other", `Other ${i}`) as never },
                    },
                }));
            }
        });

        expect(counter.getWakes()).toBe(0);
        const addrStringify = stringifySpy.mock.calls.filter(([arg]) => Array.isArray(arg) && Array.isArray(arg[0]) && typeof arg[0][0] === "string" && arg[0][0].includes("sess-1")).length;
        const addrParse = parseSpy.mock.calls.filter(([arg]) => typeof arg === "string" && arg.includes("sess-1")).length;
        expect(addrStringify).toBe(0);
        expect(addrParse).toBe(0);
        await unmount();
    });

    it("useAskUserQuestionHandler wakes 0 times on 15 unrelated Home sessionListRowsByServerId writes", async () => {
        const counter = spyRealStoragePathWakes("sessionListRowsByServerId");
        const { unmount } = await renderHook(() =>
            useAskUserQuestionHandler({ kind: "session", sessionId: "sess-mgr" }, "home-a"),
        );
        counter.startCounting();

        await act(async () => {
            for (let i = 0; i < 15; i += 1) {
                storage.setState((prev) => ({
                    sessionListRowsByServerId: {
                        ...prev.sessionListRowsByServerId,
                        "home-other": { [`s-${i}`]: makeSession(`s-${i}`, "home-other", `Other ${i}`) as never },
                    },
                }));
            }
        });

        expect(counter.getWakes()).toBe(0);
        await unmount();
    });

    it("useSessionSkillApplicationFacts wakes 0 times on 15 unrelated Home sessionListRowsByServerId writes", async () => {
        const counter = spyRealStoragePathWakes("sessionListRowsByServerId");
        const { unmount } = await renderHook(() =>
            useSessionSkillApplicationFacts("sess-target", "skill-1", "home-a"),
        );
        counter.startCounting();

        await act(async () => {
            for (let i = 0; i < 15; i += 1) {
                storage.setState((prev) => ({
                    sessionListRowsByServerId: {
                        ...prev.sessionListRowsByServerId,
                        "home-other": { [`s-${i}`]: makeSession(`s-${i}`, "home-other", `Other ${i}`) as never },
                    },
                }));
            }
        });

        expect(counter.getWakes()).toBe(0);
        await unmount();
    });

    it("useBulkSessionMachineLabels wakes 0 times on 15 unrelated machine and Home inventory writes", async () => {
        storage.setState((prev) => ({
            machines: { ...prev.machines, "m-target": makeMachine("m-target", "devbox-a") },
            machineListByServerId: {
                ...prev.machineListByServerId,
                "home-a": [makeMachine("m-target", "devbox-a")],
            },
        }));
        const counter = spyRealStoragePathWakes();
        const targets = [{ serverId: "home-a", machineId: "m-target" }] as const;
        const { unmount } = await renderHook(() => useBulkSessionMachineLabels(targets));
        counter.startCounting();

        await act(async () => {
            for (let i = 0; i < 15; i += 1) {
                storage.setState((prev) => ({
                    machines: { ...prev.machines, [`m-other-${i}`]: makeMachine(`m-other-${i}`, `other-${i}`) },
                    machineListByServerId: {
                        ...prev.machineListByServerId,
                        "home-other": [makeMachine(`m-other-${i}`, `other-${i}`)],
                    },
                }));
            }
        });

        expect(counter.getWakes()).toBe(0);
        await unmount();
    });
});
