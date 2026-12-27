import * as React from 'react';
import { Platform } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountSupporterPutRequestV1Schema, SupporterCodeV1Schema, type SupporterRecordFactsV1 } from '@happier-dev/protocol/plans/supporterV1';

import { AppIconScreen } from '@/components/settings/appearance/appIcon/AppIconScreen';
import { resolveAppIconHost } from '@/components/settings/appearance/appIcon/appIconHost';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createDesktopSecureStorageBoundary } from '@/dev/testkit/mocks/desktopSecureStorage';
import { primeServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { createDeferred, renderScreen } from '@/dev/testkit';
import { ModalChromeHost } from '@/dev/testkit/harness/modalChromeHost';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { activateStorageAccountScope } from '@/dev/testkit/runtime/storageRuntime';
import { getAccountPlanEntry, invalidateAccountPlan, refreshAccountPlan, resetAccountPlanResourceForTests } from '@/sync/domains/plans/accountPlanResource';
import { loadSupporterStorePackages } from '@/sync/domains/purchases/purchaseFlow';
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
import { showSupporterOfferSheet } from './showSupporterOfferSheet';
import { Modal, ModalProvider } from '@/modal';

vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal'))
    .createModalModuleMock({ renderCustomModals: true }).module);

vi.mock('@/components/qr', () => ({ QRCode: () => null }));
vi.mock('@/config', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/config')>();
    return { ...actual, config: { ...actual.config, revenueCatAppleKey: 'apple-test-key', revenueCatGoogleKey: 'google-test-key' } };
});

