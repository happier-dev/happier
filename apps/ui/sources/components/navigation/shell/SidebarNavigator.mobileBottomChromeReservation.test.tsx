import fs from "node:fs";
import path from "node:path";
import * as React from "react";
import renderer, { act } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Text } from "react-native";

import { renderScreen, standardCleanup } from "@/dev/testkit";
import { installSessionPaneRuntimeTestHarness } from "@/components/sessions/panes/sessionPaneRuntimeTestHarness";

const route = vi.hoisted(() => ({
    pathname: "/session/session-1",
    params: {} as Record<string, string>,
    navigate: vi.fn(),
    replace: vi.fn(),
    dismissTo: vi.fn(),
    setParams: vi.fn(),
    listeners: new Set<() => void>(),
}));

const native = vi.hoisted(() => ({
    os: "web" as "ios" | "android" | "web",
    width: 390,
    windowDimensions: { width: 390, height: 844, scale: 1, fontScale: 1 },
    keyboardVisible: false,
    dimensionsListeners: new Set<() => void>(),
    animations: [] as Array<{ finish: () => void; toValue: number }>,
}));

vi.mock("expo-router", async () => {
    const ReactMod = await import("react");
    const router = (await import("@/dev/testkit/mocks/router")).createExpoRouterMock({
        pathname: () => route.pathname,
        params: () => route.params,
        router: {
            navigate: (href: unknown) => route.navigate(href),
            replace: (href: unknown) => route.replace(href),
            dismissTo: (href: unknown) => route.dismissTo(href),
            setParams: (params: unknown) => route.setParams(params),
        },
    });
    const Stack = Object.assign(() => ReactMod.createElement("ExpoStack", { testID: "mock-route-stack" }), {
        Screen: router.module.Stack.Screen,
    });
    return {
        ...router.module,
        Stack,
        usePathname: () => ReactMod.useSyncExternalStore(
            (listener) => {
                route.listeners.add(listener);
                return () => { route.listeners.delete(listener); };
            },
            () => route.pathname,
            () => route.pathname,
        ),
    };
});

vi.mock("react-native", async () => (await import("@/dev/testkit/mocks/reactNative")).createReactNativeWebMock({
    Platform: {
        get OS() { return native.os; },
        select: (values: Record<string, unknown>) => values[native.os] ?? values.default,
    },
    Dimensions: {
        get: () => ({ width: native.width, height: 844, scale: 1, fontScale: 1 }),
        addEventListener: (_event: string, listener: () => void) => {
            native.dimensionsListeners.add(listener);
            return { remove: () => native.dimensionsListeners.delete(listener) };
        },
    },
    useWindowDimensions: () => React.useSyncExternalStore(
        (listener) => {
            native.dimensionsListeners.add(listener);
            return () => { native.dimensionsListeners.delete(listener); };
        },
        () => native.windowDimensions,
        () => native.windowDimensions,
    ),
    Keyboard: { isVisible: () => native.keyboardVisible, addListener: () => ({ remove() {} }), dismiss() {} },
    Animated: {
        Value: class {
            constructor(private value: number) {}
            setValue(value: number) { this.value = value; }
            interpolate(config: unknown) { return { value: this.value, config }; }
            stopAnimation() {}
        },
        timing: (_value: unknown, config: { toValue: number }) => {
            let complete: ((result: { finished: boolean }) => void) | undefined;
            native.animations.push({ toValue: config.toValue, finish: () => complete?.({ finished: true }) });
            return { start: (callback?: typeof complete) => { complete = callback; }, stop() {} };
        },
        View: ({ children, ...props }: React.PropsWithChildren<Record<string, unknown>>) => React.createElement("AnimatedView", props, children),
    },
}));

vi.mock("react-native-unistyles", async () => (await import("@/dev/testkit/mocks/unistyles")).createUnistylesMock());
vi.mock("@/text", async () => (await import("@/dev/testkit/mocks/text")).createTextModuleMock());
vi.mock("@expo/vector-icons", async () => (await import("@/dev/testkit/mocks/icons")).createExpoVectorIconsMock());
vi.mock("socket.io-client", async (importOriginal) =>
    (await import("@/dev/testkit/harness/serverAccountConnectionHarness")).createSocketIoClientBoundary(importOriginal));

// Lightweight WorkspaceShell slot that mounts a real Session composer reservation consumer.
const workspaceShellObserver = vi.hoisted(() => ({
    renderBody: null as (() => React.ReactNode) | null,
}));
vi.mock("@/components/appShell/workspace/WorkspaceShell", () => ({
    WorkspaceShell: () => React.createElement(React.Fragment, null, workspaceShellObserver.renderBody?.() ?? null),
}));
vi.mock("./appRail/AppRail", () => ({
    AppRail: () => React.createElement("AppRail", { testID: "app-rail" }),
}));
vi.mock("./appRail/AppShellColumn", () => ({
    AppShellColumn: () => React.createElement("AppShellColumn"),
}));
vi.mock("./appRail/AppShellTitleStrip", () => ({
    AppShellTitleStrip: () => React.createElement("AppShellTitleStrip"),
}));

