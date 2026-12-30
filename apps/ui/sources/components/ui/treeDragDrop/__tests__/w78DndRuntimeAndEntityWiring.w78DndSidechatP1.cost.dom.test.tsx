// @vitest-environment jsdom
import * as React from "react";
import { Platform } from "react-native";
import { act } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EntityDragItemV1, EntityDragKindV1, EntityDragScopeV1 } from "@happier-dev/protocol/plugins/ui";
import type { ComposerSnapshotV1 } from "@happier-dev/protocol/plugins/ui/composer";
import { renderHook, renderScreen, standardCleanup } from "@/dev/testkit";
import { installPanelCommonModuleMocks } from "@/components/ui/panels/panelTestHelpers";
import { createEntityDragDropRuntime } from "../entityDragDropRuntime";
import { useEntityDragDropRuntime, useEntityDragSource } from "../entityDragDropHooks";
import { EntityFlatReorderList, EntityFlatReorderRow, type EntityFlatReorderBinding } from "../ui/EntityFlatReorder";
import { useEntityDropSettledNotices } from "../ui/EntityDropSettledFeedback";
import { useEntityDragFeel } from "../ui/entityDragFeel";
import { resolveComposerEntityDrop } from "@/components/sessions/composer/composerEntityDrop";
import { ComposerEntityDropTarget } from "@/components/sessions/composer/ComposerEntityDropTarget";
import { WORKSPACE_ENTITY_KINDS } from "@/components/appShell/workspace/workspaceEntityDrop";
import { createSideChatLauncherDropTarget } from "@/components/sessions/sideChat/sideChatEntityDrop";
import { WorkspaceNavigationProvider, type WorkspaceNavigationContextValue } from "@/components/appShell/workspace/WorkspaceNavigationContext";
import { createWorkspaceState } from "@/components/appShell/workspace/workspaceState";
import { resolveCompactAppDestinations } from "@/components/appShell/destinations/compactAppDestinationCatalog";
import * as sessionComposerPresentationTargets from "@/components/sessions/presentation/sessionComposerPresentationTargets";
import * as activeScopeModule from "@/sync/domains/scope/activeServerAccountScope";
import { workBoardEnclosingEntityItem } from "@/components/boards/model/workBoardEntityDrop";

installPanelCommonModuleMocks();

const SCOPE: EntityDragScopeV1 = Object.freeze({ serverId: "home-w78", accountId: "acct-w78" });
const COMPOSER_REF = Object.freeze({ kind: "session" as const, sessionId: "sess-active" });

function createComposerSnapshot(): ComposerSnapshotV1 {
    return {
        ref: COMPOSER_REF,
        revision: 1,
        text: "Check ",
        selection: { start: 6, end: 6 },
        references: [],
        attachments: [],
        layout: "wrap",
        capabilities: { text: true, references: true, attachments: true, submit: true },
        state: { focused: true, editable: true, submittable: true, submitting: false, running: false },
    };
}

afterEach(() => {
    standardCleanup();
    vi.restoreAllMocks();
});

