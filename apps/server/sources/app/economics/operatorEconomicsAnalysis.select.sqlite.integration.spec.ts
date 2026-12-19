import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
    HomeEconomicsAnalysisV1Schema,
    HomeEconomicsOverviewV1Schema,
    measuredArtifactBytes,
    measuredStorageCost,
} from '@happier-dev/protocol/home/economics';

import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { recordVerifiedPolarOrdersInTx } from '@/app/billing/revenueLedger';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';

import { registerHomeEconomicsRoutes } from './homeEconomicsRoutes';
import { readOperatorEconomicsAnalysis } from './operatorEconomicsAnalysis';
import { readOperatorEconomicsOverview } from './operatorEconomicsRead';

type ObservedQuery = Readonly<{
    model?: string;
    action: string;
    rawSql?: string;
    transactionId?: string;
}>;

async function observeAnalysisCall<T>(run: () => Promise<T>) {
    const queries: ObservedQuery[] = [];
    const stop = observeSqliteRequests({
        before: ({ model, action, rawSql, transactionId }) => {
            queries.push({ model, action, rawSql, transactionId });
        },
    });
    try {
        const captured = await captureSqlTelemetry(run);
        return { ...captured, queries };
    } finally {
        stop();
    }
}

function countTableTouches(queries: readonly ObservedQuery[], table: string): number {
    const pattern = new RegExp(`\\b${table}\\b`, 'i');
    return queries.filter(
        query => query.model === table || (typeof query.rawSql === 'string' && pattern.test(query.rawSql)),
    ).length;
}

async function settleOrder(params: {
    accountId: string;
    day: string;
    currency: string;
    grossCents: number;
    feeCents: number;
}) {
    const { accountId, day, currency, grossCents, feeCents } = params;
    await inTx(tx => recordVerifiedPolarOrdersInTx(tx, [{
        id: randomUUID(),
        customer_id: accountId,
        customer: { external_id: accountId },
        metadata: { reference_id: accountId },
        paid: true,
        status: 'paid',
        net_amount: grossCents,
        currency,
        platform_fee_amount: feeCents,
        platform_fee_currency: currency,
        created_at: `${day}T12:00:00Z`,
    }], accountId, { HAPPIER_PLANS__CONFIG: 'cloud' }));
}

