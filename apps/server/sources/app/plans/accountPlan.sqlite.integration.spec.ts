import { readAccountQuotaSnapshotInTx, readTeamQuotaSnapshotInTx } from './planQuotaSnapshot';
import { formatUtcUsagePeriod } from './hostedUsageBucket';
import { createHash, randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { AccountPlanResponseV1Schema, HAPPIER_CLOUD_PLANS_CONFIG_V1 } from "@happier-dev/protocol";

import { db } from "@/storage/db";
import { createDbMaintenanceClient, getActivePrismaRuntime, onDbClientQuery } from '@/storage/prisma';
import { inTx } from "@/storage/inTx";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";

import { resolveAccountPlan, resolveLimitTable } from "./accountLimits";
import { accountTierWhere, admitHostedIngressEventInTx } from "./accountPlanEntitlement";
import { writeVerifiedAccountPlanAddOnsInTx } from "./accountPlanAddOns";
import { writeAccountPlanStateInTx } from "./accountPlanState";
import { registerAccountPlanRoute } from "./registerAccountPlanRoute";
import { readAccountPlanInTx } from './readAccountPlan';
import { redeemUsageResetTokenInTx } from './usageGrants';
import { completeVoiceSession } from "@/app/api/routes/voice/voiceSessionComplete";
import { readHostedVoiceQuota } from "@/app/voice/hostedVoiceQuota";
import { countActiveTeamSeats } from '@/app/billing/teamSeats';
import { registerProviderOfferRoutes } from '@/app/providerOffers/providerOfferRoutes';
import { hostedRealtimeBridgeProviderId } from "@/voice/providers/hostedRealtimeBridge";
import { splitHostedVoiceCharge } from "@/app/voice/hostedVoiceBillingSeconds";
import { readVoiceUnsettledRowsInTx, voiceMonthlyUsedSql } from "@/app/voice/voiceMonthlyUsageSql";

const DAY_MS = 86_400_000;
const ENTRY = {
    id: "entry", name: "Happier Entry",
    limits: { sessionRetentionDays: 90, subagentRetentionDays: 14, toolOutputRetentionDays: null, pinnedSessions: 100, artifactStorageBytes: null },
    prices: [{ interval: "month", amountMinor: 299, currency: "usd", checkoutUrl: "https://buy.polar.sh/entry" }],
};
const PLUS = {
    id: "plus", name: "Happier Plus",
    limits: { sessionRetentionDays: 365, subagentRetentionDays: 30, toolOutputRetentionDays: null, pinnedSessions: 500, artifactStorageBytes: null },
    prices: [{ interval: "month", amountMinor: 699, currency: "usd", checkoutUrl: "https://buy.polar.sh/plus" }],
};
const CLOUD_ENV = {
    HAPPIER_PLANS__CONFIG: JSON.stringify({ v: 1, graceDays: 90, plans: [ENTRY, PLUS], teams: null, supporter: null }),
    HAPPIER_SESSION_PINS__MAX: "50",
    HAPPIER_SERVER_RETENTION__SESSIONS__MODE: "delete_inactive",
    HAPPIER_SERVER_RETENTION__SESSIONS__INACTIVITY_DAYS: "60",
    HAPPIER_SERVER_RETENTION__SESSION_SIDECHAIN_MESSAGES__MODE: "delete_older_than",
    HAPPIER_SERVER_RETENTION__SESSION_SIDECHAIN_MESSAGES__DAYS: "7",
};

describe("Account plan state on a real database", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: "happier-account-plan-", initAuth: false, initEncrypt: false, initFiles: false });
    }, 120_000);

    beforeEach(() => {
        harness.resetEnv();
        Object.assign(process.env, CLOUD_ENV);
    });

    afterAll(async () => {
        await harness.close();
    });

    async function getPlan(accountId: string, query = ""): Promise<{ statusCode: number; body: string; json: () => unknown }> {
        let response: { statusCode: number; body: string; json: () => unknown } | undefined;
        await withAuthenticatedTestApp(
            (app) => registerAccountPlanRoute(app),
            async (app) => {
                response = await app.inject({ method: "GET", url: `/v1/account/plan${query}`, headers: { "x-test-user-id": accountId } });
            },
        );
        if (!response) throw new Error("no response");
        return response;
    }

    it("returns the released Contributor pass only on its owning Account plan", async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID() } });
        const other = await db.account.create({ data: { publicKey: randomUUID() } });
        const since = new Date("2026-11-30T12:00:00.000Z");
        // Seed the released SQL shape before Prisma exposes the table to this reader.
        await db.$executeRaw`INSERT INTO "ContributorRecord" ("number", "accountId", "githubLogin", "createdAt", "updatedAt")
            VALUES (73, ${owner.id}, 'fixture-login', ${since}, ${since})`;

        const owned = await getPlan(owner.id);
        const unrelated = await getPlan(other.id);
        expect(owned.statusCode).toBe(200);
        expect(unrelated.statusCode).toBe(200);
        expect(owned.json()).toMatchObject({ contributor: { number: 73, since: since.toISOString() } });
        expect(owned.body).not.toContain("fixture-login");
        expect(AccountPlanResponseV1Schema.parse(unrelated.json()).contributor).toBeNull();
    });

    it.each(['manual', 'polar'] as const)('shows current offers when a stored %s plan is unavailable', async planSource => {
        process.env.HAPPIER_PLANS__CONFIG = 'cloud';
        const account = await db.account.create({ data: {
            publicKey: randomUUID(), plan: 'retired-plan', planSource,
            planRenews: planSource === 'polar',
        } });
        const response = await getPlan(account.id, '?includeQuota=1');
        expect(response.statusCode).toBe(200);
        const plan = AccountPlanResponseV1Schema.parse(response.json());
        expect(plan.plan).toBeNull();
        expect(plan.quota).toBeUndefined();
        expect(plan.limits.sessionRetentionDays).toBeNull();
        expect(plan.offers?.plans.map(offer => offer.id)).toEqual(['plus', 'pro']);
    });

    it("loads current-month quota only when the person requests it", async () => {
        const account = await db.account.create({ data: { publicKey: `pk-${randomUUID()}` }, select: { id: true } });
        const lean = (await getPlan(account.id)).json() as Record<string, unknown>;
        expect(lean.quota).toBeUndefined();

        const requested = (await getPlan(account.id, "?includeQuota=1")).json() as Record<string, unknown>;
        expect(requested.quota).toMatchObject({
            period: expect.stringMatching(/^\d{4}-\d{2}$/),
            meters: expect.arrayContaining([expect.objectContaining({ metric: "hosted_ingress_events", used: 0 })]),
        });
    });

    it('reports a scheduled lowering only to an Account on the affected current plan', async () => {
        const effectiveAt = new Date(Date.now() + DAY_MS).toISOString();
        process.env.HAPPIER_PLANS__OVERRIDES = JSON.stringify({ v: 1, active: {}, scheduled: {
            effectiveAt, values: { plans: { plus: { pinnedSessions: 100 } } },
        } });
        const affected = await db.account.create({ data: { publicKey: `pk-${randomUUID()}`,
            plan: 'plus', planSource: 'manual' } });
        const unaffected = await db.account.create({ data: { publicKey: `pk-${randomUUID()}`,
            plan: 'entry', planSource: 'manual' } });
        const affectedPlan = AccountPlanResponseV1Schema.parse((await getPlan(affected.id)).json());
        const unaffectedPlan = AccountPlanResponseV1Schema.parse((await getPlan(unaffected.id)).json());
        expect(affectedPlan.upcomingChange).toEqual({ effectiveAt,
            changes: [{ path: 'plans.plus.limits.pinnedSessions', from: 500, to: 100 }] });
        expect(unaffectedPlan.upcomingChange).toBeUndefined();
    });

    it('reports inherited Cloud plan reductions without warning Team members about independent Team limits', async () => {
        process.env.HAPPIER_PLANS__CONFIG = 'cloud';
        const effectiveAt = new Date(Date.now() + 31 * DAY_MS).toISOString();
        process.env.HAPPIER_PLANS__OVERRIDES = JSON.stringify({ v: 1, active: {}, scheduled: {
            effectiveAt, values: { plans: { pro: { registeredPersistentMachinesMax: 10, pinnedSessions: 100 } } },
        } });
        const owner = await db.account.create({ data: { publicKey: `pk-${randomUUID()}` } });
        const pro = await db.account.create({ data: { publicKey: `pk-${randomUUID()}`, plan: 'pro', planSource: 'manual' } });
        const team = await db.team.create({ data: { name: 'Cloud Team', paidSeats: 1,
            planEndsAt: new Date(Date.now() + 60 * DAY_MS) } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: 'owner' } });

        const teamPlan = AccountPlanResponseV1Schema.parse((await getPlan(owner.id)).json());
        const personalPlan = AccountPlanResponseV1Schema.parse((await getPlan(pro.id)).json());
        expect(teamPlan.plan?.via).toBe('team');
        expect(teamPlan.upcomingChange).toMatchObject({ effectiveAt, changes: [
            { path: 'plans.pro.limits.pinnedSessions', to: 100 },
        ] });
        expect(personalPlan.upcomingChange?.changes).toContainEqual({
            path: 'plans.pro.limits.registeredPersistentMachinesMax', from: 50, to: 10,
        });
    });

    it('tells a member whether the Team plan behind the seat renews or ends', async () => {
        process.env.HAPPIER_PLANS__CONFIG = 'cloud';
        const readSeat = async (plan: { planEndsAt: Date; planCancellationScheduled?: boolean }) => {
            const member = await db.account.create({ data: { publicKey: `pk-${randomUUID()}` } });
            const team = await db.team.create({ data: { name: 'Seat Team', paidSeats: 1, ...plan } });
            await db.teamMembership.create({ data: { teamId: team.id, accountId: member.id, role: 'member' } });
            return AccountPlanResponseV1Schema.parse((await getPlan(member.id)).json()).plan;
        };
        const later = new Date(Date.now() + 20 * DAY_MS);
        expect(await readSeat({ planEndsAt: later })).toMatchObject({ via: 'team', renews: true, overdue: false });
        expect(await readSeat({ planEndsAt: later, planCancellationScheduled: true })).toMatchObject({ via: 'team', renews: false });
        // Immediate cancellation records the same end flag as a scheduled cancellation.
        expect(await readSeat({ planEndsAt: new Date(Date.now() - 1000), planCancellationScheduled: true }))
            .toMatchObject({ via: 'team', renews: false, overdue: false });
    });

    it("projects the next remaining Voice pack expiration in the quota meter", async () => {
        const account = await db.account.create({ data: { publicKey: `pk-${randomUUID()}` } });
        const now = new Date();
        const purchasedAt = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
        const first = purchasedAt < new Date("2026-12-07T00:00:00Z")
            ? new Date("2026-12-07T00:00:00Z") : purchasedAt;
        await db.voicePackCreditEntry.createMany({ data: [
            { key: `test-pack:${account.id}:old`, accountId: account.id, seconds: 60, createdAt: purchasedAt },
            { key: `test-pack:${account.id}:new`, accountId: account.id, seconds: 120, createdAt: new Date(purchasedAt.getTime() + 10 * DAY_MS) },
            { key: `test-pack:${account.id}:debit`, accountId: account.id, seconds: -15, createdAt: first },
        ] });
        const result = AccountPlanResponseV1Schema.parse((await getPlan(account.id, "?includeQuota=1")).json());
        const expiry = new Date(first);
        expiry.setUTCFullYear(expiry.getUTCFullYear() + 1);
        expect(result.quota?.meters.find(meter => meter.metric === "voice_seconds")).toMatchObject({
            packNextExpiry: { at: expiry.toISOString(), amount: 45 },
        });
    });

    it("projects Cloud Free Voice limits from the catalog even when self-hosted overrides are set", async () => {
        process.env.HAPPIER_PLANS__CONFIG = 'cloud';
        process.env.VOICE_FREE_MINUTES_PER_MONTH = '5';
        process.env.VOICE_MAX_CONCURRENT_SESSIONS = '3';
        const account = await db.account.create({ data: { publicKey: `pk-${randomUUID()}` } });
        const response = await getPlan(account.id, '?includeQuota=1');
        expect(response.statusCode).toBe(200);
        const plan = AccountPlanResponseV1Schema.parse(response.json());
        expect(plan.limits).toMatchObject({ voiceMinutesPerMonth: 0, voiceConcurrentSessions: 0 });
        expect(plan.quota?.meters).toContainEqual(expect.objectContaining({ metric: 'voice_seconds', limit: 0 }));
    });

    it("projects live plan counts and available sandbox credits only on quota reads", async () => {
        const account = await db.account.create({ data: { publicKey: `pk-${randomUUID()}` }, select: { id: true } });
        await db.machine.create({ data: { id: randomUUID(), accountId: account.id, metadata: '{}' } });
        const session = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), metadata: '{}' },
            select: { id: true } });
        await db.sessionTurn.create({ data: { sessionId: session.id, turnId: randomUUID(),
            status: 'in_progress', startedAt: BigInt(1), updatedAt: BigInt(1) } });
        await db.automationRun.create({ data: { accountId: account.id, originKind: 'direct',
            causeKind: null, workflowAcceptedSnapshotEnvelope: '{}', workflowCustodyState: 'pending', state: 'running',
            scheduledAt: new Date(), dueAt: new Date() } });
        await db.voiceSessionLease.create({ data: { accountId: account.id, periodKey: '2026-12',
            grantedBy: 'free', reservedSeconds: 60, expiresAt: new Date(Date.now() + DAY_MS) } });
        await db.sandboxCreditEntry.create({ data: { key: randomUUID(), accountId: account.id,
            kind: 'purchased', bucket: 'purchased', credits: 1500 } });
        await db.hostedSandboxLease.create({ data: { accountId: account.id, managedMachineId: randomUUID(),
            provider: 'fly', resourceTier: 'standard_2vcpu_4gb', reservedCredits: 1000,
            includedReservedCredits: 0, fenceToken: randomUUID(), status: 'running',
            expiresAt: new Date(Date.now() + DAY_MS) } });
        await db.accountDailyCostRollup.create({ data: { accountId: account.id, dayKey: '2026-12-05',
            measuredMask: 4, vaultBytes: BigInt(2048) } });

        const lean = AccountPlanResponseV1Schema.parse((await getPlan(account.id)).json());
        expect(lean.quota).toBeUndefined();
        const plan = AccountPlanResponseV1Schema.parse((await getPlan(account.id, '?includeQuota=1')).json());
        expect(plan.quota?.live).toMatchObject({ connectedMachines: 1, concurrentAgents: 1,
            workflowRuns: 1, activeVoiceSessions: 1, sandboxAvailableMillicredits: 500,
            backupVaultBytesEstimate: 2048, backupVaultMeasuredDay: '2026-12-05' });
    });

    it("makes zero quota meter reads on the default plan projection", async () => {
        Object.assign(process.env, {
            POLAR_ACCESS_TOKEN: "fixture-token",
            POLAR_WEBHOOK_SECRET: "fixture-webhook",
            HAPPIER_BACKUP_VAULT__CONFIG: JSON.stringify({ v: 1, tiers: [
                { id: "vault_100gb", storageBytes: 100_000_000_000, polarProductId: randomUUID(), amountMinor: 500, currency: "usd" },
            ] }),
            HAPPIER_BACKUP_VAULT__B2: JSON.stringify({
                v: 1, endpoint: "https://s3.us-east-005.backblazeb2.com", region: "us-east-005",
                bucket: "test-vault", bucketId: "test-bucket", applicationKeyId: "test-key-id", applicationKey: "test-key",
            }),
        });
        const account = await db.account.create({ data: { publicKey: `pk-${randomUUID()}` }, select: { id: true } });
        const statements: string[] = [];
        const generationReads: string[] = [];
        const client = await createDbMaintenanceClient('sqlite', undefined, {
            log: [{ emit: 'event', level: 'query' }],
        });
        onDbClientQuery(client, event => {
            statements.push(event.query);
            if (/^\s*SELECT\b/i.test(event.query) && event.params.includes(`backup-vault.generation.v1:${account.id}`)) {
                generationReads.push(event.query);
            }
        });
        await client.$connect();
        const params = { accountId: account.id, env: process.env, bits: { plans: true, supporter: false, hostedVoice: false },
            authentication: { env: process.env, authority: 'present_user' as const, authenticationEvidence: undefined } };
        try {
            statements.length = 0;
            await client.$transaction(tx => readAccountPlanInTx(tx, params));
            expect(statements.filter(query => /HostedUsageBucket|UsageGrant|VoiceConversation|VoiceSessionLease/.test(query))).toEqual([]);
            statements.length = 0;
            generationReads.length = 0;
            await client.$transaction(tx => readAccountPlanInTx(tx, { ...params, includeQuota: true }));
            expect(generationReads).toHaveLength(1);
            expect(statements.some(query => /HostedUsageBucket|UsageGrant/.test(query))).toBe(true);
            // The one Voice quota read supplies both reservation charges and active sessions.
            const leaseReads = statements.filter(query => /VoiceSessionLease/i.test(query));
            expect(leaseReads.length).toBeGreaterThan(0);
            expect(leaseReads.filter(query => /\bCOUNT\s*\(/i.test(query))).toHaveLength(0);
            // Plan, quota, and Voice consume the same Account entitlement decision.
            expect(statements.filter(query => /FROM\s+"Account"\s+account/i.test(query))).toHaveLength(1);
        } finally { await client.$disconnect(); }
    });

    it("redeems a one-person reset token once into the current UTC month", async () => {
        const owner = await db.account.create({ data: { publicKey: `pk-${randomUUID()}` }, select: { id: true } });
        const stranger = await db.account.create({ data: { publicKey: `pk-${randomUUID()}` }, select: { id: true } });
        const token = `reset-${randomUUID()}`;
        const row = await db.usageGrant.create({ data: {
            ownerKind: "account", ownerId: owner.id, accountId: owner.id, meter: "hosted_ingress_events",
            amount: 5, status: "unredeemed", expiresAt: new Date(Date.now() + DAY_MS),
            tokenHash: createHash("sha256").update(token).digest("hex"),
        } });
        async function redeem(accountId: string) {
            let response: { statusCode: number; json: () => unknown } | undefined;
            await withAuthenticatedTestApp(registerAccountPlanRoute, async app => {
                response = await app.inject({ method: "POST", url: "/v1/account/plan/resets/redeem",
                    headers: { "x-test-user-id": accountId }, payload: { token } });
            });
            if (!response) throw new Error("no response");
            return response;
        }
        expect((await redeem(stranger.id)).statusCode).toBe(404);
        expect((await redeem(owner.id)).statusCode).toBe(200);
        expect((await redeem(owner.id)).statusCode).toBe(200);
        expect(await db.usageGrant.count({ where: { ownerId: owner.id, status: "redeemed" } })).toBe(1);
        expect(await db.usageGrant.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({
            status: "redeemed", period: expect.stringMatching(/^\d{4}-\d{2}$/),
        });
        const boundaryToken = `reset-${randomUUID()}`;
        await db.usageGrant.create({ data: {
            ownerKind: 'account', ownerId: owner.id, accountId: owner.id, meter: 'growth_crawl_pages',
            amount: 7, status: 'unredeemed', expiresAt: new Date('2027-03-01T00:00:00.000Z'),
            tokenHash: createHash('sha256').update(boundaryToken).digest('hex'),
        } });
        const boundary = await inTx(tx => redeemUsageResetTokenInTx(tx, {
            accountId: owner.id, token: boundaryToken, env: process.env, now: new Date('2027-01-01T00:00:00.000Z'),
        }));
        expect(boundary).toMatchObject({ ok: true, period: '2027-01',
            expiresAt: new Date('2027-02-01T00:00:00.000Z') });
    });

    it("lists only claimable personal resets and redeems one by grant id exactly once", async () => {
        const owner = await db.account.create({ data: { publicKey: `pk-${randomUUID()}` }, select: { id: true } });
        const stranger = await db.account.create({ data: { publicKey: `pk-${randomUUID()}` }, select: { id: true } });
        const claimExpiresAt = new Date(Date.now() + DAY_MS);
        const grant = await db.usageGrant.create({ data: { ownerKind: 'account', ownerId: owner.id,
            accountId: owner.id, meter: 'analytics_events', amount: 12, status: 'unredeemed',
            expiresAt: claimExpiresAt } });
        await db.usageGrant.create({ data: { ownerKind: 'account', ownerId: owner.id,
            accountId: owner.id, meter: 'analytics_events', amount: 9, status: 'unredeemed',
            expiresAt: new Date(Date.now() - DAY_MS) } });
        const plan = AccountPlanResponseV1Schema.parse((await getPlan(owner.id, '?includeQuota=1')).json());
        expect(plan.quota?.resets).toEqual([{ grantId: grant.id, meter: 'analytics_events', amount: 12,
            claimExpiresAt: claimExpiresAt.toISOString() }]);
        expect(JSON.stringify(plan.quota)).not.toContain('tokenHash');

        async function redeem(accountId: string) {
            let response: { statusCode: number; json: () => unknown } | undefined;
            await withAuthenticatedTestApp(registerAccountPlanRoute, async app => {
                response = await app.inject({ method: 'POST', url: '/v1/account/plan/resets/redeem',
                    headers: { 'x-test-user-id': accountId }, payload: { grantId: grant.id } });
            });
            if (!response) throw new Error('no response');
            return response;
        }
        expect((await redeem(stranger.id)).statusCode).toBe(404);
        const first = await redeem(owner.id);
        expect(first.statusCode).toBe(200);
        expect(first.json()).toMatchObject({ amount: 12, meter: 'analytics_events', period: expect.any(String) });
        // The redemption request itself returns the current quota.
        expect(first.json()).toMatchObject({ quota: {
            resets: [],
            meters: expect.arrayContaining([expect.objectContaining({ metric: 'analytics_events', granted: 12 })]),
        } });
        expect((await redeem(owner.id)).json()).toEqual(first.json());
        expect(await db.usageGrant.count({ where: { id: grant.id, status: 'redeemed' } })).toBe(1);
    });

    it("keeps paid Team seats, guest resets, live quota and public offers on their shared Account paths", async () => {
        process.env.HAPPIER_PLANS__CONFIG = 'cloud';
        const [owner, guest] = await Promise.all(['owner', 'guest'].map(() => db.account.create({
            data: { publicKey: `pk-${randomUUID()}` }, select: { id: true },
        })));
        const team = await db.team.create({ data: { name: 'Cloud journey', paidSeats: 2,
            planEndsAt: new Date(Date.now() + 30 * DAY_MS) } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: guest.id, role: 'guest' },
        ] });
        await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, metadata: '{}' } });
        const grant = await db.usageGrant.create({ data: { ownerKind: 'account', ownerId: guest.id,
            accountId: guest.id, meter: 'hosted_ingress_events', amount: 5,
            status: 'unredeemed', expiresAt: new Date(Date.now() + DAY_MS) } });
        const claimExpiresAt = new Date(Date.now() + DAY_MS);
        const ownerGrant = await db.usageGrant.create({ data: { ownerKind: 'account', ownerId: owner.id,
            accountId: owner.id, meter: 'hosted_ingress_events', amount: 11,
            status: 'unredeemed', expiresAt: claimExpiresAt } });
        process.env.HAPPIER_PROVIDER_OFFERS__CONFIG = JSON.stringify({ v: 1, offers: [{
            pluginId: 'happier.machine.vercel', descriptorId: 'vercel-account', kind: 'promo',
            url: 'https://vercel.com/signup', audience: 'no_connected_account', platformModes: ['web'],
            approvedAt: new Date(Date.now() - DAY_MS).toISOString(),
            validUntil: new Date(Date.now() + 30 * DAY_MS).toISOString(),
            internalNote: 'Private operator note',
        }] });

        await withAuthenticatedTestApp(app => {
            registerAccountPlanRoute(app);
            registerProviderOfferRoutes(app, process.env);
        }, async app => {
            const headers = (id: string) => ({ 'x-test-user-id': id });
            const plan = async (id: string, includeQuota = true) => AccountPlanResponseV1Schema.parse((await app.inject({
                method: 'GET', url: includeQuota ? '/v1/account/plan?includeQuota=1' : '/v1/account/plan', headers: headers(id),
            })).json());
            const personalPlan = await plan(owner.id);
            expect(personalPlan.quota?.resets).toMatchObject([{ grantId: ownerGrant.id, amount: 11 }]);
            const join = () => db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: 'member' } });
            const membership = await join();
            const ownerPlan = await plan(owner.id);
            expect(await countActiveTeamSeats(db, team.id)).toBe(1);
            expect(ownerPlan.quota?.live?.connectedMachines).toBe(1);
            const ingress = (snapshot: typeof ownerPlan) => snapshot.quota?.meters.find(meter => meter.metric === 'hosted_ingress_events');
            expect(ingress(ownerPlan)?.limit).toBeGreaterThan(0);
            expect.soft(ownerPlan.quota?.resets).toEqual([]);
            expect.soft(ownerPlan.limits.hostedIngressEventsPerMonth).toBe(ingress(ownerPlan)?.baseLimit);
            expect.soft((await plan(owner.id, false)).limits.hostedIngressEventsPerMonth).toBe(ingress(ownerPlan)?.baseLimit);
            const redeemOwnerGrant = (accountId: string) => app.inject({ method: 'POST', url: '/v1/account/plan/resets/redeem',
                headers: headers(accountId), payload: { grantId: ownerGrant.id },
            });
            expect((await redeemOwnerGrant(guest.id)).statusCode).toBe(404);
            const refused = await redeemOwnerGrant(owner.id);
            expect.soft(refused.statusCode).toBe(409);
            expect.soft(refused.json()).toEqual({ error: 'reset_meter_team_paid' });
            expect.soft(await db.usageGrant.findUniqueOrThrow({ where: { id: ownerGrant.id } })).toMatchObject({
                status: 'unredeemed', expiresAt: claimExpiresAt, period: null, redeemedAt: null, teamId: null,
            });
            expect(ingress(await plan(owner.id))).toEqual(ingress(ownerPlan));

            await db.teamMembership.delete({ where: { id: membership.id } });
            expect((await plan(owner.id)).quota?.resets).toMatchObject([{
                grantId: ownerGrant.id, claimExpiresAt: claimExpiresAt.toISOString(),
            }]);
            const ownerRedeemed = await redeemOwnerGrant(owner.id);
            expect(ownerRedeemed.statusCode).toBe(200);
            expect(ownerRedeemed.json()).toMatchObject({ amount: 11, meter: 'hosted_ingress_events' });
            const afterReset = ingress(await plan(owner.id));
            expect(afterReset).toMatchObject({ granted: 11 });
            const raisedLimit = afterReset!.baseLimit! + 11;
            expect(afterReset?.remaining).toBe(raisedLimit);
            const admit = (requestedEvents: number) => inTx(tx => admitHostedIngressEventInTx(tx, {
                accountId: owner.id, env: process.env, requestedEvents,
            }));
            expect(await admit(raisedLimit)).toMatchObject({ ok: true });
            expect(await admit(1)).toEqual({ ok: false, error: 'hosted_ingress_events_limit', limit: raisedLimit, current: raisedLimit });
            expect(ingress(await plan(owner.id))).toMatchObject({ used: raisedLimit, granted: 11, remaining: 0 });

            await join();
            const replay = await redeemOwnerGrant(owner.id);
            expect(replay.statusCode).toBe(200);
            const { amount, meter, period, expiresAt } = ownerRedeemed.json();
            expect(replay.json()).toMatchObject({ amount, meter, period, expiresAt });
            expect(ingress(await plan(owner.id))).toEqual(ingress(ownerPlan));
            const guestPlan = await plan(guest.id);
            expect(guestPlan.quota?.resets).toMatchObject([{ grantId: grant.id, amount: 5 }]);
            const offers = await app.inject({ method: 'GET', url: '/v1/provider-offers?region=NL&platformMode=web',
                headers: headers(guest.id) });
            expect(offers.statusCode, offers.body).toBe(200);
            expect(offers.json()).toMatchObject({ offers: [{ pluginId: 'happier.machine.vercel' }] });
            expect(offers.body).not.toContain('Private operator note');
            const redeemed = await app.inject({ method: 'POST', url: '/v1/account/plan/resets/redeem',
                headers: headers(guest.id), payload: { grantId: grant.id } });
            expect(redeemed.statusCode, redeemed.body).toBe(200);
            const after = await plan(guest.id);
            expect(after.quota?.resets).toEqual([]);
            expect(after.quota?.meters.find(meter => meter.metric === 'hosted_ingress_events')?.granted).toBe(5);
        });
    });

    it("shows personal Analytics usage and resets independently of an inherited Team's pool", async () => {
        process.env.HAPPIER_PLANS__CONFIG = 'cloud';
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const team = await db.team.create({ data: { name: 'Paid Team', paidSeats: 2 } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: account.id, role: 'member' } });
        const now = new Date();
        const period = formatUtcUsagePeriod(now);
        await db.hostedUsageBucket.createMany({ data: [
            { ownerKind: 'account', ownerId: account.id, metric: 'analytics_events', period, settled: 7 },
            { ownerKind: 'team', ownerId: team.id, metric: 'analytics_events', period, settled: 31 },
            { ownerKind: 'team', ownerId: team.id, metric: 'hosted_ingress_events', period, settled: 19 },
        ] });
        const grant = await db.usageGrant.create({ data: {
            ownerKind: 'account', ownerId: account.id, accountId: account.id,
            meter: 'analytics_events', amount: 12, status: 'unredeemed', expiresAt: new Date(now.getTime() + DAY_MS),
        } });
        await withAuthenticatedTestApp(registerAccountPlanRoute, async app => {
            const discardedReads: string[] = [];
            const stop = observeSqliteRequests({ before: ({ model }) => {
                if (model === 'SupporterRecord' || model === 'ContributorRecord') discardedReads.push(model);
            } });
            const response = await app.inject({ method: 'POST', url: '/v1/account/plan/resets/redeem',
                headers: { 'x-test-user-id': account.id }, payload: { grantId: grant.id } }).finally(stop);
            expect(response.statusCode).toBe(200);
            const plan = await app.inject({ method: 'GET', url: '/v1/account/plan?includeQuota=1',
                headers: { 'x-test-user-id': account.id } });
            expect(plan.statusCode, plan.body).toBe(200);
            expect(response.json().quota).toEqual(plan.json().quota);
            expect(discardedReads).toEqual([]);
            expect(plan.json()).toMatchObject({ quota: { meters: expect.arrayContaining([
                expect.objectContaining({ metric: 'analytics_events', used: 7, granted: 12 }),
                expect.objectContaining({ metric: 'hosted_ingress_events', used: 19 }),
            ]) } });
        });
        const workspace = await inTx(tx => readTeamQuotaSnapshotInTx(tx, { teamId: team.id, env: process.env, now }));
        expect(workspace?.quota.meters.find(meter => meter.metric === 'analytics_events'))
            .toMatchObject({ used: 31, granted: 0 });
    });

    it("writes a real change once and a replay writes and publishes nothing", async () => {
        const account = await db.account.create({ data: { publicKey: `pk-${randomUUID()}` }, select: { id: true } });
        const next = { plan: "plus", planSource: "polar" as const, planEndsAt: new Date(Date.now() + 30 * DAY_MS), planRenews: true };

        const first = await inTx(async (tx) => await writeAccountPlanStateInTx(tx, account.id, next));
        const changesAfterFirst = await db.accountChange.count({ where: { accountId: account.id } });
        const seqAfterFirst = (await db.account.findUniqueOrThrow({ where: { id: account.id }, select: { seq: true } })).seq;
        const replays = [];
        for (let index = 0; index < 5; index++) {
            replays.push(await inTx(async (tx) => await writeAccountPlanStateInTx(tx, account.id, { ...next, planEndsAt: new Date(next.planEndsAt) })));
        }

        expect(first).toEqual({ changed: true });
        expect(replays.every((result) => !result.changed)).toBe(true);
        expect(changesAfterFirst).toBe(1);
        expect(await db.accountChange.count({ where: { accountId: account.id } })).toBe(1);
        expect((await db.account.findUniqueOrThrow({ where: { id: account.id }, select: { seq: true } })).seq).toBe(seqAfterFirst);
        expect(await db.accountChange.findFirst({ where: { accountId: account.id } })).toMatchObject({
            kind: "account", entityId: "plan", hint: { plan: true },
        });
    });

    it("reports whether the active server reconciles purchases against its own accounts", async () => {
        const account = await db.account.create({ data: { publicKey: `pk-${randomUUID()}` }, select: { id: true } });
        delete process.env.POLAR_ACCESS_TOKEN;
        const selfHosted = AccountPlanResponseV1Schema.parse((await getPlan(account.id)).json());
        expect(selfHosted.offers).toMatchObject({ billingReference: "supporter_code" });

        process.env.POLAR_ACCESS_TOKEN = "test-sandbox-token";
        process.env.POLAR_SERVER = "sandbox";
        const sandbox = AccountPlanResponseV1Schema.parse((await getPlan(account.id)).json());
        expect(sandbox.offers).toMatchObject({ billingReference: "account" });
        expect(JSON.stringify(sandbox)).not.toContain("test-sandbox-token");
    });

    it("advertises the configured monthly Always-On offer and resolves its status on the Home", async () => {
        const account = await db.account.create({ data: { publicKey: `pk-${randomUUID()}` } });
        process.env.HAPPIER_HOME_DISPLAY_NAME = "Field Station";
        const config = {
            v: 1, graceDays: 0, teams: null, supporter: null,
            plans: [
                { ...ENTRY, limits: { ...ENTRY.limits, includedManagedServers: 1, includedServerMonitors: 10 } },
                { ...PLUS, name: 'Pro · Always-On', prices: [{ interval: 'month', amountMinor: 1900, currency: 'usd' }],
                    limits: { ...PLUS.limits, includedManagedServers: 3, includedServerMonitors: 25 } },
            ],
            alwaysOn: {
                planId: PLUS.id,
                managedServers: { polarProductId: randomUUID(), amountMinor: 417 },
                serverMonitors: { polarProductId: randomUUID(), amountMinor: 913 },
            },
        };
        process.env.HAPPIER_PLANS__CONFIG = JSON.stringify(config);
        const read = async () => (await getPlan(account.id)).json();
        const first = await read();
        expect(first).toMatchObject({ offers: { alwaysOn: {
            homeKind: "cloud", homeName: "Field Station",
            alwaysOn: { status: "available", planId: PLUS.id, monthlyPriceCents: 1900, currency: "usd" },
            managedServers: { active: 0, included: 0, addOnUnits: 0, unitPriceCents: 417 },
            serverMonitors: { active: 0, included: 0, addOnPackSize: 25, addOnUnits: 0, packPriceCents: 913 },
        } } });
        expect(JSON.stringify(first)).not.toContain(config.alwaysOn.managedServers.polarProductId);
        await db.account.update({ where: { id: account.id }, data: { plan: PLUS.id, planSource: "polar" } });
        expect(await read()).toMatchObject({ offers: { alwaysOn: {
            alwaysOn: { status: "active" }, managedServers: { included: 3 }, serverMonitors: { included: 25 },
        } } });
        await inTx(tx => writeVerifiedAccountPlanAddOnsInTx(tx, account.id, {
            managedServers: { productId: config.alwaysOn.managedServers.polarProductId, units: 1 },
            serverMonitors: { productId: config.alwaysOn.serverMonitors.polarProductId, units: 1 },
        }));
        expect(await read()).toMatchObject({
            limits: { managedServers: 4, serverMonitors: 50 },
            offers: { alwaysOn: { managedServers: { included: 3, addOnUnits: 1 }, serverMonitors: { included: 25, addOnUnits: 1 } } },
        });
        expect((await getPlan(account.id, '?includeQuota=1')).json()).toMatchObject({
            quota: { live: { extraAlwaysOnServers: 1 } },
        });
        await db.account.update({ where: { id: account.id }, data: { plan: null } });
        process.env.HAPPIER_PLANS__CONFIG = JSON.stringify({ ...config, plans: [], alwaysOn: undefined });
        expect(await read()).toMatchObject({ limits: { managedServers: null, serverMonitors: null }, offers: { alwaysOn: {
            homeKind: "self_hosted", homeName: "Field Station",
            alwaysOn: { status: "included", monthlyPriceCents: null, currency: null },
            managedServers: { included: null, unitPriceCents: null },
            serverMonitors: { included: null, packPriceCents: null },
        } } });
        // An unnamed Home publishes no name: the client names it ("This Home"), never by its host.
        delete process.env.HAPPIER_HOME_DISPLAY_NAME;
        process.env.HAPPIER_CANONICAL_SERVER_URL = "https://home-host.example.test:53443";
        try {
            expect(await read()).toMatchObject({ offers: { alwaysOn: { homeKind: "self_hosted", homeName: null } } });
        } finally { delete process.env.HAPPIER_CANONICAL_SERVER_URL; }
    });

    it("offers public Supporter checkout and management on an unconfigured self-hosted server", async () => {
        delete process.env.HAPPIER_PLANS__CONFIG;
        delete process.env.POLAR_ACCESS_TOKEN;
        const account = await db.account.create({ data: { publicKey: `pk-${randomUUID()}` }, select: { id: true } });
        const response = AccountPlanResponseV1Schema.parse((await getPlan(account.id)).json());

        expect(response.offers).toMatchObject({
            billingReference: "supporter_code",
            plans: [],
            portalUrl: "https://polar.sh/happier/portal",
            supporter: { storeOfferingId: "supporter_once", checkoutUrls: {
                monthly: "https://buy.polar.sh/polar_cl_TOkujpwuMQtulowET1d9Qkg7IxKtghB3mArhW1JjzUJ",
                once: "https://buy.polar.sh/polar_cl_b0CXA76oFRP5D9PGYKY840NDvq16RTIKG6Cji0UZRdx",
            } },
        });

        process.env.HAPPIER_FEATURE_SUPPORTER__ENABLED = "0";
        const disabled = AccountPlanResponseV1Schema.parse((await getPlan(account.id)).json());
        expect(disabled.offers).toMatchObject({ portalUrl: null, supporter: null });
    });

    it("projects Account Supporter checkout availability without publishing provider product IDs", async () => {
        const once = randomUUID();
        process.env.HAPPIER_PLANS__CONFIG = JSON.stringify({
            v: 1, graceDays: 0, plans: [ENTRY, PLUS], teams: null,
            supporter: { suggestedMonthlyMinor: 500, minimumMinor: 300, currency: 'usd', presets: { monthly: [500], once: [1000] }, polarProductIds: { once } },
        });
        process.env.POLAR_ACCESS_TOKEN = 'test-sandbox-token';
        const account = await db.account.create({ data: { publicKey: `pk-${randomUUID()}` }, select: { id: true } });
        const response = await getPlan(account.id);

        expect(response.statusCode).toBe(200);
        expect(response.body).not.toContain(once);
        const offers = AccountPlanResponseV1Schema.parse(response.json()).offers;
        expect(offers).toMatchObject({
            billingReference: 'account',
            supporter: { accountCheckoutAvailable: { monthly: false, once: true } },
        });
        expect(offers?.supporter?.checkoutUrls).toBeUndefined();
    });

    it("accountTierWhere selects exactly the rows resolveAccountPlan puts in each tier", async () => {
        const now = new Date();
        const table = resolveLimitTable(process.env);
        if (!table.ok) throw new Error(table.error);
        const fixtures = [
            { plan: null, planEndsAt: null },
            { plan: "plus", planEndsAt: new Date(now.getTime() + 20 * DAY_MS) },
            { plan: "plus", planEndsAt: null },
            { plan: "plus", planEndsAt: new Date(now.getTime() - 10 * DAY_MS) },
            { plan: "plus", planEndsAt: new Date(now.getTime() - 91 * DAY_MS) },
            { plan: "entry", planEndsAt: new Date(now.getTime() + 5 * DAY_MS) },
            { plan: "entry", planEndsAt: new Date(now.getTime() - 200 * DAY_MS) },
            { plan: "gold", planEndsAt: new Date(now.getTime() - 400 * DAY_MS) },
        ];
        const tag = randomUUID();
        const ids: string[] = [];
        for (const fixture of fixtures) {
            ids.push((await db.account.create({ data: { publicKey: `pk-${tag}-${ids.length}`, ...fixture }, select: { id: true } })).id);
        }
        for (const [index, fixture] of fixtures.entries()) {
            const resolved = resolveAccountPlan({ account: fixture, table, now });
            const selectingTiers: string[] = [];
            for (const tier of [null, ...table.planOrder]) {
                const hit = await db.account.count({ where: { AND: [{ id: ids[index] }, accountTierWhere(tier, table, now)] } });
                if (hit > 0) selectingTiers.push(tier ?? "base");
            }
            const expectedTier = fixture.plan === "gold" ? [] : [resolved.plan?.id ?? "base"];
            expect({ index, tiers: selectingTiers }).toEqual({ index, tiers: expectedTier });
        }
    });

    it("GET /v1/account/plan reports plan, limits, usage, supporter facts and offers, never the code", async () => {
        const account = await db.account.create({
            data: { publicKey: `pk-${randomUUID()}`, plan: "plus", planSource: "polar", planEndsAt: new Date(Date.now() - 2 * DAY_MS), planRenews: true },
            select: { id: true },
        });
        const session = await db.session.create({
            data: { accountId: account.id, tag: `s-${randomUUID()}`, metadata: "{}", metadataVersion: 0, agentState: null, agentStateVersion: 0 },
            select: { id: true },
        });
        await db.sessionPin.create({ data: { accountId: account.id, sessionId: session.id } });
        const code = "0123456789abcdef0123456789abcdef";
        const grantedAt = new Date("2026-11-20T10:00:00.000Z");
        await db.supporterRecord.create({ data: { code, accountId: account.id, number: 7, kind: "plan", grantedAt } });

        const res = await getPlan(account.id);

        expect(res.statusCode).toBe(200);
        expect(res.body).not.toContain(code);
        const body = AccountPlanResponseV1Schema.parse(res.json());
        expect(body.plan).toMatchObject({ id: "plus", via: "account", source: "polar", renews: true, overdue: true });
        expect(body.plan?.graceEndsAt).toBeGreaterThan(Date.now());
        expect(body.limits.pinnedSessions).toBe(500);
        expect(body.usage).toEqual({ pinnedSessions: 1, artifactStorageBytes: null, managedServers: 0 });
        expect(body.supporter).toEqual({ active: true, since: grantedAt.getTime(), number: 7, recurringSince: null });
        expect(body.offers?.plans.map((plan) => plan.id)).toEqual(["entry", "plus"]);
        expect(body.offers?.baseLimits).toEqual({ sessionRetentionDays: 60, subagentRetentionDays: 7, toolOutputRetentionDays: null,
            pinnedSessions: 50, artifactStorageBytes: null, includedManagedServers: 0, includedServerMonitors: 0,
            automationConcurrentRuns: 3, concurrentInteractiveRuns: 30, hostedIngressEventsPerMonth: 1000,
            registeredPersistentMachinesMax: 15, growthCrawlPagesPerMonth: 0, growthGscSyncsPerMonth: 0, growthSocialJobsPerMonth: 0 });
        expect(body.offers?.supporter?.minimumMinor).toBe(300);
        expect(body.offers?.graceDays).toBe(90);
    });

    it("says that a renewal payment failed while the provider may still try again, on the lean and the full read", async () => {
        const nextEnd = new Date(Date.now() + 25 * DAY_MS);
        const account = await db.account.create({
            data: { publicKey: `pk-${randomUUID()}`, plan: "plus", planSource: "polar", planEndsAt: nextEnd, planRenews: true, planVoiceBillingBlocked: true },
            select: { id: true },
        });
        for (const query of ["", "?includeQuota=1"]) {
            expect((await getPlan(account.id, query)).json())
                .toMatchObject({ plan: { id: "plus", renews: true, endsAt: nextEnd.getTime(), graceEndsAt: null, overdue: true } });
        }
        await db.account.update({ where: { id: account.id }, data: { planVoiceBillingBlocked: false } });
        expect((await getPlan(account.id)).json()).toMatchObject({ plan: { renews: true, overdue: false } });
    });

    it("a revoked record reads as no supporter; plans off keeps Supporter offers only; both off is 404", async () => {
        const account = await db.account.create({ data: { publicKey: `pk-${randomUUID()}` }, select: { id: true } });
        await db.supporterRecord.create({
            data: { code: "fedcba9876543210fedcba9876543210", accountId: account.id, number: 8, kind: "supporter_once", grantedAt: new Date(), revokedAt: new Date() },
        });

        process.env.HAPPIER_FEATURE_PLANS__ENABLED = "0";
        const supporterOnly = AccountPlanResponseV1Schema.parse((await getPlan(account.id)).json());
        expect(supporterOnly.supporter).toEqual({ active: false, since: null, number: null, recurringSince: null });
        expect(supporterOnly.offers?.plans).toEqual([]);
        expect(supporterOnly.offers?.baseLimits).toBeNull();
        expect(supporterOnly.offers?.supporter).not.toBeNull();

        process.env.HAPPIER_FEATURE_SUPPORTER__ENABLED = "0";
        delete process.env.HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN;
        const home = await getPlan(account.id);
        expect(home.statusCode).toBe(404);
        expect.soft(home.json()).toMatchObject({ error: "not_found", offers: { deploymentCredentialCustody: "home" } });

        process.env.HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN = "https://private-broker.test";
        const homeWithBroker = await getPlan(account.id);
        expect(homeWithBroker.statusCode).toBe(404);
        expect.soft(homeWithBroker.json()).toMatchObject({ error: "not_found", offers: { deploymentCredentialCustody: "home" } });

        process.env.HAPPIER_DEPLOYMENT_CREDENTIAL_CUSTODY = "broker";
        const broker = await getPlan(account.id);
        expect(broker.statusCode).toBe(404);
        expect(broker.json()).toMatchObject({ error: "not_found", offers: { deploymentCredentialCustody: "broker" } });
    });

    it("reports Broker configuration with or without billing offers", async () => {
        const account = await db.account.create({ data: { publicKey: `pk-${randomUUID()}` }, select: { id: true } });
        delete process.env.HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN;
        expect((await getPlan(account.id)).json()).toMatchObject({ offers: { privateBrokerConfigured: false } });

        process.env.HAPPIER_FEATURE_PLANS__ENABLED = "0";
        process.env.HAPPIER_FEATURE_SUPPORTER__ENABLED = "0";
        const withoutBroker = await getPlan(account.id);
        expect(withoutBroker.statusCode).toBe(404);
        expect(withoutBroker.json()).toMatchObject({ offers: { privateBrokerConfigured: false } });

        process.env.HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN = "https://private-broker.test";
        const withBroker = await getPlan(account.id);
        expect(withBroker.statusCode).toBe(404);
        expect(withBroker.json()).toMatchObject({ offers: { privateBrokerConfigured: true } });
    });

    it("grants Voice minutes on an active Pro plan and withholds them during billing grace", async () => {
        const now = new Date();
        const proConfig = JSON.stringify({
            v: 1, graceDays: 90, teams: null, supporter: null,
            plans: [{
                id: "pro", name: "Pro",
                limits: {
                    sessionRetentionDays: null, subagentRetentionDays: null, toolOutputRetentionDays: null,
                    pinnedSessions: 500, artifactStorageBytes: null, voiceMinutesPerMonth: 60,
                },
                prices: [{ interval: "month", amountMinor: 1900, currency: "usd" }],
            }],
        });
        process.env.HAPPIER_PLANS__CONFIG = proConfig;
        const activeAccount = await db.account.create({
            data: { publicKey: `pk-${randomUUID()}`, plan: "pro", planSource: "polar", planEndsAt: new Date(now.getTime() + 10 * DAY_MS) },
            select: { id: true },
        });
        const graceAccount = await db.account.create({
            data: { publicKey: `pk-${randomUUID()}`, plan: "pro", planSource: "polar", planEndsAt: new Date(now.getTime() - 2 * DAY_MS) },
            select: { id: true },
        });
        const [activeQuota, graceQuota] = await inTx(async (tx) => [
            await readHostedVoiceQuota(tx, activeAccount.id, process.env, now),
            await readHostedVoiceQuota(tx, graceAccount.id, process.env, now),
        ]);
        expect(activeQuota).toMatchObject({ ok: true, grantedBy: "subscription", balance: { monthlyIncludedSeconds: 3600, remainingSeconds: 3600, status: "ready" } });
        expect(graceQuota).toMatchObject({ ok: true, grantedBy: "free", balance: { monthlyIncludedSeconds: 0, remainingSeconds: 0, status: "no_minutes_on_plan" } });
    });

    it("filters yearly prices out of /v1/account/plan offers while monthly-only is active", async () => {
        const account = await db.account.create({ data: { publicKey: `pk-${randomUUID()}` }, select: { id: true } });
        process.env.HAPPIER_PLANS__CONFIG = JSON.stringify({
            v: 1, graceDays: 90, supporter: null,
            plans: [{
                ...PLUS,
                prices: [
                    { interval: "month", amountMinor: 699, currency: "usd", checkoutUrl: "https://buy.polar.sh/plus-monthly" },
                    { interval: "year", amountMinor: 6990, currency: "usd", checkoutUrl: "https://buy.polar.sh/plus-yearly" },
                ],
            }],
            teams: {
                freeSeats: 3, limitsFromPlanId: "plus", hostedAnalyticsEventsPerMonthPooled: 500_000,
                seatPrices: [
                    { interval: "month", amountMinor: 2400, currency: "usd" },
                    { interval: "year", amountMinor: 24000, currency: "usd" },
                ],
            },
        });
        const body = AccountPlanResponseV1Schema.parse((await getPlan(account.id)).json());
        expect(body.offers?.plans[0]?.prices).toEqual([
            { interval: "month", amountMinor: 699, currency: "usd", checkoutUrl: "https://buy.polar.sh/plus-monthly" },
        ]);
        // What a paid seat brings, for the Team column of the plan comparison.
        expect(body.offers?.teams).toMatchObject({ limitsFromPlanId: "plus", hostedAnalyticsEventsPerMonthPooled: 500_000 });
        expect(body.offers?.teams?.seatPrices).toEqual([]);
    });
    it("admits prepaid Voice credit on Free and Plus and gives self-hosted Voice a session budget", async () => {
        const now = new Date();
        process.env.HAPPIER_PLANS__CONFIG = JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1);
        for (const plan of [null, "plus"] as const) {
            const account = await db.account.create({ data: { publicKey: `pk-${randomUUID()}`,
                ...(plan ? { plan, planSource: "polar", planEndsAt: new Date(now.getTime() + DAY_MS) } : {}) },
                select: { id: true } });
            await db.voicePackCreditEntry.create({ data: { key: `test-pack:${account.id}`, accountId: account.id, seconds: 200 * 60 } });
            const quota = await inTx(tx => readHostedVoiceQuota(tx, account.id, process.env, now));
            expect(quota).toMatchObject({ ok: true, maxConcurrentSessions: 1,
                balance: { packRemainingSeconds: 200 * 60, remainingSeconds: (200 + (plan === "plus" ? 20 : 0)) * 60, status: "ready" } });
        }
        const selfHosted = await db.account.create({ data: { publicKey: `pk-${randomUUID()}` }, select: { id: true } });
        delete process.env.HAPPIER_PLANS__CONFIG;
        const quota = await inTx(tx => readHostedVoiceQuota(tx, selfHosted.id, process.env, now));
        expect(quota).toMatchObject({ ok: true, maxConcurrentSessions: 1,
            balance: { monthlyIncludedSeconds: 0, remainingSeconds: 0, status: "ready" } });
        if (quota.ok) expect(quota.balance.sessionLimitSeconds).toBe(quota.maxSessionSeconds);
    });

    it('reports the monthly Voice allocation when the conversation limit blocks a new call', async () => {
        const env = { VOICE_FREE_MINUTES_PER_MONTH: '2', VOICE_FREE_SESSIONS_PER_MONTH: '1' };
        const now = new Date('2027-01-15T12:00:00Z');
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const providerConversationId = randomUUID();
        const startedAt = new Date('2027-01-15T11:00:00Z');
        const endedAt = new Date('2027-01-15T11:00:10Z');
        const lease = await db.voiceSessionLease.create({ data: {
            accountId: account.id, providerId: hostedRealtimeBridgeProviderId, providerConversationId,
            providerBindingNonce: randomUUID(), periodKey: '2027-01', grantedBy: 'free', purpose: 'conversation',
            reservedSeconds: 120, attestedDurationSeconds: 10, createdAt: startedAt, claimedAt: startedAt,
            endedAt, expiresAt: new Date('2027-01-15T11:02:00Z'),
        } });
        expect(await completeVoiceSession({ userId: account.id, leaseId: lease.id, providerConversationId,
            includeFundingSplit: true })).toMatchObject({ ok: true, fundingSplit: { monthlySeconds: 10, packSeconds: 0 } });

        const { plan, voice } = await inTx(async tx => ({
            plan: await readAccountQuotaSnapshotInTx(tx, { accountId: account.id, env, now }),
            voice: await readHostedVoiceQuota(tx, account.id, env, now),
        }));
        expect(plan?.meters.find(meter => meter.metric === 'voice_seconds'))
            .toMatchObject({ used: 10, limit: 120, remaining: 110 });
        expect(voice).toMatchObject({ ok: true, monthlyUsedSeconds: 10, monthlyRemainingSeconds: 0,
            admissionSeconds: 0, balance: { monthlyIncludedSeconds: 120, remainingSeconds: 0,
                depletionCause: 'monthly_session_limit' } });
    });

    it("keeps Voice reset seconds in the UTC month and paid pack seconds outside it", async () => {
        process.env.HAPPIER_PLANS__CONFIG = JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1);
        const account = await db.account.create({ data: { publicKey: `pk-${randomUUID()}` }, select: { id: true } });
        await db.usageGrant.create({ data: { ownerKind: "account", ownerId: account.id, accountId: account.id,
            meter: "voice_seconds", amount: 120, period: "2026-12", status: "applied",
            expiresAt: new Date("2027-01-01T00:00:00.000Z") } });
        await db.voicePackCreditEntry.create({ data: { key: `test-pack:${account.id}`, accountId: account.id, seconds: 30 } });
        const december = await inTx(tx => readHostedVoiceQuota(tx, account.id, process.env, new Date("2026-12-31T23:59:00.000Z")));
        const january = await inTx(tx => readHostedVoiceQuota(tx, account.id, process.env, new Date("2027-01-01T00:00:00.000Z")));
        expect(december).toMatchObject({ ok: true, balance: { monthlyIncludedSeconds: 120, packRemainingSeconds: 30 } });
        expect(january).toMatchObject({ ok: true, balance: { monthlyIncludedSeconds: 0, packRemainingSeconds: 30 } });
    });

    it("reads settled and unsettled Voice exposure with one bounded monthly calculation", async () => {
        const now = new Date("2026-12-06T12:00:00.000Z");
        process.env.HAPPIER_PLANS__CONFIG = JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1);
        const account = await db.account.create({ data: { publicKey: `pk-${randomUUID()}`,
            plan: "pro", planSource: "polar", planEndsAt: new Date("2027-01-01T00:00:00.000Z") } });
        await db.voiceConversation.createMany({ data: [
            { accountId: account.id, providerId: hostedRealtimeBridgeProviderId,
                providerConversationId: `hosted-${randomUUID()}`, durationSeconds: 30, billedUnits: 11,
                grantedBy: "subscription", grantPeriodKey: "2026-12" },
            { accountId: account.id, providerId: "legacy_voice",
                providerConversationId: `legacy-${randomUUID()}`, durationSeconds: 7,
                grantedBy: "subscription", grantPeriodKey: "2026-12" },
        ] });
        await db.voiceSessionLease.createMany({ data: [
            { accountId: account.id, periodKey: "2026-12", grantedBy: "subscription",
                purpose: "dictation", reservedSeconds: 9, packReservedSeconds: 2,
                createdAt: new Date("2026-12-06T11:58:00.000Z"), expiresAt: new Date("2026-12-06T12:01:00.000Z") },
            { accountId: account.id, periodKey: "2026-12", grantedBy: "subscription",
                purpose: "dictation", reservedSeconds: 10, packReservedSeconds: 1,
                attestedDurationSeconds: 5, expiresAt: new Date("2026-12-06T11:59:00.000Z") },
        ] });
        await db.voicePackCreditEntry.create({ data: { key: `voice-sql:${account.id}`,
            accountId: account.id, seconds: 10, createdAt: new Date("2026-12-06T11:00:00.000Z") } });
        const statements: string[] = [];
        const client = await createDbMaintenanceClient("sqlite", undefined, { log: [{ emit: "event", level: "query" }] });
        onDbClientQuery(client, event => statements.push(event.query));
        await client.$connect();
        try {
            statements.length = 0;
            const quota = await client.$transaction(tx => readHostedVoiceQuota(tx, account.id, process.env, now));
            expect(quota).toMatchObject({ ok: true, monthlyUsedSeconds: 24,
                balance: { packRemainingSeconds: 8 } });
            expect(statements.filter(statement => /^\s*SELECT\b/i.test(statement)).length).toBeLessThanOrEqual(5);
            const prisma = getActivePrismaRuntime();
            const [projection] = await client.$queryRaw<Array<{ used: number | bigint }>>(prisma.sql`
                SELECT ${voiceMonthlyUsedSql(prisma.sql`${account.id}`, "2026-12", now)} AS ${prisma.raw('"used"')}
            `);
            expect(Number(projection?.used)).toBe(24);
            const [leases, sqlLeases] = await Promise.all([
                db.voiceSessionLease.findMany({ where: { accountId: account.id },
                    select: { id: true, expiresAt: true, purpose: true, grantedBy: true, reservedSeconds: true,
                        packReservedSeconds: true, attestedDurationSeconds: true } }),
                client.$transaction(tx => readVoiceUnsettledRowsInTx(tx, account.id, "2026-12", now)),
            ]);
            for (const lease of leases) {
                const rawSeconds = lease.expiresAt > now ? lease.reservedSeconds : lease.attestedDurationSeconds ?? 0;
                const expected = splitHostedVoiceCharge(lease, rawSeconds);
                expect(sqlLeases.find(row => row.id === lease.id)).toMatchObject(expected);
            }
        } finally { await client.$disconnect(); }
    });
    it("keeps a yearly Plus interval and its pending switch visible after an unverified provider read", async () => {
        process.env.HAPPIER_PLANS__CONFIG = JSON.stringify({ ...HAPPIER_CLOUD_PLANS_CONFIG_V1 });
        const endsAt = new Date("2027-01-31T12:00:00.000Z");
        const account = await db.account.create({ data: {
            publicKey: `pk-${randomUUID()}`, plan: 'plus', planSource: 'polar', planEndsAt: endsAt, planRenews: true,
        }, select: { id: true } });
        await db.simpleCache.create({ data: { key: `billing.provider-plan-candidates.v1:${account.id}`, value: JSON.stringify({
            v: 1, verified: false, candidates: [{
                planId: 'plus', source: 'polar', endsAtMs: endsAt.getTime(), renews: true,
                voiceBillingBlocked: false, interval: 'year', nextInterval: 'month', subscriptionId: 'sub-yearly-plus',
            }],
        }) } });
        const body = AccountPlanResponseV1Schema.parse((await getPlan(account.id)).json());
        expect(body.plan).toMatchObject({ id: 'plus', interval: 'year', nextInterval: 'month', subscriptionId: 'sub-yearly-plus' });
    });

    it("keeps a personal yearly-to-monthly switch visible behind a Team seat", async () => {
        process.env.HAPPIER_PLANS__CONFIG = JSON.stringify({ ...HAPPIER_CLOUD_PLANS_CONFIG_V1 });
        const endsAt = new Date("2027-01-31T12:00:00.000Z");
        const account = await db.account.create({ data: {
            publicKey: `pk-${randomUUID()}`, plan: 'plus', planSource: 'polar', planEndsAt: endsAt, planRenews: true,
        }, select: { id: true } });
        const team = await db.team.create({ data: {
            name: 'Covered Team', paidSeats: 1, planEndsAt: new Date("2027-02-01T12:00:00.000Z"), planSubscriptionId: 'team-sub',
        }, select: { id: true } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: account.id, role: 'member' } });
        await db.simpleCache.create({ data: { key: `billing.provider-plan-candidates.v1:${account.id}`, value: JSON.stringify({
            v: 1, verified: true, candidates: [{
                planId: 'plus', source: 'polar', endsAtMs: endsAt.getTime(), renews: true,
                voiceBillingBlocked: false, interval: 'year', nextInterval: 'month', subscriptionId: 'sub-yearly-plus',
            }],
        }) } });
        const body = AccountPlanResponseV1Schema.parse((await getPlan(account.id)).json());
        expect(body.plan).toMatchObject({ via: 'team' });
        expect(body.personalSubscriptions).toContainEqual(expect.objectContaining({
            id: 'plus', interval: 'year', nextInterval: 'month', subscriptionId: 'sub-yearly-plus',
        }));
    });

});
