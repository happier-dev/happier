import { afterAll, beforeAll, expect, it, vi } from "vitest";

import { db } from "@/storage/db";
import { createDatabaseIntegrationHarness } from "@/testkit/databaseIntegrationHarness";

let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
beforeAll(async () => {
    harness = await createDatabaseIntegrationHarness({ tempDirPrefix: "happier-team-cancellation-sweep-", initAuth: false });
}, 120_000);
afterAll(async () => { await harness?.close(); });

it("retries an archived Team's durable subscription revocation on the next daily sweep", async () => {
    const dayMs = 86_400_000;
    const today = new Date(Math.floor(Date.now() / dayMs) * dayMs);
    const team = await db.team.create({ data: { name: "Archived Team", paidSeats: 3, archivedAt: today } });
    const intent = await db.teamBillingCancellation.create({ data: { teamId: team.id, immediate: true } });
    const subscriptionId = "archived-team-subscription";
    let providerAvailable = false;
    const fetchImpl: typeof fetch = async (input, init) => {
        const url = new URL(String(input));
        if (init?.method === "DELETE" && url.pathname === `/v1/subscriptions/${subscriptionId}`) {
            return new Response(null, { status: providerAvailable ? 204 : 503 });
        }
        if (url.pathname !== "/v1/subscriptions/" || url.searchParams.get("metadata[team_id]") !== team.id) {
            return new Response(null, { status: 404 });
        }
        return Response.json({
            items: [{ id: subscriptionId, product_id: "team-product", status: "active",
                metadata: { team_id: team.id }, product: { metadata: { happier_kind: "team" } } }],
            pagination: { max_page: 1, total_count: 1 },
        });
    };
    const { startBillingReconciliationWorker } = await import("./billingReconciliationWorker");
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(new Date(today.getTime() + 1_000));
    const dependencies = { env: { POLAR_ACCESS_TOKEN: "polar_oat_sweep_fixture" }, fetchImpl };
    let worker = startBillingReconciliationWorker(dependencies);
    try {
        await vi.waitFor(async () => {
            expect(await db.teamBillingCancellation.findUniqueOrThrow({ where: { id: intent.id } })).toMatchObject({
                completedAt: null, lastProviderFailure: "http_503",
            });
        });
        await worker?.stop();
        providerAvailable = true;
        vi.setSystemTime(new Date(today.getTime() + dayMs + 1_000));
        worker = startBillingReconciliationWorker(dependencies);
        await vi.waitFor(async () => {
            expect(await db.teamBillingCancellation.findUniqueOrThrow({ where: { id: intent.id } })).toMatchObject({
                completedAt: expect.any(Date), providerOutcome: "revoked", lastProviderFailure: null,
            });
        });
    } finally {
        await worker?.stop();
        vi.useRealTimers();
    }
});