describe('Operator Economics analysis lean query selection (SQLite integration)', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        vi.stubEnv('HAPPIER_SQL_TELEMETRY', '1');
        vi.stubEnv('HAPPIER_SQL_TELEMETRY_FINGERPRINTS', '1');
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-econ-analysis-select-',
            initAuth: false,
            initEncrypt: false,
        });
    }, 600_000);

    afterEach(async () => {
        await harness.resetDbTables([
            () => db.voiceConversation.deleteMany(),
            () => db.accountDailyCostRollup.deleteMany(),
            () => db.operatorFixedCostEntry.deleteMany(),
            () => db.operatorCostRateVersion.deleteMany(),
            () => db.billingRevenueEntry.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    afterAll(async () => {
        vi.unstubAllEnvs();
        if (harness) await harness.close();
    });

    it('eliminates dead cost, fixed-cost, rate, and voice scans on analysis views while preserving exact payloads and auth', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), homeRole: 'owner' } });
        const proAccount = await db.account.create({
            data: { publicKey: randomUUID(), plan: 'pro', createdAt: new Date('2027-01-03T00:00:00Z') },
        });
        const foreignAccount = await db.account.create({
            data: { publicKey: randomUUID(), plan: 'free', createdAt: new Date('2027-02-05T00:00:00Z') },
        });
        const annualAccount = await db.account.create({
            data: { publicKey: randomUUID(), plan: 'pro', createdAt: new Date('2027-01-18T00:00:00Z') },
        });
        const refundedAccount = await db.account.create({
            data: { publicKey: randomUUID(), plan: 'free', createdAt: new Date('2027-02-10T00:00:00Z') },
        });

        const day = '2027-07-14';
        const period = { fromDay: day, toDay: '2027-07-15' };
        const storageMask = measuredArtifactBytes | measuredStorageCost;

        // 1) Paying USD account with storage rollup + uncovered VoiceConversation (late +150c voice).
        await settleOrder({ accountId: proAccount.id, day, currency: 'usd', grossCents: 120, feeCents: 20 });
        await db.accountDailyCostRollup.create({
            data: {
                accountId: proAccount.id,
                dayKey: day,
                artifactBytes: BigInt(2 ** 30),
                storageCents: 75,
                totalCents: 75,
                measuredMask: storageMask,
            },
        });
        await db.voiceConversation.create({
            data: {
                accountId: proAccount.id,
                providerId: 'fixture',
                providerConversationId: randomUUID(),
                durationSeconds: 60,
                createdAt: new Date(`${day}T13:00:00Z`),
                providerUsage: {
                    inputTokens: 750_000,
                    cachedInputTokens: 0,
                    outputTokens: 0,
                    sttAudioBytes: 0,
                    ttsCharacters: 0,
                    llmUsageIncomplete: false,
                },
            },
        });

        // 2) Paying CHF account (incomparable in USD alerts/accounts, counts toward positive revenue).
        await settleOrder({ accountId: foreignAccount.id, day, currency: 'chf', grossCents: 120, feeCents: 20 });

        // 3) Annual amortized revenue covering the period (counts toward positive revenue).
        await db.billingRevenueEntry.create({
            data: {
                id: `polar:order:annual:${randomUUID()}`,
                accountId: annualAccount.id,
                provider: 'polar',
                kind: 'order',
                externalId: randomUUID(),
                grossCents: 12_000,
                feeCents: 600,
                feeEstimated: false,
                netCents: 11_400,
                currency: 'usd',
                occurredAt: new Date('2027-01-01T00:00:00Z'),
                recognitionStartsAt: new Date('2027-01-01T00:00:00Z'),
                recognitionEndsAt: new Date('2028-01-01T00:00:00Z'),
            },
        });

        // 4) Net-zero refunded account (gross 200 - 200 = 0, must NOT count as positive revenue).
        await settleOrder({ accountId: refundedAccount.id, day, currency: 'usd', grossCents: 200, feeCents: 20 });
        await db.billingRevenueEntry.create({
            data: {
                id: `polar:refund:${randomUUID()}`,
                accountId: refundedAccount.id,
                provider: 'polar',
                kind: 'refund',
                externalId: randomUUID(),
                grossCents: -200,
                feeCents: 0,
                feeEstimated: false,
                netCents: -200,
                currency: 'usd',
                occurredAt: new Date(`${day}T16:00:00Z`),
            },
        });

        // 5) Erased account (accountId: null) and out-of-range order (must NOT count).
        await db.billingRevenueEntry.create({
            data: {
                id: `polar:order:erased:${randomUUID()}`,
                accountId: null,
                provider: 'polar',
                kind: 'order',
                externalId: randomUUID(),
                grossCents: 500,
                feeCents: 50,
                feeEstimated: false,
                netCents: 450,
                currency: 'usd',
                occurredAt: new Date(`${day}T10:00:00Z`),
            },
        });
        await settleOrder({ accountId: refundedAccount.id, day: '2027-07-20', currency: 'usd', grossCents: 999, feeCents: 10 });

        // 6) Fixed costs and rate card present in DB to catch any dead queries.
        await db.operatorFixedCostEntry.create({
            data: {
                id: `fixed-${randomUUID()}`,
                monthKey: '2027-07',
                category: 'infrastructure',
                amountCents: 42_000,
                currency: 'usd',
            },
        });
        await db.operatorCostRateVersion.create({
            data: {
                version: 1,
                createdAt: new Date('2027-07-01T00:00:00Z'),
                rates: {
                    v: 1,
                    voice: {
                        inputPerMillionTokens: 2,
                        cachedInputPerMillionTokens: 0,
                        outputPerMillionTokens: 0,
                        sttPerMinute: 0,
                        ttsPerMillionCharacters: 0,
                    },
                    storageUsdPerGiBMonth: 22.5,
                },
            },
        });

        // Full overview reader still returns revenue, voice-corrected costs, fixedCosts, and accountsWithPositiveRevenue = 3.
        const fullOverview = HomeEconomicsOverviewV1Schema.parse(
            await readOperatorEconomicsOverview(period.fromDay, period.toDay),
        );
        expect(fullOverview.accountsWithPositiveRevenue).toBe(3);
        expect(fullOverview.costs).toMatchObject({ voiceCents: 150, storageCents: 75, totalCents: 225 });
        expect(fullOverview.fixedCosts).toEqual([
            { monthKey: '2027-07', category: 'infrastructure', amountCents: 42_000, currency: 'usd' },
        ]);

        // 1. Direct analysis view='overview': single SQL statement, 0 transactions, 0 rollup/fixed-cost/rate/voice queries.
        const overviewAnalysis = await observeAnalysisCall(() =>
            readOperatorEconomicsAnalysis({ ...period, view: 'overview' }, { HAPPIER_PLANS__CONFIG: 'cloud' }),
        );
        expect(overviewAnalysis.result).toEqual({
            view: 'overview',
            accountsWithPositiveRevenue: fullOverview.accountsWithPositiveRevenue,
        });
        expect(overviewAnalysis.summary!.txCount).toBe(0);
        expect(overviewAnalysis.summary!.sqlCount).toBe(1);
        expect(countTableTouches(overviewAnalysis.queries, 'AccountDailyCostRollup')).toBe(0);
        expect(countTableTouches(overviewAnalysis.queries, 'OperatorFixedCostEntry')).toBe(0);
        expect(countTableTouches(overviewAnalysis.queries, 'OperatorCostRateVersion')).toBe(0);
        expect(countTableTouches(overviewAnalysis.queries, 'VoiceConversation')).toBe(0);

        // Date-range filtering parity: empty range returns 0 positive accounts; invalid range throws.
        expect(await readOperatorEconomicsAnalysis({ fromDay: '2026-01-01', toDay: '2026-01-02', view: 'overview' }, { HAPPIER_PLANS__CONFIG: 'cloud' }))
            .toEqual({ view: 'overview', accountsWithPositiveRevenue: 0 });
        await expect(readOperatorEconomicsAnalysis({ fromDay: day, toDay: day, view: 'overview' }, { HAPPIER_PLANS__CONFIG: 'cloud' }))
            .rejects.toThrow('invalid_operator_cost_period');

        // 2. Non-overview analysis views: 0 OperatorFixedCostEntry queries while preserving voice corrections & exact payloads.
        const byPlan = await observeAnalysisCall(() =>
            readOperatorEconomicsAnalysis({ ...period, view: 'byPlan' }, { HAPPIER_PLANS__CONFIG: 'cloud' }),
        );
        expect(countTableTouches(byPlan.queries, 'OperatorFixedCostEntry')).toBe(0);
        expect(byPlan.result).toMatchObject({
            view: 'byPlan',
            groups: expect.arrayContaining([
                expect.objectContaining({
                    key: 'pro',
                    observedAccounts: 2,
                    accountsWithPositiveRevenue: 2,
                    recordedCostCents: 225,
                }),
            ]),
        });

        const cohorts = await observeAnalysisCall(() =>
            readOperatorEconomicsAnalysis({ ...period, view: 'cohorts' }, { HAPPIER_PLANS__CONFIG: 'cloud' }),
        );
        expect(countTableTouches(cohorts.queries, 'OperatorFixedCostEntry')).toBe(0);
        expect(cohorts.result).toMatchObject({
            view: 'cohorts',
            groups: expect.arrayContaining([
                expect.objectContaining({
                    key: '2027-01',
                    observedAccounts: 2,
                    accountsWithPositiveRevenue: 2,
                    recordedCostCents: 225,
                }),
            ]),
        });

        const accounts = await observeAnalysisCall(() =>
            readOperatorEconomicsAnalysis({ ...period, view: 'accounts' }, { HAPPIER_PLANS__CONFIG: 'cloud' }),
        );
        expect(countTableTouches(accounts.queries, 'OperatorFixedCostEntry')).toBe(0);
        expect(accounts.result).toMatchObject({
            view: 'accounts',
            incomparableAccounts: 3,
            accounts: [
                expect.objectContaining({
                    accountId: proAccount.id,
                    paying: true,
                    costCents: 225,
                    netRevenueCents: 100,
                    lossCents: 125,
                    measuredMask: storageMask,
                }),
            ],
        });

        const alerts = await observeAnalysisCall(() =>
            readOperatorEconomicsAnalysis({ ...period, view: 'alerts' }, { HAPPIER_PLANS__CONFIG: 'cloud' }),
        );
        expect(countTableTouches(alerts.queries, 'OperatorFixedCostEntry')).toBe(0);
        expect(alerts.result).toEqual({
            view: 'alerts',
            accountsAboveRevenue: 1,
            payingAccountsAboveRevenue: 1,
            incomparableAccounts: 3,
            accountsWithPartialCosts: 4,
            feesEstimated: false,
        });

        // 3. Real HTTP boundary parity: auth (403 non-owner), input validation (400), and all views (200 + schema).
        const app = createAuthenticatedTestApp();
        registerHomeEconomicsRoutes(app, { HAPPIER_PLANS__CONFIG: 'cloud' });
        try {
            const forbidden = await app.inject({
                method: 'POST',
                url: '/v1/home/economics/analysis',
                headers: { 'x-test-user-id': proAccount.id },
                payload: { ...period, view: 'overview' },
            });
            expect(forbidden.statusCode).toBe(403);
            expect(forbidden.json()).toEqual({ error: 'home_governance_forbidden' });

            const badRange = await app.inject({
                method: 'POST',
                url: '/v1/home/economics/analysis',
                headers: { 'x-test-user-id': owner.id },
                payload: { fromDay: '2027-07-15', toDay: '2027-07-14', view: 'overview' },
            });
            expect(badRange.statusCode).toBe(400);
            expect(badRange.json()).toEqual({ error: 'invalid_home_input' });

            const httpOverview = await observeAnalysisCall(() =>
                app.inject({
                    method: 'POST',
                    url: '/v1/home/economics/analysis',
                    headers: { 'x-test-user-id': owner.id },
                    payload: { ...period, view: 'overview' },
                }),
            );
            expect(httpOverview.result.statusCode, httpOverview.result.body).toBe(200);
            expect(HomeEconomicsAnalysisV1Schema.parse(httpOverview.result.json())).toEqual({
                view: 'overview',
                accountsWithPositiveRevenue: 3,
            });
            expect(countTableTouches(httpOverview.queries, 'AccountDailyCostRollup')).toBe(0);
            expect(countTableTouches(httpOverview.queries, 'OperatorFixedCostEntry')).toBe(0);
            expect(countTableTouches(httpOverview.queries, 'VoiceConversation')).toBe(0);
        } finally {
            await app.close();
        }
    });
});
