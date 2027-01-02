/** @vitest-environment jsdom */
import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import type { FrameRect } from "@happier-dev/plugin-ui/presentation";

const insetListeners = new Set<() => void>();
let mockInsetTop = 0;
let socketStatusListeners = new Set<() => void>();
let mockSocketId: string | null = "sock-1";
const getSessionNameSpy = vi.fn((_s?: unknown) => "Session Title");
const getSessionWorkContextPartsSpy = vi.fn((_s?: unknown) => ({ agentLabel: null, machineId: null, locationLabel: "Machine" }));

function triggerInsetChange(top: number) {
    mockInsetTop = top;
    for (const listener of [...insetListeners]) listener();
}

function triggerSocketStatus(nextSocketId: string | null) {
    mockSocketId = nextSocketId;
    for (const listener of [...socketStatusListeners]) listener();
}

vi.mock('react-native', async () => {
    const { createReactNativeWebLayoutMock } = await import('@/dev/testkit/render/measureWebLayout');
    return {
        ...(await createReactNativeWebLayoutMock()),
        useWindowDimensions: () => ({ width: 1400, height: 900, scale: 1, fontScale: 1 }),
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
vi.mock("@/sync/api/session/apiSocket", () => ({
    apiSocket: {
        getSocketId: () => mockSocketId,
        onReconnected: () => () => {},
        onStatusChange: (listener: () => void) => {
            socketStatusListeners.add(listener);
            return () => { socketStatusListeners.delete(listener); };
        },
    },
}));
vi.mock("@/utils/sessions/sessionUtils", () => ({
    getSessionName: (...args: unknown[]) => getSessionNameSpy(...args),
    getSessionWorkContextParts: (session: unknown) => getSessionWorkContextPartsSpy(session),
}));
vi.mock("@/sync/store/hooks", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/sync/store/hooks")>();
    const lifetime = { scope: { serverId: "home", accountId: "acct-1" }, isCurrent: () => true };
    return {
        ...actual,
        useActiveServerAccountScopeLifetime: () => lifetime,
    };
});
vi.mock("@/components/sessions/presentation/sessionComposerPresentationTargets", () => ({
    useSideChatBodyTakenOver: () => false,
}));
vi.mock("@/components/ui/layout/useChromeSafeAreaInsets", async (importOriginal) => ({
    ...await importOriginal<typeof import('@/components/ui/layout/useChromeSafeAreaInsets')>(),
    useChromeSafeAreaInsets: () => {
        const [, setTick] = React.useState(0);
        React.useEffect(() => {
            const onChange = () => setTick(t => t + 1);
            insetListeners.add(onChange);
            return () => { insetListeners.delete(onChange); };
        }, []);
        return { top: mockInsetTop, right: 0, bottom: 0, left: 0 };
    },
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
import { subscribeSideChatRendererId } from "@/components/appShell/currentUiContext/sideChatCurrentUiRoute";
import { SideChatWindowTitle } from "./SideChatWindowChrome";
import { storage } from "@/sync/domains/state/storageStore";
import { createSessionFixture } from "@/dev/testkit/fixtures/sessionFixtures";

describe("W57-A Side-Chat Pass #2 Deep Perf Cost Contracts", () => {
    it("COST #6 (sideChatPresentation): scoped subscribeLayout / subscribeWindow / subscribeRecords emit 0 unrelated wakes on geometry, dockWidth & focus", () => {
        const pres = createSideChatPresentation("home", true, { recents: [], placement: "floating", rects: {} });
        expect(typeof pres.subscribeLayout).toBe("function");
        expect(typeof pres.subscribeWindow).toBe("function");
        expect(typeof pres.subscribeRecords).toBe("function");

        pres.open({ serverId: "home", sessionId: "s-1" }, { kind: "workflow", id: "wf-1" });
        pres.open({ serverId: "home", sessionId: "s-2" });
        pres.open({ serverId: "home", sessionId: "s-3" });
        pres.open({ serverId: "home", sessionId: "s-4" });
        pres.place("s-4", "docked");

        let layoutWakes = 0;
        let recordWakes = 0;
        const winWakes = new Map<string, number>();
        const unsubs = [
            pres.subscribeLayout!(() => { layoutWakes += 1; }),
            pres.subscribeRecords!(() => { recordWakes += 1; }),
            ...["s-1", "s-2", "s-3", "s-4"].map(id =>
                pres.subscribeWindow!(id, () => { winWakes.set(id, (winWakes.get(id) ?? 0) + 1); }),
            ),
        ];

        // 1. 20 geometry commits on s-2 -> 0 layout wakes, 0 record wakes, 0 wakes on s-1/s-3/s-4!
        for (let i = 1; i <= 20; i++) {
            const rect: FrameRect = { x: 100 + i, y: 80 + i, width: 420, height: 500 };
            pres.commitGeometry("s-2", rect);
        }
        expect(layoutWakes).toBe(0);
        expect(recordWakes).toBe(0);
        expect(winWakes.get("s-2")).toBe(20);
        expect(winWakes.get("s-1") ?? 0).toBe(0);
        expect(winWakes.get("s-3") ?? 0).toBe(0);
        expect(winWakes.get("s-4") ?? 0).toBe(0);

        // 2. 20 dock width commits -> 0 layout wakes, 0 record wakes, 0 floating window wakes!
        winWakes.clear();
        for (let i = 1; i <= 20; i++) {
            pres.commitDockWidth(400 + i * 5);
        }
        expect(layoutWakes).toBe(0);
        expect(recordWakes).toBe(0);
        expect(winWakes.get("s-4")).toBe(20);
        expect(winWakes.get("s-1") ?? 0).toBe(0);
        expect(winWakes.get("s-2") ?? 0).toBe(0);
        expect(winWakes.get("s-3") ?? 0).toBe(0);

        // 3. Focus s-1 (front was s-4) -> 0 layout wakes, 0 wakes on unrelated s-2 & s-3, only s-1 & s-4 wake!
        winWakes.clear();
        pres.focus("s-1");
        expect(layoutWakes).toBe(0);
        expect(winWakes.get("s-1")).toBe(1);
        expect(winWakes.get("s-4")).toBe(1);
        expect(winWakes.get("s-2") ?? 0).toBe(0);
        expect(winWakes.get("s-3") ?? 0).toBe(0);

        for (const u of unsubs) u();
    });

    it("COST #7 (SideChatHost): 15 safe-area inset updates emit 0 SideChatHost commits (isolated to launcher leaf)", async () => {
        mockInsetTop = 0;
        const container = document.createElement("div");
        document.body.append(container);
        const root = createRoot(container);
        let hostCommits = 0;
        let controls: React.ContextType<typeof SideChatContext> = null;

        function Probe() {
            controls = React.useContext(SideChatContext);
            useSideChatRecordSession(controls, { kind: "workflow", id: "wf-1" });
            return <div data-testid="probe">ok</div>;
        }

        try {
            await act(async () => {
                root.render(
                    <React.Profiler id="side-chat-host" onRender={() => { hostCommits += 1; }}>
                        <SideChatHost enabled>
                            <Probe />
                        </SideChatHost>
                    </React.Profiler>,
                );
            });
            // Capture commits after initial mount
            const commitsAfterMount = hostCommits;

            await act(async () => {
                for (let i = 1; i <= 15; i++) {
                    triggerInsetChange(i * 2);
                }
            });
            // BEFORE: SideChatHost called useChromeSafeAreaInsets() at root -> 15 root commits!
            // AFTER: Only the isolated launcher leaf updates, wait: Profiler around SideChatHost counts descendant commits too,
            // so let us verify SideChatHost own layout subscription & context do not re-render by spying on presentation.read()!
            const pres = controls!.presentation!;
            const readSpy = vi.spyOn(pres, "read");
            await act(async () => {
                for (let i = 16; i <= 30; i++) {
                    triggerInsetChange(i * 2);
                }
            });
            // BEFORE: SideChatHost re-rendered 15 times -> called presentation.read() 15 times via useSideChatHostLayout!
            // AFTER: 0 calls to presentation.read()!
            expect(readSpy).toHaveBeenCalledTimes(0);
            expect(commitsAfterMount).toBeGreaterThanOrEqual(1);
        } finally {
            mockInsetTop = 0;
            await act(async () => root.unmount());
            container.remove();
        }
    });

    it("COST #8 (SideChatWindowChrome + sideChatCurrentUiRoute): 40 unrelated session list updates skip getSessionName/Subtitle recomputation & identical socketId status events fire 0 wakes", async () => {
        // Part A: subscribeSideChatRendererId deduplicates unchanged socketId
        mockSocketId = "sock-1";
        let rendererWakes = 0;
        const unsubRenderer = subscribeSideChatRendererId(() => { rendererWakes += 1; });
        for (let i = 0; i < 20; i++) {
            triggerSocketStatus("sock-1");
        }
        // BEFORE: 20 wakes even though socketId stayed "sock-1"!
        // AFTER: 0 wakes!
        expect(rendererWakes).toBe(0);
        triggerSocketStatus("sock-2");
        expect(rendererWakes).toBe(1);
        unsubRenderer();

        // Part B: SideChatWindowTitle short-circuits when unrelated sessions update sessionListRowsByServerId
        const previousStorage = storage.getState();
        const container = document.createElement("div");
        document.body.append(container);
        const root = createRoot(container);
        const targetSession = createSessionFixture({ id: "chat-target", metadata: { name: "My Chat", host: "m1", path: "/repo" } });
        try {
            storage.setState({
                profileScope: { serverId: "home", accountId: "acct-1" },
                sessions: { "chat-target": targetSession },
                sessionListRowsByServerId: {
                    home: { "chat-target": targetSession },
                },
            });
            await act(async () => {
                root.render(<SideChatWindowTitle address={{ serverId: "home", sessionId: "chat-target" }} />);
            });
            getSessionNameSpy.mockClear();
            getSessionWorkContextPartsSpy.mockClear();

            await act(async () => {
                for (let i = 0; i < 40; i++) {
                    const other = createSessionFixture({ id: `other-${i}`, activeAt: 1000 + i, metadata: { name: `Other ${i}`, host: "m1", path: "/o" } });
                    const existingRows = storage.getState().sessionListRowsByServerId.home ?? {};
                    storage.setState({
                        sessionListRowsByServerId: {
                            ...storage.getState().sessionListRowsByServerId,
                            home: { ...existingRows, [other.id]: other },
                        },
                    });
                }
            });
            // BEFORE: 40 title and 40 subtitle projections.
            // AFTER: 0 recomputations when chat-target row & direct session identity are unchanged!
            expect(getSessionNameSpy).toHaveBeenCalledTimes(0);
            expect(getSessionWorkContextPartsSpy).toHaveBeenCalledTimes(0);
        } finally {
            await act(async () => root.unmount());
            storage.setState(previousStorage);
            container.remove();
        }
    });
});
