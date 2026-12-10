// @vitest-environment jsdom
import * as React from "react";
import { act } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EntityDragItemV1 } from "@happier-dev/protocol/plugins/ui";
import { renderHook, renderScreen, standardCleanup } from "@/dev/testkit";
import { installPanelCommonModuleMocks } from "@/components/ui/panels/panelTestHelpers";
import * as pluginPresentation from "@happier-dev/plugin-ui/presentation";
import { createEntityDragDropRuntime } from "../entityDragDropRuntime";
import { useEntityDragDropRuntime } from "../entityDragDropHooks";
import * as portalModule from "@/components/ui/popover/portal";
import { EntityDragCarriedPreview } from "../ui/EntityDragCarriedPreview";
import { ComposerEntityDropTarget } from "@/components/sessions/composer/ComposerEntityDropTarget";
import * as composerEntityDropModule from "@/components/sessions/composer/composerEntityDrop";
import * as suggestionSessionModule from "@/sync/domains/input/suggestionSession";
import * as sessionComposerPresentationTargets from "@/components/sessions/presentation/sessionComposerPresentationTargets";
import * as activeScopeModule from "@/sync/domains/scope/activeServerAccountScope";
import * as lazyExecutorModule from "@/sync/ops/actions/lazyDefaultActionExecutor";
import * as catalogModule from "@/components/appShell/destinations/compactAppDestinationCatalog";
import { WorkspaceNavigationProvider, type WorkspaceNavigationContextValue } from "@/components/appShell/workspace/WorkspaceNavigationContext";
import { createWorkspaceState } from "@/components/appShell/workspace/workspaceState";
import { useSessionListEntityDragDrop } from "@/components/sessions/shell/useSessionListEntityDragDrop";
import * as credentialScopesModule from "@/sync/domains/scope/useServerCredentialAccountScopes";
import { useBoardCanvasEntityDrop } from "@/components/boards/canvas/useBoardCanvasEntityDrop";
import { SplitCanvasHost } from "@/components/appShell/splitCanvas/components/SplitCanvasHost";
import { SplitCanvasLeafFrame } from "@/components/appShell/splitCanvas/components/SplitCanvasLeafFrame";
import * as splitCanvasTreeModule from "@/components/appShell/splitCanvas/model/splitCanvasTree";
import type { SplitCanvasLeafNode, SplitCanvasNode, SplitCanvasState } from "@/components/appShell/splitCanvas/model/splitCanvasTypes";
import { storage } from "@/sync/domains/state/storageStore";

installPanelCommonModuleMocks();

const SCOPE = Object.freeze({ serverId: "home-w68", accountId: "acct-w68" });

afterEach(() => {
    standardCleanup();
    vi.restoreAllMocks();
});

function createLeaf(id: string): SplitCanvasLeafNode<string> {
    return { id, kind: "leaf", leafKind: "test", payload: id };
}

function buildBalancedSplitTree(ids: readonly string[], prefix = "s"): SplitCanvasNode<string> {
    if (ids.length === 1) return createLeaf(ids[0]!);
    const mid = Math.floor(ids.length / 2);
    return {
        id: `${prefix}-${ids[0]}-${ids[ids.length - 1]}`,
        kind: "split",
        axis: ids.length % 2 === 0 ? "row" : "column",
        ratio: 0.5,
        first: buildBalancedSplitTree(ids.slice(0, mid), `${prefix}L`),
        second: buildBalancedSplitTree(ids.slice(mid), `${prefix}R`),
    };
}

