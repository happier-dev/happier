import type { Tx } from "@/storage/inTx";

import type { RevenueCatSupporterRefund } from "./revenueCatClient";

const supporterRefundKey = (ref: string) => `billing.revenuecat.supporter-refunds.v1:${ref}`;

export async function readRevenueCatSupporterRefundsInTx(tx: Tx, ref: string): Promise<RevenueCatSupporterRefund[]> {
    const row = await tx.simpleCache.findUnique({ where: { key: supporterRefundKey(ref) }, select: { value: true } });
    return row ? JSON.parse(row.value) as RevenueCatSupporterRefund[] : [];
}

/** Remember the store's decision for this purchase even when subscriber readback is stale. */
export async function rememberRevenueCatSupporterRefundInTx(tx: Tx, ref: string, notice: RevenueCatSupporterRefund) {
    const entries = await readRevenueCatSupporterRefundsInTx(tx, ref);
    const index = entries.findIndex(entry => entry.productId === notice.productId && entry.store === notice.store
        && entry.sandbox === notice.sandbox && entry.transactionId === notice.transactionId);
    const previous = entries[index];
    if (previous?.eventAt !== undefined && notice.eventAt !== undefined
        && (notice.eventAt < previous.eventAt || (notice.eventAt === previous.eventAt && !notice.reversed))) return;
    if (index < 0) entries.push(notice);
    else entries[index] = notice;
    const key = supporterRefundKey(ref);
    const value = JSON.stringify(entries);
    await tx.simpleCache.upsert({ where: { key }, create: { key, value }, update: { value } });
}

export async function clearRevenueCatSupporterRefundsInTx(tx: Tx, ref: string): Promise<void> {
    await tx.simpleCache.deleteMany({ where: { key: supporterRefundKey(ref) } });
}
