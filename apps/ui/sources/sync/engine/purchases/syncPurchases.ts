import { Platform } from 'react-native';
import { readPlanStoreProductId, type AccountPlanResponseV1, type NativePlanStoreV1 } from '@happier-dev/protocol/plans/accountPlanV1';

import { config } from '@/config';
import type { RevenueCatInterface } from '@/sync/domains/purchases';
import type { CustomerInfo, PlayOfferSelection, StorePriceChanged } from '@/sync/domains/purchases/types';

type PurchaseScope = Readonly<{ appUserId: string; shouldContinue?: () => boolean }>;
let configuredUser: string | null = null;
let pendingStoreOperation: Promise<unknown> = Promise.resolve();

export function readNativePurchaseStore(): NativePlanStoreV1 | null {
    if (Platform.OS === 'ios') return 'app_store';
    if (Platform.OS === 'android') return 'play_store';
    return null;
}

function nativeKey(): string | undefined {
    if (Platform.OS === 'ios') return config.revenueCatAppleKey;
    if (Platform.OS === 'android') return config.revenueCatGoogleKey;
    return undefined;
}

export function supportsNativeStorePurchases(): boolean {
    return Boolean(nativeKey());
}

export function readNativeStoreBillingReference(data: AccountPlanResponseV1 | null | undefined): 'account' | 'supporter_code' | null {
    const offers = data?.offers;
    const store = readNativePurchaseStore();
    if (!store || !offers) return null;
    if (offers.supporter?.storeOfferingId) return offers.billingReference ?? null;
    if (offers.billingReference === 'account'
        && offers.plans.some((plan) => plan.prices.some((price) => readPlanStoreProductId(price, store) || price.storeOfferingId))) return 'account';
    return null;
}

function runStoreOperation<T>(scope: PurchaseScope, run: (sdk: RevenueCatInterface) => Promise<T>): Promise<T | null> {
    const apiKey = nativeKey();
    if (!apiKey || !scope.appUserId || scope.shouldContinue?.() === false) return Promise.resolve(null);
    // Keep the SDK identity bound to each admitted purchase or restore until the store settles it.
    const pending = pendingStoreOperation.then(async () => {
        if (scope.shouldContinue?.() === false) return null;
        const { RevenueCat } = await import('@/sync/domains/purchases');
        if (scope.shouldContinue?.() === false) return null;
        if (configuredUser === null) {
            RevenueCat.configure({ apiKey, appUserID: scope.appUserId });
        } else if (configuredUser !== scope.appUserId) {
            await RevenueCat.logIn(scope.appUserId);
        }
        configuredUser = scope.appUserId;
        if (scope.shouldContinue?.() === false) return null;
        return await run(RevenueCat);
    });
    pendingStoreOperation = pending.then(() => undefined, () => undefined);
    return pending;
}

export async function ensurePurchasesConfiguredAtLaunch(params: {
    accountId: string;
    storePlansOffered: boolean;
    shouldContinue?: () => boolean;
}): Promise<void> {
    if (!params.storePlansOffered) return;
    await runStoreOperation({ appUserId: params.accountId, shouldContinue: params.shouldContinue }, async () => undefined);
}

export async function purchaseProduct(params: PurchaseScope & {
    productId?: string;
    offeringId?: string;
    playOffer?: PlayOfferSelection;
    expectedStorePrice?: string;
}): Promise<{ success: true } | { success: false; priceChanged?: StorePriceChanged }> {
    const { offeringId, productId, playOffer, shouldContinue, expectedStorePrice } = params;
    if (!offeringId && !productId) return { success: false };
    try {
        const purchased = await runStoreOperation(params, (sdk) => {
            if (playOffer) return productId ? sdk.purchasePlayOffer(productId, playOffer, shouldContinue, expectedStorePrice) : Promise.resolve(null);
            if (offeringId) return sdk.purchasePackage(offeringId, productId, shouldContinue, expectedStorePrice);
            return productId ? sdk.purchaseStoreProduct(productId, shouldContinue, expectedStorePrice) : Promise.resolve(null);
        });
        if (purchased === null || shouldContinue?.() === false) return { success: false };
        if ('kind' in purchased) return { success: false, priceChanged: purchased };
        return { success: true };
    } catch {
        return { success: false };
    }
}

export async function readSupporterStorePackages(scope: PurchaseScope, offeringId: string) {
    const offerings = await runStoreOperation(scope, (sdk) => sdk.getOfferings());
    return scope.shouldContinue?.() === false ? [] : offerings?.all[offeringId]?.availablePackages ?? [];
}

export async function readPlanStorePrice(scope: PurchaseScope, selection: Readonly<{ offeringId?: string; productId?: string }>): Promise<string | null> {
    const product = await runStoreOperation(scope, sdk => sdk.readPlanProduct(selection));
    return scope.shouldContinue?.() === false ? null : product?.priceString || null;
}

export async function restorePurchases(scope: PurchaseScope): Promise<CustomerInfo | null> {
    try {
        const customerInfo = await runStoreOperation(scope, (sdk) => sdk.restore());
        return scope.shouldContinue?.() === false ? null : customerInfo;
    } catch {
        // Native errors may carry an App User ID. Keep the bearer out of Action diagnostics.
        throw new Error('Store restore failed');
    }
}

export async function getManagementURL(scope: PurchaseScope): Promise<string | null> {
    const info = await runStoreOperation(scope, (sdk) => sdk.getCustomerInfo());
    return scope.shouldContinue?.() === false ? null : info?.managementURL ?? null;
}
