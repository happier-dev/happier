import * as React from "react";
import { act } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    os: "ios" as "ios" | "android" | "web",
    windowDims: { width: 390, height: 844, scale: 3, fontScale: 1 },
    windowListeners: new Set<() => void>(),
    useWindowDimensionsCalls: 0,
    usePresentationWindowDimensionsCalls: 0,
    useAppShellLocationCalls: 0,
    useWindowFoldMetricsCalls: 0,
    usePaneGeometryCalls: 0,
    showSidebar: false,
    showSidebarListeners: new Set<() => void>(),
    insets: { top: 47, right: 0, bottom: 34, left: 0 },
    insetsListeners: new Set<() => void>(),
    panCreates: 0,
    longPressCreates: 0,
    animatedStyleMissingDeps: 0,
    stackMounts: 0,
    stackUnmounts: 0,
    pageSlotOnLayoutProps: 0,
}));

vi.mock("react-native", async () => {
    const ReactMod = await import("react");
    const { createReactNativeNativeMock } = await import("@/dev/testkit/mocks/reactNative");
    return createReactNativeNativeMock({ platformOS: "ios" }, {
        Platform: {
            get OS() { return state.os; },
            select: (values: Record<string, unknown>) => values[state.os] ?? values.default ?? values.ios,
        },
        Dimensions: {
            get: () => state.windowDims,
            addEventListener: (_event: string, listener: () => void) => {
                state.windowListeners.add(listener);
                return { remove: () => state.windowListeners.delete(listener) };
            },
        },
        useWindowDimensions: () => {
            state.useWindowDimensionsCalls += 1;
            return ReactMod.useSyncExternalStore(
                (listener) => {
                    state.windowListeners.add(listener);
                    return () => { state.windowListeners.delete(listener); };
                },
                () => state.windowDims,
                () => state.windowDims,
            );
        },
    });
});

vi.mock("react-native-gesture-handler", async () => {
    const base = (await import("@/dev/testkit/mocks/gestureHandler")).createGestureHandlerMock();
    return {
        ...base,
        Gesture: {
            ...base.Gesture,
            Pan: () => {
                state.panCreates += 1;
                return base.Gesture.Pan();
            },
            LongPress: () => {
                state.longPressCreates += 1;
                return base.Gesture.LongPress();
            },
        },
    };
});

vi.mock("react-native-reanimated", async () => {
    const actual = await vi.importActual<Record<string, unknown>>("react-native-reanimated");
    const origUseAnimatedStyle = actual.useAnimatedStyle as (fn: () => unknown, deps?: readonly unknown[]) => unknown;
    return {
        ...actual,
        useAnimatedStyle: (fn: () => unknown, deps?: readonly unknown[]) => {
            if (deps === undefined) state.animatedStyleMissingDeps += 1;
            return origUseAnimatedStyle ? origUseAnimatedStyle(fn, deps) : fn();
        },
    };
});

vi.mock("react-native-unistyles", async () => (await import("@/dev/testkit/mocks/unistyles")).createUnistylesMock());
vi.mock("@/text", async () => (await import("@/dev/testkit/mocks/text")).createTextModuleMock());
vi.mock("@/modal", async () => (await import("@/dev/testkit/mocks/modal")).createModalModuleMock().module);
vi.mock("expo-router", async () => {
    const ReactMod = await import("react");
    const router = (await import("@/dev/testkit/mocks/router")).createExpoRouterMock();
    function TrackedStack() {
        ReactMod.useEffect(() => {
            state.stackMounts += 1;
            return () => { state.stackUnmounts += 1; };
        }, []);
        return ReactMod.createElement("TrackedExpoStack", { testID: "w57c-stack" });
    }
    return {
        ...router.module,
        Stack: Object.assign(TrackedStack, { Screen: router.module.Stack.Screen }),
    };
});

vi.mock("@/utils/platform/responsive", async (importOriginal) => {
    const ReactMod = await import("react");
    const orig = await importOriginal<Record<string, unknown>>();
    return {
        ...orig,
        usePresentationWindowDimensions: () => {
            state.usePresentationWindowDimensionsCalls += 1;
            return ReactMod.useSyncExternalStore(
                (listener) => {
                    state.windowListeners.add(listener);
                    return () => { state.windowListeners.delete(listener); };
                },
                () => state.windowDims,
                () => state.windowDims,
            );
        },
    };
});

vi.mock("@/components/ui/layout/useChromeSafeAreaInsets", async (importOriginal) => {
    return {
        ...await importOriginal<typeof import('@/components/ui/layout/useChromeSafeAreaInsets')>(),
        useChromeSafeAreaInsets: () => React.useSyncExternalStore(
            (listener) => {
                state.insetsListeners.add(listener);
                return () => { state.insetsListeners.delete(listener); };
            },
            () => state.insets,
            () => state.insets,
        ),
    };
});

