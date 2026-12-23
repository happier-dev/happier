import { db } from "@/storage/db";
import type { Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { prepaidLotBalance } from '@/app/plans/prepaidLotBalance';

export type PolarVoicePackOrder = Readonly<{
    id: string;
    grantSeconds: number | null;
    refund: "full" | Readonly<{ refundedMinor: number; orderNetMinor: number }> | null;
    purchasedAt?: Date;
}>;

export async function readKnownVoicePackOrderIdsByAccount(
    accountIds: readonly string[],
): Promise<ReadonlyMap<string, readonly string[]>> {
    const uniqueAccountIds = [...new Set(accountIds)];
    const byAccount = new Map<string, string[]>();
    if (uniqueAccountIds.length === 0) return byAccount;
    for (const chunk of portableQueryChunks({ values: uniqueAccountIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        const orders = await db.voicePackCreditEntry.groupBy({
            by: ["accountId", "polarOrderId"],
            where: { accountId: { in: [...chunk] }, polarOrderId: { not: null } },
        });
        for (const { accountId, polarOrderId } of orders) {
            if (polarOrderId === null) continue;
            const list = byAccount.get(accountId);
            if (list) list.push(polarOrderId);
            else byAccount.set(accountId, [polarOrderId]);
        }
    }
    return byAccount;
}

export async function readKnownVoicePackOrderIds(accountId: string): Promise<readonly string[]> {
    return (await readKnownVoicePackOrderIdsByAccount([accountId])).get(accountId) ?? [];
}

export async function readVoicePackBalanceInTx(tx: Tx, accountId: string, now: Date = new Date(),
    reservations: readonly Readonly<{ seconds: number; admittedAt: Date }>[] = []) {
    const entries = await tx.voicePackCreditEntry.findMany({ where: { accountId },
        select: { key: true, seconds: true, createdAt: true, polarOrderId: true } });
    const balance = prepaidLotBalance([
        ...entries.map(entry => ({ amount: entry.seconds, createdAt: entry.createdAt,
            orderId: entry.polarOrderId,
            refundAdjustment: entry.polarOrderId !== null && entry.key !== `polar:voice-pack:${entry.polarOrderId}` })),
        ...reservations.map(reservation => ({ amount: -reservation.seconds, createdAt: reservation.admittedAt,
            orderId: null })),
    ], now);
    return { ...balance, hasPackCreditHistory: entries.some(entry => entry.seconds > 0) };
}

export async function recordVoicePackDebitInTx(tx: Tx, accountId: string, leaseId: string, seconds: number,
    admittedAt: Date): Promise<void> {
    if (seconds === 0) return;
    await tx.voicePackCreditEntry.create({ data: { key: `voice:lease:${leaseId}`, accountId, seconds: -seconds,
        createdAt: admittedAt } });
}

function readRevokedSeconds(grant: number, refund: NonNullable<PolarVoicePackOrder["refund"]>): number {
    if (refund === "full" || refund.refundedMinor >= refund.orderNetMinor) return grant;
    const amount = BigInt(refund.orderNetMinor);
    return Number((BigInt(grant) * BigInt(refund.refundedMinor) + amount - 1n) / amount);
}

/** Keep the original lot and reconcile signed deltas to the provider's current refunded principal. */
export async function reconcileVoicePackOrdersInTx(
    tx: Tx, accountId: string, orders: readonly PolarVoicePackOrder[], checkoutOrderId?: string,
): Promise<Readonly<{ changed: boolean; checkoutCredit?: { purchasedSeconds: number; fullyReversed: boolean } }>> {
    if (orders.length === 0) return { changed: false };
    const orderIds = [...new Set(orders.map(order => order.id))];
    const existing: Array<{ key: string; polarOrderId: string | null; seconds: number; createdAt: Date }> = [];
    for (const chunk of portableQueryChunks({ values: orderIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        existing.push(...await tx.voicePackCreditEntry.findMany({
            where: { accountId, polarOrderId: { in: [...chunk] } },
            select: { key: true, polarOrderId: true, seconds: true, createdAt: true },
        }));
    }
    const recorded = new Map<string, typeof existing>();
    for (const entry of existing) {
        if (entry.polarOrderId === null) continue;
        const entries = recorded.get(entry.polarOrderId) ?? [];
        entries.push(entry);
        recorded.set(entry.polarOrderId, entries);
    }
    const entriesToWrite = [];
    let checkoutCredit: { purchasedSeconds: number; fullyReversed: boolean } | undefined;
    for (const order of orders) {
        const entries = recorded.get(order.id) ?? [];
        const key = `polar:voice-pack:${order.id}`;
        const priorGrant = entries.find(entry => entry.key === key);
        const grant = priorGrant?.seconds || order.grantSeconds;
        if (!grant) continue;

        const revoked = order.refund === null ? 0 : readRevokedSeconds(grant, order.refund);
        if (order.id === checkoutOrderId) checkoutCredit = { purchasedSeconds: grant, fullyReversed: revoked === grant };
        const purchaseDate = priorGrant?.createdAt ?? order.purchasedAt ?? new Date();
        if (!priorGrant) {
            entriesToWrite.push({ key, accountId, polarOrderId: order.id, seconds: grant, createdAt: purchaseDate });
        } else if (priorGrant.seconds === 0) {
            if (order.refund === "full") continue;
            // Legacy fully refunded purchases stored a zero grant. Reconstruct their
            // original lot with its refund in place until the current restoring event.
            await tx.voicePackCreditEntry.update({ where: { key }, data: { seconds: grant } });
            entriesToWrite.push({ key: `${key}:legacy-refund`, accountId, polarOrderId: order.id,
                seconds: -grant, createdAt: purchaseDate });
        }
        const recordedSeconds = priorGrant ? entries.reduce((sum, entry) => sum + entry.seconds, 0) : grant;
        const delta = grant - revoked - recordedSeconds;
        if (delta !== 0) {
            entriesToWrite.push({ key: `${key}:correction:${entries.length}`, accountId, polarOrderId: order.id,
                seconds: delta, createdAt: !priorGrant && order.refund === "full" ? purchaseDate : new Date() });
        }
    }
    for (const chunk of portableQueryChunks({ values: entriesToWrite, bindingsPerValue: 5 })) {
        await tx.voicePackCreditEntry.createMany({ data: [...chunk] });
    }
    return { changed: entriesToWrite.length > 0, ...(checkoutCredit ? { checkoutCredit } : {}) };
}
