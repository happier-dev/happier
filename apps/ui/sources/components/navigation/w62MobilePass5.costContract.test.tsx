import * as React from "react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook, renderScreen, standardCleanup } from "@/dev/testkit";

const counters = vi.hoisted(() => ({
    keyboardAddCount: 0,
    keyboardListeners: new Map<string, Set<() => void>>(),
    panCreations: 0,
    animatedStyleCalls: 0,
    animatedReactionCalls: 0,
    frameCallbackCalls: 0,
    deviceTypeCalls: 0,
    interpolateCalls: 0,
    platformOS: "ios" as "ios" | "android" | "web",
    window: { width: 390, height: 844, scale: 3, fontScale: 1 },
}));

vi.mock("react-native", async () => {
    const { createReactNativeNativeMock } = await import("@/dev/testkit/mocks/reactNative");
    const mock = await createReactNativeNativeMock({ platformOS: "ios" }, {
        View: "View",
        findNodeHandle: () => 42,
        Dimensions: {
            get: () => counters.window,
            addEventListener: () => ({ remove: () => {} }),
        },
        useWindowDimensions: () => counters.window,
        Keyboard: {
            addListener: (event: string, cb: () => void) => {
                counters.keyboardAddCount += 1;
                let set = counters.keyboardListeners.get(event);
                if (!set) {
                    set = new Set();
                    counters.keyboardListeners.set(event, set);
                }
                set.add(cb);
                return {
                    remove: () => {
                        set?.delete(cb);
                    },
                };
            },
            dismiss: () => {},
        },
    });
    const BaseAnimated = (mock as any).Animated;
    const OrigValue = BaseAnimated.Value;
    class InstrumentedAnimatedValue extends OrigValue {
        interpolate(config: any) {
            counters.interpolateCalls += 1;
            return super.interpolate(config);
        }
    }
    return {
        ...mock,
        Platform: {
            get OS() {
                return counters.platformOS;
            },
            select: (opts: Record<string, unknown>) =>
                opts?.[counters.platformOS] ?? opts?.native ?? opts?.default,
        },
        Animated: {
            ...BaseAnimated,
            Value: InstrumentedAnimatedValue,
        },
    };
});

vi.mock("react-native-gesture-handler", () => {
    const makeGesture = (kind: string) => {
        const config: Record<string, unknown> = { kind, enabled: true };
        const handlers: Record<string, (...args: any[]) => any> = {};
        const gesture: any = {
            __config: config,
            __handlers: handlers,
            withTestId(id: string) { config.testId = id; return gesture; },
            enabled(v: boolean) { config.enabled = v; return gesture; },
            hitSlop(v: unknown) { config.hitSlop = v; return gesture; },
            cancelsTouchesInView(v: boolean) { config.cancelsTouchesInView = v; return gesture; },
            activeOffsetX(v: unknown) { config.activeOffsetX = v; return gesture; },
            activeOffsetY(v: unknown) { config.activeOffsetY = v; return gesture; },
            failOffsetX(v: unknown) { config.failOffsetX = v; return gesture; },
            minDuration(v: number) { config.minDuration = v; return gesture; },
            maxDistance(v: number) { config.maxDistance = v; return gesture; },
            onBegin(fn: any) { handlers.onBegin = fn; return gesture; },
            onStart(fn: any) { handlers.onStart = fn; return gesture; },
            onUpdate(fn: any) { handlers.onUpdate = fn; return gesture; },
            onEnd(fn: any) { handlers.onEnd = fn; return gesture; },
            onFinalize(fn: any) { handlers.onFinalize = fn; return gesture; },
        };
        return gesture;
    };
    return {
        Gesture: {
            Pan: () => {
                counters.panCreations += 1;
                return makeGesture("pan");
            },
            LongPress: () => makeGesture("longPress"),
            Simultaneous: (...gestures: unknown[]) => ({ kind: "simultaneous", gestures }),
        },
        GestureDetector: (props: { gesture: unknown; children: React.ReactNode }) =>
            React.createElement("GestureDetector", { gesture: props.gesture }, props.children),
    };
});

