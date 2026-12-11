import * as React from "react";
import { act } from "react-test-renderer";
import { describe, expect, it, vi } from "vitest";
import { View } from "react-native";
import { createWorkBoardV1 } from "@happier-dev/protocol/boards/workBoardV1";
import type { EntityDragScopeV1 } from "@happier-dev/protocol/plugins/ui";
import type { EntityDropTarget } from "../entityDragDropTypes";
import { renderHook, renderScreen } from "@/dev/testkit";
import { createSessionFixture } from "@/dev/testkit/fixtures/sessionFixtures";
import { installPanelCommonModuleMocks } from "@/components/ui/panels/panelTestHelpers";
import { storage } from "@/sync/domains/state/storage";
import { createEntityDragDropRuntime } from "../entityDragDropRuntime";
import { useEntityDragDropRuntime } from "../entityDragDropHooks";
import { useSplitCanvasDnD, type SplitCanvasEntityDrop } from "@/components/appShell/splitCanvas/hooks/useSplitCanvasDnD";
import { useArtifactBrowserDropTarget } from "@/components/artifacts/useArtifactBrowserDragDrop";
import {
    resolveWorkBoardEntityDrop,
    workBoardEnclosingEntityItem,
    type WorkBoardEntityContext,
} from "@/components/boards/model/workBoardEntityDrop";
import { projectBoardMembership } from "@/components/boards/model/boardMembership";
import { useBoardCanvasEntityDrop } from "@/components/boards/canvas/useBoardCanvasEntityDrop";
import type { WorkBoardEntityBinding } from "@/components/boards/model/workBoardEntityBinding";
import * as composerEntityDropModule from "@/components/sessions/composer/composerEntityDrop";
import { ComposerEntityDropTarget } from "@/components/sessions/composer/ComposerEntityDropTarget";
import * as activeScopeModule from "@/sync/domains/scope/activeServerAccountScope";

installPanelCommonModuleMocks();

const SCOPE: EntityDragScopeV1 = { serverId: "w85-home", accountId: "w85-account" };