const storeSdk = vi.hoisted(() => ({
    LOG_LEVEL: { DEBUG: 'DEBUG' },
    setLogHandler: vi.fn(),
    configure: vi.fn<({ appUserID }: { appUserID: string }) => void>(),
    logIn: vi.fn(async (_id: string) => ({})),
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

    type Supporter = Readonly<{ active: boolean; since: number | null; number: number | null; recurringSince: number | null }>;
    const inactiveSupporter = { active: false, since: null, number: null, recurringSince: null };

    async function openCheckoutFixture(supporterOffer: React.ComponentProps<typeof OfferSheet>['offer'],
        supporter: Supporter | (() => Supporter) = inactiveSupporter,
        billingReference: 'account' | 'supporter_code' = 'account') {
        const accountId = 'acct-1';
        installHomeGovernanceBoundaries(homes);
        const serverId = await homes.addHome({
            name: 'Checkout Home', serverUrl: billingReference === 'account' ? HAPPIER_CLOUD_SERVER_URL : 'https://seller.example.test', accountId,
            accountEncryptionMode: 'plain', currentAccount: true, active: true,
        });
        const binding = await activateStorageAccountScope({ accountId, serverId });
        disposeAccount = binding.dispose;
        homes.answer(serverId, '/v1/account/plan', { select: () => ({ body: {
            plan: null,
            limits: { sessionRetentionDays: 60, subagentRetentionDays: 7, toolOutputRetentionDays: null, pinnedSessions: 10, artifactStorageBytes: null },
            usage: { pinnedSessions: 0, artifactStorageBytes: null },
            supporter: typeof supporter === 'function' ? supporter() : supporter,
            supporterRing: false,
            offers: { baseLimits: null, graceDays: 0, plans: [], teams: null, supporter: supporterOffer, portalUrl: null, billingReference },
        } }) });
        const checkouts: unknown[] = [];
        homes.answer(serverId, 'POST /v1/billing/checkout', { select: input => {
            checkouts.push(input);
            return { body: { url: 'https://buy.example.test/account-checkout', checkoutId: '9e6d11a5-a9e1-4f2c-8d55-300a20f21746' } };
        } });
        await refreshAccountPlan();
        return { checkouts, serverId, supporterOffer };
    }

    it('closes a pending offer when a different Home Account becomes active', async () => {
        const { checkouts, serverId } = await openCheckoutFixture(offer);
        const originalScope = captureActiveServerAccountScopeLifetime();
        const close = vi.fn();
        const screen = await renderScreen(<ModalChromeHost>{setChrome => (
            <OfferSheet setChrome={setChrome} offer={offer} scope={originalScope} initialInterval="once" onClose={close}
                allowCodePaste={false} prefilledCode={null} />
        )}</ModalChromeHost>);
        try {
            await act(async () => screen.root.find(node => node.props.testID === 'supporter-checkout-cta'
                && typeof node.props.onPress === 'function').props.onPress());
            await vi.waitFor(() => expect(screen.findByTestId('supporter-check-again')).toBeTruthy());
            expect(checkouts).toHaveLength(1);
            let replacement: Awaited<ReturnType<typeof activateStorageAccountScope>> | undefined;
            try {
                await act(async () => {
                    const secondHome = await homes.addHome({ name: 'Other billing Home', serverUrl: 'https://other.example.test',
                        accountId: 'other-account', accountEncryptionMode: 'plain', currentAccount: true, active: true });
                    replacement = await activateStorageAccountScope({ accountId: 'other-account', serverId: secondHome });
                    expect(captureActiveServerAccountScopeLifetime()?.scope).toEqual({ serverId: secondHome, accountId: 'other-account' });
                    expect(secondHome).not.toBe(serverId);
                });
                expect(close).toHaveBeenCalledOnce();
                expect(homes.requestsFor('/v1/account/supporter/ring')).toHaveLength(0);
            } finally {
                replacement?.dispose();
            }
        } finally {
            await screen.unmount();
        }
    });

    it.each([false, true])('confirms the detached checkout from saved proof (reopened=%s)', async (reopened) => {
        const facts = { number: 42, kind: 'supporter_once', grantedAt: 1000, recurringActive: false, revokedAt: null } as const;
        const pending = { number: null, kind: null, grantedAt: null, recurringActive: false, revokedAt: null };
        let record: { code: string; facts?: SupporterRecordFactsV1 } | null = null;
        let provedCode: string | null = null;
        let lookupFacts: SupporterRecordFactsV1 = facts;
        const { serverId, checkouts } = await openCheckoutFixture(offer, () => record?.facts
            ? { active: true, since: record.facts.grantedAt, number: record.facts.number, recurringSince: null }
            : inactiveSupporter, 'supporter_code');
        const cloudId = await homes.addHome({ name: 'Lookup', serverUrl: HAPPIER_CLOUD_SERVER_URL, accountId: null, active: false });
        homes.answer(serverId, 'GET /v1/account/supporter', { select: () => ({ body: {
            record: record && { code: record.code, ...pending, ...record.facts, publicName: null, publicLink: null },
        } }) });
        homes.answer(serverId, 'PUT /v1/account/supporter', { select: input => {
            const write = AccountSupporterPutRequestV1Schema.parse(input);
            if (record && record.code !== write.code) return { status: 409, body: { error: 'supporter_record_conflict' } };
            record = write;
            return { body: { record: { code: write.code, ...pending, ...write.facts } } };
        } });
        homes.answer(cloudId, 'POST /v1/supporter/lookup', { select: input =>
            provedCode && (input as { code: string }).code === provedCode ? { body: lookupFacts } : { status: 404, body: { error: 'not_found' } },
        });
        const close = vi.fn();
        const openSheet = () => renderScreen(<ModalChromeHost>{setChrome => (
            <OfferSheet setChrome={setChrome} offer={offer} scope={captureActiveServerAccountScopeLifetime()} initialInterval="once" onClose={close}
                allowCodePaste={reopened} prefilledCode={null} />
        )}</ModalChromeHost>);
        let screen = await openSheet();
        const writeCount = () => homes.requestsFor('/v1/account/supporter').filter(request => request.method === 'PUT').length;
        const checkAgainId = reopened ? 'supporter-offer-check-again' : 'supporter-check-again';
        const checkAgain = () => reopened
            ? screen.pressByTestIdAsync(checkAgainId)
            : screen.root.find((node) => node.props.testID === checkAgainId && typeof node.props.action === 'function').props.action();
        try {
            expect(homes.requestsFor('/v1/supporter/lookup')).toHaveLength(0);
            const checkout = screen.root.find((node) => node.props.testID === 'supporter-checkout-cta' && typeof node.props.onPress === 'function');
            await act(async () => checkout.props.onPress());
            await vi.waitFor(() => expect(screen.findByTestId('supporter-check-again')).toBeTruthy());
            expect(opened).toHaveLength(1);
            expect(checkouts).toHaveLength(0);
            const checkoutCode = new URL(opened[0]).searchParams.get('reference_id');
            expect(SupporterCodeV1Schema.safeParse(checkoutCode).success).toBe(true);
            expect(writeCount()).toBe(1);
            if (reopened) {
                await screen.unmount();
                screen = await openSheet();
                expect(screen.findByTestId('supporter-choose')).toBeTruthy();
                expect(screen.findByTestId('supporter-check-again')).toBeFalsy();
                expect(screen.findByTestId('supporter-offer-footer')).toBeTruthy();
            }
            await act(async () => checkAgain());
            expect(homes.requestsFor('/v1/supporter/lookup')).toHaveLength(1);
            expect(writeCount()).toBe(1);
            expect(screen.findByTestId(checkAgainId)).toBeTruthy();

            provedCode = checkoutCode;
            lookupFacts = { ...facts, kind: 'github_sponsor' };
            await act(async () => checkAgain());
            expect(writeCount()).toBe(2);
            expect(screen.findByTestId(checkAgainId)).toBeTruthy();
            expect(screen.findByTestId('supporter-thanks')).toBeFalsy();
            expect(close).not.toHaveBeenCalled();

            lookupFacts = facts;
            await act(async () => checkAgain());
            expect(getAccountPlanEntry().data?.supporter.number).toBe(42);
            expect(writeCount()).toBe(3);
            expect(homes.requestsFor('/v1/supporter/lookup').map(request => request.input)).toEqual([
                { code: checkoutCode }, { code: checkoutCode }, { code: checkoutCode },
            ]);
            expect(homes.requestsFor('/v1/billing/refresh')).toHaveLength(0);
            expect(Boolean(screen.findByTestId('supporter-thanks') || close.mock.calls.length)).toBe(true);
            expect(screen.findByTestId(checkAgainId)).toBeFalsy();
            expect(opened).toHaveLength(1);
        } finally {
            await screen.unmount();
        }
        close.mockClear();
        const repeat = await renderScreen(<ModalChromeHost>{setChrome => (
            <OfferSheet setChrome={setChrome} offer={offer} scope={captureActiveServerAccountScopeLifetime()} initialInterval="once" onClose={close}
                allowCodePaste={false} prefilledCode={null} />
        )}</ModalChromeHost>);
        try {
            const checkout = repeat.root.find(node => node.props.testID === 'supporter-checkout-cta' && typeof node.props.onPress === 'function');
            await act(async () => checkout.props.onPress());
            await vi.waitFor(() => expect(opened).toHaveLength(2));
            expect(close).toHaveBeenCalledOnce();
            expect(homes.requestsFor('/v1/supporter/lookup')).toHaveLength(3);
            expect(repeat.findByTestId('supporter-check-again')).toBeFalsy();
            expect(repeat.findByTestId('supporter-thanks')).toBeFalsy();
        } finally {
            await repeat.unmount();
        }
    });

    it.each([
        { existing: false },
        { existing: true },
    ])('thanks the person once this checkout is paid, and turns the ring on only for a first support (existing=$existing)', async ({ existing }) => {
        const supporter = { active: true, since: 1000, number: 123, recurringSince: null };
        const { checkouts, serverId } = await openCheckoutFixture(offer, existing ? supporter : undefined);
        const onClose = vi.fn();
        const screen = await renderScreen(
            <ModalChromeHost>{(setChrome) => <OfferSheet setChrome={setChrome} onClose={onClose} offer={offer} scope={captureActiveServerAccountScopeLifetime()} allowCodePaste={false} prefilledCode={null} />}</ModalChromeHost>,
        );
        const cta = screen.root.find((node) => node.props.testID === 'supporter-checkout-cta' && node.props.title !== undefined);
        await act(async () => cta.props.onPress());
        await vi.waitFor(() => expect(checkouts).toHaveLength(1));
        // The checkout is still open in the browser: nothing has been bought yet.
        expect(onClose).not.toHaveBeenCalled();
        expect(homes.requestsFor('/v1/account/supporter/ring')).toHaveLength(0);

        // A Supporter fact arrives while this checkout is still open.
        homes.answer(serverId, '/v1/account/plan', { body: {
            plan: null,
            limits: { sessionRetentionDays: 60, subagentRetentionDays: 7, toolOutputRetentionDays: null, pinnedSessions: 10, artifactStorageBytes: null },
            usage: { pinnedSessions: 0, artifactStorageBytes: null },
            supporter,
            supporterRing: false,
            offers: { baseLimits: null, graceDays: 0, plans: [], teams: null, supporter: offer, portalUrl: null, billingReference: 'account' },
        } });
        await act(async () => refreshAccountPlan());
        expect(screen.root.findAllByProps({ testID: 'supporter-thanks' })).toHaveLength(0);
        expect(onClose).not.toHaveBeenCalled();
        expect(homes.requestsFor('/v1/account/supporter/ring')).toHaveLength(0);
        homes.answer(serverId, 'POST /v1/billing/refresh', { select: input => ({
            body: {
                ok: true,
                checkoutReceipt: input && typeof input === 'object' && 'checkoutId' in input
                    && input.checkoutId === '9e6d11a5-a9e1-4f2c-8d55-300a20f21746'
                    ? { status: 'settled' } : { status: 'pending' },
            },
        }) });
        const checkAgain = screen.root.find((node) => node.props.testID === 'supporter-check-again' && typeof node.props.action === 'function');
        await act(async () => checkAgain.props.action());
        const showsPassHere = () => screen.root.findAllByProps({ testID: 'supporter-thanks' }).length > 0;
        await vi.waitFor(() => expect(showsPassHere()).toBe(true));
        if (existing) expect(homes.requestsFor('/v1/account/supporter/ring')).toHaveLength(0);
        else await vi.waitFor(() => expect(homes.requestsFor('/v1/account/supporter/ring')).toHaveLength(1));
        await screen.unmount();
    });

    it('turns the locked App icon offer to the thank-you step when the Home records the payment', async () => {
        let supporter: Supporter = inactiveSupporter;
        const { checkouts, serverId } = await openCheckoutFixture(offer, () => supporter);
        homes.answer(serverId, 'POST /v1/billing/refresh', { select: () => ({
            body: { ok: true, checkoutReceipt: { status: supporter.active ? 'settled' : 'pending' } },
        }) });
        const features = createRootLayoutFeaturesResponse({ features: { plans: { enabled: true }, supporter: { enabled: true } } });
        homes.answer(serverId, '/v1/features', { body: features });
        homes.answer(serverId, '/v1/features/authenticated', { body: features });
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
        const desktop = createDesktopSecureStorageBoundary();
        const previousDesktop = Object.getOwnPropertyDescriptor(globalThis, '__TAURI_INTERNALS__');
        Object.defineProperty(globalThis, '__TAURI_INTERNALS__', { configurable: true, value: {
            invoke: async (command: string, args?: Readonly<Record<string, unknown>>) =>
                command === 'desktop_get_app_icon' ? 'default' : desktop.invoke(command, args),
        } });
        const screen = await renderScreen(<><AppIconScreen host={resolveAppIconHost()!} /><ModalProvider /></>);
        try {
            await vi.waitFor(() => expect(screen.findByTestId('settings-app-icon:gold')).toBeTruthy());
            await screen.pressByTestIdAsync('settings-app-icon:gold');
            await vi.waitFor(() => expect(screen.findByTestId('supporter-checkout-cta')).toBeTruthy());
            await screen.pressByTestIdAsync('supporter-checkout-cta');
            await vi.waitFor(() => expect(screen.findByTestId('supporter-check-again')).toBeTruthy());
            expect(checkouts).toHaveLength(1);

            supporter = { active: true, since: 1000, number: 123, recurringSince: null };
            await act(async () => invalidateAccountPlan(serverId));
            await vi.waitFor(() => expect(screen.findByTestId('supporter-thanks')).toBeTruthy());
            expect(homes.requestsFor('/v1/billing/refresh').map(request => request.input)).toEqual([
                { checkoutId: '9e6d11a5-a9e1-4f2c-8d55-300a20f21746' },
            ]);
        } finally {
            await act(async () => Modal.hideAll());
            await screen.unmount();
            if (previousDesktop) Object.defineProperty(globalThis, '__TAURI_INTERNALS__', previousDesktop);
            else Reflect.deleteProperty(globalThis, '__TAURI_INTERNALS__');
        }
    });

    it.each([
        { accountSwitch: false, outcome: 'enables the ring for the purchasing Account' },
        { accountSwitch: true, outcome: 'leaves a replacement Account’s ring alone' },
    ])('$outcome when the numbered pass arrives after Done dismisses the confirmed purchase', async ({ accountSwitch }) => {
        let supporter: Supporter = inactiveSupporter;
        const { checkouts, serverId } = await openCheckoutFixture(offer, () => supporter);
        homes.answer(serverId, 'PUT /v1/account/supporter/ring', {
            body: { visible: true, hasPublishedPublicProfile: true },
        });
        const onClose = vi.fn();
        const scope = captureActiveServerAccountScopeLifetime();
        const screen = await renderScreen(<ModalChromeHost>{setChrome => (
            <OfferSheet setChrome={setChrome} offer={offer} scope={scope} onClose={onClose}
                allowCodePaste={false} prefilledCode={null} />
        )}</ModalChromeHost>);
        try {
            const pay = screen.root.find(node => node.props.testID === 'supporter-checkout-cta' && node.props.title !== undefined);
            await act(async () => pay.props.onPress());
            await vi.waitFor(() => expect(screen.findByTestId('supporter-check-again')).toBeTruthy());
            expect(checkouts).toHaveLength(1);
            homes.answer(serverId, 'POST /v1/billing/refresh', { select: input => ({
                body: {
                    ok: true,
                    checkoutReceipt: input && typeof input === 'object' && 'checkoutId' in input
                        && input.checkoutId === '9e6d11a5-a9e1-4f2c-8d55-300a20f21746'
                        ? { status: 'settled' } : { status: 'pending' },
                },
            }) });
            const checkAgain = screen.root.find(node => node.props.testID === 'supporter-check-again' && typeof node.props.action === 'function');
            await act(async () => checkAgain.props.action());
            expect(getAccountPlanEntry().data?.supporter.number).toBeNull();
            expect(screen.findByTestId('supporter-thanks')).toBeFalsy();
            await screen.pressByTestIdAsync('supporter-pending-done');
            expect(onClose).toHaveBeenCalledOnce();
        } finally {
            await screen.unmount();
        }
        expect(homes.requestsFor('/v1/account/supporter/ring')).toHaveLength(0);

        if (accountSwitch) {
            const originalPlan = getAccountPlanEntry().data;
            if (!originalPlan) throw new Error('Expected the purchasing Account Plan');
            const replacementAccountId = 'replacement-supporter';
            const replacementServerId = await homes.addHome({
                name: 'Other Supporter Home', serverUrl: 'https://other.example.test',
                accountId: replacementAccountId, accountEncryptionMode: 'plain', currentAccount: true, active: true,
            });
            const replacement = await activateStorageAccountScope({ accountId: replacementAccountId, serverId: replacementServerId });
            try {
                homes.answer(replacementServerId, '/v1/account/plan', { body: {
                    ...originalPlan, supporter: { active: true, since: 2000, number: 456, recurringSince: null },
                } });
                await refreshAccountPlan();
                expect(getAccountPlanEntry().data?.supporter.number).toBe(456);
                expect(homes.requestsFor('/v1/account/supporter/ring')).toHaveLength(0);
            } finally {
                replacement.dispose();
            }
            return;
        }

        supporter = { active: true, since: 1000, number: 123, recurringSince: null };
        invalidateAccountPlan(serverId);
        await waitForHomeGovernance(() => expect(homes.requestsFor('/v1/account/supporter/ring')).toEqual([
            expect.objectContaining({ serverId, method: 'PUT', input: { visible: true, includePublicProfile: true } }),
        ]));
        expect(getAccountPlanEntry().data?.supporter.number).toBe(123);

        const planReads = homes.requestsFor('/v1/account/plan').length;
        invalidateAccountPlan(serverId);
        expect(homes.requestsFor('/v1/account/plan')).toHaveLength(planReads);
        expect(homes.requestsFor('/v1/account/supporter/ring')).toHaveLength(1);
    });

    it('chooses amounts without a request, refuses one below the minimum, and opens checkout bound to the Account', async () => {
        const { checkouts } = await openCheckoutFixture(offer);
        const screen = await renderScreen(
            <ModalChromeHost>{(setChrome) => <OfferSheet setChrome={setChrome} onClose={() => {}} offer={offer} scope={captureActiveServerAccountScopeLifetime()} allowCodePaste={false} prefilledCode={null} />}</ModalChromeHost>,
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
        // The button names the minimum where the press would be.
        expect(cta().props.title).toBe(t('planSurface.minimumAmount', { amount: '$3' }));

        await pressTile('1000');
        expect(cta().props.disabled).toBeFalsy();
        expect(checkouts).toEqual([]);

        await act(async () => {
            cta().props.onPress();
            await vi.waitFor(() => expect(opened).toEqual(['https://buy.example.test/account-checkout']));
        });
        expect(checkouts).toEqual([expect.objectContaining({ product: 'supporter:monthly', amountCents: 1000 })]);
    });

    it('shows a signed Account checkout refusal without opening the configured detached link', async () => {
        const offered = { ...offer, accountCheckoutAvailable: { monthly: true, once: true } };
        const { serverId } = await openCheckoutFixture(offered);
        homes.answer(serverId, 'POST /v1/billing/checkout', { status: 503, body: { error: 'provider_unavailable' } });
        const accountOffer = getAccountPlanEntry().data?.offers?.supporter;
        expect(accountOffer?.checkoutUrls?.once).toBe(offer.checkoutUrls.once);
        if (!accountOffer) throw new Error('Missing signed Supporter offer');
        const screen = await renderScreen(<ModalChromeHost>{setChrome => (
            <OfferSheet setChrome={setChrome} offer={accountOffer} scope={captureActiveServerAccountScopeLifetime()} initialInterval="once" onClose={() => {}}
                allowCodePaste={false} prefilledCode={null} />
        )}</ModalChromeHost>);
        try {
            const checkout = screen.root.find(node => node.props.testID === 'supporter-checkout-cta' && typeof node.props.onPress === 'function');
            await act(async () => checkout.props.onPress());
            const errorText = () => screen.root.findAll(node => node.props.testID === 'supporter-offer-error'
                && node.props.children === t('planSurface.checkoutUnavailable'));
            await vi.waitFor(() => expect(opened.length > 0 || errorText().length > 0).toBe(true));
            expect(homes.requestsFor('/v1/billing/checkout')).toHaveLength(1);
            expect(opened).toEqual([]);
            expect(errorText().length).toBeGreaterThan(0);
            expect(screen.findByTestId('supporter-check-again')).toBeFalsy();
        } finally {
            await screen.unmount();
        }
    });

    it.each(['checkout', 'receipt'] as const)('announces a %s failure while keeping the Offer open', async (failure) => {
        const accountOffer = { ...offer, checkoutUrls: undefined, accountCheckoutAvailable: { monthly: true, once: true } };
        const { serverId, checkouts } = await openCheckoutFixture(accountOffer);
        const planRead = createDeferred<void>();
        if (failure === 'checkout') {
            homes.answer(serverId, 'POST /v1/billing/checkout', { status: 409, body: { error: 'store_subscription_active' } });
        } else {
            homes.answer(serverId, 'POST /v1/billing/refresh', { status: 502, body: { error: 'provider_unavailable' } });
        }
        const screen = await renderScreen(<ModalChromeHost>{setChrome => (
            <OfferSheet setChrome={setChrome} offer={accountOffer} scope={captureActiveServerAccountScopeLifetime()} onClose={() => {}}
                allowCodePaste={false} prefilledCode={null} />
        )}</ModalChromeHost>);
        try {
            const checkout = screen.root.find(node => node.props.testID === 'supporter-checkout-cta' && typeof node.props.onPress === 'function');
            await act(async () => checkout.props.onPress());
            if (failure === 'receipt') {
                await vi.waitFor(() => expect(opened).toEqual(['https://buy.example.test/account-checkout']));
                expect(checkouts).toEqual([expect.objectContaining({ product: 'supporter:monthly' })]);
                const checkAgain = screen.root.find(node => node.props.testID === 'supporter-check-again' && typeof node.props.action === 'function');
                // The failure is said at once, also while the plan itself is slow to answer.
                homes.answer(serverId, '/v1/account/plan', { select: async () => { await planRead.promise; return { status: 503, body: {} }; } });
                await act(async () => { void checkAgain.props.action(); });
            }
            const alert = await vi.waitFor(() => {
                const host = screen.findHostByTestId('supporter-offer-error');
                expect(host).toBeTruthy();
                return host!;
            });
            expect(screen.findHostByTestId(failure === 'checkout' ? 'supporter-choose' : 'supporter-pending')).toBeTruthy();
            expect(alert.props).toMatchObject({ accessibilityRole: 'alert', accessibilityLiveRegion: 'polite' });
        } finally {
            planRead.resolve();
            await screen.unmount();
        }
    });

    it('opens the Account checkout for an available one-time offer without a public link', async () => {
        const accountOffer = { ...offer, checkoutUrls: undefined, accountCheckoutAvailable: { monthly: false, once: true } };
        const { checkouts } = await openCheckoutFixture(accountOffer);
        const screen = await renderScreen(
            <ModalChromeHost>{(setChrome) => <OfferSheet setChrome={setChrome} onClose={() => {}} offer={accountOffer} scope={captureActiveServerAccountScopeLifetime()} allowCodePaste={false} prefilledCode={null} />}</ModalChromeHost>,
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

    it.each(['ios', 'android'] as const)('shows pending prices and retries a failed price load in the open Supporter sheet on %s', async (os) => {
        Platform.OS = os;
        const accountOffer = { ...offer, storeOfferingId: 'supporter' };
        const { checkouts } = await openCheckoutFixture(accountOffer);
        const tier = {
            identifier: 'supporter-cad-5', packageType: 'CUSTOM',
            product: { identifier: 'supporter-5', currencyCode: 'CAD', price: 5, priceString: 'CA$5.00' },
        };
        const pending = createDeferred<void>();
        storeSdk.getOfferings.mockImplementationOnce(async () => {
            await pending.promise;
            throw new Error('Store unavailable');
        }).mockResolvedValueOnce({
            current: null,
            all: { supporter: { identifier: 'supporter', availablePackages: [tier] } },
        });
        const screen = await renderScreen(<ModalProvider />);
        try {
            await act(async () => showSupporterOfferSheet({ offer: accountOffer }));
            const retry = () => screen.root.findAll(node => node.props.title === t('planSurface.retry')
                && typeof node.props.onPress === 'function')[0];
            expect(screen.findByTestId('supporter-store-prices-loading')).toBeTruthy();
            expect(retry()).toBeUndefined();
            await act(async () => pending.resolve());
            await vi.waitFor(() => expect(retry()).toBeDefined());
            expect(screen.findByTestId('supporter-store-prices-loading')).toBeFalsy();
            expect(screen.getTextContent()).toContain(t('planSurface.storePricesUnavailable'));
            await act(async () => retry().props.onPress());
            await vi.waitFor(() => expect(screen.root.findAll(node => node.props.title ===
                t('planSurface.payOnce', { amount: 'CA$5.00' }) && typeof node.props.onPress === 'function')).not.toHaveLength(0));
            expect(retry()).toBeUndefined();
            expect(checkouts).toEqual([]);
        } finally {
            await act(async () => Modal.hideAll());
            await screen.unmount();
        }
    });

    it.each([false, true])('sends the selected one-time tier to the iOS store (already supporting: %s)', async (joined) => {
        Platform.OS = 'ios';
        const accountOffer = { ...offer, storeOfferingId: 'supporter' };
        const { checkouts } = await openCheckoutFixture(accountOffer, joined
            ? { active: true, since: 1000, number: 42, recurringSince: null }
            : inactiveSupporter);
        const close = vi.fn();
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
            <ModalChromeHost>{(setChrome) => <OfferSheet setChrome={setChrome} onClose={close} offer={accountOffer} loadStorePackages={() => loadSupporterStorePackages(accountOffer, 'acct-1')} scope={captureActiveServerAccountScopeLifetime()} allowCodePaste={false} prefilledCode={null} />}</ModalChromeHost>,
        );
        const selectedTier = () => screen.root.find((node) =>
            node.props.title === t('planSurface.payOnce', { amount: '$25.00' }) && typeof node.props.onPress === 'function');
        await vi.waitFor(() => expect(selectedTier()).toBeTruthy());
        expect(storeSdk.purchasePackage).not.toHaveBeenCalled();
        await act(async () => selectedTier().props.onPress());
        await vi.waitFor(() => expect(storeSdk.purchasePackage).toHaveBeenCalledExactlyOnceWith(packages[1]));
        expect(checkouts).toEqual([]);
        expect(opened).toEqual([]);
        if (joined) {
            // Paid and already numbered: thanked again in place, with nothing left to check.
            await vi.waitFor(() => expect(screen.findByTestId('supporter-thanks')).toBeTruthy());
            expect(close).not.toHaveBeenCalled();
            expect(screen.findByTestId('supporter-check-again')).toBeFalsy();
        }
        await screen.unmount();
    });

    it('sells the self-hosted pack under the code persisted before the iOS store opens, then settles it through the same code', async () => {
        Platform.OS = 'ios';
        const storeOffer = { ...offer, storeOfferingId: 'supporter_once' };
        const { serverId, checkouts } = await openCheckoutFixture(storeOffer, undefined, 'supporter_code');
        const cloudId = await homes.addHome({ name: 'Lookup', serverUrl: 'https://api.happier.dev', accountId: null, active: false });
        const facts = { number: 42, kind: 'supporter_once', grantedAt: 1000, recurringActive: false, revokedAt: null } as const;
        let currentCode: string | null = null;
        let localFacts: typeof facts | null = null;
        let purchasedAs: string | null = null;
        const pending = { number: null, kind: null, grantedAt: null, recurringActive: false, revokedAt: null };
        homes.answer(serverId, 'GET /v1/account/supporter', { select: () => ({ body: {
            record: currentCode ? { ...pending, ...localFacts, code: currentCode } : null,
        } }) });
        homes.answer(serverId, 'PUT /v1/account/supporter', { select: (input) => {
            const put = input as { code: string; facts?: typeof facts };
            if (currentCode && currentCode !== put.code) return { status: 409, body: { error: 'supporter_record_conflict' } };
            currentCode = put.code;
            localFacts = put.facts ?? null;
            return { body: { record: { ...pending, ...localFacts, code: currentCode } } };
        } });
        homes.answer(cloudId, 'POST /v1/supporter/lookup', { select: (input) => ({
            body: purchasedAs && (input as { code: string }).code === purchasedAs ? facts : { error: 'not_found' },
            status: purchasedAs && (input as { code: string }).code === purchasedAs ? 200 : 404,
        }) });
        let storeIdentity: string | null = null;
        storeSdk.configure.mockImplementation(({ appUserID }) => { storeIdentity = appUserID; });
        storeSdk.logIn.mockImplementation(async (id) => { storeIdentity = id; return {}; });
        const product = { identifier: 'supporter-once-10', currencyCode: 'USD', price: 10,
            priceString: '$10.00', title: 'Supporter', description: 'One payment' };
        const storePackage = { identifier: 'once-10', packageType: 'CUSTOM', product };
        storeSdk.getOfferings.mockResolvedValue({ current: null, all: {
            supporter_once: { identifier: 'supporter_once', availablePackages: [storePackage] },
        } });
        storeSdk.purchasePackage.mockImplementation(async () => {
            purchasedAs = storeIdentity;
            expect(currentCode).toEqual(purchasedAs);
            return { customerInfo: { originalAppUserId: purchasedAs, activeSubscriptions: [], managementURL: null,
                requestDate: '2026-12-10T00:00:00.000Z', entitlements: { all: {} } } };
        });

        expect(homes.requestsFor('/v1/account/supporter')).toHaveLength(0);
        expect(homes.requestsFor('/v1/supporter/lookup')).toHaveLength(0);
        const screen = await renderScreen(
            <ModalChromeHost>{(setChrome) => <OfferSheet setChrome={setChrome} onClose={() => {}} offer={storeOffer} loadStorePackages={() => loadSupporterStorePackages(storeOffer, 'acct-1')} scope={captureActiveServerAccountScopeLifetime()} allowCodePaste={false} prefilledCode={null} />}</ModalChromeHost>,
        );
        try {
            const selectedTier = () => screen.root.find((node) =>
                node.props.title === t('planSurface.payOnce', { amount: '$10.00' }) && typeof node.props.onPress === 'function');
            await vi.waitFor(() => expect(selectedTier()).toBeTruthy());
            await act(async () => selectedTier().props.onPress());
            await vi.waitFor(() => expect(localFacts).toEqual(facts));
            expect(SupporterCodeV1Schema.safeParse(purchasedAs).success).toBe(true);
            expect(homes.requestsFor('/v1/account/supporter').filter((request) => request.method === 'PUT')).toHaveLength(2);
            expect(homes.requestsFor('/v1/supporter/lookup')).toHaveLength(1);
            expect(homes.requestsFor('/v1/supporter/lookup')[0]?.token).toBeNull();
            expect(homes.requestsFor('/v1/billing/refresh')).toHaveLength(0);
            expect(checkouts).toEqual([]);
            expect(opened).toEqual([]);
        } finally {
            await screen.unmount();
        }
    });

    it.each(['web', 'android', 'ios'] as const)('shows purchase fine print and opens its legal links on %s', async (os) => {
        Platform.OS = os;
        const screen = await renderScreen(<ModalChromeHost>{(setChrome) => <OfferSheet setChrome={setChrome} onClose={() => {}} offer={offer} scope={captureActiveServerAccountScopeLifetime()} allowCodePaste={false} prefilledCode={null} />}</ModalChromeHost>);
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
            expect(screen.getTextContent()).toContain(t('planSurface.billingLine', { by: 'Polar' }));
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
                scope={captureActiveServerAccountScopeLifetime()} allowCodePaste prefilledCode={null} />}</ModalChromeHost>,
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
            <ModalChromeHost>{(setChrome) => <OfferSheet setChrome={setChrome} onClose={() => {}} offer={offer} scope={captureActiveServerAccountScopeLifetime()} allowCodePaste={false} prefilledCode={null} />}</ModalChromeHost>,
        );
        await act(async () => refreshAccountPlan());

        expect(requests).toContain('/v1/account/plan');
        expect(getAccountPlanEntry().data?.supporter.active).toBe(true);
        expect(opened).toEqual([]);
        expect(requests).not.toContain('/v1/account/supporter/ring');
        expect(screen.root.findAllByProps({ testID: 'supporter-thanks' })).toHaveLength(0);
    });

});
