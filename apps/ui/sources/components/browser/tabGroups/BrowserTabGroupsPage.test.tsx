import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createMachineFixture, createSessionFixture, flushHookEffects, renderScreen } from '@/dev/testkit';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { seedPersistedHomeProfilesForTests } from '@/dev/testkit/fixtures/persistedHomeProfiles';
import { t } from '@/text';
import type { BrowserDaemonViewV1 } from '@happier-dev/protocol/browser/control/v1';
import { reconcileBrowserDiscovery } from '@/components/browser/streamed/discovery';
import { buildBrowserAdapterCapabilities } from '@/sync/domains/browser/adapters/capabilities';

const modal = vi.hoisted(() => ({ alert: vi.fn() }));
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ spies: { alert: modal.alert } }).module;
});

type AppState = 'active' | 'background';
const host = vi.hoisted(() => ({
    state: 'active' as AppState,
    listeners: new Set<(state: AppState) => void>(),
}));

// Measuring a group's picture is an OS image boundary absent from the host renderer.
vi.mock('react-native', async () => {
    const { createReactNativeWebMock, createMeasuredImageMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        Image: createMeasuredImageMock({ width: 1280, height: 800 }),
        AppState: {
            get currentState() { return host.state; },
            addEventListener: (event: string, listener: (state: AppState) => void) => {
                if (event === 'change') host.listeners.add(listener);
                return { remove: () => { host.listeners.delete(listener); } };
            },
        },
    });
});
const route = vi.hoisted(() => ({ params: {} as Record<string, string> }));
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ params: () => route.params, router: { push: navigation.push } }).module;
});
const navigation = vi.hoisted(() => ({ navigateToSession: vi.fn(async () => undefined), push: vi.fn<(href: unknown) => void>() }));
vi.mock('@/hooks/session/useNavigateToSession', () => ({ useNavigateToSession: () => navigation.navigateToSession }));
// The daemon's live stream is the network boundary: the page only reads its picture and its events.
type StreamInput = {
    browserSessionId: string;
    enabled?: boolean;
    view?: { viewId: string } | null;
    interactionEnabled?: boolean;
    onBrowserEvent?: (event: unknown) => void;
    onDiscoveredViews?: (views: readonly BrowserDaemonViewV1[]) => void;
};
const stream = vi.hoisted(() => ({ byGroup: new Map<string, StreamInput>() }));
const machineRequest = vi.hoisted(() => vi.fn());
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc')>()),
    machineRpcWithServerScope: machineRequest,
}));
vi.mock('@/components/browser/streamed/useBrowserStreamedSurfaceRuntime', () => ({
    useBrowserStreamedSurfaceRuntime: (input: StreamInput) => {
        stream.byGroup.set(input.browserSessionId, input);
        const id = input.browserSessionId === 'shared-group' ? input.view?.viewId : input.browserSessionId;
        return { machineName: null, playerState: { lastFrameUrl: id ? `data:image/png;base64,${id}` : null } };
    },
}));
afterEach(() => { stream.byGroup.clear(); navigation.navigateToSession.mockClear(); navigation.push.mockClear(); modal.alert.mockClear(); });
beforeEach(() => {
    machineRequest.mockReset().mockImplementation(({ signal }: { signal: AbortSignal }) => new Promise(resolve => {
        signal.addEventListener('abort', () => resolve(null), { once: true });
    }));
});

await loadSyncSingletonForTests();
const { BrowserTabGroupsBody, BrowserTabGroupsPage } = await import('./BrowserTabGroupsPage');
const { SessionTabGroupsRoute } = await import('@/app/(app)/session/[id]/tab-groups');

const auth = { browserSessionId: 'session_auth', groupId: 1, sessionId: 'session_auth', title: 'happier · Auth refactor', tabCount: 3, color: 'blue' };
const billing = { browserSessionId: 'session_billing', groupId: 2, sessionId: 'session_billing', title: 'happier · Billing QA', tabCount: 2 };

