import { randomUUID } from "node:crypto";
import { HAPPIER_CLOUD_PLANS_CONFIG_V1 } from "@happier-dev/protocol";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { resolveLimitTable } from "@/app/plans/accountLimits";
import { readAccountPlanEntitlementInTx } from "@/app/plans/accountPlanEntitlement";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";

import type { PolarClient } from "./polarClient";
import { reconcileBillingForRef } from "./reconcileBilling";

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

    it("rejects stale cross-replica Polar reconciliation writes older than the persisted watermark", async () => {
        const env = { HAPPIER_PLANS__CONFIG: JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1) };
        const account = await db.account.create({ data: { publicKey: `pk-${randomUUID()}` }, select: { id: true } });
        const t1 = new Date("2026-12-04T20:00:00Z");
        const t2 = new Date("2026-12-04T20:05:00Z");

        const newerPolar: PolarClient = {
            listSubscriptionsForRef: async () => [{
                id: "sub-newer-pro", status: "active", recurring_interval: "month",
                current_period_end: new Date(t2.getTime() + 30 * DAY_MS).toISOString(),
                product: { metadata: { happier_kind: "pro" } },
            }],
            listOrdersForRef: async () => [],
        };
        const stalePolar: PolarClient = {
            listSubscriptionsForRef: async () => [{
                id: "sub-stale-lite", status: "active", recurring_interval: "month",
                current_period_end: new Date(t1.getTime() + 30 * DAY_MS).toISOString(),
                product: { metadata: { happier_kind: "lite" } },
            }],
            listOrdersForRef: async () => [],
        };

        await reconcileBillingForRef(account.id, { env, polar: newerPolar, now: () => t2 });
        expect(await db.account.findUniqueOrThrow({ where: { id: account.id }, select: { plan: true } })).toEqual({ plan: "pro" });

        const staleResult = await reconcileBillingForRef(account.id, { env, polar: stalePolar, now: () => t1 });
        expect(staleResult).toEqual({ changed: false });
        const tiedResult = await reconcileBillingForRef(account.id, { env, polar: stalePolar, now: () => t2 });
        expect(tiedResult).toEqual({ changed: false });
        expect(await db.account.findUniqueOrThrow({ where: { id: account.id }, select: { plan: true } })).toEqual({ plan: "pro" });
    });
});
