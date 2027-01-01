import { expect, it } from 'vitest';

import { prepaidLotBalance, type PrepaidMovement } from './prepaidLotBalance';

it('preserves FIFO across ordinary debits and order-specific reversals', () => {
    const at = (day: number) => new Date(Date.UTC(2027, 0, day));
    const entries: PrepaidMovement[] = [
        { key: 'movement-1', amount: 8, createdAt: at(1), orderId: 'a' },
        { key: 'movement-2', amount: 5, createdAt: at(2), orderId: 'b' },
        { key: 'movement-3', amount: 7, createdAt: at(3), orderId: 'a' },
        { key: 'movement-4', amount: -6, createdAt: at(4) },
        { key: 'movement-5', amount: -4, createdAt: at(5), orderId: 'a' },
        { key: 'movement-6', amount: -6, createdAt: at(6) },
        { key: 'movement-7', amount: 10, createdAt: at(7) },
        { key: 'movement-8', amount: -100, createdAt: at(8), orderId: 'missing' },
    ];
    expect(prepaidLotBalance(entries, at(8))).toEqual({
        balance: 14, nextExpiry: { at: new Date('2028-01-03T00:00:00Z'), amount: 4 },
    });
    expect(prepaidLotBalance(entries, new Date('2028-01-03T00:00:00Z'))).toEqual({
        balance: 10, nextExpiry: { at: new Date('2028-01-07T00:00:00Z'), amount: 10 },
    });
});

it('leaves the other purchase intact when same-time purchases are returned in either order', () => {
    const purchasedAt = new Date('2027-01-10T00:00:00Z');
    const spentAt = new Date('2027-01-11T00:00:00Z');
    const refundedAt = new Date('2027-01-12T00:00:00Z');
    const first = { key: 'purchase-a', amount: 3600, createdAt: purchasedAt, orderId: 'a' };
    const second = { key: 'purchase-b', amount: 3600, createdAt: purchasedAt, orderId: 'b' };
    const debit = { key: 'debit', amount: -3600, createdAt: spentAt };
    const refund = { key: 'refund-a', amount: -3600, createdAt: refundedAt, orderId: 'a', refundAdjustment: true };
    const balances = [[first, second], [second, first]].map(purchases =>
        prepaidLotBalance([...purchases, debit, refund], refundedAt));
    const remaining = { balance: 3600, nextExpiry: { at: new Date('2028-01-10T00:00:00Z'), amount: 3600 } };
    expect(balances).toEqual([remaining, remaining]);
});

it('finds the earliest expiration when leap day is clamped into February 28', () => {
    const entries = [
        { key: 'movement-9', amount: 3, createdAt: new Date('2028-02-28T15:00:00Z') },
        { key: 'movement-10', amount: 5, createdAt: new Date('2028-02-29T08:00:00Z') },
    ];
    expect(prepaidLotBalance(entries, new Date('2028-03-01T00:00:00Z'))).toEqual({
        balance: 8, nextExpiry: { at: new Date('2029-02-28T08:00:00Z'), amount: 5 },
    });
});

it('restores a refunded lot without changing which credits were consumed while it was unavailable', () => {
    const at = (day: number) => new Date(Date.UTC(2027, 0, day));
    const entries: PrepaidMovement[] = [
        { key: 'movement-11', amount: 10, createdAt: at(1), orderId: 'refunded' },
        { key: 'movement-12', amount: 20, createdAt: at(2), orderId: 'other' },
        { key: 'movement-13', amount: -3, createdAt: at(3) },
        { key: 'movement-14', amount: -10, createdAt: at(4), orderId: 'refunded', refundAdjustment: true },
        { key: 'movement-15', amount: -4, createdAt: at(5) },
        { key: 'movement-16', amount: 10, createdAt: at(6), orderId: 'refunded', refundAdjustment: true },
        { key: 'movement-17', amount: -5, createdAt: at(7) },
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
        { key: `grant-${i}`, amount: 1, createdAt: new Date(start + i * 2), orderId: `order-${i}` },
        { key: `debit-${i}`, amount: -1, createdAt: new DebitTime(start + i * 2 + 1), ...(i % 2 ? { orderId: `order-${i}` } : {}) },
    ]).flat();
    expect(prepaidLotBalance(entries, new Date(start + size * 2))).toEqual({ balance: 0, nextExpiry: null });
    expect(expiryComparisons).toBeLessThanOrEqual(2 * size);
});
