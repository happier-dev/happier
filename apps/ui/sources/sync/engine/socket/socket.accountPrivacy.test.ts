import { expect, it, vi } from 'vitest';

import type { Settings } from '@/sync/domains/settings/settings';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';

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
    const { savePendingAccountSettings } = await import('@/sync/domains/state/pendingAccountSettingsPersistence');
    const { setClientEncryptionRequirement } = await import('@/sync/ops/settings/setClientEncryptionRequirement');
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

        // Another tab saves an opt-out, this App changes another setting, an older push arrives late: in every order
        // the saved version never goes down, and nothing is reported once this App touched its settings afterwards.
        const steps = ['save', 'change', 'late push'] as const;
        const orders = steps.flatMap(first => steps.filter(step => step !== first)
            .map(second => [first, second, steps.find(step => step !== first && step !== second)!]));
        let version = 13;
        for (const order of orders) {
            const base = version + 1;
            version = base + 2;
            const language = storage.getState().settings.preferredLanguage === 'fr' ? 'de' : 'fr';
            pending = {};
            await push(base, base, false);
            await report('allowed again');
            events.length = 0;
            sentry.captureException.mockClear();
            let savedVersion = base;
            for (const step of order) {
                if (step === 'save') {
                    saveAccountSettings(active, settingsParse({ analyticsOptOut: true, crashReportsOptOut: true }), version);
                } else if (step === 'change') changeHere({ preferredLanguage: language });
                else await push(base + 1, base + 1, false);
                const saved = loadAccountSettings(active);
                expect(saved.version, `${order.join(', ')}: ${step}`).toBeGreaterThanOrEqual(savedVersion);
                savedVersion = saved.version!;
                if (savedVersion < version || step === 'save') {
                    await tracking?.flush();
                    events.length = 0;
                    continue;
                }
                await report(`${order.join(', ')}: ${step}`);
                expect({ order, events, crashes: sentry.captureException.mock.calls }).toEqual({ order, events: [], crashes: [] });
            }
            await push(version, version, true);
            expect(loadAccountSettings(active).version).toBe(version);
            expect(storage.getState().settings).toMatchObject({ analyticsOptOut: true, crashReportsOptOut: true });
            expect(pending).toEqual({ preferredLanguage: language });
            await report(`${order.join(', ')}: own push`);
            expect({ order, events, crashes: sentry.captureException.mock.calls }).toEqual({ order, events: [], crashes: [] });
        }
        pending = {};

        saveAccountSettings(active, settingsParse({}), version + 2);
        await push(version + 1, version + 1, true);
        await report('after a late push behind the saved opt-in');
        expect(events.splice(0)).toEqual(['$screen', 'message_sent']);
        expect(sentry.captureException).toHaveBeenCalledTimes(1);
        sentry.captureException.mockClear();

        changeHere({ analyticsOptOut: true, crashReportsOptOut: true });
        expect(pending).toMatchObject({ analyticsOptOut: true, crashReportsOptOut: true });
        await push(version + 3, version + 3, false);
        await report('while local opt-out is pending');
        expect({ events, crashes: sentry.captureException.mock.calls }).toEqual({ events: [], crashes: [] });

        saveAccountSettings(active, settingsParse({}), version + 5);
        changeHere({ showLineNumbers: !storage.getState().settings.showLineNumbers });
        await push(version + 4, version + 4, false);
        await report('while local opt-out is pending behind another tab');
        expect({ events, crashes: sentry.captureException.mock.calls }).toEqual({ events: [], crashes: [] });

        // The Client encryption switch is the other local writer; it keeps the unsaved opt-out too.
        savePendingAccountSettings(active, pending);
        saveAccountSettings(active, settingsParse({}), version + 6);
        await setClientEncryptionRequirement({
            accountLifetime: { scope: active } as LazyActionAccountContext['accountLifetime'],
            assertCurrent: () => {}, resolveAccountMode: async () => 'e2ee',
            mutateRawSettings: (async () => {}) as unknown as LazyActionAccountContext['mutateRawSettings'],
        }, true);
        expect(loadAccountSettings(active).version).toBe(version + 6);
        await report('while local opt-out is pending behind the encryption switch');
        expect({ events, crashes: sentry.captureException.mock.calls }).toEqual({ events: [], crashes: [] });
    } finally {
        storage.getState().clearSettingsScope();
        resetCrashReportsOnLogout();
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
    }
});
