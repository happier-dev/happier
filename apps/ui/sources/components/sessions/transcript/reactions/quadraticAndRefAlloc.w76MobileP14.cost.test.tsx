import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { renderScreen, standardCleanup } from "@/dev/testkit";
import { summarizeMessageReactions } from "./messageReactionSummary";
import { hideBackgroundWorkspacePreviews, type WorkspaceState } from "@/components/appShell/workspace/workspaceState";
import { createWorkspaceTabsSync } from "@/components/appShell/workspace/workspaceTabsSync";
import type { SharedWorkspaceTabs } from "@/components/appShell/workspace/workspaceSyncedTabs";

vi.mock("@/sync/sync", () => ({
    sync: { getSyncTuning: () => ({}) },
}));

describe("W76 Mobile Native Pass 14 — O(N) hot-path scans and steady-state useRef allocation contracts", () => {
    afterEach(() => {
        vi.restoreAllMocks();
        standardCleanup();
    });

    it("summarizeMessageReactions and hideBackgroundWorkspacePreviews avoid quadratic Array.prototype.includes scans", () => {
        const reactions = Array.from({ length: 400 }, (_, i) => ({
            actorId: `actor-${i % 250}`,
            equalityToken: `tok-${i}`,
            reaction: { kind: "unicode" as const, emoji: "🔥" },
        }));

        const includesSpy = vi.spyOn(Array.prototype, "includes");
        const pills = summarizeMessageReactions(reactions, "actor-0", null);
        const reactionIncludesCalls = includesSpy.mock.calls.length;
        includesSpy.mockRestore();

        expect(pills).toHaveLength(1);
        expect(pills[0]!.count).toBe(250);
        expect(pills[0]!.mine).toBe(true);
        expect(reactionIncludesCalls).toBe(0);

        const tabIds = Array.from({ length: 200 }, (_, i) => `t-${i}`);
        const tabs: Record<string, { id: string; preview?: boolean }> = {};
        for (let i = 0; i < 200; i += 1) {
            tabs[`t-${i}`] = { id: `t-${i}`, preview: i >= 180 };
        }
        const group = {
            id: "g-1",
            tabIds,
            mru: [...tabIds].reverse(),
            activeTabId: "t-0",
        };
        const state = { tabs } as unknown as WorkspaceState;

        const workspaceIncludesSpy = vi.spyOn(Array.prototype, "includes");
        const filtered = hideBackgroundWorkspacePreviews(state, group as never);
        const workspaceIncludesCalls = workspaceIncludesSpy.mock.calls.length;
        workspaceIncludesSpy.mockRestore();

        expect(filtered.tabIds.length).toBe(181);
        expect(filtered.mru.length).toBe(181);
        expect(workspaceIncludesCalls).toBe(0);
    });

    it("createWorkspaceTabsSync rememberNormalizedAliases indexes kept tabs in O(N) with 0 Array.prototype.find scans", async () => {
        const order: string[] = [];
        const tabsById: SharedWorkspaceTabs["tabsById"] = {} as SharedWorkspaceTabs["tabsById"];
        for (let i = 0; i < 80; i += 1) {
            const keptId = `kept-${i}`;
            const dupId = `dup-${i}`;
            const target = { kind: "settings", params: { pageId: `page-${i}` } } as never;
            order.push(keptId, dupId);
            (tabsById as Record<string, unknown>)[keptId] = { id: keptId, target, pinned: false };
            (tabsById as Record<string, unknown>)[dupId] = { id: dupId, target, pinned: false };
        }
        const raw: SharedWorkspaceTabs = {
            v: 1,
            order,
            tabsById,
            pairs: [],
        } as unknown as SharedWorkspaceTabs;

        const normalizedOrder = order.filter((id) => id.startsWith("kept-"));
        const normalizedTabsById: Record<string, unknown> = {};
        for (const id of normalizedOrder) normalizedTabsById[id] = (tabsById as Record<string, unknown>)[id];
        const normalized = { ...raw, order: normalizedOrder, tabsById: normalizedTabsById } as unknown as SharedWorkspaceTabs;

        const onRecord = vi.fn();
        const controller = createWorkspaceTabsSync({
            transport: {
                read: async () => ({ value: raw, version: 1 }),
                compareAndSet: async () => ({ success: true, version: 2 }),
            },
            onRecord,
            normalizeRecord: () => normalized,
            destinationIdentity: (target: unknown) => String((target as { params?: { pageId?: string } }).params?.pageId ?? ""),
        });

        const findSpy = vi.spyOn(Array.prototype, "find");
        await controller.refresh();
        const findCalls = findSpy.mock.calls.length;
        findSpy.mockRestore();

        expect(onRecord).toHaveBeenCalledTimes(1);
        expect(findCalls).toBe(0);
    });

    it("useTranscriptRowEvidenceTelemetry allocates 0 delta Maps across 5 steady-state re-renders", async () => {
        const { useTranscriptRowEvidenceTelemetry } = await import(
            "@/components/sessions/transcript/viewport/telemetryHost/rowEvidenceTelemetry"
        );
        const listDataRef = { current: [] as const };
        const listLayoutHeightRef = { current: 800 };
        const listRef = { current: null };
        const recordViewportTelemetryEvent = vi.fn();
        const resolveViewportTelemetryMode = vi.fn(() => "user-unpinned" as const);

        let counting = false;
        let mapAllocs = 0;
        const OriginalMap = globalThis.Map;

        function Probe(props: Readonly<{ tick: number }>) {
            void props.tick;
            const prevCounting = counting;
            counting = true;
            try {
                useTranscriptRowEvidenceTelemetry({
                    listDataRef,
                    listLayoutHeightRef,
                    listRef,
                    recordViewportTelemetryEvent,
                    resolveViewportTelemetryMode,
                    sessionId: "sess-1",
                });
            } finally {
                counting = prevCounting;
            }
            return null;
        }

        const screen = await renderScreen(<Probe tick={0} />);

        globalThis.Map = new Proxy(OriginalMap, {
            construct(target, args, newTarget) {
                if (counting) mapAllocs += 1;
                return Reflect.construct(target, args, newTarget);
            },
        });
        try {
            for (let tick = 1; tick <= 5; tick += 1) {
                await screen.update(<Probe tick={tick} />);
            }
        } finally {
            globalThis.Map = OriginalMap;
        }

        expect(mapAllocs).toBe(0);
    });
});