async function renderPage(answers: unknown[], installResult: unknown = { ok: true, result: { status: 'installed', writtenPaths: [] } }) {
    const executeAction = vi.fn(async (actionId: string) => actionId === 'browser.bridge.status'
        ? { ok: true, result: answers.length > 1 ? answers.shift() : answers[0] } : installResult);
    const screen = await renderScreen(<BrowserTabGroupsPage sessionId="session_auth" serverId="home_1" machineId="machine_1"
        machineName="MacBook Pro" executeAction={executeAction} />);
    await flushHookEffects({ cycles: 3, turns: 3 });
    return { screen, executeAction, reads: () => executeAction.mock.calls.filter(([id]) => id === 'browser.bridge.status').length };
}

function discoveryRow(browserSessionId: string, viewId: string, adapterKind: 'userBrowserExtension' | 'chromiumSidecar'): BrowserDaemonViewV1 {
    const sourceId = `${adapterKind}-${viewId}`;
    const target = { kind: 'externalUrl', targetId: viewId, url: 'https://example.test/' } as const;
    return { browserSessionId, viewId, sourceId, target, adapterKind, platform: 'web',
        captureSource: { v: 1, sourceId, sourceKind: 'browser', supportedCodecs: ['image.mjpeg'],
            inputMode: 'shared', sidebands: [], health: { status: 'available' } },
        events: [{ kind: 'viewOpened', eventId: sourceId, occurredAt: 1, browserSessionId, viewId, target,
            platform: 'web', adapterKind, engineKind: 'streamedSurface',
            adapterCapabilities: buildBrowserAdapterCapabilities({ adapterKind, supportedTargetKinds: ['externalUrl'],
                supportedRenderEngines: ['streamedSurface'] }),
        }],
    };
}

const connected = (groups: readonly unknown[]) => ({ status: 'connected', supportsCdpAutomation: true, attachedTabCount: groups.length, groups });

