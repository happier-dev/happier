import { expect, it, vi } from 'vitest';

import type { Settings } from '@/sync/domains/settings/settings';

const sentry = vi.hoisted(() => ({
    captureException: vi.fn(),
    init: vi.fn(),
    close: vi.fn(async () => true),
}));

// The reporting SDK is the crash transport boundary.
vi.mock('@sentry/react-native', () => sentry);
vi.mock('@/config', async (importOriginal) => {
    const { config } = await importOriginal<typeof import('@/config')>();
    return {
        config: {
            ...config,
            happierAnalyticsUrl: 'https://analytics.example.test/events',
            happierAnalyticsKey: 'pub_test',
        },
    };
});

it('honors the next telemetry events after a contiguous Account settings push', async () => {
    const events: string[] = [];
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (url, init) => {
        expect(url).toBe('https://analytics.example.test/events');
        events.push(...JSON.parse(String(init?.body)).events.map((event: { name: string }) => event.name));
        return new Response();
    }));
    vi.stubEnv('EXPO_PUBLIC_SENTRY_DSN', 'https://public@crashes.example.test/1');
    const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverProfiles');
    const { loadAccountSettings, saveAccountSettings, saveActiveAccountSettingsScope } = await import('@/sync/domains/state/accountSettingsPersistence');
    const { settingsParse } = await import('@/sync/domains/settings/settings');
    const active = { serverId: getActiveServerSnapshot().serverId, accountId: 'privacy-account' };
    const inactive = { ...active, serverId: 'other-home' };
    saveAccountSettings(active, settingsParse({}), 10);
    saveActiveAccountSettingsScope(active);

    const { storage } = await import('@/sync/domains/state/storageStore');
    const { tracking } = await import('@/track');
    const { captureExceptionIfEnabled, resetCrashReportsOnLogout } = await import('@/utils/system/sentry');
    const { handleSocketUpdate } = await import('./socket');
    const { hasPushedSelfContainedAccountSettingsCursor } = await import('./kvUpdateDispatcher');
    const { applySettingsLocalDelta } = await import('../settings/syncSettings');
    const credentials = { token: 'privacy-account' };
    await storage.getState().activateSettingsScope(active);
    let pending: Partial<Settings> = {};

    async function push(seq: number, version: number, off: boolean, scope = active) {
        const noop = () => {};
        await handleSocketUpdate({
            update: { id: `settings-${seq}`, seq, createdAt: seq,
                body: { t: 'update-account', id: scope.accountId, settingsV2: {
                    content: { t: 'plain', v: { analyticsOptOut: off, crashReportsOptOut: off } }, version,
                } } },
            credentials, encryption: null, settingsScope: scope, sourceServerId: scope.serverId,
            getPendingSettings: () => scope === active ? pending : {},
            artifactDataKeys: new Map(),
            applySessions: noop, fetchSessions: noop, applyMessages: noop, onSessionVisible: noop,
            isSessionMessagesLoaded: () => false, getSessionMaterializedMaxSeq: () => 0,
            markSessionMaterializedMaxSeq: noop, onMessageGapDetected: noop,
            assumeUsers: async () => {}, applyTodoSocketUpdates: async () => {},
            invalidateMachines: noop, invalidateSessions: noop, invalidateArtifacts: noop,
            invalidateFriends: noop, invalidateFeed: noop, invalidateAutomations: noop, invalidateTodos: noop,
            log: { log: noop },
        });
    }

    function changeHere(delta: Partial<Settings>) {
        applySettingsLocalDelta({
            expectedSettingsScope: active, delta, settingsSecretsKey: null, getPendingSettings: () => pending,
            setPendingSettings: next => { pending = next; }, schedulePendingSettingsFlush: () => {},
        });
    }

    async function report(label: string) {
        tracking?.screen(label);
        tracking?.capture('message_sent');
        captureExceptionIfEnabled(new Error(label));
        await tracking?.flush();
    }

    try {
        await report('before push');
        expect(events).toEqual(['app_opened', '$screen', 'message_sent']);
        await vi.waitFor(() => expect(sentry.captureException).toHaveBeenCalledTimes(1));
        events.length = 0;
        sentry.captureException.mockClear();

        await push(11, 11, true);
        expect(storage.getState().settings).toMatchObject({ analyticsOptOut: true, crashReportsOptOut: true });
        expect(hasPushedSelfContainedAccountSettingsCursor(credentials, 11, 11)).toBe(true);
        await report('after opt-out');
        expect({ events, crashes: sentry.captureException.mock.calls }).toEqual({ events: [], crashes: [] });

        await push(12, 12, false, inactive);
        await push(10, 10, false);
        await report('inactive and stale writes');
        expect({ events, crashes: sentry.captureException.mock.calls }).toEqual({ events: [], crashes: [] });

        await push(12, 12, false);
        await report('after opt-in');
        expect(events.splice(0)).toEqual(['$screen', 'message_sent']);
        expect(sentry.captureException).toHaveBeenCalledTimes(1);
        sentry.captureException.mockClear();

        // Another tab shares this storage and saves the same push first.
        saveAccountSettings(active, settingsParse({ analyticsOptOut: true, crashReportsOptOut: true }), 13);
        await push(13, 13, true);
        expect(storage.getState().settings).toMatchObject({ analyticsOptOut: true, crashReportsOptOut: true });
        await report('after another tab saved the opt-out');
        expect({ events, crashes: sentry.captureException.mock.calls }).toEqual({ events: [], crashes: [] });

        // Another tab already saved a newer choice when this App receives an older push late.
        saveAccountSettings(active, settingsParse({ analyticsOptOut: true, crashReportsOptOut: true }), 15);
        await push(14, 14, false);
        expect(loadAccountSettings(active).version).toBe(15);
        await report('after a late push behind the saved opt-out');
        expect({ events, crashes: sentry.captureException.mock.calls }).toEqual({ events: [], crashes: [] });
        await push(15, 15, true);

        // The same newer choice also survives a change made in this App before its push arrives.
        await push(16, 16, false);
        saveAccountSettings(active, settingsParse({ analyticsOptOut: true, crashReportsOptOut: true }), 18);
        changeHere({ preferredLanguage: 'fr' });
        expect(loadAccountSettings(active)).toMatchObject({
            version: 18, settings: { analyticsOptOut: true, crashReportsOptOut: true, preferredLanguage: 'fr' },
        });
        await push(17, 17, false);
        expect(storage.getState().settings.preferredLanguage).toBe('fr');
        await report('after a change here behind the saved opt-out');
        expect({ events, crashes: sentry.captureException.mock.calls }).toEqual({ events: [], crashes: [] });
        pending = {};
        await push(18, 18, true);

        saveAccountSettings(active, settingsParse({}), 20);
        await push(19, 19, true);
        await report('after a late push behind the saved opt-in');
        expect(events.splice(0)).toEqual(['$screen', 'message_sent']);
        expect(sentry.captureException).toHaveBeenCalledTimes(1);
        sentry.captureException.mockClear();

        changeHere({ analyticsOptOut: true, crashReportsOptOut: true });
        expect(pending).toMatchObject({ analyticsOptOut: true, crashReportsOptOut: true });
        await push(21, 21, false);
        await report('while local opt-out is pending');
        expect({ events, crashes: sentry.captureException.mock.calls }).toEqual({ events: [], crashes: [] });

        saveAccountSettings(active, settingsParse({}), 23);
        changeHere({ preferredLanguage: 'de' });
        await push(22, 22, false);
        await report('while local opt-out is pending behind another tab');
        expect({ events, crashes: sentry.captureException.mock.calls }).toEqual({ events: [], crashes: [] });
    } finally {
        storage.getState().clearSettingsScope();
        resetCrashReportsOnLogout();
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
    }
});