vi.mock("@/components/appShell/workspace/useWorkspaceShellEnabled", () => ({
    useWorkspaceShellEnabled: () => React.useSyncExternalStore(
        (listener) => {
            state.showSidebarListeners.add(listener);
            return () => { state.showSidebarListeners.delete(listener); };
        },
        () => state.showSidebar,
        () => state.showSidebar,
    ),
}));

vi.mock("@/components/navigation/shell/appRail/useAppShellLocation", async (importOriginal) => {
    const orig = await importOriginal<Record<string, unknown>>();
    return {
        ...orig,
        useAppShellLocation: (...args: unknown[]) => {
            state.useAppShellLocationCalls += 1;
            return (orig.useAppShellLocation as (...a: unknown[]) => unknown)(...args);
        },
    };
});

vi.mock("@/utils/platform/useWindowFoldMetrics", async (importOriginal) => {
    const orig = await importOriginal<Record<string, unknown>>();
    return {
        ...orig,
        useWindowFoldMetrics: (...args: unknown[]) => {
            state.useWindowFoldMetricsCalls += 1;
            return (orig.useWindowFoldMetrics as (...a: unknown[]) => unknown)(...args);
        },
    };
});

vi.mock("@/sync/domains/state/paneGeometryUiState", async (importOriginal) => {
    const orig = await importOriginal<Record<string, unknown>>();
    return {
        ...orig,
        usePaneGeometry: (...args: unknown[]) => {
            state.usePaneGeometryCalls += 1;
            return (orig.usePaneGeometry as (...a: unknown[]) => unknown)(...args);
        },
    };
});


vi.mock("@/components/appShell/workspace/WorkspaceShell", () => ({
    WorkspaceShell: () => React.createElement("MockWorkspaceShell"),
}));
vi.mock("@/components/navigation/shell/appRail/AppRail", async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/components/navigation/shell/appRail/AppRail')>()),
    AppRail: () => React.createElement("MockAppRail"),
}));
vi.mock("@/components/navigation/shell/appRail/AppShellColumn", () => ({
    AppShellColumn: () => React.createElement("MockAppShellColumn"),
}));
vi.mock("@/components/navigation/shell/appRail/AppShellTitleStrip", () => ({
    AppShellTitleStrip: () => React.createElement("MockAppShellTitleStrip"),
}));
vi.mock("@/components/atmosphere/AtmosphereLayer", () => ({
    AtmosphereLayer: () => null,
}));
vi.mock("@/components/navigation/mobile/chrome/MobileBottomChromePortal", () => ({
    MobileBottomChromePortal: () => null,
}));


vi.mock("@/hooks/inbox/useInboxSummary", () => ({
    InboxSummaryProvider: ({ children }: { children?: React.ReactNode }) => children ?? null,
    useSharedInboxSummary: () => ({ count: 0, needsYouCount: 0 }),
}));
vi.mock("@/hooks/inbox/AccountNoticeInvestigationProvider", () => ({
    AccountNoticeInvestigationBoundary: ({ children }: { children?: React.ReactNode }) => children ?? null,
}));
vi.mock("@/components/voice/presence/VoiceTopBarPresence", () => ({
    VoiceTopBarPresenceMount: () => null,
}));
vi.mock("@/components/projects/projectsColumnModelContext", () => ({
    ProjectsColumnModelProvider: ({ children }: { children?: React.ReactNode }) => children ?? null,
}));
vi.mock("@/components/navigation/shell/appRail/AppShellPeek", async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/components/navigation/shell/appRail/AppShellPeek')>()),
    AppShellPeekProvider: ({ children }: { children?: React.ReactNode }) => children ?? null,
    AppShellPeekCovered: ({ children }: { children?: React.ReactNode }) => children ?? null,
    AppShellPeekLayer: () => null,
}));
vi.mock("@shopify/react-native-skia", async () =>
    (await import("@/dev/testkit/mocks/reactNativeSkia")).createReactNativeSkiaMock(),
);
vi.mock("@/components/sessions/bots/face/BotFaceRasterView", async () =>
    import("@/components/sessions/bots/face/BotFaceRasterView.web"),
);
vi.mock("@/components/sessions/bots/face/BotFaceLoopPlayer", async () =>
    import("@/components/sessions/bots/face/BotFaceLoopPlayer.web"),
);

