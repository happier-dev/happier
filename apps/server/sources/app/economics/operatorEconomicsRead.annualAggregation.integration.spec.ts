import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { PENDING_POLAR_REFUND_REVERSAL, recordVerifiedPolarOrdersInTx } from '@/app/billing/revenueLedger';
import { db, initDbPglite, shutdownDbPglite } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { openPgliteDatabase } from '@/storage/openPgliteDatabase';
import { applyEnvValues, restoreEnv, snapshotEnv } from '@/testkit/env';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observePrismaRequests } from '@/testkit/observeSqliteRequests';

import { applyPostgresMigrations } from '../../../scripts/prismaMigrations';
import { dayBounds, isErasedEconomicsAccountId } from './operatorCosts';
import { readOperatorEconomicsOverview, readOperatorEconomicsPeriod } from './operatorEconomicsRead';
import { recognizedRevenuePeriod } from './revenueRecognitionPeriod';

type ProviderKind = 'sqlite' | 'pglite';

type RevenueRow = Readonly<{
    accountId: string | null;
    currency: string;
    grossCents: number;
    feeCents: number;
    netCents: number;
    feeEstimated: boolean;
}>;

const cloudPlansEnv: NodeJS.ProcessEnv = {
    HAPPIER_PLANS__CONFIG: 'cloud',
    HAPPIER_FEATURE_PLANS__ENABLED: 'true',
};

function resultRowCount(result: unknown): number {
    if (Array.isArray(result)) return result.length;
    if (result && typeof result === 'object' && 'rows' in result && Array.isArray((result as { rows: unknown[] }).rows)) {
        return (result as { rows: unknown[] }).rows.length;
    }
    return -1;
}

/** Reference JS implementation using canonical `recognizedRevenuePeriod` on every DB row. */
async function computeReferenceRevenue(
    fromDay: string,
    toDay: string,
    accountId: string | null | undefined,
): Promise<RevenueRow[]> {
    const start = dayBounds(fromDay).start;
    const end = dayBounds(toDay).start;
    const overview = accountId === null;
    const accountWhere = accountId ? { accountId } : {};

    const rows = await db.billingRevenueEntry.findMany({
        where: {
            kind: { not: PENDING_POLAR_REFUND_REVERSAL },
            ...accountWhere,
            OR: [
                { recognitionEndsAt: null, occurredAt: { gte: start, lt: end } },
                { recognitionEndsAt: { gt: start }, recognitionStartsAt: { lt: end } },
            ],
        },
        select: {
            accountId: true,
            currency: true,
            feeEstimated: true,
            grossCents: true,
            feeCents: true,
            netCents: true,
            recognitionStartsAt: true,
            recognitionEndsAt: true,
        },
    });

    const totals = new Map<string, RevenueRow>();
    for (const row of rows) {
        const visibleId = overview
            ? null
            : row.accountId !== null && isErasedEconomicsAccountId(row.accountId)
                ? null
                : row.accountId;
        const recognize = row.recognitionStartsAt && row.recognitionEndsAt
            ? recognizedRevenuePeriod(row, start, end)
            : (amount: number) => amount;
        const key = `${visibleId ?? ''}\0${row.currency}`;
        const prev = totals.get(key);
        totals.set(key, {
            accountId: visibleId,
            currency: row.currency,
            grossCents: (prev?.grossCents ?? 0) + recognize(row.grossCents),
            feeCents: (prev?.feeCents ?? 0) + recognize(row.feeCents),
            netCents: (prev?.netCents ?? 0) + recognize(row.netCents),
            feeEstimated: (prev?.feeEstimated ?? false) || row.feeEstimated,
        });
    }
    return [...totals.values()].sort((a, b) =>
        (a.accountId ?? '').localeCompare(b.accountId ?? '') || a.currency.localeCompare(b.currency));
}

function sortRevenueRows<T extends { accountId?: string | null; currency: string }>(rows: readonly T[]): T[] {
    return [...rows].sort((a, b) =>
        (a.accountId ?? '').localeCompare(b.accountId ?? '') || a.currency.localeCompare(b.currency));
}

