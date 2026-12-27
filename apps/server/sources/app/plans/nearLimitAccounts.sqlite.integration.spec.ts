import { randomUUID } from 'node:crypto';

import { HAPPIER_CLOUD_PLANS_CATALOG_V1, HAPPIER_CLOUD_PLANS_CONFIG_V1 } from '@happier-dev/protocol';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { readEffectiveAccountPlanPageInTx } from './accountEntitlementSql';
import { admitHostedIngressEventInTx, readHostedAccountLimitsInTx, readHostedTeamLimitsInTx } from './accountPlanEntitlement';
import { readTeamQuotaSnapshotInTx } from './planQuotaSnapshot';

function readNearLimitSelection(input: Omit<Parameters<typeof readEffectiveAccountPlanPageInTx>[1], 'nearLimit' | 'take'> & { take?: number }) {
    return inTx(async tx => {
        const result = await readEffectiveAccountPlanPageInTx(tx, {
            ...input, nearLimit: true, take: input.take ?? input.accountIds?.length ?? 1,
        });
        return result.ok ? { ok: true, accountIds: result.rows.map(row => row.accountId) } : result;
    });
}

let harness: LightSqliteHarness;
beforeAll(async () => { harness = await createLightSqliteHarness({
    tempDirPrefix: 'near-limit-', initAuth: false, env: {},
}); });
afterAll(async () => { await harness?.close(); });

it('filters five resettable buckets and Voice before Account cursor and LIMIT', async () => {
    const now = new Date('2026-12-06T12:00:00.000Z');
    const env = { HAPPIER_PLANS__CONFIG: JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1) };
    const suffix = randomUUID();
    const accounts = await Promise.all(['a', 'b', 'c', 'd'].map(letter => db.account.create({ data: {
        id: `near-${letter}-${suffix}`, publicKey: `pk-${randomUUID()}`, plan: 'plus', planSource: 'manual',
        planEndsAt: new Date('2027-01-01T00:00:00.000Z'),
    } })));
    const [, ingress, voice, probes] = accounts;
    await db.account.update({ where: { id: voice.id }, data: { plan: 'pro' } });
    await db.hostedUsageBucket.createMany({ data: [
        { ownerKind: 'account', ownerId: ingress.id, period: '2026-12', metric: 'hosted_ingress_events',
            reserved: 0, settled: 4_200 },
        { ownerKind: 'account', ownerId: probes.id, period: '2026-12', metric: 'server_monitor_probes',
            reserved: 0, settled: 999_999 },
    ] });
    await db.voiceConversation.create({ data: { accountId: voice.id, providerId: 'legacy_voice',
        providerConversationId: `legacy-${randomUUID()}`, durationSeconds: 3_000,
        grantPeriodKey: '2026-12', grantedBy: 'subscription' } });
    const page = (afterAccountId?: string) => readNearLimitSelection({
        env, now, afterAccountId, take: 1, planId: 'plus', source: 'manual',
    });
    expect(await page()).toEqual({ ok: true, accountIds: [ingress.id] });
    expect(await page(ingress.id)).toEqual({ ok: true, accountIds: [] });
    expect(await readNearLimitSelection({
        env, now, accountIds: accounts.map(account => account.id),
    })).toEqual({ ok: true, accountIds: [ingress.id, voice.id] });
    await db.account.update({ where: { id: voice.id }, data: { planVoiceBillingBlocked: true } });
    expect(await readNearLimitSelection({
        env, now, accountIds: accounts.map(account => account.id),
    })).toEqual({ ok: true, accountIds: [ingress.id] });
});

