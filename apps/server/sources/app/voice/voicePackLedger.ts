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

export async function readKnownVoicePackOrderIds(accountId: string): Promise<readonly string[]> {
    const orders = await db.voicePackCreditEntry.groupBy({
        by: ["polarOrderId"], where: { accountId, polarOrderId: { not: null } },
    });
    return orders.flatMap(({ polarOrderId }) => polarOrderId === null ? [] : [polarOrderId]);
}

export async function readVoicePackBalanceInTx(tx: Tx, accountId: string, now: Date = new Date(),
    reservations: readonly Readonly<{ seconds: number; admittedAt: Date }>[] = []) {
    const entries = await tx.voicePackCreditEntry.findMany({ where: { accountId },
        select: { seconds: true, createdAt: true, polarOrderId: true } });
    return prepaidLotBalance([
        ...entries.map(entry => ({ amount: entry.seconds, createdAt: entry.createdAt,
            orderId: entry.polarOrderId })),
        ...reservations.map(reservation => ({ amount: -reservation.seconds, createdAt: reservation.admittedAt,
            orderId: null })),
    ], now);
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

/** Use the lifetime grant and largest verified reversal. Each immutable delta can be replayed safely. */
export async function reconcileVoicePackOrdersInTx(tx: Tx, accountId: string, orders: readonly PolarVoicePackOrder[]): Promise<boolean> {
    if (orders.length === 0) return false;
    const orderIds = [...new Set(orders.map(order => order.id))];
    const existing: Array<{ key: string; polarOrderId: string | null; seconds: number }> = [];
    for (const chunk of portableQueryChunks({ values: orderIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        existing.push(...await tx.voicePackCreditEntry.findMany({
            where: { accountId, polarOrderId: { in: [...chunk] } },
            select: { key: true, polarOrderId: true, seconds: true },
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
    for (const order of orders) {
        const entries = recorded.get(order.id) ?? [];
        const key = `polar:voice-pack:${order.id}`;
        const priorGrant = entries.find(entry => entry.key === key);
        const grant = priorGrant?.seconds ?? order.grantSeconds;
        if (grant === null) continue;

        if (!priorGrant) {
            // A full reversal before the first grant seals the order against stale paid reads.
            entriesToWrite.push({ key, accountId, polarOrderId: order.id, seconds: order.refund === "full" ? 0 : grant,
                ...(order.purchasedAt ? { createdAt: order.purchasedAt } : {}) });
        }
        if (order.refund !== null && (priorGrant || order.refund !== "full")) {
            const alreadyRevoked = entries.reduce((sum, entry) => sum + Math.max(0, -entry.seconds), 0);
            const revoked = readRevokedSeconds(grant, order.refund);
            if (revoked > alreadyRevoked) {
                entriesToWrite.push({ key: `${key}:revoke:${revoked}`, accountId, polarOrderId: order.id, seconds: alreadyRevoked - revoked });
            }
        }
    }
    if (entriesToWrite.length === 0) return false;
    for (const chunk of portableQueryChunks({ values: entriesToWrite, bindingsPerValue: 5 })) {
        await tx.voicePackCreditEntry.createMany({ data: [...chunk] });
    }
    return true;
}
