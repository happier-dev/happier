import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();
// The Sync bridge owns the store graph; the Account stores, the Settings Action and this page load after it.
await loadSyncSingletonForTests();
const { storage } = await import('@/sync/domains/state/storage');
const { settingsParse } = await import('@/sync/domains/settings/settings');
const { createSecretSettingsTestHarness } = await import('@/components/settings/secrets/secretSettingsTestHarness');
const { PlanFundingScreen } = await import('./PlanFundingScreen');
const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const originalState = storage.getState();
afterEach(() => {
    standardCleanup();
    storage.setState(originalState, true);
});

const flush = () => act(async () => {
    for (let turn = 0; turn < 20; turn += 1) await new Promise((resolve) => setTimeout(resolve, 5));
});

// Real Home, Account and Settings Action owners; only HTTP and credential storage are synthetic.
it('turns referral links off through the synced Account setting', async () => {
    // The setting belongs to Cloud plans: the Settings Action refuses it while `plans` is off.
    const account = await createSecretSettingsTestHarness({
        serverIdentityId: 'srv_funding',
        features: createRootLayoutFeaturesResponse({
            features: { plans: { enabled: true } },
            capabilities: { serverIdentity: { serverIdentityId: 'srv_funding' } },
        }),
        settings: settingsParse({ actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'settings.set': ['ui'] } } }),
        handleRequest: async (path) => path.startsWith('/v1/provider-offers') ? Response.json({ offers: [] }) : null,
    });
    try {
        const screen = await renderScreen(<PlanFundingScreen />);
        await flush();
        const control = screen.findByTestId('plan-funding-referral-switch')!;
        expect(control.props.value).toBe(true);

        await act(async () => { control.props.onValueChange(false); });

        await vi.waitFor(() => expect(account.persistedSettings.showReferralLinks).toBe(false));
        await flush();
        expect(screen.findByTestId('plan-funding-referral-switch')?.props.value).toBe(false);
    } finally { await account.dispose(); }
});