import { renderScreen, standardCleanup } from "@/dev/testkit";
import { SidebarNavigator } from "@/components/navigation/shell/SidebarNavigator";
import { AppShellMaterialFrame } from "@/components/navigation/shell/AppShellMaterialFrame";
import { SessionSwitcherBand } from "@/components/navigation/mobile/chrome/lateralSwipe/SessionSwitcherBand";
import { SessionCockpitChromeRegistryProvider } from "@/components/workspaceCockpit/session/SessionCockpitChromeRegistry";
import { InjectedAuthProvider } from "@/auth/context/AuthContext";
import { ModalProvider } from "@/modal/ModalProvider";
import { ItemRowActions } from "@/components/ui/lists/ItemRowActions";
import {
    formatScmHistoryTimestamp,
    formatScmHistoryTimestampAccessibilityLabel,
    formatScmTimelineTime,
    formatScmTimelineWhen,
} from "@/scm/history/historyPresentation";
import { formatResetAtTime } from "@/utils/time/formatResetAtTime";
import { formatWithCachedDateTimeFormatter } from "@/utils/datetime/cachedIntlFormatters";
import { AgentInputFolderChip } from "@/components/sessions/agentInput/definitions/AgentInputFolderChip";
import { BotFace } from "@/components/sessions/bots/face/BotFace";
import { resolveBotFaceIdentity } from "@/components/sessions/bots/face/botFaceIdentity";

function resetCounters() {
    state.os = "ios";
    state.windowDims = { width: 390, height: 844, scale: 3, fontScale: 1 };
    state.windowListeners.clear();
    state.useWindowDimensionsCalls = 0;
    state.usePresentationWindowDimensionsCalls = 0;
    state.useAppShellLocationCalls = 0;
    state.useWindowFoldMetricsCalls = 0;
    state.usePaneGeometryCalls = 0;
    state.showSidebar = false;
    state.showSidebarListeners.clear();
    state.insets = { top: 47, right: 0, bottom: 34, left: 0 };
    state.insetsListeners.clear();
    state.panCreates = 0;
    state.longPressCreates = 0;
    state.animatedStyleMissingDeps = 0;
    state.stackMounts = 0;
    state.stackUnmounts = 0;
}

