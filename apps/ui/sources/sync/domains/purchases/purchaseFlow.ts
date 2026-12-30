import { normalizePlanBillingSource, readPlanStoreProductId, type BillingCheckoutReceiptV1, type NativeReferralOfferV1,
    resolveAccountPlanStandingV1, SupporterGitHubCompletionV1Schema, type AccountPlanResponseV1, type PlanDefinitionV1, type PlanPriceV1, type SupporterOfferV1 } from '@happier-dev/protocol/plans/accountPlanV1';
import { isSupporterPurchaseKind, SupporterCodeV1Schema, type SupporterCodeStatusV1 } from '@happier-dev/protocol/plans/supporterV1';
import { HAPPIER_CLOUD_ORIGIN, isHappierCloudServerUrl } from '@happier-dev/cli-common/happierCloud';
import { Platform } from 'react-native';

import {
    fetchAccountSupporter,
    PlanSurfaceRequestError,
    postBillingCheckout,
    postBillingPortal,
    postBillingRefresh,
    postNativeReferralOffer,
    postSupporterLookup,
    putAccountSupporter,
} from '@/sync/api/account/apiAccountPlan';
import { getAccountPlanEntry, loadAccountPlan, readCurrentAccountPlan, refreshAccountPlan, type AccountPlanEntry } from '@/sync/domains/plans/accountPlanResource';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { openExternalUrl } from '@/utils/url/openExternalUrl';
import { resolveAppUrlScheme } from '@/utils/url/appScheme';
import { isDesktopHost } from '@/utils/platform/desktopHost';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { HAPPIER_APP_LINK_ORIGIN } from '@/constants/downloadUrls';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { captureActiveServerAccountScopeCurrentness, captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { getManagementURL, purchaseProduct, readNativePurchaseStore, readNativeStoreBillingReference, readPlanStorePrice, readSupporterStorePackages, restorePurchases as restoreNativePurchases, supportsNativeStorePurchases } from '@/sync/engine/purchases/syncPurchases';
import { serverFetch, type ServerFetch } from '@/sync/http/client';
import * as z from 'zod/mini';

import type { StorePriceChanged } from './types';

/**
 * Web and desktop purchases for plans and the Supporter pack (plan 03, F1, F4, F6).
 *
 * A purchase is bound by `reference_id`: the Account on servers running billing, a random supporter
 * code elsewhere (stored on that server before the checkout opens, so a payment is never
 * unbound). The code is a bearer: it travels only in request bodies and the checkout link the
 * person opens, never in a Happier URL or an Action result.
 *
 * The native store uses the same reference as its Home's hosted checkout.
 */

export type CheckoutOpenResult = 'opened' | 'unavailable' | 'failed' | 'store_subscription_active' | 'polar_subscription_active' | 'plan_capacity_reached' | 'store_price_changed' | 'payment_failed' | 'plan_change_unconfirmed' | 'plan_ending' | 'plan_changed';
type PurchaseOpenResult =
    | CheckoutOpenResult
    | StorePriceChanged
    | Readonly<{ checkoutId: string }>
    | Readonly<{ storePurchaseCompleted: true }>
    | Readonly<{ storeRedemptionPending: true }>
    | Readonly<{ error: string }>;
export type SupporterCodeApplyResult = 'applied' | 'invalid' | 'not_found' | 'revoked' | 'conflict' | 'in_use' | 'failed';

type PurchaseTransport = Readonly<{ request: ServerFetch; signal?: AbortSignal }>;

/** Expo web also hosts the desktop shell. */
export function supportsHostedCheckout(): boolean {
    return Platform.OS === 'web';
}

/**
 * Whether this app may show what a plan or a seat costs on the web: only where it is bought there (hosted checkout).
 * Native apps name plans, seats and limits without those prices; every surface that draws one asks here.
 */
export function showsHostedPrices(): boolean {
    return supportsHostedCheckout();
}

/** New yearly subscriptions use the browser return that the billing Home accepts. */
export function supportsHostedYearlyPlanCheckout(): boolean {
    return supportsHostedCheckout() && !isDesktopHost();
}

export function supportsStoreCheckout(): boolean {
    return getNativeStoreBillingReference() !== null;
}

function getNativeStoreBillingReference() {
    return supportsNativeStorePurchases() ? readNativeStoreBillingReference(getAccountPlanEntry().data) : null;
}

async function openAppleReferralCode(offer: Extract<NativeReferralOfferV1, { kind: 'apple_offer_code' }>): Promise<CheckoutOpenResult> {
    const url = new URL('https://apps.apple.com/redeem');
    url.searchParams.set('ctx', 'offercodes');
    url.searchParams.set('id', offer.appId);
    url.searchParams.set('code', offer.code);
    return await openExternalUrl(url.href) ? 'opened' : 'failed';
}

export async function redeemAppleReferralReward(accountId: string): Promise<CheckoutOpenResult> {
    if (Platform.OS !== 'ios') return 'unavailable';
    const scope = storeScope(accountId);
    if (!scope) return 'unavailable';
    try {
        const offer = await postNativeReferralOffer({ purpose: 'reward', store: 'app_store' });
        if (!scope.shouldContinue() || offer.kind !== 'apple_offer_code') return 'unavailable';
        return await openAppleReferralCode(offer);
    } catch {
        return 'failed';
    }
}

function storeScope(accountId: string) {
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime || lifetime.scope.accountId !== accountId) return null;
    return { billingReference: 'account' as const, appUserId: accountId, shouldContinue: lifetime.isCurrent };
}