describe('BrowserTabGroupsPage', () => {
    it('releases the stream while the app is hidden and resumes the retained card on return', async () => {
        const screen = await renderScreen(<BrowserTabGroupsBody sessionId="session_auth" serverId="home_1" machineId="machine_1"
            machineName="MacBook Pro" executeAction={async () => ({ ok: true, result: connected([auth]) })} />);
        await flushHookEffects({ cycles: 3, turns: 3 });
        const setAppState = async (state: AppState) => {
            await act(async () => {
                host.state = state;
                for (const listener of host.listeners) listener(state);
            });
        };
        try {
            expect(stream.byGroup.get(auth.browserSessionId)?.enabled).toBe(true);
            await setAppState('background');
            expect(screen.findByTestId('browser-tab-group:session_auth')).not.toBeNull();
            expect(stream.byGroup.get(auth.browserSessionId)?.enabled).toBe(false);
            await setAppState('active');
            expect(stream.byGroup.get(auth.browserSessionId)?.enabled).toBe(true);
        } finally {
            await setAppState('active');
            await screen.unmount();
        }
    });

    it('shows how to share a tab dragged into its group while disconnected', async () => {
        const { screen } = await renderPage([connected([{ ...auth,
            skippedTabs: [{ tabId: 7, title: 'Help', reason: 'daemon_unavailable' }] }])]);
        try {
            expect(screen.getTextContent()).toContain('1 tab skipped');
            expect(screen.getTextContent()).toContain('To share this tab, drag it out of the group and back in while connected.');
        } finally { await screen.unmount(); }
    });

    it.each(['protected page first', 'dragged tab first'])('names every skipped tab that needs the person, whatever came before it (%s)', async order => {
        const skippedTabs = [{ tabId: 7, title: 'Settings', reason: 'browser_page' }, { tabId: 8, title: 'Help', reason: 'daemon_unavailable' }];
        const { screen } = await renderPage([connected([
            { ...auth, skippedTabs: order === 'protected page first' ? skippedTabs : [...skippedTabs].reverse() },
            { ...billing, skippedTabs: [{ tabId: 9, title: 'Invoices', reason: 'daemon_unavailable' }] },
        ])]);
        try {
            const text = screen.getTextContent();
            for (const tab of ['Settings', 'Help', 'Invoices']) expect(text).toContain(t('browserPresence.tabGroups.skippedTitle', { tab }));
            expect(text).toContain(t('browserPresence.tabGroups.skippedPage'));
            expect(text.split(t('browserPresence.tabGroups.skippedUnavailable'))).toHaveLength(3);
        } finally { await screen.unmount(); }
    });

    it('asks for another page first when the skipped tab is all its group has', async () => {
        const { screen } = await renderPage([connected([{ ...auth, tabCount: 1,
            skippedTabs: [{ tabId: 7, title: 'Help', reason: 'daemon_unavailable' }] }])]);
        try {
            expect(screen.getTextContent()).toContain(t('browserPresence.tabGroups.skippedUnavailableAlone'));
            expect(screen.getTextContent()).not.toContain(t('browserPresence.tabGroups.skippedUnavailable'));
        } finally { await screen.unmount(); }
    });

    it('keeps the Session route on its Machine while offline and follows a real handoff', async () => {
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { resetServerProfilesRuntimeForTests } = await import('@/sync/domains/server/serverProfiles');
        const previous = storage.getState();
        const serverId = 'home-tab-groups';
        const now = Date.now();
        await seedPersistedHomeProfilesForTests({ profiles: [{
            id: serverId, name: 'Tab Groups Home', serverUrl: 'https://tab-groups.test',
            createdAt: now, updatedAt: now, lastUsedAt: now,
        }], activeServerId: serverId });
        const first = createMachineFixture({ id: 'tab-groups-machine-a', presenceProtocolVersion: 1, activeAt: now, updatedAt: now });
        const second = createMachineFixture({ ...first, id: 'tab-groups-machine-b' });
        const session = createSessionFixture({ id: auth.sessionId, serverId, metadataLayoutVersion: 0, metadata: {
            machineId: first.id, path: '/home/ada/project', homeDir: '/home/ada', host: 'computer-a',
        } });
        const publishMachines = (machine: typeof first) => {
            storage.getState().applyMachines([machine, second], true, { sourceServerId: serverId });
            storage.getState().markMachineListSettled(serverId);
        };
        route.params = { id: session.id, serverId };
        storage.setState({ profileScope: { serverId, accountId: 'tab-groups-account' }, sessions: { [session.id]: session } });
        publishMachines(first);
        const screen = await renderScreen(<SessionTabGroupsRoute />);
        const readMachine = () => screen.root.findByType(BrowserTabGroupsPage).props.machineId;
        try {
            expect(readMachine()).toBe(first.id);
            await act(async () => { publishMachines({ ...first, active: false, seq: 2, updatedAt: now + 1 }); });
            expect(readMachine()).toBe(first.id);
            await act(async () => { publishMachines({ ...first, seq: 3, updatedAt: now + 2 }); });
            expect(readMachine()).toBe(first.id);
            await act(async () => { storage.setState({ sessions: { [session.id]: {
                ...session, metadata: { ...session.metadata!, machineId: second.id },
            } } }); });
            expect(readMachine()).toBe(second.id);
        } finally {
            await screen.unmount();
            route.params = {};
            storage.setState(previous, true);
            resetServerProfilesRuntimeForTests();
        }
    });

    it.each([
        { browserName: 'Firefox', supportsCdpAutomation: false },
        { browserName: 'Chromium', supportsCdpAutomation: false },
        { browserName: 'Firefox', supportsCdpAutomation: true },
    ])('BR1 status reflects capture-only availability for $browserName ($supportsCdpAutomation)', async ({ browserName, supportsCdpAutomation }) => {
        const { screen } = await renderPage([{ ...connected([]), browserName, supportsCdpAutomation }]);
        try {
            expect(screen.getTextContent()).toContain(browserName);
            expect(screen.findByTestId('browser-tab-groups-capture-only') !== null).toBe(!supportsCdpAutomation);
            if (browserName === 'Chromium' && !supportsCdpAutomation) {
                expect(screen.findByTestId('browser-tab-groups-capture-only')?.props.children).not.toContain('Chromium');
            }
            expect(screen.findByTestId('browser-tab-groups-empty') !== null).toBe(supportsCdpAutomation);
            expect(stream.byGroup.size).toBe(0);
            expect(machineRequest).toHaveBeenCalledTimes(1);
            expect(screen.findByTestId('browser-tab-groups-connect')).toBeNull();
            expect(screen.findByTestId('browser-tab-groups-unavailable')).toBeNull();
        } finally { await screen.unmount(); }
    });

    it.each([
        { code: 'permission_denied', result: { ok: false, errorCode: 'permission_denied', error: 'permission_denied' } },
        { code: 'install_failed', result: { ok: true, result: { status: 'unavailable', code: 'install_failed' } } },
    ])('presents the typed $code installation result from the actual Connect control', async ({ code, result }) => {
        const { screen } = await renderPage([{ status: 'not_installed', attachedTabCount: 0 }], result);
        try {
            await screen.pressByTestIdAsync('browser-tab-groups-connect');
            await flushHookEffects({ cycles: 3, turns: 3 });
            expect(modal.alert).toHaveBeenCalled();
            const details = modal.alert.mock.calls[0]?.[2]?.find((button: { quiet?: boolean }) => button.quiet);
            expect(details).toBeDefined();
            details.onPress();
            expect(modal.alert.mock.calls.at(-1)?.[1]).toContain(code);
        } finally { await screen.unmount(); }
    });

    it.each([0, 1])('shows %i attached rather than the number of group members', async count => {
        const { screen } = await renderPage([{ ...connected([{ ...auth, pausedTabCount: 1,
            skippedTabs: [{ tabId: 7, title: 'Help', reason: 'browser_page' }] }]),
            browserName: 'Chromium', attachedTabCount: count }]);
        try {
            const status = screen.findByTestId('browser-tab-groups-source');
            expect(status).not.toBeNull();
            expect(screen.getTextContent()).toContain(`Chromium on MacBook Pro · ${count} ${count === 1 ? 'tab' : 'tabs'} attached`);
        } finally { await screen.unmount(); }
    });

    it('does not open a Machine read after the status owner refuses access for the Session', async () => {
        const { screen } = await renderPage([{ status: 'policy_disabled', attachedTabCount: 0 }]);
        try {
            expect(screen.getTextContent()).toContain(t('session.collaboration.readiness.facts.policyDenied'));
            expect(screen.findByTestId('browser-tab-groups-connect')).toBeNull();
            expect(machineRequest).not.toHaveBeenCalled();
            expect(stream.byGroup.size).toBe(0);
        } finally { await screen.unmount(); }
    });

    it('shows the Machine refusal and reloads groups when Retry is pressed', async () => {
        const executeAction = vi.fn()
            .mockResolvedValueOnce({ ok: false, errorCode: 'machine_offline', error: 'machine_offline' })
            .mockResolvedValueOnce({ ok: true, result: connected([auth]) });
        const screen = await renderScreen(<BrowserTabGroupsPage sessionId="session_auth" serverId="home_1" machineId="machine_1"
            machineName="MacBook Pro" executeAction={executeAction} />);
        try {
            await flushHookEffects({ cycles: 3, turns: 3 });
            expect(screen.getTextContent()).toContain(t('errors.daemonUnavailableBody'));
            expect(screen.findByTestId('browser-tab-groups-connect')).toBeNull();
            await screen.pressByTestIdAsync('browser-tab-groups-retry');
            await flushHookEffects({ cycles: 3, turns: 3 });
            expect(screen.findByTestId('browser-tab-group:session_auth')).not.toBeNull();
        } finally { await screen.unmount(); }
    });

    it('updates while open before any view exists, follows group rename and retires the Machine read when closed', async () => {
        type Request = { machineId: string; serverId: string; method: string; signal: AbortSignal; payload: { known: unknown } };
        const watches: Array<{ request: Request; resolve: (status: unknown) => void }> = [];
        machineRequest.mockImplementation((request: Request) => new Promise(resolve => {
            watches.push({ request, resolve });
            request.signal.addEventListener('abort', () => resolve(null), { once: true });
        }));
        const disconnected = { status: 'disconnected', supportsCdpAutomation: false, attachedTabCount: 0 };
        const renamed = connected([{ ...auth, title: 'After rename' }]);
        const { screen, reads } = await renderPage([disconnected]);
        try {
            expect(watches).toHaveLength(1);
            expect(watches[0]?.request).toMatchObject({ machineId: 'machine_1', serverId: 'home_1',
                method: 'daemon.browser.bridge.status.watch', payload: { browserSessionId: 'session_auth', known: disconnected } });
            expect(stream.byGroup.size).toBe(0);
            await act(async () => { watches[0]!.resolve(connected([])); });
            expect(screen.findByTestId('browser-tab-groups-empty')).not.toBeNull();
            expect(stream.byGroup.size).toBe(0);
            await act(async () => { watches[1]!.resolve(connected([auth])); });
            expect(screen.getTextContent()).toContain('Auth refactor');
            await act(async () => { watches[2]!.resolve(renamed); });
            expect(screen.getTextContent()).toContain('After rename');
            await act(async () => { watches[3]!.resolve(disconnected); });
            expect(screen.findByTestId('browser-tab-groups-offline')).not.toBeNull();
            expect(screen.getTextContent()).toContain('After rename');
            await act(async () => { watches[4]!.resolve(connected([billing])); });
            expect(screen.getTextContent()).toContain('Billing QA');
            const streamInput = stream.byGroup.get(billing.browserSessionId);
            expect(streamInput?.onBrowserEvent).toBeTypeOf('function');
            await act(async () => { streamInput!.onBrowserEvent!({
                kind: 'viewOpened', eventId: 'e', occurredAt: 1,
                browserSessionId: billing.browserSessionId, viewId: 'tab', platform: 'web',
                target: { kind: 'externalUrl', targetId: 't', url: 'https://app.test/' },
                adapterKind: 'userBrowserExtension', engineKind: 'streamedSurface', adapterCapabilities: buildBrowserAdapterCapabilities({
                    adapterKind: 'userBrowserExtension', supportedTargetKinds: ['externalUrl'], supportedRenderEngines: ['streamedSurface'],
                }),
            }); });
            expect(reads()).toBe(1);
            expect(watches).toHaveLength(6);
        } finally { await screen.unmount(); }
        expect(watches.at(-1)?.request.signal.aborted).toBe(true);
    });

    it('shows the connected browser again after the Machine was away, without being reopened', async () => {
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        let failWatch: ((error: Error) => void) | undefined;
        machineRequest.mockImplementation(() => new Promise((_resolve, reject) => { failWatch = reject; }));
        const { screen } = await renderPage([connected([auth])]);
        try {
            await act(async () => { failWatch!(new Error('Machine went away')); });
            expect(screen.findByTestId('browser-tab-groups-offline')).not.toBeNull();
            await act(async () => { publishHomeAccountChange('home_1', undefined, { source: 'connected' }); });
            await flushHookEffects({ cycles: 3, turns: 3 });
            expect(screen.findByTestId('browser-tab-groups-offline')).toBeNull();
            expect(screen.getTextContent()).toContain('Auth refactor');
        } finally { await screen.unmount(); }
    });

    it('retires the Machine read when the Session status is refused during a native change', async () => {
        let settleWatch: ((status: unknown) => void) | undefined;
        machineRequest.mockImplementation(() => new Promise(resolve => { settleWatch = resolve; }));
        const { screen } = await renderPage([connected([auth])]);
        try {
            expect(screen.getTextContent()).toContain('Auth refactor');
            expect(settleWatch).toBeTypeOf('function');
            await act(async () => { settleWatch!({ status: 'policy_disabled', supportsCdpAutomation: false, attachedTabCount: 0 }); });
            expect(screen.getTextContent()).not.toContain('Billing QA');
            expect(screen.getTextContent()).not.toContain('Auth refactor');
            expect(machineRequest).toHaveBeenCalledTimes(1);
        } finally { await screen.unmount(); }
    });

    it('never draws the managed page for a personal group and follows a live personal tab after handback', async () => {
        const groupId = 'shared-group';
        const { screen } = await renderPage([connected([{ ...auth, browserSessionId: groupId }])]);
        const event = async (value: unknown) => act(async () => { stream.byGroup.get(groupId)!.onBrowserEvent!(value); });
        const opened = (adapterKind: 'chromiumSidecar' | 'userBrowserExtension', id: string) => ({
            kind: 'viewOpened', eventId: `open-${id}`, occurredAt: 1, browserSessionId: groupId,
            viewId: id, platform: 'web', adapterKind, engineKind: 'streamedSurface',
            target: { kind: 'externalUrl', targetId: id, url: 'https://example.test/' },
            adapterCapabilities: buildBrowserAdapterCapabilities({ adapterKind, supportedTargetKinds: ['externalUrl'],
                supportedRenderEngines: ['streamedSurface'] }),
        });
        const ended = (viewId: string) => ({ kind: 'adapterUnavailable', eventId: `end-${viewId}`, occurredAt: 2,
            browserSessionId: groupId, viewId, reasonCode: 'user_revoked' });
        const picture = () => screen.findByTestId(`browser-tab-group-picture:${groupId}`)?.props.source.uri;
        try {
            await event(opened('chromiumSidecar', 'managed'));
            await event(ended('personal'));
            expect(picture()).toBeUndefined();
            await event(opened('userBrowserExtension', 'personal'));
            expect(picture()).toBe('data:image/png;base64,personal');
            await event(opened('userBrowserExtension', 'second-tab'));
            await event(ended('personal'));
            expect(picture()).toBe('data:image/png;base64,second-tab');
            await event(ended('second-tab'));
            expect(picture()).toBe('data:image/png;base64,second-tab');
        } finally { await screen.unmount(); }
    });

    it.each(['managed first', 'alias first'])('follows the personal tab after managed takeover (%s)', async order => {
        const browserSessionId = 'shared-group';
        const { screen } = await renderPage([connected([{ ...auth, browserSessionId }])]);
        let previous: readonly BrowserDaemonViewV1[] | undefined;
        const rows = new Map<string, BrowserDaemonViewV1>();
        const open = async (viewId: string, adapterKind: 'userBrowserExtension' | 'chromiumSidecar') => act(async () => {
            rows.set(viewId, discoveryRow(browserSessionId, viewId, adapterKind));
            const discovery = reconcileBrowserDiscovery(previous, [...rows.values()]);
            previous = discovery.views;
            const watcher = stream.byGroup.get(browserSessionId)!;
            for (const event of discovery.events) watcher.onBrowserEvent!(event);
            watcher.onDiscoveredViews?.(discovery.views);
        });
        try {
            await open('shared', 'userBrowserExtension');
            const takeover = () => open('shared', 'chromiumSidecar');
            const renamed = () => open('personal-alias', 'userBrowserExtension');
            if (order === 'managed first') { await takeover(); await renamed(); }
            else { await renamed(); await takeover(); }

            expect(screen.findByTestId(`browser-tab-group-picture:${browserSessionId}`)?.props.source.uri)
                .toBe('data:image/png;base64,personal-alias');
            await screen.pressByTestIdAsync(`browser-tab-group:${browserSessionId}`);
            const href = navigation.push.mock.lastCall?.[0];
            expect(new URL(String(href), 'https://happier.test').searchParams.get('browserViewId')).toBe('personal-alias');
        } finally { await screen.unmount(); }
    });

    it('reselects a surviving personal view when a suspended card misses a Close', async () => {
        const browserSessionId = 'shared-group';
        const { screen } = await renderPage([connected([{ ...auth, browserSessionId }])]);
        const picture = () => screen.findByTestId(`browser-tab-group-picture:${browserSessionId}`)?.props.source.uri;
        const setAppState = async (state: AppState) => act(async () => {
            host.state = state;
            for (const listener of host.listeners) listener(state);
        });
        let previous: readonly BrowserDaemonViewV1[] | undefined;
        const discover = async (rows: readonly BrowserDaemonViewV1[]) => act(async () => {
            const discovery = reconcileBrowserDiscovery(previous, rows);
            previous = discovery.views;
            const watcher = stream.byGroup.get(browserSessionId)!;
            for (const event of discovery.events) watcher.onBrowserEvent!(event);
            watcher.onDiscoveredViews?.(discovery.views);
        });
        const first = discoveryRow(browserSessionId, 'page-a', 'userBrowserExtension');
        const second = discoveryRow(browserSessionId, 'page-b', 'userBrowserExtension');
        const managed = discoveryRow(browserSessionId, 'managed-view', 'chromiumSidecar');
        try {
            await discover([first, second]);
            expect(picture()).toBe('data:image/png;base64,page-a');
            await setAppState('background');
            expect(stream.byGroup.get(browserSessionId)?.enabled).toBe(false);
            expect(picture()).toBe('data:image/png;base64,page-a');
            await setAppState('active');
            // No discovery snapshot arrives while the Machine is unreachable.
            expect(picture()).toBe('data:image/png;base64,page-a');
            await discover([managed, second]);
            await discover([managed, second]);
            expect(picture()).toBe('data:image/png;base64,page-b');
            await screen.pressByTestIdAsync(`browser-tab-group:${browserSessionId}`);
            const href = navigation.push.mock.lastCall?.[0];
            expect(new URL(String(href), 'https://happier.test').searchParams.get('browserViewId')).toBe('page-b');
            await discover([managed]);
            expect(picture()).toBeUndefined();
            await screen.pressByTestIdAsync(`browser-tab-group:${browserSessionId}`);
            expect(navigation.navigateToSession).toHaveBeenCalledWith(auth.sessionId, { serverId: 'home_1' });
        } finally {
            await setAppState('active');
            await screen.unmount();
        }
    });

    it('shows every tab group of the Machine with its live page and opens the one pressed', async () => {
        const { screen } = await renderPage([connected([{ ...auth, lastStep: { kind: 'click', target: 'Sign in', at: Date.now() } }, billing])]);
        expect(screen.getTextContent()).toContain('Auth refactor 3 tabs · Clicking “Sign in”');
        expect(screen.getTextContent()).toContain('Recent activity');
        expect(screen.getTextContent()).not.toContain('Working');
        expect(screen.getTextContent()).not.toContain('happier · ');
        expect(screen.findByTestId('browser-tab-group-picture:session_auth')).not.toBeNull();
        expect(stream.byGroup.get('session_billing')).toMatchObject({ interactionEnabled: false });
        await screen.pressByTestIdAsync('browser-tab-group:session_billing');
        expect(navigation.navigateToSession).toHaveBeenCalledWith('session_billing', { serverId: 'home_1' });
        await screen.unmount();
    });

    it('takes each live card to its own browser view when two groups belong to one Session', async () => {
        const secondGroup = { ...billing, sessionId: auth.sessionId };
        const { screen } = await renderPage([connected([auth, secondGroup])]);
        try {
            for (const [group, viewId] of [[auth, 'personal-auth'], [secondGroup, 'personal-billing']] as const) {
                await act(async () => { stream.byGroup.get(group.browserSessionId)!.onBrowserEvent!({
                    kind: 'viewOpened', eventId: viewId, occurredAt: 1, browserSessionId: group.browserSessionId,
                    viewId, platform: 'web', adapterKind: 'userBrowserExtension', engineKind: 'streamedSurface',
                    target: { kind: 'externalUrl', targetId: viewId, url: 'https://app.test/' },
                    adapterCapabilities: buildBrowserAdapterCapabilities({
                        adapterKind: 'userBrowserExtension', supportedTargetKinds: ['externalUrl'], supportedRenderEngines: ['streamedSurface'],
                    }),
                }); });
                await screen.pressByTestIdAsync(`browser-tab-group:${group.browserSessionId}`);
                const href = navigation.push.mock.lastCall?.[0];
                expect(href).toBeTypeOf('string');
                const destination = new URL(String(href), 'https://happier.test');
                expect(destination.pathname).toBe('/session/' + auth.sessionId);
                expect(destination.searchParams.get('serverId')).toBe('home_1');
                expect(destination.searchParams.get('mobileSurface') ?? destination.searchParams.get('right')).toBe('browser');
                expect(destination.searchParams.get('browserSessionId')).toBe(group.browserSessionId);
                expect(destination.searchParams.get('browserViewId')).toBe(viewId);
            }
        } finally { await screen.unmount(); }
    });

    it('does not carry the previous Machine’s groups across a Session handoff', async () => {
        let resolveSecondMachine!: (value: unknown) => void;
        const secondMachine = { promise: new Promise<unknown>(resolve => { resolveSecondMachine = resolve; }), resolve: (value: unknown) => resolveSecondMachine(value) };
        const disconnected = { status: 'disconnected', supportsCdpAutomation: false, attachedTabCount: 0 };
        const executeAction = vi.fn(async (_actionId: string, input: unknown) => ({
            ok: true,
            result: typeof input === 'object' && input !== null && 'machineId' in input && input.machineId === 'machine_1'
                ? connected([auth])
                : await secondMachine.promise,
        }));
        const page = (serverId: string, machineId: string) => <BrowserTabGroupsPage sessionId="session_auth"
            serverId={serverId} machineId={machineId} machineName={machineId} executeAction={executeAction} />;
        const screen = await renderScreen(page('home_1', 'machine_1'));
        try {
            await flushHookEffects({ cycles: 3, turns: 3 });
            expect(screen.findByTestId('browser-tab-group:session_auth')).not.toBeNull();

            await screen.update(page('home_2', 'machine_2'));
            expect(screen.findByTestId('browser-tab-group:session_auth')).toBeNull();
            expect(screen.findByTestId('browser-tab-groups-loading')).not.toBeNull();

            await act(async () => { secondMachine.resolve(disconnected); });
            expect(screen.findByTestId('browser-tab-group:session_auth')).toBeNull();
            expect(screen.findByTestId('browser-tab-groups-unavailable')).not.toBeNull();
        } finally {
            await screen.unmount();
            secondMachine.resolve(disconnected);
        }
    });

    it('explains how to reconnect when Firefox is no longer reachable', async () => {
        const { screen } = await renderPage([{ status: 'disconnected', attachedTabCount: 0 }]);
        try {
            expect(screen.getTextContent()).toContain('Open your browser on MacBook Pro and press the Happier extension.');
            expect(screen.getTextContent()).not.toContain('Chrome');
        } finally { await screen.unmount(); }
    });

    it('says the one thing that needs the person: a tab the agent had to skip, or Chrome to connect', async () => {
        const skipped = await renderPage([connected([{ ...auth, skippedTabs: [{ tabId: 4, title: 'Settings', reason: 'browser_page' }] }])]);
        expect(skipped.screen.findByTestId('browser-tab-groups-skipped')).not.toBeNull();
        expect(skipped.screen.getTextContent()).toContain('1 tab skipped');
        await skipped.screen.unmount();
        const away = await renderPage([
            { status: 'not_installed', attachedTabCount: 0 },
            { status: 'disconnected', attachedTabCount: 0 },
        ]);
        try {
            await away.screen.pressByTestIdAsync('browser-tab-groups-connect');
            expect(away.executeAction).toHaveBeenCalledWith('browser.bridge.installHost', { machineId: 'machine_1' }, expect.anything());
            await flushHookEffects({ cycles: 3, turns: 3 });
            expect(away.screen.getTextContent()).toContain(t('browserPresence.tabGroups.offlineBody', { machine: 'MacBook Pro' }));
            // Set up once, for one browser: the same installer stays in reach for the next one.
            await away.screen.pressByTestIdAsync('browser-tab-groups-connect');
            expect(away.executeAction.mock.calls.filter(([id]) => id === 'browser.bridge.installHost')).toHaveLength(2);
        } finally { await away.screen.unmount(); }
    });
});
