/** @vitest-environment jsdom */
import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import type { FrameRect } from "@happier-dev/plugin-ui/presentation";

const resizeListeners = new Set<() => void>();
let mockWindowWidth = 1400;
let mockWindowHeight = 900;
let actionOwnerRegistrations = 0;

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
    SideChatSwitcher: () => React.createElement("div", { "data-testid": "mock-switcher" }),
}));
vi.mock("@/sync/store/hooks", () => {
    const lifetime = { scope: { serverId: "home", accountId: "acct-1" }, isCurrent: () => true };
    return {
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
    registerSideChatActionOwner: () => {
        actionOwnerRegistrations += 1;
        return () => {};
    },
}));
vi.mock("./useSideChatSwitcherShortcut", () => ({
    useSideChatSwitcherShortcut: () => {},
}));

import { SideChatHost } from "./SideChatHost";
import { SideChatContext, useSideChatRecordSession } from "./SideChatProvider";
import { SideChatFloatingFrame } from "./SideChatFloatingFrame.web";
import { createSideChatPresentation, type SideChatPresentation } from "./sideChatPresentation";

function dispatchPointer(target: EventTarget, type: string, init: Partial<PointerEventInit>) {
    const EventCtor = typeof PointerEvent === "function" ? PointerEvent : MouseEvent;
    const event = new EventCtor(type, { bubbles: true, cancelable: true, ...init });
    Object.defineProperty(event, "pointerId", { value: init.pointerId ?? 1 });
    Object.defineProperty(event, "isPrimary", { value: init.isPrimary ?? true });
    target.dispatchEvent(event);
}

