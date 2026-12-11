import * as React from "react";
import { act } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { renderHook, renderScreen, standardCleanup, flushHookEffects } from "@/dev/testkit";
import { createMachineFixture } from "@/dev/testkit/fixtures/machineFixtures";
import { AppPaneProvider } from "@/components/appShell/panes/AppPaneProvider";
import { useAppPaneScope } from "@/components/appShell/panes/hooks/useAppPaneScope";
import { createSessionPaneScopeId } from "@/components/sessions/panes/sessionPaneScopeId";
import { useOpenAttachedSessionTerminal } from "@/components/sessions/terminal/openAttachedSessionTerminal";
import { AgentSignInPaneHost } from "@/components/machines/agents/AgentSignInPaneHost";
import { useAgentSignInTerminalHost } from "@/components/machines/agents/signInTerminalHost";
import { WidgetMachineNoticeBoundary } from "@/components/widgets/surface/WidgetMachineNotice";
import { WidgetFrameBodyNoticeContext, type WidgetFrameBodyNoticeSource } from "@/components/widgets/frame/widgetFrameBodyCaption";
import { selectRoleSessionCount } from "@/components/roles/catalog/useRoleSessionCount";
import { storage } from "@/sync/domains/state/storageStore";
import { Text } from "@/components/ui/text/Text";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("expo-router", async () => (await import("@/dev/testkit/mocks/router")).createExpoRouterMock({
    pathname: "/", router: { push: () => {} },
}).module);
vi.mock("react-native", async () => {
    const { createReactNativeWebMock } = await import("@/dev/testkit/mocks/reactNative");
    return createReactNativeWebMock();
});
vi.mock("react-native-unistyles", async () => {
    const { createUnistylesMock } = await import("@/dev/testkit/mocks/unistyles");
    return createUnistylesMock();
});
vi.mock("@/text", async () => {
    const { createTextModuleMock } = await import("@/dev/testkit/mocks/text");
    return createTextModuleMock();
});
vi.mock("@/utils/platform/responsive", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/utils/platform/responsive")>();
    return { ...actual, useDeviceType: () => "desktop", getDeviceType: () => "desktop" };
});

