/** Existing prepaid balances received a fresh year when the expiry policy launched. */
const ROLLOUT = new Date('2026-12-07T00:00:00.000Z');

export interface PrepaidMovement {
    amount: number;
    createdAt: Date;
    orderId?: string | null;
}

function expiryFor(purchasedAt: Date): Date {
    const start = purchasedAt < ROLLOUT ? ROLLOUT : purchasedAt;
    const year = start.getUTCFullYear() + 1;
    const month = start.getUTCMonth();
    const day = Math.min(start.getUTCDate(), new Date(Date.UTC(year, month + 1, 0)).getUTCDate());
    return new Date(Date.UTC(year, month, day, start.getUTCHours(), start.getUTCMinutes(),
        start.getUTCSeconds(), start.getUTCMilliseconds()));
}

/** Oldest unspent grant expires first; a reversal tied to an order only revokes that order. */
export function prepaidLotBalance(entries: readonly PrepaidMovement[], now: Date): number {
    const lots: { remaining: number; expiresAt: Date; orderId: string | null }[] = [];
    for (const entry of [...entries].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime()
        || Number(b.amount > 0) - Number(a.amount > 0))) {
        if (entry.amount > 0) {
            lots.push({ remaining: entry.amount, expiresAt: expiryFor(entry.createdAt), orderId: entry.orderId ?? null });
            continue;
        }
        let debit = -entry.amount;
        for (const lot of lots) {
            if (debit === 0) break;
            if (lot.expiresAt <= entry.createdAt) continue;
            if (entry.orderId && entry.orderId !== lot.orderId) continue;
            const used = Math.min(debit, lot.remaining);
            lot.remaining -= used;
            debit -= used;
        }
    }
    return lots.reduce((sum, lot) => sum + (lot.expiresAt > now ? lot.remaining : 0), 0);
}
