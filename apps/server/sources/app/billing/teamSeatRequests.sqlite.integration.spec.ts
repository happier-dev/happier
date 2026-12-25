import { HAPPIER_CLOUD_PLANS_CONFIG_V1 } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';

import { registerTeamBillingRoutes } from './registerTeamBillingRoutes';

describe('Team seat request decisions (SQLite integration)', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-team-seat-requests-', initAuth: false });
    }, 120_000);
    afterAll(async () => { if (harness) await harness.close(); });

    it('refuses a Team admin who does not own billing', async () => {
        const team = await db.team.create({ data: { name: 'Owner decides seats' } });
        const account = () => db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const [owner, admin] = await Promise.all([account(), account()]);
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: owner.id, role: 'owner' },
            { teamId: team.id, accountId: admin.id, role: 'admin' },
        ] });
        const app = createAuthenticatedTestApp();
        const env = { HAPPIER_PLANS__CONFIG: JSON.stringify({
            v: 1, graceDays: 90, plans: HAPPIER_CLOUD_PLANS_CONFIG_V1.plans, supporter: null,
            teams: { freeSeats: 3, limitsFromPlanId: 'plus', seatPrices: [] },
        }) };
        const polar = { listSubscriptionsForTeam: vi.fn(async () => []),
            changeTeamSubscriptionUnits: vi.fn(), prepareTeamCustomer: vi.fn(), createTeamCheckout: vi.fn(), createTeamCustomerSession: vi.fn(),
            revokeSubscription: vi.fn(), resumeSubscription: vi.fn(), cancelSubscriptionAtPeriodEnd: vi.fn() };
        registerTeamBillingRoutes(app, { env, polar, canVerifyCheckout: true });
        try {
            const response = await app.inject({ method: 'POST', url: '/v1/teams/seats/requests/decide',
                headers: { 'x-test-user-id': admin.id },
                payload: { v: 1, teamId: team.id, requestId: 'request-1', decision: 'approve' } });
            expect(response.statusCode).toBe(403);
            expect(response.json()).toMatchObject({ error: 'team_forbidden' });
            expect(polar.listSubscriptionsForTeam).not.toHaveBeenCalled();
        } finally { await app.close(); }
    });
});