async function resolveSupporterStoreScope(accountId: string) {
    const billingReference = getNativeStoreBillingReference();
    const scope = billingReference ? storeScope(accountId) : null;
    if (!scope || billingReference === 'account') return scope;
    const code = await findOrCreateSupporterCode(scope.shouldContinue);
    return scope.shouldContinue() && code ? { ...scope, billingReference: 'supporter_code' as const, appUserId: code } : null;
}

type StoreScope = NonNullable<Awaited<ReturnType<typeof resolveSupporterStoreScope>>>;

async function openStoreCheckout(params: Parameters<typeof purchaseProduct>[0] & StoreScope): Promise<PurchaseOpenResult> {
    const result = await purchaseProduct(params);
    if (!result.success) return result.priceChanged ?? 'failed';
    if (params.shouldContinue?.() !== false) {
        fireAndForget(settlePurchaseReference(params), { tag: 'refreshStorePurchase' });
    }
    return { storePurchaseCompleted: true };
}

export function usesAccountBilling(data: AccountPlanEntry['data'] = getAccountPlanEntry().data): boolean {
    const reference = data?.offers?.billingReference;
    return reference === undefined ? isHappierCloudServerUrl(getActiveServerSnapshot().serverUrl) : reference === 'account';
}

/** Where a supporter code can be applied: a Home that doesn't bill the Account itself, in the web or desktop app. */
export function canApplySupporterCode(data?: AccountPlanEntry['data']): boolean {
    return supportsHostedCheckout() && !usesAccountBilling(data);
}

