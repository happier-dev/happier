import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { act, renderScreen, standardCleanup } from "@/dev/testkit";

const env = vi.hoisted(() => ({
    windowDims: { width: 390, height: 844, scale: 3, fontScale: 1 },
    dimListeners: new Set<(event: Readonly<{ window: { width: number; height: number; scale: number; fontScale: number } }>) => void>(),
    dimHookCalls: 0,
    kbState: { isVisible: false, height: 0, progress: 0 },
    kbListeners: new Set<() => void>(),
    safeAreaCalls: 0,
}));

vi.mock("react-native", async () => {
    const { createReactNativeWebMock } = await import("@/dev/testkit/mocks/reactNative");
    return createReactNativeWebMock({
        Platform: { OS: "ios", select: (opts: Record<string, unknown>) => opts.ios ?? opts.default },
        Dimensions: {
            get: () => env.windowDims,
            addEventListener: (_event: string, listener: (e: Readonly<{ window: typeof env.windowDims }>) => void) => {
                env.dimListeners.add(listener);
                return { remove: () => env.dimListeners.delete(listener) };
            },
        },
        useWindowDimensions: () => {
            env.dimHookCalls += 1;
            const [dims, setDims] = React.useState(env.windowDims);
            React.useEffect(() => {
                const fn = () => setDims({ ...env.windowDims });
                env.dimListeners.add(fn);
                return () => {
                    env.dimListeners.delete(fn);
                };
            }, []);
            return dims;
        },
    });
});

vi.mock("react-native-keyboard-controller", () => ({
    useKeyboardState: <T,>(selector?: (state: typeof env.kbState) => T): T => {
        const select = () => (selector ? selector(env.kbState) : (env.kbState as unknown as T));
        return React.useSyncExternalStore(
            (listener) => {
                env.kbListeners.add(listener);
                return () => env.kbListeners.delete(listener);
            },
            select,
            select,
        );
    },
}));

vi.mock("react-native-safe-area-context", () => ({
    SafeAreaInsetsContext: undefined,
    useSafeAreaInsets: () => {
        env.safeAreaCalls += 1;
        return { top: 47, right: 0, bottom: 34, left: 0 };
    },
}));

vi.mock("react-native-unistyles", async () => {
    const { createUnistylesMock } = await import("@/dev/testkit/mocks/unistyles");
    return createUnistylesMock();
});

vi.mock("@/components/plugins/surfaces/pluginUiThemeProjection", () => ({
    usePluginUiTheme: () => ({}),
}));

vi.mock("@happier-dev/plugin-ui/presentation", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@happier-dev/plugin-ui/presentation")>();
    return {
        ...actual,
        HappierPostThreadPreview: () => null,
    };
});

function emitWindowResize(next: Readonly<{ width: number; height: number }>) {
    env.windowDims = { ...env.windowDims, ...next };
    for (const listener of [...env.dimListeners]) {
        listener({ window: env.windowDims });
    }
}

function emitKeyboard(next: Readonly<{ isVisible: boolean; height: number }>) {
    env.kbState = { ...env.kbState, ...next };
    for (const listener of [...env.kbListeners]) {
        listener();
    }
}

describe("W76 Mobile Native Pass 14 — viewport class, width threshold & keyboard open subscription cost contracts", () => {
    beforeEach(() => {
        env.windowDims = { width: 390, height: 844, scale: 3, fontScale: 1 };
        env.dimListeners.clear();
        env.dimHookCalls = 0;
        env.kbState = { isVisible: false, height: 0, progress: 0 };
        env.kbListeners.clear();
        env.safeAreaCalls = 0;
    });

    afterEach(() => {
        standardCleanup();
    });

    it("ApprovalPostThreads uses canonical useViewportClass: 0 useWindowDimensions calls and 0 extra renders on non-crossing mobile height/width changes", async () => {
        const { ApprovalPostThreads } = await import("@/components/approvals/ApprovalPostThreads");
        const threads = [] as const;
        await renderScreen(<ApprovalPostThreads serverId="home-a" threads={threads} />);
        expect(env.dimHookCalls).toBe(0);

        await act(async () => {
            emitWindowResize({ width: 390, height: 560 });
            emitWindowResize({ width: 390, height: 610 });
            emitWindowResize({ width: 412, height: 892 });
            emitWindowResize({ width: 430, height: 932 });
            emitWindowResize({ width: 390, height: 844 });
        });
        expect(env.dimHookCalls).toBe(0);
    });

    it("useWindowWidthAtLeast causes 0 re-renders on height-only or same-side width changes and updates truthfully across the threshold", async () => {
        const mod = await import("@/utils/platform/useViewportClass");
        expect(typeof (mod as Record<string, unknown>).useWindowWidthAtLeast).toBe("function");
        const useWindowWidthAtLeast = (mod as { useWindowWidthAtLeast: (px: number) => boolean }).useWindowWidthAtLeast;

        let renders = 0;
        let latest = false;
        function Probe() {
            renders += 1;
            latest = useWindowWidthAtLeast(600);
            return null;
        }

        await renderScreen(<Probe />);
        expect(renders).toBe(1);
        expect(latest).toBe(false);

        await act(async () => {
            emitWindowResize({ width: 390, height: 520 });
            emitWindowResize({ width: 414, height: 896 });
            emitWindowResize({ width: 599, height: 900 });
        });
        expect(renders).toBe(1);
        expect(latest).toBe(false);

        await act(async () => {
            emitWindowResize({ width: 768, height: 1024 });
        });
        expect(renders).toBe(2);
        expect(latest).toBe(true);

        await act(async () => {
            emitWindowResize({ width: 1024, height: 768 });
            emitWindowResize({ width: 1280, height: 800 });
        });
        expect(renders).toBe(2);
        expect(latest).toBe(true);
    });

    it("useKeyboardOpen on native makes 0 useSafeAreaInsets calls and 0 extra renders on keyboard height changes while open", async () => {
        const mod = await import("@/hooks/ui/useKeyboardHeight.native");
        expect(typeof (mod as Record<string, unknown>).useKeyboardOpen).toBe("function");
        const useKeyboardOpen = (mod as { useKeyboardOpen: () => boolean }).useKeyboardOpen;

        let renders = 0;
        let latest = false;
        function Probe() {
            renders += 1;
            latest = useKeyboardOpen();
            return null;
        }

        await renderScreen(<Probe />);
        expect(renders).toBe(1);
        expect(latest).toBe(false);
        expect(env.safeAreaCalls).toBe(0);

        await act(async () => {
            emitKeyboard({ isVisible: true, height: 291 });
        });
        expect(renders).toBe(2);
        expect(latest).toBe(true);

        await act(async () => {
            emitKeyboard({ isVisible: true, height: 336 });
            emitKeyboard({ isVisible: true, height: 260 });
            emitKeyboard({ isVisible: true, height: 301 });
            emitKeyboard({ isVisible: true, height: 318 });
        });
        expect(renders).toBe(2);
        expect(latest).toBe(true);
        expect(env.safeAreaCalls).toBe(0);

        await act(async () => {
            emitKeyboard({ isVisible: false, height: 0 });
        });
        expect(renders).toBe(3);
        expect(latest).toBe(false);
    });
});