it('uses the Team pool, ignores guests and extends the limit with a current-month grant', async () => {
    const now = new Date('2026-12-06T12:00:00.000Z');
    const env = { HAPPIER_PLANS__CONFIG: JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1) };
    const member = await db.account.create({ data: { publicKey: `pk-${randomUUID()}`, plan: 'plus' } });
    const guest = await db.account.create({ data: { publicKey: `pk-${randomUUID()}`, plan: 'plus' } });
    const team = await db.team.create({ data: { name: `Near ${randomUUID()}`, paidSeats: 2 } });
    await db.teamMembership.createMany({ data: [
        { teamId: team.id, accountId: member.id, status: 'active', role: 'member' },
        { teamId: team.id, accountId: guest.id, status: 'active', role: 'guest' },
    ] });
    await db.hostedUsageBucket.create({ data: { ownerKind: 'team', ownerId: team.id, period: '2026-12',
        metric: 'hosted_ingress_events', reserved: 0, settled: 45_000 } });
    const near = () => readNearLimitSelection({
        env, now, accountIds: [member.id, guest.id],
    });
    expect(await near()).toEqual({ ok: true, accountIds: [member.id] });
    expect(await readNearLimitSelection({
        env, now, take: 1, planId: 'pro', source: 'team', accountIds: [member.id, guest.id],
    })).toEqual({ ok: true, accountIds: [member.id] });
    await db.usageGrant.create({ data: { ownerKind: 'team', ownerId: team.id, teamId: team.id,
        meter: 'hosted_ingress_events', amount: 10_000, period: '2026-12', status: 'applied',
        expiresAt: new Date('2027-01-01T00:00:00.000Z') } });
    expect(await near()).toEqual({ ok: true, accountIds: [] });
});

it('uses Cloud Team catalog limits for members, workspace quotas, and ingress admission and selection', async () => {
    const now = new Date('2026-12-06T12:00:00.000Z');
    const env = {
        HAPPIER_PLANS__CONFIG: 'cloud',
        HAPPIER_PLANS__OVERRIDES: JSON.stringify({ v: 1, active: { plans: { pro: {
            registeredPersistentMachinesMax: 70, hostedIngressEventsPerMonth: 30_000,
            concurrentInteractiveRuns: 300, voiceMinutesPerMonth: 90, includedManagedServers: 4,
        } } } }),
    };
    const catalog = HAPPIER_CLOUD_PLANS_CATALOG_V1.team;
    const member = await db.account.create({ data: { publicKey: `pk-${randomUUID()}`, plan: 'plus' } });
    const pro = await db.account.create({ data: { publicKey: `pk-${randomUUID()}`, plan: 'pro' } });
    const team = await db.team.create({ data: { name: `Cloud Team ${randomUUID()}`, paidSeats: 2 } });
    await db.teamMembership.create({ data: { teamId: team.id, accountId: member.id, status: 'active', role: 'member' } });

    expect(await inTx(tx => readHostedAccountLimitsInTx(tx, pro.id, env, now))).toMatchObject({
        ok: true, team: null, limits: { registeredPersistentMachinesMax: 70, hostedIngressEventsPerMonth: 30_000 },
    });
    const ingressLimit = 2 * catalog.hostedIngressEventsPerSeatPerMonth;
    await db.hostedUsageBucket.create({ data: { ownerKind: 'team', ownerId: team.id, period: '2026-12',
        metric: 'hosted_ingress_events', reserved: 0, settled: ingressLimit - 1 } });
    const accountLimits = await inTx(tx => readHostedAccountLimitsInTx(tx, member.id, env, now));
    const teamLimits = await inTx(tx => readHostedTeamLimitsInTx(tx, team.id, env, now));
    const quota = await inTx(tx => readTeamQuotaSnapshotInTx(tx, { teamId: team.id, env, now }));
    const near = await readNearLimitSelection({ env, now, accountIds: [member.id], planId: 'pro', source: 'team' });
    const admit = () => inTx(tx => admitHostedIngressEventInTx(tx, { accountId: member.id, env, now }));
    expect(await admit()).toMatchObject({ ok: true });
    const refusal = await admit();

    expect.soft(accountLimits).toMatchObject({
        ok: true, team: { id: team.id }, limits: {
            registeredPersistentMachinesMax: 2 * catalog.registeredPersistentMachinesPerSeat,
            hostedIngressEventsPerMonth: ingressLimit,
            voiceMinutesPerMonth: catalog.voiceMinutesPerMemberPerMonth,
            includedManagedServers: catalog.includedManagedServers,
        },
    });
    expect.soft(teamLimits).toMatchObject({
        ok: true, value: { pooledLimits: {
            registeredPersistentMachinesMax: 2 * catalog.registeredPersistentMachinesPerSeat,
            concurrentInteractiveRuns: 2 * catalog.concurrentInteractiveRunsPerSeat,
            hostedAnalyticsEventsPerMonth: catalog.hostedAnalyticsEventsPerMonthPooled,
            hostedIngressEventsPerMonth: ingressLimit,
        } },
    });
    expect.soft(quota?.quota.meters).toContainEqual(expect.objectContaining({
        metric: 'hosted_ingress_events', baseLimit: ingressLimit, remaining: 1,
    }));
    expect.soft(near).toEqual({ ok: true, accountIds: [member.id] });
    expect.soft(refusal).toEqual({
        ok: false, error: 'hosted_ingress_events_limit', limit: ingressLimit, current: ingressLimit,
    });
});

