import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import renderer, { act } from 'react-test-renderer';
import { createSessionFixture, renderScreen, flushHookEffects } from '@/dev/testkit';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { installBrowserNotificationApiStub } from '@/dev/testkit/mocks/browserNotification';
import { storage } from '@/sync/domains/state/storage';
import * as profiles from '@/sync/domains/server/serverProfiles';
import { setActiveViewingSessionId, clearActiveViewingSessionsForServerScopeReset } from '@/sync/domains/session/activeViewingSession';


type ReactActEnvironmentGlobal = typeof globalThis & {
    IS_REACT_ACT_ENVIRONMENT?: boolean;
};
(globalThis as ReactActEnvironmentGlobal).IS_REACT_ACT_ENVIRONMENT = true;

const reactNativeRuntime = vi.hoisted(() => ({
    platformOs: 'ios' as 'web' | 'ios' | 'android',
    isTauri: false,
}));

const initialState = storage.getState();

const sendExpoLocalNotification = vi.hoisted(() => vi.fn(async () => 'notif-1'));
const sendTauriLocalNotification = vi.hoisted(() => vi.fn(async () => true));
const routerPush = vi.hoisted(() => vi.fn());
const invokeTauri = vi.hoisted(() => vi.fn(async (_command: string, _args?: unknown) => false));

vi.mock('react-native', async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            Platform: {
                get OS() {
                    return reactNativeRuntime.platformOs;
                },
            },
        });
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    const labels: Record<string, string> = {
        'notifications.activity.defaultSessionTitle': 'Session',
        'notifications.activity.readyFallbackBody': 'Turn finished. Open the session to continue.',
        'notifications.activity.requestLabels.command': 'Command',
    };
    return createTextModuleMock({ translate: (key) => labels[key] ?? key });
});

vi.mock('@/utils/platform/tauri', () => ({
    isTauriDesktop: () => reactNativeRuntime.isTauri,
    invokeTauri,
    listenTauriEvent: async () => () => undefined,
}));

vi.mock('expo-notifications', () => ({
    scheduleNotificationAsync: sendExpoLocalNotification,
    getPresentedNotificationsAsync: async () => [],
    addNotificationReceivedListener: () => ({ remove() {} }),
}));

vi.mock('@tauri-apps/plugin-notification', () => ({
    isPermissionGranted: async () => true,
    requestPermission: async () => 'granted',
    sendNotification: sendTauriLocalNotification,
}));

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ router: { push: routerPush } }).module;
});