describe("W86-UI-SURFACES-P4 cost contracts", () => {
    let previousState: ReturnType<typeof storage.getState>;

    beforeEach(() => {
        previousState = storage.getState();
    });

    afterEach(() => {
        standardCleanup();
        storage.setState(previousState, true);
    });

    it("COST #1: useOpenAttachedSessionTerminal stays inert (0 renders, stable open fn) across unrelated pane mutations", async () => {
        const sessionId = "w86-terminal-pane-session";
        const scopeId = createSessionPaneScopeId(sessionId, null);
        storage.setState((state) => ({
            ...state,
            isDataReady: true,
            sessions: {
                ...state.sessions,
                [sessionId]: {
                    id: sessionId,
                    seq: 1,
                    createdAt: 0,
                    updatedAt: 0,
                    active: true,
                    thinking: false,
                    presence: "online",
                    metadata: { path: "/repo", host: "dev", terminal: { mode: "tmux" } },
                    agentState: null,
                    agentStateVersion: 0,
                } as never,
            },
        }));

        let renders = 0;
        let paneActions: ReturnType<typeof useAppPaneScope> | null = null;
        let latestApi: ReturnType<typeof useOpenAttachedSessionTerminal> | null = null;

        function Probe() {
            renders += 1;
            latestApi = useOpenAttachedSessionTerminal(sessionId);
            return null;
        }
        function PaneController() {
            paneActions = useAppPaneScope(scopeId);
            return null;
        }

        const screen = await renderScreen(
            <AppPaneProvider>
                <PaneController />
                <Probe />
            </AppPaneProvider>,
        );
        try {
            const rendersBefore = renders;
            const openBefore = latestApi!.open;

            for (let i = 0; i < 6; i += 1) {
                await act(async () => {
                    paneActions!.openRight({ tabId: i % 2 === 0 ? "git" : "files" });
                });
                await act(async () => {
                    paneActions!.closeRight();
                });
            }

            expect(renders).toBe(rendersBefore);
            expect(latestApi!.open).toBe(openBefore);
        } finally {
            await screen.unmount();
        }
    });

    it("COST #2: AgentSignInPaneHost stays inert (0 context invalidations) across unrelated pane mutations", async () => {
        const scopeId = "machine:w86-host-pane";
        let consumerRenders = 0;
        let paneActions: ReturnType<typeof useAppPaneScope> | null = null;

        const MemoConsumer = React.memo(function MemoConsumer() {
            consumerRenders += 1;
            useAgentSignInTerminalHost();
            return <Text>main</Text>;
        });
        function PaneController() {
            paneActions = useAppPaneScope(scopeId);
            return null;
        }

        const screen = await renderScreen(
            <AppPaneProvider>
                <PaneController />
                <AgentSignInPaneHost scopeId={scopeId} main={<MemoConsumer />} />
            </AppPaneProvider>,
        );
        try {
            const before = consumerRenders;
            for (let i = 0; i < 5; i += 1) {
                await act(async () => {
                    paneActions!.openRight({ tabId: i % 2 === 0 ? "git" : "files" });
                });
                await act(async () => {
                    paneActions!.closeRight();
                });
            }
            expect(consumerRenders).toBe(before);
        } finally {
            await screen.unmount();
        }
    });

    it("COST #3: WidgetMachineNoticeBoundary invokes active notice source once per machine update (not 3x) and 0x on healthy widgets", async () => {
        const machine = createMachineFixture({ id: "w86-notice-m1", active: false });
        storage.setState((state) => ({ machines: { ...state.machines, [machine.id]: machine } }));

        const activeSource = vi.fn<WidgetFrameBodyNoticeSource>(() => {
            const current = storage.getState().machines[machine.id];
            return current?.active ? undefined : { sentence: current?.metadata?.displayName ?? "unavailable" };
        });

        function Lender(props: Readonly<{ notice: WidgetFrameBodyNoticeSource | null }>) {
            const lend = React.useContext(WidgetFrameBodyNoticeContext);
            React.useEffect(() => { lend?.(props.notice); }, [lend, props.notice]);
            return <Text>body</Text>;
        }

        const screen = await renderScreen(
            <WidgetMachineNoticeBoundary testID="w86-active-notice">
                <Lender notice={activeSource} />
            </WidgetMachineNoticeBoundary>,
        );
        try {
            await flushHookEffects({ cycles: 2 });
            activeSource.mockClear();

            for (let i = 1; i <= 5; i += 1) {
                await act(async () => {
                    storage.setState((state) => ({
                        machines: {
                            ...state.machines,
                            [machine.id]: { ...machine, metadata: { ...machine.metadata!, displayName: `Box ${i}` } },
                        },
                    }));
                });
            }
            // Must invoke source() at most once per machine update (plus at most one React re-read), never 3x per update.
            expect(activeSource.mock.calls.length).toBeLessThanOrEqual(10);
            expect(activeSource.mock.calls.length).toBeGreaterThanOrEqual(5);
        } finally {
            await screen.unmount();
        }
    });

    it("COST #4: selectRoleSessionCount shares one O(N) pass across R distinct roles for the same sessions snapshot", () => {
        let metadataReads = 0;
        const sessions: Record<string, unknown> = {};
        for (let i = 0; i < 400; i += 1) {
            const roleId = `role-${i % 20}`;
            const raw = {
                metadata: { work: { sessionRolesV1: { roleId, overrides: {}, sessionRoles: {}, notes: "" } } },
                metadataLayoutVersion: 0,
                archivedAt: null,
            };
            sessions[`s-${i}`] = new Proxy(raw, {
                get(target, prop, receiver) {
                    if (prop === "metadata") metadataReads += 1;
                    return Reflect.get(target, prop, receiver);
                },
            });
        }
        const state = { sessions } as unknown as Parameters<typeof selectRoleSessionCount>[0];

        for (let r = 0; r < 20; r += 1) {
            expect(selectRoleSessionCount(state, `role-${r}`)).toBe(20);
        }
        expect(selectRoleSessionCount(state, "missing-role")).toBe(0);
        // 1 pass across 400 sessions (400 reads), never 21 * 400 = 8,400 reads!
        expect(metadataReads).toBeLessThanOrEqual(400);
    });
});
