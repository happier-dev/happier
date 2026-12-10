import { readPlanStoreProductId, type NativeReferralOfferV1, type PlanDefinitionV1, type PlanPriceV1, type SupporterOfferV1 } from '@happier-dev/protocol/plans/accountPlanV1';
import { SupporterCodeV1Schema } from '@happier-dev/protocol/plans/supporterV1';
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
import { getAccountPlanEntry, readCurrentAccountPlan, refreshAccountPlan } from '@/sync/domains/plans/accountPlanResource';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { openExternalUrl } from '@/utils/url/openExternalUrl';
import { resolveAppUrlScheme } from '@/utils/url/appScheme';
import { isDesktopHost } from '@/utils/platform/desktopHost';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { HAPPIER_APP_LINK_ORIGIN } from '@/constants/downloadUrls';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { captureActiveServerAccountScopeCurrentness, captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { getManagementURL, hasNativeStoreOffers, purchaseProduct, readNativePurchaseStore, readSupporterStorePackages, restorePurchases as restoreNativePurchases, supportsNativeStorePurchases } from '@/sync/engine/purchases/syncPurchases';
import { serverFetch } from '@/sync/http/client';
import * as z from 'zod/mini';

/**
 * Web and desktop purchases for plans and the Supporter pack (plan 03, F1, F4, F6).
 *
 * A purchase is bound by `reference_id`: the Account on servers running billing, a random supporter
 * code elsewhere (stored on that server before the checkout opens, so a payment is never
 * unbound). The code is a bearer: it travels only in request bodies and the checkout link the
 * person opens, never in a Happier URL or an Action result.
 *
 * Native store operations use the account reference offered by the Home.
 */

export type CheckoutOpenResult = 'opened' | 'unavailable' | 'failed' | 'store_subscription_active' | 'polar_subscription_active' | 'plan_capacity_reached';
export type SupporterCodeApplyResult = 'applied' | 'invalid' | 'not_found' | 'conflict' | 'failed';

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

export function supportsStoreCheckout(): boolean {
    return supportsNativeStorePurchases() && hasNativeStoreOffers(getAccountPlanEntry().data);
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
    return { appUserId: accountId, shouldContinue: lifetime.isCurrent };
}

async function openStoreCheckout(params: Parameters<typeof purchaseProduct>[0]): Promise<CheckoutOpenResult> {
    const result = await purchaseProduct(params);
    if (!result.success) return 'failed';
    if (params.shouldContinue?.() !== false) {
        fireAndForget(checkPurchaseAgain(params.shouldContinue), { tag: 'refreshStorePurchase' });
    }
    return 'opened';
}

export function usesAccountBilling(): boolean {
    const reference = getAccountPlanEntry().data?.offers?.billingReference;
    return reference === undefined ? isHappierCloudServerUrl(getActiveServerSnapshot().serverUrl) : reference === 'account';
}

function mintSupporterCode(): string {
    return Array.from(getRandomBytes(16), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** The reference a purchase carries; on a self-hosted server this stores a fresh code first. */
export async function resolvePurchaseRef(params: Readonly<{ accountId: string }>): Promise<string> {
    if (usesAccountBilling()) return params.accountId;
    const currentness = captureActiveServerAccountScopeCurrentness();
    const existing = await fetchAccountSupporter();
    if (!currentness.isCurrent()) throw new Error('Purchase Account changed');
    if (existing.record) return existing.record.code;
    const code = mintSupporterCode();
    await putAccountSupporter({ code });
    return code;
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
    accountId: string;
    product: string;
    returnUrl?: string;
    /** Pay-what-you-like amount for the Supporter pack; omitted for a fixed-price plan. */
    amountMinor?: number;
}>): Promise<CheckoutOpenResult> {
    // The checkout belongs to the Account the person pressed it under; if they switch while the
    // server answers, nothing opens for the Account they left.
    const currentness = captureActiveServerAccountScopeCurrentness();
    if (usesAccountBilling()) {
        const made = await postBillingCheckout({
            product: params.product,
            ...(params.amountMinor !== undefined ? { amountCents: params.amountMinor } : {}),
            returnUrl: params.returnUrl ?? resolvePlanReturnUrl(),
        }).catch(() => null);
        if (!currentness.isCurrent()) return 'unavailable';
        if (made && 'error' in made) return made.error;
        if (made) return (await openExternalUrl(made.url).catch(() => false)) ? 'opened' : 'failed';
    }
    if (!params.checkoutUrl) return 'unavailable';
    try {
        const ref = await resolvePurchaseRef({ accountId: params.accountId });
        if (!currentness.isCurrent()) return 'unavailable';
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
    if (supportsHostedCheckout()) return true;
    const price = plan.prices.find((candidate) => candidate.interval === interval);
    const store = readNativePurchaseStore();
    return store !== null && supportsStoreCheckout() && Boolean(price && (readPlanStoreProductId(price, store) || price.storeOfferingId));
}

export async function openPlanCheckout(params: Readonly<{
    plan: PlanDefinitionV1;
    interval: PlanPriceV1['interval'];
    accountId: string;
}>): Promise<CheckoutOpenResult> {
    const price = params.plan.prices.find((candidate) => candidate.interval === params.interval);
    if (!canPurchasePlanHere(params.plan, params.interval)) return 'unavailable';
    if (supportsHostedCheckout()) {
        return openCheckout({
            checkoutUrl: usesAccountBilling() ? null : price?.checkoutUrl,
            accountId: params.accountId,
            product: `plan:${params.plan.id}:${params.interval}`,
        });
    }
    const store = readNativePurchaseStore();
    if (!price || !store) return 'unavailable';
    const scope = storeScope(params.accountId);
    if (!scope) return 'unavailable';
    // The store sells outside the Home's checkout admission, so a new purchase needs this press's own successful read
    // of the plan's availability (plan B); a failed read or a plan no longer offered stops before the store.
    const offered = (await readCurrentAccountPlan())?.offers?.plans.find((candidate) => candidate.id === params.plan.id);
    if (!scope.shouldContinue() || !offered) return 'unavailable';
    if (offered.full === true) return 'plan_capacity_reached';
    const productId = readPlanStoreProductId(price, store);
    if (params.interval === 'month') {
        try {
            const offer = await postNativeReferralOffer({ planId: params.plan.id, store });
            if (!scope.shouldContinue()) return 'unavailable';
            if (offer.kind === 'apple_offer_code' && store === 'app_store') {
                return await openAppleReferralCode(offer);
            }
            if (offer.kind === 'play_offer' && store === 'play_store' && offer.productId === productId) {
                return openStoreCheckout({ ...scope, productId: offer.productId,
                    playOffer: { basePlanId: offer.basePlanId, offerId: offer.offerId } });
            }
            if (offer.kind === 'web_discount' && store === 'app_store') {
                return openCheckout({ checkoutUrl: null, accountId: params.accountId,
                    product: `plan:${params.plan.id}:month`, returnUrl: new URL(SETTINGS_ROUTES.plan, HAPPIER_APP_LINK_ORIGIN).href });
            }
            if (offer.kind !== 'none') return 'failed';
        } catch (error) {
            if (error instanceof PlanSurfaceRequestError && error.status === 409 && error.code === 'polar_subscription_active') {
                if (!scope.shouldContinue()) return 'unavailable';
                await openBillingManage(getAccountPlanEntry().data?.offers?.portalUrl ?? null);
                return scope.shouldContinue() ? 'polar_subscription_active' : 'unavailable';
            }
            return 'failed';
        }
    }
    return openStoreCheckout({ ...scope, productId, offeringId: price.storeOfferingId });
}

export function openSupporterCheckout(params: Readonly<{
    offer: SupporterOfferV1;
    interval: 'monthly' | 'once';
    accountId: string;
    amountMinor?: number;
    storeProductId?: string;
}>): Promise<CheckoutOpenResult> {
    if (!supportsHostedCheckout()) {
        const { storeOfferingId } = params.offer;
        const scope = supportsStoreCheckout() ? storeScope(params.accountId) : null;
        if (!scope || !storeOfferingId || !params.storeProductId || params.interval !== 'once'
            || params.amountMinor !== undefined) return Promise.resolve('unavailable');
        return openStoreCheckout({ ...scope, offeringId: storeOfferingId, productId: params.storeProductId });
    }
    if (params.storeProductId !== undefined) return Promise.resolve('unavailable');
    if (params.amountMinor !== undefined && params.amountMinor < params.offer.minimumMinor) return Promise.resolve('unavailable');
    return openCheckout({
        checkoutUrl: params.offer.checkoutUrls?.[params.interval],
        accountId: params.accountId,
        product: `supporter:${params.interval}`,
        amountMinor: params.amountMinor,
    });
}

/**
 * One-time Happier Voice packs come from the balance owner's configured offers. The server resolves the selected
 * minute size to its configured provider product. Browser and desktop use the web checkout.
 */
export type HappierVoiceMinutesProduct = Readonly<{ kind: 'pack'; minutes: number }>;

export function supportsHappierVoicePackCheckout(): boolean {
    return supportsHostedCheckout();
}

export function openHappierVoiceMinutesCheckout(params: Readonly<{
    product: HappierVoiceMinutesProduct;
    accountId: string;
}>): Promise<CheckoutOpenResult> {
    if (!supportsHappierVoicePackCheckout() || !usesAccountBilling()) return Promise.resolve('unavailable');
    return openCheckout({
        checkoutUrl: null,
        accountId: params.accountId,
        product: `voice_${params.product.kind}:${params.product.minutes}`,
        returnUrl: resolveHostedPlanReturnUrl(),
    });
}

function resolveHostedPlanReturnUrl(): string {
    const url = resolvePlanReturnUrl();
    return url.startsWith('http') ? url : `${HAPPIER_APP_LINK_ORIGIN}${SETTINGS_ROUTES.plan}`;
}

export function openBackupVaultCheckout(params: Readonly<{ offerId: string; accountId: string }>): Promise<CheckoutOpenResult> {
    if (!supportsHostedCheckout() || !usesAccountBilling()) return Promise.resolve('unavailable');
    return openCheckout({
        checkoutUrl: null,
        accountId: params.accountId,
        product: params.offerId,
        returnUrl: resolveHostedPlanReturnUrl(),
    });
}

export function loadSupporterStorePackages(offer: SupporterOfferV1, accountId: string) {
    const scope = supportsStoreCheckout() ? storeScope(accountId) : null;
    return scope && offer.storeOfferingId ? readSupporterStorePackages(scope, offer.storeOfferingId) : Promise.resolve([]);
}

export async function openSupporterGitHubClaim(accountId: string): Promise<boolean> {
    if (!supportsHostedCheckout()) return false;
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime || lifetime.scope.accountId !== accountId) return false;
    const current = lifetime.isCurrent;
    const hosted = usesAccountBilling();
    const route = '/v1/supporter/github/start';
    try {
        const code = hosted ? undefined : await resolvePurchaseRef({ accountId });
        if (!current()) return false;
        const response = await serverFetch(hosted ? route : `${HAPPIER_CLOUD_ORIGIN}${route}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            // Where GitHub sends the person once they approve: this app, not happier.dev.
            body: JSON.stringify({ code, returnUrl: resolvePlanReturnUrl() }),
        }, { includeAuth: hosted });
        if (!response.ok || !current()) return false;
        const { url } = z.object({ url: z.url({ protocol: /^https$/, hostname: /^github\.com$/ }) }).parse(await response.json());
        return current() && await openExternalUrl(url);
    } catch {
        return false;
    }
}

/** Opens the billing provider's portal: a signed-in session where the server issues one, else the public email-code portal. */
export async function openBillingManage(portalUrl: string | null, native?: { accountId: string; source: string | null }): Promise<boolean> {
    try {
        if (native?.source === 'app_store' || native?.source === 'play') {
            if (supportsHostedCheckout()) {
                const url = native.source === 'app_store'
                    ? 'https://apps.apple.com/account/subscriptions'
                    : 'https://play.google.com/store/account/subscriptions';
                return await openExternalUrl(url);
            }
            const scope = supportsStoreCheckout() ? storeScope(native.accountId) : null;
            const url = scope ? await getManagementURL(scope) : null;
            return Boolean(url && scope?.shouldContinue() && await openExternalUrl(url));
        }
        // A signed-in portal session belongs to the Account that asked for it.
        const currentness = captureActiveServerAccountScopeCurrentness();
        const signedIn = await postBillingPortal().catch(() => null);
        if (!currentness.isCurrent()) return false;
        const url = signedIn ?? portalUrl;
        return url ? await openExternalUrl(url) : false;
    } catch {
        return false;
    }
}

export async function restoreStorePurchases(accountId: string): Promise<boolean> {
    const scope = supportsStoreCheckout() ? storeScope(accountId) : null;
    if (!scope || !await restoreNativePurchases(scope)) return false;
    await checkPurchaseAgain(scope.shouldContinue);
    return true;
}

async function settleSupporterCodeFromCloud(shouldContinue: () => boolean): Promise<void> {
    const own = await fetchAccountSupporter();
    if (!own.record || !shouldContinue()) return;
    const facts = await postSupporterLookup(HAPPIER_CLOUD_ORIGIN, own.record.code);
    if (facts && shouldContinue()) await putAccountSupporter({ code: own.record.code, facts });
}

/**
 * Check again: the read-your-own-write after a checkout. For account billing it asks the provider through the
 * server; elsewhere no server talks to Cloud, so the app asks Cloud about its code and stores the
 * answer on its own server. Either way the page then re-reads the plan once.
 */
export async function checkPurchaseAgain(shouldContinue = captureActiveServerAccountScopeCurrentness().isCurrent): Promise<void> {
    if (!shouldContinue()) return;
    try {
        if (usesAccountBilling()) await postBillingRefresh();
        else await settleSupporterCodeFromCloud(shouldContinue);
    } finally {
        if (shouldContinue()) await refreshAccountPlan();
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
        if (!currentness.isCurrent()) return 'failed';
        await putAccountSupporter({ code: parsed.data, facts });
    } catch (error) {
        if (error instanceof PlanSurfaceRequestError && error.code === 'supporter_record_conflict') return 'conflict';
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
