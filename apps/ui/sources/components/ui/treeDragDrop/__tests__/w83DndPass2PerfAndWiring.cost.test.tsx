import * as React from "react";
import { act } from "react-test-renderer";
import { describe, expect, it, vi } from "vitest";
import { View } from "react-native";
import { createActionExecutor, ActionsSettingsV1Schema } from "@happier-dev/protocol/actions";
import { isSideChatActionId } from "@happier-dev/protocol/actions/sideChatActionIds";
import type { EntityDragItemV1, EntityDragScopeV1 } from "@happier-dev/protocol/plugins/ui";
import type { EntityDropTarget } from "../entityDragDropTypes";
import { renderHook, renderScreen } from "@/dev/testkit";
import { createActionExecutorBoundaryFixture } from "@/dev/testkit/fixtures/actionExecutorBoundary";
import { installPanelCommonModuleMocks } from "@/components/ui/panels/panelTestHelpers";
import { createFrontDoorActionExecute } from "@/sync/ops/actions/frontDoorRuntimeActionExecutor";
import { createEntityDragDropRuntime } from "../entityDragDropRuntime";
import { useEntityDragDropRuntime } from "../entityDragDropHooks";
import { EntityFlatReorderList, EntityFlatReorderRow, type EntityFlatReorderBinding } from "../ui/EntityFlatReorder";
import { EntityDragCarriedPreview } from "../ui/EntityDragCarriedPreview";
import { useSplitCanvasDnD, type SplitCanvasEntityDrop } from "@/components/appShell/splitCanvas/hooks/useSplitCanvasDnD";
import { WorkflowStepSessionDropZone } from "@/components/workflows/editor/WorkflowStepSessionDropZone";
import { CollectionSpaceTabDropZone } from "@/components/ui/lists/collection/CollectionSpaceTabDropZone";
import { invokeSideChatAction, registerSideChatActionOwner } from "@/components/sessions/sideChat/sideChatActionOwner";
import { createSideChatPresentation } from "@/components/sessions/sideChat/sideChatPresentation";
import { createSideChatLauncherDropTarget } from "@/components/sessions/sideChat/sideChatEntityDrop";

installPanelCommonModuleMocks();

const SCOPE: EntityDragScopeV1 = { serverId: "home", accountId: "account" };

