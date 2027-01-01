/** Existing prepaid balances received a fresh year when the expiry policy launched. */
const ROLLOUT = new Date('2026-12-07T00:00:00.000Z');
const PREPAID_LOT_YEARS = 1;

export interface PrepaidMovement {
    key: string;
    amount: number;
    createdAt: Date;
    orderId?: string | null;
    refundAdjustment?: boolean;
}

type Lot = { remaining: number; expiresAt: Date; index: number };
type LotQueue = { lots: Lot[]; next: number };

export function prepaidLotExpiry(purchasedAt: Date): Date {
    const start = purchasedAt < ROLLOUT ? ROLLOUT : purchasedAt;
    const year = start.getUTCFullYear() + PREPAID_LOT_YEARS;
    const month = start.getUTCMonth();
    const day = Math.min(start.getUTCDate(), new Date(Date.UTC(year, month + 1, 0)).getUTCDate());
    return new Date(Date.UTC(year, month, day, start.getUTCHours(), start.getUTCMinutes(),
        start.getUTCSeconds(), start.getUTCMilliseconds()));
}

/**
 * The sweep only needs purchases that might still contribute to a balance.
 * Start at the UTC month boundary so leap-day anniversaries remain in the scan.
 */
export function earliestPossiblyUnexpiredPrepaidLotPurchase(now: Date): Date | undefined {
    if (now < prepaidLotExpiry(ROLLOUT)) return undefined;
    return new Date(Date.UTC(now.getUTCFullYear() - PREPAID_LOT_YEARS, now.getUTCMonth(), 1));
}

/** Spend in purchase order, normally also expiry order. Break equal purchase times by ledger key. */
export function prepaidLotBalance(entries: readonly PrepaidMovement[], now: Date) {
    const all: LotQueue = { lots: [], next: 0 };
    const byOrder = new Map<string, LotQueue>();
    for (const entry of [...entries].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime()
        || Number(b.amount > 0 && !b.refundAdjustment) - Number(a.amount > 0 && !a.refundAdjustment)
        || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))) {
        if (entry.refundAdjustment && entry.orderId) {
            const lot = byOrder.get(entry.orderId)?.lots[0];
            if (lot && lot.expiresAt > entry.createdAt) {
                // Refunds reduce the purchase itself, including any portion already spent.
                // Restoring that purchase must leave its earlier usage and expiry in place.
                lot.remaining += entry.amount;
                if (lot.remaining > 0) all.next = Math.min(all.next, lot.index);
            }
            continue;
        }
        if (entry.amount > 0) {
            const lot = { remaining: entry.amount, expiresAt: prepaidLotExpiry(entry.createdAt), index: all.lots.length };
            all.lots.push(lot);
            if (entry.orderId) {
                const order = byOrder.get(entry.orderId) ?? { lots: [], next: 0 };
                order.lots.push(lot);
                byOrder.set(entry.orderId, order);
            }
            continue;
        }
        const queue = entry.orderId ? byOrder.get(entry.orderId) : all;
        if (!queue) continue;
        let debit = -entry.amount;
        while (debit > 0 && queue.next < queue.lots.length) {
            const lot = queue.lots[queue.next]!;
            if (lot.remaining <= 0 || lot.expiresAt <= entry.createdAt) {
                queue.next++;
                continue;
            }
            const used = Math.min(debit, lot.remaining);
            lot.remaining -= used;
            debit -= used;
        }
    }
    let balance = 0;
    let nextExpiry: { at: Date; amount: number } | null = null;
    for (const { remaining, expiresAt } of all.lots) {
        if (remaining <= 0 || expiresAt <= now) continue;
        balance += remaining;
        if (!nextExpiry || expiresAt < nextExpiry.at) nextExpiry = { at: expiresAt, amount: remaining };
        else if (expiresAt.getTime() === nextExpiry.at.getTime()) nextExpiry.amount += remaining;
    }
    return { balance, nextExpiry };
}
