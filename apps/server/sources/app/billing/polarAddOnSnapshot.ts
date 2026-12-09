import { readPendingAlwaysOnAddOnChangesInTx, type PendingAlwaysOnAddOnChange } from '@/app/plans/alwaysOnAddOnChange';
import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';

import { LIVE_SUBSCRIPTION_STATUSES } from './billingFacts';
import type { PolarSubscription } from './polarClient';

export type ObservedAlwaysOnAddOnChanges = Readonly<{
    accountId: string;
    subscriptions: readonly PolarSubscription[];
    observedChangeIds: readonly string[];
}>;

function liveProductsById(change: PendingAlwaysOnAddOnChange, subscriptions: readonly PolarSubscription[]) {
    return new Map(subscriptions
        .filter(subscription => subscription.product_id === change.productId && LIVE_SUBSCRIPTION_STATUSES.has(subscription.status))
        .map(subscription => [subscription.id, subscription]));
}

export function readPolarAddOnEffect(change: PendingAlwaysOnAddOnChange, subscriptions: readonly PolarSubscription[]) {
    const live = liveProductsById(change, subscriptions);
    const primary = change.effect.primaryId ? live.get(change.effect.primaryId) : undefined;
    return {
        // A canceled original subscription can no longer be changed by this effect.
        primaryGone: !!change.effect.primaryId && !primary,
        unitsConfirmed: change.effect.primaryId === null || primary?.units === change.units,
        openRevocations: change.effect.revoke.filter(id => live.has(id)),
    };
}

/** A normal signed/daily billing snapshot already writes verified facts under the shared lock. */
export async function finishAddOnChangesSeenInBillingSnapshotInTx(
    tx: Tx, input: ObservedAlwaysOnAddOnChanges,
): Promise<void> {
    if (input.observedChangeIds.length === 0) return;
    const observedIds = new Set(input.observedChangeIds);
    const pending = await readPendingAlwaysOnAddOnChangesInTx(tx, input.accountId);
    const finished = pending.filter(change => {
        if (!observedIds.has(change.id)) return false;
        const observed = readPolarAddOnEffect(change, input.subscriptions);
        return observed.primaryGone || (observed.unitsConfirmed && observed.openRevocations.length === 0);
    });
    if (finished.length > 0) {
        const finishedIds = finished.map(change => change.id);
        for (const idChunk of portableQueryChunks({ values: finishedIds, bindingsPerValue: 1 })) {
            await tx.alwaysOnAddOnChange.deleteMany({ where: { id: { in: [...idChunk] } } });
        }
    }
}
