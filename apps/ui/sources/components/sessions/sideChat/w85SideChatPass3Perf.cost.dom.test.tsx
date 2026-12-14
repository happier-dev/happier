/** @vitest-environment jsdom */
import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";

import { createSessionFixture, createSessionListRenderableSessionFixture } from "@/dev/testkit/fixtures/sessionFixtures";
import type { SessionListIndexItem } from "@/sync/domains/sessionList/sessionListIndex";
import { storage } from "@/sync/domains/state/storageStore";
import { SideChatWindowTitle } from "./SideChatWindowChrome";
import { createSideChatPresentation } from "./sideChatPresentation";

vi.mock('react-native', async () =>
    (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock(),
);
vi.mock("react-native-unistyles", async () =>
    (await import("@/dev/testkit/mocks/unistyles")).createUnistylesMock(),
);

describe("W85 Pass 3 SideChat overlay isolation & O(1) header lookup contracts", () => {
    it("COST #5: floating side-chat switching (open), minimize (collapse), and restore emit 0 layoutListeners wakes and 0 sibling window wakes", () => {
        const presentation = createSideChatPresentation("home", true);
        presentation.open({ serverId: "home", sessionId: "s1" });
        presentation.place("s1", "floating");
        presentation.open({ serverId: "home", sessionId: "s2" });
        presentation.open({ serverId: "home", sessionId: "s3" });

        const layoutSpy = vi.fn();
        const s2Spy = vi.fn();
        const recordSpy = vi.fn();
        const unsubLayout = presentation.subscribeLayout(layoutSpy);
        const unsubS2 = presentation.subscribeWindow("s2", s2Spy);
        const unsubRecords = presentation.subscribeRecords(recordSpy);

        try {
            // Switch between s1 and s3 via open() 20 times + minimize/restore s1 20 times
            for (let i = 0; i < 20; i += 1) {
                presentation.open({ serverId: "home", sessionId: "s1" });
                presentation.collapse("s1");
                presentation.open({ serverId: "home", sessionId: "s1" });
                presentation.open({ serverId: "home", sessionId: "s3" });
            }

            expect(layoutSpy).toHaveBeenCalledTimes(0);
            expect(s2Spy).toHaveBeenCalledTimes(0);

            // Repinning a floating chat recordRef STILL wakes recordListeners
            presentation.open({ serverId: "home", sessionId: "s1" }, { kind: "board", id: "b1" });
            expect(recordSpy).toHaveBeenCalledTimes(1);
            expect(layoutSpy).toHaveBeenCalledTimes(0);

            // Real docked transition & docked collapse STILL wake layoutListeners
            presentation.place("s1", "docked");
            expect(layoutSpy).toHaveBeenCalledTimes(1);
            presentation.collapse("s1");
            expect(layoutSpy).toHaveBeenCalledTimes(2);
        } finally {
            unsubLayout();
            unsubS2();
            unsubRecords();
        }
    });

    it("COST #6: SideChatWindowTitle resolves sessionListRowsByServerId in O(1) without linearly scanning sessionListIndexByServerId", async () => {
        const home = "w85-sc-home";
        const address = { serverId: home, sessionId: "session-target" };
        const previous = storage.getState();

        const baseSession = createSessionFixture({
            id: "session-target",
            serverId: home,
            metadata: { name: "Target Chat", host: "runner", path: "/workspace/target" },
        });
        const baseRow = createSessionListRenderableSessionFixture({
            id: "session-target",
            metadata: { name: "Target Chat", host: "runner", path: "/workspace/target" },
        });

        let indexFindCalls = 0;
        const largeIndex: SessionListIndexItem[] = Array.from({ length: 2000 }, (_, i) => ({
            type: "session",
            serverId: home,
            sessionId: i === 1999 ? "session-target" : `other-session-${i}`,
            serverName: "Home",
            key: `${home}:s-${i}`,
            isPinned: false,
            updatedAt: i,
        } as unknown as SessionListIndexItem));
        const trackedIndex = new Proxy(largeIndex, {
            get(target, prop, receiver) {
                if (prop === "find") {
                    indexFindCalls += 1;
                }
                return Reflect.get(target, prop, receiver);
            },
        });

        storage.setState({
            profileScope: { serverId: home, accountId: "account" },
            sessions: { ...previous.sessions, "session-target": baseSession },
            sessionListRowsByServerId: {
                ...previous.sessionListRowsByServerId,
                [home]: { "session-target": baseRow },
            },
            sessionListIndexByServerId: {
                ...previous.sessionListIndexByServerId,
                [home]: trackedIndex,
            },
        });

        const container = document.createElement("div");
        document.body.append(container);
        const root = createRoot(container);

        try {
            // Measure unmounted baseline scans (from background storage subscribers) for 10 renames
            indexFindCalls = 0;
            for (let i = 1; i <= 10; i += 1) {
                const current = storage.getState();
                const nextMeta = { name: `Baseline ${i}`, host: "runner", path: "/workspace/target" };
                storage.setState({
                    sessions: { ...current.sessions, "session-target": { ...baseSession, metadata: nextMeta } },
                    sessionListRowsByServerId: {
                        ...current.sessionListRowsByServerId,
                        [home]: { "session-target": { ...baseRow, metadata: nextMeta } },
                    },
                });
            }
            const baselineFinds = indexFindCalls;

            // Mount SideChatWindowTitle: mounting itself must perform 0 index scans
            indexFindCalls = 0;
            await act(async () => {
                root.render(<SideChatWindowTitle address={address} />);
            });
            expect(container.textContent).toContain("Baseline 10");
            expect(indexFindCalls).toBe(0);

            // Rename 10 times with SideChatWindowTitle mounted — must add 0 index scans over baseline!
            indexFindCalls = 0;
            await act(async () => {
                for (let i = 1; i <= 10; i += 1) {
                    const current = storage.getState();
                    const nextMeta = { name: `Target Chat ${i}`, host: "runner", path: "/workspace/target" };
                    storage.setState({
                        sessions: {
                            ...current.sessions,
                            "session-target": { ...baseSession, metadata: nextMeta },
                        },
                        sessionListRowsByServerId: {
                            ...current.sessionListRowsByServerId,
                            [home]: { "session-target": { ...baseRow, metadata: nextMeta } },
                        },
                    });
                }
            });
            expect(container.textContent).toContain("Target Chat 10");
            expect(indexFindCalls - baselineFinds).toBe(0);
        } finally {
            await act(async () => root.unmount());
            storage.setState(previous);
            container.remove();
        }
    });
});