it('reads a configured plan when Teams are not configured', async () => {
    const now = new Date('2026-12-06T12:00:00.000Z');
    const env = { HAPPIER_PLANS__CONFIG: JSON.stringify({ ...HAPPIER_CLOUD_PLANS_CONFIG_V1, teams: null }) };
    const account = await db.account.create({ data: { publicKey: `pk-${randomUUID()}`, plan: 'pro' } });
    await db.hostedUsageBucket.create({ data: { ownerKind: 'account', ownerId: account.id,
        period: '2026-12', metric: 'growth_gsc_syncs', reserved: 0, settled: 26 } });
    expect(await readNearLimitSelection({
        env, now, accountIds: [account.id],
    })).toEqual({ ok: true, accountIds: [account.id] });
});

it('keeps Cloud Free ingress at its catalog limit when the custom ingress default differs', async () => {
    const now = new Date('2026-12-06T12:00:00.000Z');
    const env = { HAPPIER_PLANS__CONFIG: 'cloud', HAPPIER_INGRESS__EVENTS_PER_MONTH_MAX: '4' };
    const account = await db.account.create({ data: { publicKey: `pk-${randomUUID()}` } });
    const limit = HAPPIER_CLOUD_PLANS_CATALOG_V1.free.limits.hostedIngressEventsPerMonth!;
    expect(await inTx(tx => admitHostedIngressEventInTx(tx, {
        accountId: account.id, env, now, requestedEvents: limit,
    }))).toMatchObject({ ok: true, allowance: { kind: 'limited', value: limit } });
    expect(await inTx(tx => admitHostedIngressEventInTx(tx, { accountId: account.id, env, now }))).toEqual({
        ok: false, error: 'hosted_ingress_events_limit', limit, current: limit,
    });
});

it('does not classify an unknown persisted plan with a fabricated base allowance', async () => {
    const now = new Date('2026-12-06T12:00:00.000Z');
    const env = { HAPPIER_PLANS__CONFIG: JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1) };
    const account = await db.account.create({ data: { publicKey: `pk-${randomUUID()}`, plan: 'unknown-plan' } });
    const free = await db.account.create({ data: { publicKey: `pk-${randomUUID()}` } });
    await db.hostedUsageBucket.createMany({ data: [
        { ownerKind: 'account', ownerId: account.id,
            period: '2026-12', metric: 'hosted_ingress_events', reserved: 0, settled: 4_200 },
        { ownerKind: 'account', ownerId: free.id,
            period: '2026-12', metric: 'hosted_ingress_events', reserved: 0, settled: 900 },
    ] });
    expect(await readNearLimitSelection({
        env, now, accountIds: [account.id, free.id],
    })).toEqual({ ok: true, accountIds: [free.id] });
});

it('returns a typed quota unavailable result for unreadable plan config', async () => {
    expect(await readNearLimitSelection({
        env: { HAPPIER_PLANS__CONFIG: '{' }, now: new Date('2026-12-06T12:00:00.000Z'), take: 1,
    })).toEqual({ ok: false, error: 'plan_config_unavailable' });
});
