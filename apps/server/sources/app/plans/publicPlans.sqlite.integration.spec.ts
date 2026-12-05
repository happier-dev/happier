import { afterAll, beforeAll, expect, it } from 'vitest';
import { HAPPIER_CLOUD_PLANS_CATALOG_V1 } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerPublicPlansRoute } from './registerPublicPlansRoute';

let harness: LightSqliteHarness;
beforeAll(async () => { harness = await createLightSqliteHarness({ tempDirPrefix: 'public-plans-' }); }, 120_000);
afterAll(async () => { await harness.close(); });

it('serves code-owned prices with live Home limits to an anonymous caller, then disappears when plans are disabled', async () => {
    harness.resetEnv();
    process.env.HAPPIER_PLANS__CONFIG = JSON.stringify({
        ...HAPPIER_CLOUD_PLANS_CATALOG_V1.config,
        teams: { ...HAPPIER_CLOUD_PLANS_CATALOG_V1.config.teams, freeSeats: 4,
            seatPrices: [{ interval: 'month', amountMinor: 1, currency: 'usd' }] },
        plans: HAPPIER_CLOUD_PLANS_CATALOG_V1.config.plans.map(plan => ({
            ...plan,
            limits: { ...plan.limits, pinnedSessions: plan.id === 'pro' ? 42 : plan.limits.pinnedSessions },
            prices: [{ interval: 'month', amountMinor: 1, currency: 'usd' }],
        })),
    });
    await withAuthenticatedTestApp(registerPublicPlansRoute, async app => {
        const enabled = await app.inject({ method: 'GET', url: '/v1/plans' });
        expect(enabled.statusCode).toBe(200);
        expect(enabled.headers['cache-control']).toContain('stale-while-revalidate');
        expect(enabled.json()).toMatchObject({ v: 1, teams: { freeSeats: 4, seatPrices: [{ amountMinor: 2400 }] }, plans: [
            { id: 'lite', prices: [{ amountMinor: 299 }] },
            { id: 'plus', prices: [{ amountMinor: 699 }] },
            { id: 'pro', limits: { pinnedSessions: 42 }, prices: [{ amountMinor: 1900 }] },
        ] });
        expect(enabled.body).not.toContain('polarProductId');
        expect(enabled.body).not.toContain('accountId');
        delete process.env.HAPPIER_PLANS__CONFIG;
        const disabled = await app.inject({ method: 'GET', url: '/v1/plans' });
        expect(disabled.statusCode).toBe(404);
    });
});
