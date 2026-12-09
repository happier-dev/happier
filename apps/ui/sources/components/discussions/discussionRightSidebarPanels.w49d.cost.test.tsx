import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { renderScreen, standardCleanup } from "@/dev/testkit";

import {
    createDiscussionRightSidebarPanelsStore,
    DiscussionRightSidebarPanelsContext,
    usePublishDiscussionRightSidebarPanels,
    type DiscussionRightSidebarPanels,
} from "./discussionRightSidebarPanels";

afterEach(() => {
    standardCleanup();
    vi.clearAllMocks();
});

describe("W49-D: discussionRightSidebarPanels cost contract", () => {
    it("suppresses no-op publications for identical or shallow-equal panel maps", () => {
        const store = createDiscussionRightSidebarPanelsStore();
        const listener = vi.fn();
        const unsubscribe = store.subscribe(listener);

        const participants = React.createElement("participants");
        const agents = React.createElement("agents");
        const details = React.createElement("details");
        const first: DiscussionRightSidebarPanels = {
            discussionParticipants: participants,
            discussionAgents: agents,
            discussionDetails: details,
        };

        store.publish(null);
        expect(listener).toHaveBeenCalledTimes(0);

        store.publish(first);
        expect(listener).toHaveBeenCalledTimes(1);

        store.publish(first);
        store.publish({
            discussionParticipants: participants,
            discussionAgents: agents,
            discussionDetails: details,
        });
        expect(listener).toHaveBeenCalledTimes(1);

        store.publish({
            discussionParticipants: React.createElement("participants-updated"),
            discussionAgents: agents,
            discussionDetails: details,
        });
        expect(listener).toHaveBeenCalledTimes(2);

        unsubscribe();
    });

    it("does not re-publish or wake sidebar subscribers on unrelated parent renders", async () => {
        const store = createDiscussionRightSidebarPanelsStore();
        const listener = vi.fn();
        const unsubscribe = store.subscribe(listener);

        const stablePanels: DiscussionRightSidebarPanels = {
            discussionParticipants: React.createElement("participants"),
            discussionAgents: React.createElement("agents"),
            discussionDetails: React.createElement("details"),
        };

        function Publisher({ tick, panels }: Readonly<{ tick: number; panels: DiscussionRightSidebarPanels | null }>) {
            void tick;
            usePublishDiscussionRightSidebarPanels(panels);
            return null;
        }

        const screen = await renderScreen(
            <DiscussionRightSidebarPanelsContext.Provider value={store}>
                <Publisher tick={0} panels={stablePanels} />
            </DiscussionRightSidebarPanelsContext.Provider>,
        );

        expect(listener).toHaveBeenCalledTimes(1);

        for (let tick = 1; tick <= 5; tick += 1) {
            await screen.update(
                <DiscussionRightSidebarPanelsContext.Provider value={store}>
                    <Publisher tick={tick} panels={stablePanels} />
                </DiscussionRightSidebarPanelsContext.Provider>,
            );
        }

        expect(listener).toHaveBeenCalledTimes(1);

        await screen.unmount();
        expect(listener).toHaveBeenCalledTimes(2);
        expect(store.read()).toBeNull();
        unsubscribe();
    });
});
