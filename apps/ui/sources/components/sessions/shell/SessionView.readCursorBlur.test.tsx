import * as React from 'react';
import { createReactNavigationNativeMock } from '@/dev/testkit/mocks/reactNavigation';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi, type MockInstance } from 'vitest';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { renderScreen as renderCanonicalScreen } from '@/dev/testkit/render/renderScreen';
import 'fake-indexeddb/auto';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createSessionFixture, createSessionListRenderableSessionFixture, createSessionViewerFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installSessionShellCommonModuleMocks } from './sessionShellTestHelpers';


(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as any).__DEV__ = false;

let markSessionViewedSpy: MockInstance<typeof import('@/sync/sync')['sync']['markSessionViewed']>;
let refuseReadCursor = false;
/** A current Home answers with the reader's own projection; an older one with the position alone. */
let acknowledgeViewer = false;
const viewerAt = (lastViewedSessionSeq: number) => createSessionViewerFixture({
    readState: { state: 'tracking', lastViewedSessionSeq, unreadSince: null },
});
const readCursorRequests: Array<{ homeUrl: string; input: unknown }> = [];
const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
installDisconnectedServerSocketBoundary((socket, serverUrl) => {
    if (!serverUrl) throw new Error('Read-cursor transport fixture requires an explicit Home URL');
    vi.mocked(socket.connect).mockImplementation(() => {
        socket.connected = true;
        for (const listener of socket.listeners('connect')) listener();
        return socket;
    });
    vi.spyOn(socket, 'emitWithAck').mockImplementation(async (event: string, input: unknown) => {
        if (event === 'update-read-cursor') {
            readCursorRequests.push({ homeUrl: serverUrl, input });
            if (refuseReadCursor) throw new Error('Socket not connected');
            const { lastViewedSessionSeq } = input as { lastViewedSessionSeq: number };
            return { result: 'success', lastViewedSessionSeq, ...(acknowledgeViewer ? { viewer: viewerAt(lastViewedSessionSeq) } : {}) };
        }
        return { v: 1, ok: true, admittedSessionIds: [] };
    });
});
const sessionState = vi.hoisted(() => ({
    current: {
        id: 's1',
        serverId: 'server-1',
        seq: 2,
        presence: 'online',
        active: true,
        accessLevel: 'edit',
        modelMode: { defaultMode: 'build' },
        metadata: { machineId: 'm1', flavor: 'codex', version: '0.0.0', path: '/tmp', homeDir: '/tmp' },
        agentState: {},
    } as any,
}));
vi.mock('expo-linear-gradient', () => ({
    LinearGradient: 'LinearGradient',
}));
vi.mock('@expo/vector-icons', () => ({
    Ionicons: 'Ionicons',
    Octicons: 'Octicons',
}));
vi.mock('react-native-safe-area-context', async () => {
    const { createSafeAreaContextMock } = await import('@/dev/testkit/mocks/safeAreaContext');
    return createSafeAreaContextMock();
});

vi.mock('expo-router/build/react-navigation/native/index', () => ({
    ...createReactNavigationNativeMock(),
    useFocusEffect: () => {},
    useIsFocused: () => true,
}));



installSessionShellCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            useWindowDimensions: () => ({ width: 1200, height: 800 }),
            Platform: { OS: 'ios' },
        });
    },
    router: async () => {
        const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
        const routerMock = createExpoRouterMock({
            router: { push: vi.fn(), back: vi.fn(), setParams: vi.fn() },
            pathname: '/',
        });
        return routerMock.module;
    },
    storage: async importOriginal => importOriginal(),
});

