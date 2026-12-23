import Purchases, {
    type CustomerInfo as NativeCustomerInfo,
    type PurchasesOffering,
    type PurchasesOfferings,
    type PurchasesStoreProduct,
} from 'react-native-purchases';

import {
    type CustomerInfo,
    type Offering,
    type Offerings,
    type Product,
    type PlayOfferSelection,
    type StorePurchaseAttempt,
    type RevenueCatConfig,
    type RevenueCatInterface,
} from './types';

function toCustomerInfo(native: NativeCustomerInfo): CustomerInfo {
    return {
        activeSubscriptions: native.activeSubscriptions,
        managementURL: native.managementURL,
        entitlements: {
            all: Object.fromEntries(Object.entries(native.entitlements.all).map(([id, { isActive, identifier }]) => [
                id, { isActive, identifier },
            ])),
        },
        originalAppUserId: native.originalAppUserId,
        requestDate: new Date(native.requestDate),
    };
}

function toProduct(product: PurchasesStoreProduct): Product {
    const { identifier, priceString, price, currencyCode, title, description } = product;
    return { identifier, priceString, price, currencyCode, title, description };
}

function toOffering(offering: PurchasesOffering): Offering {
    return {
        identifier: offering.identifier,
        availablePackages: offering.availablePackages.map(({ identifier, packageType, product }) => ({
            identifier,
            packageType,
            product: toProduct(product),
        })),
    };
}

class RevenueCatNative implements RevenueCatInterface {
    configure({ apiKey, appUserID, useAmazon }: RevenueCatConfig): void {
        // The SDK can log App User IDs, including bearer codes for detached Supporters.
        Purchases.setLogHandler(() => {});
        Purchases.configure({ apiKey, appUserID, useAmazon: useAmazon ?? false });
    }

    async logIn(appUserId: string): Promise<void> {
        await Purchases.logIn(appUserId);
    }

    async getCustomerInfo(): Promise<CustomerInfo> {
        return toCustomerInfo(await Purchases.getCustomerInfo());
    }

    async getOfferings(): Promise<Offerings> {
        const { current, all }: PurchasesOfferings = await Purchases.getOfferings();
        return {
            current: current ? toOffering(current) : null,
            all: Object.fromEntries(Object.entries(all).map(([id, offering]) => [id, toOffering(offering)])),
        };
    }

    async restore(): Promise<CustomerInfo> {
        return toCustomerInfo(await Purchases.restorePurchases());
    }

    async readPlanProduct({ offeringId, productId }: Readonly<{ offeringId?: string; productId?: string }>): Promise<Product | null> {
        const product = offeringId ? (await this.findPackage(offeringId, productId))?.product
            : productId ? await this.findStoreProduct(productId) : undefined;
        return product ? toProduct(product) : null;
    }

    private async findStoreProduct(productId: string): Promise<PurchasesStoreProduct | undefined> {
        // Play expects a subscription id to list products and returns the qualified base-plan identifier.
        const [storeId] = productId.split(':');
        if (!storeId) return undefined;
        const products = await Purchases.getProducts([storeId]);
        return products.find(product => product.identifier === productId)
            ?? (storeId === productId && products.length === 1 ? products[0] : undefined);
    }

    async purchaseStoreProduct(productId: string, shouldContinue?: () => boolean, expectedStorePrice?: string): Promise<StorePurchaseAttempt> {
        const product = await this.findStoreProduct(productId);
        if (!product || shouldContinue?.() === false) return null;
        if (expectedStorePrice !== undefined && product.priceString !== expectedStorePrice) {
            return { kind: 'store_price_changed', price: product.priceString };
        }
        const { customerInfo } = await Purchases.purchaseStoreProduct(product);
        return { customerInfo: toCustomerInfo(customerInfo) };
    }

    async purchasePlayOffer(productId: string, offer: PlayOfferSelection, shouldContinue?: () => boolean, expectedStorePrice?: string): Promise<StorePurchaseAttempt> {
        const [subscriptionId, configuredBasePlanId, ...extra] = productId.split(':');
        if (!subscriptionId || extra.length
            || (configuredBasePlanId !== undefined && configuredBasePlanId !== offer.basePlanId)) return null;
        const products = await Purchases.getProducts([subscriptionId]);
        for (const product of products) {
            const option = product.subscriptionOptions?.find(candidate =>
                !candidate.isBasePlan && candidate.productId === subscriptionId && candidate.id === `${offer.basePlanId}:${offer.offerId}`);
            if (!option) continue;
            if (shouldContinue?.() === false) return null;
            if (expectedStorePrice !== undefined && product.priceString !== expectedStorePrice) {
                return { kind: 'store_price_changed', price: product.priceString };
            }
            const { customerInfo } = await Purchases.purchaseSubscriptionOption(option);
            return { customerInfo: toCustomerInfo(customerInfo) };
        }
        return null;
    }

    private async findPackage(offeringId: string, productId?: string) {
        const offerings = await Purchases.getOfferings();
        const packages = offerings.all[offeringId]?.availablePackages ?? [];
        return productId ? packages.find(candidate => candidate.product.identifier === productId)
            : packages.length === 1 ? packages[0] : undefined;
    }

    async purchasePackage(offeringId: string, productId?: string, shouldContinue?: () => boolean, expectedStorePrice?: string): Promise<StorePurchaseAttempt> {
        const selected = await this.findPackage(offeringId, productId);
        if (!selected || shouldContinue?.() === false) return null;
        if (expectedStorePrice !== undefined && selected.product.priceString !== expectedStorePrice) {
            return { kind: 'store_price_changed', price: selected.product.priceString };
        }
        const { customerInfo } = await Purchases.purchasePackage(selected);
        return { customerInfo: toCustomerInfo(customerInfo) };
    }
}

export default new RevenueCatNative();