const runtime = installSessionPaneRuntimeTestHarness({
    sessionId: "session-1",
    request: async (url) => (new URL(String(url)).pathname === "/v1/kv/bulk" ? Response.json({ values: [] }) : null),
});

const { storage } = await import("@/sync/domains/state/storage");
const { MainAppTabStateProvider } = await import("@/components/navigation/mobile/chrome/MainAppTabStateProvider");
const { OverlayPortalProvider, OverlayPortalHost } = await import("@/components/ui/popover/OverlayPortal");
const {
    SessionCockpitChromeRegistryProvider,
    useSessionCockpitBottomChromeHeight,
    useSessionCockpitComposerBottomChromeHeight,
} = await import("@/components/workspaceCockpit/session/SessionCockpitChromeRegistry");
const { WorkspaceNavigationProvider } = await import("@/components/appShell/workspace/WorkspaceNavigationContext");
const { createWorkspaceState } = await import("@/components/appShell/workspace/workspaceState");
const { PresentedSessionChromeFixture } = await import("@/dev/testkit/harness/presentedDetailChrome");
const { PagePinnedBar } = await import("@/components/ui/layout/PagePinnedBar");
const { SidebarNavigator } = await import("./SidebarNavigator");

const noop = () => {};
function workspaceNavigation(active: boolean): import("@/components/appShell/workspace/WorkspaceNavigationContext").WorkspaceNavigationContextValue {
    return {
        active,
        state: createWorkspaceState({ id: "tab", target: { kind: "newTab", params: {} }, pinned: false, preview: true }),
        canGoBack: false,
        canGoForward: false,
        openHref: () => false,
        activateTab: noop,
        closeTab: noop,
        closeTabs: noop,
        dispatch: noop,
        navigationForTab: () => ({ push: noop, replace: noop, back: noop }),
        registerBackStep: () => noop,
        back: noop,
        forward: noop,
    };
}

