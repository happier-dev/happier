import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { PlansConfigV1 } from "@happier-dev/protocol/plans/accountPlanV1";

import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";

import {
    earnTeamCustomerReferralRewardsInTx,
    schedulePlayReferralCredits,
    settlePolarCustomerReferralCreditsInTx,
} from "@/app/billing/customerReferralRewards";
import { anonymizeAccountDailyCostsInTx, seedOperatorCostRateV1 } from "@/app/economics/operatorCosts";
import {
    countAccountsServerMonitorsInTx,
    setManagedServerEnrollmentInTx,
} from "@/app/plans/accountPlanEntitlement";
import { readAccountPlanAddOnsBatchInTx } from "@/app/plans/accountPlanAddOns";
import { resumeParkedHomeMonitorsInTx } from "@/app/workers/homeMonitorWake";
import { pruneExpiredVoiceSessionLeases } from "@/app/voice/pruneExpiredVoiceSessionLeases";
import { reconcileVoicePackOrdersInTx } from "@/app/voice/voicePackLedger";
import { nativeUsageBatchReader } from "@/app/usage/readNativeUsageBatchRows";
import { readCanonicalSessionMessagesPage } from "@/app/search/homeSearchCanonicalSessionMessages";
import { refreshAccountActivityBadgePushes } from "@/app/activity/refreshAccountActivityBadgePushes";
import { readTeamLabelEnvelopeWorkInTx } from "@/app/teams/labelEnvelopes";
import { acquireTeamMembershipAccountAdmissionInTx } from "@/app/teams/memberships/membershipService";
import { readElapsedSessionRetentionNoticeAccounts } from "@/app/retention/sessionRetentionNoticeDelivery";
import { cleanupExpiredAuthPairingSessions } from "@/app/retention/rules/authPairingSessionRetentionRule";
import { createDeleteManyRetentionRule } from "@/app/retention/rules/createDeleteManyRetentionRule";

function countTableVerb(
    summary: NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>["summary"]>,
    verb: string,
    table: string,
): number {
    return (summary.sqlFingerprints ?? [])
        .filter((fp) => fp.verb === verb && fp.table === table)
        .reduce((total, fp) => total + fp.count, 0);
}

const TEST_PLANS_CONFIG: PlansConfigV1 = {
    v: 1,
    graceDays: 0,
    teams: null,
    supporter: null,
    alwaysOn: {
        planId: "max",
        managedServers: { polarProductId: "prod-addon-ms", amountMinor: 500 },
        serverMonitors: { polarProductId: "prod-addon-sm", amountMinor: 500 },
    },
    plans: [
        {
            id: "max",
            name: "Max",
            limits: {
                sessionRetentionDays: 90,
                subagentRetentionDays: 30,
                toolOutputRetentionDays: 30,
                pinnedSessions: 100,
                artifactStorageBytes: 1_000_000_000,
            },
            prices: [
                {
                    interval: "month",
                    amountMinor: 4_900,
                    currency: "usd",
                    polarProductId: "prod-max",
                    storeProductId: "max:monthly",
                },
            ],
        },
    ],
};

