import { expect, it } from 'vitest';

import { prepaidLotBalance, type PrepaidMovement } from './prepaidLotBalance';

it('preserves FIFO across ordinary debits and order-specific reversals', () => {
    const at = (day: number) => new Date(Date.UTC(2027, 0, day));
    const entries: PrepaidMovement[] = [
        { amount: 8, createdAt: at(1), orderId: 'a' },
        { amount: 5, createdAt: at(2), orderId: 'b' },
        { amount: 7, createdAt: at(3), orderId: 'a' },
        { amount: -6, createdAt: at(4) },
        { amount: -4, createdAt: at(5), orderId: 'a' },
        { amount: -6, createdAt: at(6) },
        { amount: 10, createdAt: at(7) },
        { amount: -100, createdAt: at(8), orderId: 'missing' },
    ];
    expect(prepaidLotBalance(entries, at(8))).toEqual({
        balance: 14, nextExpiry: { at: new Date('2028-01-03T00:00:00Z'), amount: 4 },
    });
    expect(prepaidLotBalance(entries, new Date('2028-01-03T00:00:00Z'))).toEqual({
        balance: 10, nextExpiry: { at: new Date('2028-01-07T00:00:00Z'), amount: 10 },
    });
});

it('finds the earliest expiration when leap day is clamped into February 28', () => {
    const entries = [
        { amount: 3, createdAt: new Date('2028-02-28T15:00:00Z') },
        { amount: 5, createdAt: new Date('2028-02-29T08:00:00Z') },
    ];
    expect(prepaidLotBalance(entries, new Date('2028-03-01T00:00:00Z'))).toEqual({
        balance: 8, nextExpiry: { at: new Date('2029-02-28T08:00:00Z'), amount: 5 },
    });
});

it('restores a refunded lot without changing which credits were consumed while it was unavailable', () => {
    const at = (day: number) => new Date(Date.UTC(2027, 0, day));
    const entries: PrepaidMovement[] = [
        { amount: 10, createdAt: at(1), orderId: 'refunded' },
        { amount: 20, createdAt: at(2), orderId: 'other' },
        { amount: -3, createdAt: at(3) },
        { amount: -10, createdAt: at(4), orderId: 'refunded', refundAdjustment: true },
        { amount: -4, createdAt: at(5) },
        { amount: 10, createdAt: at(6), orderId: 'refunded', refundAdjustment: true },
        { amount: -5, createdAt: at(7) },
    ];
    expect(prepaidLotBalance(entries, at(7))).toEqual({
        balance: 18, nextExpiry: { at: new Date('2028-01-01T00:00:00Z'), amount: 2 },
    });
});

it('compares lot expiry only a linear number of times across repeated debits', () => {
    const size = 1_000;
    const start = Date.UTC(2027, 0, 1);
    let expiryComparisons = 0;
    class DebitTime extends Date {
        override valueOf() {
            expiryComparisons++;
            return super.valueOf();
        }
    }
    const entries = Array.from({ length: size }, (_, i) => [
        { amount: 1, createdAt: new Date(start + i * 2), orderId: `order-${i}` },
        { amount: -1, createdAt: new DebitTime(start + i * 2 + 1), ...(i % 2 ? { orderId: `order-${i}` } : {}) },
    ]).flat();
    expect(prepaidLotBalance(entries, new Date(start + size * 2))).toEqual({ balance: 0, nextExpiry: null });
    expect(expiryComparisons).toBeLessThanOrEqual(2 * size);
});
