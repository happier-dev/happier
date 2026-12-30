/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { applyProjectAccountRowsFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { Modal } from '@/modal';
import { useKeyboardCommand } from '@/keyboard';
import { resolveCompactAppDestinations } from '../destinations/compactAppDestinationCatalog';
import { useCurrentRouteParams } from './currentRouteLocation';
import type { WorkspaceNavigationContextValue } from './WorkspaceNavigationContext';

const boundary = vi.hoisted(() => ({ params: { id: 'A1', serverId: '' } }));
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({
    splitStreamingRevealTextParts: () => { throw new Error('Unexpected Markdown reveal in browser navigation'); },
}));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
    pathname: () => '/session/A1', params: () => boundary.params,
    segments: () => ['(app)', 'session', '[id]'],
}).module);
vi.mock('expo-router/build/fork/getPathFromState', async () =>
    (await import('@/dev/testkit/runtime/installedExpoPathSerializer')).loadInstalledExpoPathSerializer());
vi.mock('expo-router/build/react-navigation/native/index', async () => (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock());
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
await (await import('@/dev/testkit/harness/syncSingletonLoader')).loadSyncSingletonForTests();
const { storage } = await import('@/sync/domains/state/storage');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { WorkspaceProvider } = await import('./WorkspaceProvider');
const initialStorage = storage.getState();

function installBrowserBoundary(input: Record<string, unknown> & { history: object }) {
    const events = new EventTarget();
    vi.stubGlobal('window', { ...input,
        addEventListener: events.addEventListener.bind(events), removeEventListener: events.removeEventListener.bind(events),
        dispatchEvent: events.dispatchEvent.bind(events),
    });
}
let disposeConnection: (() => Promise<void>) | undefined;
afterEach(async () => {
    standardCleanup();
    await disposeConnection?.();
    disposeConnection = undefined;
    await homes.reset();
    storage.setState(initialStorage, true);
    vi.unstubAllGlobals();
});
describe('browser workspace command context', () => {
    it('runs scripts in the Session shown after browser Back and Forward', async () => {
        const serverUrl = 'https://workspace-history.example.test';
        const homeId = await homes.addHome({ serverUrl, name: 'Workspace', accountId: 'alice', currentAccount: true });
        const credentials = await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId: homeId });
        if (!credentials) throw new Error('Missing Home credentials');
        const connection = await restoreServerAccountForTest({ serverUrl, accountId: 'alice', credentials, request: homes.request });
        disposeConnection = connection.dispose;
        boundary.params.serverId = homeId;
        storage.setState({ profileScope: { serverId: homeId, accountId: 'alice' }, isDataReady: true,
            settings: { ...storage.getState().settings, workspaceTabsSyncEnabled: false } });
        const start = `/session/A1?serverId=${homeId}`;
        const location = new URL(start, 'https://workspace.test');
        const entries: Array<{ state: unknown; href: string }> = [{ state: null, href: start }];
        let index = 0;
        const show = (href: string) => { location.href = new URL(href, location).href; };
        const history = {
            get state() { return entries[index]!.state; },
            replaceState(state: unknown, _unused: string, href?: string | URL | null) {
                const next = href ? String(href) : entries[index]!.href;
                entries[index] = { state, href: next }; show(next);
            },
            pushState(state: unknown, _unused: string, href: string) {
                entries.splice(index + 1, entries.length, { state, href }); index += 1; show(href);
            },
            go(delta: number) {
                index += delta; show(entries[index]!.href);
                window.dispatchEvent(Object.assign(new Event('popstate'), { state: entries[index]!.state }));
            },
        };
        installBrowserBoundary({ location, history, sessionStorage: { getItem: () => 'main' } });
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: false, workflows: false, friends: false } });
        const { CommandPaletteProvider } = await import('../commandPalette/CommandPaletteProvider');
        const showModal = vi.fn<Parameters<typeof Modal.registerProvider>[0]['showModal']>(() => 'script-picker');
        onTestFinished(Modal.registerProvider({ showModal, hideModal() {}, hideAllModals() {}, updateCustomModalProps() {} }));
        const machine = createMachineFixture({ id: 'checkout-machine' });
        storage.getState().applyMachines([machine], false, { sourceServerId: homeId, sourceAccountId: 'alice' });
        const sessions = ['A1', 'A2'].map(id => createSessionFixture({ id, serverId: homeId,
            metadata: { machineId: machine.id, host: 'checkout.test', path: `/checkout/${id}` } }));
        storage.setState({ sessions: Object.fromEntries(sessions.map(session => [session.id, session])) });
        applyProjectAccountRowsFixture(storage, { workspaceRefs: sessions.map(session => ({
            id: 'checkout-' + session.id, serverId: homeId, machineId: machine.id,
            rootPath: `/checkout/${session.id}`, createdAtMs: 1,
        })) });
        let invoke!: ReturnType<typeof useKeyboardCommand>;
        let routeParams: ReturnType<typeof useCurrentRouteParams> | undefined;
        function CurrentRouteReader() {
            routeParams = useCurrentRouteParams();
            invoke = useKeyboardCommand();
            return null;
        }
        const screen = await renderScreen(<InjectedAuthProvider credentials={credentials}><CommandPaletteProvider><WorkspaceProvider enabled catalog={catalog}>
            {navigation => <>{React.createElement('WorkspaceOwner', { navigation })}<CurrentRouteReader /></>}
        </WorkspaceProvider></CommandPaletteProvider></InjectedAuthProvider>);
        const navigation = () => screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
        await act(async () => { navigation().openHref(`/session/A2?serverId=${homeId}`); });

        await act(async () => { navigation().openHref(`/session/A1?serverId=${homeId}`); });
        expect(entries.map(entry => new URL(entry.href, location).pathname)).toEqual([
            '/session/A1', '/session/A2', '/session/A1',
        ]);
        // Browser entries can retain the original href while their admitted tabs keep the path identity.
        for (const entry of [entries[0]!, entries[2]!]) {
            const url = new URL(entry.href, location);
            url.searchParams.set('id', 'A2');
            url.searchParams.append('tag', 'first');
            url.searchParams.append('tag', 'second');
            entry.href = `${url.pathname}${url.search}`;
        }
        for (const direction of [-1, 1]) {
            await act(async () => history.go(direction));
            expect(location.pathname).toBe('/session/A2');
            await act(async () => history.go(direction));
            expect(location.pathname).toBe('/session/A1');
            expect(location.searchParams.get('id')).toBe('A2');
            await act(async () => { invoke('project.script.runLast'); });
            await vi.waitFor(() => expect(showModal).toHaveBeenCalledWith(expect.objectContaining({
                type: 'custom',
                props: expect.objectContaining({
                    runLastScript: true,
                    workspace: expect.objectContaining({ rootPath: '/checkout/A1' }),
                }),
            })));
            showModal.mockClear();
            expect(routeParams).toMatchObject({ id: 'A1', tag: ['first', 'second'] });
        }
    });
});
