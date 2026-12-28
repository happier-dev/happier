import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { createSessionFixture, createSessionListRenderableSessionFixture, renderScreen } from '@/dev/testkit';
import { buildSessionNavigationCursor } from '@/sync/domains/session/navigation/sessionNavigationCursor';
import { clearSessionNavigationCursor, publishSessionNavigationCursor } from '@/sync/domains/session/navigation/sessionNavigationCursorStore';
import { buildServerScopedSessionKey } from '@/sync/domains/session/navigation/sessionNavigationOrder';
import { rememberSessionVisit, sessionMruState } from '@/sync/domains/session/navigation/recentSessions';
import type { CustomModalConfig } from '@/modal/types';
import { SessionSwitcherBand, useSessionSwitcherBand } from './SessionSwitcherBand';
import { SessionSwitcherContent } from './SessionSwitcherContent';
import { SESSION_SWITCHER_ROW_TEST_ID } from './SessionSwitcherPanel';
import { resetSessionSwitcherStateForTests, SessionCockpitChromeRegistryProvider } from '@/components/workspaceCockpit/session/SessionCockpitChromeRegistry';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { ModalProvider, useModal } from '@/modal/ModalProvider';
import { storage } from '@/sync/domains/state/storageStore';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverProfiles';
import '@/sync/syncEngine';

vi.mock('react-native', async () => {
    const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
    const phoneWindow = { width: 390, height: 844, scale: 3, fontScale: 1 };
    return createReactNativeNativeMock({ platformOS: 'ios' }, {
        Dimensions: { get: () => phoneWindow },
        useWindowDimensions: () => phoneWindow,
    });
});
const navigate = vi.hoisted(() => vi.fn());
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ router: { navigate } }).module;
});

describe('phone session gestures under a modal', () => {
    it('disables the real band while a stage owns the phone and restores it after closing', async () => {
        const previousSettings = storage.getState().settings;
        storage.setState({ settings: { ...previousSettings,
            sessionCockpitSwipeNavigationEnabled: true,
            sessionSwitcherDragUpEnabled: true,
            sessionSwitcherFlickEnabled: true,
            sessionSwitcherHoldToDockEnabled: true,
        } });
        let modal!: ReturnType<typeof useModal>;
        function ModalControls() { modal = useModal(); return null; }
        function StageBody() { return null; }
        let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
        try {
            screen = await renderScreen(<InjectedAuthProvider credentials={null}>
                <ModalProvider>
                    <ModalControls />
                    <SessionCockpitChromeRegistryProvider>
                        <SessionSwitcherBand sessionId="session" serverId="server"><React.Fragment /></SessionSwitcherBand>
                    </SessionCockpitChromeRegistryProvider>
                </ModalProvider>
            </InjectedAuthProvider>);
            const gestures = () => screen!.findByType('GestureDetector').props.gesture.gestures as { __config: { enabled: boolean } }[];
            expect(gestures().every(gesture => gesture.__config.enabled)).toBe(true);
            const stageModal = { type: 'custom', component: StageBody, chrome: { kind: 'stage' } } satisfies Omit<CustomModalConfig, 'id'>;
            await act(async () => { modal.showModal(stageModal); });
            expect(gestures().every(gesture => !gesture.__config.enabled)).toBe(true);
            await act(async () => { modal.hideAllModals(); });
            expect(gestures().every(gesture => gesture.__config.enabled)).toBe(true);
        } finally {
            await screen?.unmount();
            storage.setState({ settings: previousSettings });
        }
    });
});

function SwitcherHarness({ sessionId, serverId = 'server', band = true }: Readonly<{ sessionId: string; serverId?: string; band?: boolean }>) {
    function Dock() {
        const controls = useSessionSwitcherBand();
        return React.createElement('Dock' as never, { testID: 'dock', onPress: controls?.dock });
    }
    return <InjectedAuthProvider credentials={null}>
        <ModalProvider>
            <SessionCockpitChromeRegistryProvider>
                <SessionSwitcherContent key={sessionId}>{null}</SessionSwitcherContent>
                {band ? <SessionSwitcherBand sessionId={sessionId} serverId={serverId}><Dock /></SessionSwitcherBand> : null}
            </SessionCockpitChromeRegistryProvider>
        </ModalProvider>
    </InjectedAuthProvider>;
}

