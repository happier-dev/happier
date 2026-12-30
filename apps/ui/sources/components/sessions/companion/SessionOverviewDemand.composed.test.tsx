/** @vitest-environment jsdom */

import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SessionCapabilitiesSchema } from '@happier-dev/protocol/features/payload/capabilities/sessionCapabilities';
import { RPC_ERROR_CODES, RPC_METHODS } from '@happier-dev/protocol/rpc';
import { RpcError } from '@happier-dev/protocol/rpcErrors';
import { buildSessionTurnsProjectionV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';

import { DestinationInstanceHost } from '@/components/appShell/workspace/DestinationInstanceHost';
import { useAppPaneScope } from '@/components/appShell/panes/hooks/useAppPaneScope';
import { installSessionPaneRuntimeTestHarness } from '@/components/sessions/panes/sessionPaneRuntimeTestHarness';
import { createSessionPaneScopeId } from '@/components/sessions/panes/sessionPaneScopeId';
import { SessionDestinationBody } from '@/components/sessions/shell/SessionDestinationBody';
import { SessionView } from '@/components/sessions/shell/SessionView';
import { SessionCompanionScreen } from './SessionCompanionScreen';
import { useSessionCompanionController } from './state/useSessionCompanionController';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createHydratedPlainMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import { installReactDomPortalBoundaryForTests } from '@/dev/testkit/mocks/reactDom';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { storage } from '@/sync/domains/state/storageStore';
import { normalizeSessionAddress } from '@/sync/domains/session/sessionAddress';

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
const recycler = vi.hoisted(() => ({ scrollNode: null as HTMLElement | null }));
vi.mock('@legendapp/list/react-native', async () =>
    (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({
        renderItems: true,
        refHandle: { getScrollableNode: vi.fn(() => recycler.scrollNode) },
        resolveState: () => ({ contentLength: 120, scrollLength: 600, start: 0, end: 0 }),
    }));
vi.mock('react-native-enriched-markdown', async (importOriginal) => ({
    ...await importOriginal<typeof import('react-native-enriched-markdown')>(),
    preloadMarkdownRuntime: async () => {},
}));
vi.mock('react-native', async () =>
    (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
        Platform: { OS: 'web' }, useWindowDimensions: () => ({ width: 1400, height: 900 }),
    }));
vi.mock('expo-router', async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ pathname: '/session/overview' }).module);
vi.mock('@react-navigation/native', async () =>
    (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock({ renderInitialNavigatorScreen: true }));
vi.mock('expo-router/build/react-navigation/native/index', async () =>
    (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock({ renderInitialNavigatorScreen: true }));
vi.mock('react-native-safe-area-context', async () => ({
    ...await (await import('@/dev/testkit/mocks/safeAreaContext')).createSafeAreaContextMock(),
    useSafeAreaFrame: () => ({ x: 0, y: 0, width: 1400, height: 900 }),
}));

const transcriptReads = new Set<string>();
const synopsisReads: string[] = [];
const boardReads: string[] = [];
const httpReads: string[] = [];
const serviceReads: string[] = [];
const serviceWatches: ReturnType<typeof createDeferred<void>>[] = [];
const heldTranscripts = new Map<string, Readonly<{ response: ReturnType<typeof createDeferred<void>>; hasMessage: boolean }>>();
const machineId = 'overview-machine';
let rejectSynopsis = false;
let heldSynopsis: ReturnType<typeof createDeferred<void>> | undefined;
let synopsisSignal: AbortSignal | null | undefined;
let heldBoard: ReturnType<typeof createDeferred<void>> | undefined;
let boardSignal: AbortSignal | null | undefined;
let portalBoundary: ReturnType<typeof installReactDomPortalBoundaryForTests>;
const runtime = installSessionPaneRuntimeTestHarness({
    credentials: { token: createAccountTokenForTests('account-a', { currentAccount: true }) },
    features: () => createRootLayoutFeaturesResponse({
        features: {
            sessions: { board: { enabled: true } },
            localServices: { enabled: true, inventory: { enabled: true }, launcher: { enabled: true } },
        },
        capabilities: { session: SessionCapabilitiesSchema.parse({ systemRecords: { protocolVersions: [1] } }) },
    }),
    onHttpRequest: (input, init) => { if (!init?.method || init.method === 'GET') httpReads.push(new URL(String(input)).pathname); },
    request: async (input, init) => {
        const url = new URL(String(input));
        const [, id, resource] = /^\/v[12]\/sessions\/([^/]+)\/([^/]+)$/.exec(url.pathname) ?? [];
        if (!id || !heldTranscripts.has(id) || (init?.method ?? 'GET') !== 'GET') return null;
        const transcript = heldTranscripts.get(id)!;
        if (resource === 'messages') {
            transcriptReads.add(id);
            await transcript.response.promise;
            const messages = transcript.hasMessage ? [{
                id: `${id}-message`, seq: 1, localId: null, sidechainId: null, createdAt: 1, updatedAt: 1,
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: `Message in ${id}` } } },
            }] : [];
            return Response.json({ messages, hasMore: false, nextBeforeSeq: null, nextAfterSeq: null });
        }
        if (resource === 'pending') return Response.json({ pending: [] });
        if (resource === 'turns') return Response.json(buildSessionTurnsProjectionV1({ sessionId: id, updatedAt: 1, turns: [] }));
        if (resource === 'system-records' && url.searchParams.get('namespace') === 'memory') {
            synopsisReads.push(id);
            synopsisSignal = init?.signal;
            await heldSynopsis?.promise;
            if (rejectSynopsis) return Response.json({ error: 'Forbidden' }, { status: 403 });
            return Response.json({ records: [], nextCursor: null, hasNext: false });
        }
        if (resource === 'system-records' && url.searchParams.get('namespace') === 'surface') {
            boardReads.push(id);
            boardSignal = init?.signal;
            await heldBoard?.promise;
            return Response.json({ records: [], nextCursor: null, hasNext: false });
        }
        return null;
    },
    rpc: async (method, input, targetId) => {
        if (targetId !== machineId) throw new RpcError('Method not found', RPC_ERROR_CODES.METHOD_NOT_FOUND);
        if (method === RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_SNAPSHOT) {
            if ((input as { projection?: string }).projection === 'count') {
                return { summary: { v: 1, state: 'ready', runningCount: 0 } };
            }
            serviceReads.push(method);
            return { protocolVersion: 1, snapshot: { v: 1, machineId, generatedAt: 1, refreshState: 'idle', entries: [], diagnostics: [] } };
        }
        if (method === RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_SNAPSHOT) {
            serviceReads.push(method);
            const { sessionId } = input as { sessionId?: string };
            return { protocolVersion: 1, snapshot: { v: 1, machineId, sessionId, updatedAt: 1, targets: [] } };
        }
        if (method === RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_WATCH) {
            if ((input as { sessionProgramSummary?: unknown }).sessionProgramSummary) return { protocolVersion: 1, changed: false };
            const watch = createDeferred<void>();
            serviceWatches.push(watch);
            await watch.promise;
            return { protocolVersion: 1, changed: false };
        }
        throw new RpcError('Method not found', RPC_ERROR_CODES.METHOD_NOT_FOUND);
    },
});

