import { expect, it, vi } from 'vitest';

import { createDeferred } from '@/dev/testkit';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';

vi.mock('@/config', async (importOriginal) => {
    const { config } = await importOriginal<typeof import('@/config')>();
    return { config: { ...config, happierAnalyticsUrl: 'https://analytics.example.test/events', happierAnalyticsKey: 'pub_test' } };
});

const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);

it('waits for the Home before sending analytics from a device with an earlier Allow', async () => {
    const accountId = 'returning-analytics';
    const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }) };
    const endpointUrl = 'https://returning.example';
    const serverId = await harness.addHome({ name: 'Returning', serverUrl: endpointUrl, accountId, currentAccount: true, credentials });
    const scope = { serverId, accountId };
    const { saveAccountSettings, saveActiveAccountSettingsScope } = await import('@/sync/domains/state/accountSettingsPersistence');
    const { settingsParse } = await import('@/sync/domains/settings/settings');
    saveActiveAccountSettingsScope(scope);
    saveAccountSettings(scope, settingsParse({ analyticsOptOut: false }), 10);

    const events: string[] = [];
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (_url, init) => {
        events.push(...JSON.parse(String(init?.body)).events.map((event: { name: string }) => event.name));
        return new Response();
    }));
    const { tracking } = await import('@/track');
    const { storage } = await import('@/sync/domains/state/storageStore');
    const { syncSettings } = await import('./syncSettings');
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    await tracking?.flush();
    const beforeActivation = events.splice(0);

    const off = { analyticsOptOut: true };
    const freshRead = createDeferred<void>();
    const homeAnswered = createDeferred<void>();
    harness.answer(serverId, 'GET /v2/account/settings', { select: async () => {
        freshRead.resolve();
        await homeAnswered.promise;
        return { body: { content: { t: 'plain', v: off }, version: 11 } };
    } });
    await storage.getState().activateSettingsScope(scope);
    const account = await captureLazyActionAccountContext(serverId);
    const refresh = () => syncSettings({ credentials, encryption: null, settingsScope: scope, pendingSettings: {},
        getPendingSettings: () => ({}), clearPendingSettings: () => {},
        requestContext: { scope, endpointUrl, request: account.request } });
    try {
        const syncing = refresh();
        await Promise.race([freshRead.promise, syncing]);
        tracking?.capture('message_sent');
        await tracking?.flush();
        const beforeFreshAnswer = events.splice(0);
        homeAnswered.resolve();
        await syncing;
        expect(storage.getState().settings.analyticsOptOut).toBe(true);
        tracking?.capture('message_sent');
        await tracking?.flush();
        const afterOff = events.splice(0);

        harness.answer(serverId, 'GET /v2/account/settings', {
            body: { content: { t: 'plain', v: { analyticsOptOut: false } }, version: 12 },
        });
        await refresh();
        tracking?.capture('message_sent');
        await tracking?.flush();
        expect({ beforeActivation, beforeFreshAnswer, afterOff, afterAllow: events }).toEqual({
            beforeActivation: [],
            beforeFreshAnswer: [],
            afterOff: [],
            afterAllow: ['message_sent'],
        });
    } finally {
        homeAnswered.resolve();
        account.dispose();
        storage.getState().clearSettingsScope();
        vi.unstubAllGlobals();
        await harness.reset();
    }
});
