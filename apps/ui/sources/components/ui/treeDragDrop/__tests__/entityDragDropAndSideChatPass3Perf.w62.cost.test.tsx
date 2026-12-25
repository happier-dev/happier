// @vitest-environment jsdom
import * as React from "react";
import { act } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EntityDragItemV1, EntityDropAdmissionV1 } from "@happier-dev/protocol/plugins/ui";
import { renderHook, renderScreen, standardCleanup } from "@/dev/testkit";
import { installPanelCommonModuleMocks } from "@/components/ui/panels/panelTestHelpers";
import { createEntityDragDropRuntime } from "../entityDragDropRuntime";
import { useEntityDragDropRuntime } from "../entityDragDropHooks";
import { EntityFlatReorderList, EntityFlatReorderRow, type EntityFlatReorderBinding } from "../ui/EntityFlatReorder";
import { SplitCanvasHost } from "@/components/appShell/splitCanvas/components/SplitCanvasHost";
import type { SplitCanvasEntityDrop } from "@/components/appShell/splitCanvas/hooks/useSplitCanvasDnD";
import type { SplitCanvasLeafNode, SplitCanvasNode, SplitCanvasState } from "@/components/appShell/splitCanvas/model/splitCanvasTypes";
import { createPluginEntityDragDropBinding } from "@/components/plugins/surfaces/entityDragDrop/pluginEntityDragDropBinding";
import { PluginEntityDragSourceView } from "@/components/plugins/surfaces/entityDragDrop/PluginEntityDragDropView";
import { ComposerEntityDropTarget } from "@/components/sessions/composer/ComposerEntityDropTarget";
import * as sessionComposerPresentationTargets from "@/components/sessions/presentation/sessionComposerPresentationTargets";
import * as activeScopeModule from "@/sync/domains/scope/activeServerAccountScope";
import * as catalogModule from "@/components/appShell/destinations/compactAppDestinationCatalog";
import { WorkspaceNavigationProvider, type WorkspaceNavigationContextValue } from "@/components/appShell/workspace/WorkspaceNavigationContext";
import { WorkspaceDestinationRow } from "@/components/appShell/workspace/WorkspaceDestinationRow";
import { createWorkspaceState } from "@/components/appShell/workspace/workspaceState";
import { buildSessionListTreeRows } from "@/components/sessions/shell/drop-resolution/buildSessionListTreeRows";
import { useSessionListStagedMove } from "@/components/sessions/shell/keyboardMove/useSessionListStagedMove";
import { storage } from "@/sync/domains/state/storageStore";

installPanelCommonModuleMocks();

const SCOPE = Object.freeze({ serverId: "home-w62", accountId: "acct-w62" });

afterEach(() => {
    standardCleanup();
    vi.restoreAllMocks();
});

function createLeaf(id: string): SplitCanvasLeafNode<string> {
    return { id, kind: "leaf", leafKind: "test", payload: id };
}