beforeEach(() => {
    portalBoundary = installReactDomPortalBoundaryForTests();
    const scrollNode = document.createElement('div');
    Object.defineProperties(scrollNode, {
        clientHeight: { value: 600 },
        scrollHeight: { value: 600 },
    });
    document.body.appendChild(scrollNode);
    recycler.scrollNode = scrollNode;
    transcriptReads.clear();
    synopsisReads.length = 0;
    boardReads.length = 0;
    httpReads.length = 0;
    serviceReads.length = 0;
    serviceWatches.length = 0;
    heldTranscripts.clear();
    rejectSynopsis = false;
    heldSynopsis = undefined;
    synopsisSignal = undefined;
    heldBoard = undefined;
    boardSignal = undefined;
});

afterEach(() => {
    recycler.scrollNode?.remove();
    recycler.scrollNode = null;
    portalBoundary.restore();
});

function prepareSession(id: string, hasMessage: boolean, withMachine = false) {
    const response = createDeferred<void>();
    heldTranscripts.set(id, { response, hasMessage });
    if (withMachine) {
        const machine = createHydratedPlainMachineFixture({ id: machineId, accountId: 'account-a', machine: { activeAt: Date.now() } });
        storage.getState().applyMachines([machine], true, { sourceServerId: runtime.serverId, sourceAccountId: 'account-a' });
        storage.getState().markMachineListSettled(runtime.serverId);
    }
    const session = createSessionFixture({ id, serverId: runtime.serverId, seq: Number(hasMessage), encryptionMode: 'plain' },
        { memoryEnabled: true });
    storage.getState().applySessions([withMachine ? { ...session, metadata: { ...session.metadata!, machineId, path: '/repo/overview' } } : session]);
    return response;
}

const navigation = { push() {}, replace() {}, back() {}, setParams() {} };
let pane: ReturnType<typeof useAppPaneScope>;
let companion: ReturnType<typeof useSessionCompanionController>;
function PaneControls({ id }: Readonly<{ id: string }>) {
    pane = useAppPaneScope(createSessionPaneScopeId(id, runtime.serverId, 'overview-test'));
    companion = useSessionCompanionController({ sessionId: id, serverId: runtime.serverId, openFullSurface: navigation.back });
    return null;
}

