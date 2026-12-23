import { beforeEach, expect, it, vi } from 'vitest';

const sdk = vi.hoisted(() => ({
    configure: vi.fn(),
    logIn: vi.fn(),
    setLogHandler: vi.fn(),
    getOfferings: vi.fn(),
    purchasePackage: vi.fn(),
    getCustomerInfo: vi.fn(),
    restorePurchases: vi.fn(),
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({ Platform: { OS: 'ios' } });
});
vi.mock('@/config', () => ({ config: { revenueCatAppleKey: 'apple-key' } }));
vi.mock('react-native-purchases', () => ({
    default: sdk,
    LOG_LEVEL: { VERBOSE: 'VERBOSE', DEBUG: 'DEBUG', INFO: 'INFO', WARN: 'WARN', ERROR: 'ERROR' },
}));

beforeEach(() => {
    vi.resetModules();
    vi.resetAllMocks();
});

it('buys the selected store package and makes receipts and management available for the Account', async () => {
    const { getManagementURL, purchaseProduct, restorePurchases } = await import('./syncPurchases');
    const account = { appUserId: 'second' };
    const customerInfo = {
        activeSubscriptions: [],
        entitlements: { all: {} },
        originalAppUserId: 'second',
        requestDate: '2026-11-27T12:00:00.000Z',
        managementURL: 'https://apps.apple.com/account/subscriptions',
    };
    const annual = { product: { identifier: 'plus_annual' } };
    const monthly = { product: { identifier: 'plus_monthly' } };
    sdk.getOfferings.mockResolvedValue({
        current: null,
        all: { plus: { availablePackages: [annual, monthly] } },
    });
    sdk.purchasePackage.mockResolvedValue({ customerInfo });
    sdk.restorePurchases.mockResolvedValue(customerInfo);
    sdk.getCustomerInfo.mockResolvedValue(customerInfo);

    await expect(purchaseProduct({ ...account, offeringId: 'plus', productId: 'plus_monthly' })).resolves.toEqual({ success: true });
    await expect(restorePurchases(account)).resolves.toMatchObject({ originalAppUserId: customerInfo.originalAppUserId });
    await expect(getManagementURL(account)).resolves.toBe(customerInfo.managementURL);
    expect(sdk.purchasePackage).toHaveBeenCalledExactlyOnceWith(monthly);
    expect(sdk.restorePurchases).toHaveBeenCalledTimes(1);
});
it('skips startup on self-hosted and configures once across account changes', async () => {
    const { ensurePurchasesConfiguredAtLaunch } = await import('./syncPurchases');
    await ensurePurchasesConfiguredAtLaunch({ accountId: 'first', storePlansOffered: false });
    await ensurePurchasesConfiguredAtLaunch({ accountId: 'first', storePlansOffered: true, shouldContinue: () => false });
    expect(sdk.configure).not.toHaveBeenCalled();
    expect(sdk.logIn).not.toHaveBeenCalled();
    expect(sdk.getOfferings).not.toHaveBeenCalled();
    expect(sdk.getCustomerInfo).not.toHaveBeenCalled();

    await ensurePurchasesConfiguredAtLaunch({ accountId: 'first', storePlansOffered: true });
    await ensurePurchasesConfiguredAtLaunch({ accountId: 'first', storePlansOffered: true });
    await ensurePurchasesConfiguredAtLaunch({ accountId: 'second', storePlansOffered: true });
    expect(sdk.configure).toHaveBeenCalledTimes(1);
    expect(sdk.configure).toHaveBeenCalledWith(expect.objectContaining({ appUserID: 'first' }));
    expect(sdk.logIn).toHaveBeenCalledExactlyOnceWith('second');
});