vi.mock("react-native-reanimated", async () => {
    const actual = await vi.importActual<any>("react-native-reanimated");
    return {
        ...actual,
        useAnimatedStyle: (fn: any, deps?: any[]) => {
            counters.animatedStyleCalls += 1;
            return actual.useAnimatedStyle(fn, deps);
        },
        useAnimatedReaction: (...args: any[]) => {
            counters.animatedReactionCalls += 1;
            return actual.useAnimatedReaction?.(...args);
        },
        useFrameCallback: (...args: any[]) => {
            counters.frameCallbackCalls += 1;
            return actual.useFrameCallback?.(...args) ?? { setActive: () => {}, isActive: false };
        },
    };
});

vi.mock("@/utils/platform/responsive", async () => {
    const actual = await vi.importActual<any>("@/utils/platform/responsive");
    return {
        ...actual,
        useDeviceType: () => {
            counters.deviceTypeCalls += 1;
            return counters.window.width < 600 ? "phone" : "tablet";
        },
    };
});

vi.mock("expo-router", async () => {
    const { createExpoRouterMock } = await import("@/dev/testkit/mocks/router");
    return createExpoRouterMock().module;
});

import { storage } from "@/sync/domains/state/storageStore";
import { InjectedAuthProvider } from "@/auth/context/AuthContext";
import { buildServerScopedSessionKey } from "@/sync/domains/session/navigation/sessionNavigationOrder";
import {
    publishSessionNavigationCursor,
    resetSessionNavigationCursorForTests,
} from "@/sync/domains/session/navigation/sessionNavigationCursorStore";
import { createSessionFixture } from "@/dev/testkit/fixtures/sessionFixtures";
import { WorkspaceNavigationProvider, type WorkspaceNavigationContextValue } from "@/components/appShell/workspace/WorkspaceNavigationContext";
import { createWorkspaceState, reduceWorkspaceState } from "@/components/appShell/workspace/workspaceState";
import { resolveCompactAppDestinations, resolveDestinationRefFromHref } from "@/components/appShell/destinations/compactAppDestinationCatalog";

const initialStorageState = storage.getState();

beforeEach(() => {
    counters.keyboardAddCount = 0;
    counters.keyboardListeners.clear();
    counters.panCreations = 0;
    counters.animatedStyleCalls = 0;
    counters.animatedReactionCalls = 0;
    counters.frameCallbackCalls = 0;
    counters.deviceTypeCalls = 0;
    counters.interpolateCalls = 0;
    counters.platformOS = "ios";
    counters.window = { width: 390, height: 844, scale: 3, fontScale: 1 };
    resetSessionNavigationCursorForTests();
    storage.setState(initialStorageState, true);
});

afterEach(async () => {
    await standardCleanup();
    vi.restoreAllMocks();
    resetSessionNavigationCursorForTests();
    storage.setState(initialStorageState, true);
});