function sessionSurface(id: string, visible = true) {
    return <DestinationInstanceHost tabId="overview-test" ref={{ kind: 'session', params: { id, serverId: runtime.serverId } }}
        pathname={`/session/${id}`} focused visible={visible} navigation={navigation}>
        <PaneControls id={id} />
        <SessionDestinationBody />
    </DestinationInstanceHost>;
}

it('opens Overview with the same requests as closed while the transcript is still missing', async () => {
    const id = 'overview-empty';
    const pending = prepareSession(id, false);
    const screen = await renderScreen(sessionSurface(id), { wrapper: runtime.Wrapper });
    try {
        await waitForHomeGovernance(() => expect(transcriptReads.has(id)).toBe(true));
        await flushHookEffects({ cycles: 12 });
        const closedReads = httpReads.filter(path => path.includes(id));
        expect(synopsisReads).toEqual([]);
        await act(async () => pane.openRight({ tabId: 'companion' }));
        await waitForHomeGovernance(() => expect(screen.findByTestId('session-companion-screen')).toBeTruthy());
        await flushHookEffects({ cycles: 12 });
        expect(httpReads.filter(path => path.includes(id))).toEqual(closedReads);
        expect(synopsisReads).toEqual([]);

        pending.resolve();
        await waitForHomeGovernance(() => expect(screen.findByTestId('session-empty-messages')).toBeTruthy());
        await waitForHomeGovernance(() => expect(synopsisReads).toEqual([id]));
    } finally {
        pending.resolve();
        await screen.unmount();
    }
});

it('drops four pending Sessions and starts only the fifth when its measured message is presented', async () => {
    const ids = ['one', 'two', 'three', 'four', 'five'].map(suffix => `overview-${suffix}`);
    const pending = ids.map(id => prepareSession(id, true, true));
    const screen = await renderScreen(sessionSurface(ids[0]!), { wrapper: runtime.Wrapper });
    try {
        for (const [index, id] of ids.entries()) {
            if (index > 0) await screen.update(sessionSurface(id));
            await waitForHomeGovernance(() => expect(transcriptReads.has(id)).toBe(true));
            await act(async () => {
                companion.addItem({ kind: 'builtin', id: 'session_summary' });
                expect(companion.addItem({ kind: 'builtin', id: 'local_services' })).not.toBeNull();
                expect(companion.addItem({ kind: 'widget', widgetId: 'retained-overview-reference' })).not.toBeNull();
                pane.openRight({ tabId: 'companion' });
            });
            await waitForHomeGovernance(() => expect(screen.findByTestId('session-companion-screen')).toBeTruthy());
        }
        expect(synopsisReads).toEqual([]);
        expect(boardReads).toEqual([]);
        expect(serviceReads).toEqual([]);
        expect(serviceWatches).toHaveLength(0);
        await act(async () => pending.slice(0, -1).forEach(response => response.resolve()));
        await flushHookEffects({ cycles: 12 });
        expect(synopsisReads).toEqual([]);
        expect(boardReads).toEqual([]);
        expect(serviceReads).toEqual([]);
        expect(serviceWatches).toHaveLength(0);
        pending[4]!.resolve();
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Message in overview-five'));
        await waitForHomeGovernance(() => expect(synopsisReads).toEqual(['overview-five']));
        await waitForHomeGovernance(() => expect(boardReads).toEqual(['overview-five']));
        await waitForHomeGovernance(() => expect(serviceWatches.length).toBeGreaterThan(0));
        expect(serviceReads).toEqual(expect.arrayContaining([
            RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_SNAPSHOT, RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_SNAPSHOT,
        ]));
    } finally {
        await screen.unmount();
        pending.forEach(response => response.resolve());
        serviceWatches.forEach(watch => watch.resolve());
    }
});

it('starts the phone page of Overview, which has no Chat beside it', async () => {
    const id = 'overview-standalone';
    const pending = prepareSession(id, true);
    const address = normalizeSessionAddress(runtime.serverId, id)!;
    const surface = (visible: boolean) => (
        <DestinationInstanceHost tabId="overview-standalone" ref={{ kind: 'session', params: { id, serverId: runtime.serverId } }}
            pathname={`/session/${id}`} focused visible={visible} navigation={navigation}>
            <SessionView id={id} routeServerId={runtime.serverId} surfaceSceneActive={visible} contentOverride={
                <SessionCompanionScreen sessionId={id} address={address} onRequestClose={navigation.back} onRevealBoardItem={navigation.back} />} />
        </DestinationInstanceHost>
    );
    const screen = await renderScreen(surface(false), { wrapper: runtime.Wrapper });
    try {
        await flushHookEffects({ cycles: 12 });
        expect(synopsisReads).toEqual([]);
        await screen.update(surface(true));
        await waitForHomeGovernance(() => expect(screen.findByTestId('session-companion-screen')).toBeTruthy());
        await waitForHomeGovernance(() => expect(synopsisReads).toEqual([id]));
    } finally {
        await screen.unmount();
        pending.resolve();
    }
});