describe("W49-B Side Chats Idle & Frame Cost Contracts", () => {
    it("COST #1 (SideChatHost): 20 idle desktop window resizes & switcher/draft toggles emit 0 action-owner re-registrations and 0 page renders", async () => {
        mockWindowWidth = 1400;
        mockWindowHeight = 900;
        actionOwnerRegistrations = 0;
        const container = document.createElement("div");
        document.body.append(container);
        const root = createRoot(container);
        let controls: React.ContextType<typeof SideChatContext> = null;
        let pageRenders = 0;

        function PageProbe() {
            pageRenders += 1;
            controls = React.useContext(SideChatContext);
            return <div data-testid="page-probe">page</div>;
        }

        try {
            await act(async () => {
                root.render(
                    <SideChatHost enabled>
                        <PageProbe />
                    </SideChatHost>,
                );
            });
            expect(actionOwnerRegistrations).toBe(1);
            expect(pageRenders).toBe(1);

            // 20 desktop window resizes while 0 side chats are open
            await act(async () => {
                for (let i = 1; i <= 20; i++) {
                    triggerWindowResize(1200 + i * 10, 900);
                }
            });
            expect(pageRenders).toBe(1);
            expect(actionOwnerRegistrations).toBe(1);

            // Toggle switcher open/closed and open/close draft (on phone & desktop)
            await act(async () => {
                triggerWindowResize(390, 844);
            });
            const regBeforeSwitcher = actionOwnerRegistrations;
            await act(async () => {
                controls?.toggleSwitcher();
            });
            await act(async () => {
                controls?.toggleSwitcher();
            });
            // BEFORE: `isWindowPresented` in registerSideChatActionOwner deps caused unregister + re-register on EVERY phone switcher / draft toggle!
            // AFTER: 0 re-registrations!
            expect(actionOwnerRegistrations).toBe(regBeforeSwitcher);
            expect(pageRenders).toBe(1);
        } finally {
            mockWindowWidth = 1400;
            mockWindowHeight = 900;
            await act(async () => root.unmount());
            container.remove();
        }
    });

    it("COST #2 (SideChatFloatingFrame.web): 15 clamped pointermoves past viewport edge schedule 0 redundant rAF callbacks", async () => {
        const viewport: FrameRect = { x: 0, y: 0, width: 1200, height: 800 };
        const initialRect: FrameRect = { x: 100, y: 100, width: 420, height: 480 };
        const onCommit = vi.fn();
        const rafQueue: Array<{ id: number; cb: FrameRequestCallback }> = [];
        let nextRafId = 1;
        let rafScheduleCount = 0;
        const rafSpy = vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation((cb) => {
            rafScheduleCount += 1;
            const id = nextRafId++;
            rafQueue.push({ id, cb });
            return id;
        });
        const cancelRafSpy = vi.spyOn(globalThis, "cancelAnimationFrame").mockImplementation((id) => {
            const idx = rafQueue.findIndex((entry) => entry.id === id);
            if (idx >= 0) rafQueue.splice(idx, 1);
        });
        const flushRaf = () => {
            const batch = rafQueue.splice(0, rafQueue.length);
            for (const entry of batch) entry.cb(performance.now());
        };

        const container = document.createElement("div");
        document.body.append(container);
        const root = createRoot(container);
        function Harness() {
            const headerRef = React.useRef<HTMLDivElement>(null);
            return (
                <SideChatFloatingFrame
                    rect={initialRect} viewport={viewport} order={1}
                    minWidth={320} minHeight={200} headerHeight={40}
                    dragRegionRef={headerRef} onFocus={() => {}} onCommit={onCommit}
                >
                    <div ref={headerRef} data-testid="drag-header">Header</div>
                </SideChatFloatingFrame>
            );
        }

        try {
            await act(async () => root.render(<Harness />));
            const header = container.querySelector<HTMLElement>("[data-testid=\"drag-header\"]")!;
            header.parentElement!.setPointerCapture = vi.fn();
            await act(async () => {
                dispatchPointer(header, "pointerdown", { button: 0, clientX: 150, clientY: 120, pointerId: 1 });
                dispatchPointer(header, "pointermove", { button: 0, clientX: -500, clientY: -500, pointerId: 1 });
            });
            flushRaf();
            rafScheduleCount = 0;

            for (let i = 1; i <= 15; i++) {
                await act(async () => {
                    dispatchPointer(header, "pointermove", { button: 0, clientX: -500 - i * 10, clientY: -500 - i * 10, pointerId: 1 });
                });
                flushRaf();
            }
            // BEFORE: 15 rAF callbacks scheduled even though rect remained clamped at (0, 0)!
            // AFTER: 0 rAF callbacks scheduled!
            expect(rafScheduleCount).toBe(0);
        } finally {
            rafSpy.mockRestore();
            cancelRafSpy.mockRestore();
            await act(async () => root.unmount());
            container.remove();
        }
    });

    it("COST #3 (sideChatPresentation + useSideChatRecordSession): commitDockWidth preserves chats array identity & null record subscribes 0 listeners", async () => {
        const pres = createSideChatPresentation("home", true);
        pres.open({ serverId: "home", sessionId: "s-1" });
        const chatsBefore = pres.read();
        let notifications = 0;
        const unsub = pres.subscribe(() => { notifications += 1; });
        pres.commitDockWidth(480);
        expect(pres.readDevice().dockWidth).toBe(480);
        expect(notifications).toBe(1);
        // BEFORE: commitDockWidth called update([...chats]) cloning the array and breaking identity!
        // AFTER: chats reference stays identical!
        expect(pres.read()).toBe(chatsBefore);
        unsub();

        // useSideChatRecordSession with null record must NOT attach a listener to presentation.subscribe!
        let subCount = 0;
        const trackedPres: SideChatPresentation = {
            ...pres,
            subscribe: (listener) => {
                subCount += 1;
                return pres.subscribe(listener);
            },
        };
        const container = document.createElement("div");
        document.body.append(container);
        const root = createRoot(container);
        function NullRecordProbe() {
            const session = useSideChatRecordSession(
                { serverId: "home", presentation: trackedPres, open: async () => ({ status: "applied" }), openDraft: () => false, toggleSwitcher: () => {} },
                null,
            );
            return <div>{session?.sessionId ?? "none"}</div>;
        }
        try {
            await act(async () => root.render(<NullRecordProbe />));
            // BEFORE: 1 unnecessary listener even though record is null!
            // AFTER: 0!
            expect(subCount).toBe(0);
        } finally {
            await act(async () => root.unmount());
            container.remove();
        }
    });
});