describe("W62-MOBILE-P5 Mobile Native & React Native/Hermes Cost Contracts", () => {
    it("Contract 1: useSessionSwitcher holds 0 idle store/cursor/workspace/settings subscriptions while closed and reads fresh data on prepare()", async () => {
        const { useSessionSwitcher } = await import("./mobile/chrome/lateralSwipe/useSessionSwitcher");

        const catalog = resolveCompactAppDestinations({
            pages: [],
            builtins: { externalSessions: false, inbox: false, workflows: false, friends: false },
        });
        const s1Base = createSessionFixture({ id: "s-1", serverId: "srv-1" });
        const s1 = { ...s1Base, metadata: { ...s1Base.metadata!, summary: { text: "Alpha Session", updatedAt: 1 } } };
        const s2Base = createSessionFixture({ id: "s-2", serverId: "srv-1" });
        const s2 = { ...s2Base, metadata: { ...s2Base.metadata!, summary: { text: "Beta Session", updatedAt: 1 } } };
        storage.setState({ isDataReady: true, profileScope: { serverId: "srv-1", accountId: "acc-1" } as any });
        storage.getState().applySessions([s1, s2]);

        const ref1 = resolveDestinationRefFromHref(catalog, "/session/s-1?serverId=srv-1")!;
        const ref2 = resolveDestinationRefFromHref(catalog, "/session/s-2?serverId=srv-1")!;
        let wsState = createWorkspaceState({ id: "tab-1", target: ref1, pinned: false, preview: false });
        wsState = reduceWorkspaceState(wsState, {
            type: "openTab",
            groupId: wsState.focusedGroupId,
            tab: { id: "tab-2", target: ref2, pinned: false, preview: false },
        });

        const stableOpenHref = () => true;
        const stableNavForTab = () => ({} as any);
        const stableNoop = () => {};
        const stableRegisterBack = () => () => {};
        const makeNavValue = (state: typeof wsState): WorkspaceNavigationContextValue => ({
            active: false,
            state,
            catalog,
            phone: {
                catalog,
                onTab: true,
                openHref: stableOpenHref,
                activateTab: () => {},
                closeTab: () => {},
            },
            readDestinationTitles: () => ({}),
            canGoBack: false,
            canGoForward: false,
            openHref: stableOpenHref,
            activateTab: () => {},
            closeTab: () => {},
            closeTabs: () => {},
            dispatch: () => {},
            navigationForTab: stableNavForTab,
            registerBackStep: stableRegisterBack,
            back: () => {},
            forward: () => {},
        });

        const subscribeSpy = vi.spyOn(storage, "subscribe");
        let renders = 0;
        let switcherApi!: ReturnType<typeof useSessionSwitcher>;
        const Probe = React.memo(function Probe() {
            renders += 1;
            switcherApi = useSessionSwitcher({ sessionId: "s-1", serverId: "srv-1" });
            return null;
        });

        const screen = await renderScreen(
            <InjectedAuthProvider credentials={null}><WorkspaceNavigationProvider value={makeNavValue(wsState)}>
                <Probe />
            </WorkspaceNavigationProvider></InjectedAuthProvider>,
        );

        const rendersAfterMount = renders;
        const broadStoreSubs = subscribeSpy.mock.calls.filter((call) => {
            const opts = call[1] as Record<string, unknown> | undefined;
            return Boolean(opts && (opts.sessions || opts.artifacts || opts.workflowRunsById));
        });
        expect(broadStoreSubs).toHaveLength(0);

        // Fire cursor updates, setting flips, workspace state updates, and session renames while switcher is CLOSED.
        await act(async () => {
            publishSessionNavigationCursor({
                identity: { origin: "session-list", sourceScopeKey: "all", storageKind: "all" },
                capturedAtMs: 1,
                entries: [
                    { index: 0, sessionId: "s-1", serverId: "srv-1", sessionKey: buildServerScopedSessionKey("s-1", "srv-1") },
                    { index: 1, sessionId: "s-2", serverId: "srv-1", sessionKey: buildServerScopedSessionKey("s-2", "srv-1") },
                ],
            });
            storage.setState((prev) => ({
                settings: {
                    ...prev.settings,
                    sessionSwitcherDragUpSource: "list",
                    sessionCockpitSwipeSource: "recent",
                },
            }));
            storage.getState().applySessions([
                { ...s2Base, metadata: { ...s2Base.metadata!, summary: { text: "Beta Renamed Live", updatedAt: 2 } } },
            ]);
        });

        await screen.update(
            <InjectedAuthProvider credentials={null}><WorkspaceNavigationProvider value={makeNavValue({ ...wsState })}>
                <Probe />
            </WorkspaceNavigationProvider></InjectedAuthProvider>,
        );

        // Closed switcher must not re-render for cursor, workspace, settings, or session updates.
        expect(renders - rendersAfterMount).toBe(0);

        // On-demand prepare() still observes the live renamed session, updated source setting, and cursor.
        const prepared = switcherApi.prepare();
        expect(prepared.sources.up).toBe("list");
        expect(prepared.sources.next).toBe("recent");
        expect(prepared.rows.up.some((r) => r.title === "Beta Renamed Live")).toBe(true);
    });

    it("Contract 2: closed SessionSwitcherBand skips open-only hooks/gestures and useSessionSwitcherInputEnabled shares 2 Keyboard listeners across N callers", async () => {
        const { SessionSwitcherBand } = await import("./mobile/chrome/lateralSwipe/SessionSwitcherBand");
        const { useSessionSwitcherInputEnabled } = await import("./mobile/chrome/lateralSwipe/useSessionSwitcherInputEnabled");
        const { SessionCockpitChromeRegistryProvider } = await import("@/components/workspaceCockpit/session/SessionCockpitChromeRegistry");

        storage.setState((prev) => ({
            settings: {
                ...prev.settings,
                sessionCockpitSwipeNavigationEnabled: true,
                sessionSwitcherDragUpEnabled: true,
                sessionSwitcherFlickEnabled: true,
                sessionSwitcherHoldToDockEnabled: true,
            },
        }));

        const bandScreen = await renderScreen(
            <InjectedAuthProvider credentials={null}><SessionCockpitChromeRegistryProvider>
                <SessionSwitcherBand sessionId="s-1" serverId="srv-1">
                    <React.Fragment />
                </SessionSwitcherBand>
            </SessionCockpitChromeRegistryProvider></InjectedAuthProvider>,
        );

        // While closed (panel === null): only 1 Pan (bar swipe), 1 animatedStyle (barStyle), 0 reactions, 0 frame callbacks.
        expect(counters.panCreations).toBe(1);
        expect(counters.animatedStyleCalls).toBe(1);
        expect(counters.animatedReactionCalls).toBe(0);
        expect(counters.frameCallbackCalls).toBe(0);
        await bandScreen.unmount();

        // 3 concurrent phone chrome consumers share ONE ref-counted native keyboard listener pair (2 total, not 6).
        counters.keyboardAddCount = 0;
        counters.keyboardListeners.clear();
        const values = [false, false, false];
        function Consumer({ idx }: { idx: number }) {
            values[idx] = useSessionSwitcherInputEnabled();
            return null;
        }
        const multiScreen = await renderScreen(
            <>
                <Consumer idx={0} />
                <Consumer idx={1} />
                <Consumer idx={2} />
            </>,
        );
        expect(counters.keyboardAddCount).toBe(2);
        expect(values).toEqual([true, true, true]);
        await act(async () => {
            for (const fn of counters.keyboardListeners.get("keyboardWillShow") ?? []) fn();
        });
        expect(values).toEqual([false, false, false]);
        await act(async () => {
            for (const fn of counters.keyboardListeners.get("keyboardWillHide") ?? []) fn();
        });
        expect(values).toEqual([true, true, true]);
        await multiScreen.unmount();
        expect(counters.keyboardListeners.get("keyboardWillShow")?.size ?? 0).toBe(0);
        expect(counters.keyboardListeners.get("keyboardWillHide")?.size ?? 0).toBe(0);
    });

    it("Contract 3: native MultiTextInput keeps stable references prop, imperative handle, and onReferencePress across 20 keystrokes with 0 JSON.stringify", async () => {
        const { MultiTextInput } = await import("@/components/ui/forms/MultiTextInput");
        const { formatInlineReferenceTokenV1 } = await import("@happier-dev/protocol/runtime/input/inlineReferenceTokenV1");

        const ref = React.createRef<import("@/components/ui/forms/MultiTextInput").MultiTextInputHandle>();
        const onChangeText = () => {};
        const stringifySpy = vi.spyOn(JSON, "stringify");

        const screen = await renderScreen(<MultiTextInput ref={ref} value="" onChangeText={onChangeText} />);
        const seenRefArrays = new Set<unknown>();
        const seenHandles = new Set<unknown>();
        const seenRefPress = new Set<unknown>();

        const record = () => {
            const nativeProps = screen.tree.findByType("HappierComposerInput").props;
            seenRefArrays.add(nativeProps.references);
            seenHandles.add(ref.current);
            seenRefPress.add(nativeProps.onComposerReferencePress);
        };

        record();
        for (let i = 1; i <= 20; i += 1) {
            await screen.update(<MultiTextInput ref={ref} value={"hello ".repeat(i)} onChangeText={onChangeText} />);
            record();
        }
        expect(seenRefArrays.size).toBe(1);
        expect(seenHandles.size).toBe(1);
        expect(seenRefPress.size).toBe(1);

        // Now with an attached chip at offset 0 while typing 10 characters after it: 0 JSON.stringify and 1 stable references prop!
        const token = formatInlineReferenceTokenV1({ ref: "file:src/app.ts", label: "app.ts" });
        const chip = { kind: "file" as const, ref: "file:src/app.ts", label: "app.ts", token, start: 0, end: token.length };
        const refs = [chip];
        stringifySpy.mockClear();
        await screen.update(<MultiTextInput ref={ref} value={`${token} a`} references={refs} onChangeText={onChangeText} />);
        const chipRefArrays = new Set<unknown>([screen.tree.findByType("HappierComposerInput").props.references]);
        for (let i = 2; i <= 10; i += 1) {
            await screen.update(<MultiTextInput ref={ref} value={`${token} ${"a".repeat(i)}`} references={refs} onChangeText={onChangeText} />);
            chipRefArrays.add(screen.tree.findByType("HappierComposerInput").props.references);
        }
        expect(stringifySpy).not.toHaveBeenCalled();
        expect(chipRefArrays.size).toBe(1);
    });

    it("Contract 4: overlayMotion memoizes native interpolations (0 on web), BaseModal skips redundant identity interpolation, useModalCardDimensions hits memo cache, and idle ModalProvider skips useDeviceType", async () => {
        const { useOverlayMotionAnimation, resolveOverlayMotionPreset } = await import("@/components/ui/overlays/motion/overlayMotion");
        const { BaseModal } = await import("@/modal/components/BaseModal");
        const { useModalCardDimensions } = await import("@/modal/components/card/useModalCardDimensions");
        const { ModalProvider, useModal } = await import("@/modal/ModalProvider");

        // 4a. useOverlayMotionAnimation on native across 10 re-renders with equal preset values.
        const preset = resolveOverlayMotionPreset({ kind: "modal" });
        const stylesSeen = new Set<unknown>();
        counters.interpolateCalls = 0;
        const motionHook = await renderHook(
            (p: { tick: number }) => {
                const res = useOverlayMotionAnimation({ visible: true, preset: { ...preset } });
                stylesSeen.add(res.style);
                return p.tick;
            },
            { initialProps: { tick: 0 } },
        );
        for (let i = 1; i < 10; i += 1) {
            await motionHook.rerender({ tick: i });
        }
        expect(counters.interpolateCalls).toBeLessThanOrEqual(4);
        expect(stylesSeen.size).toBe(1);
        await motionHook.unmount();

        // 4b. useOverlayMotionAnimation on web with elementRef creates 0 AnimatedInterpolation nodes.
        counters.platformOS = "web";
        counters.interpolateCalls = 0;
        const elRef = { current: null };
        const webMotionHook = await renderHook(() =>
            useOverlayMotionAnimation({ visible: true, preset, elementRef: elRef }),
        );
        expect(counters.interpolateCalls).toBe(0);
        await webMotionHook.unmount();
        counters.platformOS = "ios";

        // 4c. Native BaseModal across 5 re-renders creates 0 extra scrim identity interpolations.
        counters.interpolateCalls = 0;
        const modalScreen = await renderScreen(
            <BaseModal visible={true} placement="center">
                <React.Fragment />
            </BaseModal>,
        );
        const afterFirst = counters.interpolateCalls;
        for (let i = 0; i < 4; i += 1) {
            await modalScreen.update(
                <BaseModal visible={true} placement="center" accessibilityLabel={`label-${i}`}>
                    <React.Fragment />
                </BaseModal>,
            );
        }
        expect(counters.interpolateCalls).toBe(afterFirst);
        await modalScreen.unmount();

        // 4d. useModalCardDimensions retains object identity across 10 inline option literals and updates when size changes.
        const dimResults = new Set<unknown>();
        const dimHook = await renderHook(
            (p: { size: "md" | "lg"; tick: number }) => {
                const dims = useModalCardDimensions({ size: p.size, sheet: false });
                dimResults.add(dims);
                return dims;
            },
            { initialProps: { size: "md" as "md" | "lg", tick: 0 } },
        );
        for (let i = 1; i < 10; i += 1) {
            await dimHook.rerender({ size: "md", tick: i });
        }
        expect(dimResults.size).toBe(1);
        await dimHook.rerender({ size: "lg", tick: 10 });
        expect(dimResults.size).toBe(2);
        await dimHook.unmount();

        // 4e. Idle root ModalProvider (0 open modals) does not call useDeviceType() until a modal opens.
        counters.deviceTypeCalls = 0;
        let modalApi!: ReturnType<typeof useModal>;
        function GrabModal() { modalApi = useModal(); return null; }
        function DummyModal() { return null; }
        const providerScreen = await renderScreen(
            <ModalProvider>
                <GrabModal />
            </ModalProvider>,
        );
        expect(counters.deviceTypeCalls).toBe(0);
        await act(async () => {
            modalApi.showModal({ type: "custom", component: DummyModal });
        });
        expect(counters.deviceTypeCalls).toBeGreaterThan(0);
        await providerScreen.unmount();
    });

    it("Contract 5: useCollectionColumnPreferences avoids JSON.stringify/JSON.parse and ItemRowActions skips closed overflow array filter", async () => {
        const { useCollectionColumnPreferences } = await import("@/components/ui/lists/collection/useCollectionColumnPreferences");
        const { ItemRowActions } = await import("@/components/ui/lists/ItemRowActions");

        const saved = { orderedIds: ["name"], placements: { age: "hidden" as const } };
        storage.setState((prev) => ({
            settings: { ...prev.settings, collectionColumnPreferencesV1: { a: saved } },
        }));

        const stringifySpy = vi.spyOn(JSON, "stringify");
        const parseSpy = vi.spyOn(JSON, "parse");
        const renders = { a: 0, b: 0 };
        let latestB: unknown;
        function Probe({ id }: { id: "a" | "b" }) {
            renders[id] += 1;
            const prefs = useCollectionColumnPreferences(id);
            if (id === "b") latestB = prefs;
            return null;
        }

        const prefScreen = await renderScreen(<><Probe id="a" /><Probe id="b" /></>);
        const mountedA = renders.a;
        stringifySpy.mockClear();
        for (let i = 0; i < 10; i += 1) {
            await act(async () => {
                storage.setState((prev) => ({
                    settings: {
                        ...prev.settings,
                        collectionColumnPreferencesV1: {
                            a: { orderedIds: ["name"], placements: { age: "hidden" } },
                            b: { orderedIds: [`col-${i}`], placements: {} },
                        },
                    },
                }));
            });
        }
        expect(stringifySpy).not.toHaveBeenCalled();
        expect(parseSpy).not.toHaveBeenCalled();
        expect(renders.a - mountedA).toBe(0);
        expect((latestB as any).orderedIds).toEqual(["col-9"]);
        await prefScreen.unmount();

        // ItemRowActions: closed compact row must not invoke Array.prototype.filter for overflowActions.
        const actions = [
            { id: "a1", title: "Action 1", icon: "pencil" as const, onPress: () => {} },
            { id: "a2", title: "Action 2", icon: "trash" as const, onPress: () => {} },
        ];
        const filterSpy = vi.spyOn(actions, "filter");
        const rowScreen = await renderScreen(
            <ItemRowActions title="Row" actions={actions} overflowOnly overflowTriggerTestID="row-overflow" />,
        );
        expect(filterSpy).not.toHaveBeenCalled();
        expect(rowScreen.findHostByTestId("row-overflow")).not.toBeNull();
        await rowScreen.unmount();
    });

    it("Contract 6: HappierSystemTabBarModule.swift guards updateItems on itemsDirty, avoids identifier map arrays, and checks isAccessibilityElement before convert", () => {
        const swift = readFileSync(
            join(process.cwd(), "modules/happier-system-tab-bar/ios/HappierSystemTabBarModule.swift"),
            "utf8",
        );
        expect(swift).toContain("itemsDirty");
        expect(swift).not.toContain("tabs.tabs.map(\\.identifier)");
        expect(swift).toContain("if !view.isAccessibilityElement { continue }");
    });
});
