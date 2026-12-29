import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';

import type { PolarOrder } from './polarClient';

export function polarOrderEntryId(orderId: string): string {
    return `polar:order:${orderId}`;
}

export function polarDisputeEntryId(disputeId: string, outcome: 'lost' | 'won'): string {
    return `polar:dispute:${disputeId}:${outcome}`;
}

export function isPolarDisputeWonAfterLoss(lostAt: Date, wonAt: Date | undefined): boolean {
    return wonAt !== undefined && wonAt.getTime() > lostAt.getTime();
}

export function isReversedPolarReferralOrder(order: PolarOrder): boolean {
    const netAmount = order.net_amount ?? 0;
    return order.status === 'refunded' || (netAmount > 0 && (order.refunded_amount ?? 0) >= netAmount);
}

/** Signed ledger corrections can arrive before the list of paid orders reflects them. */
export async function readPolarReferralOrderCorrectionsInTx(tx: Tx, orders: readonly PolarOrder[]) {
    const losses = new Set<string>();
    const wonDisputes = new Set<string>();
    const ordinaryRefunds = new Set<string>();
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
                    { kind: 'refund', grossCents: { lt: 0 } },
                ],
            },
            select: {
                id: true, relatedEntryId: true, kind: true, disputeId: true, currency: true, grossCents: true, occurredAt: true,
                corrections: { where: { kind: 'refund_reversed' }, select: { id: true } },
            },
        });
        const correctionsById = new Map(corrections.map(correction => [correction.id, correction]));
        const refundCentsByOrderId = new Map<string, number>();
        const ordinaryRefundCentsByOrderId = new Map<string, number>();
        for (const correction of corrections) {
            const order = ordersByEntryId.get(correction.relatedEntryId ?? '');
            if (!order) continue;
            if (correction.kind === 'dispute') {
                const disputeId = correction.disputeId;
                if (!disputeId || correction.id !== polarDisputeEntryId(disputeId, 'lost')) continue;
                const win = correctionsById.get(polarDisputeEntryId(disputeId, 'won'));
                if (win?.relatedEntryId === correction.relatedEntryId && win?.currency === correction.currency
                    && isPolarDisputeWonAfterLoss(correction.occurredAt, win.occurredAt)) {
                    wonDisputes.add(order.id);
                } else {
                    losses.add(order.id);
                }
            } else if (correction.currency === order.currency?.toLowerCase()) {
                const netAmount = order.net_amount ?? 0;
                if (netAmount <= 0) continue;
                if (correction.corrections.length === 0) {
                    const standing = (refundCentsByOrderId.get(order.id) ?? 0) - correction.grossCents;
                    refundCentsByOrderId.set(order.id, standing);
                    if (standing >= netAmount) losses.add(order.id);
                }
                if (!correction.disputeId) {
                    // A win does not undo a separate ordinary refund's withdrawal of a reward.
                    const refunded = (ordinaryRefundCentsByOrderId.get(order.id) ?? 0) - correction.grossCents;
                    ordinaryRefundCentsByOrderId.set(order.id, refunded);
                    if (refunded >= netAmount) ordinaryRefunds.add(order.id);
                }
            }
        }
    }
    return { losses, wonDisputes, ordinaryRefunds };
}