describe("W57-C Mobile Native Pass #3 cost contracts", () => {
    beforeEach(() => {
        resetCounters();
    });

    afterEach(() => {
        standardCleanup();
        vi.restoreAllMocks();
    });

    it("1. SidebarNavigator isolates desktop chrome hooks on phone while keeping Stack mounted across phone->tablet transition", async () => {
        const screen = await renderScreen(
            <InjectedAuthProvider credentials={null}><ModalProvider><SidebarNavigator /></ModalProvider></InjectedAuthProvider>,
        );
        expect(state.stackMounts).toBe(1);
        expect(state.stackUnmounts).toBe(0);
        // Phone mode (showSidebar=false) must NOT mount desktop chrome hooks!
        expect(state.useAppShellLocationCalls).toBe(0);
        expect(state.useWindowFoldMetricsCalls).toBe(0);
        expect(state.usePaneGeometryCalls).toBe(0);

        // AppShellMaterialFrame on native must not attach page-slot onLayout when !webChrome.
        const pageSlot = screen.findAll((node) => String(node.type) === "View" && typeof node.props?.onLayout === "function" && node.props?.style?.flex === 1);
        const materialFrames = screen.findAllByType(AppShellMaterialFrame);
        expect(materialFrames.length).toBe(1);
        expect(pageSlot.length).toBe(0);

        // Transition phone -> tablet must keep Stack mounted (0 unmounts, still 1 mount)!
        await act(async () => {
            state.showSidebar = true;
            for (const l of state.showSidebarListeners) l();
        });
        expect(state.stackMounts).toBe(1);
        expect(state.stackUnmounts).toBe(0);
        expect(state.useAppShellLocationCalls).toBeGreaterThan(0);
        await screen.unmount();
    });

    it("2. SessionSwitcherBand keeps RNGH gestures stable and avoids keyboard-height rerenders when closed", async () => {

        let childRenders = 0;
        const TrackedBar = React.memo(function TrackedBar() {
            childRenders += 1;
            return React.createElement("View", { testID: "tracked-bar" });
        });

        await renderScreen(
            <InjectedAuthProvider credentials={null}>
                <ModalProvider>
                    <SessionCockpitChromeRegistryProvider>
                        <SessionSwitcherBand sessionId="s1" serverId="srv1">
                            <TrackedBar />
                        </SessionSwitcherBand>
                    </SessionCockpitChromeRegistryProvider>
                </ModalProvider>
            </InjectedAuthProvider>,
        );

        const initialPan = state.panCreates;
        const initialLongPress = state.longPressCreates;
        const initialChildRenders = childRenders;

        // Simulate 5 Android keyboard height resizes + 2 inset ticks while panel is closed
        for (let i = 1; i <= 5; i++) {
            await act(async () => {
                state.windowDims = { width: 390, height: 844 - i * 40, scale: 3, fontScale: 1 };
                for (const l of state.windowListeners) l();
            });
        }
        for (let i = 1; i <= 2; i++) {
            await act(async () => {
                state.insets = { top: 47 + i, right: 0, bottom: 34, left: 0 };
                for (const l of state.insetsListeners) l();
            });
        }

        expect(state.panCreates).toBe(initialPan);
        expect(state.longPressCreates).toBe(initialLongPress);
        expect(childRenders).toBe(initialChildRenders);
    });

    it("3. ItemRowActions skips window dimension subscriptions when overflowOnly or layoutWidthPx is provided", async () => {
        const actions = [{ id: "rename", title: "Rename", icon: React.createElement("View"), onPress: () => {} }];

        await renderScreen(
            <>
                {Array.from({ length: 10 }, (_, idx) => (
                    <ItemRowActions key={`ov-${idx}`} title={`Row ${idx}`} actions={actions} overflowOnly />
                ))}
                {Array.from({ length: 10 }, (_, idx) => (
                    <ItemRowActions key={`lw-${idx}`} title={`Fixed ${idx}`} actions={actions} layoutWidthPx={320} />
                ))}
            </>,
        );

        expect(state.usePresentationWindowDimensionsCalls).toBe(0);
    });

    it("4. historyPresentation, formatResetAtTime, and cachedIntlFormatters avoid uncached toLocale* calls and guard Intl constructor identity (Hermes-safe)", async () => {
        const toLocaleDateSpy = vi.spyOn(Date.prototype, "toLocaleDateString");
        const toLocaleTimeSpy = vi.spyOn(Date.prototype, "toLocaleTimeString");
        const toLocaleStringSpy = vi.spyOn(Date.prototype, "toLocaleString");
        const stringifySpy = vi.spyOn(JSON, "stringify");


        const nowMs = Date.UTC(2026, 11, 9, 12, 0, 0);
        const staticOpts: Intl.DateTimeFormatOptions = Object.freeze({ hour: "2-digit", minute: "2-digit", hour12: false });

        for (let i = 0; i < 200; i++) {
            const ts = nowMs - (i + 1) * 3_600_000 * 12;
            formatScmHistoryTimestamp(ts);
            formatScmHistoryTimestampAccessibilityLabel(ts);
            formatScmTimelineTime(ts);
            formatScmTimelineWhen(ts, nowMs);
            formatResetAtTime(nowMs + (i + 1) * 3_600_000 * 12, nowMs);
            formatWithCachedDateTimeFormatter(ts, undefined, staticOpts);
        }

        expect(toLocaleDateSpy).not.toHaveBeenCalled();
        expect(toLocaleTimeSpy).not.toHaveBeenCalled();
        expect(toLocaleStringSpy).not.toHaveBeenCalled();
        // WeakMap fast path avoids JSON.stringify on repeated static option objects
        expect(stringifySpy.mock.calls.length).toBeLessThanOrEqual(10);

        // Hermes-safe guard: constructor swap must invalidate cache & missing Intl.DateTimeFormat must fall back cleanly
        const origDtf = Intl.DateTimeFormat;
        try {
            const formatSpy = vi.fn(() => "custom-dtf");
            const FakeDtf = vi.fn(function () { return { format: formatSpy }; }) as unknown as typeof Intl.DateTimeFormat;
            (Intl as { DateTimeFormat: unknown }).DateTimeFormat = FakeDtf;
            expect(formatWithCachedDateTimeFormatter(nowMs, undefined, staticOpts)).toBe("custom-dtf");
            expect(FakeDtf).toHaveBeenCalledTimes(1);

            (Intl as { DateTimeFormat: unknown }).DateTimeFormat = undefined;
            const fallback = formatWithCachedDateTimeFormatter(nowMs, undefined, staticOpts);
            expect(typeof fallback).toBe("string");
            expect(fallback.length).toBeGreaterThan(0);
        } finally {
            (Intl as { DateTimeFormat: unknown }).DateTimeFormat = origDtf;
        }
    });

    it("5. AgentInputFolderChip and BotFace/BotFacePet pass explicit dependency arrays to useAnimatedStyle", async () => {
        const botIdentity = resolveBotFaceIdentity("w57c-seed");

        await renderScreen(
            <>
                <AgentInputFolderChip
                    state={{ kind: "folder", path: "/tmp/project" }}
                    tint="#000"
                    chipStyle={() => ({})}
                    textStyle={{}}
                    onPress={() => {}}
                />
                <BotFace
                    identity={botIdentity}
                    style="dither"
                    size={56}
                    mood="quiet"
                />
            </>,
        );

        expect(state.animatedStyleMissingDeps).toBe(0);
    });
});
