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
    expect(prepaidLotBalance(entries, at(8))).toBe(14);
    expect(prepaidLotBalance(entries, new Date('2028-01-03T00:00:00Z'))).toBe(10);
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
    expect(prepaidLotBalance(entries, new Date(start + size * 2))).toBe(0);
    expect(expiryComparisons).toBeLessThanOrEqual(2 * size);
});