async function observeEconomicsCall<T>(run: () => Promise<T>): Promise<{
    result: T;
    txMaxInFlight: number;
    annualFindManyCalls: number;
    annualQueryRowsMaterialized: number;
    annualRawSqls: string[];
}> {
    const inFlightByTx = new Map<string, number>();
    let txMaxInFlight = 0;
    let annualFindManyCalls = 0;
    let annualQueryRowsMaterialized = 0;
    const annualRawSqls: string[] = [];

    const stop = observePrismaRequests(db, {
        before: ({ transactionId }) => {
            if (!transactionId) return;
            const next = (inFlightByTx.get(transactionId) ?? 0) + 1;
            inFlightByTx.set(transactionId, next);
            if (next > txMaxInFlight) txMaxInFlight = next;
        },
        after: ({ model, action, args, rawSql, transactionId }, result) => {
            if (transactionId) {
                const remaining = (inFlightByTx.get(transactionId) ?? 1) - 1;
                if (remaining <= 0) inFlightByTx.delete(transactionId);
                else inFlightByTx.set(transactionId, remaining);
            }
            const sqlText = typeof rawSql === 'string'
                ? rawSql
                : typeof args === 'object' && args !== null && 'query' in args && typeof (args as { query?: unknown }).query === 'string'
                    ? (args as { query: string }).query
                    : undefined;
            if (model === 'BillingRevenueEntry' && action === 'findMany') {
                annualFindManyCalls += 1;
                const count = resultRowCount(result);
                if (count < 0) throw new Error(`Unexpected findMany result shape: ${typeof result}`);
                annualQueryRowsMaterialized += count;
            }
            if (action === 'queryRaw' && typeof sqlText === 'string' && sqlText.includes('BillingRevenueEntry')) {
                annualRawSqls.push(sqlText);
                const count = resultRowCount(result);
                if (count < 0) throw new Error(`Unexpected queryRaw result shape: ${typeof result}`);
                annualQueryRowsMaterialized += count;
            }
        },
    });
    try {
        const result = await run();
        return { result, txMaxInFlight, annualFindManyCalls, annualQueryRowsMaterialized, annualRawSqls };
    } finally {
        stop();
    }
}

async function setupProvider(provider: ProviderKind): Promise<() => Promise<void>> {
    if (provider === 'sqlite') {
        const harness: LightSqliteHarness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-econ-annual-sqlite-',
            initAuth: false,
            initEncrypt: false,
        });
        return async () => {
            await harness.close();
        };
    }

    const envBackup = snapshotEnv();
    const dataDir = await mkdtemp(join(tmpdir(), 'happier-econ-annual-pglite-'));
    try {
        const pgliteDir = join(dataDir, 'pglite');
        const migrator = await openPgliteDatabase(pgliteDir);
        try {
            await applyPostgresMigrations({
                db: migrator,
                migrationsDir: resolve(process.cwd(), 'prisma/migrations'),
            });
        } finally {
            await migrator.close();
        }
        applyEnvValues({
            HAPPIER_DB_PROVIDER: 'pglite',
            HAPPY_DB_PROVIDER: 'pglite',
            HAPPIER_SERVER_LIGHT_DATA_DIR: dataDir,
            HAPPY_SERVER_LIGHT_DATA_DIR: dataDir,
            HAPPIER_SERVER_LIGHT_DB_DIR: undefined,
            HAPPY_SERVER_LIGHT_DB_DIR: undefined,
        });
        await initDbPglite();
        await db.$connect();
    } catch (error) {
        await shutdownDbPglite().catch(() => {});
        restoreEnv(envBackup);
        await rm(dataDir, { recursive: true, force: true });
        throw error;
    }

    return async () => {
        try {
            await shutdownDbPglite();
        } finally {
            restoreEnv(envBackup);
            await rm(dataDir, { recursive: true, force: true });
        }
    };
}