describe("W59-B Server Scale-to-500k SQL N+1, Duplicate TX Reads & SQLite P2029 Cost Contracts (Pass #4)", () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        vi.stubEnv("HAPPIER_SQL_TELEMETRY", "1");
        vi.stubEnv("HAPPIER_SQL_TELEMETRY_FINGERPRINTS", "1");
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w59b-server-pass4-",
            initAuth: false,
            env: {
                HAPPIER_SQL_TELEMETRY: "1",
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: "1",
                HAPPIER_FEATURE_TEAMS__ENABLED: "1",
            },
        });
    }, 180_000);

    afterAll(async () => {
        if (harness) await harness.close();
    });

    it("1a. earnTeamCustomerReferralRewardsInTx eliminates per-invoice discount/reward/account N+1 and duplicate findUnique reads across 20 invoices", async () => {
        const referralCode = `W59BREF${randomUUID().slice(0, 8).toUpperCase()}`;
        const referrer = await db.account.create({
            data: {
                publicKey: `w59b-referrer-${randomUUID()}`,
                encryptionMode: "plain",
                customerReferralCode: referralCode,
                planSource: "polar",
            },
        });
        const teamId = `w59b-team-${randomUUID()}`;
        const productId = "prod-team-monthly";
        const invoiceCount = 20;
        const orders: Parameters<typeof earnTeamCustomerReferralRewardsInTx>[3][number][] = [];

        for (let i = 0; i < invoiceCount; i += 1) {
            const buyer = await db.account.create({
                data: { publicKey: `w59b-buyer-${i}-${randomUUID()}`, encryptionMode: "plain" },
            });
            await db.accountReferralAttribution.create({
                data: { accountId: buyer.id, referralCode, source: "customer" },
            });
            const discountId = `w59b-disc-${teamId}-${i}`;
            await db.polarCustomerReferralDiscount.create({
                data: {
                    discountId,
                    accountId: buyer.id,
                    productId,
                    amountMinor: 1900,
                    scope: `team:${teamId}`,
                },
            });
            const subId = `w59b-sub-${i}`;
            const firstOrderId = `w59b-ord-init-${teamId}-${i}`;
            const renewalOrderId = `w59b-ord-ren-${teamId}-${i}`;
            orders.push(
                {
                    id: firstOrderId,
                    status: "paid",
                    paid: true,
                    billing_reason: "subscription_create",
                    currency: "usd",
                    net_amount: 4900,
                    refunded_amount: 0,
                    product_id: productId,
                    subscription_id: subId,
                    discount_id: discountId,
                    created_at: new Date(Date.UTC(2026, 2, 1, 0, i)).toISOString(),
                    metadata: { team_id: teamId },
                    customer: { external_id: buyer.id },
                },
                {
                    id: renewalOrderId,
                    status: "paid",
                    paid: true,
                    billing_reason: "subscription_cycle",
                    currency: "usd",
                    net_amount: 4900,
                    refunded_amount: 0,
                    product_id: productId,
                    subscription_id: subId,
                    discount_id: null,
                    created_at: new Date(Date.UTC(2026, 3, 1, 0, i)).toISOString(),
                    metadata: { team_id: teamId },
                    customer: { external_id: buyer.id },
                },
            );
        }

        const { result, summary } = await captureSqlTelemetry(async () =>
            inTx((tx) => earnTeamCustomerReferralRewardsInTx(tx, teamId, productId, orders)),
        );
        expect(result).toEqual([{ id: referrer.id, source: "polar" }]);

        const discountSelects = countTableVerb(summary!, "SELECT", "PolarCustomerReferralDiscount");
        const rewardSelects = countTableVerb(summary!, "SELECT", "CustomerReferralReward");
        const accountSelects = countTableVerb(summary!, "SELECT", "Account");
        const counts = await db.customerReferralReward.groupBy({
            by: ["state"],
            where: { referrerId: referrer.id },
            _count: { _all: true },
        });
        const byState = new Map(counts.map((c) => [c.state, c._count._all]));
        expect(byState.get("qualified")).toBe(12);
        expect(byState.get("expired")).toBe(8);

        console.log(
            `[W59-B 1a] earnTeamCustomerReferralRewardsInTx(20): discountSelects=${discountSelects} rewardSelects=${rewardSelects} accountSelects=${accountSelects} totalSql=${summary!.sqlCount} totalOrm=${summary!.ormCount}`,
        );
        expect(discountSelects).toBeLessThanOrEqual(1);
        expect(rewardSelects).toBeLessThanOrEqual(2);
        expect(accountSelects).toBeLessThanOrEqual(1);
    });

    it("1b. schedulePlayReferralCredits batches 25 referrers in 1 SELECT and settlePolarCustomerReferralCreditsInTx survives 1,050 discount IDs", async () => {
        const referrerCount = 25;
        const referrers = new Map<string, null>();
        for (let i = 0; i < referrerCount; i += 1) {
            const acc = await db.account.create({
                data: { publicKey: `w59b-play-ref-${i}-${randomUUID()}`, encryptionMode: "plain" },
            });
            referrers.set(acc.id, null);
        }

        const { summary } = await captureSqlTelemetry(async () =>
            schedulePlayReferralCredits(
                {
                    readSubscriber: async () => null,
                    deferPlaySubscription: async () => {
                        throw new Error("should not call deferPlaySubscription when no reward exists");
                    },
                },
                TEST_PLANS_CONFIG,
                referrers,
                new Date("2026-05-01T00:00:00.000Z"),
            ),
        );
        const rewardSelects = countTableVerb(summary!, "SELECT", "CustomerReferralReward");
        console.log(`[W59-B 1b] schedulePlayReferralCredits(25): rewardSelects=${rewardSelects} totalSql=${summary!.sqlCount} totalOrm=${summary!.ormCount}`);
        expect(rewardSelects).toBeLessThanOrEqual(1);

        // P2029 check: 1,050 discount IDs in settlePolarCustomerReferralCreditsInTx
        const settleAccount = await db.account.create({
            data: { publicKey: `w59b-settle-${randomUUID()}`, encryptionMode: "plain" },
        });
        const targetDiscountId = `w59b-settle-disc-target-${randomUUID()}`;
        await db.customerReferralReward.create({
            data: {
                firstOrderId: `w59b-settle-ord-${randomUUID()}`,
                referrerId: settleAccount.id,
                state: "qualified",
                polarDiscountId: targetDiscountId,
            },
        });
        const settleOrders = Array.from({ length: 1_050 }, (_, idx) => ({
            id: `w59b-settle-polar-${idx}`,
            status: "paid",
            paid: true,
            billing_reason: "subscription_cycle",
            currency: "usd",
            net_amount: 1000,
            refunded_amount: 0,
            product_id: "prod-max",
            subscription_id: "sub-1",
            discount_id: idx === 1_049 ? targetDiscountId : `w59b-settle-disc-${idx}`,
            created_at: "2026-05-01T00:00:00.000Z",
            customer: { external_id: settleAccount.id },
        }));
        const now = new Date("2026-05-01T12:00:00.000Z");
        await inTx((tx) => settlePolarCustomerReferralCreditsInTx(tx, settleAccount.id, settleOrders, now));
        const settled = await db.customerReferralReward.findFirstOrThrow({
            where: { referrerId: settleAccount.id, polarDiscountId: targetDiscountId },
            select: { state: true },
        });
        expect(settled.state).toBe("applied");
    });

    it("2a. anonymizeAccountDailyCostsInTx batches rollup reads and creates across 40 voice days (no per-day findUnique + upsert N+1)", async () => {
        const cloudEnv = {
            HAPPIER_PLANS__CONFIG: "cloud",
            HAPPIER_COST_RATES__CONFIG: JSON.stringify({
                v: 1,
                voice: {
                    inputPerMillionTokens: 2,
                    cachedInputPerMillionTokens: 0.5,
                    outputPerMillionTokens: 8,
                    sttPerMinute: 0.2,
                    ttsPerMillionCharacters: 10,
                },
                storageUsdPerGiBMonth: 1,
            }),
        };
        await seedOperatorCostRateV1(cloudEnv);
        const account = await db.account.create({
            data: { publicKey: `w59b-econ-${randomUUID()}`, encryptionMode: "plain" },
        });
        const totalDays = 40;
        const preExistingDays = 5;
        const baseMs = Date.UTC(2026, 0, 1, 12, 0, 0);
        const conversations = [];
        const preRollups = [];
        for (let d = 0; d < totalDays; d += 1) {
            const createdAt = new Date(baseMs + d * 86_400_000);
            const dayKey = createdAt.toISOString().slice(0, 10);
            conversations.push({
                accountId: account.id,
                providerId: "fixture",
                providerConversationId: `w59b-vc-${d}-${randomUUID()}`,
                durationSeconds: 60,
                createdAt,
                providerUsage: {
                    inputTokens: 1_000_000,
                    cachedInputTokens: 0,
                    outputTokens: 0,
                    sttAudioBytes: 0,
                    ttsCharacters: 0,
                    llmUsageIncomplete: false,
                },
            });
            if (d < preExistingDays) {
                preRollups.push({
                    accountId: account.id,
                    dayKey,
                    voiceCents: 100,
                    storageCents: 50,
                    totalCents: 150,
                    measuredMask: 2,
                });
            }
        }
        await db.voiceConversation.createMany({ data: conversations });
        await db.accountDailyCostRollup.createMany({ data: preRollups });

        const { summary } = await captureSqlTelemetry(async () =>
            inTx((tx) => anonymizeAccountDailyCostsInTx(tx, account.id)),
        );
        const rollupSelects = countTableVerb(summary!, "SELECT", "AccountDailyCostRollup");
        const rollupInserts = countTableVerb(summary!, "INSERT", "AccountDailyCostRollup");
        console.log(
            `[W59-B 2a] anonymizeAccountDailyCostsInTx(40 days): rollupSelects=${rollupSelects} rollupInserts=${rollupInserts} totalSql=${summary!.sqlCount} totalOrm=${summary!.ormCount}`,
        );
        expect(rollupSelects).toBeLessThanOrEqual(1);
        expect(rollupInserts).toBeLessThanOrEqual(1);

        // Verify all 40 days were anonymized and preserved with exact math
        expect(await db.accountDailyCostRollup.count({ where: { accountId: account.id } })).toBe(0);
        const anonymized = await db.accountDailyCostRollup.findMany({
            where: { accountId: { startsWith: "erased:" } },
            select: { dayKey: true, voiceCents: true, storageCents: true, totalCents: true, measuredMask: true },
        });
        expect(anonymized.length).toBeGreaterThanOrEqual(totalDays);
        const updatedPre = anonymized.find((r) => r.dayKey === "2026-01-01" && r.storageCents === 50);
        expect(updatedPre).toMatchObject({ voiceCents: 200, storageCents: 50, totalCents: 250, measuredMask: 3 });
    });

    it("2b. setManagedServerEnrollmentInTx eliminates per-machine SimpleCache upsert N+1 and plan/monitor helpers survive 1,050 IDs", async () => {
        const account = await db.account.create({
            data: { publicKey: `w59b-plans-${randomUUID()}`, encryptionMode: "plain" },
        });
        const machineCount = 25;
        const machineIds: string[] = [];
        for (let i = 0; i < machineCount; i += 1) {
            const id = `w59b-mach-${i}-${randomUUID().slice(0, 8)}`;
            machineIds.push(id);
        }
        await db.machine.createMany({
            data: machineIds.map((id) => ({
                id,
                accountId: account.id,
                kind: "persistent",
                metadata: "{}",
            })),
        });
        // Pre-enroll 5 machines so we verify idempotent create-only-missing behavior
        await db.simpleCache.createMany({
            data: machineIds.slice(0, 5).map((id) => ({
                key: `deployment.managed-server-enrollment.v1:${account.id}:${id}`,
                value: "alwaysOn",
            })),
        });

        const { result, summary } = await captureSqlTelemetry(async () =>
            inTx((tx) => setManagedServerEnrollmentInTx(tx, account.id, { machineIds, enabled: true })),
        );
        expect(result).toBeNull();
        const cacheSelects = countTableVerb(summary!, "SELECT", "SimpleCache");
        const cacheInserts = countTableVerb(summary!, "INSERT", "SimpleCache");
        console.log(
            `[W59-B 2b] setManagedServerEnrollmentInTx(25 machines): cacheSelects=${cacheSelects} cacheInserts=${cacheInserts} totalSql=${summary!.sqlCount} totalOrm=${summary!.ormCount}`,
        );
        expect(cacheSelects).toBeLessThanOrEqual(2);
        // 1 lockAlwaysOnCapacityInTx raw INSERT + 1 batched createMany INSERT = <= 2
        expect(cacheInserts).toBeLessThanOrEqual(2);

        const enrolledCount = await db.simpleCache.count({
            where: { key: { startsWith: `deployment.managed-server-enrollment.v1:${account.id}:` } },
        });
        expect(enrolledCount).toBe(machineCount);

        // P2029 checks across plan + monitor batch helpers with 1,050 IDs
        const manyIds = Array.from({ length: 1_050 }, (_, i) => `w59b-plan-id-${i}`);
        await inTx(async (tx) => {
            const addOns = await readAccountPlanAddOnsBatchInTx(tx, manyIds, TEST_PLANS_CONFIG.alwaysOn);
            expect(addOns.size).toBe(1_050);
            const monitors = await countAccountsServerMonitorsInTx(tx, manyIds);
            expect(monitors.size).toBe(0);
            await resumeParkedHomeMonitorsInTx(tx, manyIds, manyIds);
        });
    });

    it("3. pruneExpiredVoiceSessionLeases, reconcileVoicePackOrdersInTx, and nativeUsageBatchReader survive >999 SQLite parameters", async () => {
        const account = await db.account.create({
            data: { publicKey: `w59b-voice-${randomUUID()}`, encryptionMode: "plain" },
        });
        const leaseCount = 1_050;
        const past = new Date("2025-01-01T00:00:00.000Z");
        const cutoff = new Date("2026-01-01T00:00:00.000Z");
        const leaseIds: string[] = [];
        for (let i = 0; i < leaseCount; i += 1) {
            leaseIds.push(`w59b-vlease-${i.toString().padStart(4, "0")}-${randomUUID().slice(0, 6)}`);
        }
        // Create leases in chunks of 100
        for (let i = 0; i < leaseIds.length; i += 100) {
            await db.voiceSessionLease.createMany({
                data: leaseIds.slice(i, i + 100).map((id) => ({
                    id,
                    accountId: account.id,
                    periodKey: "2025-01",
                    grantedBy: "free",
                    reservedSeconds: 60,
                    expiresAt: past,
                    createdAt: past,
                })),
            });
        }
        const conv = await db.voiceConversation.create({
            data: {
                accountId: account.id,
                leaseId: leaseIds[leaseCount - 1]!,
                providerId: "fixture",
                providerConversationId: `w59b-vconv-${randomUUID()}`,
                durationSeconds: 30,
                grantedBy: null,
                grantPeriodKey: null,
            },
        });

        const { result: pruned, summary: pruneSummary } = await captureSqlTelemetry(async () =>
            pruneExpiredVoiceSessionLeases({
                cutoff,
                now: new Date("2026-05-01T00:00:00.000Z"),
                accountId: account.id,
            }),
        );
        expect(pruned).toBe(leaseCount);
        const convUpdates = countTableVerb(pruneSummary!, "UPDATE", "VoiceConversation");
        const leaseDeletes = countTableVerb(pruneSummary!, "DELETE", "VoiceSessionLease");
        console.log(
            `[W59-B 3] pruneExpiredVoiceSessionLeases(1050): convUpdates=${convUpdates} leaseDeletes=${leaseDeletes} totalSql=${pruneSummary!.sqlCount}`,
        );
        expect(convUpdates).toBeGreaterThanOrEqual(2);
        expect(leaseDeletes).toBeGreaterThanOrEqual(2);
        const updatedConv = await db.voiceConversation.findUniqueOrThrow({
            where: { id: conv.id },
            select: { grantedBy: true, grantPeriodKey: true, leaseId: true },
        });
        expect(updatedConv).toEqual({ grantedBy: "free", grantPeriodKey: "2025-01", leaseId: null });

        // voicePackLedger.reconcileVoicePackOrdersInTx with 1,050 orders (findMany + createMany)
        const packOrders = Array.from({ length: 1_050 }, (_, i) => ({
            id: `w59b-vp-ord-${i}`,
            grantSeconds: 300,
            refund: null,
        }));
        const { changed: wrote } = await inTx((tx) => reconcileVoicePackOrdersInTx(tx, account.id, packOrders));
        expect(wrote).toBe(true);
        expect(await db.voicePackCreditEntry.count({ where: { accountId: account.id } })).toBe(1_050);

        // nativeUsageBatchReader sqlite with 1,050 IDs and 550 (machineId, sessionId) pairs (1,100 binds)
        const manySessionIds = Array.from({ length: 1_050 }, (_, i) => `w59b-us-${i}`);
        const manyPairs = Array.from({ length: 550 }, (_, i) => ({
            machineId: `w59b-um-${i}`,
            sessionId: `w59b-us-${i}`,
        }));
        await inTx(async (tx) => {
            const reader = nativeUsageBatchReader(tx, "sqlite", account.id);
            expect(await reader.readSessions(manySessionIds)).toEqual([]);
            expect(await reader.readMachines(manySessionIds)).toEqual([]);
            expect(await reader.readBindings(manyPairs)).toEqual([]);
            expect(await reader.readReplays(manySessionIds)).toEqual([]);
        });
    });

    it("4. readCanonicalSessionMessagesPage and refreshAccountActivityBadgePushes survive 1,050 IDs with exact global ordering", async () => {
        const account = await db.account.create({
            data: { publicKey: `w59b-search-${randomUUID()}`, encryptionMode: "plain" },
        });
        const earlySession = await db.session.create({
            data: {
                id: `w59b-sess-0000`,
                accountId: account.id,
                tag: `w59b-tag-0-${randomUUID()}`,
                metadata: "{}",
                encryptionMode: "plain",
            },
        });
        const lateSession = await db.session.create({
            data: {
                id: `w59b-sess-1049`,
                accountId: account.id,
                tag: `w59b-tag-1049-${randomUUID()}`,
                metadata: "{}",
                encryptionMode: "plain",
            },
        });
        await db.sessionMessage.createMany({
            data: [
                {
                    id: "w59b-msg-002",
                    sessionId: earlySession.id,
                    seq: 1,
                    content: { t: "plain", v: { role: "user", content: { type: "text", text: "second" } } },
                },
                {
                    id: "w59b-msg-001",
                    sessionId: lateSession.id,
                    seq: 1,
                    content: { t: "plain", v: { role: "user", content: { type: "text", text: "first" } } },
                },
                {
                    id: "w59b-msg-003",
                    sessionId: lateSession.id,
                    seq: 2,
                    content: { t: "plain", v: { role: "user", content: { type: "text", text: "third" } } },
                },
            ],
        });

        const sessionIds = [
            earlySession.id,
            ...Array.from({ length: 1_048 }, (_, i) => `w59b-sess-pad-${i}`),
            lateSession.id,
        ];
        const page1 = await readCanonicalSessionMessagesPage({ sessionIds, limit: 2 });
        expect(page1.messages.map((m) => m.id)).toEqual(["w59b-msg-001", "w59b-msg-002"]);
        expect(page1.nextAfterId).toBe("w59b-msg-002");

        const page2 = await readCanonicalSessionMessagesPage({
            sessionIds,
            afterId: page1.nextAfterId,
            limit: 2,
        });
        expect(page2.messages.map((m) => m.id)).toEqual(["w59b-msg-003"]);
        expect(page2.nextAfterId).toBeUndefined();

        // refreshAccountActivityBadgePushes with 1,050 account IDs
        const manyAccountIds = Array.from({ length: 1_050 }, (_, i) => `w59b-badge-acc-${i}`);
        await expect(refreshAccountActivityBadgePushes({ accountIds: manyAccountIds })).resolves.toBeUndefined();
    });

    it("5. Teams labelEnvelopes and membershipService survive 1,050 teams / membership IDs without P2029", async () => {
        const actor = await db.account.create({
            data: { publicKey: `w59b-team-actor-${randomUUID()}`, encryptionMode: "plain" },
        });
        const teamCount = 1_050;
        const teamIds = Array.from({ length: teamCount }, (_, i) => `w59b-team-${i.toString().padStart(4, "0")}`);
        for (let i = 0; i < teamIds.length; i += 200) {
            const slice = teamIds.slice(i, i + 200);
            await db.team.createMany({
                data: slice.map((id) => ({ id, name: `Team ${id}` })),
            });
            await db.teamMembership.createMany({
                data: slice.map((teamId) => ({
                    teamId,
                    accountId: actor.id,
                    role: "owner",
                })),
            });
        }

        const { result: work, summary: labelSummary } = await captureSqlTelemetry(async () =>
            inTx((tx) => readTeamLabelEnvelopeWorkInTx(tx, actor.id)),
        );
        expect(work).toEqual({ teams: [] });
        const groupSelects = countTableVerb(labelSummary!, "SELECT", "TeamGroup");
        console.log(`[W59-B 5] readTeamLabelEnvelopeWorkInTx(1050 teams): groupSelects=${groupSelects} totalSql=${labelSummary!.sqlCount}`);
        expect(groupSelects).toBeGreaterThanOrEqual(2);

        // acquireTeamMembershipAccountAdmissionInTx with 1,050 membership IDs
        const memberships = await db.teamMembership.findMany({
            where: { accountId: actor.id },
            select: { id: true },
        });
        expect(memberships.length).toBe(teamCount);
        const { summary: admitSummary } = await captureSqlTelemetry(async () =>
            inTx(async (tx) => {
                const recheck = await acquireTeamMembershipAccountAdmissionInTx(tx, {
                    teamId: teamIds[0]!,
                    accountIds: [actor.id],
                    membershipIds: memberships.map((m) => m.id),
                });
                await recheck();
            }),
        );
        const memberSelects = countTableVerb(admitSummary!, "SELECT", "TeamMembership");
        expect(memberSelects).toBeGreaterThanOrEqual(4);
    });

    it("6. Retention notice delivery, authPairingSession cleanup, and deleteMany retention rule survive >999 SQLite parameters", async () => {
        const manyAccountIds = Array.from({ length: 1_050 }, (_, i) => `w59b-ret-acc-${i}`);
        const identity = {
            mode: "delete_inactive" as const,
            startsAt: Date.UTC(2026, 0, 1),
            noticeDays: 7,
            retentionDays: 30,
        };
        const { result: elapsed, summary: noticeSummary } = await captureSqlTelemetry(async () =>
            readElapsedSessionRetentionNoticeAccounts(
                identity,
                manyAccountIds,
                new Date("2026-05-01T00:00:00.000Z"),
            ),
        );
        expect(elapsed.size).toBe(0);
        expect(countTableVerb(noticeSummary!, "SELECT", "SimpleCache")).toBeGreaterThanOrEqual(2);

        const account = await db.account.create({
            data: { publicKey: `w59b-pair-${randomUUID()}`, encryptionMode: "plain" },
        });
        const expiredAt = new Date("2025-01-01T00:00:00.000Z");
        const pairingCount = 1_050;
        for (let i = 0; i < pairingCount; i += 200) {
            const len = Math.min(200, pairingCount - i);
            await db.authPairingSession.createMany({
                data: Array.from({ length: len }, (_, j) => ({
                    accountId: account.id,
                    secretHash: `w59b-hash-${i + j}`,
                    expiresAt: expiredAt,
                })),
            });
        }
        const { result: deletedPairings, summary: pairSummary } = await captureSqlTelemetry(async () =>
            cleanupExpiredAuthPairingSessions({
                accountId: account.id,
                now: new Date("2026-05-01T00:00:00.000Z"),
                batchSize: pairingCount,
            }),
        );
        expect(deletedPairings).toBe(pairingCount);
        expect(countTableVerb(pairSummary!, "DELETE", "AuthPairingSession")).toBeGreaterThanOrEqual(2);

        // createDeleteManyRetentionRule with batchSize > 999 on AccountAuthRequest
        const authReqCount = 1_050;
        for (let i = 0; i < authReqCount; i += 200) {
            const len = Math.min(200, authReqCount - i);
            await db.accountAuthRequest.createMany({
                data: Array.from({ length: len }, (_, j) => ({
                    publicKey: `w59b-authreq-${i + j}-${randomUUID()}`,
                    createdAt: expiredAt,
                })),
            });
        }
        const rule = createDeleteManyRetentionRule({
            id: "accountAuthRequests",
            modelName: "accountAuthRequest",
            primaryField: "id",
            cutoffField: "createdAt",
        });
        const { result: ruleResult, summary: ruleSummary } = await captureSqlTelemetry(async () =>
            rule.run({
                policy: {
                    enabled: true,
                    domains: {
                        sessions: { mode: "keep_forever" },
                        accountChanges: { mode: "keep_forever" },
                        voiceSessionLeases: { mode: "keep_forever" },
                        userFeedItems: { mode: "keep_forever" },
                        sessionShareAccessLogs: { mode: "keep_forever" },
                        publicShareAccessLogs: { mode: "keep_forever" },
                        terminalAuthRequests: { mode: "keep_forever" },
                        accountAuthRequests: { mode: "delete_older_than", days: 1 },
                        authPairingSessions: { mode: "keep_forever" },
                        repeatKeys: { mode: "keep_forever" },
                        globalLocks: { mode: "keep_forever" },
                        automationRuns: { mode: "keep_forever" },
                        automationRunEvents: { mode: "keep_forever" },
                        usageEvents: { mode: "keep_forever" },
                        sessionSidechainMessages: { mode: "keep_forever" },
                    },
                } as unknown as Parameters<typeof rule.run>[0]["policy"],
                batchSize: authReqCount,
                dryRun: false,
                maxDeletesPerRulePerRun: authReqCount,
                now: new Date("2026-05-01T00:00:00.000Z"),
            }),
        );
        expect(ruleResult.deleted).toBe(authReqCount);
        expect(countTableVerb(ruleSummary!, "DELETE", "AccountAuthRequest")).toBeGreaterThanOrEqual(2);
    });
});
