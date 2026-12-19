import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { PlansConfigV1Schema } from '@happier-dev/protocol/plans/accountPlanV1';

import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';

import { schedulePolarReferralCreditsForRenewal } from './customerReferralRewards';
import { PolarRequestError, type PolarSubscription } from './polarClient';

const productId = '11111111-1111-4111-8111-111111111102';
const plusProductId = '11111111-1111-4111-8111-111111111103';

const env: NodeJS.ProcessEnv = {
    POLAR_ACCESS_TOKEN: 'polar_oat_referral_parallel_test',
    HAPPIER_PLANS__CONFIG: JSON.stringify({
        v: 1,
        graceDays: 0,
        teams: null,
        supporter: null,
        plans: [
            {
                id: 'max',
                name: 'Max',
                limits: {
                    sessionRetentionDays: 90,
                    subagentRetentionDays: 30,
                    toolOutputRetentionDays: 30,
                    pinnedSessions: 100,
                    artifactStorageBytes: 1_000_000_000,
                },
                prices: [{ interval: 'month', amountMinor: 4_900, currency: 'usd', polarProductId: productId }],
            },
            {
                id: 'plus',
                name: 'Plus',
                limits: {
                    sessionRetentionDays: 90,
                    subagentRetentionDays: 30,
                    toolOutputRetentionDays: 30,
                    pinnedSessions: 100,
                    artifactStorageBytes: 1_000_000_000,
                },
                prices: [{ interval: 'month', amountMinor: 599, currency: 'usd', polarProductId: plusProductId }],
            },
        ],
    }),
};

const plansConfig = PlansConfigV1Schema.parse(JSON.parse(env.HAPPIER_PLANS__CONFIG!));

function makeMonthlySubscription(subscriptionId: string, discountId: string | null = null): PolarSubscription {
    return {
        id: subscriptionId,
        product_id: productId,
        status: 'active',
        recurring_interval: 'month',
        currency: 'usd',
        cancel_at_period_end: false,
        discount_id: discountId,
    };
}

