/** @vitest-environment jsdom */
import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const resizeListeners = new Set<() => void>();
let mockWindowWidth = 1400;
let mockWindowHeight = 900;
const counters = vi.hoisted(() => ({
    switcherRenders: 0,
    titleRenders: 0,
    frontDoorFactoryCalls: 0,
}));

function triggerWindowResize(width: number, height: number) {
    mockWindowWidth = width;
    mockWindowHeight = height;
    for (const listener of [...resizeListeners]) listener();
}

vi.mock('react-native', async () => {
    const { createReactNativeWebLayoutMock } = await import('@/dev/testkit/render/measureWebLayout');
    return {
        ...(await createReactNativeWebLayoutMock()),
        useWindowDimensions: () => {
            const [, setTick] = React.useState(0);
            React.useEffect(() => {
                const onResize = () => setTick((t) => t + 1);
                resizeListeners.add(onResize);
                return () => { resizeListeners.delete(onResize); };
            }, []);
            return { width: mockWindowWidth, height: mockWindowHeight, scale: 1, fontScale: 1 };
        },
    };
});
vi.mock("react-native-unistyles", async () =>
    (await import("@/dev/testkit/mocks/unistyles")).createUnistylesMock(),
);
vi.mock("react-native-reanimated", async () =>
    (await import("@/dev/testkit/mocks/reanimated")).createReanimatedModuleMock(),
);
vi.mock("@/components/sessions/panes/SessionInPane", () => ({
    SessionInPane: ({ sessionId }: { sessionId: string }) =>
        React.createElement("div", { "data-testid": `pane-${sessionId}` }, sessionId),
}));
vi.mock("./SideChatFloatingFrame", async () => vi.importActual("./SideChatFloatingFrame.web"));
vi.mock("./SideChatSwitcher", () => ({
    SideChatSwitcher: () => {
        counters.switcherRenders += 1;
        return React.createElement("div", { "data-testid": "mock-switcher" });
    },
}));
vi.mock("./SideChatWindowChrome", async (importOriginal) => {
    const actual = await importOriginal<typeof import("./SideChatWindowChrome")>();
    return {
        ...actual,
        SideChatWindowTitle: React.memo((props: React.ComponentProps<typeof actual.SideChatWindowTitle>) => {
            counters.titleRenders += 1;
            return React.createElement(actual.SideChatWindowTitle, props);
        }),
    };
});
vi.mock("@/sync/ops/actions/frontDoorRuntimeActionExecutor", () => ({
    createFrontDoorActionExecute: () => {
        counters.frontDoorFactoryCalls += 1;
        return async () => ({ ok: true, result: { status: "applied" } });
    },
}));
vi.mock("@/sync/store/hooks", async importOriginal => {
    const lifetime = { scope: { serverId: "home", accountId: "acct-1" }, isCurrent: () => true };
    return {
        ...await importOriginal<typeof import("@/sync/store/hooks")>(),
        useActiveServerAccountScopeLifetime: () => lifetime,
        useSessionDisplayNameSource: () => null,
        useSessionSelector: () => undefined,
    };
});
vi.mock("@/components/sessions/presentation/sessionComposerPresentationTargets", () => ({
    useSideChatBodyTakenOver: () => false,
}));
vi.mock("@/components/ui/layout/useChromeSafeAreaInsets", async (importOriginal) => ({
    ...await importOriginal<typeof import('@/components/ui/layout/useChromeSafeAreaInsets')>(),
    useChromeSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));
vi.mock("@/components/workspaceCockpit/session/SessionCockpitChromeRegistry", async importOriginal => ({
    ...await importOriginal<typeof import("@/components/workspaceCockpit/session/SessionCockpitChromeRegistry")>(),
    useSessionCockpitPageBottomClearance: () => 0,
}));
vi.mock("@/components/sessions/keyboardAvoidance", () => ({
    useComposerKeyboardLayout: () => ({ keyboardHeightLive: { value: 0 } }),
}));
vi.mock("./sideChatDeviceState", () => ({
    readSideChatDeviceState: () => ({ recents: [], placement: "floating", rects: {} }),
    saveSideChatDeviceState: vi.fn(),
}));
vi.mock("./sideChatActionOwner", () => ({
    registerSideChatActionOwner: () => () => {},
}));
vi.mock("./useSideChatSwitcherShortcut", () => ({
    useSideChatSwitcherShortcut: () => {},
}));

import { SideChatHost } from "./SideChatHost";
import { SideChatContext, useSideChatRecordSession } from "./SideChatProvider";
import { createSideChatPresentation, type SideChatPresentation } from "./sideChatPresentation";

afterEach(() => {
    mockWindowWidth = 1400;
    mockWindowHeight = 900;
    counters.switcherRenders = 0;
    counters.titleRenders = 0;
    counters.frontDoorFactoryCalls = 0;
});

describe("W78-WEB-DND-SIDECHAT-SPLIT-P1 Side-Chat Lifecycle & Render Isolation Contracts", () => {
    it("COST #6 (sideChatPresentation): unpinned open/focus/close emits 0 recordListeners wakes; pinned record update still notifies immediately", () => {
        const pres = createSideChatPresentation("home", true, { recents: [], placement: "floating", rects: {} });
        let recordWakes = 0;
        const unsub = pres.subscribeRecords(() => { recordWakes += 1; });

        pres.open({ serverId: "home", sessionId: "s-unpinned-a" });
        pres.open({ serverId: "home", sessionId: "s-unpinned-b" });
        for (let i = 0; i < 20; i++) {
            pres.focus(i % 2 === 0 ? "s-unpinned-a" : "s-unpinned-b");
        }
        pres.close("s-unpinned-a");
        // BEFORE: 23 recordListener wakes (open + open + 20 focus + close) even though 0 chats had a recordRef!
        // AFTER: 0 wakes!
        expect(recordWakes).toBe(0);

        // Real-change control: opening a record-pinned chat wakes recordListeners!
        pres.open({ serverId: "home", sessionId: "s-wf-1" }, { kind: "workflow", id: "wf-1" });
        expect(recordWakes).toBe(1);

        // Focusing an unrelated unpinned chat while s-wf-1 exists STILL emits 0 recordListener wakes!
        recordWakes = 0;
        pres.focus("s-unpinned-b");
        expect(recordWakes).toBe(0);

        // Opening a second chat pinned to the SAME workflow wakes recordListeners!
        pres.open({ serverId: "home", sessionId: "s-wf-2" }, { kind: "workflow", id: "wf-1" });
        expect(recordWakes).toBe(1);

        // Focusing s-wf-1 (which changes the most-recent chat for wf-1!) MUST wake recordListeners!
        recordWakes = 0;
        pres.focus("s-wf-1");
        expect(recordWakes).toBe(1);

        unsub();
    });

    it("COST #7 & #8 (SideChatHost): lazy frontDoor executor (0 at boot), 0 header re-renders on geometry/dockWidth/height-only resize, 0 switcher re-renders on geometry/dockWidth", async () => {
        const container = document.createElement("div");
        document.body.append(container);
        const root = createRoot(container);
        let controls: React.ContextType<typeof SideChatContext> = null;
        let hostScreenRenders = 0;

        function HostScreenProbe() {
            hostScreenRenders += 1;
            const ctx = React.useContext(SideChatContext);
            controls = ctx;
            const bound = useSideChatRecordSession(ctx, { kind: "workflow", id: "wf-1" });
            return <div data-testid="host-screen">{bound?.sessionId ?? "none"}</div>;
        }

        try {
            counters.frontDoorFactoryCalls = 0;
            await act(async () => {
                root.render(
                    <SideChatHost enabled>
                        <HostScreenProbe />
                    </SideChatHost>,
                );
            });
            // COST #8: 0 eager createFrontDoorActionExecute() calls at app boot!
            expect(counters.frontDoorFactoryCalls).toBe(0);
            expect(hostScreenRenders).toBe(1);

            const pres: SideChatPresentation = controls!.presentation!;
            await act(async () => {
                pres.open({ serverId: "home", sessionId: "s-float" });
                pres.open({ serverId: "home", sessionId: "s-dock" });
                pres.place("s-dock", "docked");
            });
            expect(hostScreenRenders).toBe(1);

            // 1. 15 floating geometry commits -> 0 SideChatWindowTitle re-renders!
            counters.titleRenders = 0;
            await act(async () => {
                for (let i = 1; i <= 15; i++) {
                    pres.commitGeometry("s-float", { x: 100 + i * 4, y: 100 + i * 2, width: 420, height: 480 });
                }
            });
            expect(counters.titleRenders).toBe(0);

            // 2. 15 docked width commits -> 0 SideChatWindowTitle re-renders!
            counters.titleRenders = 0;
            await act(async () => {
                for (let i = 1; i <= 15; i++) {
                    pres.commitDockWidth(400 + i * 5);
                }
            });
            expect(counters.titleRenders).toBe(0);

            // 3. Open switcher, then commit 10 geometry + 10 dockWidth -> 0 SideChatSwitcher re-renders!
            await act(async () => {
                controls!.toggleSwitcher();
            });
            await vi.waitFor(async () => {
                await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
                expect(container.querySelector("[data-testid=\"mock-switcher\"]")).not.toBeNull();
            });
            counters.switcherRenders = 0;
            await act(async () => {
                for (let i = 1; i <= 10; i++) {
                    pres.commitGeometry("s-float", { x: 200 + i, y: 120, width: 420, height: 480 });
                    pres.commitDockWidth(460 + i * 2);
                }
            });
            expect(counters.switcherRenders).toBe(0);

            // 4. Vertical-only window resizes (width unchanged) emit 0 SideChatWindowTitle re-renders on docked window!
            await act(async () => {
                pres.close("s-float");
            });
            counters.titleRenders = 0;
            await act(async () => {
                for (let i = 1; i <= 10; i++) {
                    triggerWindowResize(1400, 800 + i * 10);
                }
            });
            expect(counters.titleRenders).toBe(0);
            expect(hostScreenRenders).toBe(1);
        } finally {
            await act(async () => root.unmount());
            container.remove();
        }
    });
});
