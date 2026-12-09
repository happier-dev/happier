// @vitest-environment jsdom
import * as React from "react";
import { act } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";
import { invokeTestInstanceHandler, renderHook, renderScreen, standardCleanup } from "@/dev/testkit";
import { installPanelCommonModuleMocks } from "@/components/ui/panels/panelTestHelpers";
import { createEntityDragDropRuntime } from "@/components/ui/treeDragDrop/entityDragDropRuntime";
import { createSplitCanvasState, splitCanvasReduce } from "../model/splitCanvasReducer";
import type { SplitCanvasLeafNode, SplitCanvasNode, SplitCanvasState } from "../model/splitCanvasTypes";
import { useSplitCanvasPersistence } from "../hooks/useSplitCanvasPersistence";
import { useSplitCanvasDnD, type SplitCanvasEntityDrop } from "../hooks/useSplitCanvasDnD";
import { SplitCanvasHost } from "../components/SplitCanvasHost";
import { applyDetailsWorkspaceSplitCanvasAction } from "@/components/appShell/panes/details/workspace/detailsWorkspaceSplitCanvas";
import { DetailsSplitWorkspace } from "@/components/appShell/panes/details/workspace/DetailsSplitWorkspace";
import type { AppPaneScopeApi } from "@/components/appShell/panes/hooks/useAppPaneScope";

installPanelCommonModuleMocks();

afterEach(() => {
    standardCleanup();
    vi.restoreAllMocks();
});

function createLeaf(id: string): SplitCanvasLeafNode<string> {
    return { id, kind: "leaf", leafKind: "test", payload: id };
}

