import * as React from 'react';
import { Platform } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { ModalChromeHost } from '@/dev/testkit/harness/modalChromeHost';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { activateStorageAccountScope } from '@/dev/testkit/runtime/storageRuntime';
import { getAccountPlanEntry, refreshAccountPlan, resetAccountPlanResourceForTests } from '@/sync/domains/plans/accountPlanResource';
import { HAPPIER_CLOUD_SERVER_URL } from '@/sync/domains/server/serverProfiles';
import { upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';
import { resetRuntimeFetch, setRuntimeFetch } from '@/sync/http/client';
import { t } from '@/text';

// The system browser is the boundary: the sheet's contract is the link it hands over.
const opened: string[] = [];
vi.mock('@/utils/url/openExternalUrl', () => ({
    openExternalUrl: async (url: string) => {
        opened.push(url);
        return true;
    },
}));
import { OfferSheet } from './OfferSheet';

vi.mock('@/components/qr', () => ({ QRCode: () => null }));
vi.mock('@/config', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/config')>();
    return { ...actual, config: { ...actual.config, revenueCatAppleKey: 'apple-test-key' } };
});

const storeSdk = vi.hoisted(() => ({
    LOG_LEVEL: { DEBUG: 'DEBUG' },
    setLogLevel: vi.fn(),
    configure: vi.fn(),
    getOfferings: vi.fn(),
    purchasePackage: vi.fn(),
}));
vi.mock('react-native-purchases', () => ({ default: storeSdk, LOG_LEVEL: storeSdk.LOG_LEVEL }));

const offer = {
    suggestedMonthlyMinor: 500,
    minimumMinor: 300,
    currency: 'usd',
    presets: { monthly: [300, 500, 1000], once: [1000, 2500] },
    checkoutUrls: { monthly: 'https://buy.example.test/monthly', once: 'https://buy.example.test/once' },
};

