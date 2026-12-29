import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';

import type { PolarOrder } from './polarClient';

export function polarOrderEntryId(orderId: string): string {
    return `polar:order:${orderId}`;
}

export function polarDisputeEntryId(disputeId: string, outcome: 'lost' | 'won'): string {
    return `polar:dispute:${disputeId}:${outcome}`;
}

export function isReversedPolarReferralOrder(order: PolarOrder): boolean {
    const netAmount = order.net_amount ?? 0;
    return order.status === 'refunded' || (netAmount > 0 && (order.refunded_amount ?? 0) >= netAmount);
}

/** Signed ledger corrections can arrive before the list of paid orders reflects them. */
export async function readPolarReferralOrderLossesInTx(tx: Tx, orders: readonly PolarOrder[]): Promise<Set<string>> {
    const losses = new Set<string>();
    const ordersByEntryId = new Map<string, PolarOrder>();
    for (const order of orders) {
        if (isReversedPolarReferralOrder(order)) losses.add(order.id);
        else ordersByEntryId.set(polarOrderEntryId(order.id), order);
    }

    for (const ids of portableQueryChunks({ values: [...ordersByEntryId.keys()], bindingsPerValue: 1, fixedBindings: 5 })) {
        // oxlint-disable-next-line perf-wall/no-prisma-await-in-loop -- One indexed read per provider bind-limit chunk.
        const corrections = await tx.billingRevenueEntry.findMany({
            where: {
                provider: 'polar', relatedEntryId: { in: [...ids] },
                OR: [
                    { kind: 'dispute' },
                    { kind: 'refund', grossCents: { lt: 0 }, corrections: { none: { kind: 'refund_reversed' } } },
                ],
            },
            select: { id: true, relatedEntryId: true, kind: true, disputeId: true, currency: true, grossCents: true },
        });
        const correctionIds = new Set(corrections.map(({ id }) => id));
        const refundCentsByOrderId = new Map<string, number>();
        for (const correction of corrections) {
            const order = ordersByEntryId.get(correction.relatedEntryId ?? '');
            if (!order) continue;
            if (correction.kind === 'dispute') {
                const disputeId = correction.disputeId;
                if (disputeId && correction.id === polarDisputeEntryId(disputeId, 'lost')
                    && !correctionIds.has(polarDisputeEntryId(disputeId, 'won'))) losses.add(order.id);
            } else if (correction.currency === order.currency?.toLowerCase()) {
                refundCentsByOrderId.set(order.id, (refundCentsByOrderId.get(order.id) ?? 0) - correction.grossCents);
                const netAmount = order.net_amount ?? 0;
                if (netAmount > 0 && refundCentsByOrderId.get(order.id)! >= netAmount) losses.add(order.id);
            }
        }
    }
    return losses;
}