describe('ActivityLocalNotificationRuntime', () => {
    beforeEach(() => {
        invokeTauri.mockReset().mockResolvedValue(false);
        storage.setState(initialState, true);
        const profile = profiles.upsertServerProfile({ serverUrl: 'https://stack.example.test', name: 'Test' });
        profiles.setActiveServerId(profile.id, { scope: 'device' });
        storage.setState({ profileScope: { serverId: profile.id, accountId: 'account-1' } });
        storage.getState().applyLocalSettings({ localNotificationsEnabled: true, localNotificationsShowReady: true,
            localNotificationsShowReadyMessageText: true, localNotificationsShowPendingPermissionRequests: true,
            localNotificationsShowPendingUserActionRequests: true });
        const session = createSessionFixture();
        storage.getState().applySessions([{ ...session, metadata: { ...session.metadata!, summary: { text: 'Ready session', updatedAt: 1 } } }]);
    });
    afterEach(async () => {
        reactNativeRuntime.platformOs = 'ios';
        reactNativeRuntime.isTauri = false;
        clearActiveViewingSessionsForServerScopeReset();
        await act(async () => { storage.setState(initialState, true); });
        sendExpoLocalNotification.mockClear();
        sendTauriLocalNotification.mockClear();
        routerPush.mockClear();
        vi.unstubAllGlobals();

        const { resetActivityLocalNotificationRuntimeForTests } = await import('./activityLocalNotificationBus');
        resetActivityLocalNotificationRuntimeForTests();
    });

    it('sends ready events to the Expo local notification channel when enabled', async () => {
        const { ActivityLocalNotificationRuntime } = await import('./ActivityLocalNotificationRuntime');
        const { notifyActivityReady } = await import('./activityLocalNotificationBus');

        let tree: renderer.ReactTestRenderer | null = null;
        tree = (await renderScreen(<ActivityLocalNotificationRuntime />)).tree;

        await act(async () => {
            notifyActivityReady('session-1', [
                {
                    kind: 'agent-text',
                    id: 'message-1',
                    createdAt: 1,
                    text: 'Everything is ready.',
                } as any,
            ]);
        });

        expect(sendExpoLocalNotification).toHaveBeenCalledWith(expect.objectContaining({ content: expect.objectContaining({
            title: 'Ready session',
            body: 'Everything is ready.',
            data: expect.objectContaining({ sessionId: 'session-1' }),
        }) }));
        expect(sendTauriLocalNotification).not.toHaveBeenCalled();

        await act(async () => {
            tree?.unmount();
        });
    });

    it('uses the generic ready body when rich ready previews are disabled locally', async () => {
        const { ActivityLocalNotificationRuntime } = await import('./ActivityLocalNotificationRuntime');
        const { notifyActivityReady } = await import('./activityLocalNotificationBus');

        storage.getState().applyLocalSettings({ localNotificationsShowReadyMessageText: false });

        let tree: renderer.ReactTestRenderer | null = null;
        tree = (await renderScreen(<ActivityLocalNotificationRuntime />)).tree;

        await act(async () => {
            notifyActivityReady('session-1', [
                {
                    kind: 'agent-text',
                    id: 'message-1',
                    createdAt: 1,
                    text: 'Everything is ready.',
                } as any,
            ]);
        });

        expect(sendExpoLocalNotification).toHaveBeenCalledWith(expect.objectContaining({ content: expect.objectContaining({
            title: 'Ready session',
            body: 'Turn finished. Open the session to continue.',
        }) }));

        await act(async () => {
            tree?.unmount();
        });
    });

    it('suppresses same-session notifications while the session is already open', async () => {
        setActiveViewingSessionId('session-1');

        const { ActivityLocalNotificationRuntime } = await import('./ActivityLocalNotificationRuntime');
        const { notifyActivityReady } = await import('./activityLocalNotificationBus');

        let tree: renderer.ReactTestRenderer | null = null;
        tree = (await renderScreen(<ActivityLocalNotificationRuntime />)).tree;

        await act(async () => {
            notifyActivityReady('session-1', []);
        });

        expect(sendExpoLocalNotification).not.toHaveBeenCalled();
        expect(sendTauriLocalNotification).not.toHaveBeenCalled();

        await act(async () => {
            tree?.unmount();
        });
    });

    it('sends same-session Tauri notifications when the desktop window is not active', async () => {
        const globalWithDocument = globalThis as unknown as { document?: unknown };
        const originalDocument = globalWithDocument.document;
        globalWithDocument.document = {
            visibilityState: 'hidden',
            hasFocus: () => false,
        };
        reactNativeRuntime.platformOs = 'web';
        reactNativeRuntime.isTauri = true;
        invokeTauri.mockImplementation(async command => command === 'desktop_show_clickable_notification');
        setActiveViewingSessionId('session-1');

        try {
            const { ActivityLocalNotificationRuntime } = await import('./ActivityLocalNotificationRuntime');
            const { notifyActivityReady } = await import('./activityLocalNotificationBus');

            let tree: renderer.ReactTestRenderer | null = null;
            tree = (await renderScreen(<ActivityLocalNotificationRuntime />)).tree;

            await act(async () => {
                notifyActivityReady('session-1', []);
            });

            expect(sendExpoLocalNotification).not.toHaveBeenCalled();
            expect(invokeTauri).toHaveBeenCalledWith('desktop_show_clickable_notification', expect.objectContaining({
                title: 'Ready session',
                data: expect.objectContaining({ sessionId: 'session-1', serverUrl: 'https://stack.example.test', accountId: 'account-1' }),
            }));
            expect(sendTauriLocalNotification).not.toHaveBeenCalled();

            await act(async () => {
                tree?.unmount();
            });
        } finally {
            globalWithDocument.document = originalDocument;
        }
    });

    it('respects per-topic device-local toggles and routes tauri events to the desktop channel', async () => {
        reactNativeRuntime.platformOs = 'web';
        reactNativeRuntime.isTauri = true;
        invokeTauri.mockImplementation(async command => command === 'desktop_show_clickable_notification');
        storage.getState().applyLocalSettings({ localNotificationsShowReady: false });

        const { ActivityLocalNotificationRuntime } = await import('./ActivityLocalNotificationRuntime');
        const { notifyActivityReady, notifyActivityAgentRequest } = await import('./activityLocalNotificationBus');

        let tree: renderer.ReactTestRenderer | null = null;
        tree = (await renderScreen(<ActivityLocalNotificationRuntime />)).tree;

        await act(async () => {
            notifyActivityReady('session-1', []);
            notifyActivityAgentRequest({
                sessionId: 'session-1',
                requestId: 'req-7',
                requestKind: 'permission',
                toolName: 'Bash',
                toolArgs: { command: 'pwd' },
            });
        });

        expect(sendExpoLocalNotification).not.toHaveBeenCalled();
        expect(invokeTauri).toHaveBeenCalledWith('desktop_show_clickable_notification', expect.objectContaining({
            title: 'Ready session',
            body: 'Command: pwd',
            data: expect.objectContaining({ sessionId: 'session-1', serverUrl: 'https://stack.example.test', accountId: 'account-1', requestId: 'req-7' }),
        }));
        expect(invokeTauri.mock.calls.filter(([command]) => command === 'desktop_show_clickable_notification')).toHaveLength(1);
        expect(sendTauriLocalNotification).not.toHaveBeenCalled();

        await act(async () => {
            tree?.unmount();
        });
    });

    it('shows browser notifications on the web and opens the session when one is clicked', async () => {
        reactNativeRuntime.platformOs = 'web';
        const persisted = new Map<string, string>();
        vi.stubGlobal('localStorage', {
            getItem: (key: string) => persisted.get(key) ?? null,
            setItem: (key: string, value: string) => { persisted.set(key, value); },
            removeItem: (key: string) => { persisted.delete(key); },
            key: (index: number) => [...persisted.keys()][index] ?? null,
            get length() { return persisted.size; },
        });
        const token = `e30.${btoa(JSON.stringify({ sub: 'account-1' }))}.signature`;
        expect(await TokenStorage.setCredentials({ token })).toBe(true);
        const browser = installBrowserNotificationApiStub('granted');
        vi.stubGlobal('focus', vi.fn());

        const { ActivityLocalNotificationRuntime } = await import('./ActivityLocalNotificationRuntime');
        const { notifyActivityReady, notifyActivityAgentRequest } = await import('./activityLocalNotificationBus');
        const { tree } = await renderScreen(<ActivityLocalNotificationRuntime />);

        await act(async () => {
            notifyActivityReady('session-1', [
                {
                    kind: 'agent-text',
                    id: 'message-1',
                    createdAt: 1,
                    text: 'Everything is ready.',
                } as any,
            ]);
            notifyActivityAgentRequest({
                sessionId: 'session-1',
                requestId: 'req-7',
                requestKind: 'permission',
                toolName: 'Bash',
                toolArgs: { command: 'pwd' },
            });
        });

        expect(browser.shown.map(({ title, options }) => ({ title, body: options?.body }))).toEqual([
            { title: 'Ready session', body: 'Everything is ready.' },
            { title: 'Ready session', body: 'Command: pwd' },
        ]);
        expect(sendExpoLocalNotification).not.toHaveBeenCalled();
        expect(sendTauriLocalNotification).not.toHaveBeenCalled();

        await act(async () => { browser.shown[0].onclick?.(); });
        await flushHookEffects();
        await vi.waitFor(() => expect(routerPush).toHaveBeenCalledWith(expect.stringContaining('session-1')));

        await act(async () => {
            tree.unmount();
        });
    });

    it('tags each event identically across browser tabs so the browser shows it once', async () => {
        reactNativeRuntime.platformOs = 'web';
        const browser = installBrowserNotificationApiStub('granted');

        const { ActivityLocalNotificationRuntime } = await import('./ActivityLocalNotificationRuntime');
        const { notifyActivityReady, notifyActivityAgentRequest } = await import('./activityLocalNotificationBus');
        const firstTab = await renderScreen(<ActivityLocalNotificationRuntime />);
        const secondTab = await renderScreen(<ActivityLocalNotificationRuntime />);

        await act(async () => {
            notifyActivityReady('session-1', [
                {
                    kind: 'agent-text',
                    id: 'message-1',
                    createdAt: 1,
                    text: 'Done.',
                } as any,
            ]);
            notifyActivityAgentRequest({
                sessionId: 'session-1',
                requestId: 'req-7',
                requestKind: 'permission',
                toolName: 'Bash',
                toolArgs: { command: 'pwd' },
            });
        });

        const [readyInFirstTab, readyInSecondTab, requestInFirstTab, requestInSecondTab] =
            browser.shown.map(({ options }) => options?.tag);
        expect(browser.shown).toHaveLength(4);
        expect(readyInFirstTab).toBeTruthy();
        expect(readyInSecondTab).toBe(readyInFirstTab);
        expect(requestInSecondTab).toBe(requestInFirstTab);
        expect(requestInFirstTab).not.toBe(readyInFirstTab);

        await act(async () => {
            firstTab.tree.unmount();
            secondTab.tree.unmount();
        });
    });

    it('notifies about the open web session while actively viewed according to in-app notification settings', async () => {
        reactNativeRuntime.platformOs = 'web';
        const browser = installBrowserNotificationApiStub('granted');
        const hostDocument = { visibilityState: 'visible', hasFocus: () => true };
        vi.stubGlobal('document', hostDocument);
        setActiveViewingSessionId('session-1');

        const { ActivityLocalNotificationRuntime } = await import('./ActivityLocalNotificationRuntime');
        const { notifyActivityReady } = await import('./activityLocalNotificationBus');
        const { tree } = await renderScreen(<ActivityLocalNotificationRuntime />);

        await act(async () => {
            notifyActivityReady('session-1', [], 1);
        });
        expect(browser.shown).toHaveLength(1);
        expect(browser.shown[0].options?.silent).toBeUndefined();

        storage.getState().applyLocalSettings({ localNotificationsForegroundBehavior: 'silent' });
        await act(async () => {
            notifyActivityReady('session-1', [], 2);
        });
        expect(browser.shown).toHaveLength(2);
        expect(browser.shown[1].options?.silent).toBe(true);

        storage.getState().applyLocalSettings({ localNotificationsForegroundBehavior: 'off' });
        await act(async () => {
            notifyActivityReady('session-1', [], 3);
        });
        expect(browser.shown).toHaveLength(2);

        hostDocument.hasFocus = () => false;
        await act(async () => {
            notifyActivityReady('session-1', [], 4);
        });
        expect(browser.shown).toHaveLength(3);
        expect(browser.shown[2].options?.silent).toBeUndefined();

        await act(async () => {
            tree.unmount();
        });
    });

    it('still suppresses same-session Tauri notifications while the desktop window is actively viewed', async () => {
        const hostDocument = { visibilityState: 'visible', hasFocus: () => true };
        vi.stubGlobal('document', hostDocument);
        reactNativeRuntime.platformOs = 'web';
        reactNativeRuntime.isTauri = true;
        invokeTauri.mockImplementation(async (command) => command === 'desktop_show_clickable_notification');
        setActiveViewingSessionId('session-1');

        const { ActivityLocalNotificationRuntime } = await import('./ActivityLocalNotificationRuntime');
        const { notifyActivityReady } = await import('./activityLocalNotificationBus');
        const { tree } = await renderScreen(<ActivityLocalNotificationRuntime />);

        await act(async () => {
            notifyActivityReady('session-1', [], 1);
        });
        expect(invokeTauri).not.toHaveBeenCalledWith('desktop_show_clickable_notification', expect.anything());

        hostDocument.hasFocus = () => false;
        await act(async () => {
            notifyActivityReady('session-1', [], 2);
        });
        expect(invokeTauri).toHaveBeenCalledWith('desktop_show_clickable_notification', expect.objectContaining({
            data: expect.objectContaining({ sessionId: 'session-1' }),
        }));

        await act(async () => {
            tree.unmount();
        });
    });

    it('uses a peer preview opt-out before the browser delivers its storage event', async () => {
        reactNativeRuntime.platformOs = 'web';
        vi.stubGlobal('window', new EventTarget());
        vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'hidden' }));
        const browser = installBrowserNotificationApiStub('granted');
        const { loadLocalSettings, saveLocalSettings } = await import('@/sync/domains/state/persistence');
        const { ActivityLocalNotificationRuntime } = await import('./ActivityLocalNotificationRuntime');
        const { notifyActivityReady } = await import('./activityLocalNotificationBus');
        const screen = await renderScreen(<ActivityLocalNotificationRuntime />);

        try {
            await saveLocalSettings({ ...loadLocalSettings(), localNotificationsShowReadyMessageText: false });
            expect(storage.getState().localSettings.localNotificationsShowReadyMessageText).toBe(true);

            await act(async () => {
                notifyActivityReady('session-1', [{
                    kind: 'agent-text', id: 'live-reply', localId: null, createdAt: 1, text: 'Private assistant response.',
                }], 19);
            });

            expect(browser.shown).toHaveLength(1);
            expect(browser.shown[0].options?.body).toBe('Turn finished. Open the session to continue.');
        } finally {
            await screen.unmount();
        }
    });

    it('uses sessionListRenderables metadata title for cache-only background sessions', async () => {
        reactNativeRuntime.platformOs = 'web';
        const browser = installBrowserNotificationApiStub('granted');
        storage.setState({
            sessionListRenderables: {
                ...storage.getState().sessionListRenderables,
                'session-bg': {
                    id: 'session-bg',
                    seq: 7,
                    createdAt: 1,
                    updatedAt: 2,
                    active: true,
                    activeAt: 2,
                    metadataVersion: 1,
                    agentStateVersion: 1,
                    metadata: {
                        summaryText: 'Background Build',
                        path: '/tmp/bg',
                    },
                    thinking: false,
                    thinkingAt: 0,
                    presence: 'online',
                },
            },
        });

        const { ActivityLocalNotificationRuntime } = await import('./ActivityLocalNotificationRuntime');
        const { notifyActivityReady } = await import('./activityLocalNotificationBus');
        const { tree } = await renderScreen(<ActivityLocalNotificationRuntime />);

        await act(async () => {
            notifyActivityReady('session-bg', [], 7);
        });

        expect(browser.shown).toHaveLength(1);
        expect(browser.shown[0]).toMatchObject({
            title: 'Background Build',
            options: expect.objectContaining({
                body: 'Turn finished. Open the session to continue.',
            }),
        });

        await act(async () => {
            tree.unmount();
        });
    });

    it('gives a ready event without messages the same tag in every browser tab', async () => {
        reactNativeRuntime.platformOs = 'web';
        const browser = installBrowserNotificationApiStub('granted');

        const { ActivityLocalNotificationRuntime } = await import('./ActivityLocalNotificationRuntime');
        const { notifyActivityReady } = await import('./activityLocalNotificationBus');
        const firstTab = await renderScreen(<ActivityLocalNotificationRuntime />);
        const secondTab = await renderScreen(<ActivityLocalNotificationRuntime />);

        await act(async () => {
            notifyActivityReady('session-1', [], 42);
            notifyActivityReady('session-1', [], 43);
        });

        const tags = browser.shown.map(({ options }) => options?.tag);
        expect(tags).toHaveLength(4);
        expect(tags[0]).toBeTruthy();
        expect(tags[1]).toBe(tags[0]);
        expect(tags[3]).toBe(tags[2]);
        expect(tags[2]).not.toBe(tags[0]);

        await act(async () => {
            firstTab.tree.unmount();
            secondTab.tree.unmount();
        });
    });

    it('keeps notifications for the same shared session distinct across Home Accounts', async () => {
        reactNativeRuntime.platformOs = 'web';
        const browser = installBrowserNotificationApiStub('granted');

        const { ActivityLocalNotificationRuntime } = await import('./ActivityLocalNotificationRuntime');
        const { notifyActivityReady } = await import('./activityLocalNotificationBus');
        const { tree } = await renderScreen(<ActivityLocalNotificationRuntime />);

        try {
            await act(async () => {
                notifyActivityReady('session-1', [], 42);
                storage.setState({ profileScope: { serverId: profiles.getActiveServerId(), accountId: 'account-2' } });
                notifyActivityReady('session-1', [], 42);
            });

            expect(browser.shown).toHaveLength(2);
            const tags = browser.shown.map(({ options }) => options?.tag);
            expect(tags.every(Boolean)).toBe(true);
            expect(new Set(tags).size).toBe(2);
        } finally {
            await act(async () => { tree.unmount(); });
        }
    });

    it('applies the in-app notification choice while the web window is in use', async () => {
        reactNativeRuntime.platformOs = 'web';
        const browser = installBrowserNotificationApiStub('granted');
        const hostDocument = { visibilityState: 'visible', hasFocus: () => true };
        vi.stubGlobal('document', hostDocument);
        setActiveViewingSessionId('session-1');

        const { ActivityLocalNotificationRuntime } = await import('./ActivityLocalNotificationRuntime');
        const { notifyActivityReady } = await import('./activityLocalNotificationBus');
        const { tree } = await renderScreen(<ActivityLocalNotificationRuntime />);

        storage.getState().applyLocalSettings({ localNotificationsForegroundBehavior: 'off' });
        await act(async () => {
            notifyActivityReady('session-2', [], 1);
        });
        expect(browser.shown).toHaveLength(0);

        hostDocument.hasFocus = () => false;
        await act(async () => {
            notifyActivityReady('session-2', [], 2);
        });
        expect(browser.shown).toHaveLength(1);
        expect(browser.shown[0].options?.silent).toBeUndefined();

        hostDocument.hasFocus = () => true;
        storage.getState().applyLocalSettings({ localNotificationsForegroundBehavior: 'silent' });
        await act(async () => {
            notifyActivityReady('session-2', [], 3);
        });
        expect(browser.shown).toHaveLength(2);
        expect(browser.shown[1].options?.silent).toBe(true);

        await act(async () => {
            tree.unmount();
        });
    });

    it('uses device preferences in hidden tabs when a peer in the same server and account is focused', async () => {
        const memoryStorage = new Map<string, string>();
        vi.stubGlobal('localStorage', {
            get length() {
                return memoryStorage.size;
            },
            key: (index: number) => Array.from(memoryStorage.keys())[index] ?? null,
            getItem: (key: string) => memoryStorage.get(key) ?? null,
            setItem: (key: string, value: string) => {
                memoryStorage.set(key, value);
            },
            removeItem: (key: string) => {
                memoryStorage.delete(key);
            },
        });
        reactNativeRuntime.platformOs = 'web';
        const browser = installBrowserNotificationApiStub('granted');
        const hostDocument = {
            visibilityState: 'visible',
            hasFocus: () => true,
            addEventListener: () => {},
            removeEventListener: () => {},
        };
        vi.stubGlobal('document', hostDocument);

        const { ActivityLocalNotificationRuntime } = await import('./ActivityLocalNotificationRuntime');
        const { notifyActivityAgentRequest, notifyActivityReady } = await import('./activityLocalNotificationBus');

        // A focused tab publishes presence for this Home Account.
        const originalScope = storage.getState().profileScope!;
        const tabA = await renderScreen(<ActivityLocalNotificationRuntime />);
        const [focusKey, focusRecord] = Array.from(memoryStorage.entries())[0]!;
        expect(focusRecord).toBeTruthy();

        await act(async () => {
            storage.setState({ profileScope: null });
        });
        expect(memoryStorage.has(focusKey)).toBe(false);
        await act(async () => {
            storage.setState({ profileScope: originalScope });
        });
        expect(memoryStorage.has(focusKey)).toBe(true);

        await act(async () => {
            tabA.tree.unmount();
        });
        storage.getState().applyLocalSettings({ localNotificationsForegroundBehavior: 'off' });
        memoryStorage.set(focusKey, focusRecord);
        hostDocument.visibilityState = 'hidden';
        hostDocument.hasFocus = () => false;

        const tabB = await renderScreen(<ActivityLocalNotificationRuntime />);
        await act(async () => {
            notifyActivityReady('session-2', [], 10);
        });
        expect(browser.shown).toHaveLength(0);

        await act(async () => {
            storage.getState().applyLocalSettings({ localNotificationsForegroundBehavior: 'silent' });
            notifyActivityReady('session-2', [], 11);
        });
        expect(browser.shown).toHaveLength(1);
        expect(browser.shown[0].options?.silent).toBe(true);

        // Once no Happier tab is focused, hidden Tab B returns to full notifications.
        memoryStorage.delete(focusKey);
        await act(async () => {
            notifyActivityReady('session-2', [], 12);
        });
        expect(browser.shown).toHaveLength(2);
        expect(browser.shown[1].options?.silent).toBeUndefined();

        // A focused tab must not suppress alerts in another account on its server.
        memoryStorage.set(focusKey, focusRecord);
        await act(async () => {
            storage.setState({ profileScope: { ...originalScope, accountId: 'account-2' } });
            notifyActivityReady('session-2', [], 13);
        });
        expect(browser.shown).toHaveLength(3);
        expect(browser.shown[2].options?.silent).toBeUndefined();

        const otherServer = profiles.upsertServerProfile({ serverUrl: 'https://other.example.test', name: 'Other' });
        await act(async () => {
            profiles.setActiveServerId(otherServer.id, { scope: 'device' });
            storage.setState({ profileScope: { serverId: otherServer.id, accountId: originalScope.accountId } });
            notifyActivityAgentRequest({
                sessionId: 'session-2',
                requestId: 'permission-1',
                requestKind: 'permission',
                toolName: 'Bash',
                toolArgs: {},
            });
        });
        expect(browser.shown).toHaveLength(4);
        expect(browser.shown[3].options?.silent).toBeUndefined();

        await act(async () => {
            tabB.tree.unmount();
        });
    });

    it('applies the off in-app notification choice while the desktop window is in use', async () => {
        reactNativeRuntime.platformOs = 'web';
        reactNativeRuntime.isTauri = true;
        vi.stubGlobal('document', { visibilityState: 'visible', hasFocus: () => true });
        storage.getState().applyLocalSettings({ localNotificationsForegroundBehavior: 'off' });

        const { ActivityLocalNotificationRuntime } = await import('./ActivityLocalNotificationRuntime');
        const { notifyActivityReady } = await import('./activityLocalNotificationBus');
        const { tree } = await renderScreen(<ActivityLocalNotificationRuntime />);

        await act(async () => {
            notifyActivityReady('session-2', [], 1);
        });
        expect(sendTauriLocalNotification).not.toHaveBeenCalled();

        await act(async () => {
            tree.unmount();
        });
    });
});
