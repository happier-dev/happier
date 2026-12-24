import * as inTxMod from "@/storage/inTx";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { db, initDbSqlite } from "@/storage/db";
import { verifyCloudPolarPrices } from "./assertCloudBillingStartup";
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
});
