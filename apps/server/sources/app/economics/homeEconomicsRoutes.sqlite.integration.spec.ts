import { randomUUID } from 'node:crypto';

import { HAPPIER_CLOUD_PLANS_CONFIG_V1 } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import {
    HomeEconomicsAnalysisV1Schema, HomeEconomicsCsvV1Schema, HomeEconomicsOverviewV1Schema,
    HomeEconomicsPeriodV1Schema, HomeEconomicsRatesV1Schema, measuredArtifactBytes, measuredStorageCost, measuredVoice,
} from '@happier-dev/protocol/home/economics';
import {
    HOME_ECONOMICS_ANALYSIS_READ_ACTION_ID_V1,
    HOME_ECONOMICS_OVERVIEW_READ_ACTION_ID_V1,
    HOME_ECONOMICS_PERIOD_READ_ACTION_ID_V1,
    HOME_ECONOMICS_RATES_READ_ACTION_ID_V1,
} from '@happier-dev/protocol/home/governance';

import { registerRemoteMcpRoutes } from '@/app/api/routes/mcp/registerRemoteMcpRoutes';
import { readRemoteMcpTestResponse, remoteMcpTestRequest } from '@/app/api/routes/mcp/remoteMcpTestWire';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { auth } from '@/app/auth/auth';
import { recordVerifiedPolarOrdersInTx } from '@/app/billing/revenueLedger';
import { inTx } from '@/storage/inTx';
import { db } from '@/storage/db';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { plainPrivateLabel } from '@/testkit/privateLabelFixture';
import { hostedRealtimeBridgeProviderId } from '@/voice/providers/hostedRealtimeBridge';
import { registerHomeEconomicsRoutes } from './homeEconomicsRoutes';
import { refreshPriorDayVoiceCosts } from './operatorCosts';

async function settleOrder(params: {
    accountId: string; day: string; currency: string; grossCents: number; feeCents: number; productKind?: string; productId?: string;
}) {
    const { accountId, day, currency, grossCents, feeCents, productKind, productId } = params;
    await inTx(tx => recordVerifiedPolarOrdersInTx(tx, [{
        id: randomUUID(), customer_id: accountId, customer: { external_id: accountId },
        metadata: { reference_id: accountId }, paid: true, status: 'paid',
        net_amount: grossCents, currency, platform_fee_amount: feeCents, platform_fee_currency: currency,
        created_at: `${day}T12:00:00Z`,
        ...(productId ? { product_id: productId } : {}),
        ...(productKind ? { product: { metadata: { happier_kind: productKind } } } : {}),
    }], accountId, { HAPPIER_PLANS__CONFIG: 'cloud' }));
}

