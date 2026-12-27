import { afterAll, beforeAll, expect, it } from 'vitest';
import { HAPPIER_CLOUD_PLANS_CATALOG_V1 } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerPublicPlansRoute } from './registerPublicPlansRoute';
import { cloudPublicPlansSnapshotEnv, renderPublicPlansSnapshot } from '../../../scripts/exportPublicPlansSnapshot';

let harness: LightSqliteHarness;
beforeAll(async () => { harness = await createLightSqliteHarness({ tempDirPrefix: 'public-plans-' }); }, 120_000);
afterAll(async () => { await harness.close(); });

it('serves the configured Home prices and limits anonymously, then disappears when plans are disabled', async () => {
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
        expect(enabled.json()).toMatchObject({ v: 1, teams: {
            freeSeats: 4, seatPrices: [{ amountMinor: 1 }], limits: { pinnedSessions: 42 },
        }, plans: [
            { id: 'plus', prices: [{ amountMinor: 1 }] },
            { id: 'pro', limits: { pinnedSessions: 42 }, prices: [{ amountMinor: 1 }] },
        ] });
        expect(enabled.body).not.toContain('polarProductId');
        expect(enabled.body).not.toContain('accountId');
        process.env.HAPPIER_FEATURE_PLANS__ENABLED = '0';
        const disabled = await app.inject({ method: 'GET', url: '/v1/plans' });
        expect(disabled.statusCode).toBe(404);
    });
});

it('lists only configured paid plans and does not advertise unconfigured add-ons', async () => {
    harness.resetEnv();
    process.env.HAPPIER_PLANS__CONFIG = JSON.stringify({
        v: 1, graceDays: 30, plans: [HAPPIER_CLOUD_PLANS_CATALOG_V1.config.plans[0]],
        teams: null, supporter: null,
    });
    await withAuthenticatedTestApp(registerPublicPlansRoute, async app => {
        const response = await app.inject({ method: 'GET', url: '/v1/plans' });
        expect(response.statusCode).toBe(200);
        expect(response.json()).toMatchObject({ plans: [{ id: 'plus', prices: [{ amountMinor: 699 }] }],
            teams: null, addOns: null });
    });
});

it('publishes the configured managed price and the canonical monitor pack when the Home can sell it', async () => {
    harness.resetEnv();
    const { config } = HAPPIER_CLOUD_PLANS_CATALOG_V1;
    const configure = (amountMinor: number, currency = 'usd') => {
        process.env.HAPPIER_PLANS__CONFIG = JSON.stringify({
            ...config,
            plans: config.plans.map(plan => ({ ...plan, prices: plan.prices.map(price => ({ ...price, currency })) })),
            alwaysOn: {
                planId: 'pro',
                managedServers: { polarProductId: '00000000-0000-4000-8000-000000000001', amountMinor: 417 },
                serverMonitors: { polarProductId: '00000000-0000-4000-8000-000000000002', amountMinor },
            },
        });
    };
    process.env.POLAR_ACCESS_TOKEN = 'test-token';
    process.env.POLAR_WEBHOOK_SECRET = 'test-secret';
    configure(500);
    await withAuthenticatedTestApp(registerPublicPlansRoute, async app => {
        const getPlans = async () => {
            const response = await app.inject({ method: 'GET', url: '/v1/plans' });
            expect(response.statusCode).toBe(200);
            return response.json();
        };
        expect((await getPlans()).addOns.extraManagedServer)
            .toEqual({ amountMinor: 417, interval: 'month', currency: 'usd', unitsPerPack: 1 });
        expect((await getPlans()).addOns.extraServerMonitors)
            .toEqual({ amountMinor: 500, interval: 'month', currency: 'usd', unitsPerPack: 25 });
        configure(500, 'eur');
        expect((await getPlans()).addOns).toMatchObject({
            extraManagedServer: { amountMinor: 417, currency: 'eur' }, extraServerMonitors: { amountMinor: 500, currency: 'eur' },
        });
        configure(450);
        expect((await getPlans()).addOns.extraServerMonitors).toBeNull();
        configure(500);
        delete process.env.POLAR_WEBHOOK_SECRET;
        expect((await getPlans()).addOns.extraServerMonitors).toBeNull();
    });
});

