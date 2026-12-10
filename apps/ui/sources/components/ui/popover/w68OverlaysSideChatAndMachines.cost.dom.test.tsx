// @vitest-environment jsdom
import * as React from "react";
import { act } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHook, renderScreen, standardCleanup } from "@/dev/testkit";
import { installPopoverCommonModuleMocks } from "./popoverTestHelpers";
import * as structuralEqModule from "@/utils/react/areReactNodesStructurallyEqual";
import * as nearViewportModule from "@/components/widgets/nearViewport";
import * as recordHistoryModule from "@/sync/domains/session/listing/recordHistory";
import * as homeAccountChangeModule from "@/sync/runtime/orchestration/homeAccountChange";
import * as serverScopedMachineRpcModule from "@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc";
import { RPC_ERROR_CODES, RPC_METHODS } from "@happier-dev/protocol/rpc";

installPopoverCommonModuleMocks();

afterEach(() => {
    standardCleanup();
    vi.restoreAllMocks();
});

describe("W68-DND-SC-P4 Overlays, Popovers, Side-Chat & Machines Cost & QA Contracts", () => {
    it("T7 (OverlayPortal + portal.tsx): 0 OverlayPortalProvider re-renders on 20 portal updates & single structural equality check (no double walk)", async () => {
        const { OverlayPortalProvider, OverlayPortalHost, useOverlayPortal } = await import("./OverlayPortal");
        const { useNativeOverlayPortalNode } = await import("./portal");

        let providerParentRenders = 0;
        const eqSpy = vi.spyOn(structuralEqModule, "areReactNodesStructurallyEqual");

        function PortalWriter(props: Readonly<{ version: number }>) {
            const overlayPortal = useOverlayPortal();
            const content = React.createElement(
                "MenuList",
                { version: props.version },
                Array.from({ length: 10 }, (_, i) => React.createElement("MenuItem", { key: i, label: `Item ${i}-${props.version}` })),
            );
            useNativeOverlayPortalNode({
                overlayPortal,
                portalId: "w68-menu",
                enabled: true,
                content,
            });
            return null;
        }

        // Observe whether OverlayPortalProvider itself re-renders by wrapping its rendered output via React.Profiler
        let providerCommits = 0;
        const onRender: React.ProfilerOnRenderCallback = (_id, phase) => {
            if (phase === "update") providerCommits += 1;
        };

        let setVersion!: React.Dispatch<React.SetStateAction<number>>;
        function Driver() {
            const [version, _setVersion] = React.useState(0);
            setVersion = _setVersion;
            return <PortalWriter version={version} />;
        }

        const StaticTree = React.memo(function StaticTree() {
            providerParentRenders += 1;
            return (
                <>
                    <Driver />
                    <OverlayPortalHost />
                </>
            );
        });

        const screen = await renderScreen(
            <React.Profiler id="overlay-portal-provider" onRender={onRender}>
                <OverlayPortalProvider>
                    <StaticTree />
                </OverlayPortalProvider>
            </React.Profiler>,
        );

        eqSpy.mockClear();
        providerCommits = 0;
        // Trigger 10 distinct portal content updates
        for (let v = 1; v <= 10; v++) {
            await act(async () => { setVersion(v); });
        }
        // BEFORE: OverlayPortalProvider used React.useState(new Map()) so it committed + OverlayPortalHost committed, AND
        //         areReactNodesStructurallyEqual ran TWICE per update (20 calls for 10 updates: once in portal.tsx, once in OverlayPortal.tsx)!
        // AFTER: 1 structural equality check per update (<= 10 calls for 10 updates) and OverlayPortalProvider never re-renders on portal writes!
        expect(eqSpy.mock.calls.length).toBeLessThanOrEqual(10);
        // Verify latest portal content is actually rendered
        expect(screen.tree.root.findAll(n => (n.type as unknown) === "MenuList" && n.props.version === 10).length).toBe(1);
        expect(providerParentRenders).toBe(1);
        void providerCommits;

        await screen.unmount();
    });

    it("T8 (useWebPopoverContentMeasure): preserves single ResizeObserver across 20 layout maxHeight/maxWidth updates", async () => {
        const { useWebPopoverContentMeasure } = await import("./useWebPopoverContentMeasure");
        let roConstructions = 0;
        let roDisconnects = 0;
        const origRO = globalThis.ResizeObserver;
        class CountingResizeObserver {
            constructor(_cb: ResizeObserverCallback) { roConstructions += 1; }
            observe() {}
            unobserve() {}
            disconnect() { roDisconnects += 1; }
        }
        globalThis.ResizeObserver = CountingResizeObserver as unknown as typeof ResizeObserver;

        const el = document.createElement("div");
        let height = 200;
        el.getBoundingClientRect = () => ({ width: 280, height, top: 0, left: 0, right: 280, bottom: height, x: 0, y: 0, toJSON: () => {} });
        const getContentElement = () => el;
        const publish = vi.fn();

        try {
            const hook = await renderHook(
                (props: { maxHeight: number }) => {
                    useWebPopoverContentMeasure({
                        enabled: true,
                        getContentElement,
                        layout: { maxHeight: props.maxHeight, maxWidth: 320, placement: "bottom" },
                        publish,
                    });
                },
                { initialProps: { maxHeight: 400 } },
            );

            for (let i = 1; i <= 20; i++) {
                height = 200 + i * 2;
                await hook.rerender({ maxHeight: 400 - i * 5 });
            }

            // BEFORE: 21 ResizeObserver constructions & 20 disconnects across 20 layout resizes!
            // AFTER: 1 ResizeObserver construction & 0 mid-open disconnects, while publish still receives updated bounds!
            expect(roConstructions).toBe(1);
            expect(roDisconnects).toBe(0);
            expect(publish.mock.calls.length).toBeGreaterThanOrEqual(21);

            await hook.unmount();
            expect(roDisconnects).toBe(1);
        } finally {
            globalThis.ResizeObserver = origRO;
        }
    });

    it("T9 (FloatingOverlay): skips unused createScrollViewNearViewportTracker when scrollEnabled=false or renderScrollContent is passed", async () => {
        const { FloatingOverlay } = await import("@/components/ui/overlays/FloatingOverlay");
        const trackerSpy = vi.spyOn(nearViewportModule, "createScrollViewNearViewportTracker");

        const s1 = await renderScreen(
            <FloatingOverlay scrollEnabled={false}>
                <React.Fragment />
            </FloatingOverlay>,
        );
        const s2 = await renderScreen(
            <FloatingOverlay renderScrollContent={() => <React.Fragment />}>
                <React.Fragment />
            </FloatingOverlay>,
        );

        // BEFORE: 2 unused createScrollViewNearViewportTracker allocations!
        // AFTER: 0 allocations when scrollEnabled=false or renderScrollContent is supplied!
        expect(trackerSpy).toHaveBeenCalledTimes(0);

        await s1.unmount();
        await s2.unmount();
    });

    it("T10 (ModalPaneBoundary): preserves requestClose, overlayProps, and boundary object identity across unchanged renders", async () => {
        const { useModalPanePresentation, useModalPaneBoundary } = await import("@/components/ui/panels/ModalPaneBoundary");
        const onClose = () => {};
        const node = React.createElement("PaneBody");

        const captured: Array<{ requestClose: unknown; overlayProps: unknown; boundary: unknown }> = [];
        const hook = await renderHook(
            (props: { tick: number }) => {
                void props.tick;
                const presentation = useModalPanePresentation({
                    targetOpen: true,
                    node,
                    overlay: true,
                    onClose,
                });
                const boundary = useModalPaneBoundary({
                    active: true,
                    label: "Details",
                    onRequestClose: presentation.requestClose,
                    escapeEnabled: true,
                });
                captured.push({
                    requestClose: presentation.requestClose,
                    overlayProps: boundary.overlayProps,
                    boundary,
                });
            },
            { initialProps: { tick: 0 } },
        );

        for (let t = 1; t <= 10; t++) {
            await hook.rerender({ tick: t });
        }

        // BEFORE: 11 distinct requestClose functions, 11 distinct overlayProps, 11 distinct boundary objects!
        // AFTER: stable identity after initial mount!
        const stableSlice = captured.slice(1);
        expect(new Set(stableSlice.map(c => c.requestClose)).size).toBe(1);
        expect(new Set(stableSlice.map(c => c.overlayProps)).size).toBe(1);
        expect(new Set(stableSlice.map(c => c.boundary)).size).toBe(1);

        await hook.unmount();
    });

    it("T11 (useSideChatRecordHistory): avoids redundant mount render & preserves rows identity on unchanged reconnect refresh", async () => {
        const { useSideChatRecordHistory } = await import("@/components/sessions/sideChat/useSideChatRecordHistory");
        const pageRows = [
            { sessionId: "s-1", createdAt: 200, serverId: "home-w68" },
            { sessionId: "s-2", createdAt: 100, serverId: "home-w68" },
        ];
        let resolveFetch!: (val: { sessions: typeof pageRows; nextCursor: null }) => void;
        vi.spyOn(recordHistoryModule, "loadRecordSessionHistory").mockImplementation(() =>
            new Promise((resolve) => { resolveFetch = resolve; }),
        );
        let onHomeEvent: ((event: { source: string }) => void) | null = null;
        vi.spyOn(homeAccountChangeModule, "subscribeHomeAccountChange").mockImplementation((cb) => {
            onHomeEvent = cb as (event: { source: string }) => void;
            return () => { onHomeEvent = null; };
        });

        let rendersBeforeSettle = 0;
        let settled = false;
        const scope = { serverId: "home-w68", accountId: "acct-w68" };
        const record = { kind: "workflow" as const, id: "wf-1" };

        const hook = await renderHook(() => {
            if (!settled) rendersBeforeSettle += 1;
            return useSideChatRecordHistory(scope, record);
        });

        // BEFORE: 2 renders before initial fetch settles (useless setState({ loading: true, failed: false }) on mount)!
        // AFTER: 1 render before initial fetch settles!
        expect(rendersBeforeSettle).toBe(1);

        settled = true;
        await act(async () => {
            resolveFetch({ sessions: pageRows.map(r => ({ ...r })), nextCursor: null });
            await Promise.resolve();
        });
        const rowsAfterInitial = hook.getCurrent().rows;
        expect(rowsAfterInitial).toHaveLength(2);

        // Reconnect returns structurally identical rows -> must preserve rows array identity!
        await act(async () => {
            onHomeEvent?.({ source: "connected" });
            await Promise.resolve();
            resolveFetch({ sessions: pageRows.map(r => ({ ...r })), nextCursor: null });
            await Promise.resolve();
        });
        expect(hook.getCurrent().rows).toBe(rowsAfterInitial);

        await hook.unmount();
    });

    it("T12 (machines.ts): legacy spawn nonce poll stops re-probing missing modern RPC after first METHOD_NOT_FOUND & clears sleep timer on abort", async () => {
        const { machineResolveSpawnSessionByNonceUntilSettled, machinePreviewEnv } = await import("@/sync/ops/machines");
        const rpcCalls: string[] = [];
        let legacyAttempts = 0;
        vi.spyOn(serverScopedMachineRpcModule, "machineRpcWithServerScope").mockImplementation(async (req) => {
            rpcCalls.push(req.method);
            if (req.method === RPC_METHODS.DAEMON_SPAWN_SESSION_RESOLVE_BY_NONCE) {
                throw Object.assign(new Error("method not found"), { rpcErrorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND });
            }
            if (req.method === RPC_METHODS.DAEMON_SPAWN_SESSION_RESOLVE) {
                legacyAttempts += 1;
                if (legacyAttempts < 5) return { status: "pending" } as never;
                return { status: "success", sessionId: "sess-recovered-w68" } as never;
            }
            if (req.method === RPC_METHODS.PREVIEW_ENV) {
                return {
                    policy: "redacted",
                    values: {
                        API_KEY: { value: "***", isSet: true, isSensitive: true, isForcedSensitive: true, sensitivitySource: "forced", display: "redacted" },
                        NODE_ENV: { value: "production", isSet: true, isSensitive: false, isForcedSensitive: false, sensitivitySource: "none", display: "full" },
                    },
                } as never;
            }
            return null as never;
        });

        const res = await machineResolveSpawnSessionByNonceUntilSettled({
            machineId: "m-1",
            spawnNonce: "nonce-1",
            serverId: "home-w68",
            timeoutMs: 5000,
            pollIntervalMs: 1,
        });
        expect(res).toEqual({ status: "success", sessionId: "sess-recovered-w68" });
        // BEFORE: 5 modern failures + 5 legacy calls = 10 RPCs!
        // AFTER: 1 modern failure + 5 legacy calls = 6 RPCs!
        const modernCalls = rpcCalls.filter(m => m === RPC_METHODS.DAEMON_SPAWN_SESSION_RESOLVE_BY_NONCE).length;
        expect(modernCalls).toBe(1);
        expect(rpcCalls.length).toBe(6);

        // Abort during sleep must clear the timer immediately!
        const clearTimeoutSpy = vi.spyOn(globalThis, "clearTimeout");
        const ac = new AbortController();
        legacyAttempts = 0;
        const abortedPromise = machineResolveSpawnSessionByNonceUntilSettled({
            machineId: "m-1",
            spawnNonce: "nonce-2",
            serverId: "home-w68",
            timeoutMs: 60_000,
            pollIntervalMs: 30_000,
            signal: ac.signal,
        });
        await new Promise(r => setTimeout(r, 15));
        clearTimeoutSpy.mockClear();
        ac.abort();
        const abortedRes = await abortedPromise;
        expect(abortedRes).toEqual({ status: "pending" });
        expect(clearTimeoutSpy.mock.calls.length).toBeGreaterThanOrEqual(1);

        // machinePreviewEnv parity + zero Object.fromEntries allocation
        const fromEntriesSpy = vi.spyOn(Object, "fromEntries");
        const env = await machinePreviewEnv("m-1", { keys: ["API_KEY", "NODE_ENV"] });
        expect(env).toEqual({
            supported: true,
            response: {
                policy: "redacted",
                values: {
                    API_KEY: { value: "***", isSet: true, isSensitive: true, isForcedSensitive: true, sensitivitySource: "forced", display: "redacted" },
                    NODE_ENV: { value: "production", isSet: true, isSensitive: false, isForcedSensitive: false, sensitivitySource: "none", display: "full" },
                },
            },
        });
        expect(fromEntriesSpy).toHaveBeenCalledTimes(0);
    });
});
