import * as React from 'react';
import { Linking, Platform, TextInput } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HAPPIER_CLOUD_ORIGIN } from '@happier-dev/cli-common/happierCloud';
import type { AccountPlanResponseV1 } from '@happier-dev/protocol';
import { BILLING_CHECKOUT_OPEN_ACTION_ID_V1, BILLING_MANAGE_OPEN_ACTION_ID_V1, BILLING_RESTORE_ACTION_ID_V1 } from '@happier-dev/protocol/actions';
import { AccountSupporterPutRequestV1Schema, SUPPORTER_PROFILE_PATH_V1, SupporterCodeV1Schema, type SupporterRecordFactsV1 } from '@happier-dev/protocol/plans/supporterV1';

import { renderScreen } from '@/dev/testkit';
import { ModalChromeHost } from '@/dev/testkit/harness/modalChromeHost';
import { Modal, type CustomModalChromeConfig, type CustomModalInjectedProps } from '@/modal';
import { PlanUpgradeSheet, type PlanUpgradeSheetProps } from '@/components/plans/offer/PlanUpgradeSheet';
import { pressTestInstanceAsync } from '@/dev/testkit/render/renderScreen';
import { Item } from '@/components/ui/lists/Item';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { activateStorageAccountScope } from '@/dev/testkit/runtime/storageRuntime';
import { primeServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { invalidateAccountPlan, resetAccountPlanResourceForTests } from '@/sync/domains/plans/accountPlanResource';
import { resetLeavingSessionsResourceForTests } from '@/sync/domains/session/retention/leavingSessionsResource';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverProfiles';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { createDefaultActionExecutor } from '@/sync/ops/actions/defaultActionExecutor';
import { t } from '@/text';

import { PlanSupporterScreen } from './PlanSupporterScreen';

vi.mock('@/components/qr', () => ({ QRCode: () => null }));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
// The native store SDK is the boundary: this build carries an App Store key, and the SDK's restore answer is what the test drives.
vi.mock('@/config', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/config')>();
    return { ...actual, config: { ...actual.config, revenueCatAppleKey: 'apple-test-key', revenueCatGoogleKey: 'google-test-key' } };
});
const storeSdk = vi.hoisted(() => ({
    LOG_LEVEL: { DEBUG: 'DEBUG' },
    setLogHandler: vi.fn(),
    configure: vi.fn<({ appUserID }: { appUserID: string }) => void>(),
    logIn: vi.fn(async (_id: string) => ({})),
    restorePurchases: vi.fn<() => Promise<unknown>>(),
    getOfferings: vi.fn<() => Promise<unknown>>(),
    getCustomerInfo: vi.fn<() => Promise<unknown>>(),
    getProducts: vi.fn<(products: string[]) => Promise<unknown>>(),
    purchaseSubscriptionOption: vi.fn<(option: unknown) => Promise<unknown>>(),
    purchasePackage: vi.fn<(pkg: unknown) => Promise<unknown>>(),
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

    it.each(['review', 'resubscribe', 'no comparison column', 'no product', 'full resubscribe', 'web subscription', 'settlement', 'Apple referral settlement', 'changed price', 'changed offer', 'changed Play referral'] as const)('uses the Store product and signed Plan for native purchase %s', async (step) => {
        const isPlayReferral = step === 'changed Play referral';
        const isAppleReferral = step === 'Apple referral settlement';
        const resubscribing = step === 'resubscribe' || step === 'full resubscribe';
        const serviceEndsAt = Date.now() - 86_400_000;
        const historyEndsAt = Date.now() + 86_400_000;
        if (isPlayReferral) Platform.OS = 'android';
        const accountId = 'purchase-account';
        const homes = createHomeGovernanceHarness();
        installHomeGovernanceBoundaries(homes);
        const serverId = await homes.addHome({
            name: 'Account-billed Home', serverUrl: 'https://native-purchase.example.test', accountId,
            accountEncryptionMode: 'plain', currentAccount: true, active: true, plansEnabled: true, paidPlansEnabled: true,
        });
        const binding = await activateStorageAccountScope({ accountId, serverId });
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        const features = createRootLayoutFeaturesResponse({ features: {
            plans: { enabled: true, paid: { enabled: true } }, supporter: { enabled: true },
        } });
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
        homes.answer(serverId, '/v1/features', { body: features });
        homes.answer(serverId, '/v1/features/authenticated', { body: features });
        const free = freeWithStoreOffer();
        const product = { identifier: isPlayReferral ? 'plus:monthly' : 'plus.ios', price: 8.49, priceString: 'CA$8.49', currencyCode: 'CAD', title: 'Plus', description: 'Monthly subscription' };
        const pkg = { identifier: '$rc_monthly', packageType: 'MONTHLY', product };
        const offering = { identifier: 'plus-ios', availablePackages: [pkg] };
        let plan: AccountPlanResponseV1['plan'] = resubscribing
            ? { id: 'plus', name: 'Plus', source: 'app_store', via: 'account', interval: 'month', endsAt: serviceEndsAt, renews: false, graceEndsAt: historyEndsAt, overdue: false }
            : step === 'web subscription'
                ? { id: 'plus', name: 'Plus', source: 'polar', via: 'account', interval: 'month', endsAt: historyEndsAt, renews: true, graceEndsAt: null, overdue: false }
                : null;
        let offerId = 'plus-ios';
        let productId = product.identifier;
        let currentOffering = offering;
        storeSdk.getOfferings.mockReset().mockImplementation(async () => ({
            all: { [offerId]: currentOffering }, current: currentOffering,
        }));
        storeSdk.purchasePackage.mockReset().mockResolvedValue({ customerInfo: { ...restoredCustomer, originalAppUserId: accountId } });
        homes.answer(serverId, 'GET /v1/account/plan', { select: () => ({ body: {
            ...free, plan, offers: {
                ...free.offers, baseLimits: step === 'no comparison column' ? null : free.limits,
                plans: [{ id: 'plus', name: 'Plus', limits: free.limits, full: step === 'full resubscribe', prices: [
                    { interval: 'month', currency: 'usd', amountMinor: 699, ...(step === 'no product' ? {} : {
                        storeOfferingId: offerId, storeProductIds: { appStore: productId, playStore: 'plus:monthly' },
                    }) },
                ] }],
            },
        } }) });
        const referralOption = { id: 'monthly:friend', productId: 'plus', isBasePlan: false };
        storeSdk.getProducts.mockReset().mockResolvedValue([{ ...product, subscriptionOptions: [referralOption] }]);
        storeSdk.purchaseSubscriptionOption.mockReset().mockResolvedValue({ customerInfo: { ...restoredCustomer, originalAppUserId: accountId } });
        homes.answer(serverId, 'POST /v1/billing/referral-offer', { body: isAppleReferral ? {
            kind: 'apple_offer_code', appId: '123456789', code: 'FIXTURECODE',
        } : isPlayReferral ? {
            kind: 'play_offer', productId: 'plus:monthly', basePlanId: 'monthly', offerId: 'friend',
        } : { kind: 'none' } });
        homes.answer(serverId, 'POST /v1/billing/refresh', { body: { ok: true } });
        const shows = vi.mocked(Modal.show).mock.calls;
        const before = shows.length;
        const thankYous = () => shows.slice(before).filter(([config]) => config.props?.editionLabel === 'Plus');
        const openURL = isAppleReferral ? vi.spyOn(Linking, 'openURL').mockResolvedValue(undefined) : undefined;
        try {
            await homes.setActionPolicy(serverId, BILLING_CHECKOUT_OPEN_ACTION_ID_V1, 'ui', 'allowed');
            const screen = await renderScreen(<PlanSupporterScreen plans supporter />);
            try {
                if (step === 'web subscription' || step === 'no product' || step === 'full resubscribe') {
                    if (step === 'web subscription') {
                        await waitForHomeGovernance(() => expect(screen.findByTestId('plan-ladder-current-plus')).toBeTruthy());
                        expect(screen.findAllByTestId('plan-ladder-move-free')).toHaveLength(0);
                    } else if (step === 'no product') {
                        await waitForHomeGovernance(() => expect(screen.findByTestId('plan-ladder-current-free')).toBeTruthy());
                        expect(screen.findAllByTestId('plan-ladder-cta-plus')).toHaveLength(0);
                    } else {
                        await waitForHomeGovernance(() => expect(screen.findByTestId('plan-ladder-current-free')).toBeTruthy());
                        expect(screen.findAllByTestId('plan-ladder-resubscribe-plus')).toHaveLength(0);
                        expect(screen.findByTestId('plan-ladder-full-plus')).toBeTruthy();
                    }
                    return;
                }
                const checkoutButton = resubscribing ? 'plan-ladder-resubscribe-plus' : 'plan-ladder-cta-plus';
                await waitForHomeGovernance(() => expect(screen.findByTestId(checkoutButton)).toBeTruthy());
                await screen.pressByTestIdAsync(checkoutButton);
                const review = shows.slice(before).find(([modal]) => modal.component === PlanUpgradeSheet)?.[0];
                expect(review).toBeDefined();
                const reviewProps = review?.props as Omit<Extract<PlanUpgradeSheetProps, { current: unknown }>, keyof CustomModalInjectedProps>;
                const onChrome = vi.fn<(chrome: CustomModalChromeConfig | null) => void>();
                const sheet = await renderScreen(
                    <ModalChromeHost onChrome={onChrome}>{setChrome => <PlanUpgradeSheet {...reviewProps} setChrome={setChrome} onClose={vi.fn()} />}</ModalChromeHost>,
                );
                try {
                    if (isPlayReferral) {
                        await waitForHomeGovernance(() => expect(sheet.getTextContent()).toContain('CA$8.49'));
                        storeSdk.getProducts.mockResolvedValue([{
                            ...product, price: 9.49, priceString: 'CA$9.49', subscriptionOptions: [referralOption],
                        }]);
                        const confirm = () => sheet.root.findAll(node => node.props.testID === 'plan-upgrade-confirm' && typeof node.props.onPress === 'function')[0];
                        await act(async () => confirm().props.onPress());
                        expect(storeSdk.purchaseSubscriptionOption).not.toHaveBeenCalled();
                        await waitForHomeGovernance(() => expect(sheet.getTextContent()).toContain('CA$9.49'));
                        await act(async () => confirm().props.onPress());
                        await waitForHomeGovernance(() => expect(storeSdk.purchaseSubscriptionOption).toHaveBeenCalledExactlyOnceWith(referralOption));
                    } else if (step === 'review' || step === 'no comparison column' || resubscribing) {
                        await waitForHomeGovernance(() => expect(sheet.getTextContent()).toContain('CA$8.49'));
                        expect(sheet.getTextContent()).not.toContain('$6.99');
                        expect(storeSdk.purchasePackage).not.toHaveBeenCalled();
                    } else if (step === 'changed price' || step === 'changed offer') {
                        await waitForHomeGovernance(() => expect(sheet.getTextContent()).toContain('CA$8.49'));
                        if (step === 'changed offer') {
                            offerId = 'revised-plus-ios';
                            productId = 'plus.ios.new';
                        }
                        const newProduct = { ...product, identifier: productId, price: 9.49, priceString: 'CA$9.49' };
                        const newPackage = { ...pkg, product: newProduct };
                        currentOffering = { identifier: offerId, availablePackages: [newPackage] };
                        const confirm = () => sheet.root.findAll(node => node.props.testID === 'plan-upgrade-confirm' && typeof node.props.onPress === 'function')[0];
                        await act(async () => confirm().props.onPress());
                        expect(storeSdk.purchasePackage).not.toHaveBeenCalled();
                        await waitForHomeGovernance(() => expect(sheet.getTextContent()).toContain('CA$9.49'));
                        expect(sheet.getTextContent()).not.toContain('CA$8.49');
                        await act(async () => confirm().props.onPress());
                        await waitForHomeGovernance(() => expect(storeSdk.purchasePackage).toHaveBeenCalledExactlyOnceWith(newPackage));
                    } else {
                        await waitForHomeGovernance(() => expect(sheet.getTextContent()).toContain('CA$8.49'));
                        const confirm = sheet.root.findAll(node => node.props.testID === 'plan-upgrade-confirm' && typeof node.props.onPress === 'function')[0];
                        expect(confirm).toBeDefined();
                        await act(async () => confirm.props.onPress());
                        if (isAppleReferral) {
                            await waitForHomeGovernance(() => expect(openURL).toHaveBeenCalledExactlyOnceWith(
                                'https://apps.apple.com/redeem?ctx=offercodes&id=123456789&code=FIXTURECODE',
                            ));
                            expect(storeSdk.purchasePackage).not.toHaveBeenCalled();
                            expect(homes.requestsFor('/v1/billing/refresh')).toHaveLength(0);
                        } else {
                            await waitForHomeGovernance(() => expect(homes.requestsFor('/v1/billing/refresh')).toHaveLength(1));
                            expect(storeSdk.purchasePackage).toHaveBeenCalledExactlyOnceWith(pkg);
                        }
                        expect(thankYous()).toHaveLength(0);
                        await waitForHomeGovernance(() => expect(onChrome).toHaveBeenLastCalledWith(expect.objectContaining({
                            title: t('planSurface.restorePendingLine'), subtitle: null,
                        })));
                        expect(screen.getTextContent()).toContain(t('planSurface.restorePendingLine'));
                        plan = { id: 'plus', name: 'Plus', source: 'app_store', via: 'account', interval: 'month', endsAt: null, renews: true, graceEndsAt: null, overdue: false };
                        await act(async () => invalidateAccountPlan());
                        await waitForHomeGovernance(() => expect(thankYous()).toHaveLength(1));
                    }
                } finally {
                    await sheet.unmount();
                }
            } finally {
                await screen.unmount();
            }
        } finally {
            openURL?.mockRestore();
            binding.dispose();
            await homes.reset();
        }
    });

    it('says when the store cannot restore, and clears that once a retry restores', async () => {
        const accountId = 'restore-account';
        const homes = createHomeGovernanceHarness();
        installHomeGovernanceBoundaries(homes);
        const serverId = await homes.addHome({
            name: 'Account-billed Home', serverUrl: 'https://native-restore.example.test', accountId,
            accountEncryptionMode: 'plain', currentAccount: true, active: true,
        });
        const binding = await activateStorageAccountScope({ accountId, serverId });
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        const features = createRootLayoutFeaturesResponse({ features: {
            plans: { enabled: true, paid: { enabled: false } }, supporter: { enabled: true },
        } });
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
        homes.answer(serverId, '/v1/features', { body: features });
        homes.answer(serverId, '/v1/features/authenticated', { body: features });
        let restored = false;
        homes.answer(serverId, 'GET /v1/account/plan', { select: () => ({ body: restored ? {
            ...freeWithStoreOffer(),
            supporter: { active: true, number: 44, since: Date.now(), recurringSince: null },
        } : freeWithStoreOffer() }) });
        homes.answer(serverId, 'POST /v1/billing/refresh', { body: { ok: true } });
        try {
            const screen = await renderScreen(<PlanSupporterScreen plans={false} supporter />);
            await vi.waitFor(() => expect(screen.findAllByTestId('plan-restore-purchases').length).toBeGreaterThan(0));

            storeSdk.restorePurchases.mockRejectedValueOnce(new Error('store_unreachable'));
            await screen.pressByTestIdAsync('plan-restore-purchases');
            await vi.waitFor(() => expect(texts(screen.root)).toContain(t('planSurface.checkFailed')));
            expect(homes.requestsFor('/v1/billing/refresh')).toHaveLength(0);

            // The store answered and had nothing for this person: that is the result, not a failed checkout.
            storeSdk.restorePurchases.mockResolvedValueOnce(restoredCustomer);
            await screen.pressByTestIdAsync('plan-restore-purchases');
            await vi.waitFor(() => expect(texts(screen.root)).toContain(t('planSurface.restoreNothingFound')));

            const storePack = { ...restoredCustomer,
                entitlements: { all: { supporter: { isActive: true, identifier: 'supporter' } } },
            };
            storeSdk.restorePurchases.mockResolvedValueOnce(storePack);
            await screen.pressByTestIdAsync('plan-restore-purchases');
            await vi.waitFor(() => expect(texts(screen.root)).toContain(t('planSurface.checkFailed')));
            expect(texts(screen.root)).not.toContain(t('planSurface.restoreNothingFound'));

            restored = true;
            storeSdk.restorePurchases.mockResolvedValueOnce(storePack);
            await screen.pressByTestIdAsync('plan-restore-purchases');
            await vi.waitFor(() => expect(homes.requestsFor('/v1/billing/refresh')).toHaveLength(3));
            expect(storeSdk.restorePurchases).toHaveBeenCalledTimes(4);
            await vi.waitFor(() => expect(texts(screen.root)).not.toContain(t('planSurface.checkFailed')));
            await screen.unmount();
        } finally {
            binding.dispose();
            await homes.reset();
        }
    });

    it('reports the signed Account outcome after the Store restores', async () => {
        const accountId = 'restore-projection-account';
        const homes = createHomeGovernanceHarness();
        installHomeGovernanceBoundaries(homes);
        const serverId = await homes.addHome({
            name: 'Account-billed Home', serverUrl: 'https://restore-projection.example.test', accountId,
            accountEncryptionMode: 'plain', currentAccount: true, active: true,
        });
        const binding = await activateStorageAccountScope({ accountId, serverId });
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        const free = freeWithStoreOffer();
        const monthlyStorePlan = {
            id: 'plus', name: 'Plus', source: 'app_store', via: 'account', interval: 'month',
            endsAt: null, renews: true, graceEndsAt: null, overdue: false,
        } satisfies NonNullable<AccountPlanResponseV1['plan']>;
        let plan: AccountPlanResponseV1['plan'] = null;
        let personalSubscriptions: { id: string; name: string; source: 'app_store'; endsAt: number | null; renews: boolean; overdue: boolean }[] | undefined;
        storeSdk.restorePurchases.mockResolvedValue({
            ...restoredCustomer, originalAppUserId: accountId, activeSubscriptions: ['plus.ios'], entitlements: { all: { plus: { isActive: true, identifier: 'plus' } } },
        });
        let supporter: AccountPlanResponseV1['supporter'] = free.supporter;
        let failAfterRefresh = false;
        let homeUnreadable = false;
        homes.answer(serverId, 'GET /v1/account/plan', { select: () => homeUnreadable
            ? { status: 503, body: { error: 'unavailable' } }
            : { body: { ...free, plan, supporter, personalSubscriptions } } });
        homes.answer(serverId, 'POST /v1/billing/refresh', { select: () => {
            homeUnreadable = failAfterRefresh;
            return { body: { ok: true } };
        } });
        const actions = createDefaultActionExecutor();
        const restore = () => actions.execute(BILLING_RESTORE_ACTION_ID_V1, {}, { surface: 'ui', serverId, expectedAccountId: accountId });
        try {
            await homes.setActionPolicy(serverId, BILLING_RESTORE_ACTION_ID_V1, 'ui', 'allowed');
            const pending = await restore();
            expect.soft(pending).toMatchObject({ ok: false, errorCode: 'plans_unavailable' });
            expect(homes.requestsFor('/v1/billing/refresh')).toHaveLength(1);
            plan = { ...monthlyStorePlan, endsAt: Date.now() - 1000, renews: false, graceEndsAt: Date.now() + 86_400_000 };
            expect.soft(await restore()).toMatchObject({ ok: false, errorCode: 'plans_unavailable' });

            failAfterRefresh = true;
            storeSdk.restorePurchases.mockResolvedValueOnce(restoredCustomer);
            expect.soft(await restore()).toMatchObject({ ok: false, errorCode: 'plans_unavailable' });
            expect(homes.requestsFor('/v1/billing/refresh')).toHaveLength(3);
            failAfterRefresh = homeUnreadable = false;

            plan = monthlyStorePlan;
            expect(await restore()).toMatchObject({ ok: true, result: { restored: true } });

            // Team Pro governs limits while the same personal purchase remains restorable and manageable.
            plan = { ...monthlyStorePlan, id: 'pro', name: 'Pro', via: 'team', source: 'team' };
            personalSubscriptions = [{ id: 'plus', name: 'Plus', source: 'app_store', endsAt: null, renews: true, overdue: false }];
            expect.soft(await restore()).toMatchObject({ ok: true, result: { restored: true } });
            await homes.setActionPolicy(serverId, BILLING_MANAGE_OPEN_ACTION_ID_V1, 'ui', 'allowed');
            const managementURL = 'https://apps.apple.com/account/subscriptions';
            storeSdk.getCustomerInfo.mockResolvedValue({ ...restoredCustomer, managementURL, originalAppUserId: accountId });
            const openURL = vi.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
            try {
                const managed = await actions.execute(BILLING_MANAGE_OPEN_ACTION_ID_V1, {}, { surface: 'ui', serverId, expectedAccountId: accountId });
                expect.soft(managed).toMatchObject({ ok: true });
                expect.soft(openURL).toHaveBeenCalledWith(managementURL);
            } finally { openURL.mockRestore(); }

            personalSubscriptions = undefined;
            // The one-time Supporter pack has no plan: the Store and the Home each have to call it active.
            plan = null;
            const activePack = { active: true, since: 1000, number: 44, recurringSince: null };
            const packInStore = (isActive: boolean) => storeSdk.restorePurchases.mockResolvedValue({ ...restoredCustomer,
                originalAppUserId: accountId, entitlements: { all: { supporter: { isActive, identifier: 'supporter' } } } });
            packInStore(true);
            expect(await restore()).toMatchObject({ ok: false, errorCode: 'plans_unavailable' });
            supporter = activePack;
            expect(await restore()).toMatchObject({ ok: true, result: { restored: true } });
            packInStore(false);
            expect(await restore()).toMatchObject({ ok: true, result: { restored: false } });
        } finally {
            binding.dispose();
            await homes.reset();
        }
    });

    it.each(['immediate', 'delayed'] as const)('restores a Play Store purchase with %s proof using only its stored supporter code', async (settlement) => {
        Platform.OS = 'android';
        const accountId = 'new-self-hosted-account';
        const homes = createHomeGovernanceHarness();
        installHomeGovernanceBoundaries(homes);
        const cloudId = await homes.addHome({ name: 'Cloud lookup', serverUrl: 'https://api.happier.dev', accountId: null });
        const serverId = await homes.addHome({
            name: 'Self-hosted', serverUrl: 'https://restore.example.test', accountId,
            accountEncryptionMode: 'plain', currentAccount: true, active: true,
        });
        const binding = await activateStorageAccountScope({ accountId, serverId });
        const free = freeWithStoreOffer();
        const facts = { number: 125, kind: 'supporter_once', grantedAt: 1000, recurringActive: false, revokedAt: null } as const;
        const pending = { number: null, kind: null, grantedAt: null, recurringActive: false, revokedAt: null };
        let currentCode: string | null = null;
        let localFacts: SupporterRecordFactsV1 | null = null;
        let restoredAs: string | null = null;
        let storeIdentity: string | null = null;
        let proofAvailable = settlement === 'immediate';
        storeSdk.configure.mockImplementation(({ appUserID }) => { storeIdentity = appUserID; });
        storeSdk.logIn.mockImplementation(async (id) => { storeIdentity = id; return {}; });
        homes.answer(serverId, 'GET /v1/account/plan', { select: () => ({ body: {
            ...free, offers: { ...free.offers, billingReference: 'supporter_code' },
            supporter: localFacts ? { active: true, since: facts.grantedAt, number: facts.number, recurringSince: null } : free.supporter,
        } }) });
        homes.answer(serverId, 'GET /v1/account/supporter', { select: () => ({ body: {
            record: currentCode ? { ...pending, ...localFacts, code: currentCode } : null,
        } }) });
        homes.answer(serverId, 'PUT /v1/account/supporter', { select: (input) => {
            const put = AccountSupporterPutRequestV1Schema.parse(input);
            if (currentCode && currentCode !== put.code) return { status: 409, body: { error: 'supporter_record_conflict' } };
            currentCode = put.code;
            localFacts = put.facts ?? null;
            return { body: { record: { ...pending, ...localFacts, code: currentCode } } };
        } });
        homes.answer(cloudId, 'POST /v1/supporter/lookup', { select: (input, request) => {
            expect(new Headers(request.init?.headers).get('authorization')).toBeNull();
            return proofAvailable && restoredAs && (input as { code: string }).code === restoredAs
                ? { body: { ...facts, publicName: 'Ada Lovelace' } } : { status: 404, body: { error: 'not_found' } };
        } });
        storeSdk.restorePurchases.mockImplementation(async () => {
            restoredAs = storeIdentity;
            expect(currentCode).toEqual(restoredAs);
            return { ...restoredCustomer, originalAppUserId: restoredAs };
        });
        try {
            const screen = await renderScreen(<PlanSupporterScreen plans={false} supporter />);
            try {
                await vi.waitFor(() => expect(screen.findAllByTestId('plan-restore-purchases').length).toBeGreaterThan(0));
                expect(homes.requestsFor('/v1/account/supporter')).toHaveLength(0);
                expect(homes.requestsFor('/v1/supporter/lookup')).toHaveLength(0);
                await screen.pressByTestIdAsync('plan-restore-purchases');
                await vi.waitFor(() => expect(homes.requestsFor('/v1/supporter/lookup')).toHaveLength(1));
                await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
                expect(SupporterCodeV1Schema.safeParse(restoredAs).success).toBe(true);
                const lookup = expect.objectContaining({ input: { code: restoredAs }, token: null });
                expect(homes.requestsFor('/v1/supporter/lookup')).toEqual([lookup]);
                if (settlement === 'delayed') {
                    expect(localFacts).toBeNull();
                    expect(screen.findAllByTestId('plan-check-again').length).toBeGreaterThan(0);
                    expect(texts(screen.root)).toContain(t('planSurface.restorePendingLine'));
                    proofAvailable = true;
                    const checkAgain = screen.root.find(node => node.props.testID === 'plan-check-again' && typeof node.props.action === 'function');
                    await act(async () => checkAgain.props.action());
                    expect(homes.requestsFor('/v1/supporter/lookup')).toEqual([lookup, lookup]);
                }
                await vi.waitFor(() => expect(localFacts).toMatchObject(facts));
                expect(storeSdk.restorePurchases).toHaveBeenCalledTimes(1);
                expect(homes.requestsFor('/v1/billing/refresh')).toHaveLength(0);
                expect(homes.requestsFor('/v1/account/supporter').filter((request) => request.method === 'PUT')).toHaveLength(2);
                await vi.waitFor(() => expect(screen.findAllByTestId('plan-supporter-block').length).toBeGreaterThan(0));
                expect(screen.findByTestId('plan-check-again')).toBeFalsy();
                expect(texts(screen.root)).not.toContain(t('planSurface.restorePendingLine'));
            } finally {
                await screen.unmount();
            }
        } finally {
            binding.dispose();
            await homes.reset();
        }
    });

    it('sends an existing detached Supporter code to Cloud only when the person opens the credits editor', async () => {
        Platform.OS = 'android';
        const accountId = 'detached-supporter-credits';
        const serverUrl = 'https://detached-supporter.example.test';
        const homes = createHomeGovernanceHarness();
        installHomeGovernanceBoundaries(homes);
        const cloudId = await homes.addHome({
            name: 'Cloud lookup', serverUrl: HAPPIER_CLOUD_ORIGIN, accountId: null, active: false,
        });
        const serverId = await homes.addHome({
            name: 'Detached Home', serverUrl, accountId, accountEncryptionMode: 'plain', currentAccount: true, active: true,
        });
        const snapshot = getActiveServerSnapshot();
        const binding = await activateStorageAccountScope({ accountId, serverId });
        publishAppliedActiveServerSnapshot(snapshot);
        const features = createRootLayoutFeaturesResponse({ features: {
            plans: { enabled: true, paid: { enabled: false } }, supporter: { enabled: true },
        } });
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
        homes.answer(serverId, '/v1/features', { body: features });
        homes.answer(serverId, '/v1/features/authenticated', { body: features });
        const code = SupporterCodeV1Schema.parse('0123456789abcdef0123456789abcdef');
        const facts = { number: 125, kind: 'supporter_once', grantedAt: 1000, recurringActive: false, revokedAt: null } as const;
        const plan = freeWithStoreOffer();
        homes.answer(serverId, 'GET /v1/account/plan', { body: {
            ...plan,
            offers: { ...plan.offers, billingReference: 'supporter_code' },
            supporter: { active: true, since: facts.grantedAt, number: facts.number, recurringSince: null },
        } });
        homes.answer(serverId, `GET ${SUPPORTER_PROFILE_PATH_V1}`, {
            status: 404, body: { error: 'Not found', path: SUPPORTER_PROFILE_PATH_V1, method: 'GET' },
        });
        homes.answer(serverId, 'GET /v1/account/supporter', { body: { record: { ...facts, code } } });
        homes.answer(cloudId, 'POST /v1/supporter/lookup', { body: { ...facts, publicName: 'Ada Lovelace' } });

        try {
            expect(snapshot).toMatchObject({ serverId, serverUrl });
            const screen = await renderScreen(<PlanSupporterScreen plans={false} supporter />);
            try {
                await waitForHomeGovernance(() => expect(screen.findByTestId('plan-supporter-credits')).toBeTruthy());
                expect(screen.findAllByTestId('plan-supporter-credits-switch')).toHaveLength(0);
                expect(homes.requestsFor(SUPPORTER_PROFILE_PATH_V1)).toHaveLength(0);
                expect(homes.requestsFor('/v1/account/supporter')).toHaveLength(0);
                expect(homes.requestsFor('/v1/supporter/lookup')).toHaveLength(0);

                await screen.pressByTestIdAsync('plan-supporter-credits');
                await waitForHomeGovernance(() => expect(screen.findAllByTestId('plan-supporter-credits-name').some(
                    node => node.props.value === 'Ada Lovelace',
                )).toBe(true));
                expect(homes.requestsFor('/v1/supporter/lookup')).toEqual([
                    expect.objectContaining({ input: { code }, token: null }),
                ]);
            } finally {
                await screen.unmount();
            }
        } finally {
            binding.dispose();
            await homes.reset();
        }
    });
});

describe('Dev Purchases', () => {
    const platformOS = Platform.OS;
    const productId = 'plus.monthly';
    const offer = {
        id: 'plus',
        name: 'Plus',
        limits: freeWithStoreOffer().limits,
        prices: [{ interval: 'month', currency: 'usd', amountMinor: 699, storeProductId: productId }],
    } as const;

    beforeEach(() => {
        Platform.OS = 'ios';
        vi.mocked(Modal.alert).mockClear();
        resetAccountPlanResourceForTests();
    });

    afterEach(() => {
        Platform.OS = platformOS;
    });

    it('labels retained signed billing facts as stale on refresh failure, then recovers or clears them', async () => {
        const { default: PurchasesDevScreen } = await import('@/app/(app)/dev/purchases');
        const homes = createHomeGovernanceHarness();
        installHomeGovernanceBoundaries(homes);
        const accountId = 'dev-purchases-refresh';
        const serverId = await homes.addHome({
            name: 'Cloud', serverUrl: HAPPIER_CLOUD_ORIGIN, accountId,
            accountEncryptionMode: 'plain', currentAccount: true, active: true,
        });
        const binding = await activateStorageAccountScope({ accountId, serverId });
        const features = createRootLayoutFeaturesResponse({ features: { plans: { enabled: true, paid: { enabled: true } } } });
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
        homes.answer(serverId, '/v1/features', { body: features });
        const free = freeWithStoreOffer();
        const plus: AccountPlanResponseV1 = {
            ...free,
            plan: { id: 'plus', name: 'Plus', via: 'account', source: 'polar', endsAt: null, renews: true, graceEndsAt: null, overdue: false },
            supporter: { active: true, since: 1000, number: 125, recurringSince: null },
            offers: { ...free.offers!, plans: [{ ...offer, prices: [...offer.prices] }] },
        };
        let response: { status?: number; body: unknown } = { body: plus };
        homes.answer(serverId, 'GET /v1/account/plan', { select: () => response });
        try {
            const screen = await renderScreen(<PurchasesDevScreen />);
            const refresh = () => pressTestInstanceAsync(
                screen.findAllByType(Item).find(node => node.props.title === 'Refresh Purchases'), 'Refresh Purchases',
            );
            const stalePrefix = t('planSurface.refreshFailedLine', { time: '' }).trim();
            try {
                await vi.waitFor(() => expect(screen.getTextContent()).toContain('Plus'));
                expect(screen.getTextContent()).toContain('Purchase Product');
                response = { status: 503, body: {} };
                await refresh();
                expect(screen.getTextContent()).toContain(stalePrefix);
                expect(screen.getTextContent()).toContain('Plus');
                expect(screen.getTextContent()).toContain('Active');
                expect(screen.getTextContent()).toContain('Purchase Product');

                response = { body: free };
                await screen.pressByTestIdAsync('account-plan-refresh-retry');
                expect(screen.getTextContent()).toContain('Free');
                expect(screen.getTextContent()).not.toContain(stalePrefix);

                response = { status: 404, body: {} };
                await refresh();
                expect(screen.getTextContent()).toContain(t('planSurface.readFailedTitle'));
                expect(screen.getTextContent()).not.toContain('Free');
                expect(screen.getTextContent()).not.toContain('Purchase Product');
                expect(screen.getTextContent()).not.toContain(stalePrefix);
                const reads = homes.requestsFor('/v1/account/plan');
                expect(reads).toHaveLength(4);
                expect(reads.every(request => request.token !== null)).toBe(true);
            } finally {
                await screen.unmount();
            }
        } finally {
            binding.dispose();
            await homes.reset();
        }
    });

    it('presents the typed capacity refusal when a selected Store offer fills before checkout', async () => {
        const { default: PurchasesDevScreen } = await import('@/app/(app)/dev/purchases');
        const homes = createHomeGovernanceHarness();
        installHomeGovernanceBoundaries(homes);
        const accountId = 'dev-purchases-checkout';
        const serverId = await homes.addHome({
            name: 'Cloud', serverUrl: HAPPIER_CLOUD_ORIGIN, accountId,
            accountEncryptionMode: 'plain', currentAccount: true, active: true,
        });
        const binding = await activateStorageAccountScope({ accountId, serverId });
        const features = createRootLayoutFeaturesResponse({ features: { plans: { enabled: true, paid: { enabled: true } } } });
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
        homes.answer(serverId, '/v1/features', { body: features });
        homes.answer(serverId, '/v1/features/authenticated', { body: features });
        const free = freeWithStoreOffer();
        let full = false;
        homes.answer(serverId, 'GET /v1/account/plan', { select: () => ({
            body: { ...free, offers: { ...free.offers, plans: [{ ...offer, full }] } },
        }) });
        try {
            const screen = await renderScreen(<PurchasesDevScreen />);
            try {
                await vi.waitFor(() => expect(screen.getTextContent()).toContain('Purchase Product'));
                await act(async () => {
                    const change = screen.root.findByType(TextInput).props.onChangeText;
                    if (!change) throw new Error('Expected an editable product field');
                    change(productId);
                });
                full = true;
                await pressTestInstanceAsync(screen.findAllByType(Item).find(node => node.props.title === 'Purchase'), 'Purchase');
                expect(Modal.alert).toHaveBeenCalledWith('Purchase Failed', t('planSurface.planFullRefusal'));
                expect(homes.requestsFor('/v1/account/plan')).toHaveLength(2);
                expect(homes.requestsFor('/v1/billing/checkout')).toHaveLength(0);
            } finally {
                await screen.unmount();
            }
        } finally {
            binding.dispose();
            await homes.reset();
        }
    });

    it('keeps the product ID while the person finishes an Apple referral checkout', async () => {
        const { default: PurchasesDevScreen } = await import('@/app/(app)/dev/purchases');
        const homes = createHomeGovernanceHarness();
        installHomeGovernanceBoundaries(homes);
        const accountId = 'dev-purchases-apple-referral';
        const serverId = await homes.addHome({
            name: 'Cloud', serverUrl: HAPPIER_CLOUD_ORIGIN, accountId,
            accountEncryptionMode: 'plain', currentAccount: true, active: true,
        });
        const binding = await activateStorageAccountScope({ accountId, serverId });
        const features = createRootLayoutFeaturesResponse({ features: { plans: { enabled: true, paid: { enabled: true } } } });
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
        homes.answer(serverId, '/v1/features', { body: features });
        homes.answer(serverId, '/v1/features/authenticated', { body: features });
        await homes.setActionPolicy(serverId, BILLING_CHECKOUT_OPEN_ACTION_ID_V1, 'ui', 'allowed');
        const free = freeWithStoreOffer();
        homes.answer(serverId, 'GET /v1/account/plan', {
            body: { ...free, offers: { ...free.offers, plans: [offer] } },
        });
        homes.answer(serverId, 'POST /v1/billing/referral-offer', {
            body: { kind: 'apple_offer_code', appId: '123456789', code: 'FIXTURECODE' },
        });
        const openURL = vi.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
        try {
            const screen = await renderScreen(<PurchasesDevScreen />);
            try {
                await vi.waitFor(() => expect(screen.getTextContent()).toContain('Purchase Product'));
                const productEntry = () => screen.root.findByType(TextInput);
                await act(async () => {
                    const change = productEntry().props.onChangeText;
                    if (!change) throw new Error('Expected an editable product field');
                    change(productId);
                });
                await pressTestInstanceAsync(screen.findAllByType(Item).find(node => node.props.title === 'Purchase'), 'Purchase');
                expect(homes.requestsFor('/v1/billing/referral-offer')).toEqual([
                    expect.objectContaining({ input: { planId: 'plus', store: 'app_store' }, token: expect.any(String) }),
                ]);
                expect(openURL).toHaveBeenCalledExactlyOnceWith('https://apps.apple.com/redeem?ctx=offercodes&id=123456789&code=FIXTURECODE');
                expect(productEntry().props.value).toBe(productId);
                expect(Modal.alert).toHaveBeenCalledWith('Checkout Opened', expect.any(String));
                expect(homes.requestsFor('/v1/account/plan')).toHaveLength(2);
                expect(homes.requestsFor('/v1/billing/checkout')).toHaveLength(0);
            } finally {
                await screen.unmount();
            }
        } finally {
            openURL.mockRestore();
            binding.dispose();
            await homes.reset();
        }
    });
});
