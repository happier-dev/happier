import { randomUUID } from "node:crypto";
import { HAPPIER_CLOUD_PLANS_CONFIG_V1 } from "@happier-dev/protocol";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { resolveLimitTable } from "@/app/plans/accountLimits";
import { readAccountPlanEntitlementInTx } from "@/app/plans/accountPlanEntitlement";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";
import { deleteAccountForErasure } from "@/app/plugins/data/accountDataErase";

import { readBillingQueueFactsInTx } from "./billingQueueFacts";
import type { PolarClient } from "./polarClient";
import { providerPlanCandidatesKeyPrefix, readDueAccountBillingIds } from "./providerPlanCandidates";
import { reconcileBillingForRef, reconcileLocalBillingInTx } from "./reconcileBilling";

const DAY_MS = 86_400_000;

describe("Billing & entitlement follow-ups (grace vs Team precedence, cross-replica freshness)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: "happier-billing-followups-" });
    }, 120_000);

    beforeEach(() => {
        harness.resetEnv();
    });

    afterAll(async () => {
        await harness?.close();
    });

    it("records when each provider verified its own Queue facts", async () => {
        const startedAt = new Date("2026-12-04T20:00:00Z");
        const polarVerifiedAt = new Date("2026-12-04T20:00:01Z");
        const storeVerifiedAt = new Date("2026-12-04T20:00:02Z");
        const env = { HAPPIER_PLANS__CONFIG: JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1) };
        const account = await db.account.create({ data: { publicKey: `pk-${randomUUID()}` }, select: { id: true } });
        let clock = startedAt;
        const polar: PolarClient = {
            listSubscriptionsForRef: async () => [],
            listOrdersForRef: async () => {
                clock = polarVerifiedAt;
                return [];
            },
        };
        await reconcileBillingForRef(account.id, { env, polar, now: () => clock, revenueCat: {
            readSubscriber: async () => {
                await new Promise<void>(resolve => setImmediate(resolve));
                clock = storeVerifiedAt;
                return null;
            },
        } });
        const [row] = await inTx(tx => readBillingQueueFactsInTx(tx, { accountIds: [account.id] }));
        expect(row.provider).toMatchObject({
            state: "verified",
            polar: { lastVerifiedAt: polarVerifiedAt.toISOString() },
            revenueCat: { lastVerifiedAt: storeVerifiedAt.toISOString() },
        });
    });

    it("refreshes verified Queue facts with one read of the previous subscriptions", async () => {
        const env = { HAPPIER_PLANS__CONFIG: JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1) };
        const account = await db.account.create({ data: { publicKey: `pk-${randomUUID()}` }, select: { id: true } });
        const polar: PolarClient = { listSubscriptionsForRef: async () => [], listOrdersForRef: async () => [] };
        const previous = new Date("2026-12-04T20:00:00Z");
        const current = new Date("2026-12-04T20:00:01Z");
        await reconcileBillingForRef(account.id, { env, polar, now: () => previous });

        const candidateKey = `${providerPlanCandidatesKeyPrefix}${account.id}`;
        let candidateReads = 0;
        const stop = observeSqliteRequests({ before: ({ model, action, args }) => {
            if (model === "SimpleCache" && action === "findUnique" && JSON.stringify(args).includes(`"${candidateKey}"`)) {
                candidateReads++;
            }
        } });
        try {
            await reconcileBillingForRef(account.id, { env, polar, now: () => current });
        } finally {
            stop();
        }

        const [row] = await inTx(tx => readBillingQueueFactsInTx(tx, { accountIds: [account.id] }));
        expect(row.provider).toMatchObject({ state: "verified", polar: { lastVerifiedAt: current.toISOString() } });
        expect(candidateReads).toBe(1);
    });

    it("projects a grant from persisted payer facts without provider HTTP and restores the paid floor on expiry", async () => {
        const now = new Date("2026-12-04T20:00:00Z");
        const env = { HAPPIER_PLANS__CONFIG: JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1) };
        const account = await db.account.create({ data: { publicKey: `pk-${randomUUID()}`, encryptionMode: "plain" }, select: { id: true } });
        const polar: PolarClient = {
            listSubscriptionsForRef: async () => [{
                id: "sub-plus", status: "active", recurring_interval: "month",
                current_period_end: new Date(now.getTime() + 30 * DAY_MS).toISOString(),
                product: { metadata: { happier_kind: "plus" } },
            }],
            listOrdersForRef: async () => [],
        };
        await reconcileBillingForRef(account.id, { env, polar, now: () => now });
        const endsAt = new Date(now.getTime() + DAY_MS);
        await db.planGrant.create({ data: {
            accountId: account.id, planId: "pro", source: "home_admin", startsAt: now, endsAt,
        } });
        let providerCalls = 0;
        const forbiddenPolar: PolarClient = {
            listSubscriptionsForRef: async () => { providerCalls++; throw new Error("local grant made provider HTTP"); },
            listOrdersForRef: async () => { providerCalls++; throw new Error("local grant made provider HTTP"); },
        };
        const localDeps = { env, polar: forbiddenPolar, now: () => now, localOnly: true };
        await reconcileBillingForRef(account.id, localDeps);
        expect(providerCalls).toBe(0);
        expect(await db.account.findUniqueOrThrow({ where: { id: account.id }, select: { plan: true, planSource: true } }))
            .toEqual({ plan: "pro", planSource: "manual" });

        const due = async (at: Date) => {
            const ids: string[] = [];
            for await (const id of readDueAccountBillingIds(at, true)) ids.push(id);
            return ids;
        };
        expect(await due(now)).not.toContain(account.id);
        expect(await due(endsAt)).toContain(account.id);
        await reconcileBillingForRef(account.id, { ...localDeps, now: () => endsAt });
        expect(providerCalls).toBe(0);
        expect(await db.account.findUniqueOrThrow({ where: { id: account.id }, select: { plan: true, planSource: true } }))
            .toEqual({ plan: "plus", planSource: "polar" });
        expect(await due(endsAt)).not.toContain(account.id);

        const candidateKey = `billing.provider-plan-candidates.v1:${account.id}`;
        expect(await db.simpleCache.findUnique({ where: { key: candidateKey } })).not.toBeNull();
        const revenueId = `polar:order:${randomUUID()}`;
        await db.billingRevenueEntry.create({ data: {
            id: revenueId, accountId: account.id, provider: "polar", kind: "purchase", externalId: revenueId,
            grossCents: 500, netCents: 500, currency: "usd", occurredAt: now,
        } });
        expect(await deleteAccountForErasure({ accountId: account.id })).toEqual({ status: "deleted", unconfirmedExternalSteps: [] });
        expect(await db.simpleCache.findUnique({ where: { key: candidateKey } })).toBeNull();
        expect(await db.billingRevenueEntry.findUniqueOrThrow({ where: { id: revenueId }, select: { accountId: true, netCents: true } }))
            .toEqual({ accountId: null, netCents: 500 });
    });

    it("keeps a known paid floor when provider candidate recovery is needed", async () => {
        const now = new Date("2026-12-04T20:00:00Z");
        const env = { HAPPIER_PLANS__CONFIG: JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1) };
        const account = await db.account.create({ data: {
            publicKey: `pk-${randomUUID()}`, plan: "plus", planSource: "polar",
            planEndsAt: new Date(now.getTime() + 30 * DAY_MS), planRenews: true,
        }, select: { id: true } });
        const polar: PolarClient = {
            listSubscriptionsForRef: async () => { throw new Error("local grant made provider HTTP"); },
            listOrdersForRef: async () => { throw new Error("local grant made provider HTTP"); },
        };
        const deps = { env, polar, now: () => now, localOnly: true };
        const grant = await db.planGrant.create({ data: { accountId: account.id, planId: "pro", source: "home_admin", startsAt: now } });
        expect(await reconcileBillingForRef(account.id, deps)).toMatchObject({ providerRecoveryNeeded: true });
        expect(await db.account.findUniqueOrThrow({ where: { id: account.id }, select: { plan: true, planSource: true } }))
            .toEqual({ plan: "pro", planSource: "manual" });
        await db.planGrant.update({ where: { id: grant.id }, data: { endsAt: new Date(now.getTime() - 1) } });
        expect(await reconcileBillingForRef(account.id, deps)).toMatchObject({ providerRecoveryNeeded: true });
        expect(await db.account.findUniqueOrThrow({ where: { id: account.id }, select: { plan: true, planSource: true } }))
            .toEqual({ plan: "plus", planSource: "polar" });
    });

    it("projects a grant inside the caller's grant and audit transaction", async () => {
        const now = new Date("2026-12-04T20:00:00Z");
        const env = { HAPPIER_PLANS__CONFIG: JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1) };
        const account = await db.account.create({ data: { publicKey: `pk-${randomUUID()}` }, select: { id: true } });
        await inTx(async tx => {
            await tx.planGrant.create({ data: { accountId: account.id, planId: "pro", source: "home_admin", startsAt: now } });
            await reconcileLocalBillingInTx(tx, account.id, { env, now });
            expect(await tx.account.findUniqueOrThrow({ where: { id: account.id }, select: { plan: true, planSource: true } }))
                .toEqual({ plan: "pro", planSource: "manual" });
        });
    });

    it("lapses verified Always-On add-ons when the selected plan loses eligibility", async () => {
        const now = new Date("2026-12-04T20:00:00Z");
        const alwaysOn = { planId: "pro", managedServers: { polarProductId: randomUUID(), amountMinor: 400 },
            serverMonitors: { polarProductId: randomUUID(), amountMinor: 900 } };
        const env = { HAPPIER_PLANS__CONFIG: JSON.stringify({ ...HAPPIER_CLOUD_PLANS_CONFIG_V1, alwaysOn }) };
        const account = await db.account.create({ data: { publicKey: `pk-${randomUUID()}` }, select: { id: true } });
        let providerPlan = "pro";
        const polar: PolarClient = {
            listSubscriptionsForRef: async () => [{
                id: "plan", status: "active", recurring_interval: "month",
                current_period_end: new Date(now.getTime() + 30 * DAY_MS).toISOString(),
                product: { metadata: { happier_kind: providerPlan } },
            }, {
                id: "addon", status: "active", product_id: alwaysOn.managedServers.polarProductId, units: 2,
            }],
            listOrdersForRef: async () => [],
        };
        const readAddOns = async () => {
            const row = await db.simpleCache.findUniqueOrThrow({ where: { key: `billing.polar-monthly-add-ons.v1:${account.id}` } });
            return JSON.parse(row.value) as { managedServers: { units: number } | null };
        };
        await reconcileBillingForRef(account.id, { env, polar, now: () => now });
        expect((await readAddOns()).managedServers?.units).toBe(2);
        const grant = await db.planGrant.create({ data: { accountId: account.id, planId: "pro", source: "home_admin", startsAt: now } });
        providerPlan = "plus";
        await reconcileBillingForRef(account.id, { env, polar, now: () => now });
        expect((await readAddOns()).managedServers?.units).toBe(2);
        await db.planGrant.update({ where: { id: grant.id }, data: { endsAt: new Date(now.getTime() - 1) } });
        const forbiddenPolar: PolarClient = {
            listSubscriptionsForRef: async () => { throw new Error("local grant made provider HTTP"); },
            listOrdersForRef: async () => { throw new Error("local grant made provider HTTP"); },
        };
        await reconcileBillingForRef(account.id, { env, polar: forbiddenPolar, now: () => now, localOnly: true });
        expect((await readAddOns()).managedServers).toBeNull();
        expect(await db.account.findUniqueOrThrow({ where: { id: account.id }, select: { plan: true, planSource: true } }))
            .toEqual({ plan: "plus", planSource: "polar" });
    });

    it("keeps active Team membership and restores withdrawn Team grace after a grant", async () => {
        const now = new Date("2026-12-04T20:00:00Z");
        const env = { HAPPIER_PLANS__CONFIG: JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1) };
        const table = resolveLimitTable(env);
        if (!table.ok) throw new Error(table.error);
        const account = await db.account.create({ data: { publicKey: `pk-${randomUUID()}` }, select: { id: true } });
        const team = await db.team.create({ data: { name: "Paid Team", paidSeats: 2,
            planEndsAt: new Date(now.getTime() + 30 * DAY_MS) }, select: { id: true } });
        const membership = await db.teamMembership.create({ data: {
            accountId: account.id, teamId: team.id, role: "member", status: "active",
        } });
        const grant = await db.planGrant.create({ data: { accountId: account.id, planId: "pro", source: "home_admin", startsAt: now } });
        const deps = { env, now: () => now, localOnly: true };
        await reconcileBillingForRef(account.id, deps);
        await db.planGrant.update({ where: { id: grant.id }, data: { endsAt: new Date(now.getTime() - 1) } });
        await reconcileBillingForRef(account.id, deps);
        expect((await inTx(tx => readAccountPlanEntitlementInTx(tx, account.id, table, now)))?.team?.id).toBe(team.id);

        await db.teamMembership.update({ where: { id: membership.id }, data: { status: "suspended" } });
        await db.account.update({ where: { id: account.id }, data: {
            plan: "pro", planSource: "team", planEndsAt: now, planRenews: false,
        } });
        await db.planGrant.update({ where: { id: grant.id }, data: { endsAt: null } });
        await reconcileBillingForRef(account.id, deps);
        await db.planGrant.update({ where: { id: grant.id }, data: { endsAt: new Date(now.getTime() - 1) } });
        await reconcileBillingForRef(account.id, deps);
        expect(await db.account.findUniqueOrThrow({ where: { id: account.id }, select: { plan: true, planSource: true, planEndsAt: true } }))
            .toEqual({ plan: "pro", planSource: "team", planEndsAt: now });
    });

    it("lets an active paid Team take precedence over an expired personal plan in 90-day grace", async () => {
        const now = new Date("2026-12-04T20:00:00Z");
        const env = { HAPPIER_PLANS__CONFIG: JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1) };
        const table = resolveLimitTable(env);
        if (!table.ok) throw new Error(table.error);

        const account = await db.account.create({
            data: {
                publicKey: `pk-${randomUUID()}`,
                plan: "pro",
                planSource: "polar",
                planEndsAt: new Date(now.getTime() - 10 * DAY_MS),
                planRenews: false,
            },
            select: { id: true },
        });
        const team = await db.team.create({
            data: { name: "Active Paid Team", paidSeats: 2, planEndsAt: new Date(now.getTime() + 30 * DAY_MS) },
            select: { id: true },
        });
        await db.teamMembership.create({
            data: { teamId: team.id, accountId: account.id, role: "member", status: "active" },
        });

        const entitlement = await inTx(tx => readAccountPlanEntitlementInTx(tx, account.id, table, now));
        expect(entitlement?.team?.id).toBe(team.id);
        expect(entitlement?.resolved.plan?.id).toBe("pro");
        expect(entitlement?.resolved.graceEndsAt).toBeNull();
        expect(entitlement?.resolved.limits.includedManagedServers).toBe(3);
        expect(entitlement?.resolved.limits.voiceMinutesPerMonth).toBe(60);
    });

    it("rejects stale cross-replica Polar writes via DB-monotonic epoch while allowing same-millisecond newer reads", async () => {
        const env = { HAPPIER_PLANS__CONFIG: JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1) };
        const account = await db.account.create({ data: { publicKey: `pk-${randomUUID()}` }, select: { id: true } });
        const sameMs = new Date("2026-12-04T20:00:00.000Z");

        // 1. Two sequential reads in the EXACT same millisecond: the newer read MUST apply (never dropped).
        const plusPolar: PolarClient = {
            listSubscriptionsForRef: async () => [{
                id: "sub-plus", status: "active", recurring_interval: "month",
                current_period_end: new Date(sameMs.getTime() + 30 * DAY_MS).toISOString(),
                product: { metadata: { happier_kind: "plus" } },
            }],
            listOrdersForRef: async () => [],
        };
        const proPolar: PolarClient = {
            listSubscriptionsForRef: async () => [{
                id: "sub-pro", status: "active", recurring_interval: "month",
                current_period_end: new Date(sameMs.getTime() + 30 * DAY_MS).toISOString(),
                product: { metadata: { happier_kind: "pro" } },
            }],
            listOrdersForRef: async () => [],
        };

        await reconcileBillingForRef(account.id, { env, polar: plusPolar, now: () => sameMs });
        expect(await db.account.findUniqueOrThrow({ where: { id: account.id }, select: { plan: true } })).toEqual({ plan: "plus" });

        await reconcileBillingForRef(account.id, { env, polar: proPolar, now: () => sameMs });
        expect(await db.account.findUniqueOrThrow({ where: { id: account.id }, select: { plan: true } })).toEqual({ plan: "pro" });

        // 2. Simulate cross-replica out-of-order overlap: replica A starts reading (epoch N) while
        //    replica B advances the DB epoch to N+1 and commits; replica A's late write MUST be rejected.
        let releaseSlowRead!: () => void;
        const slowReadStarted = new Promise<void>(resolve => {
            releaseSlowRead = resolve;
        });
        let slowReadEntered!: () => void;
        const enteredSlowRead = new Promise<void>(resolve => {
            slowReadEntered = resolve;
        });
        const slowStaleReplicaPolar: PolarClient = {
            listSubscriptionsForRef: async () => {
                slowReadEntered();
                await slowReadStarted;
                return [{
                    id: "sub-stale-plus", status: "active", recurring_interval: "month",
                    current_period_end: new Date(sameMs.getTime() + 30 * DAY_MS).toISOString(),
                    product: { metadata: { happier_kind: "plus" } },
                }];
            },
            listOrdersForRef: async () => [],
        };

        const slowPromise = reconcileBillingForRef(account.id, { env, polar: slowStaleReplicaPolar, now: () => sameMs });
        await enteredSlowRead;
        // Another replica issues and commits a newer epoch while slowPromise is mid-Polar-HTTP.
        const epochKey = `billing.reconcile-epoch.v1:${account.id}`;
        const current = JSON.parse((await db.simpleCache.findUniqueOrThrow({ where: { key: epochKey } })).value) as { issued: number; applied: number };
        await db.simpleCache.update({
            where: { key: epochKey },
            data: { value: JSON.stringify({ issued: current.issued + 1, applied: current.issued + 1 }) },
        });
        releaseSlowRead();

        const staleResult = await slowPromise;
        expect(staleResult).toEqual({ changed: false });
        expect(await db.account.findUniqueOrThrow({ where: { id: account.id }, select: { plan: true } })).toEqual({ plan: "pro" });
    });
});
