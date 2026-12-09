import Purchases, {
    LOG_LEVEL,
    type CustomerInfo as NativeCustomerInfo,
    type PurchasesOffering,
    type PurchasesOfferings,
    type PurchasesStoreProduct,
} from 'react-native-purchases';

import {
    LogLevel,
    type CustomerInfo,
    type Offering,
    type Offerings,
    type Product,
    type PlayOfferSelection,
    type PurchaseResult,
    type RevenueCatConfig,
    type RevenueCatInterface,
} from './types';

const logLevelMap = {
    [LogLevel.VERBOSE]: LOG_LEVEL.VERBOSE,
    [LogLevel.DEBUG]: LOG_LEVEL.DEBUG,
    [LogLevel.INFO]: LOG_LEVEL.INFO,
    [LogLevel.WARN]: LOG_LEVEL.WARN,
    [LogLevel.ERROR]: LOG_LEVEL.ERROR,
};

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

    async purchaseStoreProduct(productId: string, shouldContinue?: () => boolean): Promise<PurchaseResult | null> {
        const [product] = await Purchases.getProducts([productId]);
        if (!product || shouldContinue?.() === false) return null;
        const { customerInfo } = await Purchases.purchaseStoreProduct(product);
        return { customerInfo: toCustomerInfo(customerInfo) };
    }

    async purchasePlayOffer(productId: string, offer: PlayOfferSelection, shouldContinue?: () => boolean): Promise<PurchaseResult | null> {
        const [subscriptionId, configuredBasePlanId, ...extra] = productId.split(':');
        if (!subscriptionId || extra.length
            || (configuredBasePlanId !== undefined && configuredBasePlanId !== offer.basePlanId)) return null;
        const products = await Purchases.getProducts([subscriptionId]);
        const selected = products.flatMap(product => product.subscriptionOptions ?? []).find(option =>
            !option.isBasePlan && option.productId === subscriptionId && option.id === `${offer.basePlanId}:${offer.offerId}`);
        if (!selected || shouldContinue?.() === false) return null;
        const { customerInfo } = await Purchases.purchaseSubscriptionOption(selected);
        return { customerInfo: toCustomerInfo(customerInfo) };
    }

    async purchasePackage(offeringId: string, productId?: string, shouldContinue?: () => boolean): Promise<PurchaseResult | null> {
        const offerings = await Purchases.getOfferings();
        const packages = offerings.all[offeringId]?.availablePackages ?? [];
        const selected = productId
            ? packages.find((candidate) => candidate.product.identifier === productId)
            : packages.length === 1 ? packages[0] : undefined;
        if (!selected || shouldContinue?.() === false) return null;
        const { customerInfo } = await Purchases.purchasePackage(selected);
        return { customerInfo: toCustomerInfo(customerInfo) };
    }

    setLogLevel(level: LogLevel): void {
        Purchases.setLogLevel(logLevelMap[level]);
    }
}

export default new RevenueCatNative();
