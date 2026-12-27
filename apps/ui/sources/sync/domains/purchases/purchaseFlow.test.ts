import { Platform } from 'react-native';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HAPPIER_CLOUD_ORIGIN as HAPPIER_CLOUD_SERVER_URL } from '@happier-dev/cli-common/happierCloud';
import type { PlanDefinitionV1 } from '@happier-dev/protocol/plans/accountPlanV1';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';
import { resetRuntimeFetch, setRuntimeFetch } from '@/sync/http/client';
import { getAccountPlanEntry, refreshAccountPlan, resetAccountPlanResourceForTests } from '@/sync/domains/plans/accountPlanResource';

import { activateStorageAccountScope } from '@/dev/testkit/runtime/storageRuntime';
import { supporterCodeApplyError } from '@/components/plans/offer/supporterCodeApplyCopy';
import { t } from '@/text';

import { applySupporterCode, buildCheckoutUrl, checkPurchaseAgain, claimGithubSponsorship, openBillingManage, openPlanCheckout, openSupporterCheckout, readNativePlanPrice, redeemAppleReferralReward, resolvePurchaseRef } from './purchaseFlow';

const browserOpen = vi.hoisted(() => vi.fn(async (_url: string) => true));
const storeSdk = vi.hoisted(() => ({
    LOG_LEVEL: { DEBUG: 'DEBUG' }, setLogHandler: vi.fn(), configure: vi.fn(),
    getOfferings: vi.fn(async () => ({ current: null, all: {} })),
    getProducts: vi.fn(),
    purchaseSubscriptionOption: vi.fn(),
    logIn: vi.fn(),
}));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-purchases', () => ({ default: storeSdk, LOG_LEVEL: storeSdk.LOG_LEVEL }));
vi.mock('@/config', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/config')>();
    return { ...actual, config: { ...actual.config, revenueCatAppleKey: 'apple-test-key', revenueCatGoogleKey: 'google-test-key' } };
});
vi.mock('@/utils/url/openExternalUrl', () => ({ openExternalUrl: browserOpen }));

type Call = Readonly<{ method: string; url: string; body: string | null }>;

const CODE = '0123456789abcdef0123456789abcdef';
const facts = { number: 42, kind: 'supporter_once', grantedAt: 1, recurringActive: false, revokedAt: null };
// An older lookup may include the Contributor marker. A Supporter transfer carries only financial facts.
const legacyLookup = { ...facts, contributor: true };
const planBody = {
    plan: null,
    limits: { sessionRetentionDays: null, subagentRetentionDays: null, toolOutputRetentionDays: null, pinnedSessions: null, artifactStorageBytes: null },
    usage: { pinnedSessions: 0, artifactStorageBytes: null },
    supporter: { active: true, since: 1, number: 42, recurringSince: null },
    supporterRing: false,
};

