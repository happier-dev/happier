import { randomUUID } from 'node:crypto';

import { HAPPIER_CLOUD_PLANS_CONFIG_V1 } from '@happier-dev/protocol';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { readEffectiveAccountPlanPageInTx } from './accountEntitlementSql';
import { readNearLimitAccountIdsResultInTx } from './nearLimitAccounts';

let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
beforeAll(async () => {
    harness = await createDatabaseIntegrationHarness({ tempDirPrefix: 'near-limit-db-', initAuth: false, env: {} });
}, 120_000);
afterAll(async () => { await harness?.close(); });

it('projects Team bucket and personal Voice proximity before the cursor across database providers', async () => {
    const now = new Date('2026-12-06T12:00:00.000Z');
    const env = { HAPPIER_PLANS__CONFIG: JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1) };
    const suffix = randomUUID();
    const [healthy, teamMember, voiceAccount] = await Promise.all(['a', 'b', 'c'].map(letter => db.account.create({
        data: { id: `near-contract-${letter}-${suffix}`, publicKey: `pk-${randomUUID()}`, plan: 'lite',
            planSource: 'manual', planEndsAt: new Date('2027-01-01T00:00:00.000Z') },
    })));
    await db.account.update({ where: { id: voiceAccount.id }, data: { plan: 'pro' } });
    const team = await db.team.create({ data: { name: `Near ${randomUUID()}`, paidSeats: 2 } });
    await db.teamMembership.create({ data: { teamId: team.id, accountId: teamMember.id,
        role: 'member', status: 'active' } });
    await db.hostedUsageBucket.create({ data: { ownerKind: 'team', ownerId: team.id,
        period: '2026-12', metric: 'hosted_ingress_events', reserved: 0, settled: 45_000 } });
    await db.voiceConversation.create({ data: { accountId: voiceAccount.id, providerId: 'legacy_voice',
        providerConversationId: `legacy-${randomUUID()}`, durationSeconds: 3_000,
        grantPeriodKey: '2026-12', grantedBy: 'subscription' } });
    const page = (afterAccountId?: string) => inTx(tx => readNearLimitAccountIdsResultInTx(tx, {
        env, now, afterAccountId, take: 1,
    }));
    expect(await page()).toEqual({ ok: true, accountIds: [teamMember.id] });
    expect(await page(teamMember.id)).toEqual({ ok: true, accountIds: [voiceAccount.id] });
    expect(await page(voiceAccount.id)).toEqual({ ok: true, accountIds: [] });
    expect(await inTx(tx => readNearLimitAccountIdsResultInTx(tx, {
        env, now, accountIds: [healthy.id, teamMember.id, voiceAccount.id],
    }))).toEqual({ ok: true, accountIds: [teamMember.id, voiceAccount.id] });
    expect(await inTx(tx => readNearLimitAccountIdsResultInTx(tx, {
        env, now, take: 1, planId: 'pro', source: 'team',
        accountIds: [healthy.id, teamMember.id, voiceAccount.id],
    }))).toEqual({ ok: true, accountIds: [teamMember.id] });
    expect(await inTx(tx => readEffectiveAccountPlanPageInTx(tx, {
        env, now, take: 1, planId: 'pro', source: 'team',
        accountIds: [healthy.id, teamMember.id, voiceAccount.id],
    }))).toEqual({ ok: true, rows: [{ accountId: teamMember.id,
        effectivePlanId: 'pro', effectivePlanSource: 'team', effectivePlanEndsAt: null }] });
});