describe('owner Economics period read on SQLite', () => {
    let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
    beforeAll(async () => {
        harness = await createDatabaseIntegrationHarness({ tempDirPrefix: 'happier-economics-route-', initAuth: true, initEncrypt: true });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    it('shows the request count of the selected Hosted call and leaves legacy counts unknown', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), homeRole: 'owner' } });
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const totals = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0,
            sttAudioBytes: 0, ttsCharacters: 0, llmUsageIncomplete: false };
        const settled = await Promise.all([2, 0, undefined].map(modelRequestCount => db.voiceConversation.create({ data: {
            accountId: account.id, providerId: hostedRealtimeBridgeProviderId, providerConversationId: randomUUID(), durationSeconds: 30,
            createdAt: new Date('2027-09-14T13:00:00Z'),
            providerUsage: { ...totals, ...(modelRequestCount === undefined ? {} : { modelRequestCount }) },
        } })));
        const app = createAuthenticatedTestApp();
        registerHomeEconomicsRoutes(app, { HAPPIER_PLANS__CONFIG: 'cloud' });
        const read = (voiceConversationId: string, actorId = owner.id, accountId = account.id) => app.inject({
            method: 'POST', url: '/v1/home/economics/period', headers: { 'x-test-user-id': actorId },
            payload: { fromDay: '2027-09-14', toDay: '2027-09-15', accountId, voiceConversationId },
        });
        try {
            for (const [index, call] of settled.entries()) {
                const result = await read(call.id);
                expect(result.statusCode, result.body).toBe(200);
                expect(HomeEconomicsPeriodV1Schema.parse(result.json())).toMatchObject({
                    voiceConversation: { modelRequestCount: [2, 0, null][index] },
                });
            }
            expect((await read(settled[0]!.id, account.id)).statusCode).toBe(403);
            expect((await read(settled[0]!.id, owner.id, owner.id)).json()).toMatchObject({ voiceConversation: null });
        } finally {
            await app.close();
        }
    });

    it('carries settled revenue, Voice and measured storage from period analysis to Account detail and CSV', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), homeRole: 'owner' } });
        const account = await db.account.create({ data: {
            publicKey: randomUUID(), plan: 'pro', createdAt: new Date('2027-01-03T00:00:00Z'),
        } });
        const foreign = await db.account.create({ data: { publicKey: randomUUID(), createdAt: new Date('2027-02-04T00:00:00Z') } });
        const day = '2027-07-14';
        const period = { fromDay: day, toDay: '2027-07-15' };
        const env = { HAPPIER_PLANS__CONFIG: 'cloud' };
        const storageMask = measuredArtifactBytes | measuredStorageCost;
        await settleOrder({ accountId: account.id, day, currency: 'usd', grossCents: 120, feeCents: 20 });
        // The closed day already has a storage observation. Voice can settle later than that snapshot.
        await db.accountDailyCostRollup.create({ data: {
            accountId: account.id, dayKey: day, artifactBytes: BigInt(2 ** 30),
            storageCents: 75, totalCents: 75, measuredMask: storageMask,
        } });
        await db.voiceConversation.create({ data: {
            accountId: account.id, providerId: 'fixture', providerConversationId: randomUUID(), durationSeconds: 60,
            createdAt: new Date(`${day}T13:00:00Z`), providerUsage: {
                inputTokens: 750_000, cachedInputTokens: 0, outputTokens: 0,
                sttAudioBytes: 0, ttsCharacters: 0, llmUsageIncomplete: false,
            },
        } });
        const rate = await db.operatorCostRateVersion.create({ data: {
            version: 1, createdAt: new Date('2027-07-01T00:00:00Z'), rates: {
                v: 1, voice: { inputPerMillionTokens: 2, cachedInputPerMillionTokens: 0,
                    outputPerMillionTokens: 0, sttPerMinute: 0, ttsPerMillionCharacters: 0 }, storageUsdPerGiBMonth: 22.5,
            },
        } });
        const app = createAuthenticatedTestApp();
        registerHomeEconomicsRoutes(app, env);
        const request = (operation: string, payload: object, actorId = owner.id) => app.inject({
            method: 'POST', url: `/v1/home/economics/${operation}`, headers: { 'x-test-user-id': actorId }, payload,
        });
        const read = async (operation: string, payload: object = period) => {
            const response = await request(operation, payload);
            expect(response.statusCode, response.body).toBe(200);
            return response.json();
        };
        try {
            const cold = HomeEconomicsOverviewV1Schema.parse(await read('overview'));
            expect(cold.costs).toMatchObject({ voiceCents: 150, storageCents: 75, totalCents: 225, measuredMask: storageMask });
            await refreshPriorDayVoiceCosts(env, day);
            const complete = HomeEconomicsOverviewV1Schema.parse(await read('overview'));
            expect(complete.costs?.measuredMask).toBe(storageMask | measuredVoice);
            expect(complete.accountsWithPositiveRevenue).toBe(1);

            await settleOrder({ accountId: foreign.id, day, currency: 'chf', grossCents: 120, feeCents: 20 });
            const missing = HomeEconomicsOverviewV1Schema.parse(await read('overview'));
            expect(missing.revenue).toEqual([
                { currency: 'chf', grossCents: 120, feeCents: 20, netCents: 100, feeEstimated: false },
                { currency: 'usd', grossCents: 120, feeCents: 20, netCents: 100, feeEstimated: false },
            ]);
            expect(missing.accountsWithPositiveRevenue).toBe(2);

            const analyze = async (view: string) => HomeEconomicsAnalysisV1Schema.parse(await read('analysis', { ...period, view }));
            expect(await analyze('overview')).toEqual({ view: 'overview', accountsWithPositiveRevenue: 2 });
            expect(await analyze('accounts')).toMatchObject({ view: 'accounts', incomparableAccounts: 1, accounts: [{
                accountId: account.id, costCents: 225, netRevenueCents: 100, lossCents: 125,
                measuredMask: storageMask | measuredVoice,
            }] });
            expect((await request('analysis', { ...period, view: 'accounts' }, account.id)).statusCode).toBe(403);
            expect(await analyze('alerts')).toMatchObject({ view: 'alerts', accountsAboveRevenue: 1,
                payingAccountsAboveRevenue: 1, incomparableAccounts: 1, accountsWithPartialCosts: 1 });
            for (const [view, key] of [['byPlan', 'pro'], ['cohorts', '2027-01']] as const) {
                expect(await analyze(view)).toMatchObject({ groups: expect.arrayContaining([expect.objectContaining({
                    key, observedAccounts: 1, accountsWithPositiveRevenue: 1, recordedCostCents: 225, costsPartial: false,
                    revenue: [{ currency: 'usd', grossCents: 120, feeCents: 20, netCents: 100, feeEstimated: false }],
                })]) });
            }
            expect(missing.costs).toMatchObject({ totalCents: 225, measuredMask: 0 });
            // Export before opening detail so the period CSV must populate both Accounts independently.
            const { fileName, csv } = HomeEconomicsCsvV1Schema.parse(await read('csv'));
            expect(fileName).toBe('economics-2027-07-14-to-2027-07-15.csv');
            const [header, ...lines] = csv.trimEnd().split('\n');
            const columns = header.split(',');
            const exportRows = lines.map(line => {
                const cells = line.split(',');
                return Object.fromEntries(columns.map((column, index) => [column, cells[index]]));
            });
            expect(exportRows).toEqual(expect.arrayContaining([
                expect.objectContaining({ accountId: account.id, currency: 'usd', netCents: '100', voiceCents: '150', storageCents: '75', totalCostCents: '225' }),
                expect.objectContaining({ accountId: foreign.id, currency: 'chf', netCents: '100', voiceCents: '', storageCents: '', totalCostCents: '' }),
            ]));
            const detail = HomeEconomicsPeriodV1Schema.parse(await read('period', { ...period, accountId: account.id }));
            expect(detail).toMatchObject({
                revenue: [{ accountId: account.id, currency: 'usd', netCents: 100 }],
                costs: [{ accountId: account.id, voiceCents: 150, storageCents: 75, totalCents: 225 }],
            });
            let rollupWrites = 0;
            const stop = observeSqliteRequests({ before: ({ model, action, rawSql }) => {
                if ((model === 'AccountDailyCostRollup' && action !== 'findMany')
                    || (action === 'executeRaw' && /^\s*UPDATE\s+"AccountDailyCostRollup"/i.test(rawSql ?? ''))) {
                    rollupWrites++;
                }
            } });
            await refreshPriorDayVoiceCosts(env, day).finally(stop);
            expect(await read('overview')).toEqual(missing);
            expect(rollupWrites).toBe(0);
        } finally {
            try { await app.close(); }
            finally { await db.operatorCostRateVersion.delete({ where: { version: rate.version } }); }
        }
    });

    it('serves account-period and rate reads to an admitted Home owner through MCP', async () => {
        const owner = await db.account.create({ data: {
            publicKey: randomUUID(), encryptionMode: 'plain', homeRole: 'owner',
        } });
        const token = await auth.createApiToken({
            accountId: owner.id, tokenId: randomUUID(), label: plainPrivateLabel('Economics reads'),
            grant: { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [
                HOME_ECONOMICS_OVERVIEW_READ_ACTION_ID_V1, HOME_ECONOMICS_ANALYSIS_READ_ACTION_ID_V1,
                HOME_ECONOMICS_PERIOD_READ_ACTION_ID_V1, HOME_ECONOMICS_RATES_READ_ACTION_ID_V1,
            ] } },
        });
        const app = createAuthenticatedTestApp({ authentication: 'real' });
        registerHomeEconomicsRoutes(app, { HAPPIER_PLANS__CONFIG: 'cloud' });
        registerRemoteMcpRoutes(app);
        const mcp = async (id: ActionId, input: object) => {
            const response = await app.inject(remoteMcpTestRequest({ method: 'POST', url: '/mcp',
                headers: { authorization: `Bearer ${token.token}` }, payload: {
                    jsonrpc: '2.0', id: 1, method: 'tools/call',
                    params: { name: getActionSpec(id).bindings?.mcpToolName, arguments: input },
                },
            }));
            expect(response.statusCode, response.body).toBe(200);
            const frame = readRemoteMcpTestResponse(response) as { result: { content: { text: string }[] } };
            return JSON.parse(frame.result.content[0].text);
        };
        try {
            const dates = { fromDay: '2026-02-01', toDay: '2026-02-02' };
            const overview = await mcp(HOME_ECONOMICS_OVERVIEW_READ_ACTION_ID_V1, dates);
            expect(HomeEconomicsOverviewV1Schema.safeParse(overview).success, JSON.stringify(overview)).toBe(true);
            const period = await mcp(HOME_ECONOMICS_PERIOD_READ_ACTION_ID_V1, { ...dates, accountId: owner.id });
            const rates = await mcp(HOME_ECONOMICS_RATES_READ_ACTION_ID_V1, {});
            expect(await mcp(HOME_ECONOMICS_ANALYSIS_READ_ACTION_ID_V1, { ...dates, view: 'accounts' })).toEqual({
                view: 'accounts', accounts: [], incomparableAccounts: 0,
            });
            expect([period, rates]).toEqual([
                expect.objectContaining({ revenue: [], costs: [], fixedCosts: [] }),
                expect.objectContaining({ versions: [] }),
            ]);
            HomeEconomicsPeriodV1Schema.parse(period);
            HomeEconomicsRatesV1Schema.parse(rates);
        } finally { await app.close(); }
    });

    it('admits only an active Home owner and returns complete period totals without operator rates', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), homeRole: 'owner' } });
        const admin = await db.account.create({ data: { publicKey: randomUUID(), homeRole: 'admin' } });
        await db.billingRevenueEntry.create({ data: {
            id: 'polar:order:route-fixture', accountId: owner.id, provider: 'polar', kind: 'order', externalId: 'route-fixture',
            grossCents: 1200, feeCents: 0, feeEstimated: true, netCents: 1200, currency: 'usd',
            occurredAt: new Date('2026-02-05T12:00:00.000Z'),
        } });
        const env = { HAPPIER_PLANS__CONFIG: 'cloud' };
        const app = createAuthenticatedTestApp();
        registerHomeEconomicsRoutes(app, env);
        await app.ready();
        const read = async (accountId: string) => app.inject({ method: 'POST', url: '/v1/home/economics/period',
            headers: { 'x-test-user-id': accountId }, payload: { fromDay: '2026-02-01', toDay: '2026-03-01' } });
        try {
            expect((await read(admin.id)).statusCode).toBe(403);
            const response = await read(owner.id);
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json().revenue).toMatchObject([{ accountId: owner.id, grossCents: 1200, currency: 'usd' }]);
            expect(response.body).not.toContain('inputPerMillionTokens');
            expect(response.body).not.toContain('HAPPIER_COST_RATES');
            await db.billingRevenueEntry.create({ data: {
                id: 'polar:order:overview-erased', accountId: null, provider: 'polar', kind: 'order', externalId: 'overview-erased',
                grossCents: 300, feeCents: 20, feeEstimated: false, netCents: 280, currency: 'usd',
                occurredAt: new Date('2026-02-05T12:00:00.000Z'),
            } });
            const overview = await app.inject({ method: 'POST', url: '/v1/home/economics/overview',
                headers: { 'x-test-user-id': owner.id }, payload: { fromDay: '2026-02-01', toDay: '2026-03-01' } });
            expect(overview.statusCode, overview.body).toBe(200);
            expect(overview.json().revenue).toEqual([
                { grossCents: 1500, feeCents: 20, netCents: 1480, currency: 'usd', feeEstimated: true },
            ]);
            expect(overview.body).not.toContain('accountId');
        } finally { await app.close(); }
    });

    it('ranks profitable and break-even Accounts while Alerts count only losses', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), homeRole: 'owner' } });
        const day = '2027-03-07';
        const ranked = [
            { costCents: 1_000, netRevenueCents: 750, currency: 'usd' },
            { costCents: 3_000, netRevenueCents: 3_000, currency: 'usd' },
            { costCents: 5_000, netRevenueCents: 6_000, currency: 'usd' },
            { costCents: 9_000, netRevenueCents: 10_000, currency: 'chf' },
        ];
        const uncovered = await db.account.create({ data: { publicKey: randomUUID(), name: 'Uncovered payer' } });
        await settleOrder({ accountId: uncovered.id, day, currency: 'usd', grossCents: 500, feeCents: 50 });
        const feeHeavy = await db.account.create({ data: { publicKey: randomUUID() } });
        await settleOrder({ accountId: feeHeavy.id, day, currency: 'usd', grossCents: 100, feeCents: 100 });
        await db.accountDailyCostRollup.create({ data: {
            accountId: feeHeavy.id, dayKey: day, storageCents: 1, totalCents: 1,
            measuredMask: measuredVoice | measuredStorageCost,
        } });
        const accountIds: string[] = [];
        for (const { costCents, netRevenueCents, currency } of ranked) {
            const account = await db.account.create({ data: {
                publicKey: randomUUID(),
                ...(netRevenueCents === 750 ? { name: 'Ada Mercer' } : {}),
                ...(netRevenueCents === 3_000 ? { username: 'balanced-account' } : {}),
            } });
            accountIds.push(account.id);
            await db.billingRevenueEntry.create({ data: {
                id: `ranking:${account.id}`, accountId: account.id, provider: 'polar', kind: 'order', externalId: account.id,
                grossCents: netRevenueCents + 100, feeCents: 100, feeEstimated: false, netCents: netRevenueCents, currency,
                occurredAt: new Date(`${day}T12:00:00Z`),
            } });
            await db.accountDailyCostRollup.create({ data: {
                accountId: account.id, dayKey: day, storageCents: costCents, totalCents: costCents,
                measuredMask: measuredVoice | measuredStorageCost,
            } });
        }
        const app = createAuthenticatedTestApp();
        registerHomeEconomicsRoutes(app, { HAPPIER_PLANS__CONFIG: 'cloud' });
        const analyze = async (view: 'accounts' | 'alerts') => {
            const response = await app.inject({
                method: 'POST', url: '/v1/home/economics/analysis',
                headers: { 'x-test-user-id': owner.id }, payload: { fromDay: day, toDay: '2027-03-08', view },
            });
            expect(response.statusCode, response.body).toBe(200);
            return HomeEconomicsAnalysisV1Schema.parse(response.json());
        };
        try {
            expect(await analyze('accounts')).toMatchObject({
                view: 'accounts', incomparableAccounts: 2,
                incomparable: expect.arrayContaining([
                    { accountId: uncovered.id, paying: true, reason: 'missing_costs',
                        profile: expect.objectContaining({ name: 'Uncovered payer' }) },
                    expect.objectContaining({ accountId: accountIds[3], reason: 'non_usd_revenue' }),
                ]),
                accounts: [
                    { accountId: accountIds[0], costCents: 1_000, netRevenueCents: 750, lossCents: 250,
                        profile: { name: 'Ada Mercer' } },
                    { accountId: feeHeavy.id, costCents: 1, netRevenueCents: 0, lossCents: 1, paying: true },
                    { accountId: accountIds[1], costCents: 3_000, netRevenueCents: 3_000, lossCents: 0,
                        profile: { name: null, username: 'balanced-account' } },
                    { accountId: accountIds[2], costCents: 5_000, netRevenueCents: 6_000, lossCents: -1_000 },
                ],
            });
            expect(await analyze('alerts')).toMatchObject({
                view: 'alerts', accountsAboveRevenue: 2, payingAccountsAboveRevenue: 2, incomparableAccounts: 2,
            });
        } finally { await app.close(); }
    });

    it('counts cohort signups without payments and applies the same cutoff in the tab and export', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), homeRole: 'owner' } });
        const fromDay = '2028-07-01';
        const toDay = '2028-08-01';
        const [converted, later] = await Promise.all(['02', '03', '04'].map(day => db.account.create({ data: {
            publicKey: randomUUID(), createdAt: new Date(`2028-07-${day}T00:00:00Z`),
        } })));
        await settleOrder({ accountId: converted.id, day: '2028-07-10', currency: 'usd', grossCents: 500, feeCents: 500,
            productKind: 'plus' });
        await settleOrder({ accountId: later.id, day: toDay, currency: 'usd', grossCents: 650, feeCents: 50,
            productKind: 'plus' });
        const app = createAuthenticatedTestApp();
        registerHomeEconomicsRoutes(app, { HAPPIER_PLANS__CONFIG: 'cloud' });
        const request = (operation: 'analysis' | 'csv', end = toDay) => app.inject({
            method: 'POST', url: `/v1/home/economics/${operation}`,
            headers: { 'x-test-user-id': owner.id }, payload: { fromDay, toDay: end, view: 'cohorts' },
        });
        try {
            const first = await request('analysis');
            const extended = await request('analysis', '2028-08-02');
            const csv = await request('csv');
            expect(first.statusCode, first.body).toBe(200);
            expect(extended.statusCode, extended.body).toBe(200);
            expect(first.json().groups).toEqual(expect.arrayContaining([expect.objectContaining({
                key: '2028-07', signupAccounts: 3, convertedAccounts: 1, churnedAccounts: null,
            })]));
            expect(extended.json().groups).toEqual(expect.arrayContaining([expect.objectContaining({
                key: '2028-07', signupAccounts: 3, convertedAccounts: 2, churnedAccounts: null,
            })]));
            expect(csv.statusCode, csv.body).toBe(200);
            expect(HomeEconomicsCsvV1Schema.parse(csv.json()).csv).toMatch(/^2028-07,3,1,unavailable(?:,|$)/m);
        } finally { await app.close(); }
    });

    it('groups revenue by recorded payment plan and separates fallbacks and add-ons', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), homeRole: 'owner' } });
        const payer = await db.account.create({ data: { publicKey: randomUUID(), plan: 'plus' } });
        const day = '2028-09-11';
        const vaultProductId = randomUUID();
        const sharedPlanProductId = randomUUID();
        const cloud = HAPPIER_CLOUD_PLANS_CONFIG_V1;
        const plans = cloud.plans.map(plan => ({ ...plan, prices: plan.prices.map(price => ({
            ...price, polarProductId: sharedPlanProductId,
        })) }));
        await settleOrder({ accountId: payer.id, day, currency: 'usd', grossCents: 2000, feeCents: 100,
            productId: sharedPlanProductId });
        await db.account.update({ where: { id: payer.id }, data: { plan: 'pro' } });
        await settleOrder({ accountId: payer.id, day, currency: 'usd', grossCents: 2500, feeCents: 125,
            productKind: 'pro' });
        await settleOrder({ accountId: payer.id, day, currency: 'usd', grossCents: 300, feeCents: 20 });
        await settleOrder({ accountId: payer.id, day, currency: 'usd', grossCents: 500, feeCents: 50,
            productId: vaultProductId });
        const app = createAuthenticatedTestApp();
        registerHomeEconomicsRoutes(app, {
            HAPPIER_PLANS__CONFIG: JSON.stringify({ ...cloud, plans }),
            HAPPIER_BACKUP_VAULT__CONFIG: JSON.stringify({ v: 1, tiers: [{
                id: 'vault_100gb', storageBytes: 100_000_000_000, polarProductId: vaultProductId, amountMinor: 500, currency: 'usd',
            }] }),
        });
        try {
            const result = await app.inject({
                method: 'POST', url: '/v1/home/economics/analysis', headers: { 'x-test-user-id': owner.id },
                payload: { fromDay: '2028-09-01', toDay: '2028-10-01', view: 'byPlan' },
            });
            expect(result.statusCode, result.body).toBe(200);
            expect(result.json().groups).toEqual(expect.arrayContaining([
                expect.objectContaining({ key: 'plus', attribution: 'paymentPlan',
                    revenue: [expect.objectContaining({ currency: 'usd', grossCents: 2000 })] }),
                expect.objectContaining({ key: 'pro', attribution: 'paymentPlan',
                    revenue: [expect.objectContaining({ currency: 'usd', grossCents: 2500 })] }),
                expect.objectContaining({ key: 'pro', attribution: 'currentPlan',
                    revenue: [expect.objectContaining({ currency: 'usd', grossCents: 300 })] }),
                expect.objectContaining({ key: 'backup_vault', attribution: 'addOn',
                    revenue: [expect.objectContaining({ currency: 'usd', grossCents: 500 })] }),
            ]));
            const csv = await app.inject({
                method: 'POST', url: '/v1/home/economics/csv', headers: { 'x-test-user-id': owner.id },
                payload: { fromDay: '2028-09-01', toDay: '2028-10-01', view: 'byPlan' },
            });
            expect(csv.statusCode, csv.body).toBe(200);
            const exported = HomeEconomicsCsvV1Schema.parse(csv.json()).csv;
            expect(exported).toMatch(/^plus,paymentPlan,1,1,usd,2000,100,1900,false,/m);
            expect(exported).toMatch(/^backup_vault,addOn,1,1,usd,500,50,450,false,/m);
        } finally { await app.close(); }
    });

    it('counts who started, ended and still pays per month and plan, Teams apart and changes as neither', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), homeRole: 'owner' } });
        const app = createAuthenticatedTestApp();
        registerHomeEconomicsRoutes(app, { HAPPIER_PLANS__CONFIG: 'cloud' });
        const request = (operation: string, fromDay: string, toDay: string, actorId = owner.id) => app.inject({
            method: 'POST', url: `/v1/home/economics/${operation}`, headers: { 'x-test-user-id': actorId },
            payload: { fromDay, toDay, view: 'byPlan' },
        });
        const read = async (fromDay: string, toDay: string) => {
            const response = await request('analysis', fromDay, toDay);
            expect(response.statusCode, response.body).toBe(200);
            const analysis = HomeEconomicsAnalysisV1Schema.parse(response.json());
            return analysis.view === 'byPlan' ? analysis.subscriptions : undefined;
        };
        try {
            expect(await read('2026-08-01', '2026-09-01')).toEqual({ recordedSince: null, months: [] });
            const account = { subjectKind: 'account', planId: 'plus', recordedMonth: '2026-08' };
            await db.planSubscriberPeriod.createMany({ data: [
                // The provider gave no start for the first; the second paid since before the records began.
                { ...account, subjectId: 'before' },
                { ...account, subjectId: 'older', startedMonth: '2026-03', endedMonth: '2026-10' },
                // Started and ended in one month, and nobody is left to name.
                { ...account, startedMonth: '2026-09', endedMonth: '2026-09', recordedMonth: '2026-09' },
                // Moved from Plus to Pro.
                { ...account, subjectId: 'moved', startedMonth: '2026-08', endedMonth: '2026-10', endedByChange: true },
                { ...account, subjectId: 'moved', planId: 'pro', startedMonth: '2026-10', startedByChange: true, recordedMonth: '2026-10' },
                { subjectKind: 'team', subjectId: 'a-team', planId: 'team', startedMonth: '2026-10', recordedMonth: '2026-10' },
            ] });
            const august = { month: '2026-08', plans: [{ subject: 'account', planId: 'plus', started: 1, ended: 0, paying: 3 }] };
            const september = { month: '2026-09', plans: [{ subject: 'account', planId: 'plus', started: 1, ended: 1, paying: 3 }] };
            const october = { month: '2026-10', plans: [
                { subject: 'account', planId: 'plus', started: 0, ended: 1, paying: 1 },
                { subject: 'account', planId: 'pro', started: 0, ended: 0, paying: 1 },
                { subject: 'team', planId: 'team', started: 1, ended: 0, paying: 1 },
            ] };
            expect(await read('2026-05-01', '2026-11-01')).toEqual({ recordedSince: '2026-08', months: [august, september, october] });
            expect(await read('2026-07-01', '2026-08-01')).toEqual({ recordedSince: '2026-08', months: [] });
            expect(await read('2090-01-01', '2090-03-01')).toEqual({ recordedSince: '2026-08', months: [] });

            const member = await db.account.create({ data: { publicKey: randomUUID() } });
            expect((await request('analysis', '2026-10-01', '2026-11-01', member.id)).statusCode).toBe(403);
            const csv = await request('csv', '2026-07-01', '2026-11-01');
            const lines: string[] = csv.json().csv.trimEnd().split('\n');
            expect(lines[0]).toMatch(/,subscriptionMonth,subscriber,subscriptionsStarted,subscriptionsEnded,subscriptionsPaying$/);
            expect(new Set(lines.map(line => line.split(',').length)).size).toBe(1);
            expect(lines.filter(line => line.includes(',2026-')).map(line => line.replace(/,{2,}/, ' '))).toEqual([
                'plus 2026-08,account,1,0,3', 'plus 2026-09,account,1,1,3',
                'plus 2026-10,account,0,1,1', 'pro 2026-10,account,0,0,1', 'team 2026-10,team,1,0,1',
            ]);
        } finally {
            await db.planSubscriberPeriod.deleteMany();
            await app.close();
        }
    });

    it('exports measured zero separately from missing and partially measured costs', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), homeRole: 'owner' } });
        const partial = await db.account.create({ data: { publicKey: randomUUID() } });
        const storageOnly = await db.account.create({ data: { publicKey: randomUUID() } });
        const complete = await db.account.create({ data: { publicKey: randomUUID() } });
        const day = '2027-03-05';
        const cases = [
            { accountId: partial.id, storageCents: 3, measuredMask: measuredVoice },
            { accountId: storageOnly.id, storageCents: 0, measuredMask: measuredStorageCost },
            { accountId: complete.id, storageCents: 0, measuredMask: measuredVoice | measuredStorageCost },
        ];
        for (const cost of cases) {
            await db.accountDailyCostRollup.create({ data: {
                ...cost, dayKey: day, voiceCents: 0, totalCents: cost.storageCents,
            } });
        }
        for (const accountId of [owner.id, ...cases.map(cost => cost.accountId)]) {
            await db.billingRevenueEntry.create({ data: {
                id: `cost-availability:${accountId}`, accountId, provider: 'polar', kind: 'order', externalId: accountId,
                grossCents: 500, feeCents: 50, feeEstimated: false, netCents: 450, currency: 'usd',
                occurredAt: new Date(`${day}T12:00:00Z`),
            } });
        }
        const app = createAuthenticatedTestApp();
        registerHomeEconomicsRoutes(app, { HAPPIER_PLANS__CONFIG: 'cloud' });
        const request = (operation: 'csv' | 'period', accountId?: string) => app.inject({
            method: 'POST', url: `/v1/home/economics/${operation}`,
            headers: { 'x-test-user-id': owner.id }, payload: { fromDay: day, toDay: '2027-03-06', accountId },
        });
        try {
            const response = await request('csv');
            expect(response.statusCode, response.body).toBe(200);
            const { csv } = HomeEconomicsCsvV1Schema.parse(response.json());
            const cells = (accountId: string) => csv.split('\n')
                .find(line => line.startsWith(`${accountId},`))?.split(',').slice(6, 16);
            expect(cells(owner.id)).toEqual(['', '', '', '', '', '', '', '', '', '']);
            expect(cells(partial.id)).toEqual(['0', '', '', '', '', '3', '', '', '3', '1']);
            expect(cells(complete.id)).toEqual(['0', '', '', '', '', '0', '', '', '0', '9']);
            for (const cost of cases) {
                const detail = await request('period', cost.accountId);
                expect(detail.statusCode, detail.body).toBe(200);
                expect(HomeEconomicsPeriodV1Schema.parse(detail.json()).costs).toMatchObject([
                    { ...cost, voiceCents: 0, totalCents: cost.storageCents },
                ]);
            }
            expect(cells(storageOnly.id)).toEqual(['', '', '', '', '', '0', '', '', '', '8']);
        } finally { await app.close(); }
    });

    it('exports unopened and erased history and authorizes edits to the versioned operator rates', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), homeRole: 'owner' } });
        const unopened = await db.account.create({ data: { publicKey: randomUUID(), homeRole: 'admin' } });
        const occurredAt = new Date('2027-01-05T12:00:00.000Z');
        for (const [externalId, accountId] of [['unopened', unopened.id], ['erased', null]] as const) {
            await db.billingRevenueEntry.create({ data: {
                id: `polar:order:${externalId}`, accountId, provider: 'polar', kind: 'order', externalId,
                grossCents: 500, feeCents: 50, feeEstimated: false, netCents: 450, currency: 'usd', occurredAt,
            } });
        }
        const rates = { v: 1, voice: { inputPerMillionTokens: 2, cachedInputPerMillionTokens: 1,
            outputPerMillionTokens: 3, sttPerMinute: 4, ttsPerMillionCharacters: 5 }, storageUsdPerGiBMonth: 6 };
        const app = createAuthenticatedTestApp();
        registerHomeEconomicsRoutes(app, { HAPPIER_PLANS__CONFIG: 'cloud' });
        await app.ready();
        const request = (accountId: string, operation: string, payload: object) => app.inject({
            method: 'POST', url: `/v1/home/economics/${operation}`,
            headers: { 'x-test-user-id': accountId }, payload,
        });
        try {
            const period = { fromDay: '2027-01-01', toDay: '2027-02-01' };
            expect((await request(unopened.id, 'csv', period)).statusCode).toBe(403);
            const csv = await request(owner.id, 'csv', period);
            expect(csv.statusCode, csv.body).toBe(200);
            expect(csv.json().csv).toContain(`${unopened.id},usd,500,50,450`);
            expect(csv.json().csv.split('\n').some((row: string) => row.startsWith(',usd,500,50,450'))).toBe(true);
            const apply = { expectedVersion: null, rates };
            expect((await request(unopened.id, 'rates/apply', apply)).statusCode).toBe(403);
            const saved = await request(owner.id, 'rates/apply', apply);
            expect(saved.statusCode, saved.body).toBe(200);
            expect((await request(owner.id, 'rates/apply', apply)).statusCode).toBe(409);
            expect((await request(unopened.id, 'rates/read', {})).statusCode).toBe(403);
            expect((await request(owner.id, 'rates/read', {})).json()).toMatchObject({ versions: [{ version: 1, rates }] });
            expect(await db.homeAdministrationEvent.count({ where: { action: 'economics.rates.apply' } })).toBe(1);
        } finally { await app.close(); }
    });

    it('lets the Home owner enter and correct fixed and acquisition costs in the period and CSV', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), homeRole: 'owner' } });
        const admin = await db.account.create({ data: { publicKey: randomUUID(), homeRole: 'admin' } });
        const app = createAuthenticatedTestApp();
        registerHomeEconomicsRoutes(app, { HAPPIER_PLANS__CONFIG: 'cloud' });
        const request = (operation: string, payload: object, accountId = owner.id) => app.inject({
            method: 'POST', url: `/v1/home/economics/${operation}`,
            headers: { 'x-test-user-id': accountId }, payload,
        });
        const monthKey = '2027-07';
        const cost = { id: randomUUID(), monthKey, category: 'Infrastructure', currency: 'usd', amountCents: 5000 };
        const acquisition = { ...cost, id: randomUUID(), category: 'Acquisition', amountCents: 2500 };
        const save = (entry: typeof cost, accountId?: string) =>
            request('fixed-costs/apply', { operation: 'set', entry }, accountId);
        const period = { fromDay: '2027-07-01', toDay: '2027-08-01' };
        try {
            expect((await save(cost, admin.id)).statusCode).toBe(403);
            expect((await save({ ...cost, monthKey: '2027-13' })).statusCode).toBe(400);
            expect((await save(cost)).statusCode).toBe(200);
            expect((await save(acquisition)).statusCode).toBe(200);
            expect((await save(acquisition)).statusCode).toBe(200);
            const revised = { ...acquisition, amountCents: 1250 };
            expect((await save(revised)).statusCode).toBe(200);
            const editable = await request('fixed-costs/read', { monthKey });
            expect(editable.statusCode).toBe(200);
            expect(editable.json().entries).toEqual(expect.arrayContaining([cost, revised]));
            expect(editable.json().entries).toHaveLength(2);
            expect((await request('overview', period)).json().fixedCosts).toEqual(expect.arrayContaining([
                { monthKey, category: cost.category, currency: 'usd', amountCents: 5000 },
                { monthKey, category: revised.category, currency: 'usd', amountCents: 1250 },
            ]));
            const csv = (await request('csv', period)).json().csv;
            expect(csv).toContain(`${monthKey},Acquisition,1250`);
            expect((await request('fixed-costs/apply', { operation: 'remove', id: revised.id })).statusCode).toBe(200);
            expect((await request('overview', period)).json().fixedCosts).toHaveLength(1);
        } finally { await app.close(); }
    });

    it('authorizes and reads each Economics read route inside a single read snapshot (2 -> 1)', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), homeRole: 'owner' } });
        const app = createAuthenticatedTestApp();
        registerHomeEconomicsRoutes(app, { HAPPIER_PLANS__CONFIG: 'cloud' });
        const period = { fromDay: '2027-07-01', toDay: '2027-08-01' };
        const countTransactions = async (operation: string, payload: object) => {
            const seenTx = new Set<string>();
            const stop = observeSqliteRequests({
                before(request) {
                    if (request.transactionId) seenTx.add(request.transactionId);
                },
            });
            try {
                const res = await app.inject({
                    method: 'POST',
                    url: `/v1/home/economics/${operation}`,
                    headers: { 'x-test-user-id': owner.id },
                    payload,
                });
                expect(res.statusCode, res.body).toBe(200);
                return seenTx.size;
            } finally {
                stop();
            }
        };
        try {
            expect(await countTransactions('overview', period)).toBe(1);
            expect(await countTransactions('period', period)).toBe(1);
            expect(await countTransactions('analysis', { ...period, view: 'alerts' })).toBe(1);
            expect(await countTransactions('rates/read', {})).toBe(1);
            expect(await countTransactions('fixed-costs/read', { monthKey: '2027-07' })).toBe(1);
        } finally {
            await app.close();
        }
    });
});
