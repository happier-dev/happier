import * as React from 'react';
import { BILLING_CHECKOUT_OPEN_ACTION_ID_V1 } from '@happier-dev/protocol/actions';
import { BillingCheckoutOpenResultV1Schema, readPlanStoreProductId, resolveAccountPlanStandingV1 } from '@happier-dev/protocol/plans/accountPlanV1';
import { View, TextInput } from 'react-native';
import { Stack } from 'expo-router';
import { formatPlanCheckoutActionError } from '@/components/plans/planSurfaceCopy';
import { AccountPlanRefreshNotice } from '@/components/settings/plans/AccountPlanRefreshNotice';
import { usePlanSurfaceAvailability } from '@/components/settings/plans/usePlanSurfaceVisibility';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { refreshAccountPlan, useAccountPlan } from '@/sync/domains/plans/accountPlanResource';
import { supportsStoreCheckout } from '@/sync/domains/purchases/purchaseFlow';
import { readNativePurchaseStore } from '@/sync/engine/purchases/syncPurchases';
import { captureActiveServerAccountScopeLifetime, getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { createDefaultActionExecutor } from '@/sync/ops/actions/defaultActionExecutor';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Icon } from '@/components/ui/icons/Icon';
import { t } from '@/text';

const screenOptions = { title: 'Purchases', headerShown: true } as const;

export default function PurchasesDevScreen() {
    // The Account Plan resource reads the active Home, including when several Homes are selected.
    const { visible, resolved } = usePlanSurfaceAvailability('runtime');

    return (
        <>
            <Stack.Screen options={screenOptions} />
            <ItemList>
                {visible ? <PurchasesDevContent /> : (
                    <ItemGroup title="Account Plan">
                        <Item title={t(resolved ? 'common.unavailable' : 'common.loading')} showChevron={false} />
                    </ItemGroup>
                )}
            </ItemList>
        </>
    );
}