it('shows only base limits when no paid plan is configured', async () => {
    harness.resetEnv();
    process.env.HAPPIER_SESSION_PINS__MAX = '40';
    process.env.HAPPIER_PLANS__CONFIG = JSON.stringify({ v: 1, graceDays: 0, plans: [], teams: null, supporter: null });
    await withAuthenticatedTestApp(registerPublicPlansRoute, async app => {
        const response = await app.inject({ method: 'GET', url: '/v1/plans' });
        expect(response.statusCode).toBe(200);
        expect(response.json()).toMatchObject({ baseLimits: { pinnedSessions: 40 }, plans: [], teams: null, addOns: null });
    });
});

it('publishes a configured Voice Pack for Plus only when hosted Voice is ready', async () => {
    harness.resetEnv();
    process.env.HAPPIER_PLANS__CONFIG = JSON.stringify({ v: 1, graceDays: 30,
        plans: HAPPIER_CLOUD_PLANS_CATALOG_V1.config.plans.filter(plan => plan.id !== 'pro'),
        teams: null, supporter: null });
    process.env.POLAR_ACCESS_TOKEN = 'test-token';
    process.env.POLAR_WEBHOOK_SECRET = 'test-secret';
    process.env.HAPPIER_VOICE_PACKS__CONFIG = JSON.stringify({ v: 1, packs: [{
        minutes: 200, amountMinor: 1200, currency: 'usd', polarProductId: '00000000-0000-4000-8000-000000000001',
    }] });
    await withAuthenticatedTestApp(registerPublicPlansRoute, async app => {
        const response = await app.inject({ method: 'GET', url: '/v1/plans' });
        expect(response.statusCode).toBe(200);
        expect(response.json()).toMatchObject({ plans: [{ id: 'plus', limits: { voiceMinutesPerMonth: 20 } }], addOns: null });
        Object.assign(process.env, {
            HAPPIER_FEATURE_VOICE__ENABLED: "true",
            VOICE_BRIDGE_WS_URL: "wss://voice.example.test/v1/realtime",
            VOICE_BRIDGE_SIGNING_SECRET: "test-signing-secret",
            VOICE_BRIDGE_INTERNAL_SECRET: "test-internal-secret",
        });
        const ready = await app.inject({ method: 'GET', url: '/v1/plans' });
        expect(ready.statusCode).toBe(200);
        expect(ready.json()).toMatchObject({ plans: [{ id: 'plus', limits: { voiceMinutesPerMonth: 20 } }],
            addOns: { voicePack: { minutes: 200, amountMinor: 1200 } } });
    });
});

it('exports the same public Cloud plans as the anonymous route, including both Backup Vault tiers', async () => {
    harness.resetEnv();
    const env = cloudPublicPlansSnapshotEnv();
    Object.assign(process.env, env);

    await withAuthenticatedTestApp(registerPublicPlansRoute, async app => {
        const response = await app.inject({ method: 'GET', url: '/v1/plans' });
        expect(response.statusCode).toBe(200);
        const snapshot = renderPublicPlansSnapshot(env);
        const { config, team, addOns } = HAPPIER_CLOUD_PLANS_CATALOG_V1;

        expect(response.json()).toMatchObject({
            plans: config.plans.map(({ id, limits, prices }) => ({
                id, limits: { voiceMinutesPerMonth: limits.voiceMinutesPerMonth }, prices,
            })),
            teams: {
                freeSeats: team.freeMaxMembers,
                hostedAnalyticsEventsPerMonthPooled: team.hostedAnalyticsEventsPerMonthPooled,
                seatPrices: [{ amountMinor: team.seatPriceMinor, interval: 'month', currency: 'usd' }],
            },
            addOns: {
                extraManagedServer: addOns.extraManagedServer,
                extraServerMonitors: addOns.extraServerMonitors,
                voicePack: addOns.voicePack,
                backupVault: addOns.backupVault,
            },
        });
        expect(JSON.parse(snapshot)).toEqual(response.json());
        expect(snapshot).not.toContain('offline-plans-snapshot');
        expect(snapshot).not.toContain('polarProductId');
    });
});