describe("W83 Pass 2 DnD perf contracts & SideChat launcher completeness", () => {
    it("COST #1: registers static acceptedKinds on SplitCanvas, WorkflowStep, SpaceTab, and FlatReorder so unrelated pointer frames do 0 scans", async () => {
        const runtime = useEntityDragDropRuntime();
        const registeredTargets: EntityDropTarget[] = [];
        const origRegisterTarget = runtime.registerTarget;
        const registerSpy = vi.spyOn(runtime, "registerTarget").mockImplementation((target) => {
            registeredTargets.push(target);
            return origRegisterTarget(target);
        });

        let splitIsLeafCurrentCalls = 0;
        const entityDrop: SplitCanvasEntityDrop = {
            runtime,
            id: "w83-canvas",
            scope: SCOPE,
            acceptedKinds: ["session"],
            resolve: () => ({ status: "refused", reason: { code: "noop", message: "noop" } }),
            execute: async () => ({ status: "applied" }),
        };
        const splitHook = await renderHook(() => useSplitCanvasDnD({
            entityDrop,
            isLeafCurrent: () => {
                splitIsLeafCurrentCalls += 1;
                return true;
            },
            readSplitMeasurement: () => null,
            isSplitOffered: () => true,
        }));

        const items = Array.from({ length: 10 }, (_, i) => ({ id: `row-${i}`, title: `Row ${i}` }));
        const flatBinding: EntityFlatReorderBinding = {
            scope: SCOPE,
            kind: "session",
            items,
            getItem: (id) => ({ kind: "session", scope: SCOPE, address: { serverId: SCOPE.serverId, sessionId: id } }),
            getSourceId: (item) => (item.kind === "session" ? item.address.sessionId : null),
            resolve: () => ({ status: "refused", reason: { code: "noop", message: "noop" } }),
            execute: async () => ({ status: "applied" }),
        };

        const screen = await renderScreen(
            <View>
                <EntityFlatReorderList testID="w83-flat" binding={flatBinding}>
                    {items.map((item) => (
                        <EntityFlatReorderRow key={item.id} id={item.id}>
                            {() => <View testID={`row-${item.id}`} />}
                        </EntityFlatReorderRow>
                    ))}
                </EntityFlatReorderList>
                <WorkflowStepSessionDropZone
                    stepId="step-1"
                    label="Step 1"
                    testID="w83-wf-step"
                    sessionDrop={{
                        scope: SCOPE,
                        resolve: () => ({ status: "refused", reason: { code: "noop", message: "noop" } }),
                        execute: async () => ({ status: "applied" }),
                        bind: async () => ({ status: "applied" as const }),
                    }}
                >
                    <View />
                </WorkflowStepSessionDropZone>
                <CollectionSpaceTabDropZone
                    spaceId="space-1"
                    acceptedKinds={["session"]}
                    spaceDrop={() => ({
                        resolve: () => ({ status: "refused", reason: { code: "noop", message: "noop" } }),
                        execute: async () => ({ status: "applied" }),
                    })}
                    testID="w83-space-tab"
                >
                    <View />
                </CollectionSpaceTabDropZone>
            </View>,
        );

        try {
            act(() => {
                for (let i = 0; i < 6; i += 1) {
                    splitHook.getCurrent().registerLeafHost(`leaf-${i}`, {
                        getBoundingClientRect: () => ({ left: i * 100, top: 0, width: 100, height: 100 }),
                    });
                }
            });

            // Every registered high-fanout target must expose a plain data property `acceptedKinds`
            // so entityDragDropRuntime indexes it into staticTargetsByKind instead of dynamicTargets.
            expect(registeredTargets.length).toBeGreaterThanOrEqual(42);
            const getterBackedTargets = registeredTargets.filter(
                (target) => Object.getOwnPropertyDescriptor(target, "acceptedKinds")?.get !== undefined,
            );
            expect(getterBackedTargets).toHaveLength(0);

            // Carrying an unrelated kind ("workflow") across 60 frames must never inspect any session-only SplitCanvas leaf.
            const retireSource = runtime.registerSource({
                id: "w83-workflow-src",
                scope: SCOPE,
                isCurrent: () => true,
                getItem: () => ({ kind: "workflow", scope: SCOPE, workflowId: "wf-1" }),
                getBounds: () => ({ x: 0, y: 0, width: 100, height: 32 }),
                describe: () => ({ title: "Workflow 1" }),
            });
            try {
                let carry: ReturnType<typeof runtime.begin>;
                act(() => { carry = runtime.begin("w83-workflow-src"); });
                splitIsLeafCurrentCalls = 0;
                act(() => {
                    for (let frame = 0; frame < 60; frame += 1) {
                        carry!.move({ x: 20 + frame, y: 20 });
                    }
                });
                expect(splitIsLeafCurrentCalls).toBe(0);
                act(() => { carry!.cancel("test-done"); });
            } finally {
                retireSource();
            }
        } finally {
            registerSpy.mockRestore();
            await screen.unmount();
            await splitHook.unmount();
        }
    });

    it("COST #2: CarriedCardContent uses subscribeSnapshot and EntityFlatReorderList landed effect uses subscribePhase", async () => {
        const runtime = createEntityDragDropRuntime();
        const subscribeSpy = vi.spyOn(runtime, "subscribe");
        const subscribeSnapshotSpy = vi.spyOn(runtime as Required<typeof runtime>, "subscribeSnapshot");
        const subscribePhaseSpy = vi.spyOn(runtime as Required<typeof runtime>, "subscribePhase");

        const retireSource = runtime.registerSource({
            id: "w83-src-1",
            scope: SCOPE,
            isCurrent: () => true,
            getItem: () => ({ kind: "session", scope: SCOPE, address: { serverId: SCOPE.serverId, sessionId: "s1" } }),
            getBounds: () => ({ x: 0, y: 0, width: 120, height: 32 }),
            describe: () => ({ title: "Session 1" }),
        });

        const previewScreen = await renderScreen(<EntityDragCarriedPreview runtime={runtime} />);
        try {
            let carry: ReturnType<typeof runtime.begin>;
            await act(async () => {
                carry = runtime.begin("w83-src-1");
                carry!.move({ x: 40, y: 40 });
            });
            // CarriedCardContent must NOT attach a broad runtime.subscribe listener that wakes on registerSource/registerTarget.
            expect(subscribeSpy).toHaveBeenCalledTimes(0);
            expect(subscribeSnapshotSpy.mock.calls.length).toBeGreaterThanOrEqual(1);
            expect(subscribePhaseSpy.mock.calls.length).toBeGreaterThanOrEqual(1);
            await act(async () => { carry!.cancel("done"); });
        } finally {
            await previewScreen.unmount();
            retireSource();
            subscribeSpy.mockRestore();
            subscribeSnapshotSpy.mockRestore();
            subscribePhaseSpy.mockRestore();
        }
    });

    it("WIRING #3: Side Chat Launcher accepts same-Home Session destinations & workspace tabs and refuses cross-Home or non-Session drops", async () => {
        const presentation = createSideChatPresentation(SCOPE.serverId, true);
        const release = registerSideChatActionOwner({
            lifetime: { scope: SCOPE, isCurrent: () => true, onRetire: () => ({ dispose() {} }) },
            presentation,
            isWindowPresented: () => true,
            open: (target) => presentation.openExisting(target, undefined, {
                isCurrent: () => true,
                resolve: async () => null,
                claim: async () => ({ status: "applied" }),
            }),
            close: presentation.close,
        });
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({
            readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }),
            appShellAction: ({ actionId, input, context }) => {
                if (!isSideChatActionId(actionId)) throw new Error("Unexpected app-shell Action");
                return Promise.resolve(invokeSideChatAction(actionId, input, context));
            },
        }));
        const runtime = createEntityDragDropRuntime();
        let item: EntityDragItemV1 = { kind: "destination", scope: SCOPE, href: "/session/dest-sess?serverId=home" };
        runtime.registerSource({ id: "src", scope: SCOPE, getItem: () => item, isCurrent: () => true });
        runtime.registerTarget(createSideChatLauncherDropTarget({
            id: "side-chat-launcher",
            scope: SCOPE,
            getBounds: () => ({ x: 0, y: 0, width: 40, height: 40 }),
            isCurrent: () => true,
            executeAction: createFrontDoorActionExecute(executor),
            resolveWorkspaceTab: (tabId) => {
                if (tabId === "tab-session") {
                    return { kind: "session", scope: SCOPE, address: { serverId: SCOPE.serverId, sessionId: "tab-sess" } };
                }
                if (tabId === "tab-board") {
                    return { kind: "destination", scope: SCOPE, href: "/boards/b1?serverId=home" };
                }
                return null;
            },
        }));

        try {
            // 1. Same-Home Session destination row -> allowed & opens in Side Chat
            const destOutcome = await runtime.perform("src", "side-chat-launcher");
            expect(destOutcome).toEqual({ status: "applied" });
            expect(presentation.read().map((chat) => chat.address.sessionId)).toContain("dest-sess");

            // 2. Same-Home Session workspace tab -> allowed & opens in Side Chat
            item = { kind: "workspace-tab", scope: SCOPE, tabId: "tab-session" };
            const tabOutcome = await runtime.perform("src", "side-chat-launcher");
            expect(tabOutcome).toEqual({ status: "applied" });
            expect(presentation.read().map((chat) => chat.address.sessionId)).toContain("tab-sess");

            // 3. Cross-Home Session destination -> refused fail-closed
            item = { kind: "destination", scope: SCOPE, href: "/session/foreign-sess?serverId=other-home" };
            expect(await runtime.perform("src", "side-chat-launcher")).toMatchObject({ status: "refused" });

            // 4. Non-Session destination (/boards/b1) -> refused fail-closed
            item = { kind: "destination", scope: SCOPE, href: "/boards/b1?serverId=home" };
            expect(await runtime.perform("src", "side-chat-launcher")).toMatchObject({ status: "refused" });

            // 5. Non-Session workspace tab (Board tab) -> refused fail-closed
            item = { kind: "workspace-tab", scope: SCOPE, tabId: "tab-board" };
            expect(await runtime.perform("src", "side-chat-launcher")).toMatchObject({ status: "refused" });

            expect(presentation.read().map((chat) => chat.address.sessionId)).toEqual(["dest-sess", "tab-sess"]);
        } finally {
            release();
        }
    });
});