function readStyle(style: unknown): Record<string, unknown> {
    if (Array.isArray(style)) return Object.assign({}, ...style.map(readStyle));
    return style && typeof style === 'object' ? style as Record<string, unknown> : {};
}

it('restores motion when Back leaves a docked switcher and the next Session opens', async () => {
    const screen = await renderScreen(<SwitcherHarness sessionId="first" />);
    const transform = () => readStyle(screen.findHostByTestId('session-cockpit-swipe-content')!.props.style).transform;
    try {
        expect(transform()).toEqual([{ translateY: 0 }, { scale: 1 }]);
        await screen.pressByTestIdAsync('dock');
        await screen.update(<SwitcherHarness sessionId="first" />);
        expect(transform()).not.toEqual([{ translateY: 0 }, { scale: 1 }]);
        await screen.update(<SwitcherHarness sessionId="first" band={false} />);
        await screen.update(<SwitcherHarness sessionId="second" />);
        expect(transform()).toEqual([{ translateY: 0 }, { scale: 1 }]);
        await screen.pressByTestIdAsync('dock');
        expect(screen.findHostByTestId('session-switcher-panel')).not.toBeNull();
    } finally { await screen.unmount(); resetSessionSwitcherStateForTests(); }
});

it.each(['list', 'recent'] as const)('shows and opens late rows in the docked %s switcher', async (source) => {
    const previous = storage.getState();
    const serverId = getActiveServerSnapshot().serverId;
    const sessions = Array.from({ length: 31 }, (_, i) => createSessionFixture({
        id: `session-${i}`, serverId, metadata: { name: `Session ${i}`, path: '/work', host: 'dev' },
    }));
    storage.setState({
        sessions: Object.fromEntries(sessions.map(session => [session.id, session])),
        settings: { ...previous.settings, sessionSwitcherDragUpSource: source },
    });
    if (source === 'list') {
        publishSessionNavigationCursor(buildSessionNavigationCursor({
            identity: { origin: 'session-list', sourceScopeKey: 'switcher', storageKind: 'all' },
            items: sessions.map(session => ({ type: 'session', sessionId: session.id, serverId })), nowMs: 0,
        })!);
    } else {
        storage.setState({
            sessionListRowsByServerId: { [serverId]: Object.fromEntries(sessions.map(session => [
                session.id, createSessionListRenderableSessionFixture({ id: session.id, metadata: session.metadata }),
            ])) },
        });
        for (const session of [...sessions].reverse()) rememberSessionVisit(buildServerScopedSessionKey(session.id, serverId));
    }
    navigate.mockClear();
    const screen = await renderScreen(<SwitcherHarness sessionId="session-0" serverId={serverId} />);
    try {
        await screen.pressByTestIdAsync('dock');
        const rows = screen.findAll(node => typeof node.type === 'string' && node.props.testID === SESSION_SWITCHER_ROW_TEST_ID)
            .filter(row => row.findAll(node => typeof node.type === 'string' && node.props.accessibilityRole === 'button').length > 0);
        const row = (i: number) => rows.find(row => row.findAll(node => typeof node.type === 'string'
            && node.props.accessibilityLabel === `Session ${i}`).length > 0)!;
        for (const i of [14, 23, 30]) expect(readStyle(row(i).props.style).opacity).toBe(1);
        const target = row(30).find(node => typeof node.type === 'string' && node.props.accessibilityLabel === 'Session 30');
        await act(async () => target.props.onPress());
        await vi.waitFor(() => expect(navigate).toHaveBeenLastCalledWith(
            `/session/session-30?serverId=${encodeURIComponent(serverId)}`, expect.any(Object),
        ));
    } finally {
        await screen.unmount();
        resetSessionSwitcherStateForTests();
        clearSessionNavigationCursor();
        sessionMruState.remove('order');
        storage.setState(previous, true);
    }
});