vi.doUnmock('@/sync/domains/state/storage');
vi.doUnmock('@/hooks/session/useDraft');
vi.doUnmock('@/agents/registry/registryUiBehavior');
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { storage } = await import('@/sync/domains/state/storage');
let account: Awaited<ReturnType<typeof restoreServerAccountForTest>>;
let previousStorage: ReturnType<typeof storage.getState>;
function applyVisibleFixtureSeq(seq: number) {
    sessionState.current.seq = seq;
    storage.getState().applySessions([{ ...storage.getState().sessions.s1!, seq }]);
}
async function renderScreen(...args: Parameters<typeof renderCanonicalScreen>) {
    storage.getState().applySessions([createSessionFixture({ ...sessionState.current, accessLevel: 'owner', serverId: account.home.id })]);
    return renderCanonicalScreen(<InjectedAuthProvider credentials={account.credentials}>{args[0]}</InjectedAuthProvider>, args[1]);
}

describe('SessionView read cursor on blur', () => {
    beforeEach(async () => {
        previousStorage = storage.getState();
        await home.reset();
        const cursorHome = await home.addHome({ name: 'Cursor Home', serverUrl: 'https://server-1', accountId: 'account-a' });
        const previousHome = await home.addHome({ name: 'Previous Home', serverUrl: 'https://home-b', accountId: 'account-a', active: false });
        const nextHome = await home.addHome({ name: 'Next Home', serverUrl: 'https://home-a', accountId: 'account-a', active: false });
        for (const serverId of [cursorHome, previousHome, nextHome]) {
            // The snapshot lifecycle reads organization together with its list.
            for (const path of ['/v2/sessions', '/v2/sessions/active', '/v2/session-organization']) {
                const response = createEmptyAccountBootstrapHttpResponse(path);
                if (!response) throw new Error('Session bootstrap fixture unavailable');
                home.answer(serverId, path, { body: await response.json() });
            }
        }
        await loadSyncSingletonForTests();
        account = await restoreServerAccountForTest({ serverUrl: 'https://server-1', accountId: 'account-a',
            additionalRequestOrigins: ['https://home-b', 'https://home-a'], request: home.request,
        });
        await waitForHomeGovernance(() => {
            expect(storage.getState().profile.id).toBe('account-a');
            expect(storage.getState().isDataReady).toBe(true);
        });
        sessionState.current = createSessionFixture({ ...sessionState.current, serverId: account.home.id, accessLevel: 'owner', seq: 2 });
        storage.getState().applySessions([sessionState.current, createSessionFixture({ id: 's2', serverId: account.home.id, seq: 9 })]);
        storage.getState().applyServerScopedSessionListRows('home-b', [createSessionListRenderableSessionFixture({ id: 'same-session', seq: 2 })], { source: 'rowOnly', mode: 'append' });
        storage.setState({ isDataReady: true });
        const { sync } = await import('@/sync/sync');
        markSessionViewedSpy = vi.spyOn(sync, 'markSessionViewed');
        markSessionViewedSpy.mockClear();
        readCursorRequests.length = 0;
        refuseReadCursor = false;
        acknowledgeViewer = false;
    });

    afterEach(async () => {
        vi.useRealTimers();
        await standardCleanup();
        const { scmStatusSync } = await import('@/scm/scmStatusSync');
        scmStatusSync.stop('s1', account.home.id);
        markSessionViewedSpy.mockRestore();
        await account.dispose();
        await home.reset();
        storage.setState(previousStorage, true);
    });

    it('bounds the blur read mark to the seq visible when leaving the session', async () => {
        const { useSessionViewedLifecycle } = await import('./view/useSessionViewedLifecycle');
        const hook = await renderHook<null, Parameters<typeof useSessionViewedLifecycle>[0]>((props) => {
            useSessionViewedLifecycle(props);
            return null;
        }, {
            initialProps: {
                address: { serverId: 'server-1', sessionId: 's1' },
                visibleReadSeq: null,
                surfaceFocused: true,
            },
        });


        // The rows became visible just before leaving, so only the blur marks them.
        await hook.rerender({ address: { serverId: 'server-1', sessionId: 's1' }, visibleReadSeq: 2, surfaceFocused: true });
        expect(markSessionViewedSpy).not.toHaveBeenCalled();
        await hook.rerender({
            address: { serverId: 'server-1', sessionId: 's1' },
            visibleReadSeq: 2,
            surfaceFocused: false,
        });

        // Simulate a later assistant message landing after navigation away.
        applyVisibleFixtureSeq(4);
        await act(async () => {});

        expect(markSessionViewedSpy).toHaveBeenCalledTimes(1);
        expect(markSessionViewedSpy).toHaveBeenCalledWith({ serverId: 'server-1', sessionId: 's1' }, { sessionSeq: 2 });
        await waitForHomeGovernance(() => expect(readCursorRequests).toEqual([
            { homeUrl: 'https://server-1', input: { sid: 's1', lastViewedSessionSeq: 2 } },
        ]));
        expect(storage.getState().sessions.s1?.lastViewedSessionSeq).toBe(2);

        await hook.unmount();
    });

    it('keeps a deferred blur mark bound to the Home observed before focus changes', async () => {
        const { useSessionViewedLifecycle } = await import('./view/useSessionViewedLifecycle');
        const hook = await renderHook<null, Parameters<typeof useSessionViewedLifecycle>[0]>((props) => {
            useSessionViewedLifecycle(props);
            return null;
        }, {
            initialProps: {
                address: { serverId: 'home-b', sessionId: 'same-session' },
                visibleReadSeq: null,
                surfaceFocused: true,
            },
        });


        // The rows became visible just before leaving, so only the blur marks them.
        await hook.rerender({ address: { serverId: 'home-b', sessionId: 'same-session' }, visibleReadSeq: 2, surfaceFocused: true });
        expect(markSessionViewedSpy).not.toHaveBeenCalled();
        await hook.rerender({
            address: { serverId: 'home-a', sessionId: 'same-session' },
            visibleReadSeq: 9,
            surfaceFocused: false,
        });


        expect(markSessionViewedSpy).toHaveBeenCalledTimes(1);
        expect(markSessionViewedSpy).toHaveBeenCalledWith(
            { serverId: 'home-b', sessionId: 'same-session' },
            { sessionSeq: 2 },
        );
        await waitForHomeGovernance(() => expect(readCursorRequests).toEqual([
            { homeUrl: 'https://home-b', input: { sid: 'same-session', lastViewedSessionSeq: 2 } },
        ]));
        expect(storage.getState().sessionListRowsByServerId['home-b']?.['same-session']?.lastViewedSessionSeq).toBe(2);

        await hook.unmount();
    });

    it('uses the previous session seq when a focused session view switches sessions', async () => {
        const { useSessionViewedLifecycle } = await import('./view/useSessionViewedLifecycle');
        const hook = await renderHook<null, Parameters<typeof useSessionViewedLifecycle>[0]>((props) => {
            useSessionViewedLifecycle(props);
            return null;
        }, {
            initialProps: {
                address: { serverId: 'server-1', sessionId: 's1' },
                visibleReadSeq: 2,
                surfaceFocused: true,
            },
        });

        markSessionViewedSpy.mockClear();

        await hook.rerender({
            address: { serverId: 'server-1', sessionId: 's2' },
            visibleReadSeq: 9,
            surfaceFocused: true,
        });

        await act(async () => {});

        expect(markSessionViewedSpy).toHaveBeenCalledWith({ serverId: 'server-1', sessionId: 's1' }, { sessionSeq: 2 });
        expect(markSessionViewedSpy).toHaveBeenCalledWith({ serverId: 'server-1', sessionId: 's2' }, { sessionSeq: 9 });
        expect(markSessionViewedSpy).not.toHaveBeenCalledWith({ serverId: 'server-1', sessionId: 's1' }, { sessionSeq: 9 });

        await hook.unmount();
    });

    it('suppresses the focused seq-change mark when the current activation was manually held unread', async () => {
        const {
            getCurrentSessionViewingActivationId,
            holdManualUnreadForActivation,
            resetSessionManualUnreadHoldsForTests,
        } = await import('@/sync/domains/session/readState/sessionManualUnreadHold');
        resetSessionManualUnreadHoldsForTests();
        applyVisibleFixtureSeq(4);

        const { useSessionViewedLifecycle } = await import('./view/useSessionViewedLifecycle');
        const hook = await renderHook<null, Parameters<typeof useSessionViewedLifecycle>[0]>((props) => {
            useSessionViewedLifecycle(props);
            return null;
        }, {
            initialProps: {
                address: { serverId: 'server-1', sessionId: 's1' },
                visibleReadSeq: 4,
                surfaceFocused: true,
            },
        });

        markSessionViewedSpy.mockClear();

        const activationId = getCurrentSessionViewingActivationId('s1');
        holdManualUnreadForActivation({ sessionId: 's1', sessionSeq: 4, activationId });

        vi.useFakeTimers();
        try {
            await hook.rerender({
                address: { serverId: 'server-1', sessionId: 's1' },
                visibleReadSeq: 5,
                surfaceFocused: true,
            });

            await act(async () => {
                await vi.advanceTimersByTimeAsync(300);
            });
        } finally {
            vi.useRealTimers();
        }

        expect(markSessionViewedSpy).not.toHaveBeenCalled();

        await hook.unmount();
    });

    it('reschedules focused seq-change read marks after a transient visible seq reset', async () => {
        applyVisibleFixtureSeq(2);

        const initialHookProps: {
            address: { serverId: string; sessionId: string };
            visibleReadSeq: number | null;
            surfaceFocused: boolean;
        } = {
            address: { serverId: 'server-1', sessionId: 's1' },
            visibleReadSeq: 2,
            surfaceFocused: true,
        };
        const { useSessionViewedLifecycle } = await import('./view/useSessionViewedLifecycle');
        const hook = await renderHook<null, Parameters<typeof useSessionViewedLifecycle>[0]>((props) => {
            useSessionViewedLifecycle(props);
            return null;
        }, {
            initialProps: initialHookProps,
        });

        markSessionViewedSpy.mockClear();

        vi.useFakeTimers();
        try {
            await hook.rerender({
                address: { serverId: 'server-1', sessionId: 's1' },
                visibleReadSeq: 4,
                surfaceFocused: true,
            });
            await hook.rerender({
                address: { serverId: 'server-1', sessionId: 's1' },
                visibleReadSeq: null,
                surfaceFocused: true,
            });
            await hook.rerender({
                address: { serverId: 'server-1', sessionId: 's1' },
                visibleReadSeq: 4,
                surfaceFocused: true,
            });

            await act(async () => {
                await vi.advanceTimersByTimeAsync(300);
            });
        } finally {
            vi.useRealTimers();
        }

        expect(markSessionViewedSpy).toHaveBeenCalledTimes(1);
        expect(markSessionViewedSpy).toHaveBeenCalledWith({ serverId: 'server-1', sessionId: 's1' }, { sessionSeq: 4 });

        await hook.unmount();
    });

    it('bounds focused seq-change read marks to the seq that became visible', async () => {
        applyVisibleFixtureSeq(2);

        const { useSessionViewedLifecycle } = await import('./view/useSessionViewedLifecycle');
        const hook = await renderHook<null, Parameters<typeof useSessionViewedLifecycle>[0]>((props) => {
            useSessionViewedLifecycle(props);
            return null;
        }, {
            initialProps: {
                address: { serverId: 'server-1', sessionId: 's1' },
                visibleReadSeq: 2,
                surfaceFocused: true,
            },
        });

        markSessionViewedSpy.mockClear();

        vi.useFakeTimers();
        try {
            await hook.rerender({
                address: { serverId: 'server-1', sessionId: 's1' },
                visibleReadSeq: 4,
                surfaceFocused: true,
            });

            // A later completion/message reaches storage before the delayed mark fires.
            applyVisibleFixtureSeq(6);

            await act(async () => {
                await vi.advanceTimersByTimeAsync(300);
            });
        } finally {
            vi.useRealTimers();
        }

        expect(markSessionViewedSpy).toHaveBeenCalledTimes(1);
        expect(markSessionViewedSpy).toHaveBeenCalledWith({ serverId: 'server-1', sessionId: 's1' }, { sessionSeq: 4 });

        await hook.unmount();
    });

    it('sends the opened Home ready position when the active Home has the same Session id', async () => {
        const sessionId = 'same-session';
        storage.getState().applyServerScopedSessionListRows(account.home.id, [
            createSessionListRenderableSessionFixture({ id: sessionId, seq: 9, latestReadyEventSeq: 9 }),
        ], { source: 'rowOnly', mode: 'append' });
        storage.getState().applyServerScopedSessionListRows('home-b', [
            createSessionListRenderableSessionFixture({ id: sessionId, seq: 2, latestReadyEventSeq: 2 }),
        ], { source: 'rowOnly', mode: 'append' });
        storage.getState().applyMessagesLoaded(sessionId);
        const { useSessionVisibleReadSeq } = await import('@/sync/domains/state/storage');
        const { useSessionViewedLifecycle } = await import('./view/useSessionViewedLifecycle');
        const address = { serverId: 'home-b', sessionId };
        storage.getState().applySessions([createSessionFixture({ id: sessionId, serverId: account.home.id, seq: 9, latestReadyEventSeq: 9 })]);
        const hook = await renderHook(() => {
            const params = { serverId: address.serverId, sessionSeq: 2, latestTurnStatus: null };
            const visibleReadSeq = useSessionVisibleReadSeq(sessionId, params);
            useSessionViewedLifecycle({ address, visibleReadSeq, surfaceFocused: true });
        });
        try {
            await act(async () => {});
            expect(readCursorRequests).toEqual([]);
            await act(async () => storage.getState().applySessions([
                createSessionFixture({ id: sessionId, serverId: 'home-b', seq: 2, latestReadyEventSeq: 2 }),
            ]));
            await waitForHomeGovernance(() => expect(readCursorRequests).toEqual([
                { homeUrl: 'https://home-b', input: { sid: sessionId, lastViewedSessionSeq: 2 } },
            ]));
        } finally {
            await hook.unmount();
        }
    });

    it('does not mark a raw session seq before the visible seq is ready', async () => {
        applyVisibleFixtureSeq(10);

        const { useSessionViewedLifecycle } = await import('./view/useSessionViewedLifecycle');
        const hook = await renderHook<null, Parameters<typeof useSessionViewedLifecycle>[0]>((props) => {
            useSessionViewedLifecycle(props);
            return null;
        }, {
            initialProps: {
                address: { serverId: 'server-1', sessionId: 's1' },
                visibleReadSeq: null,
                surfaceFocused: true,
            },
        });

        await act(async () => {});

        expect(markSessionViewedSpy).not.toHaveBeenCalled();

        await hook.unmount();
    });

    /** The browser window: hidden or merely behind another one, and back in front. */
    async function viewSession(attended: boolean) {
        const listeners = new Map<string, Set<() => void>>();
        const page = { visibilityState: attended ? 'visible' : 'hidden', hasFocus: () => page.visibilityState === 'visible',
            addEventListener: (name: string, listener: () => void) => { listeners.set(name, (listeners.get(name) ?? new Set()).add(listener)); },
            removeEventListener: (name: string, listener: () => void) => { listeners.get(name)?.delete(listener); } };
        const { Platform } = await import('react-native');
        const os = Platform.OS;
        Reflect.set(Platform, 'OS', 'web');
        vi.stubGlobal('document', page);
        onTestFinished(() => { Reflect.set(Platform, 'OS', os); vi.unstubAllGlobals(); });
        const { useSessionViewedLifecycle } = await import('./view/useSessionViewedLifecycle');
        const props = (visibleReadSeq: number) => ({ address: { serverId: 'server-1', sessionId: 's1' }, visibleReadSeq, surfaceFocused: true });
        const hook = await renderHook((input: ReturnType<typeof props>) => { useSessionViewedLifecycle(input); return null; }, { initialProps: props(2) });
        const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 400)); });
        await settle();
        return {
            settle, unmount: hook.unmount,
            async show(visible: boolean) {
                page.visibilityState = visible ? 'visible' : 'hidden';
                await act(async () => { for (const listener of [...listeners.get('visibilitychange') ?? []]) listener(); });
                await settle();
            },
            async receive(seq: number) { applyVisibleFixtureSeq(seq); await hook.rerender(props(seq)); await settle(); },
        };
    }
    const markedSeqs = () => readCursorRequests.map(request => Reflect.get(Object(request.input), 'lastViewedSessionSeq'));

    it('leaves what arrives while the window is in the background unread, and marks it once on return', async () => {
        const view = await viewSession(true);
        expect(markedSeqs()).toEqual([2]);
        await view.show(false);
        await view.receive(4);
        expect(markedSeqs()).toEqual([2]);
        await view.show(true);
        expect(markedSeqs()).toEqual([2, 4]);
        await view.show(false);
        await view.show(true);
        expect(markedSeqs()).toEqual([2, 4]);
        await view.unmount();
    });

    it('does not mark a Session read that opens or closes behind another window', async () => {
        const view = await viewSession(false);
        await view.unmount();
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
        expect(markedSeqs()).toEqual([]);
    });

    it('keeps a Session marked unread by hand unread across the background', async () => {
        const holds = await import('@/sync/domains/session/readState/sessionManualUnreadHold');
        const view = await viewSession(true);
        holds.holdManualUnreadForActivation({ sessionId: 's1', sessionSeq: 2, activationId: holds.getCurrentSessionViewingActivationId('s1') });
        await view.show(false);
        await view.receive(3);
        await view.show(true);
        expect(markedSeqs()).toEqual([2]);
        await view.unmount();
    });

    it('marks again on return when the Home did not take the first mark', async () => {
        acknowledgeViewer = true;
        storage.getState().applySessions([{ ...storage.getState().sessions.s1!, viewer: viewerAt(0) }]);
        refuseReadCursor = true;
        const view = await viewSession(true);
        expect(markedSeqs()).toEqual([2]);
        refuseReadCursor = false;
        await view.show(false);
        await view.show(true);
        expect(markedSeqs()).toEqual([2, 2]);
        await view.show(false);
        await view.show(true);
        expect(markedSeqs()).toEqual([2, 2]);
        await view.unmount();
    });

    it('retries a failed read mark only on the opened Home reconnect while attended', async () => {
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        acknowledgeViewer = true;
        storage.getState().applySessions([{ ...storage.getState().sessions.s1!, viewer: viewerAt(0) }]);
        refuseReadCursor = true;
        const view = await viewSession(true);
        expect(markedSeqs()).toEqual([2]);

        const reconnect = async (serverId: string) => {
            await act(async () => publishHomeAccountChange(serverId, undefined, { source: 'connected', changesCatchUp: true }));
            await view.settle();
        };
        refuseReadCursor = false;
        await reconnect('home-b');
        expect(markedSeqs()).toEqual([2]);
        await reconnect(account.home.id);
        expect(markedSeqs()).toEqual([2, 2]);
        expect(storage.getState().sessions.s1?.viewer?.readState).toMatchObject({ lastViewedSessionSeq: 2 });

        await view.show(false);
        await view.receive(4);
        await reconnect(account.home.id);
        expect(markedSeqs()).toEqual([2, 2]);
        await view.show(true);
        expect(markedSeqs()).toEqual([2, 2, 4]);
        await view.unmount();
    });

    it('marks the current session seq when opening a non-chat cockpit surface', async () => {
        const { SessionView } = await import('./SessionView');
        const screen = await renderScreen(
            <AppPaneProvider>
                <SessionView id="s1" contentOverride={React.createElement('ContentOverride')} />
            </AppPaneProvider>,
        );

        await act(async () => {});

        expect(markSessionViewedSpy).toHaveBeenCalledWith({ serverId: 'server-1', sessionId: 's1' }, { sessionSeq: 2 });

        await screen.unmount();
    });
});
