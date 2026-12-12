import { randomUUID } from "node:crypto";

import { HAPPIER_CLOUD_PLANS_CONFIG_V1 } from "@happier-dev/protocol";
import type { Prisma } from "@prisma/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { hostedVoiceBridgeTestEnv } from "@/app/api/routes/voice/hostedVoiceBridge.testkit";
import { readHostedVoiceQuota } from "@/app/voice/hostedVoiceQuota";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createDbMaintenanceClient, onDbClientQuery } from "@/storage/prisma";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { createAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { registerVoiceMintRoute } from "@/app/api/routes/voice/registerVoiceMintRoute";

import { resolveLimitTable } from "./accountLimits";
import {
    readHostedUsageBucketInTx,
    releaseHostedUsageBucketInTx,
    reserveHostedUsageBucketInTx,
    settleHostedUsageBucketInTx,
} from "./hostedUsageBucket";
import {
    accountTierWhere,
    admitAutomationConcurrentRunInTx,
    admitConcurrentInteractiveRunInTx,
    admitHostedAnalyticsEventsInTx,
    admitHostedHomeCreationInTx,
    admitHostedGrowthSocialScheduleInTx,
    admitHostedIngressEventInTx,
    admitServerMonitorProbeInTx,
    admitWebhookDeliveryInTx,
    readAccountLimitsInTx,
    readAccountAlwaysOnCapacityInTx,
    readAccountPlanEntitlementInTx,
    readAccountEntitlementPageInTx,
    readHostedAccountLimitsInTx,
    readHostedTeamLimitsInTx,
    readTeamLimitsInTx,
    reserveHostedGrowthUsageInTx,
    TEAM_LIMIT_SCALING_DIMENSION,
} from "./accountPlanEntitlement";
import { readEffectiveAccountPlanPageInTx } from "./accountEntitlementSql";

const DAY_MS = 86_400_000;

const PLUS = {
    id: "plus",
    name: "Happier Plus",
    limits: {
        sessionRetentionDays: 90,
        subagentRetentionDays: 14,
        toolOutputRetentionDays: null,
        pinnedSessions: 100,
        artifactStorageBytes: 1_000,
        voiceMinutesPerMonth: 10,
        voiceConcurrentSessions: 1,
        includedManagedServers: 1,
        includedServerMonitors: 5,
        automationConcurrentRuns: 2,
        hostedHomesMax: 0,
    },
    prices: [{ interval: "month", amountMinor: 299, currency: "usd" }],
};

const PRO = {
    id: "pro",
    name: "Happier Pro",
    limits: {
        sessionRetentionDays: 365,
        subagentRetentionDays: 30,
        toolOutputRetentionDays: null,
        pinnedSessions: 500,
        artifactStorageBytes: 5_000,
        voiceMinutesPerMonth: 60,
        voiceConcurrentSessions: 2,
        includedManagedServers: 3,
        includedServerMonitors: 25,
        serverMonitorProbesPerMonth: 100_000,
        automationConcurrentRuns: 2,
        webhookDeliveriesPerMonth: 2,
        hostedHomesMax: 1,
        hostedAnalyticsEventsPerMonth: 100_000,
    },
    prices: [{ interval: "month", amountMinor: 1900, currency: "usd" }],
};

const CLOUD_ENV = {
    HAPPIER_PLANS__CONFIG: JSON.stringify({
        v: 1,
        graceDays: 30,
        plans: [PLUS, PRO],
        teams: {
            freeSeats: 0,
            limitsFromPlanId: "pro",
            seatPrices: [{ interval: "month", amountMinor: 2400, currency: "usd" }],
        },
        supporter: null,
    }),
    HAPPIER_SESSION_PINS__MAX: "50",
    HAPPIER_FEATURE_VOICE__ENABLED: "true",
    HAPPIER_FEATURE_VOICE__REQUIRE_SUBSCRIPTION: "false",
    VOICE_MAX_SESSION_SECONDS: "60",
    ...hostedVoiceBridgeTestEnv,
};

describe("Hosted-service limits, Team precedence, and fail-closed spend protection", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-hosted-limits-",
            initAuth: false,
            initEncrypt: false,
            initFiles: false,
        });
    }, 120_000);

    beforeEach(() => {
        harness.resetEnv();
        Object.assign(process.env, CLOUD_ENV);
    });

    it("admits the advertised 500k pooled Cloud Team Analytics events", async () => {
        const team = await db.team.create({ data: { name: "Analytics Preview", paidSeats: 2 }, select: { id: true } });
        const cloudEnv = { ...CLOUD_ENV, HAPPIER_PLANS__CONFIG: "cloud" };
        const admitted = await inTx(tx => admitHostedAnalyticsEventsInTx(tx, { teamId: team.id }, 499_999, 1, cloudEnv));
        expect(admitted).toMatchObject({ ok: true, allowance: { kind: "limited", value: 500_000 } });
        const refused = await inTx(tx => admitHostedAnalyticsEventsInTx(tx, { teamId: team.id }, 500_000, 1, cloudEnv));
        expect(refused).toMatchObject({ ok: false, error: "hosted_analytics_events_limit" });
    });

    it("extends only the granted UTC month and attributes Team reservations to the requester", async () => {
        const account = await db.account.create({ data: { publicKey: `pk-${randomUUID()}` }, select: { id: true } });
        const team = await db.team.create({ data: { name: `Quota ${randomUUID()}` }, select: { id: true } });
        const december = new Date("2026-12-31T23:59:00.000Z");
        await db.usageGrant.create({ data: {
            ownerKind: "account", ownerId: account.id, accountId: account.id,
            meter: "hosted_ingress_events", period: "2026-12", amount: 2,
            expiresAt: new Date("2027-01-01T00:00:00.000Z"), status: "applied",
        } });
        const key = { ownerKind: "account" as const, ownerId: account.id, metric: "hosted_ingress_events" as const };
        expect((await inTx(tx => reserveHostedUsageBucketInTx(tx, { ...key, delta: 3, limit: 1, now: december }))).ok).toBe(true);
        expect((await inTx(tx => reserveHostedUsageBucketInTx(tx, { ...key, delta: 1, limit: 1, now: december }))).ok).toBe(false);
        expect((await inTx(tx => reserveHostedUsageBucketInTx(tx, { ...key, delta: 2, limit: 1,
            now: new Date("2027-01-01T00:00:00.000Z") }))).ok).toBe(false);

        for (const metric of ['growth_crawl_pages', 'growth_gsc_syncs', 'growth_social_jobs', 'analytics_events'] as const) {
            await db.usageGrant.create({ data: { ownerKind: 'account', ownerId: account.id, accountId: account.id,
                meter: metric, period: '2026-12', amount: 2, status: 'applied',
                expiresAt: new Date('2027-01-01T00:00:00.000Z') } });
            expect((await inTx(tx => reserveHostedUsageBucketInTx(tx, {
                ownerKind: 'account', ownerId: account.id, metric, delta: 3, limit: 1, now: december,
            }))).ok).toBe(true);
        }
        await db.usageGrant.create({ data: { ownerKind: 'account', ownerId: account.id, accountId: account.id,
            meter: 'server_monitor_probes', period: '2026-12', amount: 2, status: 'applied',
            expiresAt: new Date('2027-01-01T00:00:00.000Z') } });
        expect((await inTx(tx => reserveHostedUsageBucketInTx(tx, { ownerKind: 'account', ownerId: account.id,
            metric: 'server_monitor_probes', delta: 2, limit: 1, now: december }))).ok).toBe(false);

        const teamKey = { ownerKind: "team" as const, ownerId: team.id, metric: "growth_social_jobs" as const,
            accountId: account.id, now: december };
        expect((await inTx(tx => reserveHostedUsageBucketInTx(tx, { ...teamKey, delta: 2, limit: 3 }))).ok).toBe(true);
        await inTx(tx => settleHostedUsageBucketInTx(tx, { ...teamKey, reservedDelta: 2, settledDelta: 1 }));
        expect(await db.hostedUsageAttribution.findUnique({ where: {
            ownerKind_ownerId_period_metric_accountId: {
                ownerKind: "team", ownerId: team.id, period: "2026-12", metric: "growth_social_jobs", accountId: account.id,
            },
        } })).toMatchObject({ reserved: 0, settled: 1 });
    });

    it("charges a selected Social Team rather than the member's winning entitlement Team", async () => {
        const account = await db.account.create({ data: { publicKey: `pk-${randomUUID()}` } });
        const teams = await Promise.all(['One', 'Two'].map(name => db.team.create({ data: { name, paidSeats: 1 } })));
        await db.teamMembership.createMany({ data: teams.map(team => ({ teamId: team.id,
            accountId: account.id, role: 'member', status: 'active' })) });
        const env = { ...CLOUD_ENV, HAPPIER_PLANS__CONFIG: JSON.stringify({
            v: 1, graceDays: 30, supporter: null,
            plans: [{ ...PRO, limits: { ...PRO.limits, growthSocialJobsPerMonth: 2 } }],
            teams: { freeSeats: 0, limitsFromPlanId: 'pro', seatPrices: [] },
        }) };
        const now = new Date('2026-12-15T12:00:00.000Z');
        const winner = await inTx(tx => readHostedAccountLimitsInTx(tx, account.id, env, now));
        expect(winner.ok).toBe(true);
        if (!winner.ok || !winner.team) throw new Error('test requires Team entitlement');
        const selected = teams.find(team => team.id !== winner.team!.id)!;
        expect((await inTx(tx => reserveHostedGrowthUsageInTx(tx, {
            accountId: account.id, teamId: selected.id, env, now, metric: 'growth_social_jobs', units: 1,
        }))).ok).toBe(true);
        expect(await db.hostedUsageBucket.findFirst({ where: { ownerKind: 'team', ownerId: selected.id,
            metric: 'growth_social_jobs' } })).toMatchObject({ reserved: 1, settled: 0 });
        expect(await db.hostedUsageBucket.findFirst({ where: { ownerKind: 'team', ownerId: winner.team.id,
            metric: 'growth_social_jobs' } })).toBeNull();
        const unfunded = await db.team.create({ data: { name: 'Unfunded', paidSeats: 0 } });
        await db.teamMembership.create({ data: { teamId: unfunded.id, accountId: account.id,
            role: 'member', status: 'active' } });
        expect(await inTx(tx => admitHostedGrowthSocialScheduleInTx(tx, account.id, env, now, unfunded.id)))
            .toMatchObject({ ok: false, error: 'growth_social_plan_required' });
    });

    it("admits a reset from zero base allowance at hosted ingress and analytics entry", async () => {
        const account = await db.account.create({ data: { publicKey: `pk-${randomUUID()}` }, select: { id: true } });
        const now = new Date('2026-12-15T12:00:00.000Z');
        const env = { ...CLOUD_ENV, HAPPIER_INGRESS__EVENTS_PER_MONTH_MAX: '0' };
        for (const meter of ['hosted_ingress_events', 'analytics_events']) {
            await db.usageGrant.create({ data: { ownerKind: 'account', ownerId: account.id, accountId: account.id,
                meter, amount: 2, period: '2026-12', status: 'applied',
                expiresAt: new Date('2027-01-01T00:00:00.000Z') } });
        }
        expect((await inTx(tx => admitHostedIngressEventInTx(tx, { accountId: account.id, env, now, requestedEvents: 2 }))).ok).toBe(true);
        expect(await inTx(tx => admitHostedIngressEventInTx(tx, { accountId: account.id, env, now, requestedEvents: 1 }))).toMatchObject({
            ok: false, error: 'hosted_ingress_events_limit', limit: 2,
        });
        expect((await inTx(tx => admitHostedAnalyticsEventsInTx(tx, account.id, 0, 2, env, now))).ok).toBe(true);
        expect((await inTx(tx => reserveHostedUsageBucketInTx(tx, { ownerKind: 'account', ownerId: account.id,
            metric: 'analytics_events', delta: 2, limit: 0, now }))).ok).toBe(true);
        expect((await inTx(tx => reserveHostedUsageBucketInTx(tx, { ownerKind: 'account', ownerId: account.id,
            metric: 'analytics_events', delta: 1, limit: 0, now }))).ok).toBe(false);
    });

    it("bounds Cloud Voice sessions when no operator session setting is supplied", async () => {
        const account = await db.account.create({ data: { publicKey: `pk-${randomUUID()}`,
            plan: "pro", planSource: "manual" }, select: { id: true } });
        const cloudEnv = { ...CLOUD_ENV, HAPPIER_PLANS__CONFIG: "cloud", VOICE_MAX_SESSION_SECONDS: undefined };
        const quota = await inTx(tx => readHostedVoiceQuota(tx, account.id, cloudEnv, new Date()));
        expect(quota).toMatchObject({ ok: true, maxSessionSeconds: 1_200 });
    });

    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    afterAll(async () => {
        await harness.close();
    });

    it("reserves Growth against the effective Plan and its Account or Team bucket", async () => {
        const now = new Date("2026-12-01T00:00:00Z");
        const env = { HAPPIER_PLANS__CONFIG: JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1) };
        const pro = await db.account.create({ data: { publicKey: randomUUID(), plan: "pro" } });
        const free = await db.account.create({ data: { publicKey: randomUUID() } });
        const teammate = await db.account.create({ data: { publicKey: randomUUID() } });
        const reserve = (accountId: string, metric: Parameters<typeof reserveHostedGrowthUsageInTx>[1]["metric"],
            units: number, planEnv: NodeJS.ProcessEnv = env) =>
            inTx(tx => reserveHostedGrowthUsageInTx(tx, { accountId, env: planEnv, now, metric, units }));

        expect(await reserve(free.id, "growth_crawl_pages", 1, {})).toMatchObject({ ok: true });
        expect(await reserve(free.id, "growth_crawl_pages", 1)).toMatchObject({
            ok: false, error: "bucket_limit_exceeded", limit: 0,
        });
        expect(await reserve(pro.id, "growth_crawl_pages", 1, CLOUD_ENV)).toEqual({
            ok: false, error: "bucket_limit_exceeded", limit: 0, used: 0,
        });
        expect(await reserve(pro.id, "growth_crawl_pages", 1)).toMatchObject({
            ok: true, bucket: { ownerKind: "account", ownerId: pro.id, reserved: 1 },
        });
        expect(await reserve(pro.id, "growth_gsc_syncs", 32)).toEqual({
            ok: false, error: "bucket_limit_exceeded", limit: 31, used: 0,
        });
        expect(await reserve(pro.id, "growth_social_jobs", 63)).toEqual({
            ok: false, error: "bucket_limit_exceeded", limit: 62, used: 0,
        });

        const team = await db.team.create({ data: { name: "Growth Team", paidSeats: 2 } });
        await db.teamMembership.createMany({ data: [free, teammate].map(({ id: accountId }) => ({
            accountId, teamId: team.id, role: "member", status: "active",
        })) });
        expect(await reserve(free.id, "growth_crawl_pages", 5_000)).toMatchObject({
            ok: true, bucket: { ownerKind: "team", ownerId: team.id, reserved: 5_000 },
        });
        expect(await reserve(teammate.id, "growth_crawl_pages", 1)).toEqual({
            ok: false, error: "bucket_limit_exceeded", limit: 5_000, used: 5_000,
        });
    });

    it("reads purchased Always-On units only for capacity consumers with active entitlement", async () => {
        const now = new Date();
        const managedProductId = randomUUID();
        const env = { ...CLOUD_ENV, HAPPIER_PLANS__CONFIG: JSON.stringify({
            ...JSON.parse(CLOUD_ENV.HAPPIER_PLANS__CONFIG),
            alwaysOn: { planId: PRO.id, managedServers: { polarProductId: managedProductId, amountMinor: 400 },
                serverMonitors: { polarProductId: randomUUID(), amountMinor: 500 } },
        }) };
        const active = await db.account.create({ data: { publicKey: randomUUID(), plan: PRO.id, planSource: "polar",
            planEndsAt: new Date(now.getTime() + DAY_MS) } });
        const free = await db.account.create({ data: { publicKey: randomUUID() } });
        const cacheKey = (id: string) => `billing.polar-monthly-add-ons.v1:${id}`;
        await db.simpleCache.createMany({ data: [active, free].map(({ id }) => ({
            key: cacheKey(id),
            value: JSON.stringify({ managedServers: { productId: managedProductId, units: 2 }, serverMonitors: null }),
        })) });
        const reads: string[] = [];
        const client = await createDbMaintenanceClient("sqlite", undefined, { log: [{ emit: "event", level: "query" }] });
        onDbClientQuery(client, event => {
            if (/^\s*SELECT\b.*SimpleCache/is.test(event.query)) reads.push(event.params);
        });
        await client.$connect();
        try {
            const base = await client.$transaction(tx => readHostedAccountLimitsInTx(tx, active.id, env, now));
            const available = await client.$transaction(tx => readAccountAlwaysOnCapacityInTx(tx, free.id, resolveLimitTable(env), now));
            expect(reads).toEqual([]);
            expect(base).toMatchObject({ ok: true, plan: { id: PRO.id } });
            expect(available).toMatchObject({ status: "available", managedServers: { addOnUnits: 0 } });

            const capacity = await client.$transaction(tx => readAccountAlwaysOnCapacityInTx(tx, active.id, resolveLimitTable(env), now));
            expect(capacity).toMatchObject({ status: "active", managedServers: { addOnUnits: 2 } });
            expect(reads).toHaveLength(1);
        } finally {
            await client.$disconnect();
        }
    });

    it("keeps retention grace separate from the winning plan’s Voice payment block", async () => {
        const now = new Date();
        const account = await db.account.create({ data: {
            publicKey: randomUUID(), plan: PRO.id, planSource: "polar",
            planEndsAt: new Date(now.getTime() - DAY_MS),
        } });
        const hosted = await inTx(tx => readHostedAccountLimitsInTx(tx, account.id, CLOUD_ENV, now));
        expect(hosted).toMatchObject({ ok: true, inGrace: true, voiceBillingBlocked: false,
            limits: { sessionRetentionDays: PRO.limits.sessionRetentionDays } });
        expect(hosted.ok && hosted.limits.voiceMinutesPerMonth).not.toBe(PRO.limits.voiceMinutesPerMonth);
        const team = await db.team.create({ data: { name: "Paid independent Team", paidSeats: 2 } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: account.id, role: "member", status: "active" } });
        // An expired personal plan in 90-day retention grace must not shadow an active paid Team.
        expect(await inTx(tx => readHostedAccountLimitsInTx(tx, account.id, CLOUD_ENV, now)))
            .toMatchObject({ ok: true, team: { id: team.id }, inGrace: false, voiceBillingBlocked: false });
        const largerExpiredTeam = await db.team.create({ data: {
            name: "Larger Team in retention grace", paidSeats: 10, planEndsAt: new Date(now.getTime() - DAY_MS),
        } });
        await db.teamMembership.create({ data: {
            teamId: largerExpiredTeam.id, accountId: account.id, role: "member", status: "active",
        } });
        expect(await inTx(tx => readHostedAccountLimitsInTx(tx, account.id, CLOUD_ENV, now)))
            .toMatchObject({ ok: true, team: { id: team.id }, inGrace: false, voiceBillingBlocked: false });
        await db.account.update({ where: { id: account.id }, data: { plan: PLUS.id } });
        expect(await inTx(tx => readHostedAccountLimitsInTx(tx, account.id, CLOUD_ENV, now)))
            .toMatchObject({ ok: true, team: { id: team.id }, inGrace: false, voiceBillingBlocked: false });
        await db.team.update({ where: { id: team.id }, data: { planVoiceBillingBlocked: true } });
        expect(await inTx(tx => readHostedAccountLimitsInTx(tx, account.id, CLOUD_ENV, now)))
            .toMatchObject({ ok: true, team: { id: team.id }, inGrace: false, voiceBillingBlocked: true,
                limits: { voiceMinutesPerMonth: PRO.limits.voiceMinutesPerMonth, voiceConcurrentSessions: PRO.limits.voiceConcurrentSessions } });
        await db.account.update({ where: { id: account.id }, data: {
            plan: PRO.id, planEndsAt: new Date(now.getTime() + DAY_MS), planVoiceBillingBlocked: false,
        } });
        expect(await inTx(tx => readHostedAccountLimitsInTx(tx, account.id, CLOUD_ENV, now)))
            .toMatchObject({ ok: true, team: null, inGrace: false, voiceBillingBlocked: false });
        await db.account.update({ where: { id: account.id }, data: { planVoiceBillingBlocked: true } });
        expect(await inTx(tx => readHostedAccountLimitsInTx(tx, account.id, CLOUD_ENV, now)))
            .toMatchObject({ ok: true, team: null, inGrace: false, voiceBillingBlocked: true, limits: PRO.limits });
    });

    it("applies highest live plan wins across personal plan and paid Team in both entitlement and accountTierWhere", async () => {
        const now = new Date();
        const table = resolveLimitTable(process.env);
        if (!table.ok) throw new Error(table.error);

        const account = await db.account.create({
            data: {
                publicKey: `pk-${randomUUID()}`,
                plan: "plus",
                planSource: "polar",
                planEndsAt: new Date(now.getTime() + 15 * DAY_MS),
            },
            select: { id: true },
        });
        const team = await db.team.create({
            data: {
                name: "Acme",
                paidSeats: 2,
                planEndsAt: new Date(now.getTime() + 20 * DAY_MS),
            },
            select: { id: true },
        });
        await db.teamMembership.create({
            data: { teamId: team.id, accountId: account.id, role: "owner", status: "active" },
        });

        const entitlement = await inTx((tx) => readAccountPlanEntitlementInTx(tx, account.id, table, now));
        expect(entitlement?.resolved.plan?.id).toBe("pro");
        expect(entitlement?.team?.id).toBe(team.id);

        const plusMatch = await db.account.count({
            where: { AND: [{ id: account.id }, accountTierWhere("plus", table, now)] },
        });
        const proMatch = await db.account.count({
            where: { AND: [{ id: account.id }, accountTierWhere("pro", table, now)] },
        });
        expect(plusMatch).toBe(0);
        expect(proMatch).toBe(1);

        await db.teamMembership.update({ where: { teamId_accountId: { teamId: team.id, accountId: account.id } },
            data: { role: "guest" } });
        const guestEntitlement = await inTx(tx => readAccountPlanEntitlementInTx(tx, account.id, table, now));
        expect(guestEntitlement?.team).toBeNull();
        expect(guestEntitlement?.resolved.plan?.id).toBe("plus");
        expect(await db.account.count({ where: { AND: [{ id: account.id }, accountTierWhere("pro", table, now)] } })).toBe(0);
        expect(await db.account.count({ where: { AND: [{ id: account.id }, accountTierWhere("plus", table, now)] } })).toBe(1);

        await db.teamMembership.update({ where: { teamId_accountId: { teamId: team.id, accountId: account.id } },
            data: { role: "member" } });
        await db.account.update({ where: { id: account.id }, data: {
            plan: "pro", planEndsAt: new Date(now.getTime() - DAY_MS),
        } });
        const graceEntitlement = await inTx(tx => readAccountPlanEntitlementInTx(tx, account.id, table, now));
        expect(graceEntitlement?.team?.id).toBe(team.id);
        expect(graceEntitlement?.resolved.plan?.id).toBe("pro");
        expect(await db.account.count({ where: { AND: [{ id: account.id }, accountTierWhere("pro", table, now)] } })).toBe(1);

        await db.team.update({ where: { id: team.id }, data: { planEndsAt: now } });
        await db.account.update({ where: { id: account.id }, data: {
            plan: PLUS.id, planEndsAt: new Date(now.getTime() + DAY_MS),
        } });
        const livePersonal = await inTx(tx => readHostedAccountLimitsInTx(tx, account.id, CLOUD_ENV, now));
        expect(livePersonal).toMatchObject({ ok: true, team: null, inGrace: false, plan: { id: PLUS.id },
            limits: { includedManagedServers: PLUS.limits.includedManagedServers } });
        expect(await db.account.count({ where: { AND: [{ id: account.id }, accountTierWhere("plus", table, now)] } })).toBe(1);
        expect(await db.account.count({ where: { AND: [{ id: account.id }, accountTierWhere("pro", table, now)] } })).toBe(0);
    });

    it("places an expired higher personal plan in the lower paid Team tier", async () => {
        const now = new Date();
        const table = resolveLimitTable({
            HAPPIER_PLANS__CONFIG: JSON.stringify({
                v: 1, graceDays: 30, plans: [PLUS, PRO],
                teams: { freeSeats: 0, limitsFromPlanId: "plus", seatPrices: [] },
                supporter: null,
            }),
        });
        if (!table.ok) throw new Error(table.error);
        const account = await db.account.create({
            data: { publicKey: randomUUID(), plan: "pro", planSource: "polar", planEndsAt: now },
        });
        const team = await db.team.create({ data: { name: randomUUID(), paidSeats: 1 } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: account.id, role: "member", status: "active" } });
        const count = (tier: string) => db.account.count({ where: { id: account.id, ...accountTierWhere(tier, table, now) } });
        const assertSelection = async (tier: string, teamId: string | null) => {
            const entitlement = await inTx(tx => readAccountPlanEntitlementInTx(tx, account.id, table, now));
            expect(entitlement?.resolved.plan?.id).toBe(tier);
            expect(entitlement?.team?.id ?? null).toBe(teamId);
            expect(await count("plus")).toBe(tier === "plus" ? 1 : 0);
            expect(await count("pro")).toBe(tier === "pro" ? 1 : 0);
        };
        await assertSelection("plus", team.id);
        await db.account.update({ where: { id: account.id }, data: { planEndsAt: null } });
        await assertSelection("pro", null);
        await db.account.update({ where: { id: account.id }, data: { planEndsAt: now } });
        await db.teamMembership.update({ where: { teamId_accountId: { teamId: team.id, accountId: account.id } }, data: { role: "guest" } });
        await assertSelection("pro", null);
    });

    it("pages grant owners and grace from one bounded entitlement SELECT", async () => {
        const now = new Date("2026-12-06T12:00:00.000Z");
        const prefix = `quota-page-${randomUUID()}`;
        const accounts = await Promise.all([
            db.account.create({ data: { id: `${prefix}-a`, publicKey: `pk-${randomUUID()}`,
                plan: "pro", planSource: "polar", planEndsAt: new Date("2026-12-05T12:00:00.000Z") } }),
            db.account.create({ data: { id: `${prefix}-b`, publicKey: `pk-${randomUUID()}`,
                plan: "plus", planSource: "polar", planEndsAt: new Date("2027-01-01T00:00:00.000Z") } }),
            db.account.create({ data: { id: `${prefix}-c`, publicKey: `pk-${randomUUID()}`,
                plan: "pro", planSource: "polar", planEndsAt: new Date("2027-01-01T00:00:00.000Z") } }),
            db.account.create({ data: { id: `${prefix}-d`, publicKey: `pk-${randomUUID()}`,
                plan: "plus", planSource: "polar", planEndsAt: new Date("2027-01-01T00:00:00.000Z") } }),
            db.account.create({ data: { id: `${prefix}-e`, publicKey: `pk-${randomUUID()}` } }),
            db.account.create({ data: { id: `${prefix}-f`, publicKey: `pk-${randomUUID()}`,
                plan: "plus", planSource: "polar", planEndsAt: new Date("2026-12-05T12:00:00.000Z") } }),
            db.account.create({ data: { id: `${prefix}-g`, publicKey: `pk-${randomUUID()}`,
                plan: "retired-plan", planSource: "manual" } }),
        ]);
        const team = await db.team.create({ data: { name: `Quota Page ${randomUUID()}`, paidSeats: 2 } });
        await db.teamMembership.createMany({ data: accounts.slice(1, 4).map<Prisma.TeamMembershipCreateManyInput>(account => ({
            teamId: team.id, accountId: account.id, role: "member", status: "active",
        })).concat([{ teamId: team.id, accountId: accounts[4]!.id, role: "guest", status: "active" }]) });
        const graceTeam = await db.team.create({ data: { name: `Grace Team ${randomUUID()}`,
            paidSeats: 2, planEndsAt: new Date("2026-12-05T12:00:00.000Z") } });
        await db.teamMembership.create({ data: { teamId: graceTeam.id, accountId: accounts[5]!.id,
            role: "member", status: "active" } });
        const statements: string[] = [];
        const client = await createDbMaintenanceClient("sqlite", undefined, { log: [{ emit: "event", level: "query" }] });
        onDbClientQuery(client, event => statements.push(event.query));
        await client.$connect();
        try {
            statements.length = 0;
            const first = await client.$transaction(tx => readAccountEntitlementPageInTx(tx, {
                env: CLOUD_ENV, now, afterAccountId: `${prefix}-`, take: 2,
            }));
            expect(first).toMatchObject([
                { accountId: accounts[0]!.id, ownerKind: "account", ownerId: accounts[0]!.id,
                    inGrace: true, graceEndsAt: new Date("2027-01-04T12:00:00.000Z"), planConfigAvailable: true },
                { accountId: accounts[1]!.id, ownerKind: "team", ownerId: team.id,
                    inGrace: false, graceEndsAt: null, planConfigAvailable: true },
            ]);
            expect(statements.filter(statement => /^\s*SELECT\b/i.test(statement))).toHaveLength(1);
            statements.length = 0;
            const second = await client.$transaction(tx => readAccountEntitlementPageInTx(tx, {
                env: CLOUD_ENV, now, afterAccountId: first[1]!.accountId, take: 2,
            }));
            expect(second).toMatchObject([
                { accountId: accounts[2]!.id, ownerKind: "account", ownerId: accounts[2]!.id,
                    inGrace: false, graceEndsAt: null, planConfigAvailable: true },
                { accountId: accounts[3]!.id, ownerKind: "team", ownerId: team.id,
                    inGrace: false, graceEndsAt: null, planConfigAvailable: true },
            ]);
            expect(statements.filter(statement => /^\s*SELECT\b/i.test(statement))).toHaveLength(1);
            const third = await client.$transaction(tx => readAccountEntitlementPageInTx(tx, {
                env: CLOUD_ENV, now, afterAccountId: second[1]!.accountId, take: 2,
            }));
            expect(third).toMatchObject([
                { accountId: accounts[4]!.id, ownerKind: "account", ownerId: accounts[4]!.id,
                    inGrace: false, graceEndsAt: null, planConfigAvailable: true },
                { accountId: accounts[5]!.id, ownerKind: "team", ownerId: graceTeam.id,
                    inGrace: true, graceEndsAt: new Date("2027-01-04T12:00:00.000Z"), planConfigAvailable: true },
            ]);
            const unknownPlan = await client.$transaction(tx => readAccountEntitlementPageInTx(tx, {
                env: CLOUD_ENV, now, afterAccountId: accounts[5]!.id, take: 2,
            }));
            expect(unknownPlan).toMatchObject([{ accountId: accounts[6]!.id, ownerKind: "account",
                ownerId: accounts[6]!.id, inGrace: false, graceEndsAt: null, planConfigAvailable: false }]);
            expect(first.map(row => [row.effectivePlanId, row.effectivePlanSource])).toEqual([
                ["pro", "polar"], ["pro", "team"],
            ]);
            expect(second.map(row => [row.effectivePlanId, row.effectivePlanSource])).toEqual([
                ["pro", "polar"], ["pro", "team"],
            ]);
            expect(third.map(row => [row.effectivePlanId, row.effectivePlanSource])).toEqual([
                [null, null], ["pro", "team"],
            ]);
            expect(unknownPlan[0]).toMatchObject({ effectivePlanId: null, effectivePlanSource: null });
            // Retention's nested Prisma predicate must agree with the SQL winner for known plans.
            const table = resolveLimitTable(CLOUD_ENV);
            if (!table.ok) throw new Error(table.error);
            const knownAccounts = accounts.slice(0, 6);
            const effectivePlans = await Promise.all(knownAccounts.map(async account => {
                const entitlement = await client.$transaction(tx => readAccountPlanEntitlementInTx(
                    tx, account.id, table, now, { includeVoiceBilling: false }));
                return { id: account.id, tier: entitlement?.resolved.plan?.id ?? null };
            }));
            for (const tier of [null, ...table.planOrder]) {
                const matched = await client.account.findMany({
                    where: { id: { in: knownAccounts.map(account => account.id) }, ...accountTierWhere(tier, table, now) },
                    select: { id: true },
                });
                expect(matched.map(account => account.id).sort()).toEqual(
                    effectivePlans.filter(account => account.tier === tier).map(account => account.id).sort());
            }
            statements.length = 0;
            const filtered = await client.$transaction(tx => readAccountEntitlementPageInTx(tx, {
                env: CLOUD_ENV, now, afterAccountId: `${prefix}-`, take: 2, planId: "plus", source: "polar",
            }));
            expect(filtered.map(row => row.accountId)).toEqual([]);
            expect(statements.filter(statement => /^\s*SELECT\b/i.test(statement))).toHaveLength(1);
            const inherited = await client.$transaction(tx => readAccountEntitlementPageInTx(tx, {
                env: CLOUD_ENV, now, afterAccountId: `${prefix}-`, take: 2, planId: "pro", source: "team",
            }));
            expect(inherited.map(row => row.accountId)).toEqual([accounts[1]!.id, accounts[3]!.id]);
            const effectivePage = await client.$transaction(tx => readEffectiveAccountPlanPageInTx(tx, {
                env: CLOUD_ENV, now, afterAccountId: `${prefix}-`, take: 1, planId: "pro", source: "team",
                accountIds: accounts.map(account => account.id),
            }));
            expect(effectivePage).toEqual({ ok: true, planOrder: table.planOrder, rows: [{
                accountId: accounts[1]!.id, effectivePlanId: "pro", effectivePlanSource: "team",
                effectivePlanEndsAt: null,
            }] });
            statements.length = 0;
            const individual = await client.$transaction(tx => readAccountPlanEntitlementInTx(
                tx, accounts[1]!.id, table, now, { includeVoiceBilling: false }));
            expect(individual?.team?.id).toBe(team.id);
            expect(statements.filter(statement => /^\s*SELECT\b/i.test(statement))).toHaveLength(1);
        } finally { await client.$disconnect(); }
    });

    it("fails closed on malformed config or unknown plan for hosted limits while staying unlimited on unset self-hosted config", async () => {
        const now = new Date();
        const account = await db.account.create({
            data: { publicKey: `pk-${randomUUID()}`, plan: null },
            select: { id: true },
        });

        // Self-hosted default (no HAPPIER_PLANS__CONFIG) -> resolved allowance is unlimited
        const selfHosted = await inTx((tx) => readHostedAccountLimitsInTx(tx, account.id, {}, now));
        expect(selfHosted.ok).toBe(true);
        if (selfHosted.ok) {
            expect(selfHosted.selfHosted).toBe(true);
            expect(selfHosted.allowances.hostedHomesMax).toEqual({ kind: "unlimited" });
            expect(selfHosted.allowances.includedManagedServers).toEqual({ kind: "unlimited" });
            expect(selfHosted.allowances.voiceMinutesPerMonth).toEqual({ kind: "unlimited" });
        }

        // Malformed config -> fail closed for hosted limits, fail open for retention/readAccountLimitsInTx
        const brokenEnv = { ...CLOUD_ENV, HAPPIER_PLANS__CONFIG: "{broken json" };
        const hostedBroken = await inTx((tx) => readHostedAccountLimitsInTx(tx, account.id, brokenEnv, now));
        expect(hostedBroken).toEqual({ ok: false, error: "plan_config_unavailable" });
        const retentionBroken = await inTx((tx) => readAccountLimitsInTx(tx, account.id, brokenEnv, now));
        expect(retentionBroken.sessionRetentionDays).toBeNull();

        // Unknown plan ID -> fail closed for hosted limits
        const unknownAccount = await db.account.create({
            data: { publicKey: `pk-${randomUUID()}`, plan: "legacy-enterprise" },
            select: { id: true },
        });
        const hostedUnknown = await inTx((tx) => readHostedAccountLimitsInTx(tx, unknownAccount.id, CLOUD_ENV, now));
        expect(hostedUnknown).toEqual({ ok: false, error: "plan_config_unavailable" });
    });

    it("scales only pooled_per_seat limits by paidSeats, keeps workspace_base limits unmultiplied, and keeps personal limits per-Account", async () => {
        const now = new Date();
        const owner = await db.account.create({ data: { publicKey: `pk-${randomUUID()}` }, select: { id: true } });
        const team = await db.team.create({
            data: {
                name: "Pooled",
                paidSeats: 3,
                planEndsAt: new Date(now.getTime() + 10 * DAY_MS),
            },
            select: { id: true },
        });

        expect(TEAM_LIMIT_SCALING_DIMENSION).toMatchObject({
            artifactStorageBytes: "pooled_per_seat",
            automationConcurrentRuns: "pooled_per_seat",
            hostedHomesMax: "workspace_base",
            webhookDeliveriesPerMonth: "workspace_base",
            serverMonitorProbesPerMonth: "workspace_base",
            hostedAnalyticsEventsPerMonth: "workspace_base",
            includedManagedServers: "purchased_slot",
            includedServerMonitors: "purchased_slot",
            managedServers: "purchased_slot",
            serverMonitors: "purchased_slot",
            voiceMinutesPerMonth: "personal",
            voiceConcurrentSessions: "personal",
            sessionRetentionDays: "personal",
            pinnedSessions: "personal",
        });

        const teamLimits = await inTx((tx) => readTeamLimitsInTx(tx, team.id, CLOUD_ENV, now));
        expect(teamLimits).not.toBeNull();
        expect(teamLimits?.paidSeats).toBe(3);
        // Pooled per seat:
        expect(teamLimits?.pooledLimits.artifactStorageBytes).toBe(15_000);
        expect(teamLimits?.pooledAllowances.artifactStorageBytes).toEqual({ kind: "limited", value: 15_000 });
        expect(teamLimits?.pooledLimits.automationConcurrentRuns).toBe(6);
        expect(teamLimits?.pooledAllowances.automationConcurrentRuns).toEqual({ kind: "limited", value: 6 });
        // Purchased slot / workspace base (never multiplied by paidSeats):
        expect(teamLimits?.pooledLimits.includedManagedServers).toBe(3);
        expect(teamLimits?.pooledLimits.includedServerMonitors).toBe(25);
        expect(teamLimits?.pooledLimits.hostedHomesMax).toBe(1);
        expect(teamLimits?.pooledAllowances.hostedHomesMax).toEqual({ kind: "limited", value: 1 });
        // Personal (never seat-multiplied):
        expect(teamLimits?.pooledLimits.voiceMinutesPerMonth).toBe(60);
        expect(teamLimits?.pooledLimits.voiceConcurrentSessions).toBe(2);
        expect(teamLimits?.pooledLimits.sessionRetentionDays).toBe(365);

        const hostedBroken = await inTx((tx) => readHostedTeamLimitsInTx(tx, team.id, { HAPPIER_PLANS__CONFIG: "{bad" }, now));
        expect(hostedBroken).toEqual({ ok: false, error: "plan_config_unavailable" });
    });

    it("inherits base/free voice fallback when a paid plan omits voice fields, disables explicit 0, and rejects null (unlimited) on spend-bearing hosted config", async () => {
        const now = new Date();
        const planOmittingVoice = {
            id: "legacy-paid",
            name: "Legacy Paid",
            limits: {
                sessionRetentionDays: 365,
                subagentRetentionDays: 30,
                toolOutputRetentionDays: null,
                pinnedSessions: 500,
                artifactStorageBytes: null,
            },
            prices: [{ interval: "month", amountMinor: 1900, currency: "usd" }],
        };
        const planZeroVoice = {
            id: "no-voice-paid",
            name: "No Voice Paid",
            limits: {
                sessionRetentionDays: 365,
                subagentRetentionDays: 30,
                toolOutputRetentionDays: null,
                pinnedSessions: 500,
                artifactStorageBytes: null,
                voiceMinutesPerMonth: 0,
                voiceConcurrentSessions: 0,
            },
            prices: [{ interval: "month", amountMinor: 1900, currency: "usd" }],
        };
        const env = {
            ...CLOUD_ENV,
            VOICE_FREE_MINUTES_PER_MONTH: "15",
            VOICE_MAX_CONCURRENT_SESSIONS: "2",
            HAPPIER_PLANS__CONFIG: JSON.stringify({
                v: 1,
                graceDays: 30,
                plans: [planOmittingVoice, planZeroVoice],
                teams: null,
                supporter: null,
            }),
        };

        const inheritedAccount = await db.account.create({
            data: {
                publicKey: `pk-${randomUUID()}`,
                plan: "legacy-paid",
                planSource: "polar",
                planEndsAt: new Date(now.getTime() + 15 * DAY_MS),
            },
            select: { id: true },
        });
        const inherited = await inTx((tx) => readHostedAccountLimitsInTx(tx, inheritedAccount.id, env, now));
        expect(inherited.ok).toBe(true);
        if (inherited.ok) {
            expect(inherited.allowances.voiceMinutesPerMonth).toEqual({ kind: "limited", value: 15 });
            expect(inherited.allowances.voiceConcurrentSessions).toEqual({ kind: "limited", value: 2 });
        }

        const disabledAccount = await db.account.create({
            data: {
                publicKey: `pk-${randomUUID()}`,
                plan: "no-voice-paid",
                planSource: "polar",
                planEndsAt: new Date(now.getTime() + 15 * DAY_MS),
            },
            select: { id: true },
        });
        const disabled = await inTx((tx) => readHostedAccountLimitsInTx(tx, disabledAccount.id, env, now));
        expect(disabled.ok).toBe(true);
        if (disabled.ok) {
            expect(disabled.allowances.voiceMinutesPerMonth).toEqual({ kind: "disabled" });
            expect(disabled.allowances.voiceConcurrentSessions).toEqual({ kind: "disabled" });
        }

        // Setting null ("unlimited") on any spend-bearing hosted limit fails closed as plan_config_unavailable
        const invalidNullEnv = {
            ...CLOUD_ENV,
            HAPPIER_PLANS__CONFIG: JSON.stringify({
                v: 1,
                graceDays: 30,
                plans: [{
                    ...planZeroVoice,
                    limits: { ...planZeroVoice.limits, voiceMinutesPerMonth: null },
                }],
                teams: null,
                supporter: null,
            }),
        };
        const rejected = await inTx((tx) => readHostedAccountLimitsInTx(tx, disabledAccount.id, invalidNullEnv, now));
        expect(rejected).toEqual({ ok: false, error: "plan_config_unavailable" });
    });

    it("enforces all declared Pro caps (automationConcurrentRuns, webhookDeliveriesPerMonth, probe executions, hostedHomesMax, crawl & analytics caps)", async () => {
        const now = new Date();
        const proAccount = await db.account.create({
            data: {
                publicKey: `pk-pro-${randomUUID()}`,
                plan: "pro",
                planSource: "polar",
                planEndsAt: new Date(now.getTime() + 15 * DAY_MS),
            },
            select: { id: true },
        });
        const freeAccount = await db.account.create({
            data: { publicKey: `pk-free-${randomUUID()}`, plan: null },
            select: { id: true },
        });

        // 1. automationConcurrentRuns (Pro = 2)
        const automation = await db.automation.create({
            data: {
                accountId: proAccount.id,
                name: "Test Auto",
                enabled: true,
                targetType: "new_session",
                templateCiphertext: "{}",
            },
            select: { id: true },
        });
        expect((await inTx((tx) => admitAutomationConcurrentRunInTx(tx, proAccount.id, CLOUD_ENV, now))).ok).toBe(true);
        await db.automationRun.createMany({
            data: [
                { automationId: automation.id, accountId: proAccount.id, state: "queued", scheduledAt: now, dueAt: now, causeKind: "manual", causeOccurredAt: now, executionInputEnvelope: "{}" },
                { automationId: automation.id, accountId: proAccount.id, state: "running", scheduledAt: now, dueAt: now, causeKind: "manual", causeOccurredAt: now, executionInputEnvelope: "{}" },
            ],
        });
        expect(await inTx((tx) => admitAutomationConcurrentRunInTx(tx, proAccount.id, CLOUD_ENV, now))).toEqual({
            ok: false,
            error: "automation_concurrent_runs_limit",
            limit: 2,
            current: 2,
        });

        // 2. Webhook ingress (Pro = 2), using the configured legacy plan field.
        for (let index = 0; index < 2; index++) {
            expect((await inTx(tx => admitWebhookDeliveryInTx(tx, proAccount.id, CLOUD_ENV, now))).ok).toBe(true);
        }
        expect(await inTx((tx) => admitWebhookDeliveryInTx(tx, proAccount.id, CLOUD_ENV, now))).toEqual({
            ok: false,
            error: "hosted_ingress_events_limit",
            limit: 2,
            current: 2,
        });

        // 3. Server monitor probe executions (Free disabled; Pro capped at 100_000/mo)
        expect(await inTx((tx) => admitServerMonitorProbeInTx(tx, freeAccount.id, CLOUD_ENV, now))).toEqual({
            ok: false,
            error: "server_monitor_probe_limit",
            limit: 0,
            current: 0,
            park: true,
        });
        expect((await inTx((tx) => admitServerMonitorProbeInTx(tx, proAccount.id, CLOUD_ENV, now))).ok).toBe(true);

        // 4. hostedHomesMax (Pro = 1, Free = 0)
        expect((await inTx((tx) => admitHostedHomeCreationInTx(tx, proAccount.id, 0, CLOUD_ENV, now))).ok).toBe(true);
        expect(await inTx((tx) => admitHostedHomeCreationInTx(tx, proAccount.id, 1, CLOUD_ENV, now))).toEqual({
            ok: false,
            error: "hosted_homes_limit",
            limit: 1,
            current: 1,
        });

        // 5. Hosted analytics event caps (Pro = 100_000 events)
        expect((await inTx((tx) => admitHostedAnalyticsEventsInTx(tx, proAccount.id, 99_500, 500, CLOUD_ENV, now))).ok).toBe(true);
        expect(await inTx((tx) => admitHostedAnalyticsEventsInTx(tx, proAccount.id, 99_500, 501, CLOUD_ENV, now))).toEqual({
            ok: false,
            error: "hosted_analytics_events_limit",
            limit: 100_000,
            current: 99_500,
        });

        const capEnv = {
            HAPPIER_RUNS__CONCURRENT_INTERACTIVE_MAX: "1",
            HAPPIER_INGRESS__EVENTS_PER_MONTH_MAX: "5",
        };

        // Concurrent interactive runs: counts ONLY top-level (workDepth = 0) in_progress SessionTurns
        const session = await db.session.create({
            data: { accountId: freeAccount.id, tag: `s-${randomUUID().slice(0, 8)}`, metadata: "{}" },
            select: { id: true },
        });
        // Subagent (workDepth = 1) and completed top-level turn do NOT count
        await db.sessionTurn.createMany({
            data: [
                { sessionId: session.id, turnId: `t-sub-${randomUUID().slice(0, 6)}`, status: "in_progress", workDepth: 1, startedAt: BigInt(now.getTime()), updatedAt: BigInt(now.getTime()) },
                { sessionId: session.id, turnId: `t-done-${randomUUID().slice(0, 6)}`, status: "completed", workDepth: 0, startedAt: BigInt(now.getTime()), updatedAt: BigInt(now.getTime()) },
            ],
        });
        expect((await inTx((tx) => admitConcurrentInteractiveRunInTx(tx, { accountId: freeAccount.id, env: capEnv, now }))).ok).toBe(true);
        await db.sessionTurn.create({
            data: { sessionId: session.id, turnId: `t-top-${randomUUID().slice(0, 6)}`, status: "in_progress", workDepth: 0, startedAt: BigInt(now.getTime()), updatedAt: BigInt(now.getTime()) },
        });
        expect(await inTx((tx) => admitConcurrentInteractiveRunInTx(tx, { accountId: freeAccount.id, env: capEnv, now }))).toEqual({
            ok: false,
            error: "concurrent_interactive_runs_limit",
            limit: 1,
            current: 1,
        });

        const admitIngress = () => inTx(tx => admitHostedIngressEventInTx(tx, { accountId: freeAccount.id, env: capEnv, now }));
        for (let index = 0; index < 5; index++) expect((await admitIngress()).ok).toBe(true);
        expect(await admitIngress()).toEqual({
            ok: false,
            error: "hosted_ingress_events_limit",
            limit: 5,
            current: 5,
        });
    });

    it("routes Voice mint through readHostedAccountLimitsInTx with subscription provenance and fail-closed config", async () => {
        process.env.VOICE_GLOBAL_PROVIDER_USD_PER_DAY_MAX = "10";
        process.env.VOICE_PROVIDER_USD_PER_MINUTE = "0.1";
        const now = new Date();
        const account = await db.account.create({
            data: {
                publicKey: `pk-${randomUUID()}`,
                plan: "pro",
                planSource: "polar",
                planEndsAt: new Date(now.getTime() + 15 * DAY_MS),
            },
            select: { id: true },
        });
        const app = createAuthenticatedTestApp();
        registerVoiceMintRoute(app, "/v1/voice/lease/mint", undefined, () => true);
        try {
            const first = await app.inject({
                method: "POST",
                url: "/v1/voice/lease/mint",
                headers: { "x-test-user-id": account.id },
                payload: {},
            });
            expect(first.statusCode, first.body).toBe(200);
            const lease = await db.voiceSessionLease.findFirstOrThrow({ where: { accountId: account.id } });
            expect(lease.grantedBy).toBe("subscription");

            // Plus allows 2 concurrent sessions -> 2nd succeeds, 3rd returns 429
            const second = await app.inject({
                method: "POST",
                url: "/v1/voice/lease/mint",
                headers: { "x-test-user-id": account.id },
                payload: {},
            });
            expect(second.statusCode, second.body).toBe(200);
            const third = await app.inject({
                method: "POST",
                url: "/v1/voice/lease/mint",
                headers: { "x-test-user-id": account.id },
                payload: {},
            });
            expect(third.statusCode).toBe(429);

            // Malformed HAPPIER_PLANS__CONFIG fails closed with 503 misconfigured
            process.env.HAPPIER_PLANS__CONFIG = "{broken";
            const broken = await app.inject({
                method: "POST",
                url: "/v1/voice/lease/mint",
                headers: { "x-test-user-id": account.id },
                payload: {},
            });
            expect(broken.statusCode).toBe(503);
            expect(broken.json()).toEqual({ allowed: false, reason: "misconfigured" });
        } finally {
            await app.close();
        }
    });

    it("enforces Free defaults, Team Voice grace blocking, bundled managed-server probe exemption, and atomic HostedUsageBucket", async () => {
        const now = new Date();
        const freeAccount = await db.account.create({
            data: { publicKey: `pk-${randomUUID()}`, plan: null },
            select: { id: true },
        });
        const teamOwner = await db.account.create({
            data: { publicKey: `pk-${randomUUID()}`, plan: null },
            select: { id: true },
        });
        const team = await db.team.create({
            data: {
                name: "Voice Team",
                planEndsAt: new Date(now.getTime() + 10 * DAY_MS),
                planVoiceBillingBlocked: false,
                paidSeats: 2,
            },
            select: { id: true },
        });
        await db.teamMembership.create({
            data: { teamId: team.id, accountId: teamOwner.id, role: "owner", status: "active" },
        });

        // 1. Free defaults when paid plans are configured: automationConcurrentRuns = 3, hostedIngressEventsPerMonth = 1_000
        const freeLimits = await inTx((tx) => readHostedAccountLimitsInTx(tx, freeAccount.id, CLOUD_ENV, now));
        expect(freeLimits.ok).toBe(true);
        if (freeLimits.ok) {
            expect(freeLimits.limits.automationConcurrentRuns).toBe(3);
            expect(freeLimits.limits.hostedIngressEventsPerMonth).toBe(1_000);
        }
        // Self-hosted with unset config keeps both unlimited
        const selfHostedLimits = await inTx((tx) => readHostedAccountLimitsInTx(tx, freeAccount.id, {}, now));
        expect(selfHostedLimits.ok).toBe(true);
        if (selfHostedLimits.ok) {
            expect(selfHostedLimits.limits.automationConcurrentRuns).toBeUndefined();
            expect(selfHostedLimits.limits.hostedIngressEventsPerMonth).toBeUndefined();
        }

        // 2. Paid Team member inherits Pro Voice (60 min/mo) when healthy, blocked when team.planVoiceBillingBlocked = true
        const teamVoiceActive = await inTx((tx) => readHostedAccountLimitsInTx(tx, teamOwner.id, CLOUD_ENV, now));
        expect(teamVoiceActive.ok).toBe(true);
        if (teamVoiceActive.ok) {
            expect(teamVoiceActive.voiceBillingBlocked).toBe(false);
            expect(teamVoiceActive.limits.voiceMinutesPerMonth).toBe(60);
            expect(teamVoiceActive.limits.voiceConcurrentSessions).toBe(2);
        }
        await db.team.update({
            where: { id: team.id },
            data: { planVoiceBillingBlocked: true },
        });
        const teamVoiceBlocked = await inTx((tx) => readHostedAccountLimitsInTx(tx, teamOwner.id, CLOUD_ENV, now));
        expect(teamVoiceBlocked.ok).toBe(true);
        if (teamVoiceBlocked.ok) {
            expect(teamVoiceBlocked.voiceBillingBlocked).toBe(true);
        }

        // 3. Managed-server own health/daemon checks (bundledMachineId) require active enrollment + Pro capacity and do NOT spend standalone probe budget
        const proAccount = await db.account.create({
            data: { publicKey: `pk-${randomUUID()}`, plan: "pro", planSource: "polar", planEndsAt: new Date(now.getTime() + 10 * DAY_MS) },
            select: { id: true },
        });
        const managedMachine = await db.machine.create({
            data: { id: `m-${randomUUID().slice(0, 8)}`, accountId: proAccount.id, metadata: "{}", kind: "persistent" },
            select: { id: true },
        });
        await db.simpleCache.create({
            data: { key: `deployment.managed-server-enrollment.v1:${proAccount.id}:${managedMachine.id}`, value: "alwaysOn" },
        });
        const proZeroStandaloneEnv: NodeJS.ProcessEnv = {
            ...CLOUD_ENV,
            HAPPIER_PLANS__CONFIG: JSON.stringify({
                v: 1,
                graceDays: 14,
                plans: [{ ...PRO, limits: { ...PRO.limits, serverMonitorProbesPerMonth: 0 } }],
                teams: null,
                supporter: null,
            }),
        };
        expect(await inTx((tx) => admitServerMonitorProbeInTx(tx, freeAccount.id, proZeroStandaloneEnv, now, { bundledMachineId: managedMachine.id }))).toMatchObject({
            ok: false,
            error: "server_monitor_probe_limit",
        });
        expect((await inTx((tx) => admitServerMonitorProbeInTx(tx, proAccount.id, proZeroStandaloneEnv, now))).ok).toBe(false);
        expect((await inTx((tx) => admitServerMonitorProbeInTx(tx, proAccount.id, proZeroStandaloneEnv, now, { bundledMachineId: managedMachine.id }))).ok).toBe(true);

        // 4. Atomic HostedUsageBucket reserve -> settle -> release -> cap refusal
        const bucketKey = {
            ownerKind: "account" as const,
            ownerId: freeAccount.id,
            period: "2026-12",
            metric: "hosted_ingress_events" as const,
        };
        const r1 = await inTx((tx) => reserveHostedUsageBucketInTx(tx, { ...bucketKey, delta: 600, limit: 1_000, now }));
        expect(r1).toEqual({ ok: true, bucket: { ...bucketKey, reserved: 600, settled: 0 } });
        const r2 = await inTx((tx) => reserveHostedUsageBucketInTx(tx, { ...bucketKey, delta: 500, limit: 1_000, now }));
        expect(r2).toEqual({ ok: false, error: "bucket_limit_exceeded", limit: 1_000, used: 600 });
        const s1 = await inTx((tx) => settleHostedUsageBucketInTx(tx, { ...bucketKey, reservedDelta: 600, settledDelta: 400, now }));
        expect(s1).toEqual({ ...bucketKey, reserved: 0, settled: 400 });
        const r3 = await inTx((tx) => reserveHostedUsageBucketInTx(tx, { ...bucketKey, delta: 500, limit: 1_000, now }));
        expect(r3).toEqual({ ok: true, bucket: { ...bucketKey, reserved: 500, settled: 400 } });
        const rel = await inTx((tx) => releaseHostedUsageBucketInTx(tx, { ...bucketKey, reservedDelta: 500, now }));
        expect(rel).toEqual({ ...bucketKey, reserved: 0, settled: 400 });
        const finalBucket = await inTx((tx) => readHostedUsageBucketInTx(tx, bucketKey));
        expect(finalBucket).toEqual({ ...bucketKey, reserved: 0, settled: 400 });

        // 5. Concurrent reserve / settle atomicity and erasure-safety
        const raceKey = {
            ownerKind: "account" as const,
            ownerId: freeAccount.id,
            period: "2026-12",
            metric: "analytics_events" as const,
        };
        const reserveOutcomes = await Promise.all(
            Array.from({ length: 10 }, () =>
                inTx((tx) => reserveHostedUsageBucketInTx(tx, { ...raceKey, delta: 3, limit: 10, now })),
            ),
        );
        const admitted = reserveOutcomes.filter((r) => r.ok);
        const refused = reserveOutcomes.filter((r) => !r.ok);
        expect(admitted).toHaveLength(3);
        expect(refused).toHaveLength(7);
        expect(await inTx((tx) => readHostedUsageBucketInTx(tx, raceKey))).toEqual({ ...raceKey, reserved: 9, settled: 0 });

        await Promise.all(
            Array.from({ length: 3 }, () =>
                inTx((tx) => settleHostedUsageBucketInTx(tx, { ...raceKey, reservedDelta: 3, settledDelta: 2, now })),
            ),
        );
        expect(await inTx((tx) => readHostedUsageBucketInTx(tx, raceKey))).toEqual({ ...raceKey, reserved: 0, settled: 6 });

        // Settlement after erasure must leave the bucket absent
        await db.hostedUsageBucket.deleteMany({ where: raceKey });
        const afterErase = await inTx((tx) =>
            settleHostedUsageBucketInTx(tx, { ...raceKey, reservedDelta: 3, settledDelta: 2, now }),
        );
        expect(afterErase).toEqual({ ...raceKey, reserved: 0, settled: 0 });
        expect(await db.hostedUsageBucket.count({ where: raceKey })).toBe(0);
    });
});
