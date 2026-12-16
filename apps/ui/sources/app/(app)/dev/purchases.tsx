import * as React from 'react';
import { readPlanStoreProductId } from '@happier-dev/protocol/plans/accountPlanV1';
import { View, TextInput } from 'react-native';
import { Stack } from 'expo-router';
import { usePlanSurfaceAvailability } from '@/components/settings/plans/usePlanSurfaceVisibility';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { refreshAccountPlan, useAccountPlan } from '@/sync/domains/plans/accountPlanResource';
import { openPlanCheckout, supportsStoreCheckout } from '@/sync/domains/purchases/purchaseFlow';
import { readNativePurchaseStore } from '@/sync/engine/purchases/syncPurchases';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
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
    const { data, status } = useAccountPlan(entry => entry);
    const readFailed = status === 'error' || status === 'unavailable';

    // State for purchase form
    const [productId, setProductId] = React.useState('');
    const [isPurchasing, setIsPurchasing] = React.useState(false);
    const [showOfferings, setShowOfferings] = React.useState(false);
    const offerings = data?.offers;
    const store = readNativePurchaseStore();

    const handlePurchase = async () => {
        if (!productId.trim()) {
            Modal.alert('Error', 'Please enter a product ID');
            return;
        }

        setIsPurchasing(true);
        try {
            const scope = getActiveServerAccountScope();
            const plan = store
                ? offerings?.plans.find(candidate => candidate.prices.some(price => readPlanStoreProductId(price, store) === productId.trim()))
                : undefined;
            const price = store && plan?.prices.find(candidate => readPlanStoreProductId(candidate, store) === productId.trim());
            if (!scope || !plan || !price || !supportsStoreCheckout()) {
                Modal.alert('Purchase Failed', 'This Home does not offer this store product');
                return;
            }
            const result = await openPlanCheckout({ plan, interval: price.interval, accountId: scope.accountId });
            if (typeof result === 'object' && 'storePurchaseCompleted' in result) {
                Modal.alert('Success', 'Purchase completed successfully');
                setProductId('');
            } else {
                Modal.alert('Purchase Failed', 'The store purchase did not complete');
            }
        } catch (e) {
            console.error('Error purchasing product', e);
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
            {/* Server Account Plan Truth */}
            <ItemGroup
                title="Account Plan"
                description={data ? (data.plan ? `Via ${data.plan.via}` : 'No active paid plan') : undefined}
            >
                {data ? <>
                    <Item
                        title="Plan"
                        detail={data.plan?.name ?? "Free"}
                        icon={
                            <Icon
                                name={data.plan ? "check-circle" : "x-circle"}
                                size={29}
                                color={data.plan ? "#34C759" : "#8E8E93"}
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
                        detail={data?.plan?.name ?? "None"}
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