describe('purchaseFlow', () => {
    let calls: Call[] = [];
    let supporterRecord: unknown = null;
    let billingReference: 'account' | 'supporter_code' | undefined;
    let plans: PlanDefinitionV1[];
    /** The Account plan read's HTTP status: a Home that fails the read answers 503. */
    let planStatus: number;
    let checkout: () => Response;
    let portal: () => Response;
    let referral: () => Response | Promise<Response>;
    let storeSupporter: () => Response;
    let lookupFacts: object;

    beforeEach(() => {
        resetAccountPlanResourceForTests();
        calls = [];
        browserOpen.mockClear();
        supporterRecord = null;
        billingReference = undefined;
        plans = [];
        planStatus = 200;
        checkout = () => Response.json({ url: 'https://polar.sh/checkout/session-1' });
        referral = () => Response.json({ kind: 'none' });
        storeSupporter = () => Response.json({ ok: true });
        lookupFacts = legacyLookup;
        portal = () => Response.json({ error: 'billing_customer_missing' }, { status: 404 });
        setRuntimeFetch(async (input, init) => {
            const url = String(input);
            const method = String(init?.method ?? 'GET').toUpperCase();
            if (/\/v1\/(account|billing|supporter)\//.test(url)) {
                calls.push({ method, url, body: typeof init?.body === 'string' ? init.body : null });
            }
            if (url.endsWith('/v1/account/supporter') && method === 'GET') {
                return new Response(JSON.stringify({ record: supporterRecord }), { status: 200 });
            }
            if (url.endsWith('/v1/account/supporter') && method === 'PUT') return storeSupporter();
            if (url.endsWith('/v1/supporter/lookup')) return Response.json(lookupFacts);
            if (url.endsWith('/v1/billing/refresh')) return new Response(JSON.stringify({ ok: true }), { status: 200 });
            if (url.endsWith('/v1/billing/checkout')) return checkout();
            if (url.endsWith('/v1/billing/referral-offer')) return referral();
            if (url.endsWith('/v1/billing/portal')) return portal();
            if (url.endsWith('/v1/supporter/github/start')) return Response.json({ url: 'https://github.com/login/oauth/authorize?state=x' });
            if (url.endsWith('/v1/account/plan')) {
                if (planStatus !== 200) return Response.json({ error: 'unavailable' }, { status: planStatus });
                return new Response(JSON.stringify({
                    ...planBody,
                    offers: { baseLimits: null, graceDays: 0, plans, teams: null, supporter: null, portalUrl: null, billingReference },
                }), { status: 200 });
            }
            // Reachability probes and anything else the transport asks for.
            return new Response('{}', { status: 200 });
        });
    });

    afterEach(() => {
        resetRuntimeFetch();
    });

    it('binds a Cloud purchase to the Account and a self-hosted one to a supporter code it stores first', async () => {
        await upsertAndActivateServer({ serverUrl: HAPPIER_CLOUD_SERVER_URL });
        expect(await resolvePurchaseRef({ accountId: 'acct-1' })).toBe('acct-1');
        expect(calls).toEqual([]);

        await upsertAndActivateServer({ serverUrl: 'http://self.example.test' });
        const ref = await resolvePurchaseRef({ accountId: 'acct-1' });
        expect(ref).toMatch(/^[0-9a-f]{32}$/);
        const put = calls.find((call) => call.method === 'PUT');
        expect(put?.url).toBe('http://self.example.test/v1/account/supporter');
        expect(JSON.parse(put?.body ?? '{}')).toEqual({ code: ref });
    });

    it('reuses an existing self-hosted code instead of minting another', async () => {
        await upsertAndActivateServer({ serverUrl: 'http://self.example.test' });
        supporterRecord = { code: CODE, number: null, kind: null, grantedAt: null, recurringActive: false, revokedAt: null };
        expect(await resolvePurchaseRef({ accountId: 'acct-1' })).toBe(CODE);
        expect(calls.filter((call) => call.method === 'PUT')).toEqual([]);
    });

    it('binds checkout and refresh to the account on a preview billing server', async () => {
        await upsertAndActivateServer({ serverUrl: 'https://billing-preview.example.test' });
        billingReference = 'account';
        await refreshAccountPlan();
        calls = [];

        await expect(resolvePurchaseRef({ accountId: 'acct-preview' })).resolves.toBe('acct-preview');
        await checkPurchaseAgain();
        expect(calls.map(({ method, url }) => `${method} ${url}`)).toEqual([
            'POST https://billing-preview.example.test/v1/billing/refresh',
            'GET https://billing-preview.example.test/v1/account/plan',
        ]);
    });

    it('opens the Apple reward link only for the Account that requested it', async () => {
        const originalPlatform = Platform.OS;
        Platform.OS = 'ios';
        const first = await activateStorageAccountScope({ serverId: 'billing-home', accountId: 'acct-1' });
        let second: Awaited<ReturnType<typeof activateStorageAccountScope>> | null = null;
        const offer = () => Response.json({ kind: 'apple_offer_code', appId: '123456789', code: 'FIXTURECODE' });
        try {
            await expect(redeemAppleReferralReward('acct-1')).resolves.toBe('unavailable');
            expect(browserOpen).not.toHaveBeenCalled();
            referral = offer;
            await expect(redeemAppleReferralReward('acct-1')).resolves.toBe('opened');
            expect(browserOpen).toHaveBeenCalledWith('https://apps.apple.com/redeem?ctx=offercodes&id=123456789&code=FIXTURECODE');
            expect(calls.at(-1)?.body).toBe(JSON.stringify({ purpose: 'reward', store: 'app_store' }));

            let resolveOffer: (response: Response) => void = () => {};
            referral = () => new Promise(resolve => { resolveOffer = resolve; });
            const previousCount = calls.length;
            const pending = redeemAppleReferralReward('acct-1');
            await vi.waitFor(() => expect(calls.length).toBeGreaterThan(previousCount));
            first.dispose();
            second = await activateStorageAccountScope({ serverId: 'billing-home', accountId: 'acct-2' });
            resolveOffer(offer());
            await expect(pending).resolves.toBe('unavailable');
            expect(browserOpen).toHaveBeenCalledTimes(1);
        } finally {
            Platform.OS = originalPlatform;
            first.dispose();
            second?.dispose();
        }
    });

    it('buys the configured Play referral option when the Apple product ID differs', async () => {
        const originalPlatform = Platform.OS;
        Platform.OS = 'android';
        const scope = await activateStorageAccountScope({ serverId: 'billing-home', accountId: 'acct-1' });
        const option = { id: 'monthly:friend', productId: 'plus', isBasePlan: false };
        const plan = {
            id: 'plus', name: 'Plus', limits: planBody.limits,
            prices: [{ interval: 'month' as const, amountMinor: 599, currency: 'usd', storeOfferingId: 'plus',
                storeProductIds: { appStore: 'dev.happier.app.plus.monthly', playStore: 'plus:monthly' } }],
        };
        plans = [plan];
        billingReference = 'account';
        referral = () => Response.json({ kind: 'play_offer', productId: 'plus:monthly', basePlanId: 'monthly', offerId: 'friend' });
        storeSdk.getProducts.mockResolvedValue([{ subscriptionOptions: [option] }]);
        storeSdk.purchaseSubscriptionOption.mockResolvedValue({ customerInfo: {
            activeSubscriptions: ['plus:monthly'], managementURL: null, entitlements: { all: {} },
            originalAppUserId: 'acct-1', requestDate: '2026-01-01T00:00:00Z',
        } });
        try {
            await refreshAccountPlan();
            const configuredPlan = getAccountPlanEntry().data?.offers?.plans[0];
            if (!configuredPlan) throw new Error('Missing account plan offers');
            await expect(openPlanCheckout({ plan: configuredPlan, interval: 'month', accountId: 'acct-1' })).resolves.toEqual({ storePurchaseCompleted: true });
            expect(storeSdk.purchaseSubscriptionOption).toHaveBeenCalledExactlyOnceWith(option);
            const previousReferralRequests = calls.filter(call => call.url.endsWith('/v1/billing/referral-offer')).length;
            plans = [{ ...plan, full: true }];
            await expect(openPlanCheckout({ plan: configuredPlan, interval: 'month', accountId: 'acct-1' })).resolves.toBe('plan_capacity_reached');
            expect(calls.filter(call => call.url.endsWith('/v1/billing/referral-offer'))).toHaveLength(previousReferralRequests);
            expect(storeSdk.purchaseSubscriptionOption).toHaveBeenCalledTimes(1);

            // Availability must come from this press's own successful read: a failed read over earlier
            // available data, or a plan the Home no longer offers, never reaches the store.
            plans = [plan];
            await refreshAccountPlan();
            planStatus = 503;
            await expect(openPlanCheckout({ plan: configuredPlan, interval: 'month', accountId: 'acct-1' })).resolves.toBe('unavailable');
            planStatus = 200;
            plans = [];
            await expect(openPlanCheckout({ plan: configuredPlan, interval: 'month', accountId: 'acct-1' })).resolves.toBe('unavailable');
            expect(calls.filter(call => call.url.endsWith('/v1/billing/referral-offer'))).toHaveLength(previousReferralRequests);
            expect(storeSdk.purchaseSubscriptionOption).toHaveBeenCalledTimes(1);
        } finally {
            scope.dispose();
            Platform.OS = originalPlatform;
        }
    });

    it('uses the Play product from the refreshed Home offer when it changes after the plan was displayed', async () => {
        const originalPlatform = Platform.OS;
        Platform.OS = 'android';
        const scope = await activateStorageAccountScope({ serverId: 'billing-home', accountId: 'acct-1' });
        const plan = {
            id: 'plus', name: 'Plus', limits: planBody.limits,
            prices: [{ interval: 'month' as const, amountMinor: 599, currency: 'usd',
                storeOfferingId: 'old-offering', storeProductIds: { appStore: 'dev.happier.app.plus.monthly', playStore: 'old:monthly' } }],
        };
        billingReference = 'account';
        plans = [plan];
        const option = { id: 'monthly:friend', productId: 'new', isBasePlan: false };
        storeSdk.getProducts.mockResolvedValue([{ subscriptionOptions: [option] }]);
        storeSdk.purchaseSubscriptionOption.mockClear().mockResolvedValue({ customerInfo: {
            activeSubscriptions: ['new:monthly'], managementURL: null, entitlements: { all: {} },
            originalAppUserId: 'acct-1', requestDate: '2026-01-01T00:00:00Z',
        } });
        try {
            await refreshAccountPlan();
            const displayed = getAccountPlanEntry().data?.offers?.plans[0];
            if (!displayed) throw new Error('Missing Account plan offers');
            plans = [{ ...plan, prices: [{ ...plan.prices[0], storeOfferingId: 'new-offering',
                storeProductIds: { appStore: 'dev.happier.app.plus.monthly', playStore: 'new:monthly' } }] }];
            referral = () => Response.json({ kind: 'play_offer', productId: 'new:monthly', basePlanId: 'monthly', offerId: 'friend' });

            await expect(openPlanCheckout({ plan: displayed, interval: 'month', accountId: 'acct-1' }))
                .resolves.toEqual({ storePurchaseCompleted: true });
            expect(storeSdk.purchaseSubscriptionOption).toHaveBeenCalledExactlyOnceWith(option);
        } finally {
            scope.dispose();
            Platform.OS = originalPlatform;
        }
    });

    it('quotes the recovered Plan’s current Play product when the native price is retried', async () => {
        const originalPlatform = Platform.OS;
        Platform.OS = 'android';
        const scope = await activateStorageAccountScope({ serverId: 'billing-home', accountId: 'acct-1' });
        try {
            const account = captureActiveServerAccountScopeLifetime();
            if (!account) throw new Error('Missing Account lifetime');
            const quote = () => readNativePlanPrice('plus', 'month', account, new AbortController().signal);
            const plan = {
                id: 'plus', name: 'Plus', limits: planBody.limits,
                prices: [{ interval: 'month' as const, amountMinor: 599, currency: 'usd',
                    storeProductIds: { appStore: 'dev.happier.app.plus.monthly', playStore: 'old:monthly' } }],
            };
            billingReference = 'account';
            plans = [plan];
            await refreshAccountPlan();
            expect(getAccountPlanEntry().status).toBe('ready');

            planStatus = 503;
            await refreshAccountPlan();
            expect(getAccountPlanEntry().status).toBe('error');
            storeSdk.getProducts.mockClear();
            await expect(quote()).resolves.toBeNull();
            expect(storeSdk.getProducts).not.toHaveBeenCalled();

            planStatus = 200;
            plans = [{ ...plan, prices: [{ ...plan.prices[0], storeProductIds: { ...plan.prices[0].storeProductIds, playStore: 'new:monthly' } }] }];
            storeSdk.getProducts.mockResolvedValueOnce([{ identifier: 'new:monthly', priceString: 'CHF 7.00' }]);
            await expect(quote()).resolves.toBe('CHF 7.00');
            expect(storeSdk.getProducts).toHaveBeenCalledExactlyOnceWith(['new']);
        } finally {
            scope.dispose();
            Platform.OS = originalPlatform;
        }
    });

    it('keeps the existing web subscription refusal on iOS without opening the portal', async () => {
        const platform = Platform.OS;
        Platform.OS = 'ios';
        const scope = await activateStorageAccountScope({ serverId: 'billing-home', accountId: 'acct-1' });
        const plan = {
            id: 'plus', name: 'Plus', limits: planBody.limits,
            prices: [{ interval: 'month' as const, amountMinor: 699, currency: 'usd', storeOfferingId: 'plus-monthly' }],
        };
        plans = [plan];
        billingReference = 'account';
        referral = () => Response.json({ error: 'polar_subscription_active' }, { status: 409 });
        portal = () => Response.json({ url: 'https://polar.sh/happier/portal/existing-account' });
        storeSdk.configure.mockClear();
        try {
            await refreshAccountPlan();
            await expect(openPlanCheckout({ plan, interval: 'month', accountId: 'acct-1' })).resolves.toBe('polar_subscription_active');
            expect(browserOpen).not.toHaveBeenCalled();
            expect(calls.some(({ url }) => url.endsWith('/v1/billing/portal'))).toBe(false);
            expect(storeSdk.configure).not.toHaveBeenCalled();

            await expect(openBillingManage(null, { accountId: 'acct-1', source: 'polar' })).resolves.toBe('failed');
            expect(browserOpen).not.toHaveBeenCalled();
            expect(calls.some(({ url }) => url.endsWith('/v1/billing/portal'))).toBe(false);
        } finally {
            scope.dispose();
            Platform.OS = platform;
        }
    });

    it('never opens a checkout or the signed-in portal for an Account the person switched away from while the server answered', async () => {
        const first = await activateStorageAccountScope({ serverId: 'billing-home', accountId: 'acct-1' });
        billingReference = 'account';
        await refreshAccountPlan();
        const plan = {
            id: 'plus', name: 'Plus',
            limits: { sessionRetentionDays: 365, subagentRetentionDays: 30, toolOutputRetentionDays: null, pinnedSessions: 500, artifactStorageBytes: null },
            prices: [{ interval: 'month' as const, amountMinor: 699, currency: 'usd', checkoutUrl: 'https://buy.polar.sh/plus' }],
        };
        // The server's answer is held until the person has moved to another Account.
        let answer: (response: Response) => void = () => {};
        checkout = () => new Promise<Response>((resolve) => { answer = resolve; }) as unknown as Response;
        portal = () => new Promise<Response>((resolve) => { answer = resolve; }) as unknown as Response;
        let second: Awaited<ReturnType<typeof activateStorageAccountScope>> | null = null;
        try {
            const pendingCheckout = openPlanCheckout({ plan, interval: 'month', accountId: 'acct-1' });
            await vi.waitFor(() => expect(calls.some((call) => call.url.endsWith('/v1/billing/checkout'))).toBe(true));
            first.dispose();
            second = await activateStorageAccountScope({ serverId: 'billing-home', accountId: 'acct-2' });
            answer(Response.json({ url: 'https://polar.sh/checkout/acct-1-session' }));
            await expect(pendingCheckout).resolves.toBe('unavailable');

            const pendingPortal = openBillingManage('https://polar.sh/happier/portal');
            await vi.waitFor(() => expect(calls.some((call) => call.url.endsWith('/v1/billing/portal'))).toBe(true));
            second.dispose();
            second = await activateStorageAccountScope({ serverId: 'billing-home', accountId: 'acct-1' });
            answer(Response.json({ url: 'https://polar.sh/happier/portal/acct-2-session' }));
            await expect(pendingPortal).resolves.toBe('failed');

            // Neither the old Account's checkout nor its portal, nor a fallback link, opened.
            expect(browserOpen).not.toHaveBeenCalled();
        } finally {
            first.dispose();
            second?.dispose();
        }
    });

    it('builds the checkout link with the reference and amount as query parameters', () => {
        const url = new URL(buildCheckoutUrl({ checkoutUrl: 'https://buy.example.test/l/plus?x=1', ref: 'acct-1', amountMinor: 500 }));
        expect(url.origin + url.pathname).toBe('https://buy.example.test/l/plus');
        expect(url.searchParams.get('x')).toBe('1');
        expect(url.searchParams.get('reference_id')).toBe('acct-1');
        expect(url.searchParams.get('amount')).toBe('500');
    });

    it('checks again through the provider on Cloud and through the Cloud lookup on a self-hosted server', async () => {
        await upsertAndActivateServer({ serverUrl: HAPPIER_CLOUD_SERVER_URL });
        await checkPurchaseAgain();
        expect(calls.map((call) => `${call.method} ${new URL(call.url).pathname}`)).toEqual(['POST /v1/billing/refresh', 'GET /v1/account/plan']);

        calls = [];
        await upsertAndActivateServer({ serverUrl: 'http://self.example.test' });
        supporterRecord = { code: CODE, number: null, kind: null, grantedAt: null, recurringActive: false, revokedAt: null };
        await checkPurchaseAgain();
        const lookup = calls.find((call) => call.url.endsWith('/v1/supporter/lookup'));
        expect(lookup?.url).toBe(`${HAPPIER_CLOUD_SERVER_URL}/v1/supporter/lookup`);
        expect(lookup?.url).not.toContain(CODE);
        expect(JSON.parse(lookup?.body ?? '{}')).toEqual({ code: CODE });
        const stored = calls.find((call) => call.method === 'PUT');
        expect(JSON.parse(stored?.body ?? '{}')).toEqual({ code: CODE, facts });
    });

    it('refuses a malformed pasted code without a request', async () => {
        await upsertAndActivateServer({ serverUrl: 'http://self.example.test' });
        expect(await applySupporterCode('not-a-code')).toBe('invalid');
        expect(calls).toEqual([]);
        expect(await applySupporterCode(CODE.toUpperCase())).toBe('applied');
    });

    it('keeps the code of a payment this Home has not heard of yet when another code is pasted', async () => {
        await upsertAndActivateServer({ serverUrl: 'http://self.example.test' });
        const own = 'cd34'.repeat(8);
        supporterRecord = { code: own, number: null, kind: null, grantedAt: null, recurringActive: false, revokedAt: null };
        const stored = () => calls.filter((call) => call.method === 'PUT').map((call) => JSON.parse(call.body ?? '{}'));
        expect(await applySupporterCode(CODE)).toBe('conflict');
        expect(stored()).toEqual([{ code: own, facts }]);
    });

    it.each([
        ['supporter_record_conflict', 'planSurface.codeConflict'],
        ['supporter_code_in_use', 'planSurface.codeInUse'],
    ] as const)('explains the Home refusal %s as its own cause', async (error, copyKey) => {
        await upsertAndActivateServer({ serverUrl: 'http://self.example.test' });
        storeSupporter = () => Response.json({ error }, { status: 409 });
        const result = await applySupporterCode(CODE);
        expect(supporterCodeApplyError(`supporter_code_${result}`)).toBe(t(copyKey));
    });

    it('refuses a refunded code as its own cause and leaves the Account without it', async () => {
        await upsertAndActivateServer({ serverUrl: 'http://self.example.test' });
        lookupFacts = { ...facts, revokedAt: 2 };
        const result = await applySupporterCode(CODE);
        expect(supporterCodeApplyError(`supporter_code_${result}`)).toBe(t('planSurface.codeRevoked'));
        expect(calls.filter((call) => call.method === 'PUT')).toEqual([]);
    });

    it('asks the server for a signed-in portal first, and opens the public email-code portal where it has none', async () => {
        await upsertAndActivateServer({ serverUrl: HAPPIER_CLOUD_SERVER_URL });
        const portalUrl = 'https://polar.sh/happier/portal';

        await expect(openBillingManage(portalUrl)).resolves.toBe('opened');
        expect(calls.map((call) => `${call.method} ${new URL(call.url).pathname}`)).toEqual(['POST /v1/billing/portal']);
        expect(browserOpen).toHaveBeenCalledExactlyOnceWith(portalUrl);

        portal = () => Response.json({ url: 'https://polar.sh/happier/portal/session-1' });
        browserOpen.mockClear();
        await expect(openBillingManage(portalUrl)).resolves.toBe('opened');
        expect(browserOpen).toHaveBeenCalledExactlyOnceWith('https://polar.sh/happier/portal/session-1');
    });

    it('uses the server to open Cloud plan checkout and preserves a store subscription refusal', async () => {
        await upsertAndActivateServer({ serverUrl: HAPPIER_CLOUD_SERVER_URL });
        const plan = {
            id: 'plus', name: 'Plus',
            limits: { sessionRetentionDays: 365, subagentRetentionDays: 30, toolOutputRetentionDays: null, pinnedSessions: 500, artifactStorageBytes: null },
            prices: [{ interval: 'month' as const, amountMinor: 699, currency: 'usd', checkoutUrl: 'https://buy.polar.sh/plus' }],
        };
        const offer = {
            suggestedMonthlyMinor: 500, minimumMinor: 300, currency: 'usd', presets: { monthly: [500], once: [1000] },
            checkoutUrls: { monthly: 'https://buy.polar.sh/supporter-monthly', once: null },
        };
        const checkoutBodies = () => calls.filter((call) => call.url.endsWith('/v1/billing/checkout')).map((call) => JSON.parse(call.body ?? '{}'));

        await expect(openPlanCheckout({ plan, interval: 'month', accountId: 'acct-1' })).resolves.toBe('opened');
        await expect(openSupporterCheckout({ offer, interval: 'monthly', accountId: 'acct-1', amountMinor: 500 })).resolves.toBe('opened');
        expect(browserOpen.mock.calls.map(([url]) => url)).toEqual(['https://polar.sh/checkout/session-1', 'https://polar.sh/checkout/session-1']);
        const [planCheckout, supporterCheckout] = checkoutBodies();
        expect(planCheckout).toEqual({ product: 'plan:plus:month', returnUrl: expect.stringMatching(/\/settings\/plan$/) });
        expect(supporterCheckout).toEqual({ product: 'supporter:monthly', amountCents: 500, returnUrl: planCheckout.returnUrl });

        checkout = () => Response.json({ error: 'store_subscription_active', store: 'play_store' }, { status: 409 });
        browserOpen.mockClear();
        await expect(openPlanCheckout({ plan, interval: 'month', accountId: 'acct-1' })).resolves.toEqual({ error: 'store_subscription_active' });
        expect(browserOpen).not.toHaveBeenCalled();

        checkout = () => Response.json({ error: 'polar_subscription_active' }, { status: 409 });
        await expect(openPlanCheckout({ plan, interval: 'month', accountId: 'acct-1' })).resolves.toEqual({ error: 'polar_subscription_active' });
        expect(browserOpen).not.toHaveBeenCalled();

        checkout = () => Response.json({ error: 'plan_capacity_reached' }, { status: 409 });
        await expect(openPlanCheckout({ plan, interval: 'month', accountId: 'acct-1' })).resolves.toEqual({ error: 'plan_capacity_reached' });
        checkout = () => Response.json({ error: 'provider_unavailable' }, { status: 503 });
        await expect(openPlanCheckout({ plan, interval: 'month', accountId: 'acct-1' })).resolves.toEqual({ error: 'provider_unavailable' });
        expect(browserOpen).not.toHaveBeenCalled();
    });

    it('refuses a first yearly checkout on desktop before contacting Billing', async () => {
        Platform.OS = 'web';
        vi.stubGlobal('__TAURI_INTERNALS__', { invoke: async () => {} });
        try {
            await upsertAndActivateServer({ serverUrl: HAPPIER_CLOUD_SERVER_URL });
            const plan = {
                id: 'plus', name: 'Plus',
                limits: { sessionRetentionDays: 365, subagentRetentionDays: 30, toolOutputRetentionDays: null, pinnedSessions: 500, artifactStorageBytes: null },
                prices: [{ interval: 'year' as const, amountMinor: 6900, currency: 'usd', checkoutUrl: 'https://buy.polar.sh/plus-year' }],
            };
            await expect(openPlanCheckout({ plan, interval: 'year', accountId: 'acct-1' })).resolves.toBe('unavailable');
            expect(calls.filter(call => call.url.endsWith('/v1/billing/checkout'))).toEqual([]);
            expect(browserOpen).not.toHaveBeenCalled();
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('keeps the static checkout link on a self-hosted server, which makes no checkouts of its own', async () => {
        await upsertAndActivateServer({ serverUrl: 'http://self.example.test' });
        const offer = {
            suggestedMonthlyMinor: 500, minimumMinor: 300, currency: 'usd', presets: { monthly: [500], once: [1000] },
            checkoutUrls: { monthly: null, once: 'https://buy.polar.sh/supporter-once' },
        };
        await expect(openSupporterCheckout({ offer, interval: 'once', accountId: 'acct-1', amountMinor: 1000 })).resolves.toBe('opened');
        expect(calls.filter((call) => call.url.endsWith('/v1/billing/checkout'))).toEqual([]);
        expect(new URL(browserOpen.mock.calls[0]![0]).pathname).toBe('/supporter-once');
    });

    it('asks GitHub to send the supporter back to the app once they approve', async () => {
        const binding = await activateStorageAccountScope({ serverId: 'github-home', accountId: 'acct-1' });
        try {
            await expect(claimGithubSponsorship('acct-1')).resolves.toBe(true);
            const start = calls.find((call) => call.url.endsWith('/v1/supporter/github/start'));
            expect(JSON.parse(start?.body ?? '{}')).toEqual(expect.objectContaining({ returnUrl: expect.stringMatching(/\/settings\/plan$/) }));
        } finally {
            binding.dispose();
        }
    });

    it('sends a store subscriber on the web to the store that sold the subscription', async () => {
        const polarPortal = 'https://polar.sh/happier/portal';
        await expect(openBillingManage(polarPortal, { accountId: 'acct-1', source: 'app_store' })).resolves.toBe('opened');
        await expect(openBillingManage(polarPortal, { accountId: 'acct-1', source: 'play' })).resolves.toBe('opened');
        expect(browserOpen.mock.calls.map(([url]) => url)).toEqual([
            'https://apps.apple.com/account/subscriptions',
            'https://play.google.com/store/account/subscriptions',
        ]);
        expect(calls).toEqual([]);
    });
});
