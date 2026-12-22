import * as accountPlanStateMod from "./accountPlanState";
import * as inTxMod from "@/storage/inTx";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { db, initDbSqlite } from "@/storage/db";
import { verifyCloudPolarPrices } from "./assertCloudBillingStartup";
import {
    reserveHostedUsageBucketInTx,
    settleHostedUsageBucketInTx,
    addSettledHostedUsageBucketInTx,
} from "./hostedUsageBucket";
import { issueUsageResetTokenInTx, redeemUsageResetTokenInTx } from "./usageGrants";
import { writeAccountSupporterRecordInTx } from "../billing/supporterRecords";
import { recordVerifiedPolarOrdersInTx } from "../billing/revenueLedger";
import { processTeamBillingCancellation } from "../billing/teamBillingCancellation";

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

beforeAll(async () => {
    process.env.HAPPIER_DB_PROVIDER = "sqlite";
    process.env.DATABASE_URL = "file:/tmp/w80-unused-unit-runtime.sqlite";
    await initDbSqlite();
});

describe("W80 Corridor 5 — Plans, Billing & Usage perf cost contracts", () => {
    it("fetches Polar catalog products concurrently in verifyCloudPolarPrices", async () => {
        let inFlight = 0;
        let peakInFlight = 0;
        const products = ["prod-1", "prod-2", "prod-3", "prod-4", "prod-5", "prod-6"];
        const fetchImpl = (async (url: string) => {
            inFlight += 1;
            if (inFlight > peakInFlight) peakInFlight = inFlight;
            await delay(20);
            try {
                const id = String(url).split("/").pop()!;
                return new Response(JSON.stringify({
                    id,
                    is_archived: false,
                    recurring_interval: "month",
                    recurring_interval_count: 1,
                    prices: [{ is_archived: false, price_currency: "usd", amount_type: "fixed", price_amount: 1000 }],
                }), { status: 200, headers: { "content-type": "application/json" } });
            } finally {
                inFlight -= 1;
            }
        }) as unknown as typeof fetch;

        const config: any = {
            v: 1,
            plans: products.map((pid, idx) => ({
                id: `plan-${idx}`,
                name: `Plan ${idx}`,
                limits: {},
                prices: [{ interval: "month", currency: "usd", amountMinor: 1000, polarProductId: pid }],
            })),
        };
        const env = { POLAR_ACCESS_TOKEN: "test-token", POLAR_SERVER: "sandbox" };
        await verifyCloudPolarPrices(env, { config, voice: null, vault: null }, fetchImpl);
        expect(peakInFlight).toBeGreaterThanOrEqual(4);
    });

    it("revokes multiple live team subscriptions concurrently in processTeamBillingCancellation", async () => {
        let inFlight = 0;
        let peakInFlight = 0;
        const subs = Array.from({ length: 5 }, (_, i) => ({
            id: `sub-${i}`,
            status: "active",
            cancel_at_period_end: false,
            metadata: { team_id: "team-1" },
            product: { metadata: { happier_kind: "team" } },
        }));
        const spyFindUnique = vi.spyOn(db.teamBillingCancellation, "findUniqueOrThrow").mockResolvedValue({
            immediate: true, completedAt: null, providerOutcome: null,
        } as any);
        const spyFindFirst = vi.spyOn(db.teamBillingCancellation, "findFirst").mockResolvedValue({ id: "intent-1" } as any);
        const spyTx = vi.spyOn(inTxMod, "inTx").mockImplementation(async () => "cancelled" as any);
        try {
            const polar: any = {
                listSubscriptionsForTeam: vi.fn(async () => subs),
                revokeSubscription: vi.fn(async () => {
                    inFlight += 1;
                    if (inFlight > peakInFlight) peakInFlight = inFlight;
                    await delay(20);
                    inFlight -= 1;
                }),
                cancelSubscriptionAtPeriodEnd: vi.fn(async () => {}),
            };
            await processTeamBillingCancellation({ id: "intent-1", teamId: "team-1" }, polar);
            expect(polar.revokeSubscription).toHaveBeenCalledTimes(5);
            expect(peakInFlight).toBeGreaterThanOrEqual(4);
        } finally {
            spyFindUnique.mockRestore();
            spyFindFirst.mockRestore();
            spyTx.mockRestore();
        }
    });

    it("narrows RETURNING/SELECT projections in hostedUsageBucket, supporterRecords, usageGrants and parallelizes fee updates in revenueLedger", async () => {
        const attributionUpserts: any[] = [];
        const txBucket = {
            usageGrant: { aggregate: vi.fn(async () => ({ _sum: { amount: 0 } })) },
            $executeRaw: vi.fn(async () => 1),
            hostedUsageBucket: {
                findUnique: vi.fn(async () => ({ ownerKind: "team", ownerId: "t1", period: "2026-12", metric: "hosted_ingress_events", reserved: 1, settled: 1 })),
                updateMany: vi.fn(async () => ({ count: 1 })),
            },
            hostedUsageAttribution: {
                upsert: vi.fn(async (args: any) => { attributionUpserts.push(args); return { accountId: "acc-1" }; }),
            },
        } as any;

        await reserveHostedUsageBucketInTx(txBucket, { ownerKind: "team", ownerId: "t1", metric: "hosted_ingress_events", delta: 1, limit: 10, accountId: "acc-1" });
        await settleHostedUsageBucketInTx(txBucket, { ownerKind: "team", ownerId: "t1", metric: "hosted_ingress_events", reservedDelta: 1, settledDelta: 1, accountId: "acc-1" });
        await addSettledHostedUsageBucketInTx(txBucket, { ownerKind: "team", ownerId: "t1", period: "2026-12", metric: "hosted_ingress_events", accountId: "acc-1", units: 1 });
        expect(attributionUpserts).toHaveLength(3);
        for (const call of attributionUpserts) expect(call.select).toBeDefined();

        const supporterCreates: any[] = [];
        const txSupporter = {
            supporterRecord: {
                findUnique: vi.fn(async () => null),
                create: vi.fn(async (args: any) => { supporterCreates.push(args); return { id: "s-1" }; }),
            },
        } as any;
        await writeAccountSupporterRecordInTx(txSupporter, { accountId: "acc-1", code: "a".repeat(32), facts: null });
        expect(supporterCreates[0]?.select).toEqual({ id: true });

        const grantCreates: any[] = [];
        const grantFinds: any[] = [];
        const txGrant = {
            usageGrant: {
                create: vi.fn(async (args: any) => { grantCreates.push(args); return { id: "g-1" }; }),
                findUnique: vi.fn(async (args: any) => { grantFinds.push(args); return null; }),
            },
            account: { update: vi.fn(async () => ({ seq: 1 })) },
            accountChange: { upsert: vi.fn(async () => ({})) },
        } as any;
        const spyMark = vi.spyOn(accountPlanStateMod, "markAccountChangedForPlanInTx").mockResolvedValue(undefined);
        try {
            await issueUsageResetTokenInTx(txGrant, { accountId: "acc-1", meter: "hosted_ingress_events", amount: 5, now: new Date("2026-12-10T00:00:00Z") });
        } finally {
            spyMark.mockRestore();
        }
        await redeemUsageResetTokenInTx(txGrant, { accountId: "acc-1", env: {}, now: new Date("2026-12-10T00:00:00Z"), grantId: "g-1" });
        expect(grantCreates[0]?.select).toEqual({ id: true });
        expect(grantFinds[0]?.select).toBeDefined();

        let feeInFlight = 0;
        let feePeak = 0;
        const orders: any[] = Array.from({ length: 4 }, (_, i) => ({
            id: `ord-${i}`,
            paid: true,
            status: "paid",
            net_amount: 1000,
            currency: "usd",
            created_at: "2026-12-10T00:00:00Z",
            platform_fee_amount: 50,
            platform_fee_currency: "usd",
            metadata: { reference_id: "c123456789012345678901234" },
            customer: { external_id: "c123456789012345678901234" },
            product: { metadata: { happier_kind: "plan" } },
        }));
        const txRev = {
            $executeRaw: vi.fn(async () => {
                feeInFlight += 1;
                if (feeInFlight > feePeak) feePeak = feeInFlight;
                await delay(15);
                feeInFlight -= 1;
                return orders.length;
            }),
            billingRevenueEntry: {
                findMany: vi.fn(async () => orders.map((o) => ({
                    id: `polar:order:${o.id}`,
                    feeEstimated: true,
                    grossCents: 1000,
                    currency: "usd",
                    recognitionEndsAt: null,
                }))),
                updateMany: vi.fn(async () => ({ count: 1 })),
                createMany: vi.fn(async () => ({ count: 0 })),
            },
        } as any;
        await recordVerifiedPolarOrdersInTx(txRev, orders, "c123456789012345678901234", { HAPPIER_PLANS__CONFIG: "cloud", POLAR_ACCESS_TOKEN: "fixture" });
        expect(feePeak).toBe(1);
        expect(txRev.$executeRaw).toHaveBeenCalledTimes(1);
        expect(txRev.billingRevenueEntry.updateMany).not.toHaveBeenCalled();
    });
});