describe("W78-WEB-DND-SIDECHAT-SPLIT-P1 Generic DnD Perf & Entity-Type Wiring Contracts", () => {
    it("COST #1 (entityDragDropRuntime): O(K) kind-indexed hit-testing skips all 150 unrelated targets across 60 pointer moves", async () => {
        const runtime = createEntityDragDropRuntime();
        let unrelatedAcceptedChecks = 0;
        let unrelatedBoundsReads = 0;
        let matchingBoundsReads = 0;
        let describes = 0;

        runtime.registerSource({
            id: "src-session",
            scope: SCOPE,
            isCurrent: () => true,
            getItem: () => ({ kind: "session", scope: SCOPE, address: { serverId: SCOPE.serverId, sessionId: "s-1" } }),
            describe: () => {
                describes += 1;
                return { title: "Session 1" };
            },
            getBounds: () => ({ x: 0, y: 0, width: 180, height: 32 }),
        });

        for (let i = 0; i < 150; i++) {
            const kindsProxy = new Proxy(["work-board-item"] as readonly EntityDragKindV1[], {
                get(target, prop, receiver) {
                    if (prop === "includes") unrelatedAcceptedChecks += 1;
                    return Reflect.get(target, prop, receiver);
                },
            });
            runtime.registerTarget({
                id: `unrelated-${i}`,
                scope: SCOPE,
                acceptedKinds: kindsProxy,
                getBounds: () => {
                    unrelatedBoundsReads += 1;
                    return { x: 0, y: 0, width: 400, height: 400 };
                },
                resolve: () => ({ status: "allowed", effect: { actionId: "noop", input: null, preview: { verb: "Drop", target: "Unrelated" } } }),
                execute: async () => ({ status: "applied" }),
            });
        }

        runtime.registerTarget({
            id: "matching-session-target",
            scope: SCOPE,
            acceptedKinds: ["session"],
            getBounds: () => {
                matchingBoundsReads += 1;
                return { x: 100, y: 100, width: 200, height: 200 };
            },
            resolve: () => ({ status: "allowed", effect: { actionId: "open", input: null, preview: { verb: "Open", target: "Session" } } }),
            execute: async () => ({ status: "applied" }),
        });

        const carry = runtime.begin("src-session")!;
        expect(carry).not.toBeNull();
        unrelatedAcceptedChecks = 0;
        unrelatedBoundsReads = 0;
        matchingBoundsReads = 0;

        for (let frame = 0; frame < 60; frame++) {
            carry.move({ x: 120 + frame, y: 150 });
        }
        // O(K) kind index: 0 acceptedKinds.includes() checks and 0 getBounds() reads on the 150 unrelated targets!
        expect(unrelatedAcceptedChecks).toBe(0);
        expect(unrelatedBoundsReads).toBe(0);
        expect(matchingBoundsReads).toBe(60);
        expect(describes).toBe(1);
        expect(await carry.release()).toEqual({ status: "applied" });
    });

    it("COST #2 (EntityFlatReorder): scroll viewport getBoundingClientRect() is cached per drag-session epoch across 20 rows x 30 pointer moves", async () => {
        const prevOs = Platform.OS;
        Object.defineProperty(Platform, "OS", { value: "web", configurable: true });
        const runtime = useEntityDragDropRuntime();
        const items = Array.from({ length: 20 }, (_, i) => ({ id: `row-${i}`, title: `Row ${i}` }));
        const binding: EntityFlatReorderBinding = {
            scope: SCOPE,
            kind: "workflow",
            items,
            getItem: (id) => ({ kind: "workflow", scope: SCOPE, workflowId: id }),
            getSourceId: (item) => (item.kind === "workflow" ? item.workflowId : null),
            resolve: (sourceId, position) => ({
                status: "allowed",
                effect: {
                    actionId: "workflows.reorder",
                    input: { sourceId, position },
                    preview: { verb: "Move", target: position.anchorId ?? "list" },
                },
            }),
            execute: async () => ({ status: "applied" }),
        };

        let scrollBcrCalls = 0;
        let scrollTop = 0;
        const scrollDom = document.createElement("div");
        scrollDom.getBoundingClientRect = () => {
            scrollBcrCalls += 1;
            return { x: 0, y: scrollTop, left: 0, top: scrollTop, right: 400, bottom: scrollTop + 800, width: 400, height: 800, toJSON: () => ({}) } as DOMRect;
        };
        const scrollRef = { current: { getScrollableNode: () => scrollDom } };

        const origRegisterTarget = runtime.registerTarget.bind(runtime);
        const registeredTargets: Array<Parameters<typeof runtime.registerTarget>[0]> = [];
        vi.spyOn(runtime, "registerTarget").mockImplementation((target) => {
            registeredTargets.push(target);
            const patched = {
                ...target,
                getBounds: () => ({ x: 0, y: 0, width: 400, height: 800 }),
            };
            return origRegisterTarget(patched);
        });

        const screen = await renderScreen(
            <EntityFlatReorderList binding={binding} testID="flat-w78" scrollRef={scrollRef as never}>
                {({ order }) => order.map((id) => (
                    <EntityFlatReorderRow key={id} id={id}>
                        <div data-testid={`item-${id}`}>{id}</div>
                    </EntityFlatReorderRow>
                ))}
            </EntityFlatReorderList>,
        );

        const retireSrc = runtime.registerSource({
            id: "ext-wf-src-w78",
            scope: SCOPE,
            isCurrent: () => true,
            getItem: () => ({ kind: "workflow", scope: SCOPE, workflowId: "row-0" }),
        });

        try {
            expect(registeredTargets.length).toBeGreaterThanOrEqual(20);
            const carry = runtime.begin("ext-wf-src-w78", "pointer")!;
            scrollBcrCalls = 0;
            for (let f = 0; f < 30; f++) {
                carry.move({ x: 100, y: 20 + f * 10 });
            }
            // BEFORE: 20 rows x 30 pointer moves = 600 getBoundingClientRect() calls on scrollDom!
            // AFTER: 1 cached read for the drag session epoch!
            expect(scrollBcrCalls).toBe(1);

            // Real-change control: window scroll bumps drag-session epoch and picks up updated bounds!
            scrollTop = 500;
            window.dispatchEvent(new Event("scroll"));
            const beforeAfterScroll = scrollBcrCalls;
            carry.move({ x: 100, y: 20 }); // now above scrollTop=500 -> outside viewport!
            expect(scrollBcrCalls).toBe(beforeAfterScroll + 1);
            expect(runtime.getSnapshot().targetId).toBeNull();

            carry.cancel("done");
        } finally {
            retireSrc();
            await screen.unmount();
            Object.defineProperty(Platform, "OS", { value: prevOs, configurable: true });
        }
    });

    it("COST #3 (EntityDropSettledFeedback & useEntityDragFeel): web hover transitions emit 0 settled-notice store & web drag-feel semantic wakes", async () => {
        const prevOs = Platform.OS;
        Object.defineProperty(Platform, "OS", { value: "web", configurable: true });
        const runtime = createEntityDragDropRuntime();
        const subscribeSnapshotSpy = vi.spyOn(runtime as Required<typeof runtime>, "subscribeSnapshot");
        const subscribePhaseSpy = vi.spyOn(runtime as Required<typeof runtime>, "subscribePhase");

        const hook = await renderHook(() => {
            useEntityDropSettledNotices(runtime);
            useEntityDragFeel(runtime);
        });

        try {
            // BEFORE: both EntityDropSettledFeedback and web useEntityDragFeel subscribed to subscribeSnapshot!
            // AFTER: both subscribe to subscribePhase (0 subscribeSnapshot listeners)!
            expect(subscribeSnapshotSpy).toHaveBeenCalledTimes(0);
            expect(subscribePhaseSpy.mock.calls.length).toBeGreaterThanOrEqual(2);

            // Real-change control: web grabbing cursor still engages on pointer carry and clears on cancel.
            const item: EntityDragItemV1 = { kind: "session", scope: SCOPE, address: { serverId: SCOPE.serverId, sessionId: "s-feel" } };
            const retireSrc = runtime.registerSource({ id: "src-feel", scope: SCOPE, isCurrent: () => true, getItem: () => item });
            const carry = runtime.begin("src-feel", "pointer")!;
            carry.move({ x: 50, y: 50 });
            expect(document.body.style.cursor).toBe("grabbing");
            carry.cancel("done");
            expect(document.body.style.cursor).not.toBe("grabbing");
            retireSrc();
        } finally {
            await hook.unmount();
            Object.defineProperty(Platform, "OS", { value: prevOs, configurable: true });
        }
    });

    it("WIRING #4 (composerEntityDrop): accepts Artifact/Review, Workflow, Session destinations & Workspace Tabs while refusing cross-Home drops", async () => {
        const snapshot = createComposerSnapshot();
        const baseContext = {
            scope: SCOPE,
            ref: COMPOSER_REF,
            snapshot,
            sessions: [{ id: "sess-9", serverId: SCOPE.serverId, title: "Target Session", subtitle: "/repo" } as never],
            workspace: null,
            preview: { glyph: "add" as const, verb: "Mention", target: "Composer" },
            reason: (code: string) => code,
            itemLabel: "Review Report",
        };

        // 1. Artifact / Review destination route -> Composer mention (BEFORE: refused referenceUnavailable!)
        const artifactDest = resolveComposerEntityDrop(
            { kind: "destination", scope: SCOPE, href: "/artifacts/rev-42" },
            baseContext,
        );
        expect(artifactDest.status).toBe("allowed");

        // 2. Workflow destination route -> Composer mention (BEFORE: refused referenceUnavailable!)
        const workflowDest = resolveComposerEntityDrop(
            { kind: "destination", scope: SCOPE, href: "/workflows/wf-7" },
            baseContext,
        );
        expect(workflowDest.status).toBe("allowed");

        // 3. Session destination route -> Composer mention (BEFORE: refused referenceUnavailable!)
        const sessionDest = resolveComposerEntityDrop(
            { kind: "destination", scope: SCOPE, href: `/session/sess-9?serverId=${SCOPE.serverId}` },
            baseContext,
        );
        expect(sessionDest.status).toBe("allowed");

        // 4. Cross-Home security check: foreign serverId MUST refuse!
        const crossHomeSession = resolveComposerEntityDrop(
            { kind: "destination", scope: SCOPE, href: "/session/sess-9?serverId=other-home" },
            baseContext,
        );
        expect(crossHomeSession.status).toBe("refused");

        const crossHomeArtifact = resolveComposerEntityDrop(
            { kind: "destination", scope: SCOPE, href: "/artifacts/rev-42?serverId=other-home" },
            baseContext,
        );
        expect(crossHomeArtifact.status).toBe("refused");

        // 5. Workspace Tab -> Composer mention (Board tab, Workflow tab, Session tab, Discussion tab)
        const workspaceTab = resolveComposerEntityDrop(
            { kind: "workspace-tab", scope: SCOPE, tabId: "tab-board-1" },
            {
                ...baseContext,
                resolveWorkspaceTab: (tabId) => tabId === "tab-board-1"
                    ? { item: { kind: "destination", scope: SCOPE, href: "/boards/board-1" }, label: "Sprint Board" }
                    : null,
            },
        );
        expect(workspaceTab.status).toBe("allowed");

        // 6. End-to-end ComposerEntityDropTarget inside WorkspaceNavigationProvider admits workspace-tab!
        vi.spyOn(activeScopeModule, "getActiveServerAccountScope").mockReturnValue(SCOPE);
        vi.spyOn(sessionComposerPresentationTargets, "readMountedComposerPresentationSnapshot").mockReturnValue(snapshot);
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: true, workflows: true, friends: false } });
        const state = createWorkspaceState({ id: "tab-wf", target: { kind: "workflow", params: { id: "wf-7" } }, pinned: false, preview: false });
        const workspaceValue: WorkspaceNavigationContextValue = {
            active: true,
            state,
            catalog,
            canGoBack: false,
            canGoForward: false,
            openHref: () => true,
            activateTab: () => {},
            closeTab: () => {},
            closeTabs: () => {},
            dispatch: () => {},
            navigationForTab: () => ({ push: () => {}, replace: () => {}, back: () => {} }),
            registerBackStep: () => () => {},
            back: () => {},
            forward: () => {},
        };
        const runtime = useEntityDragDropRuntime();
        const retireTabSrc = runtime.registerSource({
            id: "ws-tab-src",
            scope: SCOPE,
            isCurrent: () => true,
            getItem: () => ({ kind: "workspace-tab", scope: SCOPE, tabId: "tab-wf" }),
            describe: () => ({ title: "Deploy Workflow" }),
        });
        const inputRef = React.createRef<null>();
        const bounds = () => ({ x: 0, y: 0, width: 600, height: 200 });
        const screen = await renderScreen(
            <WorkspaceNavigationProvider value={workspaceValue}>
                <ComposerEntityDropTarget
                    id="composer-w78"
                    scope={SCOPE}
                    refValue={COMPOSER_REF}
                    bounds={bounds}
                    presented
                    editable
                    inputRef={inputRef}
                    kinds={["session", "file", "composerReference"]}
                />
            </WorkspaceNavigationProvider>,
        );
        try {
            const carry = runtime.begin("ws-tab-src", "pointer")!;
            act(() => carry.move({ x: 100, y: 100 }));
            expect(runtime.getSnapshot().targetId).toBe("composer-w78");
            expect(runtime.getSnapshot().admission?.status).toBe("allowed");
            carry.cancel("done");
        } finally {
            await screen.unmount();
            retireTabSrc();
        }
    });

    it("offers the Session on a mounted Board card to Workspace and Side Chat", async () => {
        const sessionEnclosing = workBoardEnclosingEntityItem(SCOPE, {
            kind: "session",
            qualifiedId: { serverId: SCOPE.serverId, id: "sess-board-1" },
        });
        expect(sessionEnclosing).toEqual({
            kind: "session",
            scope: SCOPE,
            address: { serverId: SCOPE.serverId, sessionId: "sess-board-1" },
        });

        const workflowEnclosing = workBoardEnclosingEntityItem(SCOPE, {
            kind: "workflow",
            qualifiedId: { serverId: SCOPE.serverId, id: "wf-board-1" },
        });
        expect(workflowEnclosing).toEqual({
            kind: "workflow",
            scope: SCOPE,
            workflowId: "wf-board-1",
        });

        // Cross-Home card on a Board must NOT expose an enclosing item in the wrong Home scope!
        expect(workBoardEnclosingEntityItem(SCOPE, {
            kind: "session",
            qualifiedId: { serverId: "other-home", id: "sess-away" },
        })).toBeNull();

        // Verify entityDragDropRuntime routes primary work-board-item to Board targets and enclosing session to Split Canvas + Side Chat!
        const runtime = createEntityDragDropRuntime();
        const source = await renderHook(() => useEntityDragSource(runtime, {
            id: "board-card-src",
            scope: SCOPE,
            isCurrent: () => true,
            getItem: () => ({
                kind: "work-board-item",
                scope: SCOPE,
                boardId: "board-1",
                item: { kind: "session", qualifiedId: { serverId: SCOPE.serverId, id: "sess-board-1" } },
            }),
            getEnclosingItem: () => sessionEnclosing,
        }));
        runtime.registerTarget({
            id: "split-pane-target",
            scope: SCOPE,
            acceptedKinds: WORKSPACE_ENTITY_KINDS,
            getBounds: () => ({ x: 0, y: 0, width: 400, height: 400 }),
            resolve: ({ item }) => ({
                status: "allowed",
                effect: { actionId: "workspace.tabs.open", input: { kind: item.kind }, preview: { verb: "Split", target: "Pane" } },
            }),
            execute: async () => ({ status: "applied" }),
        });
        runtime.registerTarget(createSideChatLauncherDropTarget({
            id: "side-chat-launcher",
            scope: SCOPE,
            getBounds: () => ({ x: 450, y: 0, width: 40, height: 40 }),
            isCurrent: () => true,
            executeAction: async () => ({ ok: true, result: { status: "applied" } } as never),
        }));

        const carry = runtime.begin("board-card-src", "pointer")!;
        carry.move({ x: 100, y: 100 });
        expect(runtime.getSnapshot().targetId).toBe("split-pane-target");
        expect(runtime.getSnapshot().admission?.status).toBe("allowed");

        carry.move({ x: 470, y: 20 });
        expect(runtime.getSnapshot().targetId).toBe("side-chat-launcher");
        expect(runtime.getSnapshot().admission?.status).toBe("allowed");
        carry.cancel("done");
        await source.unmount();
    });
});