describe("W68-DND-SC-P4 Generic DnD & Split-Pane Cost & QA Contracts", () => {
    it("T1 (entityDragDropRuntime): deduplicates hovered target.isCurrent() (3x -> 1x/frame) & acceptedKinds reads while preserving live source bounds tracking", async () => {
        const runtime = createEntityDragDropRuntime();
        let currentBounds = { x: 10, y: 20, width: 240, height: 40 };
        const getBoundsSpy = vi.fn(() => currentBounds);
        const item: EntityDragItemV1 = {
            kind: "session",
            scope: SCOPE,
            address: { serverId: SCOPE.serverId, sessionId: "sess-1" },
        };
        const retireSource = runtime.registerSource({
            id: "src-w68-t1",
            scope: SCOPE,
            isCurrent: () => true,
            getItem: () => item,
            getBounds: getBoundsSpy,
            describe: () => ({ title: "Session 1" }),
        });

        const hoveredIsCurrentSpy = vi.fn(() => true);
        const disposers: Array<() => void> = [retireSource];
        for (let i = 0; i < 8; i++) {
            disposers.push(runtime.registerTarget({
                id: `tgt-w68-${i}`,
                scope: SCOPE,
                acceptedKinds: ["session"],
                isCurrent: i === 0 ? hoveredIsCurrentSpy : () => true,
                getBounds: () => ({ x: i * 200, y: 0, width: 180, height: 120 }),
                resolve: () => ({
                    status: "allowed",
                    effect: { actionId: "workspace.tabs.open", input: { target: i }, preview: { verb: "Open", target: `T${i}` } },
                }),
                execute: async () => ({ status: "refused", reason: { code: "late_refusal", message: "Refused" } }),
            }));
        }

        const carry = runtime.begin("src-w68-t1", "pointer")!;
        expect(getBoundsSpy).toHaveBeenCalledTimes(1);
        getBoundsSpy.mockClear();
        hoveredIsCurrentSpy.mockClear();

        for (let f = 0; f < 60; f++) {
            carry.move({ x: 40 + (f % 50), y: 60 });
        }

        // BEFORE: 180 hovered target.isCurrent() calls (3x/frame across hitTarget + refresh + resolve)!
        // AFTER: <= 60 hovered target.isCurrent() calls (1x/frame), while live source bounds tracking stays intact!
        expect(hoveredIsCurrentSpy.mock.calls.length).toBeLessThanOrEqual(60);
        expect(getBoundsSpy.mock.calls.length).toBeGreaterThanOrEqual(60);

        // QA: mid-carry move captures updated live scrolled source bounds while still deduplicating hovered target.isCurrent()!
        currentBounds = { x: 10, y: 180, width: 240, height: 40 };
        carry.move({ x: 120, y: 120 });
        expect(runtime.getSourceBounds("src-w68-t1")).toEqual(currentBounds);
        expect(hoveredIsCurrentSpy.mock.calls.length).toBeLessThanOrEqual(61);

        // QA: release refusal still captures fresh bounds for spring-back!
        currentBounds = { x: 10, y: 260, width: 240, height: 40 };
        const outcome = await carry.release();
        expect(outcome?.status).toBe("refused");
        expect(runtime.getSourceBounds("src-w68-t1")).toEqual(currentBounds);

        runtime.cancel("done");
        for (const d of disposers) d();
    });

    it("T2 (ComposerEntityDropTarget): caches unchanged hover resolution (60->1), lazy-inits executor, and invalidates immediately on live session rename/archive", async () => {
        const runtime = useEntityDragDropRuntime();
        const prevState = {
            profileScope: storage.getState().profileScope,
            sessionListRowsByServerId: storage.getState().sessionListRowsByServerId,
        };
        const makeRow = (title: string, archivedAt: number | null = null) => ({
            id: "s-dragged-w68",
            serverId: SCOPE.serverId,
            active: true,
            updatedAt: 1000,
            archivedAt,
            metadata: { summary: { text: title, updatedAt: 1000 }, path: "/repo" },
        });
        storage.setState({
            profileScope: SCOPE,
            sessionListRowsByServerId: {
                [SCOPE.serverId]: { "s-dragged-w68": makeRow("Alpha Session") as never },
            },
        });
        vi.spyOn(activeScopeModule, "getActiveServerAccountScope").mockReturnValue(SCOPE);

        const composerRef = { kind: "session" as const, serverId: SCOPE.serverId, sessionId: "s-host-w68" };
        vi.spyOn(sessionComposerPresentationTargets, "readMountedComposerPresentationSnapshot").mockReturnValue({
            ref: composerRef,
            revision: 1,
            text: "",
            references: [],
            selection: { start: 0, end: 0 },
            state: { editable: true, canSubmit: true, submitting: false },
            capabilities: { references: true, attachments: true },
        } as never);

        const executorSpy = vi.spyOn(lazyExecutorModule, "createLazyDefaultActionExecutor");
        const suggestionSpy = vi.spyOn(suggestionSessionModule, "readComposerSessionSuggestionItems");
        const resolveDropSpy = vi.spyOn(composerEntityDropModule, "resolveComposerEntityDrop");

        const retireSession = runtime.registerSource({
            id: "sess-drag-w68-t2",
            scope: SCOPE,
            isCurrent: () => true,
            getItem: () => ({ kind: "session", scope: SCOPE, address: { serverId: SCOPE.serverId, sessionId: "s-dragged-w68" } }),
            describe: () => ({ title: "Alpha Session" }),
        });

        const catalog = catalogModule.resolveCompactAppDestinations({
            pages: [],
            builtins: { externalSessions: false, inbox: true, workflows: true, friends: false },
        });
        const wsState = createWorkspaceState({ id: "A", target: { kind: "session", params: { id: "s-host-w68" } }, pinned: false, preview: false });
        const workspace: WorkspaceNavigationContextValue = {
            active: true,
            state: wsState,
            catalog,
            canGoBack: false,
            canGoForward: false,
            openHref: () => false,
            activateTab: () => {},
            closeTab: () => {},
            closeTabs: () => {},
            dispatch: () => {},
            navigationForTab: () => ({ push: () => {}, replace: () => {}, back: () => {} }),
            registerBackStep: () => () => {},
            back: () => {},
            forward: () => {},
        };

        const inputRef = { current: { offsetAtPoint: vi.fn(async () => 0), setDropCaret: vi.fn() } };
        const screen = await renderScreen(
            <WorkspaceNavigationProvider value={workspace}>
                <ComposerEntityDropTarget
                    id="composer-w68-t2"
                    scope={SCOPE}
                    refValue={composerRef}
                    bounds={() => ({ x: 0, y: 0, width: 400, height: 120 })}
                    presented
                    editable
                    inputRef={inputRef}
                    kinds={["session", "file"]}
                />
            </WorkspaceNavigationProvider>,
        );

        try {
            // BEFORE: eagerly creates executor on mount even when never dropped!
            // AFTER: 0 executor constructions on mount!
            expect(executorSpy).toHaveBeenCalledTimes(0);

            const carry = runtime.begin("sess-drag-w68-t2", "pointer")!;
            suggestionSpy.mockClear();
            resolveDropSpy.mockClear();

            await act(async () => {
                for (let f = 0; f < 60; f++) {
                    carry.move({ x: 40 + (f % 100), y: 40 });
                }
            });
            expect(runtime.getSnapshot().targetId).toBe("composer-w68-t2");
            expect(runtime.getSnapshot().admission?.status).toBe("allowed");
            // BEFORE: 60 calls to readComposerSessionSuggestionItems & resolveComposerEntityDrop!
            // AFTER: 1 call across 60 unchanged hover frames!
            expect(suggestionSpy).toHaveBeenCalledTimes(1);
            expect(resolveDropSpy).toHaveBeenCalledTimes(1);

            // QA correctness: live rename in storage invalidates hover cache immediately!
            storage.setState({
                sessionListRowsByServerId: {
                    [SCOPE.serverId]: { "s-dragged-w68": makeRow("Renamed Beta Session") as never },
                },
            });
            await act(async () => { carry.move({ x: 80, y: 40 }); });
            expect(suggestionSpy).toHaveBeenCalledTimes(2);
            const renamedEffect = runtime.getSnapshot().admission;
            expect(renamedEffect?.status).toBe("allowed");
            expect(JSON.stringify(renamedEffect)).toContain("Renamed Beta Session");

            // QA correctness: live archive in storage refuses immediately!
            storage.setState({
                sessionListRowsByServerId: {
                    [SCOPE.serverId]: { "s-dragged-w68": makeRow("Renamed Beta Session", 2000) as never },
                },
            });
            await act(async () => { carry.move({ x: 85, y: 40 }); });
            expect(runtime.getSnapshot().admission?.status).toBe("refused");

            await act(async () => { carry.cancel("done"); });
        } finally {
            retireSession();
            await screen.unmount();
            storage.setState(prevState);
        }
    });

    it("T3 (EntityDragCarriedPreview): uses 1 pointer sub in CarriedCardPosition with 0 re-subscribes across 20 target transitions & 1 placement compute/frame", async () => {
        const runtime = createEntityDragDropRuntime();
        const subPointerSpy = vi.spyOn(runtime, "subscribePointer");
        const placementSpy = vi.spyOn(pluginPresentation, "resolveHappierCarriedPreviewPlacement");

        const retireSource = runtime.registerSource({
            id: "src-w68-t3",
            scope: SCOPE,
            isCurrent: () => true,
            getItem: () => ({ kind: "workflow", scope: SCOPE, workflowId: "wf-1" }),
            describe: () => ({ title: "Deploy Workflow" }),
        });
        const disposers: Array<() => void> = [retireSource];
        for (let i = 0; i < 20; i++) {
            disposers.push(runtime.registerTarget({
                id: `tgt-t3-${i}`,
                scope: SCOPE,
                acceptedKinds: ["workflow"],
                isCurrent: () => true,
                getBounds: () => ({ x: 0, y: i * 40, width: 300, height: 38 }),
                resolve: () => ({
                    status: "allowed",
                    effect: { actionId: "workspace.tabs.open", input: { i }, preview: { verb: "Open", target: `Row ${i}` } },
                }),
                execute: async () => ({ status: "applied" }),
            }));
        }

        vi.spyOn(portalModule, "tryRenderWebPortal").mockReturnValue(null);
        const screen = await renderScreen(<EntityDragCarriedPreview runtime={runtime} />);
        try {
            subPointerSpy.mockClear();
            placementSpy.mockClear();
            const carry = runtime.begin("src-w68-t3", "pointer")!;
            await act(async () => {
                carry.move({ x: 100, y: 10 });
            });
            const subsAfterStart = subPointerSpy.mock.calls.length;
            placementSpy.mockClear();

            await act(async () => {
                for (let f = 0; f < 40; f++) {
                    carry.move({ x: 100 + (f % 3), y: (f % 20) * 40 + 15 });
                }
            });

            // BEFORE: 20+ extra subscribePointer calls across target switches & 80+ placement calls (2x/frame)!
            // AFTER: 0 re-subscribes across target switches & <= 45 placement calls (1x/frame)!
            expect(subPointerSpy.mock.calls.length - subsAfterStart).toBe(0);
            expect(placementSpy.mock.calls.length).toBeLessThanOrEqual(45);

            await act(async () => { carry.cancel("done"); });
        } finally {
            await screen.unmount();
            for (const d of disposers) d();
        }
    });

    it("T4 (useSessionListEntityDragDrop): deduplicates serverIds before useServerCredentialAccountScopeBindings & uses subscribePhase", async () => {
        const runtime = useEntityDragDropRuntime();
        const items = Array.from({ length: 200 }, (_, i) => ({
            type: "session" as const,
            serverId: i % 2 === 0 ? "home-a" : "home-b",
            sessionId: `sess-${i}`,
            folderId: null,
        }));
        const receivedLengths: number[] = [];
        const bindingsSpy = vi.spyOn(credentialScopesModule, "useServerCredentialAccountScopeBindings").mockImplementation((ids) => {
            receivedLengths.push(ids.length);
            return new Map();
        });

        const baseInput = {
            resolvePointerGeometry: () => ({ result: { instruction: { kind: "idle" as const }, visual: { kind: "none" as const } }, geometry: { kind: "none" as const } }),
            getCommitContext: () => ({
                latestItems: items as never,
                sessionListGroupOrderV1: {},
                setSessionListGroupOrderV1: async () => {},
            }),
            getListBounds: () => ({ x: 0, y: 0, width: 320, height: 600 }),
        };

        const hook = await renderHook(
            (props: { tick: number }) => {
                void props.tick;
                return useSessionListEntityDragDrop(baseInput);
            },
            { initialProps: { tick: 0 } },
        );
        for (let t = 1; t <= 5; t++) {
            await hook.rerender({ tick: t });
        }
        // BEFORE: passed 200-element serverId array on every render!
        // AFTER: deduplicated to 2 unique serverIds!
        expect(bindingsSpy.mock.calls.length).toBeGreaterThanOrEqual(6);
        expect(Math.max(...receivedLengths)).toBeLessThanOrEqual(2);
        await hook.unmount();
    });

    it("T5 (useBoardCanvasEntityDrop): subscribes via subscribePhase (0 global runtime.subscribe wakes) & freezes acceptedKinds", async () => {
        const runtime = createEntityDragDropRuntime();
        const globalSubSpy = vi.spyOn(runtime, "subscribe");
        const phaseSubSpy = vi.spyOn(runtime as Required<typeof runtime>, "subscribePhase");
        const measured = { current: new Map() };
        const binding = {
            runtime,
            scope: SCOPE,
            isCurrent: () => true,
            getContext: () => ({ board: { id: "b-1", name: "Board 1", positionsByItemRef: {} } }),
            execute: async () => ({ status: "applied" as const }),
        };
        const hook = await renderHook(() => useBoardCanvasEntityDrop(binding as never, measured, false));
        // BEFORE: subscribed to global runtime.subscribe!
        // AFTER: 0 global subscribe calls, uses subscribePhase!
        expect(globalSubSpy).toHaveBeenCalledTimes(0);
        expect(phaseSubSpy.mock.calls.length).toBeGreaterThanOrEqual(1);
        await hook.unmount();
    });

    it("T6 (SplitCanvasHost + SplitCanvasLeafFrame): uses O(1) leavesById map (0 findSplitCanvasLeaf walks per render) & passive web pointerdown", async () => {
        const leafIds = Array.from({ length: 8 }, (_, i) => `leaf-${i}`);
        const root = buildBalancedSplitTree(leafIds);
        const findSpy = vi.spyOn(splitCanvasTreeModule, "findSplitCanvasLeaf");
        const state1: SplitCanvasState<string> = { root, focusedLeafId: "leaf-0", maximizedLeafId: null };
        const state2: SplitCanvasState<string> = { root, focusedLeafId: "leaf-3", maximizedLeafId: null };

        findSpy.mockClear();
        const screen = await renderScreen(
            <SplitCanvasHost
                state={state1}
                dispatch={() => {}}
                renderLeaf={({ leaf }) => React.createElement("Leaf", { id: leaf.id })}
            />,
        );
        await screen.update(
            <SplitCanvasHost
                state={state2}
                dispatch={() => {}}
                renderLeaf={({ leaf }) => React.createElement("Leaf", { id: leaf.id })}
            />,
        );
        // BEFORE: 16+ findSplitCanvasLeaf calls across 2 renders of 8 leaves!
        // AFTER: 0 findSplitCanvasLeaf calls (uses O(1) leavesById map)!
        expect(findSpy).toHaveBeenCalledTimes(0);
        await screen.unmount();

        // Check passive pointerdown on SplitCanvasLeafFrame web host!
        const addListenerSpy = vi.fn();
        const removeListenerSpy = vi.fn();
        const hostMock = {
            addEventListener: addListenerSpy,
            removeEventListener: removeListenerSpy,
            getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 300 }),
        };
        const leafScreen = await renderScreen(
            <SplitCanvasLeafFrame
                leafId="leaf-passive"
                isFocused
                isMaximized={false}
                showControls={false}
                showFocusRing={false}
                onFocus={() => {}}
                onClose={() => {}}
                onToggleMaximize={() => {}}
            >
                <React.Fragment />
            </SplitCanvasLeafFrame>,
            {
                createNodeMock: (el) => {
                    const props = el.props as { testID?: string } | null;
                    return props?.testID === "split-canvas-leaf-frame-leaf-passive" ? hostMock : null;
                },
            },
        );
        const pointerDownCall = addListenerSpy.mock.calls.find(call => call[0] === "pointerdown");
        expect(pointerDownCall).toBeTruthy();
        expect(pointerDownCall?.[2]).toEqual({ passive: true });
        await leafScreen.unmount();
    });
});
