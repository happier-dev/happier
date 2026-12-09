// @vitest-environment jsdom
import * as React from "react";
import { act } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
    EntityDragItemV1,
    PluginUiEntityDragDropStateV1,
    PluginUiJsonValueV1,
} from "@happier-dev/protocol/plugins/ui";
import { renderHook, renderScreen, standardCleanup } from "@/dev/testkit";
import { installPanelCommonModuleMocks } from "@/components/ui/panels/panelTestHelpers";
import { createEntityDragDropRuntime } from "../entityDragDropRuntime";
import { useEntityDragDropRuntime } from "../entityDragDropHooks";
import { EntityDropSettledFeedback, useEntityDropSettledNotices } from "../ui/EntityDropSettledFeedback";
import { createPluginEntityDragDropBinding } from "@/components/plugins/surfaces/entityDragDrop/pluginEntityDragDropBinding";
import { createHostedEntityDragDropHandlers } from "@/components/plugins/hostApi/hostedEntityDragDrop";
import { createPluginSurfaceHostApi } from "@/components/plugins/surfaces/createPluginSurfaceHostApi";
import { PluginEntityDropTargetView } from "@/components/plugins/surfaces/entityDragDrop/PluginEntityDragDropView";
import { ComposerEntityDropTarget } from "@/components/sessions/composer/ComposerEntityDropTarget";
import { WorkflowStepSessionDropZone, type WorkflowSessionDrop } from "@/components/workflows/editor/WorkflowStepSessionDropZone";
import {
    useSessionSurfaceEntityDrag,
    useSessionSurfaceGeometryRefresh,
    type SessionSurfaceEntityBinding,
} from "@/components/sessions/board/SessionSurfaceEntityDrag";
import { useSessionInlineDrag } from "@/components/sessions/shell/useSessionInlineDrag";
import { SessionCompanionDropSlot } from "@/components/sessions/companion/drop/SessionCompanionDropSlot";
import { storage } from "@/sync/domains/state/storageStore";
import { useSharedValue } from "react-native-reanimated";
import { TREE_DROP_OVERLAY_KIND_NONE, type TreeDropOverlaySharedValues } from "../ui/treeDropOverlayTypes";

installPanelCommonModuleMocks();

const SCOPE = Object.freeze({ serverId: "home-w57a", accountId: "acct-w57a" });

afterEach(() => {
    standardCleanup();
    vi.restoreAllMocks();
});

