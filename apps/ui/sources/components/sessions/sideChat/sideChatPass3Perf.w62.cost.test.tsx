/** @vitest-environment jsdom */
import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";

const insetListeners = new Set<() => void>();
let mockInsetTop = 0;
let lifetimeCurrent = true;

function triggerInsetChange(top: number) {
    mockInsetTop = top;
    for (const listener of [...insetListeners]) listener();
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
vi.mock("@/sync/store/hooks", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/sync/store/hooks")>();
    const lifetime = { scope: { serverId: "home", accountId: "acct-1" }, isCurrent: () => lifetimeCurrent };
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
import { useEntityDragDropRuntime } from "@/components/ui/treeDragDrop";
import * as sideChatEntityDrop from "./sideChatEntityDrop";

describe("W62-DND-SC-P3 Side-Chat Pass #3 Perf & QA Cost Contracts", () => {
    it("COST #7 (SideChatHost launcher drop target): memoizes drop target across 15 inset updates & propagates lifetime.isCurrent() on scope retirement", async () => {
        mockInsetTop = 0;
        lifetimeCurrent = true;
        const runtime = useEntityDragDropRuntime();
        const createTargetSpy = vi.spyOn(sideChatEntityDrop, "createSideChatLauncherDropTarget");
        const container = document.createElement("div");
        document.body.append(container);
        const root = createRoot(container);
        const scope = { serverId: "home", accountId: "acct-1" };

        const retireSource = runtime.registerSource({
            id: "session-drag-w62-sc",
            scope,
            isCurrent: () => true,
            getItem: () => ({ kind: "session", scope, address: { serverId: "home", sessionId: "s-drop" } }),
        });

        try {
            await act(async () => {
                root.render(
                    <SideChatHost enabled>
                        <div data-testid="app-body">body</div>
                    </SideChatHost>,
                );
            });
            expect(createTargetSpy).toHaveBeenCalledTimes(1);
            const registeredTarget = createTargetSpy.mock.results[0]?.value as { isCurrent?: () => boolean };
            expect(registeredTarget?.isCurrent?.()).toBe(true);

            // QA contract: when Home/Account lifetime retires before React unmount, launcher drop target immediately reports isCurrent() === false!
            lifetimeCurrent = false;
            expect(registeredTarget?.isCurrent?.()).toBe(false);
            // Destinations for this session must not include the retired launcher target!
            expect(runtime.getDestinations("session-drag-w62-sc")).toHaveLength(0);
            lifetimeCurrent = true;
            expect(runtime.getDestinations("session-drag-w62-sc").length).toBeGreaterThanOrEqual(1);

            // Perf contract: 15 safe-area inset updates must NOT re-render SideChatLauncherDropTarget (0 extra getSnapshot reads from it)!
            const snapSpy = vi.spyOn(runtime, "getSnapshot");
            await act(async () => {
                for (let i = 1; i <= 15; i++) {
                    triggerInsetChange(i * 2);
                }
            });
            // BEFORE: SideChatLauncherDropTarget was unmemoized -> re-rendered 15 times -> called useEntityDropTargetState -> runtime.getSnapshot() 15+ times!
            // AFTER: 0 re-renders of SideChatLauncherDropTarget!
            expect(snapSpy).toHaveBeenCalledTimes(0);
            snapSpy.mockRestore();
        } finally {
            mockInsetTop = 0;
            lifetimeCurrent = true;
            retireSource();
            await act(async () => root.unmount());
            container.remove();
            createTargetSpy.mockRestore();
        }
    });
});
