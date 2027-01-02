import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import renderer, { act } from 'react-test-renderer';
import { createDeferred, createSessionAccessFixture, createSessionFixture, createSessionViewerFixture, renderScreen as renderTestScreen, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { storage } from '@/sync/domains/state/storage';
import type { Session } from '@/sync/domains/state/storageTypes';
import type { ConcurrentSessionListCacheByServerId } from '@/sync/domains/session/listing/concurrentSessionListCache';
import { areServerProfileIdentifiersEquivalent, getActiveServerSnapshot, setActiveServerId } from '@/sync/domains/server/serverProfiles';
import { markSessionSurfaceVisible, resetSessionSurfaceVisibilityForTests } from '@/sync/domains/session/sessionSurfaceVisibility';
import { localSettingsParse } from '@/sync/domains/settings/localSettings';
import { settingsParse } from '@/sync/domains/settings/settings';
import { restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { setRuntimeFetch, type RuntimeFetch } from '@/utils/system/runtimeFetch';
import { setScreenSharingPrivacyActive } from '@/desktop/capture/useNativeRecordingActive';
import { ManagedMachineV1Schema, type ManagedMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { PUSH_NOTIFICATION_SOUND_IDS } from '@happier-dev/protocol/push/pushNotificationActions';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { createDesktopSecureStorageBoundary } from '@/dev/testkit/mocks/desktopSecureStorage';
import { installBrowserNotificationApiStub } from '@/dev/testkit/mocks/browserNotification';
import type { DesktopAppWindowSurface } from '@/desktop/window/appWindowSurface';
import { setActiveServerAndSwitch } from '@/sync/domains/server/activeServerSwitch';
import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { installTimerCensus } from '@/dev/testkit/performance/timerCensus';


type ReactActEnvironmentGlobal = typeof globalThis & {
    IS_REACT_ACT_ENVIRONMENT?: boolean;
};
(globalThis as ReactActEnvironmentGlobal).IS_REACT_ACT_ENVIRONMENT = true;

const reactNativeRuntime = vi.hoisted(() => ({
    platformOs: 'ios' as 'web' | 'ios' | 'android',
    isDesktopHost: false,
}));
const nativeSurfaceListeners = vi.hoisted(() => new Map<string, Set<(event: { payload: unknown }) => void>>());

let visibleSessionIdsValue: string[] = [];
let visibleSessionAddressesValue: string[] = [];
let localSettingsValue: Record<string, unknown> = {
    localNotificationsEnabled: true,
    localNotificationsShowReady: true,
    localNotificationsShowReadyMessageText: true,
    localNotificationsShowPendingPermissionRequests: true,
    localNotificationsShowPendingUserActionRequests: true,
};
let accountSettingsValue = settingsParse({});
let mutedScopes: unknown = [];
let restoredHome: Awaited<ReturnType<typeof restoreServerAccountForTest>> | null = null;
type NotificationSessionFixture = Partial<Omit<Session, 'metadata'>> & {
    metadata?: Partial<NonNullable<Session['metadata']>>;
};
const finishedAlertFollow = {
    follows: true, notificationLevel: 'all_messages', policy: { preset: 'everything' },
} as const;
const initialState = storage.getInitialState();
const homes = createHomeGovernanceHarness();
const desktopSecureStorage = createDesktopSecureStorageBoundary();
let managedMachines: ManagedMachineV1[] = [];
let desktopAppWindowSurfaces: readonly DesktopAppWindowSurface[] = [];
let browserRuntime: Awaited<ReturnType<typeof installBrowserRuntimeForTests>> | null = null;
const notificationHttp: RuntimeFetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.pathname === '/v1/machines/managed/actions/list') return Response.json({
        machines: managedMachines.filter(machine => {
            const home = homes.findByServerUrl(url.origin);
            return home && areServerProfileIdentifiersEquivalent(machine.homeId, home.serverId);
        }),
    });
    if (url.pathname === '/v2/account/session-delivery-mutes') return Response.json({ scopes: mutedScopes });
    return createEmptyAccountBootstrapHttpResponse(`${url.pathname}${url.search}`, init) ?? homes.request(input, init);
};
let sessionsByIdValue: Record<string, NotificationSessionFixture> = {
    'session-1': {
        id: 'session-1',
        serverId: 'srv_home_a',
        encryptionMode: 'plain',
        access: createSessionAccessFixture(),
        active: true,
        metadata: {
            summary: {
                text: 'Ready session',
                updatedAt: 1,
            },
        },
    },
};
let concurrentSessionListCacheByServerIdValue: ConcurrentSessionListCacheByServerId = {
    'srv_home_a': { serverName: 'Home A', listObservation: { phase: 'ready', lastSuccessAt: 1 } },
    'srv_home_b': { serverName: 'Home B', listObservation: { phase: 'ready', lastSuccessAt: 1 } },
};

type ExpoLocalNotificationParams =
    Parameters<typeof import('../channels/sendExpoLocalNotification')['sendExpoLocalNotification']>[0];

const sendExpoLocalNotification = vi.hoisted(() => vi.fn(async (_params: ExpoLocalNotificationParams) => 'notif-1'));
const nativeNotificationShow = vi.hoisted(() => vi.fn(async (_notification: unknown): Promise<void> => {}));
const cancelScheduledNotification = vi.hoisted(() => vi.fn(async (_identifier: string) => undefined));
const routerNavigate = vi.hoisted(() => vi.fn());

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ router: { navigate: routerNavigate } }).module;
});

// Expo is the native OS boundary; keep the real inventory and reminder selection beneath it.
vi.mock('expo-notifications', async (importOriginal) => ({
    ...await importOriginal<typeof import('expo-notifications')>(),
    cancelScheduledNotificationAsync: cancelScheduledNotification,
}));

async function setActiveAccountSettings(raw: Record<string, unknown>): Promise<void> {
    accountSettingsValue = settingsParse(raw);
    const { saveAccountSettings } = await import('@/sync/domains/state/accountSettingsPersistence');
    const serverId = getActiveServerSnapshot().serverId;
    const accountId = serverId === 'srv_home_b' ? 'account-b' : 'account-a';
    saveAccountSettings({ serverId, accountId }, accountSettingsValue, 3);
}

/** Message text and Session titles stay out of an alert until the Account asks for them. */
const showAlertContent = () => setActiveAccountSettings({
    attentionDeliveryPolicyV1: { v: 1, privacy: { defaultPreviewBehavior: 'include_preview' } },
});

async function expectNotificationDelivery(assertion: () => void): Promise<void> {
    // The public arrival bus is fire-and-forget; Account and mute admission finish asynchronously.
    await waitForHomeGovernance(async () => {
        await act(async () => {});
        assertion();
    });
}

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({ Platform: { get OS() { return reactNativeRuntime.platformOs; } } });
});

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    const translations: Record<string, string> = {
        'notifications.activity.defaultSessionTitle': 'Session',
        'notifications.activity.readyFallbackBody': 'Turn finished. Open the session to continue.',
        'notifications.activity.requestLabels.command': 'Command',
        'notifications.activity.requestLabels.file': 'File',
        'notifications.activity.requestLabels.selectOne': 'Select one',
        'notifications.activity.requestLabels.selectMultiple': 'Select multiple',
        'notifications.activity.requestLabels.customAnswer': 'Custom answer allowed',
        'notifications.activity.permissionFallbackBody': 'Approval required.',
        'notifications.activity.userActionFallbackBody': 'This session needs your input.',
        'session.access.pending': 'Encrypted access pending',
    };
    return createTextModuleMock({ translate: (key: string) => translations[key] ?? key });
});

// Publish fixtures at the same real state boundary the notification source reads.
// No activity selector, Account scope, policy, or profile decision is stubbed.
async function renderScreen(element: React.ReactElement) {
    // A case may select web after the native beforeEach restore. Seed that
    // platform's genuine credential SDK store instead of bypassing TokenStorage.
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    let restoredPlatformCredentials = false;
    for (const serverUrl of ['https://stack.example.test', 'https://secondary.example.test']) {
        const home = homes.findByServerUrl(serverUrl);
        if (home?.accountId && !await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId: home.serverId })) {
            await homes.switchAccount(home.serverId, home.accountId);
            restoredPlatformCredentials = true;
        }
    }
    setRuntimeFetch(notificationHttp);
    if (restoredPlatformCredentials) {
        const { sync } = await import('@/sync/sync');
        await sync.refreshSessions({ awaitSessionListHydration: true });
    }
    const sessions = Object.fromEntries(Object.entries(sessionsByIdValue).map(([id, fixture]) => {
        return [id, createSessionFixture({
            active: true,
            ...fixture,
            viewer: fixture.viewer ?? createSessionViewerFixture({
                relevance: { relevant: true, reasons: ['owned_by_me'] },
                follow: finishedAlertFollow,
            }),
            id,
            encryptedContentAvailability: fixture.encryptedContentAvailability,
            metadata: fixture.metadata ? { path: '', host: '', ...fixture.metadata } : null,
        })];
    }));
    storage.setState({ sessions, settings: accountSettingsValue,
        localSettings: localSettingsParse(localSettingsValue),
        concurrentSessionListCacheByServerId: concurrentSessionListCacheByServerIdValue });
    for (const sessionId of visibleSessionIdsValue) {
        const address = visibleSessionAddressesValue.find((value) => value.endsWith(`:${sessionId}`));
        markSessionSurfaceVisible(sessionId, address?.slice(0, -sessionId.length - 1) ?? 'srv_home_a');
    }
    const screen = await renderTestScreen(element);
    // Credential binding retires unowned retained list observations. The list
    // producer publishes this Home's current observation after that binding.
    await act(async () => {
        storage.setState({ concurrentSessionListCacheByServerId: concurrentSessionListCacheByServerIdValue });
    });
    return screen;
}

vi.mock('@/utils/platform/desktopHost', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/utils/platform/desktopHost')>()),
    isDesktopHost: () => reactNativeRuntime.isDesktopHost,
    desktopHostKind: () => reactNativeRuntime.isDesktopHost ? 'tauri' : null,
    invokeDesktopHost: async (command: string, args?: Readonly<Record<string, unknown>>) => {
        if (command.startsWith('desktop_secure_storage_')) return desktopSecureStorage.invoke(command, args);
        if (command === 'desktop_app_window_surfaces') return desktopAppWindowSurfaces;
        if (command === 'desktop_app_window_surface') return;
        if (command === 'desktop_notification_show') return nativeNotificationShow(args?.notification);
        if (command === 'desktop_notification_list') return [];
        if (command === 'desktop_notification_take_responses') return [];
        throw new Error(`Unexpected desktop command ${command}`);
    },
    listenDesktopHostEvent: async (event: string, handler: (payload: unknown) => void) => {
        const listener = (event: { payload: unknown }) => handler(event.payload);
        const listeners = nativeSurfaceListeners.get(event) ?? new Set();
        nativeSurfaceListeners.set(event, listeners);
        listeners.add(listener);
        return () => { listeners.delete(listener); };
    },
}));

vi.mock('../channels/sendExpoLocalNotification', () => ({
    sendExpoLocalNotification,
}));

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
await loadSyncSingletonForTests();