describe('OfferSheet', () => {
    const originalPlatform = Platform.OS;
    const homes = createHomeGovernanceHarness();
    let disposeAccount: (() => void) | undefined;
    let requests = 0;

    beforeEach(async () => {
        Platform.OS = 'web';
        resetAccountPlanResourceForTests();
        opened.length = 0;
        requests = 0;
        await upsertAndActivateServer({ serverUrl: HAPPIER_CLOUD_SERVER_URL });
        setRuntimeFetch(async (input) => {
            if (/\/v1\//.test(String(input))) requests += 1;
            return new Response('{}', { status: 200 });
        });
    });

    afterEach(async () => {
        disposeAccount?.();
        disposeAccount = undefined;
        await homes.reset();
        Platform.OS = originalPlatform;
        resetRuntimeFetch();
    });

    async function openCheckoutFixture(supporterOffer: React.ComponentProps<typeof OfferSheet>['offer'],
        supporter: Readonly<{ active: boolean; since: number | null; number: number | null; recurringSince: number | null }>
            = { active: false, since: null, number: null, recurringSince: null }) {
        const accountId = 'acct-1';
        installHomeGovernanceBoundaries(homes);
        const serverId = await homes.addHome({
            name: 'Checkout Home', serverUrl: HAPPIER_CLOUD_SERVER_URL, accountId,
            accountEncryptionMode: 'plain', currentAccount: true, active: true,
        });
        const binding = await activateStorageAccountScope({ accountId, serverId });
        disposeAccount = binding.dispose;
        homes.answer(serverId, '/v1/account/plan', { body: {
            plan: null,
            limits: { sessionRetentionDays: 60, subagentRetentionDays: 7, toolOutputRetentionDays: null, pinnedSessions: 10, artifactStorageBytes: null },
            usage: { pinnedSessions: 0, artifactStorageBytes: null },
            supporter,
            supporterRing: false,
            offers: { baseLimits: null, graceDays: 0, plans: [], teams: null, supporter: supporterOffer, portalUrl: null, billingReference: 'account' },
        } });
        const checkouts: unknown[] = [];
        homes.answer(serverId, 'POST /v1/billing/checkout', { select: input => {
            checkouts.push(input);
            return { body: { url: 'https://buy.example.test/account-checkout' } };
        } });
        await refreshAccountPlan();
        return { checkouts, serverId, supporterOffer };
    }

    it.each([
        { existing: false, thanks: true },
        { existing: true, thanks: false },
    ])('hands over to the thank-you only when this checkout makes the person a Supporter (existing=$existing)', async ({ existing, thanks }) => {
        const supporter = { active: true, since: 1000, number: 123, recurringSince: null };
        const { checkouts, serverId } = await openCheckoutFixture(offer, existing ? supporter : undefined);
        const onClose = vi.fn();
        const screen = await renderScreen(
            <ModalChromeHost>{(setChrome) => <OfferSheet setChrome={setChrome} onClose={onClose} offer={offer} accountId="acct-1" allowCodePaste={false} prefilledCode={null} />}</ModalChromeHost>,
        );
        const cta = screen.root.find((node) => node.props.testID === 'supporter-checkout-cta' && node.props.title !== undefined);
        await act(async () => cta.props.onPress());
        await vi.waitFor(() => expect(checkouts).toHaveLength(1));
        // The checkout is still open in the browser: nothing has been bought yet.
        expect(onClose).not.toHaveBeenCalled();
        expect(homes.requestsFor('/v1/account/supporter/ring')).toHaveLength(0);

        // The Supporter fact the purchase produces lands (the push, or Check again).
        homes.answer(serverId, '/v1/account/plan', { body: {
            plan: null,
            limits: { sessionRetentionDays: 60, subagentRetentionDays: 7, toolOutputRetentionDays: null, pinnedSessions: 10, artifactStorageBytes: null },
            usage: { pinnedSessions: 0, artifactStorageBytes: null },
            supporter,
            supporterRing: false,
            offers: { baseLimits: null, graceDays: 0, plans: [], teams: null, supporter: offer, portalUrl: null, billingReference: 'account' },
        } });
        await act(async () => refreshAccountPlan());
        if (thanks) await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
        else expect(onClose).not.toHaveBeenCalled();
        await screen.unmount();
    });

    it('chooses amounts without a request, refuses one below the minimum, and opens checkout bound to the Account', async () => {
        const { checkouts } = await openCheckoutFixture(offer);
        const screen = await renderScreen(
            <ModalChromeHost>{(setChrome) => <OfferSheet setChrome={setChrome} onClose={() => {}} offer={offer} accountId="acct-1" allowCodePaste={false} prefilledCode={null} />}</ModalChromeHost>,
        );
        const pressTile = async (id: string) => {
            const tile = screen.root.find((node) => node.props.testID === `supporter-amount:${id}` && typeof node.props.onPress === 'function');
            await act(async () => tile.props.onPress());
        };
        const cta = () => screen.root.find((node) => node.props.testID === 'supporter-checkout-cta' && node.props.title !== undefined);

        await pressTile('other');
        const input = screen.root.find((node) => node.props.testID === 'supporter-amount-other-input' && typeof node.props.onChangeText === 'function');
        await act(async () => input.props.onChangeText('2'));
        expect(cta().props.disabled).toBe(true);
        expect(cta().props.accessibilityHint).toBeTruthy();

        await pressTile('1000');
        expect(cta().props.disabled).toBeFalsy();
        expect(checkouts).toEqual([]);

        await act(async () => {
            cta().props.onPress();
            await vi.waitFor(() => expect(opened).toEqual(['https://buy.example.test/account-checkout']));
        });
        expect(checkouts).toEqual([expect.objectContaining({ product: 'supporter:monthly', amountCents: 1000 })]);
    });

    it('opens the Account checkout for an available one-time offer without a public link', async () => {
        const accountOffer = { ...offer, checkoutUrls: undefined, accountCheckoutAvailable: { monthly: false, once: true } };
        const { checkouts } = await openCheckoutFixture(accountOffer);
        const screen = await renderScreen(
            <ModalChromeHost>{(setChrome) => <OfferSheet setChrome={setChrome} onClose={() => {}} offer={accountOffer} accountId="acct-1" allowCodePaste={false} prefilledCode={null} />}</ModalChromeHost>,
        );
        const cta = () => screen.root.find((node) => node.props.testID === 'supporter-checkout-cta' && node.props.title !== undefined);
        const monthly = screen.root.find((node) => node.props.testID === 'supporter-interval:monthly' && typeof node.props.onPress === 'function');

        expect(cta().props.disabled).toBe(false);
        await act(async () => monthly.props.onPress());
        expect(cta().props.disabled).toBe(true);
        const once = screen.root.find((node) => node.props.testID === 'supporter-interval:once' && typeof node.props.onPress === 'function');
        await act(async () => once.props.onPress());
        await act(async () => {
            cta().props.onPress();
            await vi.waitFor(() => expect(opened).toEqual(['https://buy.example.test/account-checkout']));
        });

        expect(checkouts).toEqual([expect.objectContaining({ product: 'supporter:once', amountCents: 1000 })]);
    });

    it('sends the selected one-time Supporter tier to the iOS store', async () => {
        Platform.OS = 'ios';
        const accountOffer = { ...offer, storeOfferingId: 'supporter' };
        const { checkouts } = await openCheckoutFixture(accountOffer);
        const packages = [5, 25].map(price => ({
            identifier: `package-${price}`,
            packageType: 'CUSTOM',
            product: {
                identifier: `supporter-${price}`, currencyCode: 'USD', price,
                priceString: `$${price}.00`, title: 'Supporter', description: 'One payment',
            },
        }));
        storeSdk.getOfferings.mockResolvedValue({
            current: null,
            all: { supporter: { identifier: 'supporter', availablePackages: packages } },
        });
        storeSdk.purchasePackage.mockResolvedValue({ customerInfo: {
            originalAppUserId: 'acct-1', activeSubscriptions: [], managementURL: null,
            requestDate: new Date().toISOString(), entitlements: { all: {} },
        } });
        const screen = await renderScreen(
            <ModalChromeHost>{(setChrome) => <OfferSheet setChrome={setChrome} onClose={() => {}} offer={accountOffer} accountId="acct-1" allowCodePaste={false} prefilledCode={null} />}</ModalChromeHost>,
        );
        const selectedTier = () => screen.root.find((node) =>
            node.props.title === t('planSurface.payOnce', { amount: '$25.00' }) && typeof node.props.onPress === 'function');
        await vi.waitFor(() => expect(selectedTier()).toBeTruthy());
        expect(storeSdk.purchasePackage).not.toHaveBeenCalled();
        await act(async () => selectedTier().props.onPress());
        await vi.waitFor(() => expect(storeSdk.purchasePackage).toHaveBeenCalledExactlyOnceWith(packages[1]));
        expect(checkouts).toEqual([]);
        expect(opened).toEqual([]);
        await screen.unmount();
    });

    it.each(['web', 'android', 'ios'] as const)('shows purchase fine print and opens its legal links on %s', async (os) => {
        Platform.OS = os;
        const screen = await renderScreen(<ModalChromeHost>{(setChrome) => <OfferSheet setChrome={setChrome} onClose={() => {}} offer={offer} accountId="acct-1" allowCodePaste={false} prefilledCode={null} />}</ModalChromeHost>);
        const finePrint = () => {
            const node = screen.root.find((node) => node.props.testID === 'purchase-legal-fine-print' && String(node.type) === 'Text');
            return [node.props.children].flat(Infinity).filter((child) => typeof child === 'string').join('');
        };
        const pressLink = async (id: string) => {
            const link = screen.root.find((node) => node.props.testID === id && typeof node.props.onPress === 'function');
            await act(async () => link.props.onPress());
        };

        if (os === 'web') {
            // A monthly amount says how it bills beside the links; a one-time amount says it does not renew.
            expect(screen.getTextContent()).toContain('Billed monthly. Cancel any time.');
            const once = screen.root.find((node) => node.props.testID === 'supporter-interval:once' && typeof node.props.onPress === 'function');
            await act(async () => once.props.onPress());
            expect(screen.getTextContent()).toContain('One payment');
            expect(screen.getTextContent()).not.toContain('Billed monthly');
        }
        // One-time purchases, including the native store offers, do not renew.
        expect(finePrint()).not.toContain('renews');

        await pressLink('purchase-legal-privacy');
        await pressLink('purchase-legal-terms');
        expect(opened).toEqual(['https://docs.happier.dev/legal/privacy', 'https://docs.happier.dev/legal/terms-of-sale']);
        if (os === 'ios') {
            await pressLink('purchase-legal-apple-eula');
            expect(opened[2]).toBe('https://www.apple.com/legal/internet-services/itunes/dev/stdeula/');
        } else {
            expect(screen.findAllByTestId('purchase-legal-apple-eula')).toHaveLength(0);
        }
    });

    it('opens a self-hosted offer with only a one-time link without checking for a purchase', async () => {
        await upsertAndActivateServer({ serverUrl: 'https://self-hosted.example.test' });
        setRuntimeFetch(async () => {
            requests += 1;
            return new Response('{}', { status: 503 });
        });
        const screen = await renderScreen(
            <ModalChromeHost>{(setChrome) => <OfferSheet setChrome={setChrome} onClose={() => {}} offer={{ ...offer, checkoutUrls: { monthly: null, once: offer.checkoutUrls.once } }}
                accountId="acct-1" allowCodePaste prefilledCode={null} />}</ModalChromeHost>,
        );

        const cta = screen.root.find((node) => node.props.testID === 'supporter-checkout-cta' && node.props.title !== undefined);
        expect(cta.props.disabled).toBe(false);
        expect(screen.root.findAllByProps({ testID: 'supporter-offer-error' })).toHaveLength(0);
        expect(requests).toBe(0);
    });

    it('leaves the ring off when entitlement arrives before the viewer starts a purchase', async () => {
        const requests: string[] = [];
        setRuntimeFetch(async (input) => {
            const path = new URL(String(input)).pathname;
            requests.push(path);
            return Response.json(path === '/v1/account/plan' ? {
                plan: null,
                limits: { sessionRetentionDays: 60, subagentRetentionDays: 7, toolOutputRetentionDays: null, pinnedSessions: 10, artifactStorageBytes: null },
                usage: { pinnedSessions: 0, artifactStorageBytes: null },
                supporter: { active: true, since: 1000, number: 123, recurringSince: null },
                supporterRing: false,
            } : { visible: true });
        });

        const screen = await renderScreen(
            <ModalChromeHost>{(setChrome) => <OfferSheet setChrome={setChrome} onClose={() => {}} offer={offer} accountId="acct-1" allowCodePaste={false} prefilledCode={null} />}</ModalChromeHost>,
        );
        await act(async () => refreshAccountPlan());

        expect(requests).toContain('/v1/account/plan');
        expect(getAccountPlanEntry().data?.supporter.active).toBe(true);
        expect(opened).toEqual([]);
        expect(requests).not.toContain('/v1/account/supporter/ring');
        expect(screen.root.findAllByProps({ testID: 'supporter-thanks' })).toHaveLength(0);
    });

});