describe("W49-B Split Canvas, Persistence & Details Workspace Cost Contracts", () => {
    it("COST #1 (useSplitCanvasPersistence): 10 parent re-renders with unchanged state emit 0 redundant onPersist writes", async () => {
        const onPersist = vi.fn();
        const state = createSplitCanvasState({ root: createLeaf("leaf-a"), focusedLeafId: "leaf-a" });
        const hook = await renderHook(({ tick }: { tick: number }) => {
            void tick;
            return useSplitCanvasPersistence({ state, onPersist });
        }, { initialProps: { tick: 0 } });
        expect(onPersist).toHaveBeenCalledTimes(1);

        onPersist.mockClear();
        for (let tick = 1; tick <= 10; tick++) {
            await hook.rerender({ tick });
        }
        // BEFORE: 10 redundant onPersist writes (because effect depended on fresh `input` object)!
        // AFTER: 0!
        expect(onPersist).toHaveBeenCalledTimes(0);
        await hook.unmount();
    });

    it("COST #2 (splitCanvasReduce & detailsWorkspaceSplitCanvas): preserves exact reference identity on no-op ratio/rebalance/replaceRoot actions", () => {
        const state: SplitCanvasState<string> = {
            root: {
                id: "split-1",
                kind: "split",
                axis: "row",
                ratio: 0.5,
                first: createLeaf("leaf-a"),
                second: createLeaf("leaf-b"),
            },
            focusedLeafId: "leaf-a",
            maximizedLeafId: null,
        };
        // BEFORE: all three allocated new trees & state objects!
        expect(splitCanvasReduce(state, { type: "setSplitRatio", splitId: "split-1", ratio: 0.5 })).toBe(state);
        expect(splitCanvasReduce(state, { type: "setSplitRatio", splitId: "missing", ratio: 0.3 })).toBe(state);
        expect(splitCanvasReduce(state, { type: "rebalanceRatios" })).toBe(state);
        expect(splitCanvasReduce(state, { type: "replaceRoot", root: state.root, focusedLeafId: "leaf-a" })).toBe(state);

        const detailsState = {
            isOpen: true,
            tabState: {},
            tabs: [],
            activeTabKey: null,
            groups: [],
            root: { id: "g1", kind: "leaf" as const, leafKind: "details-group", payload: { groupId: "g1" } },
            focusedGroupId: "g1",
            maximizedGroupId: null,
        };
        expect(applyDetailsWorkspaceSplitCanvasAction(detailsState as never, { type: "focusLeaf", leafId: "g1" })).toBe(detailsState);
    });

    it("COST #3 (useSplitCanvasDnD): 30 idle onLeafLayout / onHostLayout events (e.g. divider drag) trigger 0 runtime.refresh() calls", async () => {
        const runtime = createEntityDragDropRuntime();
        const refreshSpy = vi.spyOn(runtime, "refresh");
        const scope = { serverId: "home", accountId: "acct" };
        const entityDrop: SplitCanvasEntityDrop = {
            runtime,
            id: "canvas",
            scope,
            acceptedKinds: ["session"],
            resolve: () => ({ status: "refused", reason: { code: "noop", message: "noop" } }),
            execute: async () => ({ status: "applied" }),
        };
        const hook = await renderHook(() => useSplitCanvasDnD({
            entityDrop,
            isLeafCurrent: () => true,
            readSplitMeasurement: () => null,
            isSplitOffered: () => true,
        }));
        act(() => {
            hook.getCurrent().registerLeafHost("pane-1", {
                getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 600 }),
            });
        });
        refreshSpy.mockClear();
        for (let i = 0; i < 30; i++) {
            act(() => {
                hook.getCurrent().onLeafLayout("pane-1", { nativeEvent: { layout: { width: 400 + i, height: 600 } } });
                hook.getCurrent().onHostLayout({ nativeEvent: { layout: { width: 800 + i, height: 600 } } });
            });
        }
        // BEFORE: 60 runtime.refresh() calls during idle layout/divider resize! AFTER: 0!
        expect(refreshSpy).toHaveBeenCalledTimes(0);
        await hook.unmount();
    });

    it("COST #4 (DetailsSplitWorkspace): switching focus between group:1 and group:2 does NOT re-render unrelated group:3", async () => {
        const groupRenderCounts = new Map<string, number>();
        const groups = ["group:1", "group:2", "group:3"].map((id, i) => ({
            id,
            tabKeys: [`file:${i}`],
            activeTabKey: `file:${i}`,
            tabs: [{ key: `file:${i}`, kind: "file" as const, title: `${i}.txt`, isPinned: true, isPreview: false, resource: { kind: "file" as const, path: `${i}.txt` } }],
            isFocused: i === 0,
        }));
        const root: SplitCanvasNode<{ groupId: string }> = {
            id: "split:root",
            kind: "split",
            axis: "row",
            ratio: 0.5,
            first: { id: "group:1", kind: "leaf", leafKind: "details-group", payload: { groupId: "group:1" } },
            second: {
                id: "split:nested",
                kind: "split",
                axis: "column",
                ratio: 0.5,
                first: { id: "group:2", kind: "leaf", leafKind: "details-group", payload: { groupId: "group:2" } },
                second: { id: "group:3", kind: "leaf", leafKind: "details-group", payload: { groupId: "group:3" } },
            },
        };
        const renderTabContent = (tab: { key: string }) => {
            groupRenderCounts.set(tab.key, (groupRenderCounts.get(tab.key) ?? 0) + 1);
            return React.createElement("TabBody", { tabKey: tab.key });
        };
        const basePane: AppPaneScopeApi = {
            scopeId: "scope:w49b",
            scopeState: {
                mainHidden: false,
                right: { isOpen: false, activeTabId: null, selectedDestination: null, tabState: {} },
                bottom: { isOpen: false, activeTabId: null, selectedDestination: null, tabState: {} },
                details: {
                    isOpen: true,
                    tabs: groups.flatMap(g => g.tabs),
                    activeTabKey: "file:0",
                    tabState: {},
                    groups,
                    root,
                    focusedGroupId: "group:1",
                    maximizedGroupId: null,
                },
            },
            setMainTab: vi.fn(), openRight: vi.fn(), closeRight: vi.fn(), setRightTab: vi.fn(),
            selectRightDestination: vi.fn(), setRightTabState: vi.fn(), openBottom: vi.fn(), closeBottom: vi.fn(),
            setBottomTab: vi.fn(), selectBottomDestination: vi.fn(), setBottomTabState: vi.fn(),
            openDetailsTab: vi.fn(), replaceDetailsTab: vi.fn(), setDetailsTabState: vi.fn(), patchDetailsTabState: vi.fn(),
            pinDetailsTab: vi.fn(), unpinDetailsTab: vi.fn(), closeDetails: vi.fn(), openDetailsOverlay: vi.fn(),
            closeDetailsOverlay: vi.fn(), closeDetailsTab: vi.fn(), setActiveDetailsTab: vi.fn(), splitDetailsGroup: vi.fn(),
            moveDetailsTabToGroup: vi.fn(), focusDetailsGroup: vi.fn(), setMaximizedDetailsGroup: vi.fn(),
            setDetailsSplitRatio: vi.fn(), closeDetailsGroup: vi.fn(),
        };

        const screen = await renderScreen(<DetailsSplitWorkspace pane={basePane} renderTabContent={renderTabContent} />);
        groupRenderCounts.clear();

        // Switch focus from group:1 -> group:2 (keep same `groups` array reference, only `focusedGroupId` changes)
        const focusedPane: AppPaneScopeApi = {
            ...basePane,
            scopeState: {
                ...basePane.scopeState!,
                details: {
                    ...basePane.scopeState!.details,
                    focusedGroupId: "group:2",
                },
            },
        };
        await screen.update(<DetailsSplitWorkspace pane={focusedPane} renderTabContent={renderTabContent} />);

        // BEFORE: `renderDetailsLeaf` closed over `details.focusedGroupId`, changing identity and re-rendering ALL 3 groups including unrelated group:3 (file:2)!
        // AFTER: group:3 (file:2) renders 0 times!
        expect(groupRenderCounts.get("file:2") ?? 0).toBe(0);
        await screen.unmount();
    });

    it("COST #5 (SplitCanvasHost): focus change with fresh dispatch prop does NOT re-render unaffected leaf C", async () => {
        const renderCounts = new Map<string, number>();
        const renderLeaf = ({ leaf }: Readonly<{ leaf: SplitCanvasLeafNode<string> }>) => {
            renderCounts.set(leaf.id, (renderCounts.get(leaf.id) ?? 0) + 1);
            return React.createElement("LeafBody", { leafId: leaf.id });
        };
        const root: SplitCanvasNode<string> = {
            id: "split-root",
            kind: "split",
            axis: "row",
            ratio: 0.5,
            first: createLeaf("leaf-a"),
            second: {
                id: "split-nested",
                kind: "split",
                axis: "column",
                ratio: 0.5,
                first: createLeaf("leaf-b"),
                second: createLeaf("leaf-c"),
            },
        };
        const state: SplitCanvasState<string> = { root, focusedLeafId: "leaf-a", maximizedLeafId: null };
        const screen = await renderScreen(<SplitCanvasHost state={state} dispatch={() => {}} renderLeaf={renderLeaf} />);
        await act(async () => {
            invokeTestInstanceHandler(screen.findByTestId("split-canvas-host"), "onLayout", { nativeEvent: { layout: { width: 1000, height: 600 } } });
        });
        renderCounts.clear();

        // Update focus with a NEW inline dispatch callback (common in parent components)
        await screen.update(<SplitCanvasHost state={{ ...state, focusedLeafId: "leaf-b" }} dispatch={() => {}} renderLeaf={renderLeaf} />);
        // BEFORE: SplitCanvasLeafRenderer received `props.dispatch` directly instead of stable `useEventCallback(props.dispatch)`, forcing leaf-c to re-render!
        // AFTER: leaf-c renders 0 times!
        expect(renderCounts.get("leaf-c") ?? 0).toBe(0);
        await screen.unmount();
    });
});