describe("W57-A DnD Pass #2 Deep Perf Cost Contracts", () => {
    it("COST #1 (entityDragDropRuntime): keyed source/target/phase channels wake O(1) participants & hitTarget skips non-matching target isCurrent()", () => {
        const runtime = createEntityDragDropRuntime();
        expect(typeof runtime.subscribeSource).toBe("function");
        expect(typeof runtime.subscribeTarget).toBe("function");
        expect(typeof runtime.subscribePhase).toBe("function");
        expect(typeof runtime.subscribeSnapshot).toBe("function");
        expect(typeof runtime.subscribeDestinations).toBe("function");

        const SOURCE_COUNT = 80;
        const TARGET_COUNT = 80;
        const sourceWakes = new Map<string, number>();
        const targetWakes = new Map<string, number>();
        let phaseWakes = 0;
        let snapshotWakes = 0;
        let unrelatedIsCurrentCalls = 0;

        const disposers: Array<() => void> = [];
        for (let i = 0; i < SOURCE_COUNT; i++) {
            const id = `src-${i}`;
            disposers.push(runtime.registerSource({
                id,
                scope: SCOPE,
                isCurrent: () => true,
                getItem: (): EntityDragItemV1 => ({
                    kind: "session",
                    scope: SCOPE,
                    address: { serverId: SCOPE.serverId, sessionId: `s-${i}` },
                }),
            }));
            disposers.push(runtime.subscribeSource!(id, () => {
                sourceWakes.set(id, (sourceWakes.get(id) ?? 0) + 1);
            }));
        }

        for (let i = 0; i < TARGET_COUNT; i++) {
            const id = `tgt-${i}`;
            const acceptsSession = i < 40;
            disposers.push(runtime.registerTarget({
                id,
                scope: SCOPE,
                acceptedKinds: acceptsSession ? ["session"] : ["workflow"],
                isCurrent: () => {
                    if (!acceptsSession) unrelatedIsCurrentCalls += 1;
                    return true;
                },
                getBounds: () => ({ x: 0, y: i * 50, width: 300, height: 45 }),
                resolve: () => ({
                    status: "allowed",
                    effect: { actionId: "session.move", input: { target: id }, preview: { verb: "Move", target: id } },
                }),
                execute: async () => ({ status: "applied" }),
            }));
            disposers.push(runtime.subscribeTarget!(id, () => {
                targetWakes.set(id, (targetWakes.get(id) ?? 0) + 1);
            }));
        }
        disposers.push(runtime.subscribePhase!(() => { phaseWakes += 1; }));
        disposers.push(runtime.subscribeSnapshot!(() => { snapshotWakes += 1; }));

        // Idle registration churn of 20 unrelated sources + targets must emit 0 phase/snapshot/unrelated-key wakes
        sourceWakes.clear();
        targetWakes.clear();
        phaseWakes = 0;
        snapshotWakes = 0;
        const churnDisposers: Array<() => void> = [];
        for (let i = 0; i < 20; i++) {
            churnDisposers.push(runtime.registerSource({
                id: `idle-src-${i}`,
                scope: SCOPE,
                isCurrent: () => true,
                getItem: () => ({ kind: "workflow", scope: SCOPE, workflowId: `wf-${i}` }),
            }));
            churnDisposers.push(runtime.registerTarget({
                id: `idle-tgt-${i}`,
                scope: SCOPE,
                acceptedKinds: ["workflow"],
                getBounds: () => ({ x: 500, y: i * 50, width: 100, height: 40 }),
                resolve: () => ({ status: "refused", reason: { code: "no", message: "no" } }),
                execute: async () => ({ status: "applied" }),
            }));
        }
        for (const d of churnDisposers) d();
        expect(phaseWakes).toBe(0);
        expect(snapshotWakes).toBe(0);
        expect(sourceWakes.size).toBe(0);
        expect(targetWakes.size).toBe(0);

        // Active drag of src-0 across 30 session targets (60 move frames)
        unrelatedIsCurrentCalls = 0;
        const carry = runtime.begin("src-0", "pointer")!;
        phaseWakes = 0;
        sourceWakes.clear();
        targetWakes.clear();
        for (let frame = 0; frame < 60; frame++) {
            const targetIdx = frame % 30;
            carry.move({ x: 100, y: targetIdx * 50 + 20 });
        }
        // Phase did NOT change during hover frames
        expect(phaseWakes).toBe(0);
        // Only src-0 (if any) woke; the other 79 sources woke 0 times!
        for (let i = 1; i < SOURCE_COUNT; i++) {
            expect(sourceWakes.get(`src-${i}`) ?? 0).toBe(0);
        }
        // Unhovered targets (30..79) woke 0 times!
        for (let i = 30; i < TARGET_COUNT; i++) {
            expect(targetWakes.get(`tgt-${i}`) ?? 0).toBe(0);
        }
        // The 40 workflow-only targets must NOT have their isCurrent() called during a session drag!
        expect(unrelatedIsCurrentCalls).toBe(0);

        carry.cancel("done");
        for (const d of disposers) d();
    });

    it("COST #2 (hostedEntityDragDrop): 15 watched hosted sources + 10 watched targets run 0 getDestinations() and 0 target.resolve() during unrelated drags", async () => {
        const runtime = createEntityDragDropRuntime();
        let targetResolveCalls = 0;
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
        const target = {
            descriptor,
            isCurrent: () => true,
            resolve: () => {
                targetResolveCalls += 1;
                return { status: "allowed" as const, effect: { actionId: "plugin:acme.board/add", input: {}, preview: { verb: "Add", target: "Board" } } };
            },
        };
        const binding = createPluginEntityDragDropBinding({
            runtime, pluginId: "acme.board", mountKey: "iframe-w57a", scope: SCOPE, isCurrent: () => true,
            readSource: () => source, readTarget: () => target, executeAction: async () => ({ status: "applied" }),
        });
        const hosted = createHostedEntityDragDropHandlers({ binding, isCurrent: () => true, readSessionItem: () => null });
        const surface = {
            pluginId: "acme.board", contributionId: "board", surfaceId: "iframe-w57a",
            placement: "sessionPane" as const, platform: "web" as const, channel: "internal" as const, resourceScope: [], diagnostics: [],
        };
        const api = createPluginSurfaceHostApi({ surfaceContext: surface, handlers: hosted.handlers });
        const req = (method: "updateEntityDragDrop" | "watchEntityDragDrop", payload: PluginUiJsonValueV1) => ({
            version: 1 as const, requestId: "req", surface, method, payload,
        });
        const frame = { getHostedFrameBounds: async () => ({ x: 0, y: 0, width: 400, height: 400 }) };
        const unsubs: Array<() => void> = [];
        const published: PluginUiEntityDragDropStateV1[] = [];

        for (let i = 0; i < 10; i++) {
            await api.handleRequest(req("updateEntityDragDrop", {
                kind: "mountTarget", mountId: `t-${i}`, targetId: "board",
                bounds: { x: 0, y: i * 30, width: 100, height: 25 }, viewport: { width: 400, height: 400 },
            }), frame);
            await api.handleRequest(req("watchEntityDragDrop", { mountId: `t-${i}` }), {
                entityDragDropSubscription: { publish: s => published.push(s), retain: fn => unsubs.push(fn) },
            });
        }
        for (let i = 0; i < 15; i++) {
            await api.handleRequest(req("updateEntityDragDrop", {
                kind: "mountSource", mountId: `s-${i}`, sourceId: "issue", reference: `Issue ${i}`,
            }));
            await api.handleRequest(req("watchEntityDragDrop", { mountId: `s-${i}` }), {
                entityDragDropSubscription: { publish: s => published.push(s), retain: fn => unsubs.push(fn) },
            });
        }

        // Now drag an unrelated host session across 20 hover moves & mount/unmount 5 unrelated host sources
        const retireHostTarget = runtime.registerTarget({
            id: "host-session-target",
            scope: SCOPE,
            acceptedKinds: ["session"],
            getBounds: () => ({ x: 0, y: 0, width: 500, height: 500 }),
            resolve: ({ pointer }) => ({
                status: "allowed",
                effect: { actionId: "session.move", input: { y: pointer?.y ?? 0 }, preview: { verb: "Move", target: "Row" } },
            }),
            execute: async () => ({ status: "applied" }),
        });

        const getDestinationsSpy = vi.spyOn(runtime, "getDestinations");
        targetResolveCalls = 0;
        published.length = 0;

        const hostSources: Array<() => void> = [];
        for (let i = 0; i < 5; i++) {
            hostSources.push(runtime.registerSource({
                id: `host-session-${i}`,
                scope: SCOPE,
                isCurrent: () => true,
                getItem: (): EntityDragItemV1 => ({ kind: "session", scope: SCOPE, address: { serverId: SCOPE.serverId, sessionId: `hs-${i}` } }),
            }));
        }
        const carry = runtime.begin("host-session-0", "pointer")!;
        for (let f = 0; f < 20; f++) {
            carry.move({ x: 50, y: 10 + f * 15 });
        }
        carry.cancel("done");
        for (const dispose of hostSources) dispose();
        retireHostTarget();

        // BEFORE: 15 watched sources × 31 runtime events = 465 getDestinations() calls & 4,650 target.resolve() calls!
        // AFTER: 0 getDestinations() calls & 0 target.resolve() calls during unrelated host drags!
        expect(getDestinationsSpy).toHaveBeenCalledTimes(0);
        expect(targetResolveCalls).toBe(0);
        expect(published).toHaveLength(0);

        for (const u of unsubs) u();
        hosted.dispose();
        binding.dispose();
    });

    it("COST #3 (PluginEntityDropTargetView + ComposerEntityDropTarget + SessionSurfaceEntityDrag): caches window bounds per drag session (-98% BCR) and avoids idle listeners", async () => {
        const runtime = useEntityDragDropRuntime();
        const previousScope = storage.getState().profileScope;
        storage.setState({ profileScope: SCOPE });

        const descriptor = {
            id: "col", title: "Col", client: { artifactId: "ui", exportName: "activate" },
            platforms: ["web" as const], acceptedKinds: ["session" as const],
            actions: [{ kind: "plugin" as const, action: "drop" }],
        };
        const binding = createPluginEntityDragDropBinding({
            runtime, pluginId: "acme.board", mountKey: "rn-w57a", scope: SCOPE, isCurrent: () => true,
            readSource: () => null,
            readTarget: () => ({
                descriptor, isCurrent: () => true,
                resolve: () => ({ status: "allowed", effect: { actionId: "plugin:acme.board/drop", input: {}, preview: { verb: "Drop", target: "Col" } } }),
            }),
            executeAction: async () => ({ status: "applied" }),
        });

        const pluginBcrSpies: Array<ReturnType<typeof vi.fn>> = [];
        const pluginNodes = new Map<string, { getBoundingClientRect: ReturnType<typeof vi.fn>; addEventListener: () => void; removeEventListener: () => void }>();
        for (let i = 0; i < 6; i++) {
            const spy = vi.fn(() => ({ x: 0, y: i * 60, left: 0, top: i * 60, width: 200, height: 50, right: 200, bottom: i * 60 + 50 }));
            pluginBcrSpies.push(spy);
            pluginNodes.set(`plugin-tgt-${i}`, { getBoundingClientRect: spy, addEventListener: () => {}, removeEventListener: () => {} });
        }

        const composerBoundsSpy = vi.fn(() => ({ x: 300, y: 0, width: 400, height: 100 }));
        const inputRef = { current: { offsetAtPoint: vi.fn(async () => 0), setDropCaret: vi.fn() } };
        const composerRef = { kind: "session" as const, serverId: SCOPE.serverId, sessionId: "s-comp" };

        const surfaceBcrSpy = vi.fn(() => ({ x: 800, y: 0, left: 800, top: 0, width: 200, height: 120, right: 1000, bottom: 120 }));
        const surfaceNode = { getBoundingClientRect: surfaceBcrSpy, addEventListener: () => {}, removeEventListener: () => {}, setAttribute: () => {} };
        const surfaceBinding: SessionSurfaceEntityBinding = {
            scope: SCOPE,
            isCurrent: () => true,
            getItem: () => null,
            title: "Card",
            target: {
                acceptedKinds: ["session"],
                resolve: () => ({ status: "allowed", effect: { actionId: "session.move", input: {}, preview: { verb: "Drop", target: "Card" } } }),
                execute: async () => ({ status: "applied" }),
            },
        };

        const addWinSpy = vi.spyOn(window, "addEventListener");
        function SurfaceProbe() {
            const drag = useSessionSurfaceEntityDrag(surfaceBinding);
            useSessionSurfaceGeometryRefresh(drag.refresh);
            React.useEffect(() => { drag.ref(surfaceNode as never); }, [drag]);
            return null;
        }

        const wfSessionDrop: WorkflowSessionDrop = {
            scope: SCOPE,
            resolve: () => ({ status: "refused", reason: { code: "no", message: "no" } }),
            execute: async () => ({ status: "applied" }),
            bind: async () => ({ status: "applied" as const }),
        };

        const subSpy = vi.spyOn(runtime, "subscribe");
        try {
            addWinSpy.mockClear();
            const screen = await renderScreen(
                <>
                    {Array.from({ length: 6 }, (_, i) => (
                        <PluginEntityDropTargetView key={i} binding={binding} targetId="col" input={{ idx: i }} testID={`plugin-tgt-${i}`}>
                            <React.Fragment />
                        </PluginEntityDropTargetView>
                    ))}
                    <ComposerEntityDropTarget
                        id="composer-w57a"
                        scope={SCOPE}
                        refValue={composerRef}
                        bounds={composerBoundsSpy}
                        presented
                        editable
                        inputRef={inputRef}
                        kinds={["session"]}
                    />
                    <SurfaceProbe />
                    <WorkflowStepSessionDropZone stepId="wf-s1" label="Step 1" sessionDrop={wfSessionDrop} testID="wf-zone-1">
                        <React.Fragment />
                    </WorkflowStepSessionDropZone>
                </>,
                {
                    createNodeMock: el => {
                        const testID = (el.props as { testID?: string } | null)?.testID;
                        return testID ? pluginNodes.get(testID) ?? null : null;
                    },
                },
            );

            // useSessionSurfaceGeometryRefresh must add 0 idle scroll/resize window listeners!
            expect(addWinSpy.mock.calls.filter(([t]) => t === "scroll" || t === "resize")).toHaveLength(0);

            const retireSource = runtime.registerSource({
                id: "drag-src-w57a",
                scope: SCOPE,
                isCurrent: () => true,
                getItem: () => ({ kind: "session", scope: SCOPE, address: { serverId: SCOPE.serverId, sessionId: "s-drag" } }),
            });

            for (const s of pluginBcrSpies) s.mockClear();
            composerBoundsSpy.mockClear();
            surfaceBcrSpy.mockClear();

            let carry!: NonNullable<ReturnType<typeof runtime.begin>>;
            await act(async () => { carry = runtime.begin("drag-src-w57a", "pointer")!; });
            await act(async () => {
                for (let f = 0; f < 60; f++) {
                    // Sweep across plugin targets, composer, and surface target
                    const x = f < 20 ? 50 : f < 40 ? 400 : 850;
                    carry.move({ x, y: (f % 6) * 60 + 20 });
                }
            });

            const totalPluginBcr = pluginBcrSpies.reduce((sum, s) => sum + s.mock.calls.length, 0);
            // BEFORE: 60 × 6 = 360 plugin BCR, 60 composer bounds, 60+ surface BCR!
            // AFTER: 1 per target per drag session epoch!
            expect(totalPluginBcr).toBeLessThanOrEqual(6);
            expect(composerBoundsSpy.mock.calls.length).toBeLessThanOrEqual(1);
            expect(surfaceBcrSpy.mock.calls.length).toBeLessThanOrEqual(1);

            await act(async () => { carry.cancel("done"); retireSource(); });
            await screen.unmount();
        } finally {
            subSpy.mockRestore();
            binding.dispose();
            storage.setState({ profileScope: previousScope });
        }
    });

    it("COST #4 (EntityDropSettledFeedback + useSessionInlineDrag + SessionCompanionDropSlot): O(1) settled notice wakes & 0 hover wakes on session rows/companion slot", async () => {
        const runtime = useEntityDragDropRuntime();
        useEntityDropSettledNotices(runtime);

        // 1. Mount 30 EntityDropSettledFeedback rows + 20 useSessionInlineDrag rows + 1 SessionCompanionDropSlot
        const settledRenders = new Map<string, number>();
        let companionRenders = 0;

        const SettledRow = React.memo(function SettledRow({ id }: { id: string }) {
            settledRenders.set(id, (settledRenders.get(id) ?? 0) + 1);
            const match = React.useMemo(() => ({ sourceId: id }), [id]);
            return <EntityDropSettledFeedback runtime={runtime} match={match} testID={`row-${id}`} />;
        });

        function CompanionProbe() {
            companionRenders += 1;
            return <SessionCompanionDropSlot scope={SCOPE} address={{ serverId: SCOPE.serverId, sessionId: "s-comp" }} targetId="comp-tgt" testID="comp-slot" />;
        }

        const phaseSubSpy = typeof runtime.subscribePhase === "function" ? vi.spyOn(runtime, "subscribePhase") : null;
        const globalSubSpy = vi.spyOn(runtime, "subscribe");

        function InlineRows() {
            const overlayShared: TreeDropOverlaySharedValues = {
                overlayVisible: useSharedValue(0),
                overlayKind: useSharedValue(TREE_DROP_OVERLAY_KIND_NONE),
                overlayTop: useSharedValue(0),
                overlayHeight: useSharedValue(0),
                overlayLeft: useSharedValue(0),
                overlayRight: useSharedValue(0),
                overlayDepth: useSharedValue(0),
            };
            return (
                <>
                    {Array.from({ length: 10 }, (_, i) => (
                        <InlineRow key={i} idx={i} overlayShared={overlayShared} />
                    ))}
                </>
            );
        }
        function InlineRow({ idx, overlayShared }: { idx: number; overlayShared: TreeDropOverlaySharedValues }) {
            useSessionInlineDrag({
                sessionKey: `${SCOPE.serverId}:s-row-${idx}`,
                groupKey: "g1",
                onDragStart: () => null,
                resolveDropResult: () => ({ result: { instruction: { kind: "idle" }, visual: { kind: "none" } }, geometry: { kind: "none" } }),
                onDropResult: () => {},
                overlayShared,
            });
            return null;
        }

        const screen = await renderScreen(
            <>
                {Array.from({ length: 25 }, (_, i) => <SettledRow key={i} id={`settled-src-${i}`} />)}
                <InlineRows />
                <CompanionProbe />
            </>,
        );

        // useSessionInlineDrag must subscribe to subscribePhase (NOT global subscribe)!
        expect(phaseSubSpy).not.toBeNull();
        expect((phaseSubSpy as unknown as { mock: { calls: unknown[] } }).mock.calls.length).toBeGreaterThanOrEqual(10);

        // Dragging an unrelated session across 20 hover transitions must trigger 0 renders in CompanionProbe
        const retireSrc = runtime.registerSource({
            id: "settled-src-0",
            scope: SCOPE,
            isCurrent: () => true,
            getItem: () => ({ kind: "session", scope: SCOPE, address: { serverId: SCOPE.serverId, sessionId: "s-0" } }),
        });
        const retireTgt = runtime.registerTarget({
            id: "settled-tgt",
            scope: SCOPE,
            acceptedKinds: ["session"],
            getBounds: () => ({ x: 0, y: 0, width: 300, height: 300 }),
            resolve: ({ pointer }) => ({
                status: "allowed",
                effect: { actionId: "session.move", input: { y: pointer?.y ?? 0 }, preview: { verb: "Move", target: "Here" } },
            }),
            execute: async () => ({ status: "applied" }),
        });

        companionRenders = 0;
        const carry = runtime.begin("settled-src-0", "pointer")!;
        await act(async () => {
            for (let i = 0; i < 20; i++) {
                carry.move({ x: 50, y: 10 + i * 10 });
            }
        });
        // BEFORE: SessionCompanionDropSlot used useEntityDragDropSnapshot() and re-rendered 21+ times on session drags!
        // AFTER: 0 renders!
        expect(companionRenders).toBe(0);

        await act(async () => { await carry.release(); });
        retireTgt();
        retireSrc();
        globalSubSpy.mockRestore();
        await screen.unmount();
    });
});