function PurchasesDevContent() {
    const { data, status, readAtMs } = useAccountPlan(entry => entry);
    const readFailed = status === 'error' || status === 'unavailable';
    const standing = resolveAccountPlanStandingV1(data?.plan ?? null);
    const currentPlan = standing.state === 'current' ? standing.plan : null;

    // State for purchase form
    const [productId, setProductId] = React.useState('');
    const [isPurchasing, setIsPurchasing] = React.useState(false);
    const [showOfferings, setShowOfferings] = React.useState(false);
    const offerings = data?.offers;
    const store = readNativePurchaseStore();
    const actions = React.useMemo(createDefaultActionExecutor, []);

    const handlePurchase = async () => {
        const selectedProductId = productId.trim();
        if (!selectedProductId) {
            Modal.alert('Error', 'Please enter a product ID');
            return;
        }

        const scope = captureActiveServerAccountScopeLifetime();
        const plan = store
            ? offerings?.plans.find(candidate => candidate.prices.some(price => readPlanStoreProductId(price, store) === selectedProductId))
            : undefined;
        const price = store && plan?.prices.find(candidate => readPlanStoreProductId(candidate, store) === selectedProductId);
        if (!scope?.isCurrent() || !plan || !price || !supportsStoreCheckout()) {
            Modal.alert('Purchase Failed', 'This Home does not offer this store product');
            return;
        }

        setIsPurchasing(true);
        try {
            const result = await actions.executeConfirmed(
                BILLING_CHECKOUT_OPEN_ACTION_ID_V1,
                { offerId: plan.id, interval: price.interval },
                { surface: 'ui', serverId: scope.scope.serverId, expectedAccountId: scope.scope.accountId },
            );
            if (!scope.isCurrent()) return;
            if (!result.ok) {
                Modal.alert('Purchase Failed', formatPlanCheckoutActionError(result.errorCode));
                return;
            }
            if (BillingCheckoutOpenResultV1Schema.parse(result.result).storePurchaseCompleted) {
                Modal.alert('Success', 'Purchase completed successfully');
                setProductId('');
            } else {
                Modal.alert('Checkout Opened', 'Finish the purchase on the page that opened.');
            }
        } catch {
            if (scope.isCurrent()) Modal.alert('Purchase Failed', formatPlanCheckoutActionError(undefined));
        } finally {
            setIsPurchasing(false);
        }
    };

    const logOfferings = () => {
        setShowOfferings(true);
        console.log('Account plan offers', offerings?.plans.map(plan => ({
            id: plan.id,
            prices: plan.prices.map(price => ({ interval: price.interval, productId: store ? readPlanStoreProductId(price, store) : undefined, offeringId: price.storeOfferingId })),
        })) ?? []);
    };

    return (
        <>
            <AccountPlanRefreshNotice status={status} readAtMs={readAtMs} />
            {/* Server Account Plan Truth */}
            <ItemGroup
                title="Account Plan"
                description={data ? (currentPlan ? `Via ${currentPlan.via}` : 'No active paid plan') : undefined}
            >
                {data ? <>
                    <Item
                        title="Plan"
                        detail={currentPlan?.name ?? "Free"}
                        icon={
                            <Icon
                                name={currentPlan ? "check-circle" : "x-circle"}
                                size={29}
                                color={currentPlan ? "#34C759" : "#8E8E93"}
                            />
                        }
                        showChevron={false}
                    />
                    <Item
                        title="Supporter"
                        detail={data.supporter.active ? "Active" : "Inactive"}
                        icon={
                            <Icon
                                name={data.supporter.active ? "check-circle" : "x-circle"}
                                size={29}
                                color={data.supporter.active ? "#34C759" : "#8E8E93"}
                            />
                        }
                        showChevron={false}
                    />
                </> : (
                    <Item
                        title={t(readFailed ? 'planSurface.readFailedTitle' : 'common.loading')}
                        showChevron={false}
                    />
                )}
            </ItemGroup>

            {/* Purchase Product */}
            {offerings ? <ItemGroup title="Purchase Product" description="Enter a product ID to purchase">
                <View style={{
                    backgroundColor: '#fff',
                    paddingHorizontal: 16,
                    paddingVertical: 12
                }}>
                    <TextInput
                        value={productId}
                        onChangeText={setProductId}
                        placeholder="Enter product ID"
                        style={{
                            fontSize: 17,
                            paddingVertical: 8,
                            paddingHorizontal: 12,
                            backgroundColor: '#F2F2F7',
                            borderRadius: 8,
                            marginBottom: 12,
                            ...Typography.default()
                        }}
                        editable={!isPurchasing}
                        autoCapitalize="none"
                        autoCorrect={false}
                    />
                    <Item
                        title={isPurchasing ? "Purchasing..." : "Purchase"}
                        icon={isPurchasing ?
                            <ActivitySpinner size="small" color="#007AFF" /> :
                            <Icon name="credit-card" size={29} color="#007AFF" />
                        }
                        onPress={handlePurchase}
                        disabled={isPurchasing}
                        showChevron={false}
                    />
                </View>
            </ItemGroup> : null}

            {/* Actions */}
            <ItemGroup title="Actions">
                <Item
                    title="Refresh Purchases"
                    icon={<Icon name="arrow-clockwise" size={29} color="#007AFF" />}
                    onPress={() => void refreshAccountPlan()}
                />
                {offerings ? (
                    <Item
                        title="Log Offerings"
                        icon={<Icon name="file-text" size={29} color="#007AFF" />}
                        onPress={logOfferings}
                    />
                ) : null}
            </ItemGroup>

            {/* Offerings Info */}
            {showOfferings && offerings && (
                <ItemGroup title="Offerings" description="Check console logs for full details">
                    <Item
                        title="Current Plan"
                        detail={currentPlan?.name ?? "None"}
                        showChevron={false}
                    />
                    <Item
                        title="Available Plans"
                        detail={offerings.plans.length.toString()}
                        showChevron={false}
                    />
                </ItemGroup>
            )}

            {/* Debug Info */}
            <ItemGroup title="Debug Info">
                <Item
                    title="Store Checkout"
                    detail={supportsStoreCheckout() ? "Available" : "Unavailable"}
                    showChevron={false}
                />
                <Item
                    title="User ID"
                    detail={getActiveServerAccountScope()?.accountId ?? "Not available"}
                    showChevron={false}
                />
            </ItemGroup>
        </>
    );
}