describe.each(['sqlite', 'pglite'] as const)('operatorEconomicsRead annual SQL aggregation & tx serialization (%s)', (provider) => {
    let teardown: (() => Promise<void>) | undefined;

    beforeAll(async () => {
        teardown = await setupProvider(provider);
    }, 180_000);

    afterEach(async () => {
        await db.billingRevenueEntry.deleteMany();
        await db.accountDailyCostRollup.deleteMany();
        await db.operatorFixedCostEntry.deleteMany();
        await db.operatorCostRateVersion.deleteMany();
        await db.account.deleteMany();
    });

    afterAll(async () => {
        await teardown?.();
    }, 60_000);

    it('serializes interactive tx queries (maxInFlight=1), bounds Overview annual rows (50+ -> <=2), and matches JS recognizedRevenuePeriod cent-for-cent', async () => {
        // Account IDs must satisfy `isAccountIdForStorageKey` (UUID or cuid) for `recordVerifiedPolarOrdersInTx`.
        const accountIds = Array.from({ length: 50 }, () => randomUUID());
        await db.account.createMany({
            data: accountIds.map(id => ({ id, publicKey: `pk-${id}` })),
        });

        // Record 50 annual Plus orders across 50 Accounts & 2 currencies (usd, eur) through the real Polar ledger producer.
        const termTemplates: ReadonlyArray<Readonly<{ start: string; end: string; gross: number; fee?: number }>> = [
            // Exact month-start standard yearly Plus
            { start: '2026-03-01T00:00:00.000Z', end: '2027-03-01T00:00:00.000Z', gross: 6900, fee: 235 },
            // Month-end clamping (Jan 31 -> Feb 28 -> Mar 31) with mid-day ms timestamp
            { start: '2026-01-31T15:30:45.123Z', end: '2027-01-31T15:30:45.123Z', gross: 7999, fee: 311 },
            // Odd cent amounts that hit half-cent ties across 12 months
            { start: '2026-01-01T00:00:00.000Z', end: '2027-01-01T00:00:00.000Z', gross: 1001, fee: 33 },
            // 1ms after midnight boundary sensitivity
            { start: '2026-03-01T00:00:00.001Z', end: '2027-03-01T00:00:00.001Z', gross: 12345 },
            // Mid-month overlap ending inside next year
            { start: '2026-02-15T18:22:10.750Z', end: '2027-02-15T18:22:10.750Z', gross: 9900, fee: 405 },
        ];

        for (let i = 0; i < accountIds.length; i += 1) {
            const accountId = accountIds[i]!;
            const template = termTemplates[i % termTemplates.length]!;
            const currency = i < 30 ? 'usd' : 'eur';
            const orderId = `annual-order-${i}-${randomUUID().slice(0, 8)}`;
            const order = {
                id: orderId,
                status: 'paid',
                paid: true,
                net_amount: template.gross + (i % 7),
                ...(template.fee !== undefined ? { platform_fee_amount: template.fee + (i % 3), platform_fee_currency: currency } : {}),
                currency,
                created_at: template.start,
                billing_reason: 'subscription_create',
                subscription_id: `sub-${orderId}`,
                product_id: 'yearly-plus-product',
                product: { metadata: { happier_kind: 'plus', happier_interval: 'year' } },
                customer: { external_id: accountId },
                metadata: { reference_id: accountId },
                items: [{ amount: template.gross + (i % 7), start_timestamp: template.start, end_timestamp: template.end }],
            };
            await inTx(tx => recordVerifiedPolarOrdersInTx(tx, [order], accountId, cloudPlansEnv));
        }

        // Also add non-annual orders, a pending refund reversal (must be excluded), and an out-of-window annual entry.
        await db.billingRevenueEntry.createMany({
            data: [
                {
                    id: `one-time-usd-${randomUUID()}`,
                    accountId: accountIds[0]!,
                    provider: 'polar',
                    kind: 'order',
                    externalId: 'one-time-usd',
                    grossCents: 1500,
                    feeCents: 60,
                    feeEstimated: false,
                    netCents: 1440,
                    currency: 'usd',
                    occurredAt: new Date('2026-03-10T12:00:00.000Z'),
                },
                {
                    id: `pending-reversal-${randomUUID()}`,
                    accountId: accountIds[1]!,
                    provider: 'polar',
                    kind: PENDING_POLAR_REFUND_REVERSAL,
                    externalId: 'pending-reversal',
                    grossCents: 5000,
                    feeCents: 0,
                    feeEstimated: true,
                    netCents: 5000,
                    currency: 'usd',
                    occurredAt: new Date('2026-03-01T00:00:00.000Z'),
                    recognitionStartsAt: new Date('2026-03-01T00:00:00.000Z'),
                    recognitionEndsAt: new Date('2027-03-01T00:00:00.000Z'),
                },
                {
                    id: `out-of-window-${randomUUID()}`,
                    accountId: accountIds[2]!,
                    provider: 'polar',
                    kind: 'order',
                    externalId: 'out-of-window',
                    grossCents: 8800,
                    feeCents: 200,
                    feeEstimated: false,
                    netCents: 8600,
                    currency: 'eur',
                    occurredAt: new Date('2027-04-01T00:00:00.000Z'),
                    recognitionStartsAt: new Date('2027-04-01T00:00:00.000Z'),
                    recognitionEndsAt: new Date('2028-04-01T00:00:00.000Z'),
                },
            ],
        });

        const fromDay = '2026-03-01';
        const toDay = '2026-04-01';

        // Precondition: all 50 verified Polar annual Plus orders are persisted and active in the window.
        expect(await db.billingRevenueEntry.count({
            where: {
                recognitionEndsAt: { gt: dayBounds(fromDay).start },
                recognitionStartsAt: { lt: dayBounds(toDay).start },
                kind: { not: PENDING_POLAR_REFUND_REVERSAL },
            },
        })).toBe(50);

        const observedOverview = await observeEconomicsCall(() => readOperatorEconomicsOverview(fromDay, toDay));
        const referenceOverview = (await computeReferenceRevenue(fromDay, toDay, null))
            .map(({ accountId: _accountId, ...totals }) => totals);

        expect(referenceOverview.map(row => row.currency)).toEqual(['eur', 'usd']);
        expect(referenceOverview.every(row => row.grossCents > 0)).toBe(true);

        // Cent-exact byte-identical parity on Overview
        expect(sortRevenueRows(observedOverview.result.revenue)).toEqual(referenceOverview);

        // Prisma 7 interactive-TX invariant + bounded Overview row materialization
        expect.soft(observedOverview.txMaxInFlight, `[${provider}] txMaxInFlight on Overview`).toBe(1);
        expect.soft(observedOverview.annualFindManyCalls, `[${provider}] BillingRevenueEntry.findMany calls on Overview`).toBe(0);
        expect.soft(
            observedOverview.annualQueryRowsMaterialized,
            `[${provider}] annual rows materialized on Overview (50 annual orders across 2 currencies)`,
        ).toBe(2);

        // Annual SQL must materialize its CTE stages so engines cannot inline chained expressions into an exponential AST.
        expect(observedOverview.annualRawSqls.length, `[${provider}] annual SQL query count`).toBe(1);
        expect(observedOverview.annualRawSqls[0], `[${provider}] annual SQL uses MATERIALIZED CTEs`).toContain('AS MATERIALIZED');

        // Period reads (full + per-Account) also serialize tx awaits and match reference JS cent-for-cent
        const observedFullPeriod = await observeEconomicsCall(() => readOperatorEconomicsPeriod(fromDay, toDay));
        expect(observedFullPeriod.txMaxInFlight).toBe(1);
        expect(sortRevenueRows(observedFullPeriod.result.revenue))
            .toEqual(await computeReferenceRevenue(fromDay, toDay, undefined));

        const observedSingleAccount = await observeEconomicsCall(() =>
            readOperatorEconomicsPeriod(fromDay, toDay, accountIds[1]!),
        );
        expect(observedSingleAccount.txMaxInFlight).toBe(1);
        expect(sortRevenueRows(observedSingleAccount.result.revenue))
            .toEqual(await computeReferenceRevenue(fromDay, toDay, accountIds[1]!));
    });

    it('matches JS recognizedRevenuePeriod across half-cent ties, negative amounts, leap years, month-end clamping, ms boundaries, and 12-month telescoping', async () => {
        const accounts = Array.from({ length: 4 }, (_, i) => `acc-edge-${i}-${randomUUID().slice(0, 6)}`);
        await db.account.createMany({
            data: accounts.map(id => ({ id, publicKey: `pk-${id}` })),
        });

        // Deliberately craft half-cent ties (0.5, 1.5, 2.5, 3.5, 4.5, -0.5, -1.5, -2.5),
        // leap-year Feb 29 spans, Jan 31 clamping, 1ms offset boundaries, 0-cent overlaps, and erased accounts.
        await db.billingRevenueEntry.createMany({
            data: [
                // Exact half-cent positive ties at 6/12 = 0.5: 1*0.5=0.5->1, 3*0.5=1.5->2, 5*0.5=2.5->3 (PG banker's ROUND would give 2!)
                {
                    id: `tie-pos-1-${randomUUID()}`, accountId: accounts[0]!, provider: 'polar', kind: 'order', externalId: 'tie-pos-1',
                    grossCents: 1, feeCents: 3, feeEstimated: false, netCents: 5, currency: 'usd',
                    occurredAt: new Date('2026-01-01T00:00:00.000Z'),
                    recognitionStartsAt: new Date('2026-01-01T00:00:00.000Z'),
                    recognitionEndsAt: new Date('2027-01-01T00:00:00.000Z'),
                },
                {
                    id: `tie-pos-2-${randomUUID()}`, accountId: accounts[1]!, provider: 'polar', kind: 'order', externalId: 'tie-pos-2',
                    grossCents: 7, feeCents: 9, feeEstimated: false, netCents: 11, currency: 'usd',
                    occurredAt: new Date('2026-01-01T00:00:00.000Z'),
                    recognitionStartsAt: new Date('2026-01-01T00:00:00.000Z'),
                    recognitionEndsAt: new Date('2027-01-01T00:00:00.000Z'),
                },
                // Exact half-cent negative ties at 6/12 = 0.5: -1*0.5->-1, -3*0.5->-2, -5*0.5->-3 (half-away-from-zero)
                {
                    id: `tie-neg-1-${randomUUID()}`, accountId: accounts[2]!, provider: 'polar', kind: 'refund', externalId: 'tie-neg-1',
                    grossCents: -1, feeCents: -3, feeEstimated: false, netCents: -5, currency: 'eur',
                    occurredAt: new Date('2026-01-01T00:00:00.000Z'),
                    recognitionStartsAt: new Date('2026-01-01T00:00:00.000Z'),
                    recognitionEndsAt: new Date('2027-01-01T00:00:00.000Z'),
                },
                // Leap year Feb 29 -> Feb 28 next year with sub-second ms
                {
                    id: `leap-feb29-${randomUUID()}`, accountId: accounts[0]!, provider: 'polar', kind: 'order', externalId: 'leap-feb29',
                    grossCents: 6900, feeCents: 217, feeEstimated: false, netCents: 6683, currency: 'chf',
                    occurredAt: new Date('2024-02-29T12:34:56.789Z'),
                    recognitionStartsAt: new Date('2024-02-29T12:34:56.789Z'),
                    recognitionEndsAt: new Date('2025-02-28T12:34:56.789Z'),
                },
                // Leap year Jan 31 clamping across Feb 29 (29-day Feb)
                {
                    id: `leap-jan31-${randomUUID()}`, accountId: accounts[1]!, provider: 'polar', kind: 'order', externalId: 'leap-jan31',
                    grossCents: 9997, feeCents: 301, feeEstimated: false, netCents: 9696, currency: 'chf',
                    occurredAt: new Date('2024-01-31T23:59:59.999Z'),
                    recognitionStartsAt: new Date('2024-01-31T23:59:59.999Z'),
                    recognitionEndsAt: new Date('2025-01-31T23:59:59.999Z'),
                },
                // Non-leap Jan 31 clamping across Feb 28 (28-day Feb) + erased accountId (null)
                {
                    id: `nonleap-jan31-erased-${randomUUID()}`, accountId: null, provider: 'polar', kind: 'order', externalId: 'nonleap-jan31',
                    grossCents: 4999, feeCents: 0, feeEstimated: true, netCents: 4999, currency: 'usd',
                    occurredAt: new Date('2026-01-31T23:59:59.999Z'),
                    recognitionStartsAt: new Date('2026-01-31T23:59:59.999Z'),
                    recognitionEndsAt: new Date('2027-01-31T23:59:59.999Z'),
                },
                // 1ms after midnight boundary sensitivity + 0-cent single-day overlap preserving feeEstimated
                {
                    id: `ms-boundary-${randomUUID()}`, accountId: accounts[3]!, provider: 'polar', kind: 'order', externalId: 'ms-boundary',
                    grossCents: 1, feeCents: 0, feeEstimated: true, netCents: 1, currency: 'gbp',
                    occurredAt: new Date('2026-03-01T00:00:00.001Z'),
                    recognitionStartsAt: new Date('2026-03-01T00:00:00.001Z'),
                    recognitionEndsAt: new Date('2027-03-01T00:00:00.001Z'),
                },
            ],
        });

        const windows: ReadonlyArray<readonly [string, string]> = [
            // Exact half-year (6/12 = 0.5) hitting 0.5, 1.5, 2.5, 3.5, 4.5, -0.5, -1.5, -2.5 ties
            ['2026-01-01', '2026-07-01'],
            // Second half of year
            ['2026-07-01', '2027-01-01'],
            // Leap year Feb 2024 (29 days) + partial mid-month windows
            ['2024-02-01', '2024-03-01'],
            ['2024-02-15', '2024-03-15'],
            ['2024-02-28', '2024-03-02'],
            ['2024-01-01', '2025-03-01'],
            // Non-leap Feb 2026 (28 days) + 1ms boundary window + single-day 0-cent overlap
            ['2026-02-01', '2026-03-01'],
            ['2026-03-01', '2026-04-01'],
            ['2026-03-01', '2026-03-02'],
            ['2026-01-01', '2027-04-01'],
        ];

        for (const [fromDay, toDay] of windows) {
            const overview = await readOperatorEconomicsOverview(fromDay, toDay);
            const expectedOverview = (await computeReferenceRevenue(fromDay, toDay, null))
                .map(({ accountId: _accountId, ...totals }) => totals);
            expect(sortRevenueRows(overview.revenue), `[${provider}] overview ${fromDay}..${toDay}`).toEqual(expectedOverview);

            const fullPeriod = await readOperatorEconomicsPeriod(fromDay, toDay);
            const expectedPeriod = await computeReferenceRevenue(fromDay, toDay, undefined);
            expect(sortRevenueRows(fullPeriod.revenue), `[${provider}] period ${fromDay}..${toDay}`)
                .toEqual(expectedPeriod);
            // One Account paying in two currencies counts once; erased Accounts and refunds never count.
            expect(overview.accountsWithPositiveRevenue, `[${provider}] paying Accounts ${fromDay}..${toDay}`)
                .toBe(new Set(expectedPeriod.filter(row => row.accountId !== null && row.grossCents > 0)
                    .map(row => row.accountId)).size);
        }

        // Verify exact 12-month telescoping sum across 2026-01-01..2027-04-01 equals full-period receipt sum.
        const monthEdges = [
            '2026-01-01', '2026-02-01', '2026-03-01', '2026-04-01', '2026-05-01', '2026-06-01',
            '2026-07-01', '2026-08-01', '2026-09-01', '2026-10-01', '2026-11-01', '2026-12-01',
            '2027-01-01', '2027-02-01', '2027-03-01', '2027-04-01',
        ];
        const summedByCurrency = new Map<string, { grossCents: number; feeCents: number; netCents: number }>();
        for (let m = 0; m < monthEdges.length - 1; m += 1) {
            const monthly = await readOperatorEconomicsOverview(monthEdges[m]!, monthEdges[m + 1]!);
            for (const row of monthly.revenue) {
                const prev = summedByCurrency.get(row.currency) ?? { grossCents: 0, feeCents: 0, netCents: 0 };
                summedByCurrency.set(row.currency, {
                    grossCents: prev.grossCents + row.grossCents,
                    feeCents: prev.feeCents + row.feeCents,
                    netCents: prev.netCents + row.netCents,
                });
            }
        }
        const wholeSpan = await readOperatorEconomicsOverview('2026-01-01', '2027-04-01');
        for (const row of wholeSpan.revenue) {
            expect(summedByCurrency.get(row.currency), `[${provider}] telescoping sum for ${row.currency}`).toEqual({
                grossCents: row.grossCents,
                feeCents: row.feeCents,
                netCents: row.netCents,
            });
        }
    });
});