describe("W62-DND-SC-P3 DnD & Side-Chat Pass #3 Deep Perf & QA Cost Contracts", () => {
    it("COST #1 (entityDragDropRuntime): hitTarget skips non-matching target isCurrent() & getEnclosingItem() runs once per carry", async () => {
        const runtime = createEntityDragDropRuntime();
        const entry: EntityDragItemV1 = {
            kind: "plugin",
            scope: SCOPE,
            contribution: { pluginId: "acme.triage", localId: "entry" },
            reference: { id: "e-1" },
        };
        const enclosingPage: EntityDragItemV1 = {
            kind: "destination",
            scope: SCOPE,
            href: "/plugins/acme.triage/inbox/entry/e-1",
        };
        let enclosingCalls = 0;
        let currentBounds = { x: 10, y: 10, width: 200, height: 36 };
        const retireSource = runtime.registerSource({
            id: "nested-src",
            scope: SCOPE,
            isCurrent: () => true,
            getItem: () => entry,
            getEnclosingItem: () => {
                enclosingCalls += 1;
                return enclosingPage;
            },
            getBounds: () => currentBounds,
            describe: () => ({ title: "Entry 1" }),
        });

        let unrelatedIsCurrentCalls = 0;
        const disposers: Array<() => void> = [retireSource];
        for (let i = 0; i < 40; i++) {
            disposers.push(runtime.registerTarget({
                id: `workflow-tgt-${i}`,
                scope: SCOPE,
                acceptedKinds: ["workflow"],
                isCurrent: () => {
                    unrelatedIsCurrentCalls += 1;
                    return true;
                },
                getBounds: () => ({ x: 0, y: i * 40, width: 200, height: 35 }),
                resolve: () => ({ status: "refused", reason: { code: "no", message: "no" } }),
                execute: async () => ({ status: "applied" }),
            }));
        }
        for (let i = 0; i < 10; i++) {
            disposers.push(runtime.registerTarget({
                id: `dest-tgt-${i}`,
                scope: SCOPE,
                acceptedKinds: ["destination"],
                isCurrent: () => true,
                getBounds: () => ({ x: 300, y: i * 50, width: 200, height: 45 }),
                resolve: ({ item }) => ({
                    status: "allowed",
                    effect: { actionId: "workspace.tabs.open", input: { href: item.kind === "destination" ? item.href : "" }, preview: { verb: "Open", target: `Pane ${i}` } },
                }),
                execute: async () => ({ status: "refused", reason: { code: "late_refusal", message: "Refused" } }),
            }));
        }

        const carry = runtime.begin("nested-src", "pointer")!;
        expect(runtime.getSourceBounds("nested-src")).toEqual(currentBounds);
        expect(enclosingCalls).toBe(1);
        unrelatedIsCurrentCalls = 0;

        for (let f = 0; f < 60; f++) {
            carry.move({ x: 350, y: (f % 10) * 50 + 20 });
        }
        // BEFORE: 40 * 60 = 2,400 unrelated isCurrent() calls (8f44d51f418 regression)!
        // AFTER: 0 unrelated isCurrent() calls & getEnclosingItem() stays at 1 (never re-read per pointer frame)!
        expect(unrelatedIsCurrentCalls).toBe(0);
        expect(enclosingCalls).toBe(1);

        // Release still refreshes source bounds for refused spring-home feedback.
        currentBounds = { x: 10, y: 120, width: 200, height: 36 };
        const outcome = await carry.release();
        expect(outcome?.status).toBe("refused");
        expect(runtime.getSourceBounds("nested-src")).toEqual(currentBounds);

        runtime.cancel("done");
        for (const d of disposers) d();
    });

    it("COST #2 (SplitCanvasHost): SplitCanvasEntityDropFeedback subscribes via subscribeTarget (0 global subscribe calls)", async () => {
        const runtime = createEntityDragDropRuntime();
        const globalSubSpy = vi.spyOn(runtime, "subscribe");
        const targetSubSpy = vi.spyOn(runtime as Required<typeof runtime>, "subscribeTarget");

        const entityDrop: SplitCanvasEntityDrop = {
            runtime,
            id: "canvas-w62",
            scope: SCOPE,
            acceptedKinds: ["session", "destination"],
            resolve: ({ target }) => ({
                status: "allowed",
                effect: { actionId: "workspace.tabs.open", input: target, preview: { verb: "Open", target: target.leafId } },
            }),
            execute: async () => ({ status: "applied" }),
        };
        const root: SplitCanvasNode<string> = {
            id: "split-root",
            kind: "split",
            axis: "row",
            ratio: 0.5,
            first: createLeaf("pane-1"),
            second: {
                id: "split-right",
                kind: "split",
                axis: "column",
                ratio: 0.5,
                first: createLeaf("pane-2"),
                second: createLeaf("pane-3"),
            },
        };
        const state: SplitCanvasState<string> = { root, focusedLeafId: "pane-1", maximizedLeafId: null };
        const screen = await renderScreen(
            <SplitCanvasHost
                state={state}
                dispatch={() => {}}
                entityDrop={entityDrop}
                renderLeaf={({ leaf }) => React.createElement("Leaf", { id: leaf.id })}
            />,
        );
        // 3 panes × 5 zones = 15 target subscriptions, 0 global runtime.subscribe calls from SplitCanvasEntityDropFeedback!
        expect(globalSubSpy).toHaveBeenCalledTimes(0);
        expect(targetSubSpy.mock.calls.length).toBeGreaterThanOrEqual(15);

        await screen.unmount();
    });

    it("COST #3 (EntityFlatReorderList): caches row BCR per drag epoch, skips double getBounds in resolve, uses subscribePhase, and skips idle measure refresh", async () => {
        const runtime = useEntityDragDropRuntime();
        const ROW_COUNT = 20;
        const items = Array.from({ length: ROW_COUNT }, (_, i) => ({ id: `row-${i}`, title: `Row ${i}` }));
        const bcrSpies: Array<ReturnType<typeof vi.fn>> = [];
        const rowNodes = new Map<string, { getBoundingClientRect: ReturnType<typeof vi.fn>; addEventListener: () => void; removeEventListener: () => void }>();
        for (let i = 0; i < ROW_COUNT; i++) {
            const spy = vi.fn(() => ({ x: 0, y: i * 40, left: 0, top: i * 40, width: 300, height: 38, right: 300, bottom: i * 40 + 38 }));
            bcrSpies.push(spy);
            rowNodes.set(`flat-row-${i}`, { getBoundingClientRect: spy, addEventListener: () => {}, removeEventListener: () => {} });
        }

        const binding: EntityFlatReorderBinding = {
            scope: SCOPE,
            kind: "todo",
            items,
            getItem: (id) => ({ kind: "todo", scope: SCOPE, todoId: id }),
            getSourceId: (item) => (item.kind === "todo" ? item.todoId : null),
            resolve: (sourceId, position): EntityDropAdmissionV1 => ({
                status: "allowed",
                effect: { actionId: "tasks.internal.reorder", input: { sourceId, position }, preview: { verb: "Move", target: position.anchorId ?? "" } },
            }),
            execute: async () => ({ status: "applied" }),
        };

        const phaseSubSpy = vi.spyOn(runtime as Required<typeof runtime>, "subscribePhase");
        const refreshSpy = vi.spyOn(runtime, "refresh");
        let listChildCalls = 0;
        let usedCount = 0;
        const screen = await renderScreen(
            <EntityFlatReorderList binding={binding} testID="flat-list-w62">
                {({ order }) => {
                    listChildCalls += 1;
                    return order.map((id, idx) => (
                        <EntityFlatReorderRow key={id} id={id}>
                            {React.createElement("Row", { testID: `flat-row-${idx}` })}
                        </EntityFlatReorderRow>
                    ));
                }}
            </EntityFlatReorderList>,
            {
                createNodeMock: (el) => {
                    const props = el.props as { testID?: string; onLayout?: unknown } | null;
                    if (props?.testID === "flat-list-w62") {
                        return { getBoundingClientRect: () => ({ x: 0, y: 0, left: 0, top: 0, width: 300, height: ROW_COUNT * 40, right: 300, bottom: ROW_COUNT * 40 }) };
                    }
                    if (typeof props?.onLayout === "function" && !props.testID && usedCount < ROW_COUNT) {
                        const node = rowNodes.get(`flat-row-${usedCount}`);
                        usedCount += 1;
                        return node ?? null;
                    }
                    return null;
                },
            },
        );

        // EntityFlatReorderList uses subscribePhase for carriedSourceId (not global runtime.subscribe)
        expect(phaseSubSpy.mock.calls.length).toBeGreaterThanOrEqual(1);

        // Idle layout must not trigger runtime.refresh()
        refreshSpy.mockClear();
        const listView = screen.findByTestId("flat-list-w62")!;
        expect(listView).not.toBeNull();
        await act(async () => {
            listView.props.onLayout?.({ nativeEvent: { layout: { x: 0, y: 0, width: 300, height: 800 } } });
            await Promise.resolve();
        });
        expect(refreshSpy).toHaveBeenCalledTimes(0);

        // 20 unrelated idle source registrations must trigger 0 EntityFlatReorderList re-renders!
        listChildCalls = 0;
        const idleDisposers: Array<() => void> = [];
        await act(async () => {
            for (let i = 0; i < 20; i++) {
                idleDisposers.push(runtime.registerSource({
                    id: `unrelated-idle-${i}`,
                    scope: SCOPE,
                    isCurrent: () => true,
                    getItem: () => ({ kind: "workflow", scope: SCOPE, workflowId: `wf-${i}` }),
                }));
            }
        });
        expect(listChildCalls).toBe(0);
        for (const d of idleDisposers) d();

        // Trigger a drag across all 20 FlatSemanticItem targets over 40 pointermove frames!
        const retireExternal = runtime.registerSource({
            id: "ext-todo-src",
            scope: SCOPE,
            isCurrent: () => true,
            getItem: () => ({ kind: "todo", scope: SCOPE, todoId: "row-0" }),
        });
        for (const s of bcrSpies) s.mockClear();
        const carry = runtime.begin("ext-todo-src", "pointer")!;
        await act(async () => {
            for (let f = 0; f < 40; f++) {
                carry.move({ x: 50, y: (f % ROW_COUNT) * 40 + 15 });
            }
        });
        const totalBcr = bcrSpies.reduce((sum, s) => sum + s.mock.calls.length, 0);
        // BEFORE: 40 frames × 20 rows + 40 resolve double-reads = 840 BCR calls!
        // AFTER: <= 20 BCR calls (1 per row per drag session epoch)!
        expect(totalBcr).toBeLessThanOrEqual(ROW_COUNT);
        expect(runtime.getSnapshot().admission?.status).toBe("allowed");

        await act(async () => { carry.cancel("done"); retireExternal(); });
        await screen.unmount();
    });

    it("COST #4 (PluginEntityDragSourceView + useSessionListStagedMove): uses scoped subscribeSource/subscribePhase instead of global runtime.subscribe", async () => {
        const runtime = createEntityDragDropRuntime();
        const descriptor = {
            id: "entry",
            title: "Entry",
            client: { artifactId: "ui", exportName: "activate" },
            platforms: ["web" as const],
            referenceSchema: { type: "object" as const },
        };
        const binding = createPluginEntityDragDropBinding({
            runtime,
            pluginId: "acme.triage",
            mountKey: "triage-w62",
            scope: SCOPE,
            isCurrent: () => true,
            readSource: () => ({
                descriptor,
                describe: () => ({ title: "Entry" }),
                isCurrent: () => true,
            }),
            readTarget: () => null,
            executeAction: async () => ({ status: "applied" }),
        });

        const sourceSubSpy = vi.spyOn(runtime as Required<typeof runtime>, "subscribeSource");
        const refs = Array.from({ length: 12 }, (_, i) => ({ id: `e-${i}` }));
        const onDropOutcome = vi.fn();

        const screen = await renderScreen(
            <>
                {refs.map((ref) => (
                    <PluginEntityDragSourceView
                        key={ref.id}
                        binding={binding}
                        sourceId="entry"
                        reference={ref}
                        onDropOutcome={onDropOutcome}
                        testID={`src-${ref.id}`}
                    >
                        <React.Fragment />
                    </PluginEntityDragSourceView>
                ))}
            </>,
        );
        // Each of the 12 sources subscribes its onDropOutcome + staged feedback via subscribeSource (24 calls), NOT global subscribe!
        expect(sourceSubSpy.mock.calls.length).toBeGreaterThanOrEqual(24);

        const globalSubSpy = vi.spyOn(runtime, "subscribe");
        const phaseSubSpy = vi.spyOn(runtime as Required<typeof runtime>, "subscribePhase");
        const stagedHook = await renderHook(() => useSessionListStagedMove({
            runtime,
            getTree: () => buildSessionListTreeRows({ items: [] }),
            foldersFeatureEnabled: false,
            beginCarry: () => null,
        }));
        expect(globalSubSpy).toHaveBeenCalledTimes(0);
        expect(phaseSubSpy).toHaveBeenCalledTimes(1);

        await stagedHook.unmount();
        await screen.unmount();
        binding.dispose();
    });

    it("COST #5 (ComposerEntityDropTarget): skips describeSource() during session hover frames while preserving Board/Discussion destination labels", async () => {
        const runtime = useEntityDragDropRuntime();
        const previousScope = storage.getState().profileScope;
        storage.setState({ profileScope: SCOPE });
        vi.spyOn(activeScopeModule, "getActiveServerAccountScope").mockReturnValue(SCOPE);

        const composerRef = { kind: "session" as const, serverId: SCOPE.serverId, sessionId: "s-host" };
        vi.spyOn(sessionComposerPresentationTargets, "readMountedComposerPresentationSnapshot").mockReturnValue({
            ref: composerRef,
            revision: 1,
            text: "",
            references: [],
            selection: { start: 0, end: 0 },
            state: { editable: true, canSubmit: true, submitting: false },
            capabilities: { references: true, attachments: true },
        } as never);

        const describeSessionSpy = vi.fn(() => ({ title: "Dragged Session" }));
        const retireSession = runtime.registerSource({
            id: "sess-drag-w62",
            scope: SCOPE,
            isCurrent: () => true,
            getItem: () => ({ kind: "session", scope: SCOPE, address: { serverId: SCOPE.serverId, sessionId: "s-dragged" } }),
            describe: describeSessionSpy,
        });
        const retireBoard = runtime.registerSource({
            id: "board-drag-w62",
            scope: SCOPE,
            isCurrent: () => true,
            getItem: () => ({ kind: "destination", scope: SCOPE, href: "/boards/board-9?serverId=home-w62" }),
            describe: () => ({ title: "Q4 Launch Board" }),
        });

        const inputRef = { current: { offsetAtPoint: vi.fn(async () => 0), setDropCaret: vi.fn() } };
        const screen = await renderScreen(
            <ComposerEntityDropTarget
                id="composer-w62"
                scope={SCOPE}
                refValue={composerRef}
                bounds={() => ({ x: 0, y: 0, width: 400, height: 120 })}
                presented
                editable
                inputRef={inputRef}
                kinds={["session", "file"]}
            />,
        );

        try {
            const carry = runtime.begin("sess-drag-w62", "pointer")!;
            describeSessionSpy.mockClear();
            await act(async () => {
                for (let f = 0; f < 30; f++) {
                    carry.move({ x: 50 + f * 5, y: 40 });
                }
            });
            // Confirm composer target actually resolved on the session carry!
            expect(runtime.getSnapshot().targetId).toBe("composer-w62");
            // BEFORE: 30 describeSource() calls on every session hover frame even though session drops never use itemLabel!
            // AFTER: 0 describeSource() calls during session hover frames!
            expect(describeSessionSpy).toHaveBeenCalledTimes(0);
            await act(async () => { carry.cancel("done"); });

            // Board destination drop still reads itemLabel and admits cleanly!
            const boardCarry = runtime.begin("board-drag-w62", "pointer")!;
            await act(async () => { boardCarry.move({ x: 100, y: 40 }); });
            expect(runtime.getSnapshot().targetId).toBe("composer-w62");
            expect(runtime.getSnapshot().admission).toMatchObject({ status: "allowed" });
            await act(async () => { boardCarry.cancel("done"); });
        } finally {
            retireSession();
            retireBoard();
            await screen.unmount();
            storage.setState({ profileScope: previousScope });
        }
    });

    it("COST #6 (WorkspaceDestinationRow + useWorkspaceOpenActions): resolves href once per row (not twice), shares menu items array, and stabilizes render-prop bag", async () => {
        const previousScope = storage.getState().profileScope;
        storage.setState({ profileScope: SCOPE });

        const catalog = catalogModule.resolveCompactAppDestinations({
            pages: [],
            builtins: { externalSessions: false, inbox: true, workflows: true, friends: false },
        });
        const state = createWorkspaceState({ id: "A", target: { kind: "session", params: { id: "A1" } }, pinned: false, preview: false });
        const workspace: WorkspaceNavigationContextValue = {
            active: true,
            state,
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

        const resolveSpy = vi.spyOn(catalogModule, "resolveDestinationRefFromHref");
        const ROW_COUNT = 30;
        const capturedBags: Array<unknown> = [];
        const capturedItemsArrays: Array<unknown> = [];

        const renderRows = () => (
            <WorkspaceNavigationProvider value={workspace}>
                {Array.from({ length: ROW_COUNT }, (_, i) => (
                    <WorkspaceDestinationRow key={i} href={`/discussions/disc-${i}?serverId=home-w62`}>
                        {(actions) => {
                            capturedBags[i] = actions;
                            capturedItemsArrays[i] = actions.items;
                            return null;
                        }}
                    </WorkspaceDestinationRow>
                ))}
            </WorkspaceNavigationProvider>
        );

        try {
            resolveSpy.mockClear();
            const screen = await renderScreen(renderRows());
            // BEFORE: 2 × 30 = 60 resolveDestinationRefFromHref() calls (once in useWorkspaceOpenActions, once in resolveWorkspaceDestinationEntityItem)!
            // AFTER: 1 × 30 = 30 calls (-50%)!
            expect(resolveSpy).toHaveBeenCalledTimes(ROW_COUNT);

            // All 30 rows share the exact same localized menu items array identity!
            expect(new Set(capturedItemsArrays).size).toBe(1);

            // Re-rendering with unchanged props keeps the render-prop bag identity stable!
            const firstBags = [...capturedBags];
            await screen.update(renderRows());
            for (let i = 0; i < ROW_COUNT; i++) {
                expect(capturedBags[i]).toBe(firstBags[i]);
            }

            await screen.unmount();
        } finally {
            storage.setState({ profileScope: previousScope });
        }
    });
});