describe("W56-UIREF-FIX: Cold 390px phone shell reservation & Bots popover geometry", () => {
    beforeEach(() => {
        route.pathname = "/session/session-1";
        route.params = {};
        native.os = "web";
        native.width = 390;
        native.animations.splice(0);
        storage.setState((state) => ({
            settings: { ...state.settings, mobileWorkspaceExperienceV1: "cockpit" },
        }));
    });

    afterEach(() => {
        standardCleanup();
        workspaceShellObserver.renderBody = null;
        vi.unstubAllGlobals();
    });

    it("publishes the 56px bottom-chrome reservation synchronously on first frame of a cold 390px Session restore with zero composer shift", async () => {
        // Arm the cold launch curtain (matching HTML boot class before curtain dismissal).
        vi.stubGlobal("document", {
            body: null,
            documentElement: { dataset: {}, classList: { contains: () => true, remove() {} } },
        });
        const { finishLaunchCurtain } = await import("@/boot/launchCurtain");

        const observedComposerHeights: number[] = [];
        function ComposerReservationConsumer() {
            const bottomChromeHeight = useSessionCockpitBottomChromeHeight();
            const composerReservation = useSessionCockpitComposerBottomChromeHeight();
            React.useLayoutEffect(() => {
                observedComposerHeights.push(composerReservation);
            }, [composerReservation]);
            return (
                <>
                    <Text testID="shell-chrome-height">{bottomChromeHeight}</Text>
                    <Text testID="shell-composer-reservation">{composerReservation}</Text>
                </>
            );
        }

        workspaceShellObserver.renderBody = () => <ComposerReservationConsumer />;

        let tree: renderer.ReactTestRenderer | null = null;
        try {
            // Synchronous initial commit (no async chunk resolution wait!) — must ALREADY reserve 56px!
            act(() => {
                tree = renderer.create(
                    <OverlayPortalProvider>
                        <runtime.Wrapper>
                            <MainAppTabStateProvider>
                                <SessionCockpitChromeRegistryProvider>
                                    <WorkspaceNavigationProvider value={workspaceNavigation(true)}>
                                        <PresentedSessionChromeFixture />
                                        <SidebarNavigator />
                                    </WorkspaceNavigationProvider>
                                </SessionCockpitChromeRegistryProvider>
                            </MainAppTabStateProvider>
                        </runtime.Wrapper>
                        <OverlayPortalHost />
                    </OverlayPortalProvider>,
                    {
                        createNodeMock: (element) =>
                            (element.props as { testID?: string } | null)?.testID === "mobile-bottom-chrome-bar" ? { offsetHeight: 56 } : null,
                    },
                );
            });

            // Before any async chunk resolution or curtain dismissal, the first-frame reservation is ALREADY 56px (never 0!).
            const composerNode = tree!.root.findByProps({ testID: "shell-composer-reservation" });
            expect(composerNode.props.children).toBe(56);

            // Dismissing the launch curtain reveals the bar with ZERO reservation shift (56 -> 56).
            await act(async () => {
                finishLaunchCurtain();
            });
            expect(tree!.root.findByProps({ testID: "shell-composer-reservation" }).props.children).toBe(56);
            expect(observedComposerHeights.at(-1)).toBe(56);
            expect(tree!.root.findByProps({ testID: "shell-chrome-height" }).props.children).toBe(56);
        } finally {
            finishLaunchCurtain();
            if (tree) {
                act(() => { tree!.unmount(); });
            }
        }
    });

    it("preserves page-bar fold withdrawal and return through the eager shell portal", async () => {
        let setFolded: React.Dispatch<React.SetStateAction<boolean>> | null = null;
        function FoldHarness() {
            const [folded, setFoldedState] = React.useState(false);
            setFolded = setFoldedState;
            const composerReservation = useSessionCockpitComposerBottomChromeHeight();
            return (
                <>
                    {folded ? <PagePinnedBar testID="page-fold-bar"><Text>fold</Text></PagePinnedBar> : null}
                    <Text testID="fold-composer-reservation">{composerReservation}</Text>
                </>
            );
        }

        workspaceShellObserver.renderBody = () => <FoldHarness />;
        const screen = await renderScreen(
            <OverlayPortalProvider>
                <runtime.Wrapper>
                    <MainAppTabStateProvider>
                        <SessionCockpitChromeRegistryProvider>
                            <WorkspaceNavigationProvider value={workspaceNavigation(true)}>
                                <PresentedSessionChromeFixture />
                                <SidebarNavigator />
                            </WorkspaceNavigationProvider>
                        </SessionCockpitChromeRegistryProvider>
                    </MainAppTabStateProvider>
                </runtime.Wrapper>
                <OverlayPortalHost />
            </OverlayPortalProvider>,
        );

        expect(screen.findHostByTestId("fold-composer-reservation")?.props.children).toBe(56);
        await act(async () => { setFolded?.(true); });
        await act(async () => { for (const animation of native.animations.splice(0)) animation.finish(); });
        expect(screen.findHostByTestId("fold-composer-reservation")?.props.children).toBe(0);
        await act(async () => { setFolded?.(false); });
        await act(async () => { for (const animation of native.animations.splice(0)) animation.finish(); });
        expect(screen.findHostByTestId("fold-composer-reservation")?.props.children).toBe(56);
    });

    it("shares one canonical Bots popover width export without coupling AppRailBots to BotsPopoverContent", async () => {
        const uiSrc = path.resolve(__dirname, "../../..");
        const geometryPath = path.join(uiSrc, "components/sessions/bots/botsPopoverGeometry.ts");
        const appRailBotsPath = path.join(uiSrc, "components/navigation/shell/appRail/AppRailBots.tsx");
        const botsPopoverContentPath = path.join(uiSrc, "components/sessions/bots/BotsPopoverContent.tsx");
        const botFaceWearButtonPath = path.join(uiSrc, "components/sessions/bots/BotFaceWearButton.tsx");

        // Canonical geometry module exists and has zero heavy imports.
        expect(fs.existsSync(geometryPath)).toBe(true);
        const geometrySrc = fs.readFileSync(geometryPath, "utf8");
        expect(geometrySrc).not.toMatch(/^\s*import\s+/m);

        const geometryModule = await import("@/components/sessions/bots/botsPopoverGeometry");
        const contentModule = await import("@/components/sessions/bots/BotsPopoverContent");
        expect(geometryModule.BOTS_ROSTER_WIDTH_PX).toBe(376);
        expect(contentModule.BOTS_ROSTER_WIDTH_PX).toBe(geometryModule.BOTS_ROSTER_WIDTH_PX);

        // AppRailBots consumes the canonical geometry export, has no local width copy, and keeps BotsPopoverContent lazy.
        const appRailBotsSrc = fs.readFileSync(appRailBotsPath, "utf8");
        expect(appRailBotsSrc).toContain("@/components/sessions/bots/botsPopoverGeometry");
        expect(appRailBotsSrc).not.toMatch(/const\s+BOTS_ROSTER_WIDTH_PX\s*=\s*\d+/);
        expect(appRailBotsSrc).not.toMatch(/^\s*import\s+(?!type\b)[\s\S]*?from\s+["\x27][^"\x27]*BotsPopoverContent["\x27]/m);

        // BotsPopoverContent & BotFaceWearButton consume the same canonical geometry export with zero duplicate literal.
        const contentSrc = fs.readFileSync(botsPopoverContentPath, "utf8");
        expect(contentSrc).toContain("./botsPopoverGeometry");
        expect(contentSrc).not.toMatch(/export\s+const\s+BOTS_ROSTER_WIDTH_PX\s*=\s*\d+/);

        const faceWearSrc = fs.readFileSync(botFaceWearButtonPath, "utf8");
        expect(faceWearSrc).toContain("./botsPopoverGeometry");
    });
});
