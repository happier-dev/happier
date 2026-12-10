// @vitest-environment jsdom
import * as React from "react";
import { act } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHook, standardCleanup } from "@/dev/testkit";
import * as storageSubscriptions from "@/sync/domains/state/storageSubscriptions";
import { storage } from "@/sync/domains/state/storageStore";
import type { Session } from "@/sync/domains/state/storageTypes";
import { useHomeComposerSuggestions } from "@/components/hub/composer/suggestions/useHomeComposerSuggestions";
import { useSkillMakers } from "@/components/settings/skills/useSkillMakers";
import { useAwaitedMachineArrival } from "@/components/onboarding/detection/useAwaitedMachineArrival";
import { usePetReferencePackage } from "@/components/pets/source/usePetReferencePackage";
import { ParticipantMessageCard } from "@/components/sessions/participants/messages/ParticipantMessageCard";
import { SessionTranscriptSourceProvider } from "@/components/sessions/transcript/source/SessionTranscriptSourceContext";
import * as activeServerRuntime from "@/sync/domains/server/serverRuntime";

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

function spyRealStoragePathWakes(): {
    startCounting: () => void;
    getWakes: () => number;
    getRegisteredPaths: () => readonly (readonly (readonly PropertyKey[])[])[];
} {
    let counting = false;
    let wakes = 0;
    const registered: (readonly (readonly PropertyKey[])[])[] = [];
    const orig = storageSubscriptions.subscribeStoragePaths;
    vi.spyOn(storageSubscriptions, "subscribeStoragePaths").mockImplementation((paths, listener) => {
        registered.push(paths);
        return orig(paths, (event) => {
            if (counting) wakes += 1;
            listener(event);
        });
    });
    return {
        startCounting: () => { counting = true; },
        getWakes: () => wakes,
        getRegisteredPaths: () => registered,
    };
}

describe("W74 Keyed StorageSubscriptionScope Cost Contracts", () => {
    it("useHomeComposerSuggestions wakes 0 times on 15 unrelated Home sessionListRowsByServerId writes", async () => {
        vi.spyOn(activeServerRuntime, "getActiveServerSnapshot").mockReturnValue({
            serverId: "home-a",
            serverUrl: "https://home-a.test",
            generation: 1,
        } as ReturnType<typeof activeServerRuntime.getActiveServerSnapshot>);
        storage.setState({ isDataReady: true });
        const counter = spyRealStoragePathWakes();
        const { unmount } = await renderHook(() => useHomeComposerSuggestions());
        counter.startCounting();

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

        expect(counter.getWakes()).toBe(0);
        await unmount();
    });

    it("useSkillMakers wakes 0 times on 15 unrelated Home sessionListRowsByServerId writes", async () => {
        const scope = { serverId: "home-a", accountId: "acct-1" };
        storage.setState((prev) => ({
            sessionListRowsByServerId: {
                ...prev.sessionListRowsByServerId,
                "home-a": {
                    "sess-maker": makeSession("sess-maker", "home-a", "Maker") as never,
                },
            },
        }));
        const items = [{ creator: { kind: "agent" as const, accountId: "acct-1", sessionId: "sess-maker" } }];
        const counter = spyRealStoragePathWakes();
        const { unmount } = await renderHook(() => useSkillMakers(items, scope));
        counter.startCounting();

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

        expect(counter.getWakes()).toBe(0);
        await unmount();
    });

    it("useAwaitedMachineArrival subscribes to keyed machinePresenceByServerId[home-a] with 0 wakes on unrelated Home writes", async () => {
        storage.setState((prev) => ({
            machinePresenceByServerId: {
                ...prev.machinePresenceByServerId,
                "home-a": {},
            },
        }));
        let keyedPresenceWakes = 0;
        let sawKeyedPresencePath = false;
        let counting = false;
        const orig = storageSubscriptions.subscribeStoragePaths;
        vi.spyOn(storageSubscriptions, "subscribeStoragePaths").mockImplementation((paths, listener) => {
            const isKeyedHomeA = paths.some((p) => p.length === 3 && p[1] === "machinePresenceByServerId" && p[2] === "home-a");
            if (isKeyedHomeA) sawKeyedPresencePath = true;
            return orig(paths, (event) => {
                if (counting && isKeyedHomeA) keyedPresenceWakes += 1;
                listener(event);
            });
        });

        const { unmount } = await renderHook(() => useAwaitedMachineArrival({ serverId: "home-a", enabled: true }));
        counting = true;

        await act(async () => {
            for (let i = 0; i < 15; i += 1) {
                storage.setState((prev) => ({
                    machinePresenceByServerId: {
                        ...prev.machinePresenceByServerId,
                        "home-other": {
                            [`m-${i}`]: { online: true, activeAt: 1000 + i } as never,
                        },
                    },
                }));
            }
        });

        expect(sawKeyedPresencePath).toBe(true);
        expect(keyedPresenceWakes).toBe(0);
        await unmount();
    });

    it("usePetReferencePackage wakes 0 times on 15 unrelated accountPetsById writes", async () => {
        storage.setState({
            accountPetsById: {
                "pet-target": { id: "pet-target", name: "Mochi", origin: { kind: "custom" } } as never,
            },
        });
        const counter = spyRealStoragePathWakes();
        const { unmount } = await renderHook(() => usePetReferencePackage({ kind: "accountPet", accountPetId: "pet-target" }, { enabled: true }));
        counter.startCounting();

        await act(async () => {
            for (let i = 0; i < 15; i += 1) {
                storage.setState((prev) => ({
                    accountPetsById: {
                        ...prev.accountPetsById,
                        [`pet-other-${i}`]: { id: `pet-other-${i}`, name: `Other ${i}`, origin: { kind: "custom" } } as never,
                    },
                }));
            }
        });

        expect(counter.getWakes()).toBe(0);
        await unmount();
    });

    it("ParticipantMessageCard wakes 0 times on 15 unrelated sessionMessages writes", async () => {
        storage.setState((prev) => ({
            sessions: { ...prev.sessions, "sess-target": makeSession("sess-target", "home-a", "Target") },
            sessionMessages: {
                ...prev.sessionMessages,
                "sess-target": { messages: [], messagesVersion: 1 } as never,
            },
        }));
        const source = { kind: "app" as const, sessionId: "sess-target", serverId: "home-a" } as never;
        const payload = {
            v: 1 as const,
            recipient: { kind: "execution_run" as const, runId: "run-1" },
        } as never;
        const counter = spyRealStoragePathWakes();
        const { unmount } = await renderHook(() => (
            <SessionTranscriptSourceProvider source={source}>
                <ParticipantMessageCard payload={payload} messageText="hello" />
            </SessionTranscriptSourceProvider>
        ));
        counter.startCounting();

        await act(async () => {
            for (let i = 0; i < 15; i += 1) {
                storage.setState((prev) => ({
                    sessionMessages: {
                        ...prev.sessionMessages,
                        [`sess-other-${i}`]: { messages: [], messagesVersion: i + 1 } as never,
                    },
                }));
            }
        });

        expect(counter.getWakes()).toBe(0);
        await unmount();
    });
});