describe("W85 Pass 3 DnD, SplitCanvas, Composer & WorkBoard cost + completeness contracts", () => {
    it("COST #1: useSplitCanvasDnD schedules 0 queueMicrotasks across 120 pointer moves while preserving live nested geometry and 1 read per leaf per pass", async () => {
        const runtime = createEntityDragDropRuntime();
        let rectReads = 0;
        let leaf0Left = 0;

        const entityDrop: SplitCanvasEntityDrop = {
            runtime,
            id: "w85-split-canvas",
            scope: SCOPE,
            acceptedKinds: ["session"],
            resolve: ({ target }) => ({
                status: "allowed",
                effect: {
                    actionId: "workspace.tabs.open",
                    input: { groupId: target.leafId, mode: "newTab" },
                    preview: { verb: "Open", target: target.leafId, glyph: "tab" },
                },
            }),
            execute: async () => ({ status: "applied" }),
        };

        const hook = await renderHook(() => useSplitCanvasDnD({
            entityDrop,
            isLeafCurrent: () => true,
            readSplitMeasurement: () => ({ availableSizePx: 800, minimumExistingSizePx: 280 }),
            isSplitOffered: () => true,
        }));

        const retireSource = runtime.registerSource({
            id: "w85-sess-src",
            scope: SCOPE,
            isCurrent: () => true,
            getItem: () => ({ kind: "session", scope: SCOPE, address: { serverId: SCOPE.serverId, sessionId: "s1" } }),
            getBounds: () => ({ x: 0, y: 0, width: 120, height: 32 }),
            describe: () => ({ title: "Session 1" }),
        });

        const microtaskSpy = vi.spyOn(globalThis, "queueMicrotask");
        try {
            act(() => {
                for (let i = 0; i < 4; i += 1) {
                    const index = i;
                    hook.getCurrent().registerLeafHost(`leaf-${index}`, {
                        getBoundingClientRect: () => {
                            rectReads += 1;
                            return {
                                left: index === 0 ? leaf0Left : index * 300,
                                top: 0,
                                width: 300,
                                height: 400,
                            };
                        },
                    });
                }
            });

            rectReads = 0;
            let carry: ReturnType<typeof runtime.begin>;
            act(() => { carry = runtime.begin("w85-sess-src", "pointer"); });
            microtaskSpy.mockClear();
            act(() => {
                for (let frame = 0; frame < 120; frame += 1) {
                    carry!.move({ x: 50 + (frame % 200), y: 150 + (frame % 100) });
                }
            });

            // 1 read per leaf per pass (4 * 120 = 480, never 5x = 2400) and 0 microtasks scheduled!
            expect(rectReads).toBe(480);
            expect(microtaskSpy).toHaveBeenCalledTimes(0);
            expect(runtime.getSnapshot().targetId).toContain("leaf-0");

            // Live nested geometry shift is immediately observed without waiting for onLeafLayout
            leaf0Left = 1000;
            act(() => {
                carry!.move({ x: 1050, y: 150 });
            });
            expect(runtime.getSnapshot().targetId).toContain("leaf-0");
            act(() => { carry!.cancel("done"); });
        } finally {
            microtaskSpy.mockRestore();
            retireSource();
            await hook.unmount();
        }
    });

    it("COST #2: ComposerEntityDropTarget registers static acceptedKinds (0 scans on unrelated drags) and hits hover cache on hydrated Sessions", async () => {
        const runtime = useEntityDragDropRuntime();
        const previousState = storage.getState();
        const scopeSpy = vi.spyOn(activeScopeModule, "getActiveServerAccountScope").mockReturnValue(SCOPE);
        const registered: EntityDropTarget[] = [];
        const origRegister = runtime.registerTarget;
        const registerSpy = vi.spyOn(runtime, "registerTarget").mockImplementation((target) => {
            registered.push(target);
            return origRegister(target);
        });
        const resolveSpy = vi.spyOn(composerEntityDropModule, "resolveComposerEntityDrop");

        const hydratedSession = createSessionFixture({
            id: "sess-hydrated",
            serverId: SCOPE.serverId,
            metadata: {
                machineId: "machine-1",
                path: "/workspace/app",
                host: "devbox",
                name: "Hydrated Session",
            },
        });
        storage.setState({
            profileScope: SCOPE,
            sessions: { ...previousState.sessions, "sess-hydrated": hydratedSession },
        });

        let boundsReads = 0;
        const bounds = () => {
            boundsReads += 1;
            return { x: 0, y: 0, width: 600, height: 200 };
        };
        const inputRef = React.createRef<null>();
        const screen = await renderScreen(
            <ComposerEntityDropTarget
                id="w85-composer-drop"
                scope={SCOPE}
                refValue={{ kind: "session", sessionId: "sess-hydrated" }}
                bounds={bounds}
                presented
                editable
                inputRef={inputRef}
                kinds={["session", "file", "composerReference"]}
            />,
        );

        const boardItem = { kind: "destination" as const, scope: SCOPE, href: "/boards/b1" };
        const fileItem = {
            kind: "repository-file" as const,
            scope: SCOPE,
            machineId: "machine-1",
            path: "/workspace/app/src/index.ts",
            entryKind: "file" as const,
        };
        const folderItem = { kind: "session-folder" as const, scope: SCOPE, folderId: "folder-1" };

        const retireBoard = runtime.registerSource({
            id: "w85-board-src",
            scope: SCOPE,
            isCurrent: () => true,
            getItem: () => boardItem,
            describe: () => ({ title: "Board 1" }),
        });
        const retireFile = runtime.registerSource({
            id: "w85-file-src",
            scope: SCOPE,
            isCurrent: () => true,
            getItem: () => fileItem,
            describe: () => ({ title: "index.ts" }),
        });
        const retireFolder = runtime.registerSource({
            id: "w85-folder-src",
            scope: SCOPE,
            isCurrent: () => true,
            getItem: () => folderItem,
            describe: () => ({ title: "Folder 1" }),
        });

        try {
            // 1. Hydrated session hover cache MUST hit for destination (/boards/b1) & repository-file
            // AND target must register plain data property acceptedKinds (verified below).
            const composerTarget = registered.find((target) => target.id === "w85-composer-drop");
            expect(composerTarget).toBeDefined();
            const hasGetter = Object.getOwnPropertyDescriptor(composerTarget!, "acceptedKinds")?.get !== undefined;

            // 2. Unrelated carry ("session-folder") must do 0 bounds reads on ComposerEntityDropTarget
            boundsReads = 0;
            const folderCarry = runtime.begin("w85-folder-src", "pointer")!;
            act(() => {
                for (let frame = 0; frame < 60; frame += 1) {
                    folderCarry.move({ x: 50 + frame, y: 50 });
                }
            });
            expect(boundsReads).toBe(0);
            act(() => { folderCarry.cancel("done"); });

            // 3. Hydrated session hover cache MUST hit for destination (/boards/b1) across 60 frames
            resolveSpy.mockClear();
            const boardCarry = runtime.begin("w85-board-src", "pointer")!;
            act(() => {
                for (let frame = 0; frame < 60; frame += 1) {
                    boardCarry.move({ x: 100 + frame, y: 80 });
                }
            });
            expect(resolveSpy.mock.calls.length).toBeLessThanOrEqual(2);
            act(() => { boardCarry.cancel("done"); });

            // 4. Hydrated session hover cache MUST hit for repository-file across 60 frames
            resolveSpy.mockClear();
            const fileCarry = runtime.begin("w85-file-src", "pointer")!;
            act(() => {
                for (let frame = 0; frame < 60; frame += 1) {
                    fileCarry.move({ x: 100 + frame, y: 80 });
                }
            });
            expect(resolveSpy.mock.calls.length).toBeLessThanOrEqual(2);
            act(() => { fileCarry.cancel("done"); });
            expect(hasGetter).toBe(false);
        } finally {
            retireBoard();
            retireFile();
            retireFolder();
            await screen.unmount();
            registerSpy.mockRestore();
            resolveSpy.mockRestore();
            scopeSpy.mockRestore();
            storage.setState(previousState);
        }
    });

    it("COST #3: useArtifactBrowserDropTarget registers plain static acceptedKinds (not getter-backed dynamic target)", async () => {
        const runtime = useEntityDragDropRuntime();
        const registered: EntityDropTarget[] = [];
        const origRegister = runtime.registerTarget;
        const registerSpy = vi.spyOn(runtime, "registerTarget").mockImplementation((target) => {
            registered.push(target);
            return origRegister(target);
        });

        const hook = await renderHook(() => useArtifactBrowserDropTarget({
            id: "w85-artifact-target",
            scope: SCOPE,
            getCatalog: () => ({ folders: null, revision: "absent", canWrite: false }),
            getBounds: () => ({ x: 0, y: 0, width: 100, height: 32 }),
            getRows: () => [],
            getDropZones: () => [],
            isCurrent: () => true,
            describeFolder: () => "Top level",
            describeMove: (target) => `Move to ${target}`,
            describeRefusal: (code) => code,
            execute: async () => ({ status: "applied" }),
        }));

        try {
            const target = registered.find((entry) => entry.id === "w85-artifact-target");
            expect(target).toBeDefined();
            expect(Object.getOwnPropertyDescriptor(target!, "acceptedKinds")?.get).toBeUndefined();
            expect(target!.acceptedKinds).toEqual(["artifact", "artifact-folder"]);
        } finally {
            registerSpy.mockRestore();
            await hook.unmount();
        }
    });

    it("WIRING #4: WorkBoard supports dragging workflow/workflow_run/machine/session items IN and workflow_run/machine cards OUT to Split Canvas", async () => {
        const board = createWorkBoardV1({ id: "b-mix", name: "Mix Board" });
        const context: WorkBoardEntityContext = {
            scope: SCOPE,
            board,
            membership: projectBoardMembership(board, { isHomeMounted: () => true, sections: {}, filtered: null }),
            isHomeMounted: () => true,
        };

        // 1. Dragging OUT of WorkBoard: workflow_run and machine cards resolve canonical destination enclosing items
        expect(workBoardEnclosingEntityItem(SCOPE, {
            kind: "workflow_run",
            qualifiedId: { serverId: SCOPE.serverId, id: "run-42" },
        })).toEqual({
            kind: "destination",
            scope: SCOPE,
            href: "/workflows/runs/run-42?serverId=w85-home",
        });
        expect(workBoardEnclosingEntityItem(SCOPE, {
            kind: "machine",
            qualifiedId: { serverId: SCOPE.serverId, id: "m-42" },
        })).toEqual({
            kind: "destination",
            scope: SCOPE,
            href: "/machines/m-42?serverId=w85-home",
        });
        // Cross-Home stays fail-closed (null)
        expect(workBoardEnclosingEntityItem(SCOPE, {
            kind: "workflow_run",
            qualifiedId: { serverId: "foreign-home", id: "run-42" },
        })).toBeNull();
        expect(workBoardEnclosingEntityItem(SCOPE, {
            kind: "machine",
            qualifiedId: { serverId: "foreign-home", id: "m-42" },
        })).toBeNull();

        // 2. Dragging INTO WorkBoard: workflow, workflow_run dest, machine dest, session dest all admit via canonical add_items
        const workflowDrop = resolveWorkBoardEntityDrop({
            item: { kind: "workflow", scope: SCOPE, workflowId: "wf-9" },
            context,
            destination: null,
            canvasAvailable: true,
        });
        expect(workflowDrop).toMatchObject({
            status: "allowed",
            effect: {
                actionId: "boards.apply",
                input: { intent: { kind: "add_items", boardId: "b-mix", refs: [{ kind: "workflow", qualifiedId: { serverId: SCOPE.serverId, id: "wf-9" } }] } },
            },
        });

        const runDestDrop = resolveWorkBoardEntityDrop({
            item: { kind: "destination", scope: SCOPE, href: "/workflows/runs/run-9?serverId=w85-home" },
            context,
            destination: null,
            canvasAvailable: true,
        });
        expect(runDestDrop).toMatchObject({
            status: "allowed",
            effect: {
                actionId: "boards.apply",
                input: { intent: { kind: "add_items", boardId: "b-mix", refs: [{ kind: "workflow_run", qualifiedId: { serverId: SCOPE.serverId, id: "run-9" } }] } },
            },
        });

        const machineDestDrop = resolveWorkBoardEntityDrop({
            item: { kind: "destination", scope: SCOPE, href: "/machines/m-9?serverId=w85-home" },
            context,
            destination: null,
            canvasAvailable: true,
        });
        expect(machineDestDrop).toMatchObject({
            status: "allowed",
            effect: {
                actionId: "boards.apply",
                input: { intent: { kind: "add_items", boardId: "b-mix", refs: [{ kind: "machine", qualifiedId: { serverId: SCOPE.serverId, id: "m-9" } }] } },
            },
        });

        const sessionDestDrop = resolveWorkBoardEntityDrop({
            item: { kind: "destination", scope: SCOPE, href: "/session/s-9?serverId=w85-home" },
            context,
            destination: null,
            canvasAvailable: true,
        });
        expect(sessionDestDrop).toMatchObject({
            status: "allowed",
            effect: {
                actionId: "boards.apply",
                input: { intent: { kind: "add_items", boardId: "b-mix", refs: [{ kind: "session", qualifiedId: { serverId: SCOPE.serverId, id: "s-9" } }] } },
            },
        });

        // Cross-Home destination and unsupported destination (/inbox) fail closed
        expect(resolveWorkBoardEntityDrop({
            item: { kind: "destination", scope: SCOPE, href: "/workflows/runs/run-9?serverId=other-home" },
            context,
            destination: null,
            canvasAvailable: true,
        })).toMatchObject({ status: "refused", reason: { code: "board-scope-mismatch" } });
        expect(resolveWorkBoardEntityDrop({
            item: { kind: "destination", scope: SCOPE, href: "/inbox" },
            context,
            destination: null,
            canvasAvailable: true,
        })).toMatchObject({ status: "refused", reason: { code: "board-kind-unsupported" } });

        // 3. BoardCanvas drop target accepts session, workflow, and destination directly
        const runtime = createEntityDragDropRuntime();
        const registered: EntityDropTarget[] = [];
        const origRegister = runtime.registerTarget;
        const registerSpy = vi.spyOn(runtime, "registerTarget").mockImplementation((target) => {
            registered.push(target);
            return origRegister(target);
        });
        const binding: WorkBoardEntityBinding = {
            runtime,
            scope: SCOPE,
            isCurrent: () => true,
            getContext: () => context,
            execute: async () => ({ status: "applied" }),
        };
        const measured = { current: new Map() };
        const canvasHook = await renderHook(() => useBoardCanvasEntityDrop(binding, measured, false));
        try {
            expect(registered.length).toBe(1);
            expect(registered[0]!.acceptedKinds).toEqual(expect.arrayContaining(["session", "workflow", "destination"]));
        } finally {
            registerSpy.mockRestore();
            await canvasHook.unmount();
        }
    });
});