describe('schedulePolarReferralCreditsForRenewal batched pre-read & bounded concurrency (SQLite integration)', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-referral-renewal-batch-' });
    }, 600_000);

    beforeEach(() => harness.resetEnv());

    afterAll(async () => {
        await harness?.close();
    });

    it('batches reward pre-reads, dispatches eligible referrers concurrently (peak > 1) with reverse-order completion determinism, and avoids duplicate Polar or DB calls', async () => {
        const [unrewarded, unrewardedKnown, r0, r1, r2, r3] = await Promise.all(
            Array.from({ length: 6 }, () =>
                db.account.create({
                    data: { id: randomUUID(), encryptionMode: 'plain', plan: 'max', planSource: 'polar' },
                }),
            ),
        );

        const r0EarliestOrderId = randomUUID();
        const r0LaterOrderId = randomUUID();
        const r1OrderId = randomUUID();
        const r2OrderId = randomUUID();
        const r3OrderId = randomUUID();
        const existingR1DiscountId = randomUUID();

        await db.customerReferralReward.createMany({
            data: [
                {
                    firstOrderId: r0LaterOrderId,
                    referrerId: r0.id,
                    state: 'qualified',
                    friendAmountMinor: 900,
                    earnedAt: new Date('2026-10-02T00:00:00.000Z'),
                },
                {
                    firstOrderId: r0EarliestOrderId,
                    referrerId: r0.id,
                    state: 'qualified',
                    friendAmountMinor: 1_500,
                    earnedAt: new Date('2026-10-01T00:00:00.000Z'),
                },
                {
                    firstOrderId: r1OrderId,
                    referrerId: r1.id,
                    state: 'qualified',
                    friendAmountMinor: 1_900,
                    polarDiscountId: existingR1DiscountId,
                    earnedAt: new Date('2026-10-01T00:00:00.000Z'),
                },
                {
                    firstOrderId: r2OrderId,
                    referrerId: r2.id,
                    state: 'qualified',
                    friendAmountMinor: 1_200,
                    earnedAt: new Date('2026-10-01T00:00:00.000Z'),
                },
                {
                    firstOrderId: r3OrderId,
                    referrerId: r3.id,
                    state: 'qualified',
                    friendAmountMinor: 1_100,
                    earnedAt: new Date('2026-10-01T00:00:00.000Z'),
                },
            ],
        });

        const subIds = new Map<string, string>([
            [unrewardedKnown.id, randomUUID()],
            [r0.id, randomUUID()],
            [r1.id, randomUUID()],
            [r2.id, randomUUID()],
            [r3.id, randomUUID()],
        ]);
        const pendingResolvers = new Map<string, () => void>();
        const releaseReverseWhenReady = () => {
            if (pendingResolvers.size < 4) return;
            const order = [r3.id, r2.id, r1.id, r0.id];
            void (async () => {
                for (const id of order) {
                    const resolve = pendingResolvers.get(id);
                    pendingResolvers.delete(id);
                    resolve?.();
                    await new Promise((r) => setImmediate(r));
                }
            })();
        };

        let inFlight = 0;
        let peakInFlight = 0;
        const listStartOrder: string[] = [];
        const listCompleteOrder: string[] = [];
        const createdDiscounts: Array<Readonly<{ products: readonly string[]; amountMinor: number; id: string }>> = [];
        const attachedDiscounts = new Map<string, string[]>();

        const observedQueries: Array<Readonly<{ model?: string; action: string }>> = [];
        const stop = observeSqliteRequests({
            before: ({ model, action }) => {
                observedQueries.push({ model, action });
            },
        });

        try {
            await schedulePolarReferralCreditsForRenewal(
                {
                    listSubscriptionsForRef: async (accountId) => {
                        listStartOrder.push(accountId);
                        inFlight += 1;
                        peakInFlight = Math.max(peakInFlight, inFlight);
                        try {
                            await new Promise<void>((resolve) => {
                                const timer = setTimeout(() => {
                                    pendingResolvers.delete(accountId);
                                    resolve();
                                }, 50);
                                pendingResolvers.set(accountId, () => {
                                    clearTimeout(timer);
                                    resolve();
                                });
                                releaseReverseWhenReady();
                            });
                            listCompleteOrder.push(accountId);
                            return [makeMonthlySubscription(subIds.get(accountId)!)];
                        } finally {
                            inFlight -= 1;
                        }
                    },
                    createReferralDiscount: async (products, amountMinor) => {
                        const id = `disc_${amountMinor}_${randomUUID().slice(0, 8)}`;
                        createdDiscounts.push({ products, amountMinor, id });
                        return id;
                    },
                    setReferralDiscount: async (subscriptionId, discountId) => {
                        if (!discountId) return;
                        const existing = attachedDiscounts.get(subscriptionId) ?? [];
                        existing.push(discountId);
                        attachedDiscounts.set(subscriptionId, existing);
                    },
                },
                plansConfig,
                new Map<string, readonly PolarSubscription[] | null>([
                    [unrewarded.id, null],
                    [unrewardedKnown.id, [makeMonthlySubscription(subIds.get(unrewardedKnown.id)!)]],
                    [r0.id, null],
                    [r1.id, null],
                    [r2.id, null],
                    [r3.id, null],
                ]),
                env,
            );
        } finally {
            stop();
        }

        // Concurrency: RED runs strictly serially (peakInFlight === 1); GREEN runs concurrently (peakInFlight >= 2, bounded by 6).
        expect(peakInFlight).toBeGreaterThanOrEqual(2);
        expect(peakInFlight).toBeLessThanOrEqual(6);

        // Input dispatch order is deterministic; reverse-order completion completes cleanly without mixing accounts.
        expect(listStartOrder).toEqual([r0.id, r1.id, r2.id, r3.id]);
        expect(listCompleteOrder).toEqual([r3.id, r2.id, r1.id, r0.id]);

        // Unrewarded accounts (both unknown and known subscriptions) trigger 0 Polar calls.
        expect(listStartOrder).not.toContain(unrewarded.id);
        expect(listStartOrder).not.toContain(unrewardedKnown.id);
        expect(attachedDiscounts.has(subIds.get(unrewardedKnown.id)!)).toBe(false);

        // Zero duplicate Polar discount creations (r1 reuses existingR1DiscountId; r0, r2, r3 create 1 each).
        expect(createdDiscounts).toHaveLength(3);
        expect(createdDiscounts.map((d) => d.amountMinor).sort((a, b) => a - b)).toEqual([1_100, 1_200, 1_500]);

        // Every eligible referrer received exactly 1 setReferralDiscount with its exact discount id.
        const [r0Earliest, r0Later, r1Row, r2Row, r3Row] = await Promise.all([
            db.customerReferralReward.findUniqueOrThrow({ where: { firstOrderId: r0EarliestOrderId } }),
            db.customerReferralReward.findUniqueOrThrow({ where: { firstOrderId: r0LaterOrderId } }),
            db.customerReferralReward.findUniqueOrThrow({ where: { firstOrderId: r1OrderId } }),
            db.customerReferralReward.findUniqueOrThrow({ where: { firstOrderId: r2OrderId } }),
            db.customerReferralReward.findUniqueOrThrow({ where: { firstOrderId: r3OrderId } }),
        ]);

        // Earliest reward for r0 was selected; later reward remains untouched.
        expect(r0Earliest.polarDiscountId).toMatch(/^disc_1500_/);
        expect(r0Later.polarDiscountId).toBeNull();
        expect(r1Row.polarDiscountId).toBe(existingR1DiscountId);
        expect(r2Row.polarDiscountId).toMatch(/^disc_1200_/);
        expect(r3Row.polarDiscountId).toMatch(/^disc_1100_/);

        expect(attachedDiscounts.get(subIds.get(r0.id)!)).toEqual([r0Earliest.polarDiscountId]);
        expect(attachedDiscounts.get(subIds.get(r1.id)!)).toEqual([existingR1DiscountId]);
        expect(attachedDiscounts.get(subIds.get(r2.id)!)).toEqual([r2Row.polarDiscountId]);
        expect(attachedDiscounts.get(subIds.get(r3.id)!)).toEqual([r3Row.polarDiscountId]);

        // Chunked pre-read eliminates per-referrer CustomerReferralReward.findFirst queries (4 -> 0).
        const rewardFindFirsts = observedQueries.filter(
            (q) => q.model === 'CustomerReferralReward' && q.action === 'findFirst',
        );
        const rewardFindManys = observedQueries.filter(
            (q) => q.model === 'CustomerReferralReward' && q.action === 'findMany',
        );
        expect(rewardFindFirsts).toHaveLength(0);
        expect(rewardFindManys).toHaveLength(1);
    });

    it('isolates PolarRequestError per referrer without blocking healthy siblings and propagates non-PolarRequestError failures', async () => {
        const [healthyA, transientFail, healthyB] = await Promise.all(
            Array.from({ length: 3 }, () =>
                db.account.create({
                    data: { id: randomUUID(), encryptionMode: 'plain', plan: 'max', planSource: 'polar' },
                }),
            ),
        );
        const orderA = randomUUID();
        const orderFail = randomUUID();
        const orderB = randomUUID();
        await db.customerReferralReward.createMany({
            data: [
                { firstOrderId: orderA, referrerId: healthyA.id, state: 'qualified', friendAmountMinor: 1_000, earnedAt: new Date() },
                { firstOrderId: orderFail, referrerId: transientFail.id, state: 'qualified', friendAmountMinor: 1_000, earnedAt: new Date() },
                { firstOrderId: orderB, referrerId: healthyB.id, state: 'qualified', friendAmountMinor: 1_000, earnedAt: new Date() },
            ],
        });

        const subA = randomUUID();
        const subB = randomUUID();
        const attached: Array<readonly [string, string | null]> = [];
        await schedulePolarReferralCreditsForRenewal(
            {
                listSubscriptionsForRef: async (accountId) => {
                    if (accountId === transientFail.id) {
                        throw new PolarRequestError('Polar transient 503', 503);
                    }
                    return [makeMonthlySubscription(accountId === healthyA.id ? subA : subB)];
                },
                createReferralDiscount: async () => `disc_${randomUUID().slice(0, 8)}`,
                setReferralDiscount: async (subscriptionId, discountId) => {
                    attached.push([subscriptionId, discountId]);
                },
            },
            plansConfig,
            new Map([
                [healthyA.id, null],
                [transientFail.id, null],
                [healthyB.id, null],
            ]),
            env,
        );

        const [rowA, rowFail, rowB] = await Promise.all([
            db.customerReferralReward.findUniqueOrThrow({ where: { firstOrderId: orderA } }),
            db.customerReferralReward.findUniqueOrThrow({ where: { firstOrderId: orderFail } }),
            db.customerReferralReward.findUniqueOrThrow({ where: { firstOrderId: orderB } }),
        ]);
        expect(rowA.polarDiscountId).toEqual(expect.any(String));
        expect(rowB.polarDiscountId).toEqual(expect.any(String));
        expect(rowFail.polarDiscountId).toBeNull();
        expect(rowFail.state).toBe('qualified');
        expect(attached).toHaveLength(2);
        expect(attached).toEqual(
            expect.arrayContaining([
                [subA, rowA.polarDiscountId],
                [subB, rowB.polarDiscountId],
            ]),
        );

        // Non-PolarRequestError rejects instead of being swallowed.
        await expect(
            schedulePolarReferralCreditsForRenewal(
                {
                    listSubscriptionsForRef: async () => {
                        throw new Error('unexpected_non_polar_error');
                    },
                    createReferralDiscount: async () => randomUUID(),
                    setReferralDiscount: async () => {},
                },
                plansConfig,
                new Map([[transientFail.id, null]]),
                env,
            ),
        ).rejects.toThrow('unexpected_non_polar_error');
    });

    it('preserves empty/zero-referrer fast path and idempotent CAS race winner selection', async () => {
        // 1. Empty referrers map executes 0 DB queries and 0 Polar calls.
        let polarCalls = 0;
        const emptyQueries: Array<Readonly<{ model?: string; action: string }>> = [];
        const stopEmpty = observeSqliteRequests({
            before: ({ model, action }) => {
                emptyQueries.push({ model, action });
            },
        });
        try {
            await schedulePolarReferralCreditsForRenewal(
                {
                    listSubscriptionsForRef: async () => {
                        polarCalls += 1;
                        return [];
                    },
                    createReferralDiscount: async () => {
                        polarCalls += 1;
                        return randomUUID();
                    },
                    setReferralDiscount: async () => {
                        polarCalls += 1;
                    },
                },
                plansConfig,
                new Map(),
                env,
            );
        } finally {
            stopEmpty();
        }
        expect(polarCalls).toBe(0);
        expect(emptyQueries).toHaveLength(0);

        // 2. Zero eligible referrers executes 0 Polar calls.
        const unrewarded = await db.account.create({
            data: { id: randomUUID(), encryptionMode: 'plain', plan: 'max', planSource: 'polar' },
        });
        await schedulePolarReferralCreditsForRenewal(
            {
                listSubscriptionsForRef: async () => {
                    polarCalls += 1;
                    return [];
                },
                createReferralDiscount: async () => {
                    polarCalls += 1;
                    return randomUUID();
                },
                setReferralDiscount: async () => {
                    polarCalls += 1;
                },
            },
            plansConfig,
            new Map([[unrewarded.id, null]]),
            env,
        );
        expect(polarCalls).toBe(0);

        // 3. Idempotent CAS race: concurrent writer wins polarDiscountId; scheduler attaches the winning discount id.
        const racer = await db.account.create({
            data: { id: randomUUID(), encryptionMode: 'plain', plan: 'max', planSource: 'polar' },
        });
        const racerOrderId = randomUUID();
        await db.customerReferralReward.create({
            data: {
                firstOrderId: racerOrderId,
                referrerId: racer.id,
                state: 'qualified',
                friendAmountMinor: 1_900,
                earnedAt: new Date(),
            },
        });
        const winnerDiscountId = `winner_${randomUUID().slice(0, 8)}`;
        const losingDiscountId = `loser_${randomUUID().slice(0, 8)}`;
        const racerSubId = randomUUID();
        const attached: Array<readonly [string, string | null]> = [];

        await schedulePolarReferralCreditsForRenewal(
            {
                listSubscriptionsForRef: async () => [makeMonthlySubscription(racerSubId)],
                createReferralDiscount: async () => {
                    // Simulate concurrent checkout winning the CAS update before updateMany runs.
                    await db.customerReferralReward.update({
                        where: { firstOrderId: racerOrderId },
                        data: { polarDiscountId: winnerDiscountId },
                    });
                    return losingDiscountId;
                },
                setReferralDiscount: async (subscriptionId, discountId) => {
                    attached.push([subscriptionId, discountId]);
                },
            },
            plansConfig,
            new Map([[racer.id, null]]),
            env,
        );

        expect(attached).toEqual([[racerSubId, winnerDiscountId]]);
        await expect(
            db.customerReferralReward.findUniqueOrThrow({ where: { firstOrderId: racerOrderId } }),
        ).resolves.toMatchObject({ polarDiscountId: winnerDiscountId, state: 'qualified' });
    });
});