vi.mock('@tauri-apps/plugin-notification', () => ({ isPermissionGranted: async () => true,
    requestPermission: async () => 'granted', sendNotification: vi.fn() }));

describe('ActivityLocalNotificationRuntime', () => {
    beforeEach(async () => {
        managedMachines = [];
        mutedScopes = [];
        storage.setState(initialState, true);
        for (const [serverId, serverUrl, name, accountId] of [
            ['srv_home_a', 'https://stack.example.test', 'Home A', 'account-a'],
            ['srv_home_b', 'https://secondary.example.test', 'Home B', 'account-b'],
        ]) {
            await homes.addHome({ serverUrl, name, serverIdentityId: serverId, accountId, active: false });
        }
        await setActiveServerId('srv_home_a');
        const { saveAccountSettings } = await import('@/sync/domains/state/accountSettingsPersistence');
        saveAccountSettings({ serverId: 'srv_home_a', accountId: 'account-a' }, settingsParse({}), 1);
        saveAccountSettings({ serverId: 'srv_home_b', accountId: 'account-b' }, settingsParse({}), 1);
        restoredHome = await restoreServerAccountForTest({ serverUrl: 'https://stack.example.test', serverIdentityId: 'srv_home_a', accountId: 'account-a',
            request: notificationHttp });
        storage.getState().activateProfileScope({ serverId: 'srv_home_a', accountId: 'account-a' });
        // Preserve the Home's real Account/profile/currentness replies while varying mute policy.
        setRuntimeFetch(notificationHttp);
        // Complete the real empty-Account bootstrap before each case publishes its Session fixtures.
        const { sync } = await import('@/sync/sync');
        await sync.refreshSessions({ awaitSessionListHydration: true });
    });

    afterEach(async () => {
        setScreenSharingPrivacyActive(false);
        standardCleanup();
        vi.unstubAllGlobals();
        nativeSurfaceListeners.clear();
        desktopAppWindowSurfaces = [];
        await restoredHome?.dispose(); restoredHome = null;
        vi.restoreAllMocks();
        resetSessionSurfaceVisibilityForTests();
        storage.setState(initialState, true);
        await homes.reset();
        desktopSecureStorage.values.clear();
        reactNativeRuntime.platformOs = 'ios';
        reactNativeRuntime.isDesktopHost = false;
        visibleSessionIdsValue = [];
        visibleSessionAddressesValue = [];
        localSettingsValue = {
            localNotificationsEnabled: true,
            localNotificationsShowReady: true,
            localNotificationsShowReadyMessageText: true,
            localNotificationsShowPendingPermissionRequests: true,
            localNotificationsShowPendingUserActionRequests: true,
        };
        accountSettingsValue = settingsParse({});
        sessionsByIdValue = {
            'session-1': {
                id: 'session-1',
                serverId: 'srv_home_a',
                encryptionMode: 'plain',
                access: createSessionAccessFixture(),
                active: true,
                metadata: {
                    summary: {
                        text: 'Ready session',
                        updatedAt: 1,
                    },
                },
            },
        };
        concurrentSessionListCacheByServerIdValue = {
            'srv_home_a': { serverName: 'Home A', listObservation: { phase: 'ready', lastSuccessAt: 1 } },
            'srv_home_b': { serverName: 'Home B', listObservation: { phase: 'ready', lastSuccessAt: 1 } },
        };
        sendExpoLocalNotification.mockClear();
        nativeNotificationShow.mockClear();
        routerNavigate.mockClear();

        const { resetActivityLocalNotificationRuntimeForTests } = await import('./activityLocalNotificationBus');
        resetActivityLocalNotificationRuntimeForTests();
        const { resetActivityAlertPresentationNotesForTests } = await import('../remoteAlerts/activityAlertPresentationNotes');
        resetActivityAlertPresentationNotesForTests();
        browserRuntime?.restore();
        browserRuntime = null;
    });

    it('schedules the provider deletion reminder and cancels a withdrawn deadline on a managed inventory push', async () => {
        const cancel = cancelScheduledNotification;
        const now = Date.now();
        managedMachines = [ManagedMachineV1Schema.parse({ id: 'deletion-box', homeId: 'srv_home_a', custodianAccountId: 'account-a',
            launch: { provider: { pluginId: 'custom.compute', localId: 'vm' }, schemaVersion: 1, name: 'Build box', choices: {} },
            resource: { contributionRef: { pluginId: 'custom.compute', localId: 'vm' }, schemaVersion: 1, value: { id: 'native-box' } },
            allocation: 'bound', creationState: 'active', desired: 'stop', desiredWhen: 'now', intentRevision: 1,
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
            observation: { observedAt: now, availability: 'present', power: 'stopped', storage: 'retained',
                deletionNotices: [{ kind: 'stopped-storage', at: now + 3 * 86_400_000,
                    rule: { kind: 'after-stop', afterMs: 14 * 86_400_000 }, consequence: 'disk-deleted' }] },
        })];
        const { ActivityLocalNotificationRuntime } = await import('./ActivityLocalNotificationRuntime');
        const screen = await renderScreen(<ActivityLocalNotificationRuntime />);
        await expectNotificationDelivery(() => expect(sendExpoLocalNotification.mock.calls.map(([value]) => value)).toContainEqual(
            expect.objectContaining({ title: 'Build box', identifier: expect.any(String), date: new Date(now + 86_400_000) })));
        const identifier = sendExpoLocalNotification.mock.calls.find(([value]) => value.title === 'Build box')![0].identifier!;
        cancel.mockClear();
        sendExpoLocalNotification.mockClear();
        managedMachines = managedMachines.map(machine => ({ ...machine, observation: { ...machine.observation!, deletionNotices: [] } }));
        await act(async () => publishHomeAccountChange('srv_home_a'));
        await expectNotificationDelivery(() => expect(cancel.mock.calls.map(([value]) => value)).toContain(identifier));
        expect(sendExpoLocalNotification.mock.calls.filter(([value]) => value.title === 'Build box')).toEqual([]);
        await screen.unmount();
    });

    it.each(['web', 'desktop'] as const)('delivers an already-due managed inventory reminder through the %s notification channel', async host => {
        reactNativeRuntime.platformOs = 'web';
        reactNativeRuntime.isDesktopHost = host === 'desktop';
        if (host === 'web') browserRuntime = await installBrowserRuntimeForTests({ url: 'https://happier.example.test/' });
        const browser = installBrowserNotificationApiStub('granted');
        const now = Date.now();
        managedMachines = [ManagedMachineV1Schema.parse({ id: 'due-deletion-box', homeId: 'srv_home_a', custodianAccountId: 'account-a',
            launch: { provider: { pluginId: 'custom.compute', localId: 'vm' }, schemaVersion: 1, name: 'Retained build box', choices: {} },
            resource: { contributionRef: { pluginId: 'custom.compute', localId: 'vm' }, schemaVersion: 1, value: { id: 'retained-box' } },
            allocation: 'bound', creationState: 'active', desired: 'stop', desiredWhen: 'now', intentRevision: 1,
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
            observation: { observedAt: now, availability: 'present', power: 'stopped', storage: 'retained',
                deletionNotices: [{ kind: 'stopped-storage', at: now + 86_400_000,
                    rule: { kind: 'after-stop', afterMs: 14 * 86_400_000 }, consequence: 'disk-deleted' }] },
        })];
        const { ActivityLocalNotificationRuntime } = await import('./ActivityLocalNotificationRuntime');
        const screen = await renderScreen(<ActivityLocalNotificationRuntime />);
        try {
            await expectNotificationDelivery(() => {
                const delivered = host === 'web' ? browser.shown : nativeNotificationShow.mock.calls.map(([value]) => value);
                expect(delivered).toContainEqual(expect.objectContaining({ title: 'Retained build box' }));
            });
            expect(sendExpoLocalNotification).not.toHaveBeenCalled();
            if (host === 'web') {
                await act(async () => {
                    expect(await setActiveServerAndSwitch({ serverId: 'srv_home_b', scope: 'tab', refreshAuth: null })).not.toBe('blocked');
                });
                await act(async () => { browser.shown[0]!.onclick?.(); });
                await vi.waitFor(() => expect(getActiveServerSnapshot().serverId).toBe('srv_home_a'));
                expect(routerNavigate).toHaveBeenCalledWith(expect.stringContaining('due-deletion-box'));
            }
        } finally {
            await screen.unmount();
        }
    });

    it('changes only the edited Home deadline through 2d→1d→2d and cancels its retired mounted browser schedule', async () => {
        reactNativeRuntime.platformOs = 'web';
        const browser = installBrowserNotificationApiStub('granted');
        const day = 86_400_000;
        const now = Date.now();
        managedMachines = ['srv_home_a', 'srv_home_b'].map((homeId, index) => ManagedMachineV1Schema.parse({
            id: 'same-managed-id', homeId, custodianAccountId: index === 0 ? 'account-a' : 'account-b',
            launch: { provider: { pluginId: 'custom.compute', localId: 'vm' }, schemaVersion: 1, name: `Retained box ${index}`, choices: {} },
            resource: { contributionRef: { pluginId: 'custom.compute', localId: 'vm' }, schemaVersion: 1, value: { id: `retained-${index}` } },
            allocation: 'bound', creationState: 'active', desired: 'stop', desiredWhen: 'now', intentRevision: 1,
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
            observation: { observedAt: now, availability: 'present', power: 'stopped', storage: 'retained',
                deletionNotices: [{ kind: 'stopped-storage', at: now + (3 + index) * day,
                    rule: { kind: 'after-stop', afterMs: 14 * day }, consequence: 'disk-deleted' }] },
        }));
        const { ActivityLocalNotificationRuntime } = await import('./ActivityLocalNotificationRuntime');
        // Both Homes sign in on this platform first; that waits on the real clock.
        await (await renderScreen(<></>)).unmount();
        vi.useFakeTimers();
        vi.setSystemTime(now);
        const census = installTimerCensus(stack => stack.includes('managedMachineDeletionNotification') ? 'reminder' : null);
        const screen = await renderScreen(<ActivityLocalNotificationRuntime />);
        try {
            const deadlines = () => census.read().filter(timer => timer.consumer === 'reminder');
            await vi.waitFor(async () => {
                await act(async () => {});
                expect(deadlines()).toHaveLength(2);
            });
            const siblingDeadline = deadlines().find(timer => timer.delayMs > day)!;
            await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
            await act(async () => setActiveAccountSettings({ managedMachineDeletionReminderLeadTimeMs: day }));
            await vi.waitFor(() => expect(deadlines()).toHaveLength(2));
            // A sibling restart would shorten its recorded remaining delay after the clock moved.
            expect(deadlines()).toContainEqual(siblingDeadline);
            await act(async () => { await vi.advanceTimersByTimeAsync(day - 1_000); });
            expect(browser.shown).toHaveLength(0);
            await act(async () => setActiveAccountSettings({ managedMachineDeletionReminderLeadTimeMs: 2 * day }));
            await vi.waitFor(() => expect(browser.shown.map(item => item.title)).toEqual(['Retained box 0']));
            await act(async () => { await vi.advanceTimersByTimeAsync(day); });
            expect(browser.shown.map(item => item.title)).toEqual(['Retained box 0', 'Retained box 1']);
            expect(new Set(browser.shown.map(item => item.options?.tag)).size).toBe(2);
            expect(deadlines()).toHaveLength(0);
        } finally {
            await screen.unmount();
            census.stop();
            vi.useRealTimers();
        }
    });

    it('suppresses notifications for the focused full-window Session while main is hidden and resumes after blur', async () => {
        reactNativeRuntime.platformOs = 'web';
        reactNativeRuntime.isDesktopHost = true;
        const surface = { windowId: 'full-b', homeId: 'srv_home_a', accountId: 'account-a', sessionId: 'session-1', focused: true };
        vi.stubGlobal('document', { visibilityState: 'hidden', hasFocus: () => false });
        desktopAppWindowSurfaces = [surface];
        vi.stubGlobal('__TAURI_INTERNALS__', { metadata: { currentWindow: { label: 'main' } } });
        const { ActivityLocalNotificationRuntime } = await import('./ActivityLocalNotificationRuntime');
        const { CurrentSessionPresentationRuntime } = await import('@/components/sessions/presentation/CurrentSessionPresentationRuntime');
        const { notifyActivityReady } = await import('./activityLocalNotificationBus');
        const screen = await renderScreen(<><CurrentSessionPresentationRuntime /><ActivityLocalNotificationRuntime /></>);
        await act(async () => {
            notifyActivityReady({ serverId: 'srv_home_a', sessionId: 'session-1' }, [], undefined, 'focused-ready');
        });
        await act(async () => {
            for (const listener of nativeSurfaceListeners.get('desktopAppWindow://surface') ?? []) {
                listener({ payload: { ...surface, focused: false } });
            }
            notifyActivityReady({ serverId: 'srv_home_a', sessionId: 'session-1' }, [], undefined, 'background-ready');
        });
        await expectNotificationDelivery(() => expect(nativeNotificationShow).toHaveBeenCalledTimes(1));
        await screen.unmount();
        expect(nativeSurfaceListeners.get('desktopAppWindow://surface')?.size).toBe(0);
    });

    it('does not demand mute policy for notification arrivals on a browser without an OS delivery channel', async () => {
        reactNativeRuntime.platformOs = 'web';
        let muteReads = 0;
        setRuntimeFetch(async (url, init) => {
            if (new URL(String(url)).pathname === '/v2/account/session-delivery-mutes') {
                muteReads += 1;
                return Response.json({ scopes: [] });
            }
            return notificationHttp(url, init);
        });
        const { ActivityLocalNotificationRuntime } = await import('./ActivityLocalNotificationRuntime');
        const { notifyActivityReady } = await import('./activityLocalNotificationBus');
        const screen = await renderScreen(<ActivityLocalNotificationRuntime />);
        await act(async () => {
            for (let index = 0; index < 100; index++) {
                notifyActivityReady({ serverId: 'srv_home_a', sessionId: 'session-1' }, []);
            }
        });
        expect(muteReads).toBe(0);
        expect(sendExpoLocalNotification).not.toHaveBeenCalled();
        expect(nativeNotificationShow).not.toHaveBeenCalled();
        await act(async () => { screen.tree.unmount(); });
    });

    it.each(['badge', 'notification'] as const)('does not scan the large Account for the unsupported browser %s runtime', async (kind) => {
        reactNativeRuntime.platformOs = 'web';
        const sessions = Object.fromEntries(Array.from({ length: 1_000 }, (_, index) => {
            const id = `session-${index}`;
            return [id, createSessionFixture({ id, serverId: 'srv_home_a' })];
        }));
        const Runtime = kind === 'badge'
            ? (await import('@/activity/badges/ActivityBadgeRuntime')).ActivityBadgeRuntime
            : (await import('./ActivityLocalNotificationRuntime')).ActivityLocalNotificationRuntime;
        let corpusEnumerations = 0;
        // Observe real source reads without replacing the selectors or the store.
        // Other mounted policy consumers remain free to read their own sources.
        const observer: ProxyHandler<typeof sessions> = {
            ownKeys(target) {
                if (/createActivityAttentionStoreSourceSelector|createLocalActivityBadgeSnapshotSelector/.test(new Error().stack ?? '')) {
                    corpusEnumerations += 1;
                }
                return Reflect.ownKeys(target);
            },
        };
        const observed = new Proxy(sessions, observer);
        storage.setState({ sessions: observed, isDataReady: true });
        const screen = await renderTestScreen(<Runtime />);
        expect(corpusEnumerations).toBe(0);
        for (let seq = 1; seq <= 100; seq += 1) {
            await act(async () => {
                storage.setState({ sessions: new Proxy({ ...sessions,
                    'session-0': { ...sessions['session-0'], seq },
                }, observer) });
            });
        }
        expect(corpusEnumerations).toBe(0);
        await screen.unmount();
    });

    it('omits recording-private notifications and delivers the next event after sharing ends', async () => {
        accountSettingsValue = settingsParse({ sessionListHiddenTagIdsWhileRecording: { srv_home_a: ['private'] } });
        const { ActivityLocalNotificationRuntime } = await import('./ActivityLocalNotificationRuntime');
        const { notifyActivityReady } = await import('./activityLocalNotificationBus');
        const screen = await renderScreen(<ActivityLocalNotificationRuntime />);
        await act(async () => {
            storage.getState().setSessionTagAssignmentsOptimistic('srv_home_a', 'session-1', ['private']);
            setScreenSharingPrivacyActive(true);
            notifyActivityReady({ serverId: 'srv_home_a', sessionId: 'session-1' }, []);
        });
        await act(async () => {});
        expect(sendExpoLocalNotification).not.toHaveBeenCalled();
        await act(async () => {
            setScreenSharingPrivacyActive(false);
            notifyActivityReady({ serverId: 'srv_home_a', sessionId: 'session-1' }, []);
        });
        await expectNotificationDelivery(() => expect(sendExpoLocalNotification).toHaveBeenCalledTimes(1));
        await screen.unmount();
    });

    it('preserves first-install changelog initialization on an ordinary browser', async () => {
        reactNativeRuntime.platformOs = 'web';
        const { MMKV } = await import('react-native-mmkv');
        const device = new MMKV();
        const key = 'changelog-last-viewed-release-id';
        const baselineKey = 'release-notes-legacy-changelog-auto-seen-baseline';
        const previous = device.getString(key);
        const previousBaseline = device.getString(baselineKey);
        device.delete(key);
        device.delete(baselineKey);
        try {
            const { getLatestReleaseId, getLastViewedReleaseId } = await import('@/changelog');
            const { getLegacyChangelogAutoSeenBaseline } = await import('@/changelog/releaseNotes/storage');
            const { ActivityBadgeRuntime } = await import('@/activity/badges/ActivityBadgeRuntime');
            const latest = getLatestReleaseId();
            expect(latest).not.toBeNull();
            const screen = await renderTestScreen(<ActivityBadgeRuntime />);
            expect(getLastViewedReleaseId()).toBe(latest);
            expect(getLegacyChangelogAutoSeenBaseline()).toBe(latest);
            await screen.unmount();
        } finally {
            if (previous === undefined) device.delete(key); else device.set(key, previous);
            if (previousBaseline === undefined) device.delete(baselineKey); else device.set(baselineKey, previousBaseline);
        }
    });

    it('does not schedule an OS alert for a muted source and preserves its source row', async () => {
        mutedScopes = [{ kind: 'sender_session', sessionId: 'session-1' }];
        const { ActivityLocalNotificationRuntime } = await import('./ActivityLocalNotificationRuntime');
        const { notifyActivitySessionUpdate } = await import('./activityLocalNotificationBus');
        const screen = await renderScreen(<ActivityLocalNotificationRuntime />);
        await act(async () => {
            notifyActivitySessionUpdate({ address: { serverId: 'srv_home_a', sessionId: 'session-1' },
                event: 'message', committedSequence: { sequenceDomain: 'session_transcript', sequence: 1 } });
        });
        expect(sendExpoLocalNotification).not.toHaveBeenCalled();
        expect(storage.getState().sessions['session-1']).toBeDefined();
        await screen.unmount();
    });

    it('does not notify an accessible but unfollowed Team reader', async () => {
        sessionsByIdValue['session-1'] = {
            id: 'session-1', serverId: 'srv_home_a', accessLevel: 'edit', active: true,
            viewer: {
                latestFailureSeq: null,
                readState: { state: 'not_started' },
                relevance: { relevant: false, reasons: [] },
                follow: { follows: false, notificationLevel: null },
                attention: { needsAttention: false, reasons: [], primary: null, presentation: 'full' },
                notification: { level: 'none', source: 'none' },
            },
        };
        const { ActivityLocalNotificationRuntime } = await import('./ActivityLocalNotificationRuntime');
        const { notifyActivityAgentRequest } = await import('./activityLocalNotificationBus');
        const screen = await renderScreen(<ActivityLocalNotificationRuntime />);
        await act(async () => {
            notifyActivityAgentRequest({ address: { serverId: 'srv_home_a', sessionId: 'session-1' },
                requestId: 'request-1', requestKind: 'user_action', toolName: 'AskUserQuestion', toolArgs: {} });
        });
        expect(sendExpoLocalNotification).not.toHaveBeenCalled();
        await act(async () => { screen.tree.unmount(); });
    });

    it('delivers the same Home currentness the list owner observed', async () => {
        concurrentSessionListCacheByServerIdValue = {
            'srv_home_a': {
                serverName: 'Home A',
                listObservation: { phase: 'offline', lastSuccessAt: null },
            },
        };
        const { ActivityLocalNotificationRuntime } = await import('./ActivityLocalNotificationRuntime');
        const { notifyActivityReady } = await import('./activityLocalNotificationBus');
        const screen = await renderScreen(<ActivityLocalNotificationRuntime />);

        await act(async () => {
            notifyActivityReady({ serverId: 'srv_home_a', sessionId: 'session-1' }, []);
        });

        // An alert from a Home Happier can no longer reach says so, using the one observation the
        // list owner published rather than a delivery-time clock (Lane 07.4 §2, L07-R42). This
        // harness renders translation keys, so the assertion names the shared copy owner's key;
        // the words themselves are owned by the context projector's own suite.
        await expectNotificationDelivery(() => expect(sendExpoLocalNotification.mock.calls[0]?.[0]?.title).toContain('homeFreshness.offline'));
        await act(async () => { screen.tree.unmount(); });
    });

    it('does not call a reachable Home stale however long ago it last succeeded', async () => {
        concurrentSessionListCacheByServerIdValue = {
            'srv_home_a': { serverName: 'Home A', listObservation: { phase: 'ready', lastSuccessAt: 1 } },
        };
        const { ActivityLocalNotificationRuntime } = await import('./ActivityLocalNotificationRuntime');
        const { notifyActivityReady } = await import('./activityLocalNotificationBus');
        const screen = await renderScreen(<ActivityLocalNotificationRuntime />);

        await act(async () => {
            notifyActivityReady({ serverId: 'srv_home_a', sessionId: 'session-1' }, []);
        });

        await expectNotificationDelivery(() => expect(sendExpoLocalNotification).toHaveBeenCalled());
        expect(sendExpoLocalNotification.mock.calls[0]?.[0]?.title ?? '').not.toContain('homeFreshness');
        await act(async () => { screen.tree.unmount(); });
    });

    it('suppresses one local/remote duplicate for the same V2 ready event in both arrival orders', async () => {
        sessionsByIdValue['session-1'] = {
            id: 'session-1', serverId: 'srv_home_a', accessLevel: 'view',
            // Real access on an active Session, so the assertions below turn on
            // alert dedupe rather than on event eligibility.
            access: createSessionAccessFixture(),
            active: true,
            viewer: {
                latestFailureSeq: null,
                readState: { state: 'tracking', lastViewedSessionSeq: 1, unreadSince: null },
                relevance: { relevant: true, reasons: ['followed_by_me'] },
                follow: finishedAlertFollow,
                attention: { needsAttention: true, reasons: ['ready_after_read'], primary: 'ready_after_read', presentation: 'full' },
                notification: { level: 'all_messages', source: 'preference' },
            },
        };
        const { noteActivityAlertPresented, resetActivityAlertPresentationNotesForTests } =
            await import('../remoteAlerts/activityAlertPresentationNotes');
        const { resolveRemoteAlertForegroundPresentation } =
            await import('../remoteAlerts/resolveRemoteAlertForegroundPresentation');
        const remoteReady = (messageSeq: number) => ({
            type: 'activity_alert',
            v: 2,
            serverId: 'srv_home_a',
            sessionId: 'session-1',
            accountId: 'account-a',
            event: { type: 'ready', sequenceDomain: 'session_transcript', messageSeq },
            previewBehavior: 'title_only',
        });
        resetActivityAlertPresentationNotesForTests();
        const remoteFirst = resolveRemoteAlertForegroundPresentation({
            data: remoteReady(7),
            isSessionVisible: () => false,
        });
        expect(remoteFirst).toMatchObject({
            kind: 'present',
            target: { eventIdentity: 'message-seq:session_transcript:7' },
        });
        if (remoteFirst.kind !== 'present') throw new Error('Expected routable V2 ready alert');
        const { resolveForegroundNotificationBehavior } = await import('../resolveForegroundNotificationBehavior');
        await expect(resolveForegroundNotificationBehavior({
            content: { data: remoteReady(7) },
            localSettings: localSettingsParse(localSettingsValue),
            now: new Date('2026-09-26T12:00:00Z'),
            isSessionVisible: () => false,
        })).resolves.toBe('full');
        const { ActivityLocalNotificationRuntime } = await import('./ActivityLocalNotificationRuntime');
        const { notifyActivityReady } = await import('./activityLocalNotificationBus');
        const screen = await renderScreen(<ActivityLocalNotificationRuntime />);
        await act(async () => {
            notifyActivityReady({ serverId: 'srv_home_a', sessionId: 'session-1' }, [{
                kind: 'agent-text', id: 'ready-7', createdAt: 1, seq: 7, text: 'Ready',
            } as any, {
                // A later message in the same rich catch-up batch must not
                // replace the identity of the committed ready event.
                kind: 'agent-text', id: 'later-8', createdAt: 2, seq: 8, text: 'Later',
            } as any], {
                sequenceDomain: 'session_transcript',
                sequence: 7,
            });
        });
        await expectNotificationDelivery(() => expect(sendExpoLocalNotification).toHaveBeenCalledTimes(1));
        await expect(resolveForegroundNotificationBehavior({
            content: sendExpoLocalNotification.mock.calls[0]![0],
            localSettings: localSettingsParse(localSettingsValue),
            now: new Date('2026-09-26T12:00:00Z'),
            isSessionVisible: () => false,
        })).resolves.toBe('off');

        // The consumed note suppresses one duplicate, never the next committed event.
        await act(async () => {
            notifyActivityReady({ serverId: 'srv_home_a', sessionId: 'session-1' }, [{
                kind: 'agent-text', id: 'ready-8', createdAt: 2, seq: 8, text: 'Ready again',
            } as any]);
        });
        await expectNotificationDelivery(() => expect(sendExpoLocalNotification).toHaveBeenCalledTimes(2));

        resetActivityAlertPresentationNotesForTests();
        sendExpoLocalNotification.mockClear();
        await act(async () => {
            notifyActivityReady({ serverId: 'srv_home_a', sessionId: 'session-1' }, [{
                kind: 'agent-text', id: 'ready-9-local-first', createdAt: 3, seq: 9, text: 'Ready locally',
            } as any, {
                kind: 'agent-text', id: 'later-10-local-first', createdAt: 4, seq: 10, text: 'Later locally',
            } as any], {
                sequenceDomain: 'session_transcript',
                sequence: 9,
            });
        });
        await expectNotificationDelivery(() => expect(sendExpoLocalNotification).toHaveBeenCalledTimes(1));
        await resolveForegroundNotificationBehavior({
            content: sendExpoLocalNotification.mock.calls[0]![0],
            localSettings: localSettingsParse(localSettingsValue),
            now: new Date('2026-09-26T12:00:00Z'),
            isSessionVisible: () => false,
        });
        await expect(resolveForegroundNotificationBehavior({
            content: { data: remoteReady(9) },
            localSettings: localSettingsParse(localSettingsValue),
            now: new Date('2026-09-26T12:00:00Z'),
            isSessionVisible: () => false,
        })).resolves.toBe('off');
        expect(resolveRemoteAlertForegroundPresentation({
            data: remoteReady(8),
            isSessionVisible: () => false,
        })).toMatchObject({ kind: 'present' });

        // Identityless local observations remain eligible and cannot consume a
        // committed V2 note merely because the Session and category match.
        noteActivityAlertPresented({ accountId: 'account-a',
            address: remoteFirst.target.address,
            event: remoteFirst.target.event,
            identity: remoteFirst.target.eventIdentity!,
            source: 'home_remote_alert',
        });
        await act(async () => {
            notifyActivityReady({ serverId: 'srv_home_a', sessionId: 'session-1' }, []);
        });
        await expectNotificationDelivery(() => expect(sendExpoLocalNotification).toHaveBeenCalledTimes(2));
        resetActivityAlertPresentationNotesForTests();
        await act(async () => { screen.tree.unmount(); });
    });

    it.each([
        { transport: 'Home question', scenario: 'keeps distinct timed replacements' },
        { transport: 'rich question', scenario: 'keeps distinct timed replacements' },
        { transport: 'rich permission', scenario: 'keeps distinct timed replacements' },
        { transport: 'Home permission', scenario: 'suppresses a timed local duplicate after an untimed remote alert' },
        { transport: 'Home permission', scenario: 'suppresses an untimed remote duplicate after a timed local alert' },
        { transport: 'Home question', scenario: 'suppresses a timed local duplicate after an untimed remote alert' },
        { transport: 'Home question', scenario: 'suppresses an untimed remote duplicate after a timed local alert' },
    ] as const)(
        '$transport $scenario',
        async ({ transport, scenario }) => {
            await setActiveAccountSettings({ attentionDeliveryPolicyV1: { v: 1, foregroundBehavior: 'full' } });
            const { buildAgentRequestNotificationContent } = await import('@happier-dev/protocol/activity/agentRequestNotificationContent');
            const { resolveActivityRemoteAlertEventForPersonalEventV2 } = await import('@happier-dev/protocol/push/activityRemoteAlert');
            const { PUSH_NOTIFICATION_CATEGORY_IDS } = await import('@happier-dev/protocol/push/pushNotificationActions');
            const { resolveForegroundNotificationBehavior } = await import('../resolveForegroundNotificationBehavior');
            const { resetActivityAlertPresentationNotesForTests } = await import('../remoteAlerts/activityAlertPresentationNotes');
            const { ActivityLocalNotificationRuntime } = await import('./ActivityLocalNotificationRuntime');
            const { notifyActivityAgentRequest } = await import('./activityLocalNotificationBus');
            const screen = await renderScreen(<ActivityLocalNotificationRuntime />);
            const address = { serverId: 'srv_home_a', sessionId: 'session-1' };
            const requestKind = transport.endsWith('permission') ? 'permission' : 'user_action';
            const requestId = 'reused-request';
            const turnId = 'same-turn';
            const arrival = (content: Parameters<typeof resolveForegroundNotificationBehavior>[0]['content']) =>
                resolveForegroundNotificationBehavior({ content, localSettings: localSettingsParse(localSettingsValue),
                    now: new Date('2026-09-26T12:00:00Z'), isSessionVisible: () => false });
            const remote = (requestCreatedAt?: number) => transport.startsWith('Home')
                ? arrival({ data: {
                    type: 'activity_alert', v: 2, ...address, accountId: 'account-a',
                    event: resolveActivityRemoteAlertEventForPersonalEventV2(
                        requestKind === 'permission' ? 'permission_required' : 'user_action_required',
                        undefined, turnId, requestId, requestCreatedAt,
                    ),
                    previewBehavior: 'title_only',
                } })
                : arrival({
                    data: {
                        ...buildAgentRequestNotificationContent({
                            kind: requestKind, sessionId: address.sessionId, requestId, turnId, requestCreatedAt,
                            toolName: requestKind === 'permission' ? 'Bash' : 'AskUserQuestion',
                        }).data,
                        serverUrl: 'https://stack.example.test',
                    },
                    categoryIdentifier: requestKind === 'permission'
                        ? PUSH_NOTIFICATION_CATEGORY_IDS.permissionRequestV1 : PUSH_NOTIFICATION_CATEGORY_IDS.userActionRequestV1,
                });
            const local = async (requestCreatedAt?: number) => {
                const previousCalls = sendExpoLocalNotification.mock.calls.length;
                await act(async () => { notifyActivityAgentRequest({ address, requestId, turnId, requestKind, requestCreatedAt }); });
                await expectNotificationDelivery(() => expect(sendExpoLocalNotification).toHaveBeenCalledTimes(previousCalls + 1));
                return arrival(sendExpoLocalNotification.mock.calls[previousCalls]![0]);
            };

            try {
                resetActivityAlertPresentationNotesForTests();
                if (scenario === 'suppresses a timed local duplicate after an untimed remote alert') {
                    await expect(remote()).resolves.toBe('full');
                    await expect(local(10)).resolves.toBe('off');
                    return;
                }
                if (scenario === 'suppresses an untimed remote duplicate after a timed local alert') {
                    await expect(local(10)).resolves.toBe('full');
                    await expect(remote()).resolves.toBe('off');
                    return;
                }
                await expect(remote(10)).resolves.toBe('full');
                await expect(local(20)).resolves.toBe('full');
                await expect(remote(20)).resolves.toBe('off');

                resetActivityAlertPresentationNotesForTests();
                await expect(local(30)).resolves.toBe('full');
                await expect(remote(40)).resolves.toBe('full');
                await expect(local(40)).resolves.toBe('off');

                resetActivityAlertPresentationNotesForTests();
                await expect(remote(50)).resolves.toBe('full');
                await expect(remote(60)).resolves.toBe('full');
                await expect(local(50)).resolves.toBe('off');
                await expect(local(60)).resolves.toBe('off');

                resetActivityAlertPresentationNotesForTests();
                await expect(remote()).resolves.toBe('full');
                await expect(local()).resolves.toBe('off');
            } finally {
                resetActivityAlertPresentationNotesForTests();
                await screen.unmount();
            }
        },
    );

    it('does not conflate identityless state-derived ready observations', async () => {
        const { noteActivityAlertPresented } = await import('../remoteAlerts/activityAlertPresentationNotes');
        noteActivityAlertPresented({ accountId: 'account-a',
            address: { serverId: 'srv_home_a', sessionId: 'session-1' },
            event: 'ready',
            identity: 'message-seq:session_transcript:7',
            source: 'home_remote_alert',
        });
        const { ActivityLocalNotificationRuntime } = await import('./ActivityLocalNotificationRuntime');
        const { notifyActivityReady } = await import('./activityLocalNotificationBus');
        const screen = await renderScreen(<ActivityLocalNotificationRuntime />);

        await act(async () => {
            notifyActivityReady({ serverId: 'srv_home_a', sessionId: 'session-1' }, []);
        });

        await expectNotificationDelivery(() => expect(sendExpoLocalNotification).toHaveBeenCalledTimes(1));
        await act(async () => { screen.tree.unmount(); });
    });

    it('does not record presentation when platform acceptance fails or its response is lost', async () => {
        const response = createDeferred<string>();
        sendExpoLocalNotification.mockImplementationOnce(() => response.promise);
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const { consumeOtherLegActivityAlertPresentation } =
            await import('../remoteAlerts/activityAlertPresentationNotes');
        const { ActivityLocalNotificationRuntime } = await import('./ActivityLocalNotificationRuntime');
        const { notifyActivityReady } = await import('./activityLocalNotificationBus');
        const screen = await renderScreen(<ActivityLocalNotificationRuntime />);
        const presentation = { accountId: 'account-a',
            address: { serverId: 'srv_home_a', sessionId: 'session-1' },
            event: 'ready' as const,
            identity: 'message-seq:session_transcript:22',
            source: 'home_remote_alert' as const,
        };

        await act(async () => {
            notifyActivityReady(presentation.address, [{
                kind: 'agent-text', id: 'ready-22', createdAt: 1, seq: 22, text: 'Ready',
            } as any], { sequenceDomain: 'session_transcript', sequence: 22 });
        });
        await act(async () => {
            response.reject(new Error('platform response lost'));
            await response.promise.catch(() => undefined);
        });

        expect(consumeOtherLegActivityAlertPresentation(presentation)).toBe(false);
        consoleError.mockRestore();
        await act(async () => { screen.tree.unmount(); });
    });

    it('does not record presentation when the desktop platform declines the notification', async () => {
        reactNativeRuntime.platformOs = 'web';
        reactNativeRuntime.isDesktopHost = true;
        nativeNotificationShow.mockRejectedValueOnce(new Error('OS notification declined'));
        const { consumeOtherLegActivityAlertPresentation } =
            await import('../remoteAlerts/activityAlertPresentationNotes');
        const { ActivityLocalNotificationRuntime } = await import('./ActivityLocalNotificationRuntime');
        const { notifyActivityReady } = await import('./activityLocalNotificationBus');
        const screen = await renderScreen(<ActivityLocalNotificationRuntime />);
        const presentation = { accountId: 'account-a',
            address: { serverId: 'srv_home_a', sessionId: 'session-1' },
            event: 'ready' as const,
            identity: 'message-seq:session_transcript:23',
            source: 'home_remote_alert' as const,
        };

        await act(async () => {
            notifyActivityReady(presentation.address, [{
                kind: 'agent-text', id: 'ready-23', createdAt: 1, seq: 23, text: 'Ready',
            } as any], { sequenceDomain: 'session_transcript', sequence: 23 });
        });

        await expectNotificationDelivery(() => expect(nativeNotificationShow).toHaveBeenCalledTimes(1));
        expect(consumeOtherLegActivityAlertPresentation(presentation)).toBe(false);
        await act(async () => { screen.tree.unmount(); });
    });

    it('preserves status-only privacy for a Finished occurrence selected by Home', async () => {
        const viewer: NonNullable<Session['viewer']> = {
            latestFailureSeq: null,
            readState: { state: 'tracking', lastViewedSessionSeq: 1, unreadSince: null },
            relevance: { relevant: true, reasons: ['followed_by_me'] },
            follow: { follows: true, notificationLevel: 'important', policy: { preset: 'important' } },
            attention: { needsAttention: true, reasons: ['ready_after_read'], primary: 'ready_after_read', presentation: 'status_only' },
            notification: { level: 'important', source: 'preference' },
        };
        sessionsByIdValue['session-1'] = {
            id: 'session-1', serverId: 'srv_home_a', accessLevel: 'view', viewer,
            metadata: { summary: { text: 'Private title', updatedAt: 1 } },
        };
        const { ActivityLocalNotificationRuntime } = await import('./ActivityLocalNotificationRuntime');
        const { notifyActivityReady } = await import('./activityLocalNotificationBus');
        const screen = await renderScreen(<ActivityLocalNotificationRuntime />);
        await act(async () => {
            notifyActivityReady({ serverId: 'srv_home_a', sessionId: 'session-1' }, undefined,
                { sequenceDomain: 'session_transcript', sequence: 1 });
        });
        // Status-only privacy withholds the private title and the message preview, not the
        // authorized structural context this viewer already sees on the row (L07-R42/L07-I37).
        await expectNotificationDelivery(() => expect(sendExpoLocalNotification).toHaveBeenCalledWith(expect.objectContaining({
            title: 'Session · Home A',
            body: 'Turn finished. Open the session to continue.',
        })));
        const statusOnly = sendExpoLocalNotification.mock.calls[0]?.[0];
        expect(`${statusOnly?.title} ${statusOnly?.body}`).not.toContain('Private title');
        await act(async () => { screen.tree.unmount(); });
    });

    it('does not expose retained Session content when settled encrypted availability is locked', async () => {
        sessionsByIdValue['session-1'] = {
            id: 'session-1',
            serverId: 'srv_home_a',
            access: createSessionAccessFixture(),
            active: true,
            encryptedContentAvailability: 'encrypted_access_pending',
            metadata: { summary: { text: 'Private retained title', updatedAt: 1 } },
            viewer: {
                latestFailureSeq: null,
                readState: { state: 'tracking', lastViewedSessionSeq: 1, unreadSince: null },
                relevance: { relevant: true, reasons: ['owned_by_me'] },
                follow: finishedAlertFollow,
                attention: { needsAttention: true, reasons: ['ready_after_read'], primary: 'ready_after_read', presentation: 'full' },
                notification: { level: 'all_messages', source: 'preference' },
            },
        };
        const { ActivityLocalNotificationRuntime } = await import('./ActivityLocalNotificationRuntime');
        const { notifyActivityReady } = await import('./activityLocalNotificationBus');
        const screen = await renderScreen(<ActivityLocalNotificationRuntime />);

        await act(async () => {
            notifyActivityReady({ serverId: 'srv_home_a', sessionId: 'session-1' }, [{
                kind: 'agent-text',
                id: 'private-message',
                createdAt: 1,
                text: 'Private retained response',
            } as any]);
        });

        await expectNotificationDelivery(() => expect(sendExpoLocalNotification).toHaveBeenCalled());
        const notification = sendExpoLocalNotification.mock.calls[0]?.[0];
        expect(notification?.title).toBe('Session · Home A · Encrypted access pending');
        expect(notification?.body).not.toContain('Private');
        await act(async () => { screen.tree.unmount(); });
    });

    it('does not expose retained Session content when E2EE availability is absent', async () => {
        sessionsByIdValue['session-1'] = {
            id: 'session-1',
            serverId: 'srv_home_a',
            access: createSessionAccessFixture(),
            active: true,
            encryptionMode: 'e2ee',
            metadata: { summary: { text: 'Private retained title', updatedAt: 1 } },
            viewer: {
                latestFailureSeq: null,
                readState: { state: 'tracking', lastViewedSessionSeq: 1, unreadSince: null },
                relevance: { relevant: true, reasons: ['owned_by_me'] },
                follow: finishedAlertFollow,
                attention: { needsAttention: true, reasons: ['ready_after_read'], primary: 'ready_after_read', presentation: 'full' },
                notification: { level: 'all_messages', source: 'preference' },
            },
        };
        const { ActivityLocalNotificationRuntime } = await import('./ActivityLocalNotificationRuntime');
        const { notifyActivityReady } = await import('./activityLocalNotificationBus');
        const screen = await renderScreen(<ActivityLocalNotificationRuntime />);

        await act(async () => {
            notifyActivityReady({ serverId: 'srv_home_a', sessionId: 'session-1' }, [{
                kind: 'agent-text',
                id: 'private-message',
                createdAt: 1,
                text: 'Private retained response',
            } as any]);
        });

        await expectNotificationDelivery(() => expect(sendExpoLocalNotification).toHaveBeenCalled());
        const notification = sendExpoLocalNotification.mock.calls[0]?.[0];
        expect(notification?.title).toBe('Session · Home A');
        expect(notification?.body).not.toContain('Private');
        await act(async () => { screen.tree.unmount(); });
    });

    it.each(['permission', 'user_action'] as const)('delivers generic %s notifications when device request previews are disabled', async (requestKind) => {
        localSettingsValue = { attentionDeviceOverridesV1: { localNotifications: { requestPreviewBehavior: 'status_only' } } };
        sessionsByIdValue['session-1'] = {
            ...sessionsByIdValue['session-1'],
            metadata: { summary: { text: 'Unique private request title', updatedAt: 1 } },
        };
        const { ActivityLocalNotificationRuntime } = await import('./ActivityLocalNotificationRuntime');
        const { notifyActivityAgentRequest } = await import('./activityLocalNotificationBus');
        const screen = await renderScreen(<ActivityLocalNotificationRuntime />);
        await act(async () => { notifyActivityAgentRequest({
            address: { serverId: 'srv_home_a', sessionId: 'session-1' }, requestId: 'private-request', requestKind,
            toolName: requestKind === 'permission' ? 'Bash' : 'AskUserQuestion',
            toolArgs: requestKind === 'permission' ? { command: 'cat private.txt' }
                : { questions: [{ question: 'Private question?', options: [{ label: 'Secret option' }] }] },
        }); });
        await expectNotificationDelivery(() => expect(sendExpoLocalNotification).toHaveBeenCalled());
        const notification = sendExpoLocalNotification.mock.calls[0]?.[0];
        expect(notification).toEqual(expect.objectContaining({
            // The device preview override hides the private request details and Session title while
            // the authorized Home context still identifies the alert (L07-R42/L07-I37).
            title: 'Session · Home A',
            body: requestKind === 'permission' ? 'Approval required.' : 'This session needs your input.',
            data: expect.objectContaining({ requestId: 'private-request' }),
        }));
        expect(`${notification?.title} ${notification?.body}`).not.toContain('Unique private request title');
        await act(async () => { screen.tree.unmount(); });
    });

    it('keeps the Session title but omits ready message content under title-only privacy', async () => {
        await setActiveAccountSettings({
            attentionDeliveryPolicyV1: {
                v: 1,
                privacy: { defaultPreviewBehavior: 'title_only' },
            },
        });
        sessionsByIdValue['session-1'] = {
            ...sessionsByIdValue['session-1'],
            metadata: { summary: { text: 'Readable private title', updatedAt: 1 } },
        };
        const { ActivityLocalNotificationRuntime } = await import('./ActivityLocalNotificationRuntime');
        const { notifyActivityReady } = await import('./activityLocalNotificationBus');
        const screen = await renderScreen(<ActivityLocalNotificationRuntime />);

        await act(async () => {
            notifyActivityReady({ serverId: 'srv_home_a', sessionId: 'session-1' }, [{
                kind: 'agent-text', id: 'private-body', createdAt: 1, text: 'Private body preview',
            } as any]);
        });

        await expectNotificationDelivery(() => expect(sendExpoLocalNotification).toHaveBeenCalledWith(expect.objectContaining({
            title: 'Readable private title · Home A',
            body: 'Turn finished. Open the session to continue.',
        })));
        await act(async () => { screen.tree.unmount(); });
    });

    it('uses the exact recipient Home policy before and after active-Home switches for equal Session ids', async () => {
        const { saveAccountSettings } = await import('@/sync/domains/state/accountSettingsPersistence');
        saveAccountSettings({ serverId: 'srv_home_a', accountId: 'account-a' }, settingsParse({
            attentionDeliveryPolicyV1: {
                v: 1,
                privacy: { defaultPreviewBehavior: 'include_preview' },
            },
        }), 2);
        saveAccountSettings({ serverId: 'srv_home_b', accountId: 'account-b' }, settingsParse({
            attentionDeliveryPolicyV1: {
                v: 1,
                quietHours: {
                    enabled: true,
                    timezone: 'UTC',
                    windows: [{ startLocalTime: '00:00', endLocalTime: '23:59' }],
                },
                channels: {
                    local_notification: { quietHoursBehavior: 'silent' },
                },
                privacy: { defaultPreviewBehavior: 'status_only' },
            },
        }), 2);
        sessionsByIdValue['session-1'] = {
            id: 'session-1',
            serverId: 'srv_home_b',
            encryptionMode: 'plain',
            access: createSessionAccessFixture(),
            active: true,
            metadata: { summary: { text: 'Home B private title', updatedAt: 1 } },
        };
        const { ActivityLocalNotificationRuntime } = await import('./ActivityLocalNotificationRuntime');
        const { notifyActivityReady } = await import('./activityLocalNotificationBus');
        const screen = await renderScreen(<ActivityLocalNotificationRuntime />);

        for (const [index, activeServerId] of ['srv_home_a', 'srv_home_b'].entries()) {
            await act(async () => { await setActiveServerId(activeServerId); });
            await act(async () => {
                notifyActivityReady({ serverId: 'srv_home_b', sessionId: 'session-1' }, [{
                    kind: 'agent-text', id: `private-${activeServerId}`, createdAt: 1,
                    text: 'Home B private body',
                } as any]);
            });
            await expectNotificationDelivery(() => expect(sendExpoLocalNotification).toHaveBeenCalledTimes(index + 1));
        }

        for (const [notification] of sendExpoLocalNotification.mock.calls) {
            expect(notification).toEqual(expect.objectContaining({
                // The recipient Home's status-only policy withholds its private title and body while
                // still naming the exact Home the alert came from (L07-R42/L07-I37).
                title: 'Session · Home B',
                body: 'Turn finished. Open the session to continue.',
                sound: null,
                data: expect.objectContaining({
                    serverId: 'srv_home_b',
                    sessionId: 'session-1',
                    serverUrl: 'https://secondary.example.test',
                }),
            }));
            expect(`${notification.title} ${notification.body}`).not.toContain('Home B private');
        }

        await act(async () => {
            saveAccountSettings({ serverId: 'srv_home_b', accountId: 'account-b' }, settingsParse({
                attentionDeliveryPolicyV1: {
                    v: 1,
                    channels: { local_notification: { enabled: false } },
                },
            }), 3);
        });
        await act(async () => {
            notifyActivityReady({ serverId: 'srv_home_b', sessionId: 'session-1' }, []);
        });
        await expectNotificationDelivery(() => expect(sendExpoLocalNotification).toHaveBeenCalledTimes(2));
        await act(async () => { screen.tree.unmount(); });
    });

    it('sends ready events to the Expo local notification channel when enabled', async () => {
        await showAlertContent();
        const { ActivityLocalNotificationRuntime } = await import('./ActivityLocalNotificationRuntime');
        const { notifyActivityReady } = await import('./activityLocalNotificationBus');

        let tree: renderer.ReactTestRenderer | null = null;
        tree = (await renderScreen(<ActivityLocalNotificationRuntime />)).tree;

        await act(async () => {
            notifyActivityReady({ serverId: 'srv_home_a', sessionId: 'session-1' }, [
                {
                    kind: 'agent-text',
                    id: 'message-1',
                    createdAt: 1,
                    text: 'Everything is ready.',
                } as any,
            ]);
        });

        await expectNotificationDelivery(() => expect(sendExpoLocalNotification).toHaveBeenCalledWith(expect.objectContaining({
            title: 'Ready session · Home A',
            body: 'Everything is ready.',
            data: expect.objectContaining({ sessionId: 'session-1' }),
            sound: 'happier_soft.wav',
        })));
        expect(nativeNotificationShow).not.toHaveBeenCalled();

        await act(async () => {
            tree?.unmount();
        });
    });

    it('uses the captured secondary Home for lookup, context, routing, and suppression', async () => {
        visibleSessionIdsValue = ['session-1'];
        visibleSessionAddressesValue = ['srv_home_a:session-1'];
        sessionsByIdValue['session-1'] = { id: 'session-1', serverId: 'srv_home_b' };
        const { ActivityLocalNotificationRuntime } = await import('./ActivityLocalNotificationRuntime');
        const { notifyActivityReady } = await import('./activityLocalNotificationBus');
        const screen = await renderScreen(<ActivityLocalNotificationRuntime />);

        await act(async () => {
            notifyActivityReady({ serverId: 'srv_home_b', sessionId: 'session-1' }, []);
        });

        await expectNotificationDelivery(() => expect(sendExpoLocalNotification).toHaveBeenCalledWith(expect.objectContaining({
            title: 'Session · Home B',
            data: expect.objectContaining({
                sessionId: 'session-1',
                serverUrl: 'https://secondary.example.test',
            }),
        })));
        await act(async () => { screen.tree.unmount(); });
    });

    it('uses the generic ready body when rich ready previews are disabled locally', async () => {
        await showAlertContent();
        const { ActivityLocalNotificationRuntime } = await import('./ActivityLocalNotificationRuntime');
        const { notifyActivityReady } = await import('./activityLocalNotificationBus');

        localSettingsValue = {
            ...localSettingsValue,
            localNotificationsShowReadyMessageText: false,
        };

        let tree: renderer.ReactTestRenderer | null = null;
        tree = (await renderScreen(<ActivityLocalNotificationRuntime />)).tree;

        await act(async () => {
            notifyActivityReady({ serverId: 'srv_home_a', sessionId: 'session-1' }, [
                {
                    kind: 'agent-text',
                    id: 'message-1',
                    createdAt: 1,
                    text: 'Everything is ready.',
                } as any,
            ]);
        });

        await expectNotificationDelivery(() => expect(sendExpoLocalNotification).toHaveBeenCalledWith(expect.objectContaining({
            body: 'Turn finished. Open the session to continue.',
        })));
        const notification = sendExpoLocalNotification.mock.calls[0]?.[0];
        expect(notification?.title).toContain('Home A');
        expect(notification?.title).not.toContain('Ready session');
        expect(notification?.body).not.toContain('Everything is ready.');

        await act(async () => {
            tree?.unmount();
        });
    });

    it('suppresses same-session notifications while the session is already open', async () => {
        visibleSessionIdsValue = ['session-1'];

        const { ActivityLocalNotificationRuntime } = await import('./ActivityLocalNotificationRuntime');
        const { notifyActivityReady } = await import('./activityLocalNotificationBus');

        let tree: renderer.ReactTestRenderer | null = null;
        tree = (await renderScreen(<ActivityLocalNotificationRuntime />)).tree;

        await act(async () => {
            notifyActivityReady({ serverId: 'srv_home_a', sessionId: 'session-1' }, []);
        });

        expect(sendExpoLocalNotification).not.toHaveBeenCalled();
        expect(nativeNotificationShow).not.toHaveBeenCalled();

        await act(async () => {
            tree?.unmount();
        });
    });

    it('delivers a native alert for the open Session when the app is backgrounded', async () => {
        visibleSessionIdsValue = ['session-1'];
        const { reactNativeWebAppState } = await import('@/dev/testkit/mocks/reactNative');
        const { ActivityLocalNotificationRuntime } = await import('./ActivityLocalNotificationRuntime');
        const { notifyActivityReady } = await import('./activityLocalNotificationBus');
        const screen = await renderScreen(<ActivityLocalNotificationRuntime />);

        try {
            await act(async () => {
                reactNativeWebAppState.emit('background');
                notifyActivityReady({ serverId: 'srv_home_a', sessionId: 'session-1' }, []);
            });
            await expectNotificationDelivery(() => expect(sendExpoLocalNotification).toHaveBeenCalledTimes(1));
        } finally {
            await act(async () => reactNativeWebAppState.emit('active'));
            await screen.unmount();
        }
    });

    it('sends same-session Tauri notifications when the desktop window is not active', async () => {
        await showAlertContent();
        const globalWithDocument = globalThis as unknown as { document?: unknown };
        const originalDocument = globalWithDocument.document;
        globalWithDocument.document = {
            visibilityState: 'hidden',
            hasFocus: () => false,
        };
        reactNativeRuntime.platformOs = 'web';
        reactNativeRuntime.isDesktopHost = true;
        visibleSessionIdsValue = ['session-1'];

        try {
            const { ActivityLocalNotificationRuntime } = await import('./ActivityLocalNotificationRuntime');
            const { notifyActivityReady } = await import('./activityLocalNotificationBus');

            let tree: renderer.ReactTestRenderer | null = null;
            tree = (await renderScreen(<ActivityLocalNotificationRuntime />)).tree;

            await act(async () => {
                notifyActivityReady({ serverId: 'srv_home_a', sessionId: 'session-1' }, []);
            });

            expect(sendExpoLocalNotification).not.toHaveBeenCalled();
            await expectNotificationDelivery(() => expect(nativeNotificationShow).toHaveBeenCalledWith(expect.objectContaining({
                title: 'Ready session · Home A',
            })));

            await act(async () => {
                tree?.unmount();
            });
        } finally {
            globalWithDocument.document = originalDocument;
        }
    });

    it('suppresses reused ready notifications for the active direct-session view', async () => {
        visibleSessionIdsValue = ['session-1'];
        sessionsByIdValue = {
            'session-1': {
                id: 'session-1',
                serverId: 'srv_home_a',
                active: true,
                metadata: {
                    summary: {
                        text: 'Direct session',
                        updatedAt: 1,
                    },
                    externalSessionV1: {
                        v: 1,
                        agentId: 'claude',
                        machineId: 'machine-1',
                        remoteSessionId: 'remote-1',
                        source: { kind: 'claudeConfig', configDir: '/tmp/.claude', projectId: 'proj-1' },
                    },
                },
            },
        };

        const { ActivityLocalNotificationRuntime } = await import('./ActivityLocalNotificationRuntime');
        const { notifyActivityReady } = await import('./activityLocalNotificationBus');

        let tree: renderer.ReactTestRenderer | null = null;
        tree = (await renderScreen(<ActivityLocalNotificationRuntime />)).tree;

        await act(async () => {
            notifyActivityReady({ serverId: 'srv_home_a', sessionId: 'session-1' }, []);
        });

        expect(sendExpoLocalNotification).not.toHaveBeenCalled();
        expect(nativeNotificationShow).not.toHaveBeenCalled();

        await act(async () => {
            tree?.unmount();
        });
    });

    it('suppresses notifications for visible background sessions even when a different leaf is focused', async () => {
        visibleSessionIdsValue = ['session-1', 'session-2'];
        sessionsByIdValue['session-2'] = { ...sessionsByIdValue['session-1'], id: 'session-2' };

        const { ActivityLocalNotificationRuntime } = await import('./ActivityLocalNotificationRuntime');
        const { notifyActivityReady } = await import('./activityLocalNotificationBus');

        let tree: renderer.ReactTestRenderer | null = null;
        tree = (await renderScreen(<ActivityLocalNotificationRuntime />)).tree;

        await act(async () => {
            notifyActivityReady({ serverId: 'srv_home_a', sessionId: 'session-2' }, []);
        });

        expect(sendExpoLocalNotification).not.toHaveBeenCalled();
        expect(nativeNotificationShow).not.toHaveBeenCalled();

        await act(async () => {
            tree?.unmount();
        });
    });

    it('respects per-topic device-local toggles and routes tauri events to the desktop channel', async () => {
        await showAlertContent();
        reactNativeRuntime.platformOs = 'web';
        reactNativeRuntime.isDesktopHost = true;
        localSettingsValue = {
            ...localSettingsValue,
            localNotificationsShowReady: false,
        };

        const { ActivityLocalNotificationRuntime } = await import('./ActivityLocalNotificationRuntime');
        const { notifyActivityReady, notifyActivityAgentRequest } = await import('./activityLocalNotificationBus');

        let tree: renderer.ReactTestRenderer | null = null;
        tree = (await renderScreen(<ActivityLocalNotificationRuntime />)).tree;

        await act(async () => {
            notifyActivityReady({ serverId: 'srv_home_a', sessionId: 'session-1' }, []);
            notifyActivityAgentRequest({
                address: { serverId: 'srv_home_a', sessionId: 'session-1' },
                requestId: 'req-7',
                requestKind: 'permission',
                toolName: 'Bash',
                toolArgs: { command: 'pwd' },
            });
        });

        expect(sendExpoLocalNotification).not.toHaveBeenCalled();
        await expectNotificationDelivery(() => expect(nativeNotificationShow).toHaveBeenCalledWith(expect.objectContaining({
            title: 'Ready session · Home A',
            body: 'Command: pwd',
            data: expect.objectContaining({ serverId: 'srv_home_a', sessionId: 'session-1', accountId: 'account-a', requestId: 'req-7' }),
            actions: [],
            identifier: expect.any(String),
        })));

        await act(async () => {
            tree?.unmount();
        });
    });

    it('suppresses local notifications during account quiet hours', async () => {
        await setActiveAccountSettings({
            attentionDeliveryPolicyV1: {
                v: 1,
                quietHours: {
                    enabled: true,
                    timezone: 'UTC',
                    windows: [{ startLocalTime: '00:00', endLocalTime: '23:59' }],
                },
            },
        });

        const { ActivityLocalNotificationRuntime } = await import('./ActivityLocalNotificationRuntime');
        const { notifyActivityReady } = await import('./activityLocalNotificationBus');

        let tree: renderer.ReactTestRenderer | null = null;
        tree = (await renderScreen(<ActivityLocalNotificationRuntime />)).tree;

        await act(async () => {
            notifyActivityReady({ serverId: 'srv_home_a', sessionId: 'session-1' }, []);
        });

        expect(sendExpoLocalNotification).not.toHaveBeenCalled();
        expect(nativeNotificationShow).not.toHaveBeenCalled();

        await act(async () => {
            tree?.unmount();
        });
    });

    it('lets a device quiet-hours override deliver local notifications during account quiet hours', async () => {
        await setActiveAccountSettings({
            attentionDeliveryPolicyV1: {
                v: 1,
                quietHours: {
                    enabled: true,
                    timezone: 'UTC',
                    windows: [{ startLocalTime: '00:00', endLocalTime: '23:59' }],
                },
            },
        });
        localSettingsValue = {
            ...localSettingsValue,
            attentionDeviceOverridesV1: {
                v: 1,
                quietHoursOverride: { mode: 'disabled' },
            },
        };

        const { ActivityLocalNotificationRuntime } = await import('./ActivityLocalNotificationRuntime');
        const { notifyActivityReady } = await import('./activityLocalNotificationBus');

        let tree: renderer.ReactTestRenderer | null = null;
        tree = (await renderScreen(<ActivityLocalNotificationRuntime />)).tree;

        await act(async () => {
            notifyActivityReady({ serverId: 'srv_home_a', sessionId: 'session-1' }, []);
        });

        await expectNotificationDelivery(() => expect(sendExpoLocalNotification).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ sessionId: 'session-1' }),
        })));

        await act(async () => {
            tree?.unmount();
        });
    });

    it('delivers quiet-hours silent local notifications without sound when configured by account policy', async () => {
        await setActiveAccountSettings({
            attentionDeliveryPolicyV1: {
                v: 1,
                quietHours: {
                    enabled: true,
                    timezone: 'UTC',
                    windows: [{ startLocalTime: '00:00', endLocalTime: '23:59' }],
                },
                channels: {
                    local_notification: {
                        quietHoursBehavior: 'silent',
                    },
                },
            },
        });

        const { ActivityLocalNotificationRuntime } = await import('./ActivityLocalNotificationRuntime');
        const { notifyActivityReady } = await import('./activityLocalNotificationBus');

        let tree: renderer.ReactTestRenderer | null = null;
        tree = (await renderScreen(<ActivityLocalNotificationRuntime />)).tree;

        await act(async () => {
            notifyActivityReady({ serverId: 'srv_home_a', sessionId: 'session-1' }, []);
        });

        await expectNotificationDelivery(() => expect(sendExpoLocalNotification).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ sessionId: 'session-1' }),
            sound: null,
        })));

        await act(async () => {
            tree?.unmount();
        });
    });

    it('suppresses account-disabled local notification events even when legacy device toggles are enabled', async () => {
        await setActiveAccountSettings({
            attentionDeliveryPolicyV1: {
                v: 1,
                channels: {
                    local_notification: {
                        events: {
                            ready: { enabled: false },
                        },
                    },
                },
            },
        });

        const { ActivityLocalNotificationRuntime } = await import('./ActivityLocalNotificationRuntime');
        const { notifyActivityReady } = await import('./activityLocalNotificationBus');

        let tree: renderer.ReactTestRenderer | null = null;
        tree = (await renderScreen(<ActivityLocalNotificationRuntime />)).tree;

        await act(async () => {
            notifyActivityReady({ serverId: 'srv_home_a', sessionId: 'session-1' }, []);
        });

        expect(sendExpoLocalNotification).not.toHaveBeenCalled();
        expect(nativeNotificationShow).not.toHaveBeenCalled();

        await act(async () => {
            tree?.unmount();
        });
    });

    it('passes resolved silent sound options to Expo local notifications', async () => {
        await setActiveAccountSettings({
            attentionDeliveryPolicyV1: {
                v: 1,
                sounds: {
                    defaultSoundId: 'none',
                },
            },
        });

        const { ActivityLocalNotificationRuntime } = await import('./ActivityLocalNotificationRuntime');
        const { notifyActivityReady } = await import('./activityLocalNotificationBus');

        let tree: renderer.ReactTestRenderer | null = null;
        tree = (await renderScreen(<ActivityLocalNotificationRuntime />)).tree;

        await act(async () => {
            notifyActivityReady({ serverId: 'srv_home_a', sessionId: 'session-1' }, []);
        });

        await expectNotificationDelivery(() => expect(sendExpoLocalNotification).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ sessionId: 'session-1' }),
            sound: null,
        })));

        await act(async () => {
            tree?.unmount();
        });
    });

    it('passes bundled sound filenames and Android channel ids to Expo local notifications', async () => {
        reactNativeRuntime.platformOs = 'android';
        await setActiveAccountSettings({
            attentionDeliveryPolicyV1: {
                v: 1,
                sounds: {
                    defaultSoundId: 'soft',
                },
            },
        });

        const { ActivityLocalNotificationRuntime } = await import('./ActivityLocalNotificationRuntime');
        const { notifyActivityReady } = await import('./activityLocalNotificationBus');

        let tree: renderer.ReactTestRenderer | null = null;
        tree = (await renderScreen(<ActivityLocalNotificationRuntime />)).tree;

        await act(async () => {
            notifyActivityReady({ serverId: 'srv_home_a', sessionId: 'session-1' }, []);
        });

        await expectNotificationDelivery(() => expect(sendExpoLocalNotification).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ sessionId: 'session-1' }),
            sound: 'happier_soft.wav',
            channelId: 'happier.default.soft.v1',
        })));

        await act(async () => {
            tree?.unmount();
        });
    });

    it('does not pass unsupported custom sound ids to Expo local notifications', async () => {
        await setActiveAccountSettings({
            attentionDeliveryPolicyV1: {
                v: 1,
                sounds: {
                    defaultSoundId: 'custom:imported-tone',
                },
            },
        });

        const { ActivityLocalNotificationRuntime } = await import('./ActivityLocalNotificationRuntime');
        const { notifyActivityReady } = await import('./activityLocalNotificationBus');

        let tree: renderer.ReactTestRenderer | null = null;
        tree = (await renderScreen(<ActivityLocalNotificationRuntime />)).tree;

        await act(async () => {
            notifyActivityReady({ serverId: 'srv_home_a', sessionId: 'session-1' }, []);
        });

        await expectNotificationDelivery(() => expect(sendExpoLocalNotification).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ sessionId: 'session-1' }),
            sound: null,
        })));

        await act(async () => {
            tree?.unmount();
        });
    });

    it('shows one browser notification per event across tabs and opens its Session on its Home when clicked', async () => {
        await showAlertContent();
        reactNativeRuntime.platformOs = 'web';
        browserRuntime = await installBrowserRuntimeForTests({ url: 'https://happier.example.test/' });
        const browser = installBrowserNotificationApiStub('granted');
        vi.stubGlobal('focus', vi.fn());
        const { ActivityLocalNotificationRuntime } = await import('./ActivityLocalNotificationRuntime');
        const { notifyActivityReady } = await import('./activityLocalNotificationBus');
        const firstTab = await renderScreen(<ActivityLocalNotificationRuntime />);
        const secondTab = await renderTestScreen(<ActivityLocalNotificationRuntime />);

        await act(async () => {
            notifyActivityReady({ serverId: 'srv_home_a', sessionId: 'session-1' }, [], undefined, 'ready-1');
        });
        await expectNotificationDelivery(() => expect(browser.shown).toHaveLength(2));
        await act(async () => {
            notifyActivityReady({ serverId: 'srv_home_a', sessionId: 'session-1' }, [], undefined, 'ready-2');
        });
        await expectNotificationDelivery(() => expect(browser.shown).toHaveLength(4));

        const tags = browser.shown.map(({ options }) => options?.tag);
        expect(tags[0]).toBeTruthy();
        expect(tags[1]).toBe(tags[0]);
        expect(tags[3]).toBe(tags[2]);
        expect(tags[2]).not.toBe(tags[0]);
        expect(browser.shown[0].title).toBe('Ready session · Home A');
        expect(sendExpoLocalNotification).not.toHaveBeenCalled();
        expect(nativeNotificationShow).not.toHaveBeenCalled();

        await act(async () => {
            expect(await setActiveServerAndSwitch({ serverId: 'srv_home_b', scope: 'tab', refreshAuth: null })).not.toBe('blocked');
        });
        await act(async () => { browser.shown[0].onclick?.(); });
        await vi.waitFor(() => expect(routerNavigate).toHaveBeenCalledWith(expect.stringContaining('session-1'), expect.anything()));
        expect(String(routerNavigate.mock.calls[0]?.[0])).toContain('srv_home_a');

        await firstTab.unmount();
        await secondTab.unmount();
    });

    it('hands the exact question from a browser notification to the existing landing owner', async () => {
        reactNativeRuntime.platformOs = 'web';
        const browser = installBrowserNotificationApiStub('granted');
        const { renderHook } = await import('@/dev/testkit');
        const { ActivityLocalNotificationRuntime } = await import('./ActivityLocalNotificationRuntime');
        const { notifyActivityAgentRequest } = await import('./activityLocalNotificationBus');
        const { usePendingNavigationLanding, clearPendingNavigationState } = await import('@/activity/source/pendingNavigationRuntime');
        const address = { serverId: 'srv_home_a', sessionId: 'session-1' };
        const screen = await renderScreen(<ActivityLocalNotificationRuntime />);
        const landing = await renderHook(() => usePendingNavigationLanding(address));
        try {
            await act(async () => {
                notifyActivityAgentRequest({ address, requestId: 'first', turnId: 'turn', requestKind: 'user_action', requestCreatedAt: 10 });
                notifyActivityAgentRequest({ address, requestId: 'second', turnId: 'turn', requestKind: 'user_action', requestCreatedAt: 20 });
            });
            await expectNotificationDelivery(() => expect(browser.shown).toHaveLength(2));
            await act(async () => { browser.shown[1].onclick?.(); });
            await vi.waitFor(() => expect(routerNavigate).toHaveBeenCalledOnce());
            expect(landing.getCurrent()?.occurrence).toEqual({ ...address, accountId: expect.any(String),
                requestId: 'second', turnId: 'turn', requestCreatedAt: 20 });
        } finally {
            clearPendingNavigationState();
            await landing.unmount();
            await screen.unmount();
        }
    });

    it('keeps per-topic device-local Activity occurrences separate for each Account', async () => {
        reactNativeRuntime.platformOs = 'web';
        const browser = installBrowserNotificationApiStub('granted');
        const { ActivityLocalNotificationRuntime } = await import('./ActivityLocalNotificationRuntime');
        const { notifyActivityReady } = await import('./activityLocalNotificationBus');
        const first = await renderScreen(<ActivityLocalNotificationRuntime />);
        await act(async () => { notifyActivityReady({ serverId: 'srv_home_a', sessionId: 'session-1' }, [], undefined, 'shared-ready'); });
        await expectNotificationDelivery(() => expect(browser.shown).toHaveLength(1));
        await first.unmount();
        await restoredHome?.dispose();
        await homes.switchAccount('srv_home_a', 'replacement-account');
        restoredHome = await restoreServerAccountForTest({ serverUrl: 'https://stack.example.test',
            serverIdentityId: 'srv_home_a', accountId: 'replacement-account', request: notificationHttp });
        storage.getState().activateProfileScope({ serverId: 'srv_home_a', accountId: 'replacement-account' });
        const { saveAccountSettings } = await import('@/sync/domains/state/accountSettingsPersistence');
        saveAccountSettings({ serverId: 'srv_home_a', accountId: 'replacement-account' }, settingsParse({}), 1);
        const { sync } = await import('@/sync/sync');
        await sync.refreshSessions({ awaitSessionListHydration: true });
        const second = await renderScreen(<ActivityLocalNotificationRuntime />);
        await act(async () => { notifyActivityReady({ serverId: 'srv_home_a', sessionId: 'session-1' }, [], undefined, 'shared-ready'); });
        await expectNotificationDelivery(() => expect(browser.shown).toHaveLength(2));
        expect(browser.shown[0].options?.tag).toBeTruthy();
        expect(browser.shown[1].options?.tag).not.toBe(browser.shown[0].options?.tag);
        await second.unmount();
    });

    it('does not open an old browser notification after the Home changes Account', async () => {
        reactNativeRuntime.platformOs = 'web';
        const browser = installBrowserNotificationApiStub('granted');
        const { ActivityLocalNotificationRuntime } = await import('./ActivityLocalNotificationRuntime');
        const { notifyActivityReady } = await import('./activityLocalNotificationBus');
        const screen = await renderScreen(<ActivityLocalNotificationRuntime />);
        await act(async () => { notifyActivityReady({ serverId: 'srv_home_a', sessionId: 'session-1' }, [], undefined, 'browser-rebound'); });
        await expectNotificationDelivery(() => expect(browser.shown).toHaveLength(1));
        await homes.switchAccount('srv_home_a', 'replacement-account');
        const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
        await act(async () => { browser.shown[0].onclick?.(); });
        await vi.waitFor(() => expect(warning).toHaveBeenCalled());
        expect(routerNavigate).not.toHaveBeenCalled();
        await screen.unmount();
    });

    it('notifies about the open browser Session only while its window does not have focus', async () => {
        reactNativeRuntime.platformOs = 'web';
        const browser = installBrowserNotificationApiStub('granted');
        const hostDocument = { visibilityState: 'visible', hasFocus: () => true };
        vi.stubGlobal('document', hostDocument);
        visibleSessionIdsValue = ['session-1'];
        const { ActivityLocalNotificationRuntime } = await import('./ActivityLocalNotificationRuntime');
        const { notifyActivityReady } = await import('./activityLocalNotificationBus');
        const screen = await renderScreen(<ActivityLocalNotificationRuntime />);

        await act(async () => {
            notifyActivityReady({ serverId: 'srv_home_a', sessionId: 'session-1' }, [], undefined, 'focused-ready');
        });
        await act(async () => {});
        expect(browser.shown).toHaveLength(0);

        hostDocument.hasFocus = () => false;
        await act(async () => {
            notifyActivityReady({ serverId: 'srv_home_a', sessionId: 'session-1' }, [], undefined, 'blurred-ready');
        });
        await expectNotificationDelivery(() => expect(browser.shown).toHaveLength(1));
        await screen.unmount();
    });

    it('applies the in-app notification choice while the browser window has focus', async () => {
        reactNativeRuntime.platformOs = 'web';
        const browser = installBrowserNotificationApiStub('granted');
        const hostDocument = { visibilityState: 'visible', hasFocus: () => true };
        vi.stubGlobal('document', hostDocument);
        await setActiveAccountSettings({ attentionDeliveryPolicyV1: { v: 1, foregroundBehavior: 'off',
            sounds: { defaultSoundId: PUSH_NOTIFICATION_SOUND_IDS.systemDefault } } });
        const { ActivityLocalNotificationRuntime } = await import('./ActivityLocalNotificationRuntime');
        const { notifyActivityReady } = await import('./activityLocalNotificationBus');
        const screen = await renderScreen(<ActivityLocalNotificationRuntime />);

        await act(async () => {
            notifyActivityReady({ serverId: 'srv_home_a', sessionId: 'session-1' }, [], undefined, 'focused-off');
        });
        await act(async () => {});
        expect(browser.shown).toHaveLength(0);

        hostDocument.hasFocus = () => false;
        await act(async () => {
            notifyActivityReady({ serverId: 'srv_home_a', sessionId: 'session-1' }, [], undefined, 'background-full');
        });
        await expectNotificationDelivery(() => expect(browser.shown).toHaveLength(1));
        expect(browser.shown[0].options?.silent).toBeUndefined();
        await screen.unmount();
    });

    it('shows browser notifications without sound for the silent in-app choice while the window has focus', async () => {
        reactNativeRuntime.platformOs = 'web';
        const browser = installBrowserNotificationApiStub('granted');
        vi.stubGlobal('document', { visibilityState: 'visible', hasFocus: () => true });
        await setActiveAccountSettings({ attentionDeliveryPolicyV1: { v: 1, foregroundBehavior: 'silent' } });
        const { ActivityLocalNotificationRuntime } = await import('./ActivityLocalNotificationRuntime');
        const { notifyActivityReady } = await import('./activityLocalNotificationBus');
        const screen = await renderScreen(<ActivityLocalNotificationRuntime />);

        await act(async () => {
            notifyActivityReady({ serverId: 'srv_home_a', sessionId: 'session-1' }, [], undefined, 'focused-silent');
        });
        await expectNotificationDelivery(() => expect(browser.shown).toHaveLength(1));
        expect(browser.shown[0].options?.silent).toBe(true);
        await screen.unmount();
    });

    it('hides desktop notifications with the off in-app choice while the desktop window has focus', async () => {
        reactNativeRuntime.platformOs = 'web';
        reactNativeRuntime.isDesktopHost = true;
        const hostDocument = { visibilityState: 'visible', hasFocus: () => true };
        vi.stubGlobal('document', hostDocument);
        await setActiveAccountSettings({ attentionDeliveryPolicyV1: { v: 1, foregroundBehavior: 'off' } });
        const { ActivityLocalNotificationRuntime } = await import('./ActivityLocalNotificationRuntime');
        const { notifyActivityReady } = await import('./activityLocalNotificationBus');
        const screen = await renderScreen(<ActivityLocalNotificationRuntime />);

        await act(async () => {
            notifyActivityReady({ serverId: 'srv_home_a', sessionId: 'session-1' }, [], undefined, 'focused-off');
        });
        await act(async () => {});
        expect(nativeNotificationShow).not.toHaveBeenCalled();

        hostDocument.hasFocus = () => false;
        await act(async () => {
            notifyActivityReady({ serverId: 'srv_home_a', sessionId: 'session-1' }, [], undefined, 'background-full');
        });
        await expectNotificationDelivery(() => expect(nativeNotificationShow).toHaveBeenCalledTimes(1));
        await screen.unmount();
    });
});
