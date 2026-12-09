// @vitest-environment jsdom
import * as React from "react";
import { act } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { View } from "react-native";
import { createWorkBoardV1, buildWorkBoardItemKeyV1 } from "@happier-dev/protocol/boards/workBoardV1";
import type { EntityDragItemV1, PluginUiEntityDragDropStateV1, PluginUiJsonValueV1 } from "@happier-dev/protocol/plugins/ui";
import type { SessionListIndexItem } from "@/sync/domains/sessionList/sessionListIndex";
import type { SessionFolderWorkspaceRefV1 } from "@/sync/domains/session/folders";
import { sessionAddressKey } from "@/sync/domains/session/sessionAddress";
import { renderHook, renderScreen, standardCleanup } from "@/dev/testkit";
import { installPanelCommonModuleMocks } from "@/components/ui/panels/panelTestHelpers";
import { createEntityDragDropRuntime } from "../entityDragDropRuntime";
import { useTreeDropRegistry } from "../registry/useTreeDropRegistry";
import { hitTestRowAtPointer } from "../geometry/hitTestRowAtPointer";
import { resolveTreeDropVisualGeometry } from "../geometry/resolveTreeDropVisualGeometry";
import { resolveTreeInstruction } from "../resolveTreeInstruction";
import { EntityDragCarriedPreview } from "../ui/EntityDragCarriedPreview";
import { buildSessionListDragSnapshot } from "@/components/sessions/shell/drag/sessionListDragSnapshot";
import { resolveSessionListDragPointer } from "@/components/sessions/shell/drag/resolveSessionListDragPointer";
import { treeRowId } from "@/components/sessions/shell/drop-resolution/treeRowId";
import { useBoardCanvasEntityDrop } from "@/components/boards/canvas/useBoardCanvasEntityDrop";
import { projectBoardMembership } from "@/components/boards/model/boardMembership";
import type { WorkBoardEntityBinding } from "@/components/boards/model/workBoardEntityBinding";
import { ComposerEntityDropTarget } from "@/components/sessions/composer/ComposerEntityDropTarget";
import { useEntityDragDropRuntime } from "../entityDragDropHooks";
import { storage } from "@/sync/domains/state/storageStore";
import { createPluginEntityDragDropBinding } from "@/components/plugins/surfaces/entityDragDrop/pluginEntityDragDropBinding";
import { createHostedEntityDragDropHandlers } from "@/components/plugins/hostApi/hostedEntityDragDrop";
import { createPluginSurfaceHostApi } from "@/components/plugins/surfaces/createPluginSurfaceHostApi";

installPanelCommonModuleMocks();

vi.mock("@/utils/web/reactDomCjs", () => ({
    requireReactDOM: () => ({ createPortal: (children: React.ReactNode) => children }),
}));

const SCOPE = Object.freeze({ serverId: "home-w49b", accountId: "acct-w49b" });

afterEach(() => {
    standardCleanup();
    vi.restoreAllMocks();
});