it('keeps Services going when the synopsis read fails', async () => {
    const id = 'overview-failed-synopsis';
    const pending = prepareSession(id, false, true);
    rejectSynopsis = true;
    const screen = await renderScreen(sessionSurface(id), { wrapper: runtime.Wrapper });
    try {
        await waitForHomeGovernance(() => expect(transcriptReads.has(id)).toBe(true));
        await act(async () => {
            companion.addItem({ kind: 'builtin', id: 'session_summary' });
            expect(companion.addItem({ kind: 'builtin', id: 'local_services' })).not.toBeNull();
            pane.openRight({ tabId: 'companion' });
        });
        pending.resolve();
        await waitForHomeGovernance(() => expect(synopsisReads).toEqual([id]));
        await waitForHomeGovernance(() => expect(serviceWatches.length).toBeGreaterThan(0));
        expect(serviceReads).toEqual(expect.arrayContaining([
            RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_SNAPSHOT, RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_SNAPSHOT,
        ]));
    } finally {
        await screen.unmount();
        serviceWatches.forEach(watch => watch.resolve());
        pending.resolve();
    }
});

it('cancels in-flight synopsis and Board requests when Overview becomes hidden', async () => {
    const id = 'overview-cancel-synopsis';
    const pending = prepareSession(id, false);
    heldSynopsis = createDeferred<void>();
    heldBoard = createDeferred<void>();
    const screen = await renderScreen(sessionSurface(id), { wrapper: runtime.Wrapper });
    try {
        await waitForHomeGovernance(() => expect(transcriptReads.has(id)).toBe(true));
        await act(async () => {
            companion.addItem({ kind: 'builtin', id: 'session_summary' });
            expect(companion.addItem({ kind: 'widget', widgetId: 'retained-overview-reference' })).not.toBeNull();
            pane.openRight({ tabId: 'companion' });
        });
        pending.resolve();
        await waitForHomeGovernance(() => expect(synopsisReads).toEqual([id]));
        await waitForHomeGovernance(() => expect(boardReads).toEqual([id]));
        expect(synopsisSignal?.aborted).toBe(false);
        expect(boardSignal?.aborted).toBe(false);
        await screen.update(sessionSurface(id, false));
        await waitForHomeGovernance(() => expect(synopsisSignal?.aborted).toBe(true));
        await waitForHomeGovernance(() => expect(boardSignal?.aborted).toBe(true));
    } finally {
        heldSynopsis?.resolve();
        heldBoard?.resolve();
        pending.resolve();
        await screen.unmount();
    }
});

it('stops Services watches on hide and resumes from held facts on reveal', async () => {
    const id = 'overview-services';
    const pending = prepareSession(id, false, true);
    const screen = await renderScreen(sessionSurface(id), { wrapper: runtime.Wrapper });
    try {
        await waitForHomeGovernance(() => expect(transcriptReads.has(id)).toBe(true));
        await act(async () => {
            companion.addItem({ kind: 'builtin', id: 'session_summary' });
            expect(companion.addItem({ kind: 'builtin', id: 'local_services' })).not.toBeNull();
            pane.openRight({ tabId: 'companion' });
        });
        await waitForHomeGovernance(() => expect(screen.findByTestId('session-companion-screen')).toBeTruthy());
        expect(serviceReads).toEqual([]);
        expect(serviceWatches).toHaveLength(0);
        pending.resolve();
        await waitForHomeGovernance(() => expect(synopsisReads).toEqual([id]));
        await waitForHomeGovernance(() => expect(serviceWatches.length).toBeGreaterThan(0));
        expect(serviceReads).toEqual(expect.arrayContaining([
            RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_SNAPSHOT, RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_SNAPSHOT,
        ]));

        await screen.update(sessionSurface(id, false));
        const watchesBeforeReveal = serviceWatches.length;
        const readsBeforeReveal = [...serviceReads];
        serviceWatches.forEach(watch => watch.resolve());
        await flushHookEffects({ cycles: 12 });
        expect(serviceWatches).toHaveLength(watchesBeforeReveal);
        await screen.update(sessionSurface(id));
        await waitForHomeGovernance(() => expect(serviceWatches.length).toBeGreaterThan(watchesBeforeReveal));
        expect(serviceReads).toEqual(readsBeforeReveal);
        expect(synopsisReads).toEqual([id]);
    } finally {
        await screen.unmount();
        pending.resolve();
        serviceWatches.forEach(watch => watch.resolve());
    }
});
