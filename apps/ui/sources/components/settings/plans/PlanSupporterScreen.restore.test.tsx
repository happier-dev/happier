import * as React from 'react';
import { Platform } from 'react-native';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AccountPlanResponseV1 } from '@happier-dev/protocol';

import { renderScreen } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { activateStorageAccountScope } from '@/dev/testkit/runtime/storageRuntime';
import { resetAccountPlanResourceForTests } from '@/sync/domains/plans/accountPlanResource';
import { resetLeavingSessionsResourceForTests } from '@/sync/domains/session/retention/leavingSessionsResource';
import { HAPPIER_CLOUD_SERVER_URL } from '@/sync/domains/server/serverProfiles';
import { t } from '@/text';

import { PlanSupporterScreen } from './PlanSupporterScreen';

vi.mock('@/components/qr', () => ({ QRCode: () => null }));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
// The native store SDK is the boundary: this build carries an App Store key, and the SDK's restore answer is what the test drives.
vi.mock('@/config', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/config')>();
    return { ...actual, config: { ...actual.config, revenueCatAppleKey: 'apple-test-key' } };
});
const storeSdk = vi.hoisted(() => ({
    LOG_LEVEL: { DEBUG: 'DEBUG' },
    setLogLevel: vi.fn(),
    configure: vi.fn(),
    logIn: vi.fn(async () => ({})),
    restorePurchases: vi.fn<() => Promise<unknown>>(),
}));
vi.mock('react-native-purchases', () => ({ default: storeSdk, LOG_LEVEL: storeSdk.LOG_LEVEL }));

/** A free Account on Cloud whose Supporter pack this iPhone sells through the App Store. */
const freeWithStoreOffer = (): AccountPlanResponseV1 => ({
    plan: null,
    limits: { sessionRetentionDays: 60, subagentRetentionDays: 7, toolOutputRetentionDays: null, pinnedSessions: 50, artifactStorageBytes: null },
    usage: { pinnedSessions: 3, artifactStorageBytes: null },
    supporter: { active: false, since: null, number: null, recurringSince: null },
    supporterRing: false,
    offers: {
        plans: [],
        baseLimits: null,
        graceDays: 90,
        teams: null,
        supporter: { suggestedMonthlyMinor: 500, minimumMinor: 300, currency: 'usd', presets: { monthly: [300, 500], once: [1000] }, storeOfferingId: 'supporter' },
        portalUrl: null,
        billingReference: 'account',
    },
});

/** What the store SDK answers after a restore it completed. */
const restoredCustomer = {
    activeSubscriptions: [], managementURL: null, entitlements: { all: {} }, originalAppUserId: 'restore-account', requestDate: '2026-12-10T00:00:00.000Z',
};

const texts = (root: { findAll: (predicate: (node: { type: unknown; props: Record<string, unknown> }) => boolean) => Array<{ props: { children?: unknown } }> }) =>
    root.findAll((node) => node.type === 'Text').map((node) => node.props.children).flat(Infinity).filter((value) => typeof value === 'string').join(' | ');

describe('PlanSupporterScreen › Restore purchases', () => {
    const platformOS = Platform.OS;

    beforeEach(() => {
        Platform.OS = 'ios';
        storeSdk.restorePurchases.mockReset();
        resetAccountPlanResourceForTests();
        resetLeavingSessionsResourceForTests();
    });

    afterEach(() => {
        Platform.OS = platformOS;
    });

    it('says when the store cannot restore, and clears that once a retry restores', async () => {
        const accountId = 'restore-account';
        const homes = createHomeGovernanceHarness();
        installHomeGovernanceBoundaries(homes);
        const serverId = await homes.addHome({
            name: 'Cloud', serverUrl: HAPPIER_CLOUD_SERVER_URL, accountId,
            accountEncryptionMode: 'plain', currentAccount: true, active: true,
        });
        const binding = await activateStorageAccountScope({ accountId, serverId });
        homes.answer(serverId, '/v1/account/plan', { body: freeWithStoreOffer() });
        try {
            const screen = await renderScreen(<PlanSupporterScreen plans={false} supporter />);
            await vi.waitFor(() => expect(screen.findAllByTestId('plan-restore-purchases').length).toBeGreaterThan(0));

            storeSdk.restorePurchases.mockRejectedValueOnce(new Error('store_unreachable'));
            await screen.pressByTestIdAsync('plan-restore-purchases');
            await vi.waitFor(() => expect(texts(screen.root)).toContain(t('planSurface.checkFailed')));

            storeSdk.restorePurchases.mockResolvedValueOnce(restoredCustomer);
            await screen.pressByTestIdAsync('plan-restore-purchases');
            await vi.waitFor(() => expect(storeSdk.restorePurchases).toHaveBeenCalledTimes(2));
            await vi.waitFor(() => expect(texts(screen.root)).not.toContain(t('planSurface.checkFailed')));
            await screen.unmount();
        } finally {
            binding.dispose();
            await homes.reset();
        }
    });
});