function mintSupporterCode(): string {
    return Array.from(getRandomBytes(16), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** The reference a purchase carries; on a self-hosted server this stores a fresh code first. */
export async function resolvePurchaseRef(params: Readonly<{ accountId: string }>): Promise<string> {
    if (usesAccountBilling()) return params.accountId;
    const code = await findOrCreateSupporterCode(captureActiveServerAccountScopeCurrentness().isCurrent);
    if (!code) throw new Error('Purchase Account changed');
    return code;
}

async function findOrCreateSupporterCode(shouldContinue: () => boolean): Promise<string | null> {
    const existing = await fetchAccountSupporter();
    if (!shouldContinue()) return null;
    if (existing.record) return existing.record.code;
    const code = mintSupporterCode();
    await putAccountSupporter({ code });
    return shouldContinue() ? code : null;
}

export function buildCheckoutUrl(params: Readonly<{ checkoutUrl: string; ref: string; amountMinor?: number }>): string {
    const url = new URL(params.checkoutUrl);
    url.searchParams.set('reference_id', params.ref);
    if (params.amountMinor !== undefined) url.searchParams.set('amount', String(params.amountMinor));
    return url.toString();
}

/**
 * Where a checkout or an account link sends the person back once they finish: Plans & Supporter in
 * this app. The browser app comes back to its own origin; the desktop and phone apps to their scheme.
 */
export function resolvePlanReturnUrl(): string {
    if (Platform.OS === 'web' && !isDesktopHost() && typeof window !== 'undefined' && window.location?.origin) {
        return `${window.location.origin}${SETTINGS_ROUTES.plan}`;
    }
    return `${resolveAppUrlScheme()}:/${SETTINGS_ROUTES.plan}`;
}

/**
 * Opens the hosted checkout in the system browser. Nothing is paid until the person finishes there.
 * Where this server bills the account (Happier Cloud) it makes the checkout itself. The caller
 * supplies a static link only for offers that can be sold without account billing admission.
 */
async function openCheckout(params: Readonly<{
    checkoutUrl: string | null | undefined;
    product: string;
    returnUrl?: string;
    requiresReceipt?: true;
    /** Pay-what-you-like amount for the Supporter pack; omitted for a fixed-price plan. */
    amountMinor?: number;
}>, transport?: PurchaseTransport): Promise<PurchaseOpenResult> {
    // The checkout belongs to the Account the person pressed it under; if they switch while the
    // server answers, nothing opens for the Account they left.
    const currentness = captureActiveServerAccountScopeCurrentness();
    if (usesAccountBilling()) {
        const made = await postBillingCheckout({
            product: params.product,
            ...(params.amountMinor !== undefined ? { amountCents: params.amountMinor } : {}),
            returnUrl: params.returnUrl ?? resolvePlanReturnUrl(),
        }, transport?.request, transport?.signal).catch(() => null);
        if (transport?.signal?.aborted || !currentness.isCurrent()) return 'unavailable';
        if (!made) return 'unavailable';
        if ('error' in made) return made;
        if (params.requiresReceipt && !made.checkoutId) return 'unavailable';
        if (!await openExternalUrl(made.url).catch(() => false)) return 'failed';
        return made.checkoutId ? { checkoutId: made.checkoutId } : 'opened';
    }
    if (!params.checkoutUrl) return 'unavailable';
    try {
        const ref = await findOrCreateSupporterCode(currentness.isCurrent);
        if (!ref || transport?.signal?.aborted || !currentness.isCurrent()) return 'unavailable';
        const opened = await openExternalUrl(buildCheckoutUrl({ checkoutUrl: params.checkoutUrl, ref, amountMinor: params.amountMinor }));
        return opened ? 'opened' : 'failed';
    } catch {
        return 'failed';
    }
}

/**
 * Whether this app may sell this plan price here: a hosted checkout on web and desktop, the store on the phone apps
 * when the Home lists a store product for it (App Store 3.1.1(a)). A priced press is shown only where this holds.
 */
export function canPurchasePlanHere(plan: PlanDefinitionV1, interval: PlanPriceV1['interval']): boolean {
    const price = plan.prices.find((candidate) => candidate.interval === interval);
    if (interval === 'year') return Boolean(price) && supportsHostedYearlyPlanCheckout();
    if (supportsHostedCheckout()) return true;
    const store = readNativePurchaseStore();
    return store !== null && getNativeStoreBillingReference() === 'account' && Boolean(price && (readPlanStoreProductId(price, store) || price.storeOfferingId));
}

type PersonalSubscription = NonNullable<AccountPlanResponseV1['personalSubscriptions']>[number];
type PersonalStorePlan = Pick<PersonalSubscription, 'id' | 'endsAt'> & { source: 'app_store' | 'play' };

function readPersonalStorePlans(data: AccountPlanResponseV1): readonly PersonalStorePlan[] {
    if (data.personalSubscriptions) {
        return data.personalSubscriptions.filter((plan): plan is PersonalSubscription & PersonalStorePlan =>
            plan.source === 'app_store' || plan.source === 'play');
    }
    // Older Homes publish the Store contract only when it supplies the effective Plan.
    const { plan } = data;
    const source = normalizePlanBillingSource(plan?.source ?? null);
    return plan?.via === 'account' && (source === 'app_store' || source === 'play')
        && resolveAccountPlanStandingV1(plan).state === 'current' && !plan.overdue
        ? [{ id: plan.id, source, endsAt: plan.endsAt }]
        : [];
}

function readNativeStorePlanSource(): PersonalStorePlan['source'] | null {
    const store = readNativePurchaseStore();
    return store === 'play_store' ? 'play' : store;
}

export function readNativeStorePlans(data: AccountPlanResponseV1 | null): readonly PersonalStorePlan[] {
    const source = readNativeStorePlanSource();
    return data && source ? readPersonalStorePlans(data).filter(plan => plan.source === source) : [];
}

/** Quote the requested period from the current signed Plan projection. */
export async function readNativePlanPrice(planId: string, interval: PlanPriceV1['interval'], scope: ServerAccountScopeLifetime, signal: AbortSignal): Promise<string | null> {
    const store = readNativePurchaseStore();
    const shouldContinue = () => !signal.aborted && scope.isCurrent();
    if (!store || !shouldContinue()) return null;

    let entry = getAccountPlanEntry();
    if (entry.status !== 'ready') {
        await loadAccountPlan();
        if (!shouldContinue()) return null;
        entry = getAccountPlanEntry();
    }
    const plan = entry.status === 'ready' ? entry.data?.offers?.plans.find(candidate => candidate.id === planId) : undefined;
    const price = plan?.prices.find(candidate => candidate.interval === interval);
    if (!price || plan?.full) return null;
    return readPlanStorePrice({ appUserId: scope.scope.accountId, shouldContinue }, {
        offeringId: price.storeOfferingId, productId: readPlanStoreProductId(price, store),
    });
}

export async function openPlanCheckout(params: Readonly<{
    plan: PlanDefinitionV1;
    interval: PlanPriceV1['interval'];
    accountId: string;
    expectedStorePrice?: string;
}>, transport?: PurchaseTransport): Promise<PurchaseOpenResult> {
    const { expectedStorePrice } = params;
    if (supportsHostedCheckout()) {
        if (expectedStorePrice !== undefined) return 'unavailable';
        const price = params.plan.prices.find((candidate) => candidate.interval === params.interval);
        if (params.interval === 'year' && (!price || !supportsHostedYearlyPlanCheckout())) return 'unavailable';
        return openCheckout({
            checkoutUrl: price?.checkoutUrl,
            product: `plan:${params.plan.id}:${params.interval}`,
        }, transport);
    }
    const store = readNativePurchaseStore();
    if (!store || !supportsNativeStorePurchases()) return 'unavailable';
    const scope = storeScope(params.accountId);
    if (!scope) return 'unavailable';
    // The Home's fresh offer decides what the store can sell. The native store quotes its own price.
    const current = await readCurrentAccountPlan();
    if (!scope.shouldContinue() || readNativeStoreBillingReference(current) !== 'account') return 'unavailable';
    const offered = current?.offers?.plans.find((candidate) => candidate.id === params.plan.id);
    if (!offered) return 'unavailable';
    if (offered.full === true) return 'plan_capacity_reached';
    const price = offered.prices.find((candidate) => candidate.interval === params.interval);
    if (!price) return 'unavailable';
    const productId = readPlanStoreProductId(price, store);
    if (!productId && !price.storeOfferingId) return 'unavailable';
    if (params.interval === 'month') {
        try {
            const offer = await postNativeReferralOffer({ planId: params.plan.id, store });
            if (!scope.shouldContinue()) return 'unavailable';
            if ((offer.kind === 'apple_offer_code' || offer.kind === 'web_discount') && expectedStorePrice !== undefined) {
                const currentPrice = await readPlanStorePrice(scope, { productId, offeringId: price.storeOfferingId });
                if (!currentPrice || !scope.shouldContinue()) return 'unavailable';
                if (currentPrice !== expectedStorePrice) return { kind: 'store_price_changed', price: currentPrice };
            }
            if (offer.kind === 'apple_offer_code' && store === 'app_store') {
                const result = await openAppleReferralCode(offer);
                return result === 'opened' ? { storeRedemptionPending: true } : result;
            }
            if (offer.kind === 'play_offer' && store === 'play_store' && offer.productId === productId) {
                return openStoreCheckout({ ...scope, productId: offer.productId, expectedStorePrice,
                    playOffer: { basePlanId: offer.basePlanId, offerId: offer.offerId } });
            }
            if (offer.kind === 'web_discount' && store === 'app_store') {
                return openCheckout({ checkoutUrl: null,
                    product: `plan:${params.plan.id}:month`, returnUrl: new URL(SETTINGS_ROUTES.plan, HAPPIER_APP_LINK_ORIGIN).href }, transport);
            }
            if (offer.kind !== 'none') return 'failed';
        } catch (error) {
            if (error instanceof PlanSurfaceRequestError && error.status === 409 && error.code === 'polar_subscription_active') {
                return scope.shouldContinue() ? 'polar_subscription_active' : 'unavailable';
            }
            return 'failed';
        }
    }
    return openStoreCheckout({ ...scope, productId, offeringId: price.storeOfferingId, expectedStorePrice });
}

export async function openSupporterCheckout(params: Readonly<{
    offer: SupporterOfferV1;
    interval: 'monthly' | 'once';
    accountId: string;
    amountMinor?: number;
    storeProductId?: string;
}>, transport?: PurchaseTransport): Promise<PurchaseOpenResult> {
    if (!supportsHostedCheckout()) {
        const { storeOfferingId } = params.offer;
        if (!storeOfferingId || !params.storeProductId || params.interval !== 'once'
            || params.amountMinor !== undefined) return 'unavailable';
        const scope = await resolveSupporterStoreScope(params.accountId);
        return scope ? openStoreCheckout({ ...scope, offeringId: storeOfferingId, productId: params.storeProductId }) : 'unavailable';
    }
    if (params.storeProductId !== undefined) return 'unavailable';
    if (params.amountMinor !== undefined && params.amountMinor < params.offer.minimumMinor) return 'unavailable';
    return openCheckout({
        checkoutUrl: params.offer.checkoutUrls?.[params.interval],
        product: `supporter:${params.interval}`,
        amountMinor: params.amountMinor,
    }, transport);
}

/**
 * One-time Happier Voice packs come from the balance owner's configured offers. The server resolves the selected
 * minute size to its configured provider product. Browser and desktop use the web checkout.
 */
export function supportsHappierVoicePackCheckout(): boolean {
    return supportsHostedCheckout();
}

export function openHappierVoicePackCheckout(params: Readonly<{
    offerId: string;
    accountId: string;
}>, transport: PurchaseTransport): Promise<PurchaseOpenResult> {
    if (!supportsHappierVoicePackCheckout() || !usesAccountBilling()) return Promise.resolve('unavailable');
    return openCheckout({
        checkoutUrl: null,
        product: params.offerId,
        requiresReceipt: true,
        returnUrl: resolveHostedPlanReturnUrl(),
    }, transport);
}

function resolveHostedPlanReturnUrl(): string {
    const url = resolvePlanReturnUrl();
    return url.startsWith('http') ? url : `${HAPPIER_APP_LINK_ORIGIN}${SETTINGS_ROUTES.plan}`;
}

export function openBackupVaultCheckout(params: Readonly<{ offerId: string; accountId: string }>, transport?: PurchaseTransport): Promise<PurchaseOpenResult> {
    if (!supportsHostedCheckout() || !usesAccountBilling()) return Promise.resolve('unavailable');
    return openCheckout({
        checkoutUrl: null,
        product: params.offerId,
        returnUrl: resolveHostedPlanReturnUrl(),
    }, transport);
}

export async function loadSupporterStorePackages(offer: SupporterOfferV1, accountId: string) {
    if (!offer.storeOfferingId) return [];
    const scope = await resolveSupporterStoreScope(accountId);
    return scope ? readSupporterStorePackages(scope, offer.storeOfferingId) : [];
}

/**
 * A GitHub claim starts and finishes with the same proof: the session on a Home that runs billing, else this
 * Account's supporter code sent to Cloud. `null` when the Account scope changed or the request failed.
 */
async function postSupporterGitHub(
    accountId: string,
    route: '/v1/supporter/github/start' | '/v1/supporter/github/complete',
    body: Readonly<Record<string, unknown>>,
): Promise<Readonly<{ response: Response; current: () => boolean }> | null> {
    if (!supportsHostedCheckout()) return null;
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime || lifetime.scope.accountId !== accountId) return null;
    const current = lifetime.isCurrent;
    const hosted = usesAccountBilling();
    try {
        const code = hosted ? undefined : await resolvePurchaseRef({ accountId });
        if (!current()) return null;
        const response = await serverFetch(hosted ? route : `${HAPPIER_CLOUD_ORIGIN}${route}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ code, ...body }),
        }, { includeAuth: hosted });
        return current() ? { response, current } : null;
    } catch {
        return null;
    }
}

/** Cloud publishes no GitHub name for a claim that returns to another Home's own web address (`other_web`). */
export function canPublishGitHubLogin(): boolean {
    const returnUrl = resolvePlanReturnUrl();
    return !returnUrl.startsWith('http') || returnUrl.startsWith(`${HAPPIER_APP_LINK_ORIGIN}/`);
}

export async function openSupporterGitHubClaim(accountId: string, publishGitHubLogin = false): Promise<boolean> {
    // Where GitHub sends the person once they approve: this app, not happier.dev.
    const started = await postSupporterGitHub(accountId, '/v1/supporter/github/start', {
        returnUrl: resolvePlanReturnUrl(),
        ...(publishGitHubLogin ? { publishGitHubLogin: true } : {}),
    });
    if (!started?.response.ok) return false;
    try {
        const { url } = z.object({ url: z.url({ protocol: /^https$/, hostname: /^github\.com$/ }) }).parse(await started.response.json());
        return started.current() && await openExternalUrl(url);
    } catch {
        return false;
    }
}

/** GitHub sent the person back with `?github=<completion>`; only the proof that started the claim can apply it. */
export async function completeSupporterGitHubClaim(accountId: string, completion: string) {
    const completed = await postSupporterGitHub(accountId, '/v1/supporter/github/complete', { pending: completion });
    if (!completed?.response.ok) return 'failed';
    try {
        const { linked } = SupporterGitHubCompletionV1Schema.parse(await completed.response.json());
        return completed.current() ? linked : 'failed';
    } catch {
        return 'failed';
    }
}

export type BillingManageOpenResult = 'opened' | 'failed'
    /** The provider has no signed-in portal for this Account and the Home names no public one. */
    | 'customer_not_found';

function resolveBillingManageTarget(source: string | null): 'app_store' | 'play' | 'store' | 'polar' | null {
    const billingSource = normalizePlanBillingSource(source);
    if (billingSource === 'app_store' || billingSource === 'play') {
        if (supportsHostedCheckout()) return billingSource;
        if (getNativeStoreBillingReference() !== 'account') return null;
        return billingSource === readNativeStorePlanSource() ? 'store' : billingSource;
    }
    return supportsHostedCheckout() ? 'polar' : null;
}

export function readWebManageSubscriptions(data: AccountPlanResponseV1 | null): readonly PersonalSubscription[] {
    return supportsHostedCheckout() ? data?.personalSubscriptions ?? [] : [];
}

export function readAccountPlanManageSource(data: AccountPlanResponseV1, target?: string): PersonalSubscription['source'] | null {
    if (target === 'app_store' || target === 'play' || target === 'polar') return target;
    const { plan } = data;
    const source = normalizePlanBillingSource(plan?.source ?? null);
    if (plan?.via === 'account' && source === 'polar' && supportsHostedCheckout()) return source;
    const personalPlans = readPersonalStorePlans(data);
    const store = readNativeStorePlanSource();
    const preferred = personalPlans.find(plan => plan.source === (store ?? source)) ?? personalPlans[0];
    if (preferred && resolveBillingManageTarget(preferred.source)) return preferred.source;
    // Preserve the portal for an ended or overdue plan that still appears in the personal Plan record.
    if (plan?.via === 'account' && (source === 'app_store' || source === 'play') && resolveBillingManageTarget(source)) return source;
    return supportsHostedCheckout() && (data.backupVaultSubscription || readWebManageSubscriptions(data).some(plan => plan.source === 'polar'))
        ? 'polar' : null;
}

/** Opens the billing provider's portal: a signed-in session where the server issues one, else the public email-code portal. */
export async function openBillingManage(portalUrl: string | null, native?: { accountId: string; source: string | null }): Promise<BillingManageOpenResult> {
    const opened = (done: boolean) => done ? 'opened' as const : 'failed' as const;
    try {
        const target = resolveBillingManageTarget(native?.source ?? null);
        if (target === null) return 'failed';
        if (target === 'app_store' || target === 'play') {
            const url = target === 'app_store'
                ? 'https://apps.apple.com/account/subscriptions'
                : 'https://play.google.com/store/account/subscriptions';
            return opened(await openExternalUrl(url));
        }
        if (target === 'store') {
            const scope = native ? storeScope(native.accountId) : null;
            const url = scope ? await getManagementURL(scope) : null;
            return opened(Boolean(url && scope?.shouldContinue() && await openExternalUrl(url)));
        }
        // A signed-in portal session belongs to the Account that asked for it.
        const currentness = captureActiveServerAccountScopeCurrentness();
        const signedIn = await postBillingPortal().catch(() => null);
        if (!currentness.isCurrent()) return 'failed';
        const url = typeof signedIn === 'object' && signedIn ? signedIn.url : portalUrl;
        if (url) return opened(await openExternalUrl(url));
        return signedIn === 'customer_not_found' ? 'customer_not_found' : 'failed';
    } catch {
        return 'failed';
    }
}

export async function restoreStorePurchases(accountId: string, transport?: PurchaseTransport) {
    const scope = await resolveSupporterStoreScope(accountId);
    if (!scope || transport?.signal?.aborted) return null;
    const restored = await restoreNativePurchases(scope);
    if (!restored) return null;
    const { supporterCodeStatus } = await settlePurchaseReference(scope, transport);
    if (!scope.shouldContinue() || transport?.signal?.aborted) return null;
    if (scope.billingReference === 'supporter_code') {
        if (supporterCodeStatus === 'applied') return { restored: true as const };
        return { restored: false as const, supporterCodeStatus: supporterCodeStatus ?? 'pending' };
    }
    const { status, data } = getAccountPlanEntry();
    if (status !== 'ready' || !data) return { error: 'plans_unavailable' } as const;
    const entitlements = restored.entitlements.all;
    const planRestored = readNativeStorePlans(data).some(plan => entitlements[plan.id]?.isActive === true);
    const supporterRestored = data.supporter.active && data.supporter.number !== null
        && entitlements.supporter?.isActive === true;
    if (planRestored || supporterRestored) return { restored: true as const };
    if (restored.activeSubscriptions.length > 0 || Object.values(entitlements).some(entitlement => entitlement.isActive)) {
        return { error: 'plans_unavailable' } as const;
    }
    return { restored: false as const };
}

async function settleSupporterCodeFromCloud(shouldContinue: () => boolean, code: string, transport?: PurchaseTransport): Promise<SupporterCodeStatusV1 | undefined> {
    if (!shouldContinue()) return;
    const facts = await postSupporterLookup(HAPPIER_CLOUD_ORIGIN, code, transport?.signal);
    if (!shouldContinue()) return;
    if (!facts) return 'pending';
    await putAccountSupporter({ code, facts }, transport?.request, transport?.signal);
    if (!shouldContinue()) return;
    return supporterCodeStatusOf(facts);
}

/** What Cloud's facts say about a code: the one reading for Check again and for a pasted code. */
function supporterCodeStatusOf(facts: NonNullable<Awaited<ReturnType<typeof postSupporterLookup>>>): SupporterCodeStatusV1 {
    if (facts.revokedAt !== null) return 'revoked';
    // Gifts and GitHub claims can arrive on the same code. Only purchase facts confirm the Supporter offer.
    return facts.number !== null && isSupporterPurchaseKind(facts.kind) ? 'applied' : 'pending';
}

/**
 * An exact checkout asks the Home for that receipt. The page can use its published Plan or reload
 * it on explicit retry. Without a checkout ID, settle the Account or detached code and reread Plan.
 */
export async function checkPurchaseAgain(shouldContinue = captureActiveServerAccountScopeCurrentness().isCurrent, transport?: PurchaseTransport, checkoutId?: string) {
    return settlePurchaseReference({
        billingReference: usesAccountBilling() ? 'account' : 'supporter_code',
        shouldContinue,
    }, transport, checkoutId);
}

async function settlePurchaseReference({ billingReference, appUserId, shouldContinue }: Readonly<{
    billingReference: 'account' | 'supporter_code';
    appUserId?: string;
    shouldContinue: () => boolean;
}>, transport?: PurchaseTransport, checkoutId?: string): Promise<{
    checkoutReceipt?: BillingCheckoutReceiptV1;
    backupVaultCheckoutEnded?: true;
    supporterCodeStatus?: SupporterCodeStatusV1;
}> {
    if (!shouldContinue()) return {};
    try {
        if (billingReference === 'account') {
            const result = await postBillingRefresh(transport?.request, transport?.signal, checkoutId === undefined ? undefined : { checkoutId });
            return result?.checkoutReceipt ? {
                checkoutReceipt: result.checkoutReceipt,
                ...(result.backupVaultCheckoutEnded ? { backupVaultCheckoutEnded: result.backupVaultCheckoutEnded } : {}),
            } : {};
        }
        if (checkoutId !== undefined) return {};
        const code = appUserId ?? (await fetchAccountSupporter(transport?.signal, transport?.request)).record?.code;
        const supporterCodeStatus = code ? await settleSupporterCodeFromCloud(shouldContinue, code, transport) : undefined;
        return supporterCodeStatus ? { supporterCodeStatus } : {};
    } finally {
        if (checkoutId === undefined && shouldContinue()) await refreshAccountPlan();
    }
}

/** "Already a supporter? Paste your code" (web and desktop, self-hosted). */
export async function applySupporterCode(input: string): Promise<SupporterCodeApplyResult> {
    const parsed = SupporterCodeV1Schema.safeParse(input.trim().toLowerCase());
    if (!parsed.success) return 'invalid';
    const currentness = captureActiveServerAccountScopeCurrentness();
    try {
        const facts = await postSupporterLookup(HAPPIER_CLOUD_ORIGIN, parsed.data);
        if (!facts) return 'not_found';
        // A refunded purchase never joins the Account, so it can't block a later code.
        if (supporterCodeStatusOf(facts) === 'revoked') return 'revoked';
        // The Home lets this code replace one without a number, so a payment it has not heard of yet settles first.
        const own = (await fetchAccountSupporter()).record;
        if (own && own.number === null && own.code !== parsed.data) {
            const ownFacts = await postSupporterLookup(HAPPIER_CLOUD_ORIGIN, own.code);
            if (ownFacts && supporterCodeStatusOf(ownFacts) === 'applied') {
                if (!currentness.isCurrent()) return 'failed';
                await putAccountSupporter({ code: own.code, facts: ownFacts });
                if (currentness.isCurrent()) await refreshAccountPlan();
                return 'conflict';
            }
        }
        if (!currentness.isCurrent()) return 'failed';
        await putAccountSupporter({ code: parsed.data, facts });
    } catch (error) {
        if (error instanceof PlanSurfaceRequestError && error.code === 'supporter_record_conflict') return 'conflict';
        if (error instanceof PlanSurfaceRequestError && error.code === 'supporter_code_in_use') return 'in_use';
        return 'failed';
    }
    if (currentness.isCurrent()) await refreshAccountPlan();
    return 'applied';
}

export {
    checkPurchaseAgain as refreshBilling,
    openSupporterGitHubClaim as claimGithubSponsorship,
    restoreStorePurchases as restorePurchases,
};
