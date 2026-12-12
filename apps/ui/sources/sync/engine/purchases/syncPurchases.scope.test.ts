import { afterEach, describe, expect, it, vi } from 'vitest';

const sdk = vi.hoisted(() => ({
    LOG_LEVEL: { DEBUG: 'DEBUG' },
    setLogHandler: vi.fn(),
    configure: vi.fn(),
    getCustomerInfo: vi.fn(),
    getProducts: vi.fn(),
    purchaseStoreProduct: vi.fn(),
    purchaseSubscriptionOption: vi.fn(),
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({ Platform: { OS: 'ios' } });
});
vi.mock('@/config', () => ({ config: { revenueCatAppleKey: 'apple-key' } }));
vi.mock('react-native-purchases', () => ({ default: sdk, LOG_LEVEL: sdk.LOG_LEVEL }));

const scope = { appUserId: 'account-a' };
const customerInfo = {
    originalAppUserId: scope.appUserId,
    activeSubscriptions: ['product-pro'],
    entitlements: { all: {} },
    requestDate: new Date().toISOString(),
    managementURL: 'https://apps.apple.com/account/subscriptions',
};

describe('native purchases scope guards', () => {
    afterEach(() => {
        vi.resetModules();
        vi.resetAllMocks();
    });

    it('recovers the subscription management link after a transient customer-info read failure', async () => {
        const { getManagementURL } = await import('./syncPurchases');
        const failure = new TypeError('Failed to fetch');
        sdk.getCustomerInfo.mockRejectedValueOnce(failure).mockResolvedValueOnce(customerInfo);

        await expect(getManagementURL(scope)).rejects.toBe(failure);
        await expect(getManagementURL(scope)).resolves.toBe(customerInfo.managementURL);
    });

    it('drops customer info if its Account scope changes during the SDK read', async () => {
        const { getManagementURL } = await import('./syncPurchases');
        let current = true;
        sdk.getCustomerInfo.mockImplementationOnce(async () => {
            current = false;
            return customerInfo;
        });

        await expect(getManagementURL({ ...scope, shouldContinue: () => current })).resolves.toBeNull();
    });

    it('drops a completed purchase if the captured Account scope became stale', async () => {
        const { purchaseProduct } = await import('./syncPurchases');
        let current = true;
        sdk.getProducts.mockResolvedValueOnce([{ identifier: 'product-pro' }]);
        sdk.purchaseStoreProduct.mockImplementationOnce(async () => {
            current = false;
            return { customerInfo };
        });

        const result = await purchaseProduct({ ...scope, productId: 'product-pro', shouldContinue: () => current });
        expect(result.success).toBe(false);
    });

    it('does not open the store sheet if the Account changes during product lookup', async () => {
        const { purchaseProduct } = await import('./syncPurchases');
        let current = true;
        sdk.getProducts.mockImplementationOnce(async () => {
            current = false;
            return [{ identifier: 'product-pro' }];
        });

        await expect(purchaseProduct({ ...scope, productId: 'product-pro', shouldContinue: () => current }))
            .resolves.toEqual({ success: false });
        expect(sdk.purchaseStoreProduct).not.toHaveBeenCalled();
    });

    it.each(['fixture-pro', 'fixture-pro:monthly'])('uses the exact discounted Play option for %s and preserves the price promise if it is missing', async (productId) => {
        const { purchaseProduct } = await import('./syncPurchases');
        const base = { id: 'monthly', isBasePlan: true, productId: 'fixture-pro' };
        const unrelated = { id: 'annual:referral', isBasePlan: false, productId: 'fixture-pro' };
        const discount = { id: 'monthly:referral', isBasePlan: false, productId: 'fixture-pro' };
        sdk.getProducts
            .mockResolvedValueOnce([{ subscriptionOptions: [base, unrelated] }])
            .mockResolvedValueOnce([{ subscriptionOptions: [base, unrelated, discount] }]);
        sdk.purchaseSubscriptionOption.mockResolvedValueOnce({ customerInfo });
        const purchase = { ...scope, productId, playOffer: { basePlanId: 'monthly', offerId: 'referral' } };
        await expect(purchaseProduct(purchase)).resolves.toEqual({ success: false });
        await expect(purchaseProduct(purchase)).resolves.toEqual({ success: true });
        expect(sdk.purchaseStoreProduct).not.toHaveBeenCalled();
        expect(sdk.getProducts.mock.calls).toEqual([[['fixture-pro']], [['fixture-pro']]]);
        expect(sdk.purchaseSubscriptionOption).toHaveBeenCalledExactlyOnceWith(discount);
    });

    it('returns an unsuccessful purchase without revealing raw SDK error text', async () => {
        const { purchaseProduct } = await import('./syncPurchases');
        sdk.getProducts.mockResolvedValueOnce([{ identifier: 'product-pro' }]);
        sdk.purchaseStoreProduct.mockRejectedValueOnce(new Error('card ending 4242 for alice@example.com declined'));

        await expect(purchaseProduct({ ...scope, productId: 'product-pro' })).resolves.toEqual({ success: false });
    });
});