describe("W49-B DnD Core, Session List, Board, Composer & Plugin Cost Contracts", () => {
    it("COST #1 (Session List drag pointer): 120-row list × 60 pointer moves scans rowMetadataById <= 1 time (eliminates O(N^2 * depth) per-frame storm)", async () => {
        const workspaceA: SessionFolderWorkspaceRefV1 = {
            t: "workspaceScope",
            serverId: "server-a",
            machineId: "machine-a",
            rootPath: "/repo/a",
        };
        const items: SessionListIndexItem[] = [
            {
                type: "header",
                title: "project-a",
                headerKind: "project",
                groupKey: "project-a",
                workspaceKey: "project-a",
                workspace: workspaceA,
                serverId: "server-a",
            },
        ];
        const ROW_COUNT = 120;
        for (let i = 0; i < ROW_COUNT; i++) {
            items.push({
                type: "session",
                sessionId: `row-${i}`,
                serverId: "server-a",
                storageKind: "persisted",
                groupKey: "project-a",
                groupKind: "project",
                folderId: null,
                folderDepth: 0,
                workspace: workspaceA,
            });
        }
        const snapshot = buildSessionListDragSnapshot({
            items,
            viewItems: items,
            sessionDragKey: sessionAddressKey({ serverId: "server-a", sessionId: "row-0" }),
            foldersFeatureEnabled: true,
        });

        // Count how many times rowMetadataById.values() is iterated across 60 pointer moves.
        let metadataValuesCalls = 0;
        const origValues = snapshot.topology.rowMetadataById.values.bind(snapshot.topology.rowMetadataById);
        (snapshot.topology.rowMetadataById as Map<string, unknown>).values = () => {
            metadataValuesCalls += 1;
            return origValues();
        };

        const registryHook = await renderHook(() => useTreeDropRegistry());
        const registry = registryHook.getCurrent();
        const ROW_H = 40;
        registry.registerRow({
            id: treeRowId.workspaceRoot("project-a"),
            parentId: null,
            containerId: treeRowId.workspaceRoot("project-a"),
            depth: 0,
            kind: "container",
            bounds: { x: 0, y: 0, width: 320, height: ROW_H },
        });
        for (let i = 0; i < ROW_COUNT; i++) {
            registry.registerRow({
                id: treeRowId.session("server-a", `row-${i}`),
                parentId: null,
                containerId: treeRowId.workspaceRoot("project-a"),
                depth: 0,
                kind: "leaf",
                bounds: { x: 0, y: (i + 1) * ROW_H, width: 320, height: ROW_H },
            });
        }

        const viewport = { viewportWindowY: 0, viewportWindowX: 0, scrollOffsetY: 0, viewportHeight: 800 };
        let lastTargetId: string | null = null;
        for (let frame = 0; frame < 60; frame++) {
            const resolved = resolveSessionListDragPointer({
                snapshot,
                registry,
                pointer: { x: 160, y: 45 + frame * 12 },
                viewport,
            });
            if (resolved.result.instruction.kind === "reorder-before" || resolved.result.instruction.kind === "reorder-after") {
                lastTargetId = resolved.result.instruction.targetId;
            }
        }
        expect(lastTargetId).toBeTruthy();
        // BEFORE: 60 frames × ~120 sibling-before zones × 2 while-loops = 14,400+ calls!
        // AFTER: <= 1 call total (O(N) adjacency built once + cached per geometry/topology)!
        expect(metadataValuesCalls).toBeLessThanOrEqual(1);
        await registryHook.unmount();
    });

    it("COST #2 (useTreeDropRegistry + hitTestRowAtPointer + resolveTreeDropVisualGeometry): O(log N + K) hit-testing & O(1) visual lookup across 200 rows", async () => {
        const registryHook = await renderHook(() => useTreeDropRegistry());
        const registry = registryHook.getCurrent();
        const ROW_COUNT = 200;
        let boundsReads = 0;
        for (let i = 0; i < ROW_COUNT; i++) {
            const rawBounds = { x: 0, y: i * 40, width: 300, height: 40 };
            const row = {
                id: `row-${i}`,
                parentId: null,
                containerId: "root",
                depth: 0,
                kind: "leaf" as const,
                get bounds() {
                    boundsReads += 1;
                    return rawBounds;
                },
            };
            registry.registerRow(row);
        }

        const geometry = registry.getContentGeometry();
        // Warm index once (1 build pass)
        expect(hitTestRowAtPointer(geometry.rows, { x: 100, y: 5000 })?.id).toBe("row-125");
        boundsReads = 0;

        // 60 pointer hits over 200 rows: O(log N + K) should read far fewer than 60 * 200 = 12,000 bounds!
        for (let f = 0; f < 60; f++) {
            const targetIdx = (f * 3) % ROW_COUNT;
            const hit = hitTestRowAtPointer(geometry.rows, { x: 100, y: targetIdx * 40 + 10 });
            expect(hit?.id).toBe(`row-${targetIdx}`);
        }
        // BEFORE: 60 * 200 = 12,000 bounds reads. AFTER: <= 60 * 12 = 720 (O(log N + K))!
        expect(boundsReads).toBeLessThanOrEqual(800);

        // Visual geometry lookup by targetId should be O(1) (<= 1 bounds read per call, not linear .find())
        const viewport = { viewportWindowY: 0, viewportWindowX: 0, scrollOffsetY: 0, viewportHeight: 800 };
        resolveTreeDropVisualGeometry({
            visual: { kind: "line", targetId: "row-199", edge: "top", depth: 0 },
            rows: geometry.rows,
            dropZones: geometry.dropZones,
            viewport,
        });
        boundsReads = 0;
        for (let f = 0; f < 60; f++) {
            const res = resolveTreeDropVisualGeometry({
                visual: { kind: "line", targetId: `row-${199 - f}`, edge: "top", depth: 0 },
                rows: geometry.rows,
                dropZones: geometry.dropZones,
                viewport,
            });
            expect(res.kind).toBe("line");
        }
        // O(1) lookup reads exactly 1 row bounds per call = 60 reads!
        expect(boundsReads).toBeLessThanOrEqual(65);
        await registryHook.unmount();
    });

    it("COST #3 (resolveTreeInstruction drop-zone hit test): zero Array.prototype.sort allocations across 60 gap moves", () => {
        const sortSpy = vi.spyOn(Array.prototype, "sort");
        const dropZones = Array.from({ length: 20 }, (_, i) => ({
            containerId: "root",
            rootId: "root",
            parentId: null,
            depth: 0,
            role: "root-after-last" as const,
            bounds: { x: 0, y: i * 50, width: 300, height: 30 },
        }));
        sortSpy.mockClear();
        for (let f = 0; f < 60; f++) {
            const res = resolveTreeInstruction({
                rows: [],
                dropZones,
                source: { id: "src", kind: "leaf", excludedDescendantIds: new Set() },
                pointer: { x: 50, y: (f % 20) * 50 + 10 },
                rules: {
                    canReorderAround: () => true,
                    canNestInto: () => true,
                    canMoveToRoot: () => true,
                },
            });
            expect(res.instruction.kind).toBe("move-to-root");
        }
        // BEFORE: 60 sort() calls. AFTER: 0!
        expect(sortSpy).toHaveBeenCalledTimes(0);
    });

    it("COST #4 (EntityDragCarriedPreview): mounts 0 pointer/window-dimension hooks while idle (0 renders on idle parent rerenders)", async () => {
        const runtime = createEntityDragDropRuntime();
        let pointerSubscribes = 0;
        const wrapped = {
            ...runtime,
            subscribePointer: (listener: () => void) => {
                pointerSubscribes += 1;
                return runtime.subscribePointer(listener);
            },
        };
        const screen = await renderScreen(<EntityDragCarriedPreview runtime={wrapped} testID="idle-preview" />);
        // BEFORE: CarriedCardPosition mounts unconditionally while idle and registers 3 subscribePointer listeners (hasPointer, side, useLayoutEffect)!
        // AFTER: Only CarriedCardPointerGate subscribes once to hasPointer (1 listener total at idle)!
        expect(pointerSubscribes).toBe(1);

        // Re-rendering with same prop values does not tear down / re-mount CarriedCardPosition
        await screen.update(<EntityDragCarriedPreview runtime={wrapped} testID="idle-preview" />);
        expect(pointerSubscribes).toBe(1);
        await screen.unmount();
    });

    it("COST #5 (useBoardCanvasEntityDrop): 0 idle global window listeners, 0 idle Shift refresh(), and 1 viewport getBoundingClientRect per drag session", async () => {
        const addSpy = vi.spyOn(window, "addEventListener");
        const removeSpy = vi.spyOn(window, "removeEventListener");
        const runtime = createEntityDragDropRuntime();
        const refreshSpy = vi.spyOn(runtime, "refresh");
        const ref = { kind: "machine", qualifiedId: { serverId: SCOPE.serverId, id: "m-1" } } as const;
        const key = buildWorkBoardItemKeyV1(ref);
        const board = { ...createWorkBoardV1({ id: "b-1", name: "Board" }), mode: "canvas" as const, source: { picked: [ref] }, positionsByItemRef: {} };
        const binding: WorkBoardEntityBinding = {
            runtime,
            scope: SCOPE,
            isCurrent: () => true,
            getContext: () => ({
                scope: SCOPE,
                board,
                membership: projectBoardMembership(board, { isHomeMounted: () => true, sections: {}, filtered: null }),
                isHomeMounted: () => true,
            }),
            execute: async () => ({ status: "applied" }),
        };
        runtime.registerSource({
            id: "card-1",
            scope: SCOPE,
            isCurrent: () => true,
            getItem: () => ({ kind: "work-board-item", scope: SCOPE, boardId: board.id, item: ref }),
        });

        const measured = { current: new Map([[key, { x: 0, y: 0, width: 200, height: 80 }]]) };
        addSpy.mockClear();
        const hook = await renderHook(() => useBoardCanvasEntityDrop(binding, measured, false));

        // BEFORE: 7 window listeners added permanently at idle! AFTER: 0 at idle!
        expect(addSpy).toHaveBeenCalledTimes(0);

        const viewport = document.createElement("div");
        const content = document.createElement("div");
        const viewportRectSpy = vi.fn(() => new DOMRect(0, 0, 1000, 800));
        const contentRectSpy = vi.fn(() => new DOMRect(0, 0, 1000, 800));
        viewport.getBoundingClientRect = viewportRectSpy;
        content.getBoundingClientRect = contentRectSpy;
        act(() => {
            hook.getCurrent().viewportRef(viewport);
            hook.getCurrent().contentRef(content as unknown as View);
        });

        refreshSpy.mockClear();
        act(() => {
            window.dispatchEvent(new KeyboardEvent("keydown", { key: "Shift", shiftKey: true }));
            window.dispatchEvent(new KeyboardEvent("keyup", { key: "Shift", shiftKey: false }));
        });
        // BEFORE: 2 runtime.refresh() calls while idle! AFTER: 0!
        expect(refreshSpy).toHaveBeenCalledTimes(0);

        // Active 60-frame drag: viewport getBoundingClientRect cached per drag session (1 read, not 60!)
        viewportRectSpy.mockClear();
        contentRectSpy.mockClear();
        let carry!: NonNullable<ReturnType<typeof runtime.begin>>;
        act(() => {
            hook.getCurrent().setGrab(key, { x: 50, y: 50 });
            carry = runtime.begin("card-1", "pointer")!;
        });
        viewportRectSpy.mockClear();
        for (let f = 0; f < 60; f++) {
            act(() => carry.move({ x: 100 + f * 5, y: 100 + f * 3 }));
        }
        // BEFORE: 60 viewport getBoundingClientRect() reads! AFTER: 1!
        expect(viewportRectSpy.mock.calls.length).toBeLessThanOrEqual(1);

        removeSpy.mockClear();
        act(() => carry.cancel("gesture-cancelled"));
        // Listeners attached during drag are detached when returning to idle.
        expect(removeSpy.mock.calls.length).toBeGreaterThanOrEqual(1);
        await hook.unmount();
    });

    it("COST #6 (ComposerEntityDropTarget): 0 pointer subscriptions while idle or dragging elsewhere", async () => {
        const runtime = useEntityDragDropRuntime();
        const subPointerSpy = vi.spyOn(runtime, "subscribePointer");
        const composerRef = { kind: "session" as const, serverId: SCOPE.serverId, sessionId: "s-1" };
        const inputRef = { current: { offsetAtPoint: vi.fn(async () => 0), setDropCaret: vi.fn() } };
        const previousScope = storage.getState().profileScope;
        storage.setState({ profileScope: SCOPE });
        const disposeSource = runtime.registerSource({
            id: "other-session-w49b",
            scope: SCOPE,
            isCurrent: () => true,
            getItem: () => ({ kind: "session", scope: SCOPE, address: { serverId: SCOPE.serverId, sessionId: "s-2" } }),
        });
        try {
            subPointerSpy.mockClear();
            const screen = await renderScreen(
                <ComposerEntityDropTarget
                    id="composer-w49b-1"
                    scope={SCOPE}
                    refValue={composerRef}
                    bounds={() => ({ x: 500, y: 500, width: 400, height: 100 })}
                    presented
                    editable
                    inputRef={inputRef}
                    kinds={["session"]}
                />,
            );
            // BEFORE: subscribed to runtime.subscribePointer unconditionally on mount!
            // AFTER: 0 pointer subscriptions until this composer is the admitted carry target!
            expect(subPointerSpy).toHaveBeenCalledTimes(0);

            const carry = runtime.begin("other-session-w49b", "pointer")!;
            for (let f = 0; f < 30; f++) {
                act(() => carry.move({ x: 50, y: 50 + f * 5 }));
            }
            expect(subPointerSpy).toHaveBeenCalledTimes(0);
            act(() => carry.cancel());
            await screen.unmount();
        } finally {
            disposeSource();
            storage.setState({ profileScope: previousScope });
        }
    });

    it("COST #7 (hostedEntityDragDrop watchEntityDragDrop): deduplicates identical publishes during unrelated drags", async () => {
        const runtime = createEntityDragDropRuntime();
        const descriptor = {
            id: "board", title: "Board", client: { artifactId: "ui", exportName: "activate" },
            platforms: ["web" as const], acceptedKinds: ["plugin:acme.board/issue" as const],
            actions: [{ kind: "plugin" as const, action: "add" }],
        };
        const source = {
            descriptor: { id: "issue", title: "Issue", client: descriptor.client, platforms: descriptor.platforms, referenceSchema: { type: "string" as const } },
            describe: () => ({ title: "Issue" }),
            isCurrent: () => true,
        };
        const binding = createPluginEntityDragDropBinding({
            runtime, pluginId: "acme.board", mountKey: "iframe-w49b", scope: SCOPE, isCurrent: () => true,
            readSource: () => source, readTarget: () => null, executeAction: async () => ({ status: "applied" }),
        });
        const hosted = createHostedEntityDragDropHandlers({ binding, isCurrent: () => true, readSessionItem: () => null });
        const surface = {
            pluginId: "acme.board", contributionId: "board", surfaceId: "iframe-w49b",
            placement: "sessionPane" as const, platform: "web" as const, channel: "internal" as const, resourceScope: [], diagnostics: [],
        };
        const api = createPluginSurfaceHostApi({ surfaceContext: surface, handlers: hosted.handlers });
        const request = (method: "updateEntityDragDrop" | "watchEntityDragDrop", payload: PluginUiJsonValueV1) => ({
            version: 1 as const, requestId: "req", surface, method, payload,
        });
        await api.handleRequest(request("updateEntityDragDrop", { kind: "mountSource", mountId: "source", sourceId: "issue", reference: "Issue 1" }));
        const published: PluginUiEntityDragDropStateV1[] = [];
        let unsubscribe: (() => void) | undefined;
        await api.handleRequest(request("watchEntityDragDrop", { mountId: "source" }), {
            entityDragDropSubscription: { publish: (s: PluginUiEntityDragDropStateV1) => published.push(s), retain: (fn: () => void) => { unsubscribe = fn; } },
        });
        expect(published).toHaveLength(1);
        published.length = 0;

        // Mount & drag an unrelated host source across 20 unrelated target changes
        const retireHostSource = runtime.registerSource({
            id: "unrelated-session",
            scope: SCOPE,
            isCurrent: () => true,
            getItem: (): EntityDragItemV1 => ({ kind: "session", scope: SCOPE, address: { serverId: SCOPE.serverId, sessionId: "s-99" } }),
        });
        const retireHostTarget = runtime.registerTarget({
            id: "unrelated-target",
            scope: SCOPE,
            acceptedKinds: ["session"],
            getBounds: () => ({ x: 0, y: 0, width: 500, height: 500 }),
            resolve: ({ pointer }: Readonly<{ pointer?: Readonly<{ x: number; y: number }> | null }>) => ({
                status: "allowed",
                effect: { actionId: "session.move", input: { y: pointer?.y ?? 0 }, preview: { verb: "Move", target: "Row" } },
            }),
            execute: async () => ({ status: "applied" }),
        });
        const carry = runtime.begin("unrelated-session", "pointer")!;
        for (let i = 0; i < 20; i++) {
            carry.move({ x: 100, y: 10 + i * 10 });
        }
        carry.cancel();
        retireHostTarget();
        retireHostSource();

        // BEFORE: 24+ identical { current: true, phase: "idle", admission: null, outcome: null, destinations: [] } publishes across iframe bridge!
        // AFTER: 0 duplicate publishes!
        expect(published).toHaveLength(0);
        unsubscribe?.();
        hosted.dispose();
        binding.dispose();
    });
});
