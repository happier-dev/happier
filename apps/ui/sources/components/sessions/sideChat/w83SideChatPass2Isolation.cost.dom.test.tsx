/** @vitest-environment jsdom */
import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";

import { createSessionFixture, createSessionListRenderableSessionFixture } from "@/dev/testkit/fixtures/sessionFixtures";
import { storage } from "@/sync/domains/state/storageStore";
import * as sessionUtils from "@/utils/sessions/sessionUtils";
import { SideChatWindowTitle } from "./SideChatWindowChrome";
import { createSideChatPresentation } from "./sideChatPresentation";

vi.mock('react-native', async () =>
    (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock(),
);
vi.mock("react-native-unistyles", async () =>
    (await import("@/dev/testkit/mocks/unistyles")).createUnistylesMock(),
);

describe("W83 Pass 2 SideChat isolation & zero-wake contracts", () => {
    it("COST #4: streaming ticks on own session or sibling sessions emit 0 SideChatWindowTitle header recomputations", async () => {
        const home = "w83-sidechat-home";
        const address = { serverId: home, sessionId: "session-a" };
        const previous = storage.getState();

        const sharedMetadata = { name: "Alpha Session", host: "runner", path: "/workspace/alpha" };
        const baseSessionA = createSessionFixture({
            id: "session-a",
            serverId: home,
            metadata: sharedMetadata,
            thinking: false,
            activeAt: 1000,
        });
        const baseRowA = createSessionListRenderableSessionFixture({
            id: "session-a",
            metadata: sharedMetadata,
        });
        const baseRowB = createSessionListRenderableSessionFixture({
            id: "session-b",
            metadata: { name: "Beta Session", host: "runner", path: "/workspace/beta" },
        });

        storage.setState({
            profileScope: { serverId: home, accountId: "account" },
            sessions: { ...previous.sessions, "session-a": baseSessionA },
            sessionListRowsByServerId: {
                ...previous.sessionListRowsByServerId,
                [home]: { "session-a": baseRowA, "session-b": baseRowB },
            },
        });

        const container = document.createElement("div");
        document.body.append(container);
        const root = createRoot(container);
        const getNameSpy = vi.spyOn(sessionUtils, "getSessionName");
        const getSubtitleSpy = vi.spyOn(sessionUtils, "getSessionWorkContextParts");

        try {
            await act(async () => {
                root.render(<SideChatWindowTitle address={address} />);
            });
            expect(container.textContent).toContain("Alpha Session");
            getNameSpy.mockClear();
            getSubtitleSpy.mockClear();

            // 1. 25 streaming/presence ticks on session-a (thinking, activeAt, seq change, header fields unchanged)
            // + 25 sibling updates to session-b in sessionListRowsByServerId[home]
            await act(async () => {
                for (let i = 1; i <= 25; i += 1) {
                    const current = storage.getState();
                    storage.setState({
                        sessions: {
                            ...current.sessions,
                            "session-a": {
                                ...baseSessionA,
                                thinking: i % 2 === 0,
                                activeAt: 1000 + i * 100,
                                seq: i,
                            },
                        },
                        sessionListRowsByServerId: {
                            ...current.sessionListRowsByServerId,
                            [home]: {
                                "session-a": baseRowA,
                                "session-b": {
                                    ...baseRowB,
                                    updatedAt: 2000 + i,
                                },
                            },
                        },
                    });
                }
            });

            expect(getNameSpy).toHaveBeenCalledTimes(0);
            expect(getSubtitleSpy).toHaveBeenCalledTimes(0);

            // 2. Real title rename immediately propagates
            await act(async () => {
                const current = storage.getState();
                const renamedMetadata = { ...sharedMetadata, name: "Alpha Renamed" };
                storage.setState({
                    sessions: {
                        ...current.sessions,
                        "session-a": { ...baseSessionA, metadata: renamedMetadata },
                    },
                    sessionListRowsByServerId: {
                        ...current.sessionListRowsByServerId,
                        [home]: {
                            "session-a": { ...baseRowA, metadata: renamedMetadata },
                            "session-b": baseRowB,
                        },
                    },
                });
            });
            expect(container.textContent).toContain("Alpha Renamed");
        } finally {
            getNameSpy.mockRestore();
            getSubtitleSpy.mockRestore();
            await act(async () => root.unmount());
            storage.setState(previous);
            container.remove();
        }
    });

    it("COST #5: sideChatPresentation.subscribeSwitcher emits 0 wakes on geometry, dockWidth, and collapse updates", () => {
        const presentation = createSideChatPresentation("home", true);
        presentation.open({ serverId: "home", sessionId: "s1" });
        presentation.place("s1", "floating");
        presentation.open({ serverId: "home", sessionId: "s2" });

        expect(typeof presentation.subscribeSwitcher).toBe("function");
        const switcherSpy = vi.fn();
        const unsubscribe = presentation.subscribeSwitcher!(switcherSpy);
        try {
            for (let i = 0; i < 40; i += 1) {
                presentation.commitGeometry("s1", { x: 20 + i, y: 30 + i, width: 420, height: 520 });
                presentation.commitDockWidth(380 + i);
            }
            presentation.collapse("s1");
            expect(switcherSpy).toHaveBeenCalledTimes(0);

            // Real switcher-visible transitions (focus, open, close) wake immediately
            presentation.focus("s1");
            expect(switcherSpy).toHaveBeenCalledTimes(1);
            presentation.open({ serverId: "home", sessionId: "s3" });
            expect(switcherSpy).toHaveBeenCalledTimes(2);
            presentation.close("s2");
            expect(switcherSpy).toHaveBeenCalledTimes(3);
        } finally {
            unsubscribe();
        }
    });
});
