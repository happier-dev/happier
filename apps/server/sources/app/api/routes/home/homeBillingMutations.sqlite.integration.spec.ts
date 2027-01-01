import {
    ACCOUNT_PLAN_CHANGE_ENTITY_ID, ACCOUNT_PLAN_SWITCH_ESTIMATE_PATH, AccountPlanResponseV1Schema, AccountPlanSwitchEstimateV1Schema,
    BILLING_PLAN_CHANGE_PATH_V1, BillingPlanChangeResultV1Schema, billingPlanChangeSourceV1, type BillingPlanChangeInputV1,
} from '@happier-dev/protocol/plans/accountPlanV1';
import { TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1 } from '@happier-dev/protocol/changes';
import Fastify from "fastify";
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from "fastify-type-provider-zod";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { HAPPIER_CLOUD_PLANS_CONFIG_V1, HAPPIER_CLOUD_YEARLY_PLUS_PRICE_V1 } from "@happier-dev/protocol/plans/happierCloudPlansCatalog";
import { HomeBillingBulkApplyResultV1Schema, HomeBillingBulkPreviewResultV1Schema, HomeBillingPeopleListResultV1Schema, HomeBillingPersonGetResultV1Schema, HomeBillingPlanCancelResultV1Schema, HomeBillingPlanSetResultV1Schema, HomeBillingQueueListResultV1Schema } from "@happier-dev/protocol/home/governance";

import { auth } from "@/app/auth/auth";
import { billingRoutes } from "@/app/billing/registerBillingRoutes";
import { writeProviderPlanCandidatesInTx } from "@/app/billing/providerPlanCandidates";
import { registerAccountPlanRoute } from "@/app/plans/registerAccountPlanRoute";
import { readAccountQuotaSnapshotInTx } from "@/app/plans/planQuotaSnapshot";
import { formatUtcUsagePeriod } from "@/app/plans/hostedUsageBucket";
import { applyUsageGrantsInTx, USAGE_GRANT_BATCH_OWNER_CHUNK_SIZE } from "@/app/plans/usageGrants";
import { db, getDbProviderFromEnv } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createDatabaseIntegrationHarness } from "@/testkit/databaseIntegrationHarness";
import { createDeferred } from "@/testkit/createDeferred";
import { enableAuthentication } from "../../utils/enableAuthentication";
import { homeGovernanceRoutes } from "./homeGovernanceRoutes";

let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;

beforeAll(async () => {
    harness = await createDatabaseIntegrationHarness({ tempDirPrefix: "happier-home-billing-mutations-",
        initAuth: true, initEncrypt: true });
}, 120_000);
afterAll(async () => { if (harness) await harness.close(); });

describe("Home billing mutations", () => {
    it.each(["restoration_refused", "restoration_unreadable", "restored", "product_reply_lost"] as const)(
        "reports an interrupted Polar change through the Home (%s)", async scenario => {
            const prefix = `billing-interrupted-${scenario}`;
            const plusProduct = "897b5f06-d925-45a8-8de7-af2815372d11";
            const proProduct = "897b5f06-d925-45a8-8de7-af2815372d12";
            vi.stubEnv("HAPPIER_PLANS__CONFIG", JSON.stringify({ ...HAPPIER_CLOUD_PLANS_CONFIG_V1,
                plans: HAPPIER_CLOUD_PLANS_CONFIG_V1.plans.map(plan => ({ ...plan,
                    prices: plan.prices.map(price => ({ ...price, polarProductId: plan.id === "plus" ? plusProduct : proProduct })),
                })),
            }));
            vi.stubEnv("POLAR_ACCESS_TOKEN", "test-token");
            const app = Fastify({ logger: false });
            app.setValidatorCompiler(validatorCompiler);
            app.setSerializerCompiler(serializerCompiler);
            const typed = app.withTypeProvider<ZodTypeProvider>();
            enableAuthentication(typed);
            homeGovernanceRoutes(typed);
            try {
                const owner = await db.account.create({ data: { publicKey: `${prefix}-owner`, homeRole: "owner", encryptionMode: "plain" } });
                const target = await db.account.create({ data: { publicKey: `${prefix}-payer`, plan: "plus", planSource: "polar", encryptionMode: "plain" } });
                const token = () => auth.createToken(owner.id, undefined, { signIn: { none: "readiness" },
                    kind: "account", authority: "present_user",
                    authenticationEvidence: [{ kind: "home_method", methodId: "key_challenge" }],
                });
                const firstToken = await token();
                const secondToken = await token();
                const post = (bearer: string, path: string, input: object = {}) => app.inject({
                    method: "POST", url: `/v1/home/billing/${path}`, headers: { authorization: `Bearer ${bearer}` },
                    payload: { accountId: target.id, ...input },
                });
                const sub = {
                    id: "interrupted-sub", status: "active", product_id: plusProduct, recurring_interval: "month",
                    current_period_end: new Date(Date.now() + 86_400_000).toISOString(),
                    cancel_at_period_end: true, metadata: { reference_id: target.id },
                };
                const endsAt = Date.parse(sub.current_period_end);
                await inTx(tx => writeProviderPlanCandidatesInTx(tx, target.id, [{
                    planId: "plus", source: "polar", interval: "month", subscriptionId: sub.id,
                    endsAt: new Date(endsAt), renews: false, voiceBillingBlocked: false,
                }], true));
                const changes: object[] = [];
                let restoreRequested = false;
                vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
                    const path = new URL(String(input)).pathname;
                    if (path === "/v1/subscriptions/") {
                        if (restoreRequested && scenario === "restoration_unreadable") return Response.json({}, { status: 503 });
                        return Response.json({ items: [sub], pagination: { max_page: 1, total_count: 1 } });
                    }
                    if (path === "/v1/orders/") return Response.json({ items: [], pagination: { max_page: 1, total_count: 0 } });
                    if (path === `/v1/subscriptions/${sub.id}` && init?.method === "PATCH") {
                        const body = JSON.parse(String(init.body));
                        changes.push(body);
                        if (body.cancel_at_period_end === false) {
                            sub.cancel_at_period_end = false;
                            return scenario === "product_reply_lost" ? Response.json(sub) : Response.json({}, { status: 504 });
                        }
                        if (body.cancel_at_period_end === true) {
                            restoreRequested = true;
                            if (scenario === "restored") sub.cancel_at_period_end = true;
                            return Response.json({}, { status: 409 });
                        }
                        sub.product_id = proProduct;
                        return Response.json({}, { status: 504 });
                    }
                    throw new Error(`Unexpected Polar call ${path}`);
                });
                const readPayer = async (bearer: string) => {
                    const response = await post(bearer, "people/get");
                    expect(response.statusCode, response.body).toBe(200);
                    return HomeBillingPersonGetResultV1Schema.parse(response.json());
                };
                expect((await readPayer(firstToken)).providerPlans).toMatchObject([{ planId: "plus", renews: false, endsAt }]);
                const change = await post(firstToken, "plan/set", { planId: "pro", effectiveAt: "now",
                    reviewedSource: { subscriptionId: sub.id, planId: "plus", interval: "month", endsAt, renews: false },
                });
                const restored = scenario === "restored";
                expect.soft(change.statusCode, change.body).toBe(restored ? 503 : 409);
                expect.soft(change.json()).toEqual({ error: restored ? "home_billing_provider_unavailable" : "plan_change_unconfirmed" });
                const person = await readPayer(secondToken);
                if (scenario === "restoration_unreadable") {
                    expect.soft(person).toMatchObject({ providerFactsVerified: false, providerPlans: [], polarSubscriptionId: sub.id });
                } else {
                    expect.soft(person.providerFactsVerified).toBe(true);
                    expect.soft(person.providerPlans).toMatchObject([{
                        planId: scenario === "product_reply_lost" ? "pro" : "plus", renews: !restored,
                    }]);
                }
                expect.soft(changes).toEqual([{ cancel_at_period_end: false }, scenario === "product_reply_lost"
                    ? { product_id: proProduct, proration_behavior: "invoice" } : { cancel_at_period_end: true }]);
                expect(await db.homeAdministrationEvent.count({ where: { actorAccountId: owner.id } })).toBe(0);
            } finally {
                vi.unstubAllGlobals();
                vi.unstubAllEnvs();
                await app.close();
                await db.account.deleteMany({ where: { publicKey: { startsWith: prefix } } });
            }
        },
    );

    it("uses the same eligible Free Accounts in People and bulk quota grants", async () => {
        const app = Fastify({ logger: false });
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        const typed = app.withTypeProvider<ZodTypeProvider>();
        enableAuthentication(typed);
        homeGovernanceRoutes(typed);
        vi.stubEnv("HAPPIER_PLANS__CONFIG", "cloud");
        const batchId = "billing-free-filter-grant";
        try {
            const owner = await db.account.create({ data: {
                id: "billing-free-filter-owner", publicKey: "billing-free-filter-owner", homeRole: "owner", plan: "pro", encryptionMode: "plain",
            } });
            const base = await db.account.create({ data: { publicKey: "billing-free-filter-base", encryptionMode: "plain" } });
            const expired = await db.account.create({ data: {
                publicKey: "billing-free-filter-expired", encryptionMode: "plain",
                plan: "plus", planSource: "manual", planEndsAt: new Date(0),
            } });
            const retired = await db.account.create({ data: {
                publicKey: "billing-free-filter-retired", encryptionMode: "plain", plan: "retired_plan",
            } });
            const token = await auth.createToken(owner.id, undefined, { signIn: { none: "readiness" },
                kind: "account", authority: "present_user",
                authenticationEvidence: [{ kind: "home_method", methodId: "key_challenge" }],
            });
            const post = (path: string, payload: object) => app.inject({
                method: "POST", url: `/v1/home/billing/${path}`, headers: { authorization: `Bearer ${token}` }, payload,
            });
            const eligibleIds = [base.id, expired.id].sort();
            const filter = { planId: "free" };
            const grant = { meter: "voice_seconds", amount: 90 };
            const people = await post("people/list", { filter });
            const preview = await post("bulk/preview", { filter, grant });
            const apply = await post("bulk/apply", { filter, grant, batchId });
            const queue = await post("queue/list", { issue: "quota_unavailable" });
            expect.soft(people.statusCode, people.body).toBe(200);
            expect.soft(HomeBillingPeopleListResultV1Schema.parse(people.json()).items.map(item => item.accountId))
                .toEqual(eligibleIds);
            expect.soft(preview.statusCode, preview.body).toBe(200);
            expect.soft(HomeBillingBulkPreviewResultV1Schema.parse(preview.json())).toEqual({ matchCount: 2 });
            expect.soft(apply.statusCode, apply.body).toBe(200);
            if (apply.statusCode === 200) {
                expect(HomeBillingBulkApplyResultV1Schema.parse(apply.json())).toEqual({ batchId, affectedCount: 2 });
            }
            expect.soft(await db.usageGrant.findMany({ where: { batchId }, select: { ownerId: true }, orderBy: { ownerId: "asc" } }))
                .toEqual(eligibleIds.map(ownerId => ({ ownerId })));
            expect(queue.statusCode, queue.body).toBe(200);
            expect(HomeBillingQueueListResultV1Schema.parse(queue.json()).items)
                .toEqual([expect.objectContaining({ accountId: retired.id, issueReasons: ["quota_unavailable"] })]);
        } finally {
            vi.unstubAllEnvs();
            await app.close();
            await db.usageGrant.deleteMany({ where: { batchId } });
            await db.usageGrantBatch.deleteMany({ where: { id: batchId } });
            await db.homeAdministrationEvent.deleteMany({ where: { actorAccountId: "billing-free-filter-owner" } });
            await db.account.deleteMany({ where: { publicKey: { startsWith: "billing-free-filter-" } } });
        }
    });

    it("refuses a bulk reset before granting a page when a later Account has a retired plan", async () => {
        const app = Fastify({ logger: false });
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        const typed = app.withTypeProvider<ZodTypeProvider>();
        enableAuthentication(typed);
        homeGovernanceRoutes(typed);
        vi.stubEnv("HAPPIER_PLANS__CONFIG", "cloud");
        const batchId = "billing-retired-reset";
        const ownerId = "billing-retired-reset-owner";
        try {
            await db.account.create({ data: {
                id: ownerId, publicKey: ownerId, homeRole: "owner", encryptionMode: "plain",
            } });
            await db.account.createMany({ data: Array.from({ length: USAGE_GRANT_BATCH_OWNER_CHUNK_SIZE }, (_, index) => {
                const id = `billing-retired-reset-a-${String(index).padStart(3, "0")}`;
                return { id, publicKey: id, plan: "plus", encryptionMode: "plain" };
            }) });
            await db.account.create({ data: {
                id: "billing-retired-reset-z", publicKey: "billing-retired-reset-z",
                plan: "retired_plan", encryptionMode: "plain",
            } });
            const token = await auth.createToken(ownerId, undefined, { signIn: { none: "readiness" },
                kind: "account", authority: "present_user",
                authenticationEvidence: [{ kind: "home_method", methodId: "key_challenge" }],
            });
            const payload = { filter: {}, grant: { meter: "voice_seconds", amount: 90 } };
            const post = (action: "apply" | "preview", body: object) => app.inject({
                method: "POST", url: `/v1/home/billing/bulk/${action}`,
                headers: { authorization: `Bearer ${token}` }, payload: body,
            });

            const apply = await post("apply", { ...payload, batchId });
            const preview = await post("preview", payload);

            expect.soft(apply.statusCode, apply.body).toBe(409);
            expect.soft(apply.json()).toEqual({ error: "home_billing_quota_unavailable" });
            expect.soft(preview.statusCode, preview.body).toBe(409);
            expect.soft(preview.json()).toEqual({ error: "home_billing_quota_unavailable" });
            expect.soft(await db.usageGrant.count({ where: { batchId } })).toBe(0);
            expect(await db.usageGrantBatch.count({ where: { id: batchId } })).toBe(0);
        } finally {
            vi.unstubAllEnvs();
            await app.close();
            await db.usageGrant.deleteMany({ where: { batchId } });
            await db.usageGrantBatch.deleteMany({ where: { id: batchId } });
            await db.homeAdministrationEvent.deleteMany({ where: { actorAccountId: ownerId } });
            await db.account.deleteMany({ where: { publicKey: { startsWith: "billing-retired-reset-" } } });
        }
    });

    it("allocates a bulk Voice reset to a Team member's Account quota", async () => {
        const saved = process.env.HAPPIER_PLANS__CONFIG;
        process.env.HAPPIER_PLANS__CONFIG = JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1);
        const app = Fastify({ logger: false });
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        const typed = app.withTypeProvider<ZodTypeProvider>();
        enableAuthentication(typed);
        homeGovernanceRoutes(typed);
        try {
            const owner = await db.account.create({ data: {
                publicKey: "billing-bulk-voice-owner", homeRole: "owner", encryptionMode: "plain",
            } });
            const member = await db.account.create({ data: {
                publicKey: "billing-bulk-voice-member", plan: "plus", planSource: "manual",
                encryptionMode: "plain",
            } });
            const team = await db.team.create({ data: { name: "Billing Voice Team", paidSeats: 1 } });
            await db.teamMembership.create({ data: {
                teamId: team.id, accountId: member.id, role: "member", status: "active",
            } });
            const token = await auth.createToken(owner.id, undefined, { signIn: { none: "readiness" },
                kind: "account", authority: "present_user",
                authenticationEvidence: [{ kind: "home_method", methodId: "key_challenge" }],
            });
            const before = await inTx((tx) => readAccountQuotaSnapshotInTx(tx, {
                accountId: member.id, env: process.env,
            }));
            const batchId = "billing-bulk-voice-account-owner";
            const apply = () => app.inject({ method: "POST", url: "/v1/home/billing/bulk/apply",
                headers: { authorization: `Bearer ${token}` },
                payload: { batchId, filter: {}, grant: { meter: "voice_seconds", amount: 90 } },
            });
            const response = await apply();
            expect(response.statusCode, response.body).toBe(200);
            const replay = await apply();
            expect(replay.statusCode, replay.body).toBe(200);
            expect(replay.json()).toEqual(response.json());
            expect(await db.usageGrant.count({ where: { batchId, ownerKind: "account",
                ownerId: member.id, meter: "voice_seconds" } })).toBe(1);
            expect(await db.usageGrant.count({ where: { batchId, ownerKind: "team", ownerId: team.id } })).toBe(0);
            const after = await inTx((tx) => readAccountQuotaSnapshotInTx(tx, {
                accountId: member.id, env: process.env,
            }));
            const granted = (snapshot: typeof before) => snapshot?.meters.find((meter) => meter.metric === "voice_seconds")?.granted ?? 0;
            expect(granted(after)).toBe(granted(before) + 90);
        } finally {
            await app.close();
            if (saved === undefined) delete process.env.HAPPIER_PLANS__CONFIG;
            else process.env.HAPPIER_PLANS__CONFIG = saved;
        }
    });

    it("matches Team effective plans and grants Voice to each member while pooling bucket resets", async () => {
        const saved = process.env.HAPPIER_PLANS__CONFIG;
        process.env.HAPPIER_PLANS__CONFIG = JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1);
        const app = Fastify({ logger: false });
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        const typed = app.withTypeProvider<ZodTypeProvider>();
        enableAuthentication(typed);
        homeGovernanceRoutes(typed);
        try {
            const owner = await db.account.create({ data: {
                publicKey: "billing-bulk-team-owner", homeRole: "owner", encryptionMode: "plain",
            } });
            const memberIds = Array.from({ length: 77 }, (_, index) => `billing-bulk-effective-${String(index).padStart(3, "0")}`);
            await db.account.createMany({ data: memberIds.map((id) => ({
                id, publicKey: id, plan: "plus", planSource: "manual", encryptionMode: "plain",
            })) });
            const team = await db.team.create({ data: { name: "Billing bulk effective Team", paidSeats: 77 } });
            await db.teamMembership.createMany({ data: memberIds.map((accountId) => ({
                teamId: team.id, accountId, role: "member", status: "active",
            })) });
            const token = await auth.createToken(owner.id, undefined, { signIn: { none: "readiness" },
                kind: "account", authority: "present_user",
                authenticationEvidence: [{ kind: "home_method", methodId: "key_challenge" }],
            });
            const post = (action: "preview" | "apply", meter: string, batchId?: string) => app.inject({
                method: "POST", url: `/v1/home/billing/bulk/${action}`,
                headers: { authorization: `Bearer ${token}` },
                payload: { filter: { planId: "pro", source: "team" }, grant: { meter, amount: 90 },
                    ...(batchId ? { batchId } : {}) },
            });
            const before = await inTx((tx) => readAccountQuotaSnapshotInTx(tx, {
                accountId: memberIds[0]!, env: process.env,
            }));
            const preview = await post("preview", "voice_seconds");
            expect(preview.statusCode).toBe(200);
            expect(preview.json().matchCount).toBeGreaterThanOrEqual(memberIds.length);
            const voiceBatchId = "billing-bulk-team-voice";
            const voice = await post("apply", "voice_seconds", voiceBatchId);
            expect(voice.statusCode).toBe(200);
            const voiceOwners = new Set((await db.usageGrant.findMany({ where: { batchId: voiceBatchId,
                ownerKind: "account", meter: "voice_seconds" }, select: { ownerId: true } })).map((grant) => grant.ownerId));
            for (const accountId of memberIds) expect(voiceOwners.has(accountId)).toBe(true);
            expect(await db.usageGrant.count({ where: { batchId: voiceBatchId, ownerKind: "team" } })).toBe(0);
            const after = await inTx((tx) => readAccountQuotaSnapshotInTx(tx, {
                accountId: memberIds[0]!, env: process.env,
            }));
            const voiceMeter = (snapshot: typeof before) => snapshot?.meters.find((meter) => meter.metric === "voice_seconds");
            expect(voiceMeter(after)?.granted).toBe((voiceMeter(before)?.granted ?? 0) + 90);

            const readMemberChange = (entityId: string) => db.accountChange.findFirst({
                where: { accountId: memberIds[0], kind: 'account', entityId }, select: { cursor: true },
            });
            const previousPlanChange = await readMemberChange(ACCOUNT_PLAN_CHANGE_ENTITY_ID);
            const bucketBatchId = "billing-bulk-team-bucket";
            const bucket = await post("apply", "hosted_ingress_events", bucketBatchId);
            expect(bucket.statusCode).toBe(200);
            expect(await db.usageGrant.count({ where: { batchId: bucketBatchId,
                ownerKind: "team", ownerId: team.id, meter: "hosted_ingress_events" } })).toBe(1);
            const planChange = await readMemberChange(ACCOUNT_PLAN_CHANGE_ENTITY_ID);
            const teamChange = await readMemberChange(TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1);
            expect(planChange?.cursor).toBeGreaterThan(previousPlanChange?.cursor ?? 0);
            expect(teamChange).not.toBeNull();
            expect((await post("apply", "hosted_ingress_events", bucketBatchId)).json()).toEqual(bucket.json());
            expect(await readMemberChange(ACCOUNT_PLAN_CHANGE_ENTITY_ID)).toEqual(planChange);
            expect(await readMemberChange(TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1)).toEqual(teamChange);
        } finally {
            await app.close();
            if (saved === undefined) delete process.env.HAPPIER_PLANS__CONFIG;
            else process.env.HAPPIER_PLANS__CONFIG = saved;
        }
    });

    it.each(["no-order", "team-covered", "already-refunded", "outage"] as const)("shows refund retry only for a recoverable refusal after cancellation: %s", async (scenario) => {
        const seated = scenario === "team-covered";
        const savedConfig = process.env.HAPPIER_PLANS__CONFIG;
        const savedToken = process.env.POLAR_ACCESS_TOKEN;
        const planId = seated ? "pro" : "plus";
        const productId = "897b5f06-d925-45a8-8de7-af2815372d11";
        process.env.HAPPIER_PLANS__CONFIG = JSON.stringify({ ...HAPPIER_CLOUD_PLANS_CONFIG_V1,
            plans: HAPPIER_CLOUD_PLANS_CONFIG_V1.plans.map((plan) => ({ ...plan,
                prices: plan.prices.map((price) => ({ ...price, ...(plan.id === planId && { polarProductId: productId }) })),
            })),
        });
        process.env.POLAR_ACCESS_TOKEN = "test-token";
        const endsAt = new Date(Date.now() + 86_400_000);
        const target = await db.account.create({ data: { publicKey: `billing-refund-no-order-target-${scenario}`, encryptionMode: "plain",
            plan: planId, planSource: "polar", planEndsAt: endsAt, planRenews: true } });
        await inTx(tx => writeProviderPlanCandidatesInTx(tx, target.id, [{ planId, source: "polar",
            endsAt, renews: true, voiceBillingBlocked: false,
        }], true));
        if (seated) {
            const team = await db.team.create({ data: { name: "Team covering cancelled payer", paidSeats: 2 } });
            await db.teamMembership.create({ data: { teamId: team.id, accountId: target.id, role: "member", status: "active" } });
        }
        let cancelled = false;
        const alreadyRefunded = scenario === "already-refunded";
        const order = { id: "last-order", status: "paid", paid: true, net_amount: alreadyRefunded ? 699 : 0,
            currency: "usd", subscription_id: "polar-no-order", customer: { external_id: target.id },
            metadata: { reference_id: target.id }, created_at: "2026-12-01T00:00:00Z",
        };
        const calls: string[] = [];
        const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
            const path = new URL(String(input)).pathname;
            calls.push(`${init?.method ?? "GET"} ${path}`);
            if (path === "/v1/subscriptions/") return Response.json({ items: cancelled ? [] : [{ id: "polar-no-order", status: "active",
                product_id: productId, recurring_interval: "month", product: { metadata: { happier_kind: planId } },
                metadata: { reference_id: target.id },
            }], pagination: { max_page: 1, total_count: 1 } });
            if (path === "/v1/subscriptions/polar-no-order" && init?.method === "DELETE") {
                cancelled = true;
                return new Response(null, { status: 204 });
            }
            if (path === "/v1/orders/") {
                if (scenario === "outage") return new Response(null, { status: 503 });
                return Response.json({ items: [order], pagination: { max_page: 1, total_count: 1 } });
            }
            if (alreadyRefunded && path === "/v1/orders/last-order") {
                return Response.json({ ...order, status: "refunded", refunded_amount: 699 });
            }
            if (alreadyRefunded && path === "/v1/refunds/" && (init?.method ?? "GET") === "GET") {
                return Response.json({ items: [], pagination: { max_page: 1, total_count: 0 } });
            }
            throw new Error(`unexpected Polar call: ${path}`);
        });
        const originalFetch = globalThis.fetch;
        globalThis.fetch = fetchImpl;
        const app = Fastify({ logger: false });
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        const typed = app.withTypeProvider<ZodTypeProvider>();
        enableAuthentication(typed);
        homeGovernanceRoutes(typed);
        try {
            const owner = await db.account.create({ data: { publicKey: `billing-refund-no-order-owner-${scenario}`, homeRole: "owner", encryptionMode: "plain" } });
            const token = await auth.createToken(owner.id, undefined, { signIn: { none: "readiness" },
                kind: "account", authority: "present_user",
                authenticationEvidence: [{ kind: "home_method", methodId: "key_challenge" }],
            });
            const readPerson = () => app.inject({ method: "POST", url: "/v1/home/billing/people/get",
                headers: { authorization: `Bearer ${token}` }, payload: { accountId: target.id },
            });
            const before = seated ? await readPerson() : null;
            const response = await app.inject({ method: "POST", url: "/v1/home/billing/plan/cancel",
                headers: { authorization: `Bearer ${token}` },
                payload: { accountId: target.id, subscriptionId: "polar-no-order", refundLastOrder: true },
            });
            expect(response.statusCode).toBe(200);
            expect(response.json()).toMatchObject({ kind: "polar", subscriptionId: "polar-no-order",
                refund: { status: "refused", reason: scenario === "outage"
                    ? "provider_unavailable" : alreadyRefunded ? "already_refunded" : "no_verified_order" },
            });
            expect(calls).toContain("DELETE /v1/subscriptions/polar-no-order");
            expect(calls.some((call) => call.startsWith("POST /v1/refunds"))).toBe(false);
            const after = await readPerson();
            expect(after.statusCode, after.body).toBe(200);
            const person = HomeBillingPersonGetResultV1Schema.parse(after.json());
            expect(person.polarRefundRetrySubscriptionId).toBe(scenario === "outage" ? "polar-no-order" : undefined);
            if (scenario === "no-order") {
                // Older cancellations recorded the refusal without a reason.
                await db.homeAdministrationEvent.updateMany({
                    where: { action: "billing.plan.cancel", targetKind: "account", targetId: target.id },
                    data: { summary: { revoked: 0, subscriptionId: "polar-no-order", timing: "now", refundStatus: "refused" } },
                });
                const legacy = await readPerson();
                expect(legacy.statusCode, legacy.body).toBe(200);
                expect(HomeBillingPersonGetResultV1Schema.parse(legacy.json()).polarRefundRetrySubscriptionId).toBe("polar-no-order");
            }
            if (before) {
                expect(before.statusCode, before.body).toBe(200);
                expect(person.effective).toMatchObject({ planId: "pro", source: "team" });
                expect(before.json()).toMatchObject({
                    effective: { planId: "pro", source: "polar" },
                    polarCancellationPlans: { now: after.json().effective.planId, periodEnd: "pro" },
                });
            }
        } finally {
            globalThis.fetch = originalFetch;
            await app.close();
            if (savedConfig === undefined) delete process.env.HAPPIER_PLANS__CONFIG;
            else process.env.HAPPIER_PLANS__CONFIG = savedConfig;
            if (savedToken === undefined) delete process.env.POLAR_ACCESS_TOKEN;
            else process.env.POLAR_ACCESS_TOKEN = savedToken;
        }
    });

    it.each(["plus", "pro"] as const)("previews the plan left after cancelling one of two Polar subscriptions (%s listed first)", async (first) => {
        const products = {
            plus: "897b5f06-d925-45a8-8de7-af2815372d11",
            pro: "897b5f06-d925-45a8-8de7-af2815372d12",
        };
        vi.stubEnv("HAPPIER_PLANS__CONFIG", JSON.stringify({ ...HAPPIER_CLOUD_PLANS_CONFIG_V1,
            plans: HAPPIER_CLOUD_PLANS_CONFIG_V1.plans.map(plan => ({ ...plan,
                prices: plan.prices.map(price => ({ ...price,
                    ...(price.interval === "month" && (plan.id === "plus" || plan.id === "pro")
                        ? { polarProductId: products[plan.id] } : {}),
                })),
            })),
        }));
        vi.stubEnv("POLAR_ACCESS_TOKEN", "fixture-token");
        vi.stubEnv("POLAR_SERVER", "sandbox");
        vi.stubEnv("REVENUECAT_SECRET_KEY", "");
        const app = Fastify({ logger: false });
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        const typed = app.withTypeProvider<ZodTypeProvider>();
        enableAuthentication(typed);
        homeGovernanceRoutes(typed);
        try {
            const owner = await db.account.create({ data: {
                publicKey: `billing-cancel-preview-owner-${first}`, homeRole: "owner", encryptionMode: "plain",
            } });
            const target = await db.account.create({ data: {
                publicKey: `billing-cancel-preview-target-${first}`, encryptionMode: "plain",
            } });
            const token = await auth.createToken(owner.id, undefined, { signIn: { none: "readiness" },
                kind: "account", authority: "present_user",
                authenticationEvidence: [{ kind: "home_method", methodId: "key_challenge" }],
            });
            const post = (url: string, payload: object = {}) => app.inject({ method: "POST", url,
                headers: { authorization: `Bearer ${token}` }, payload: { accountId: target.id, ...payload },
            });
            const plans = [first, first === "plus" ? "pro" : "plus"] as const;
            let subscriptions = plans.map(planId => ({
                id: `preview-${planId}`, status: "active", product_id: products[planId],
                recurring_interval: "month", recurring_interval_count: 1,
                current_period_end: new Date(Date.now() + (planId === "pro" ? 1 : 7) * 86_400_000).toISOString(),
                metadata: { reference_id: target.id },
            }));
            vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
                const path = new URL(input instanceof Request ? input.url : input).pathname;
                if (path === "/v1/subscriptions/" || path === "/v1/orders/") {
                    const items = path === "/v1/subscriptions/" ? subscriptions : [];
                    return Response.json({ items, pagination: { max_page: 1, total_count: items.length } });
                }
                if (init?.method === "DELETE" && subscriptions.some(({ id }) => path === `/v1/subscriptions/${id}`)) {
                    subscriptions = subscriptions.filter(({ id }) => path !== `/v1/subscriptions/${id}`);
                    return new Response(null, { status: 204 });
                }
                throw new Error(`Unexpected Polar request: ${init?.method ?? "GET"} ${path}`);
            });

            const resynced = await post("/v1/home/billing/resync");
            expect(resynced.statusCode, resynced.body).toBe(200);
            const before = await post("/v1/home/billing/people/get");
            expect(before.statusCode, before.body).toBe(200);
            expect(before.json()).toMatchObject({
                effective: { planId: "pro", source: "polar" },
                polarSubscriptionId: "preview-pro",
            });

            const cancelled = await post("/v1/home/billing/plan/cancel", {
                target: "polar", timing: "now", subscriptionId: before.json().polarSubscriptionId,
            });
            expect(cancelled.statusCode, cancelled.body).toBe(200);
            expect(cancelled.json()).toMatchObject({ kind: "polar", subscriptionId: "preview-pro", providerRecoveryNeeded: false });
            expect(subscriptions.map(({ id }) => id)).toEqual(["preview-plus"]);
            const after = await post("/v1/home/billing/people/get");
            expect(after.statusCode, after.body).toBe(200);
            expect(after.json().effective).toMatchObject({ planId: "plus", source: "polar" });
            expect(before.json().polarCancellationPlans?.now, "preview must match the effective plan after cancellation")
                .toBe(after.json().effective.planId);
            expect(before.json().polarCancellationPlans?.periodEnd).toBe("plus");
        } finally {
            await app.close();
            vi.unstubAllGlobals();
            vi.unstubAllEnvs();
        }
    });

    it("does not grant over a store payer before underlying provider facts are verified", async () => {
        const saved = process.env.HAPPIER_PLANS__CONFIG;
        process.env.HAPPIER_PLANS__CONFIG = JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1);
        const app = Fastify({ logger: false });
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        const typed = app.withTypeProvider<ZodTypeProvider>();
        enableAuthentication(typed);
        homeGovernanceRoutes(typed);
        try {
            const owner = await db.account.create({ data: { publicKey: "billing-store-owner", homeRole: "owner", encryptionMode: "plain" } });
            const target = await db.account.create({ data: { publicKey: "billing-store-target", encryptionMode: "plain",
                plan: "plus", planSource: "app_store", planEndsAt: new Date(Date.now() + 86_400_000) } });
            const token = await auth.createToken(owner.id, undefined, { signIn: { none: "readiness" },
                kind: "account", authority: "present_user",
                authenticationEvidence: [{ kind: "home_method", methodId: "key_challenge" }],
            });
            const detail = await app.inject({ method: "POST", url: "/v1/home/billing/people/get",
                headers: { authorization: `Bearer ${token}` },
                payload: { accountId: target.id },
            });
            expect(detail.statusCode, detail.body).toBe(200);
            expect(detail.json()).toMatchObject({
                effective: { planId: "plus", source: "app_store" },
                providerFactsVerified: false,
                providerPlans: [],
            });
            const grant = () => app.inject({ method: "POST", url: "/v1/home/billing/plan/set",
                headers: { authorization: `Bearer ${token}` },
                payload: { accountId: target.id, planId: "plus" },
            });
            const response = await grant();
            expect(response.statusCode).toBe(503);
            expect(response.json()).toEqual({ error: "home_billing_provider_unavailable" });
            expect(await db.planGrant.count({ where: { accountId: target.id } })).toBe(0);
            await db.account.update({ where: { id: target.id }, data: { plan: "pro", planSource: "manual" } });
            await inTx((tx) => writeProviderPlanCandidatesInTx(tx, target.id, [{
                planId: "plus", source: "app_store", endsAt: new Date(Date.now() + 86_400_000),
                renews: true, voiceBillingBlocked: false,
            }], false));
            const underlyingPayer = await grant();
            expect(underlyingPayer.statusCode, underlyingPayer.body).toBe(503);
            expect(underlyingPayer.json()).toEqual({ error: "home_billing_provider_unavailable" });
            expect(await db.planGrant.count({ where: { accountId: target.id } })).toBe(0);
            await inTx((tx) => writeProviderPlanCandidatesInTx(tx, target.id, [{
                planId: "plus", source: "app_store", endsAt: new Date(Date.now() + 86_400_000),
                renews: true, voiceBillingBlocked: false,
            }], true));
            const raised = await app.inject({ method: "POST", url: "/v1/home/billing/plan/set",
                headers: { authorization: `Bearer ${token}` },
                payload: { accountId: target.id, planId: "pro" },
            });
            expect(raised.statusCode).toBe(200);
            expect(raised.json().kind).toBe("grant");
            expect(await db.planGrant.count({ where: { accountId: target.id, revokedAt: null } })).toBe(1);
        } finally {
            await app.close();
            if (saved === undefined) delete process.env.HAPPIER_PLANS__CONFIG;
            else process.env.HAPPIER_PLANS__CONFIG = saved;
        }
    });

    it.each(["lost-schedule-readback", "lost-revoke", "lost-revoke-after-schedule", "lost-revoke-after-schedule-readback", "lost-revoke-with-replacement", "revoke-not-applied", "natural-end", "lost-revoke-readback", "lost-revoke-other-account-readback", "lost-revoke-other-product-readback", "revoke-not-applied-readback", "natural-end-readback", "replaced-before-cancel", "two-live", "validation", "bought-again", "token-rejected", "missing-right", "refunds-blocked", "failed", "canceled", "unnamed-403", "timeout", "server-error", "unreadable", "unproven-422"])(
        "reconciles Home cancellation and refund outcomes: %s", async (failure) => {
        const productId = "897b5f06-d925-45a8-8de7-af2815372d11";
        vi.stubEnv("HAPPIER_PLANS__CONFIG", JSON.stringify({ ...HAPPIER_CLOUD_PLANS_CONFIG_V1,
            plans: HAPPIER_CLOUD_PLANS_CONFIG_V1.plans.map(plan => ({ ...plan,
                prices: plan.prices.map(price => ({ ...price, ...(plan.id === "plus" && { polarProductId: productId }) })),
            })),
        }));
        vi.stubEnv("POLAR_ACCESS_TOKEN", "test-token");
        const target = await db.account.create({ data: {
            publicKey: `billing-refund-retry-target-${failure}`, encryptionMode: "plain", plan: "plus", planSource: "polar",
        } });
        const owner = await db.account.create({ data: {
            publicKey: `billing-refund-retry-owner-${failure}`, encryptionMode: "plain", homeRole: "owner",
        } });
        const token = await auth.createToken(owner.id, undefined, { signIn: { none: "readiness" },
            kind: "account", authority: "present_user",
            authenticationEvidence: [{ kind: "home_method", methodId: "key_challenge" }],
        });
        const scheduleReplyLost = failure === "lost-schedule-readback";
        const readbackUnavailable = failure.endsWith("-readback");
        const revokeReplyLost = failure.startsWith("lost-revoke");
        const scheduledFirst = failure.startsWith("lost-revoke-after-schedule");
        const revokeNotApplied = failure.startsWith("revoke-not-applied");
        const naturalEnd = failure.startsWith("natural-end");
        const subscription = { product_id: productId, id: "original-subscription", status: "active", customer_id: "existing-customer",
            recurring_interval: "month", product: { metadata: { happier_kind: "plus" } }, metadata: { reference_id: target.id } };
        const order = { id: `refund-retry-order-${failure}`, status: "paid", paid: true, net_amount: 1200,
            refundable_amount: 1200, refundable_tax_amount: 200, currency: failure === "validation" ? "eur" : "usd",
            created_at: "2026-12-01T00:00:00Z", subscription_id: subscription.id,
            metadata: subscription.metadata, customer_id: subscription.customer_id };
        const replacement = { ...subscription, id: "replacement-subscription" };
        const replacementOrder = { ...order, id: "replacement-order", subscription_id: replacement.id, created_at: "2026-12-02T00:00:00Z" };
        const list = (items: unknown[]) => Response.json({ items, pagination: { max_page: 1, total_count: items.length } });
        const cancelled: string[] = [];
        const refunds: string[] = [];
        let scheduleRequests = 0;
        let revokeRequests = 0;
        let providerRefunded = 0;
        const bothRetriesReading = createDeferred<void>();
        const allowDuplicate = createDeferred<void>();
        let overlapRetries = false;
        let retryReads = 0;
        let boughtAgain = false;
        let originalScheduled = naturalEnd;
        let replacementScheduled = false;
        let replacementRevokedAt: string | null = null;
        let failNextSubscriptionRead = false;
        let subscriptionReadOverride: (() => Response) | undefined;
        let endedElsewhere = false;
        let endedAt: string | null = null;
        let canceledAt: string | null = naturalEnd ? "2026-12-01T00:00:00Z" : null;
        vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
            const path = new URL(String(input)).pathname;
            if (path === "/v1/subscriptions/") {
                if (failNextSubscriptionRead) return new Response(null, { status: 503 });
                if (subscriptionReadOverride) return subscriptionReadOverride();
                return list([
                    { ...subscription, status: cancelled.length || endedElsewhere ? "canceled" : "active",
                        cancel_at_period_end: originalScheduled, ended_at: endedAt, canceled_at: canceledAt,
                        ...(cancelled.length > 0 && failure === "lost-revoke-other-account-readback"
                            && { metadata: { reference_id: owner.id } }),
                        ...(cancelled.length > 0 && failure === "lost-revoke-other-product-readback"
                            && { product_id: "other-product" }),
                    },
                    ...(boughtAgain ? [{ ...replacement, cancel_at_period_end: replacementScheduled,
                        ...(replacementRevokedAt && { status: "canceled", ended_at: replacementRevokedAt, canceled_at: replacementRevokedAt }),
                    }] : []),
                ]);
            }
            if (path === `/v1/subscriptions/${subscription.id}` && init?.method === "PATCH") {
                expect(JSON.parse(String(init.body))).toEqual({ cancel_at_period_end: true });
                originalScheduled = true;
                canceledAt = "2026-12-01T00:00:00Z";
                scheduleRequests++;
                if (scheduleReplyLost) {
                    failNextSubscriptionRead = true;
                    throw new DOMException("Timed out", "TimeoutError");
                }
                return Response.json({ ...subscription, cancel_at_period_end: true, canceled_at: canceledAt });
            }
            if (path === `/v1/subscriptions/${replacement.id}` && init?.method === "PATCH") {
                expect(JSON.parse(String(init.body))).toEqual({ cancel_at_period_end: true });
                replacementScheduled = true;
                return Response.json({ ...replacement, cancel_at_period_end: true });
            }
            if (path.startsWith("/v1/subscriptions/") && init?.method === "DELETE") {
                const firstRevoke = ++revokeRequests === 1;
                if (path === `/v1/subscriptions/${replacement.id}`) {
                    failNextSubscriptionRead = true;
                    throw new DOMException("Timed out", "TimeoutError");
                }
                failNextSubscriptionRead = readbackUnavailable && firstRevoke;
                if (revokeNotApplied && firstRevoke) throw new DOMException("Timed out", "TimeoutError");
                if (naturalEnd) {
                    if (!readbackUnavailable) {
                        endedElsewhere = true;
                        endedAt = "2026-12-31T00:00:00Z";
                    }
                    throw new DOMException("Timed out", "TimeoutError");
                }
                cancelled.push(path.split("/").at(-1)!);
                canceledAt = endedAt = new Date().toISOString();
                if (revokeReplyLost) {
                    boughtAgain = failure === "lost-revoke-with-replacement" || readbackUnavailable;
                    throw new DOMException("Timed out", "TimeoutError");
                }
                return new Response(null, { status: 204 });
            }
            if (path === "/v1/orders/") return list(boughtAgain ? [replacementOrder, order] : [order]);
            if (path === `/v1/orders/${order.id}`) return Response.json(order);
            if (path === `/v1/orders/${replacementOrder.id}`) return Response.json(replacementOrder);
            if (path === "/v1/refunds/" && init?.method !== "POST") {
                if (overlapRetries) {
                    if (++retryReads === 1) {
                        await bothRetriesReading.promise;
                    } else {
                        bothRetriesReading.resolve();
                        await allowDuplicate.promise;
                    }
                }
                return list([]);
            }
            if (path === "/v1/refunds/") {
                const { order_id } = JSON.parse(String(init?.body));
                refunds.push(order_id);
                if (refunds.length === 1 && !revokeReplyLost && !readbackUnavailable) {
                    if (failure === "validation" || failure === "bought-again") {
                        return Response.json({ detail: [{ loc: ["body", "amount"], msg: "Invalid amount", type: "value_error" }] }, { status: 422 });
                    }
                    if (failure === "token-rejected") return Response.json({ error: "Unauthorized", detail: "Not authenticated" }, { status: 401 });
                    if (failure === "missing-right") return Response.json({ error: "insufficient_scope" }, { status: 403 });
                    if (failure === "refunds-blocked") return Response.json({ error: "RefundsBlocked", detail: "Refunds are blocked" }, { status: 403 });
                    if (failure === "unnamed-403") return new Response("forbidden", { status: 403 });
                    if (failure === "failed" || failure === "canceled") {
                        return Response.json({ id: "refund-terminal", order_id, status: failure,
                            amount: 1200, tax_amount: 200, currency: "usd", created_at: order.created_at }, { status: 201 });
                    }
                    if (failure === "unproven-422") return new Response("unreadable error", { status: 422 });
                    // The payment was returned even though the provider's reads have yet to show it.
                    providerRefunded++;
                    if (failure === "timeout") throw new DOMException("Timed out", "TimeoutError");
                    if (failure === "server-error") return new Response(null, { status: 503 });
                    return new Response("unreadable", { status: 201 });
                }
                providerRefunded++;
                return Response.json({ id: `refund-retry-success-${order_id}`, order_id, status: "succeeded",
                    amount: 1200, tax_amount: 200, currency: order.currency, created_at: order.created_at }, { status: 201 });
            }
            throw new Error(`unexpected Polar call: ${path}`);
        });
        const app = Fastify({ logger: false });
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        const typed = app.withTypeProvider<ZodTypeProvider>();
        enableAuthentication(typed);
        homeGovernanceRoutes(typed);
        try {
            const post = (url: string, payload: object, bearer = token) => app.inject({ method: "POST", url,
                headers: { authorization: `Bearer ${bearer}` }, payload: { accountId: target.id, ...payload },
            });
            const cancel = (payload: object) => post("/v1/home/billing/plan/cancel", { target: "polar", refundLastOrder: true, ...payload });
            const shown = async () => {
                const person = await post("/v1/home/billing/people/get", {});
                expect(person.statusCode, person.body).toBe(200);
                return person.json().polarSubscriptionId;
            };
            const resync = await post("/v1/home/billing/resync", {});
            expect(resync.statusCode, resync.body).toBe(200);
            const subscriptionId = await shown();
            expect(subscriptionId).toBe(subscription.id);
            if (failure === "two-live") {
                boughtAgain = true;
                const named = await cancel({ subscriptionId });
                expect(named.statusCode, named.body).toBe(200);
                expect(named.json()).toMatchObject({ kind: "polar", subscriptionId });
                expect(cancelled).toEqual([subscriptionId]);
                return;
            }
            if (failure === "replaced-before-cancel") {
                endedElsewhere = true;
                canceledAt = endedAt = new Date().toISOString();
                boughtAgain = true;
                // The second request names no plan at all, as an Agent might send it.
                for (const named of [{ subscriptionId }, {}]) {
                    const stale = await cancel(named);
                    expect(stale.statusCode, stale.body).toBe(409);
                    expect(stale.json()).toEqual({ error: "home_billing_plan_changed" });
                }
                expect(cancelled).toEqual([]);
                expect(refunds).toEqual([]);
                expect(await shown()).toBe(replacement.id);
                expect((await post("/v1/home/billing/people/get", {})).json().polarRefundRetrySubscriptionId).toBeUndefined();
                expect(await db.homeAdministrationEvent.count({ where: { action: "billing.plan.cancel", targetId: target.id } })).toBe(0);
                // Without a Polar plan left, the named subscription doesn't end a Home grant in its place.
                boughtAgain = false;
                const settled = await post("/v1/home/billing/resync", {});
                expect(settled.statusCode, settled.body).toBe(200);
                const granted = await post("/v1/home/billing/plan/set", { planId: "pro" });
                expect(granted.statusCode, granted.body).toBe(200);
                expect(granted.json()).toMatchObject({ kind: "grant" });
                const misdirected = await post("/v1/home/billing/plan/cancel", { subscriptionId });
                expect(misdirected.statusCode, misdirected.body).toBe(409);
                expect(misdirected.json()).toEqual({ error: "home_billing_plan_changed" });
                expect(await db.planGrant.count({ where: { accountId: target.id, revokedAt: null } })).toBe(1);
                return;
            }
            const history = () => db.homeAdministrationEvent.findMany({
                where: { action: "billing.plan.cancel", targetId: target.id },
                orderBy: [{ at: "asc" }, { id: "asc" }],
                select: { summary: true },
            });
            if (scheduleReplyLost) {
                const scheduled = await cancel({ subscriptionId, timing: "period_end", refundLastOrder: false });
                expect(scheduled.statusCode, scheduled.body).toBe(409);
                expect(scheduled.json()).toEqual({ error: "plan_change_unconfirmed" });
                const unverified = await post("/v1/home/billing/people/get", {});
                expect(unverified.statusCode, unverified.body).toBe(200);
                expect(unverified.json()).toMatchObject({ providerFactsVerified: false });
                expect(await history()).toEqual([]);

                failNextSubscriptionRead = false;
                const recovered = await post("/v1/home/billing/resync", {});
                expect(recovered.statusCode, recovered.body).toBe(200);
                const reopened = await post("/v1/home/billing/people/get", {});
                expect(reopened.statusCode, reopened.body).toBe(200);
                expect(reopened.json()).toMatchObject({
                    providerFactsVerified: true, polarSubscriptionId: subscriptionId, providerPlans: [{ planId: "plus", renews: false }],
                });
                expect(scheduleRequests).toBe(1);
                expect(revokeRequests).toBe(0);
                expect(refunds).toEqual([]);
                return;
            }
            const scheduledHistory = scheduledFirst
                ? [{ summary: { subscriptionId, timing: "period_end", refundStatus: "not_requested" } }]
                : [];
            if (scheduledFirst) {
                const scheduled = await cancel({ subscriptionId, timing: "period_end", refundLastOrder: false });
                expect(scheduled.statusCode, scheduled.body).toBe(200);
                expect(scheduled.json()).toMatchObject({ kind: "polar", subscriptionId, refund: { status: "not_requested" } });
                expect(await history()).toMatchObject(scheduledHistory);
                expect(originalScheduled).toBe(true);
                expect(cancelled).toEqual([]);
                expect(refunds).toEqual([]);
            }
            const observedHistory = [...scheduledHistory, { summary: {
                subscriptionId, timing: "now", refundStatus: "refused", refundReason: "provider_unavailable",
            } }];
            const first = await cancel({ subscriptionId, timing: "now" });
            if (readbackUnavailable) {
                expect(first.statusCode, first.body).toBe(409);
                expect(first.json()).toEqual({ error: "plan_change_unconfirmed" });
                expect(await history()).toMatchObject(observedHistory);
                expect(refunds).toEqual([]);
                const unverified = await post("/v1/home/billing/people/get", {});
                expect(unverified.statusCode, unverified.body).toBe(200);
                expect(unverified.json()).toMatchObject({ providerFactsVerified: false });
                expect(unverified.json().polarRefundRetrySubscriptionId).toBeUndefined();
                failNextSubscriptionRead = false;
                if (naturalEnd) {
                    endedElsewhere = true;
                    endedAt = "2026-12-31T00:00:00Z";
                }
                const recovered = await post("/v1/home/billing/resync", {});
                expect(recovered.statusCode, recovered.body).toBe(200);
                const secondOwner = await db.account.create({ data: {
                    publicKey: `billing-refund-retry-after-readback-${failure}`, encryptionMode: "plain", homeRole: "owner",
                } });
                const secondToken = await auth.createToken(secondOwner.id, undefined, { signIn: { none: "readiness" },
                    kind: "account", authority: "present_user",
                    authenticationEvidence: [{ kind: "home_method", methodId: "key_challenge" }],
                });
                const secondPost = (url: string, payload: object) => app.inject({ method: "POST", url,
                    headers: { authorization: `Bearer ${secondToken}` }, payload: { accountId: target.id, ...payload },
                });
                const retry = (id: string) => secondPost("/v1/home/billing/plan/cancel", {
                    target: "polar", refundLastOrder: true, retryRefundForSubscriptionId: id,
                });
                if (revokeNotApplied) {
                    const live = await secondPost("/v1/home/billing/people/get", {});
                    expect(live.json()).toMatchObject({ providerFactsVerified: true, polarSubscriptionId: subscriptionId });
                    expect(live.json().polarRefundRetrySubscriptionId).toBeUndefined();
                    expect((await retry(subscriptionId)).statusCode).toBe(409);
                    expect(refunds).toEqual([]);
                    const normal = await cancel({ subscriptionId, timing: "now" });
                    expect(normal.statusCode, normal.body).toBe(200);
                    expect(normal.json()).toMatchObject({ refund: { status: "submitted", orderId: order.id } });
                    expect(revokeRequests).toBe(2);
                    expect(await history()).toHaveLength(observedHistory.length + 1);
                    expect(refunds).toEqual([order.id]);
                    expect(cancelled).toEqual([subscriptionId]);
                    return;
                }
                if (naturalEnd || failure.includes("other-")) {
                    const refused = await cancel({ subscriptionId, timing: "now" });
                    expect(refused.statusCode, refused.body).toBe(409);
                    expect(refused.json()).toEqual({ error: "home_billing_plan_changed" });
                    const reopened = await secondPost("/v1/home/billing/people/get", {});
                    expect(reopened.statusCode, reopened.body).toBe(200);
                    if (naturalEnd) {
                        const offered = reopened.json().polarRefundRetrySubscriptionId;
                        expect(offered).toBe(subscriptionId);
                        const ended = { ...subscription, status: "canceled", ended_at: endedAt, canceled_at: canceledAt };
                        for (const { readSubscriptions, error, status } of [
                            { readSubscriptions: () => list([]), error: "home_billing_provider_managed", status: 409 },
                            { readSubscriptions: () => list([{ ...ended, metadata: { reference_id: owner.id } }]),
                                error: "home_billing_provider_managed", status: 409 },
                            { readSubscriptions: () => list([{ ...ended, ended_at: null }]),
                                error: "home_billing_provider_managed", status: 409 },
                            { readSubscriptions: () => new Response(null, { status: 503 }),
                                error: "home_billing_provider_unavailable", status: 503 },
                        ]) {
                            subscriptionReadOverride = readSubscriptions;
                            const unproven = await retry(offered);
                            expect(unproven.statusCode, unproven.body).toBe(status);
                            expect(unproven.json()).toEqual({ error });
                            const stillOffered = await secondPost("/v1/home/billing/people/get", {});
                            expect(stillOffered.statusCode, stillOffered.body).toBe(200);
                            expect(stillOffered.json().polarRefundRetrySubscriptionId).toBe(subscriptionId);
                        }
                        expect(await history()).toMatchObject(observedHistory);
                        expect(refunds).toEqual([]);

                        subscriptionReadOverride = undefined;
                        const retried = await retry(offered);
                        expect(retried.statusCode, retried.body).toBe(200);
                        expect(HomeBillingPlanCancelResultV1Schema.parse(retried.json())).toEqual({
                            kind: "polar", subscriptionId, providerRecoveryNeeded: false,
                            refund: { status: "refused", reason: "ended_normally" },
                        });
                        const refreshed = await secondPost("/v1/home/billing/people/get", {});
                        expect(refreshed.statusCode, refreshed.body).toBe(200);
                        expect(refreshed.json().polarRefundRetrySubscriptionId).toBeUndefined();
                        const repeated = await retry(offered);
                        expect(repeated.statusCode, repeated.body).toBe(409);
                        expect(repeated.json()).toEqual({ error: "home_billing_provider_managed" });
                        expect(await history()).toMatchObject([...observedHistory, { summary: {
                            subscriptionId, timing: "now", refundStatus: "refused", refundReason: "ended_normally",
                        } }]);
                    } else {
                        const retried = await retry(subscriptionId);
                        expect(retried.statusCode, retried.body).toBe(409);
                        expect(await history()).toMatchObject(observedHistory);
                    }
                    expect(refunds).toEqual([]);
                    expect(revokeRequests).toBe(1);
                    return;
                }
                const person = await secondPost("/v1/home/billing/people/get", {});
                expect(person.statusCode, person.body).toBe(200);
                expect(person.json()).toMatchObject({
                    polarSubscriptionId: replacement.id, polarRefundRetrySubscriptionId: subscriptionId,
                });
                expect((await retry(replacement.id)).statusCode).toBe(409);
                const refund = await retry(person.json().polarRefundRetrySubscriptionId);
                expect(refund.statusCode, refund.body).toBe(200);
                expect(HomeBillingPlanCancelResultV1Schema.parse(refund.json())).toMatchObject({
                    kind: "polar", subscriptionId, refund: { status: "submitted", orderId: order.id },
                });
                const stale = await app.inject({ method: "POST", url: "/v1/home/billing/plan/cancel",
                    headers: { authorization: `Bearer ${secondToken}` },
                    payload: { accountId: target.id, target: "polar", subscriptionId, timing: "now", refundLastOrder: true },
                });
                expect(stale.statusCode, stale.body).toBe(409);
                expect(stale.json()).toEqual({ error: "home_billing_plan_changed" });
                expect(await history()).toHaveLength(observedHistory.length + 1);
                const reopened = await post("/v1/home/billing/people/get", {});
                expect(reopened.statusCode, reopened.body).toBe(200);
                expect(reopened.json().polarRefundRetrySubscriptionId).toBeUndefined();
                expect(reopened.json().polarSubscriptionId).toBe(replacement.id);
                expect((await cancel({ retryRefundForSubscriptionId: subscriptionId })).statusCode).toBe(409);
                expect(refunds).toEqual([order.id]);
                expect(providerRefunded).toBe(1);
                expect(revokeRequests).toBe(1);
                expect(cancelled).toEqual([subscriptionId]);
                expect(replacementScheduled).toBe(false);
                return;
            }
            if (revokeReplyLost || naturalEnd || revokeNotApplied) {
                const secondOwner = await db.account.create({ data: {
                    publicKey: `billing-refund-retry-second-owner-${failure}`, encryptionMode: "plain", homeRole: "owner",
                } });
                const secondToken = await auth.createToken(secondOwner.id, undefined, { signIn: { none: "readiness" },
                    kind: "account", authority: "present_user",
                    authenticationEvidence: [{ kind: "home_method", methodId: "key_challenge" }],
                });
                const reopen = () => app.inject({ method: "POST", url: "/v1/home/billing/people/get",
                    headers: { authorization: `Bearer ${secondToken}` }, payload: { accountId: target.id },
                });
                const retry = (id: string) => app.inject({ method: "POST", url: "/v1/home/billing/plan/cancel",
                    headers: { authorization: `Bearer ${secondToken}` },
                    payload: { accountId: target.id, target: "polar", refundLastOrder: true, retryRefundForSubscriptionId: id },
                });
                expect(refunds).toEqual([]);
                const person = await reopen();
                expect(person.statusCode, person.body).toBe(200);
                if (revokeReplyLost) {
                    expect(first.statusCode, first.body).toBe(200);
                    expect(first.json()).toMatchObject({ kind: "polar", subscriptionId,
                        refund: { status: "refused", reason: "provider_unavailable" } });
                    expect(await history()).toMatchObject(observedHistory);
                    expect(person.json().polarSubscriptionId).toBe(boughtAgain ? replacement.id : undefined);
                    expect(person.json().polarRefundRetrySubscriptionId).toBe(subscriptionId);
                    if (boughtAgain) expect((await retry(replacement.id)).statusCode).toBe(409);
                    const recovered = await retry(person.json().polarRefundRetrySubscriptionId);
                    expect(recovered.statusCode, recovered.body).toBe(200);
                    expect(recovered.json().refund).toMatchObject({ status: "submitted", orderId: order.id });
                    expect((await retry(subscriptionId)).statusCode).toBe(409);
                    expect((await reopen()).json().polarRefundRetrySubscriptionId).toBeUndefined();
                    expect(refunds).toEqual([order.id]);
                    expect(cancelled).toEqual([subscriptionId]);
                } else {
                    expect(first.statusCode, first.body).toBe(409);
                    expect(first.json()).toEqual({ error: naturalEnd ? "home_billing_plan_changed" : "plan_change_unconfirmed" });
                    expect(person.json().polarSubscriptionId).toBe(failure === "natural-end" ? undefined : subscriptionId);
                    expect(person.json().polarRefundRetrySubscriptionId).toBeUndefined();
                    expect((await retry(subscriptionId)).statusCode).toBe(409);
                    expect(cancelled).toEqual([]);
                    expect(refunds).toEqual([]);
                }
                return;
            }
            const retryable = ["validation", "bought-again", "token-rejected", "missing-right", "refunds-blocked", "failed", "canceled"].includes(failure);
            expect(first.statusCode, first.body).toBe(200);
            expect(first.json()).toMatchObject({ kind: "polar", subscriptionId: subscription.id,
                refund: { status: retryable ? "refused" : "outcome_unknown" } });
            if (failure === "failed" || failure === "canceled") {
                expect(first.json().refund).toEqual({ status: "refused", reason: "provider_rejected" });
                expect(providerRefunded).toBe(0);
            }
            const person = await post("/v1/home/billing/people/get", {});
            expect(person.statusCode, person.body).toBe(200);
            expect(person.json().polarRefundRetrySubscriptionId).toBe(retryable ? subscription.id : undefined);
            if (failure === "token-rejected") {
                const grant = await post("/v1/home/billing/plan/set", { planId: "pro" });
                expect(grant.statusCode, grant.body).toBe(200);
                expect(grant.json()).toMatchObject({ kind: "grant" });
                const ended = await post("/v1/home/billing/plan/cancel", { target: "grant" });
                expect(ended.statusCode, ended.body).toBe(200);
                expect(ended.json()).toMatchObject({ kind: "grant" });
                const refreshed = await post("/v1/home/billing/people/get", {});
                expect(refreshed.statusCode, refreshed.body).toBe(200);
                expect(refreshed.json().polarRefundRetrySubscriptionId).toBe(subscription.id);
            }
            boughtAgain = failure === "bought-again";
            if (boughtAgain) {
                const scheduled = await cancel({ subscriptionId: replacement.id, timing: "period_end", refundLastOrder: false });
                expect(scheduled.statusCode, scheduled.body).toBe(200);
                expect(HomeBillingPlanCancelResultV1Schema.parse(scheduled.json())).toMatchObject({
                    kind: "polar", subscriptionId: replacement.id, refund: { status: "not_requested" },
                });
                expect(replacementScheduled).toBe(true);
                const reopened = await post("/v1/home/billing/people/get", {});
                expect(reopened.statusCode, reopened.body).toBe(200);
                expect(reopened.json().polarSubscriptionId).toBe(replacement.id);
                expect(reopened.json().polarRefundRetrySubscriptionId).toBe(subscriptionId);

                const deferred = await cancel({ subscriptionId: replacement.id, timing: "now" });
                expect(deferred.statusCode, deferred.body).toBe(409);
                expect(deferred.json()).toEqual({ error: "plan_change_unconfirmed" });
                expect(await history()).toMatchObject([
                    { summary: { subscriptionId, refundStatus: "refused" } },
                    { summary: { subscriptionId: replacement.id, timing: "period_end", refundStatus: "not_requested" } },
                    { summary: { subscriptionId: replacement.id, timing: "now", refundStatus: "refused", refundReason: "provider_unavailable" } },
                ]);

                failNextSubscriptionRead = false;
                const recovered = await post("/v1/home/billing/resync", {});
                expect(recovered.statusCode, recovered.body).toBe(200);
                const secondOwner = await db.account.create({ data: {
                    publicKey: "billing-refund-retry-second-owner-bought-again", encryptionMode: "plain", homeRole: "owner",
                } });
                const secondToken = await auth.createToken(secondOwner.id, undefined, { signIn: { none: "readiness" },
                    kind: "account", authority: "present_user",
                    authenticationEvidence: [{ kind: "home_method", methodId: "key_challenge" }],
                });
                const readPerson = async () => {
                    const response = await post("/v1/home/billing/people/get", {}, secondToken);
                    expect(response.statusCode, response.body).toBe(200);
                    return HomeBillingPersonGetResultV1Schema.parse(response.json());
                };
                const retry = (id: string) => post("/v1/home/billing/plan/cancel", {
                    target: "polar", refundLastOrder: true, retryRefundForSubscriptionId: id,
                }, secondToken);
                const liveReplacement = await readPerson();
                expect(liveReplacement).toMatchObject({ providerFactsVerified: true, polarSubscriptionId: replacement.id });
                expect(liveReplacement.polarRefundRetrySubscriptionId).toBe(subscriptionId);
                expect((await retry(replacement.id)).json()).toEqual({ error: "home_billing_provider_managed" });

                const refunded = await retry(liveReplacement.polarRefundRetrySubscriptionId!);
                expect(refunded.statusCode, refunded.body).toBe(200);
                expect(HomeBillingPlanCancelResultV1Schema.parse(refunded.json())).toMatchObject({
                    subscriptionId, refund: { status: "submitted", orderId: order.id, providerStatus: "succeeded" },
                });
                const settled = await readPerson();
                expect(settled.polarSubscriptionId).toBe(replacement.id);
                expect(settled.polarRefundRetrySubscriptionId).toBeUndefined();
                expect((await retry(subscriptionId)).statusCode).toBe(409);
                expect(refunds).toEqual([order.id, order.id]);
                expect(cancelled).toEqual([subscriptionId]);
                expect(revokeRequests).toBe(2);

                const stillScheduled = await cancel({ subscriptionId: replacement.id, timing: "period_end", refundLastOrder: false });
                expect(stillScheduled.statusCode, stillScheduled.body).toBe(200);
                expect((await readPerson()).polarRefundRetrySubscriptionId).toBeUndefined();

                const endedLate = await cancel({ subscriptionId: replacement.id, timing: "now" });
                expect(endedLate.statusCode, endedLate.body).toBe(409);
                expect(endedLate.json()).toEqual({ error: "plan_change_unconfirmed" });
                failNextSubscriptionRead = false;
                replacementRevokedAt = new Date().toISOString();
                const refreshed = await post("/v1/home/billing/resync", {});
                expect(refreshed.statusCode, refreshed.body).toBe(200);
                const endedReplacement = await readPerson();
                expect(endedReplacement.polarRefundRetrySubscriptionId).toBe(replacement.id);
                const replacementRefund = await retry(endedReplacement.polarRefundRetrySubscriptionId!);
                expect(replacementRefund.statusCode, replacementRefund.body).toBe(200);
                expect(HomeBillingPlanCancelResultV1Schema.parse(replacementRefund.json())).toMatchObject({
                    subscriptionId: replacement.id, refund: { status: "submitted", orderId: replacementOrder.id, providerStatus: "succeeded" },
                });
                expect((await readPerson()).polarRefundRetrySubscriptionId).toBeUndefined();
                expect(refunds).toEqual([order.id, order.id, replacementOrder.id]);
                expect(revokeRequests).toBe(3);
                return;
            }
            const retryRefund = () => cancel({ retryRefundForSubscriptionId: first.json().subscriptionId });
            if (failure === "validation") {
                overlapRetries = true;
                const retries = [retryRefund(), retryRefund()];
                try {
                    const winner = await Promise.race(retries);
                    expect(winner.statusCode, winner.body).toBe(200);
                    expect(winner.json().refund).toMatchObject({ status: "submitted", orderId: order.id, currency: order.currency });
                    const refreshed = await post("/v1/home/billing/people/get", {});
                    expect(refreshed.statusCode, refreshed.body).toBe(200);
                    expect(refreshed.json().polarRefundRetrySubscriptionId).toBeUndefined();
                } finally {
                    bothRetriesReading.resolve();
                    allowDuplicate.resolve();
                    await Promise.allSettled(retries);
                }
                const results = await Promise.all(retries);
                expect(results.map(response => response.json().refund)).toContainEqual({ status: "refused", reason: "attempt_already_started" });
                expect(cancelled).toEqual([subscription.id]);
                expect(refunds).toEqual([order.id, order.id]);
                expect(providerRefunded).toBe(1);
                const refreshed = await post("/v1/home/billing/people/get", {});
                expect(refreshed.statusCode, refreshed.body).toBe(200);
                expect(refreshed.json().polarRefundRetrySubscriptionId).toBeUndefined();
                return;
            }
            const retry = await retryRefund();
            expect(retry.statusCode, retry.body).toBe(retryable ? 200 : 409);
            if (retryable) expect(retry.json()).toMatchObject({ subscriptionId: subscription.id,
                refund: { status: "submitted", orderId: order.id, providerStatus: "succeeded", amountCents: 1400, currency: order.currency } });
            expect(cancelled).toEqual([subscription.id]);
            expect(refunds).toEqual(retryable ? [order.id, order.id] : [order.id]);
            expect(providerRefunded).toBe(failure === "unproven-422" || failure === "unnamed-403" ? 0 : 1);
        } finally {
            vi.unstubAllGlobals();
            vi.unstubAllEnvs();
            await app.close();
        }
    });

    it.each([
        { name: "keeps the existing yearly product after the yearly offer changes", keepYearly: true },
        { name: "applies a customer upgrade immediately even when the same tier awaits renewal", keepYearly: false },
    ])("$name", async ({ keepYearly }) => {
        const plusProduct = "897b5f06-d925-45a8-8de7-af2815372d11";
        const proProduct = "897b5f06-d925-45a8-8de7-af2815372d12";
        const yearlyProduct = "897b5f06-d925-45a8-8de7-af2815372d13";
        const yearlyOffer = "897b5f06-d925-45a8-8de7-af2815372d14";
        const { planId: yearlyPlanId, ...yearlyPrice } = HAPPIER_CLOUD_YEARLY_PLUS_PRICE_V1;
        vi.stubEnv("HAPPIER_PLANS__CONFIG", JSON.stringify({ ...HAPPIER_CLOUD_PLANS_CONFIG_V1,
            plans: HAPPIER_CLOUD_PLANS_CONFIG_V1.plans.map(plan => ({ ...plan,
                prices: [
                    ...plan.prices.map(price => ({ ...price, polarProductId: plan.id === "plus" ? plusProduct : proProduct })),
                    ...(plan.id === yearlyPlanId ? [{ ...yearlyPrice, polarProductId: yearlyOffer }] : []),
                ],
            })),
        }));
        vi.stubEnv("HAPPIER_FEATURE_PLANS__ENABLED", "true");
        vi.stubEnv("POLAR_ACCESS_TOKEN", "test-token");
        const app = Fastify({ logger: false });
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        const typed = app.withTypeProvider<ZodTypeProvider>();
        enableAuthentication(typed);
        homeGovernanceRoutes(typed);
        registerAccountPlanRoute(typed);
        try {
            const suffix = keepYearly ? "yearly" : "monthly";
            const owner = await db.account.create({ data: { publicKey: `billing-switch-${suffix}-owner`, homeRole: "owner", encryptionMode: "plain" } });
            const customer = await db.account.create({ data: { publicKey: `billing-switch-${suffix}-customer`, encryptionMode: "plain" } });
            const token = (accountId: string) => auth.createToken(accountId, undefined, { signIn: { none: "readiness" },
                kind: "account", authority: "present_user",
                authenticationEvidence: [{ kind: "home_method", methodId: "key_challenge" }],
            });
            const customerHeaders = { authorization: `Bearer ${await token(customer.id)}` };
            const ownerHeaders = { authorization: `Bearer ${await token(owner.id)}` };
            const interval = keepYearly ? "year" : "month";
            const nextPlanId = keepYearly ? "plus" : "pro";
            const nextProduct = keepYearly ? plusProduct : proProduct;
            const now = Date.now();
            const day = 86_400_000;
            const subscription = {
                id: "polar-plan", status: "active", product_id: keepYearly ? yearlyProduct : plusProduct,
                recurring_interval: interval, recurring_interval_count: 1, amount: keepYearly ? 6900 : 699, currency: "usd",
                current_period_start: new Date(now - (keepYearly ? 350 : 15) * day).toISOString(),
                current_period_end: new Date(now + 15 * day).toISOString(),
                cancel_at_period_end: false,
                product: { metadata: { happier_kind: "plus", happier_interval: interval } },
                metadata: { reference_id: customer.id },
                pending_update: null as { product_id: string } | null,
            };
            const writes: unknown[] = [];
            vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
                const url = new URL(input instanceof Request ? input.url : input);
                if (url.pathname === "/v1/subscriptions/" && url.searchParams.get("metadata[reference_id]") === customer.id) {
                    return Response.json({ items: [subscription], pagination: { total_count: 1, max_page: 1 } });
                }
                if (url.pathname === "/v1/orders/" && url.searchParams.get("metadata[reference_id]") === customer.id) {
                    return Response.json({ items: [], pagination: { total_count: 0, max_page: 1 } });
                }
                if (init?.method === "PATCH" && url.pathname === `/v1/subscriptions/${subscription.id}`) {
                    const change = JSON.parse(String(init.body));
                    writes.push({ id: subscription.id, body: change });
                    if (change.proration_behavior === "next_period") {
                        subscription.pending_update = { product_id: change.product_id };
                    } else {
                        subscription.pending_update = null;
                        if (change.product_id) {
                            subscription.product_id = change.product_id;
                            if (change.product_id === proProduct) subscription.product.metadata.happier_kind = "pro";
                        }
                    }
                    return Response.json(subscription);
                }
                throw new Error(`Unexpected Polar call ${url.pathname}`);
            });
            billingRoutes(typed);
            const refresh = async () => {
                const result = await app.inject({ method: "POST", url: "/v1/home/billing/resync", headers: ownerHeaders,
                    payload: { accountId: customer.id } });
                expect(result.statusCode, result.body).toBe(200);
            };
            const readPlan = async () => {
                const result = await app.inject({ url: "/v1/account/plan", headers: customerHeaders });
                expect(result.statusCode, result.body).toBe(200);
                return AccountPlanResponseV1Schema.parse(result.json()).plan;
            };
            const readHomePlan = async () => {
                const result = await app.inject({ method: "POST", url: "/v1/home/billing/people/get", headers: ownerHeaders,
                    payload: { accountId: customer.id } });
                expect(result.statusCode, result.body).toBe(200);
                return HomeBillingPersonGetResultV1Schema.parse(result.json()).providerPlans.find(plan => plan.source === "polar");
            };
            await refresh();
            const current = await readPlan();
            expect(current).toMatchObject({ id: "plus", source: "polar", subscriptionId: subscription.id });
            if (!current) throw new Error("Missing customer plan");
            const reviewedSource = billingPlanChangeSourceV1({ subscriptionId: current.subscriptionId, planId: current.id,
                interval: current.interval, endsAt: current.endsAt, renews: current.renews });
            const schedule = () => app.inject({ method: "POST", url: "/v1/home/billing/plan/set", headers: ownerHeaders,
                payload: { accountId: customer.id, planId: nextPlanId, effectiveAt: "renewal", reviewedSource } });
            for (const result of [await schedule(), await schedule()]) {
                expect(result.statusCode, result.body).toBe(200);
                expect(HomeBillingPlanSetResultV1Schema.parse(result.json())).toMatchObject({ kind: "polar", subscriptionId: subscription.id });
            }
            expect(writes.splice(0)).toEqual([{ id: subscription.id, body: { product_id: nextProduct, proration_behavior: "next_period" } }]);
            const change = (input: BillingPlanChangeInputV1) => app.inject({
                method: "POST", url: BILLING_PLAN_CHANGE_PATH_V1, headers: customerHeaders, payload: input,
            });
            if (keepYearly) {
                expect(await readPlan()).toMatchObject({ id: "plus", interval: "year", nextInterval: "month" });
                const keep = () => change({ offerId: "plus", interval: "year", intervalChange: "keep", reviewedSource });
                const kept = await keep();
                expect(kept.statusCode, kept.body).toBe(200);
                expect.soft(BillingPlanChangeResultV1Schema.parse(kept.json())).toEqual({ status: "changed" });
                expect.soft(await readPlan()).not.toHaveProperty("nextInterval");
                expect.soft(await readHomePlan()).not.toHaveProperty("nextInterval");
                const replay = await keep();
                expect(replay.statusCode, replay.body).toBe(200);
                expect(BillingPlanChangeResultV1Schema.parse(replay.json())).toEqual({ status: "unchanged" });
                expect.soft(writes.splice(0)).toEqual([{ id: subscription.id, body: { pending_update: null } }]);
                expect(subscription.product_id).toBe(yearlyProduct);
                expect(await readPlan()).toMatchObject({ id: "plus", interval: "year", renews: true, endsAt: current.endsAt });

                subscription.id = "polar-replacement";
                subscription.pending_update = { product_id: plusProduct };
                const stale = await keep();
                expect(stale.statusCode, stale.body).toBe(409);
                expect(stale.json()).toEqual({ error: "plan_changed" });
                expect(writes).toEqual([]);
                expect(await readPlan()).toMatchObject({ subscriptionId: "polar-replacement", nextInterval: "month" });
            } else {
                expect(await readPlan()).toMatchObject({ id: "plus", nextPlan: { planId: "pro", interval: "month" } });
                const quote = await app.inject({
                    url: ACCOUNT_PLAN_SWITCH_ESTIMATE_PATH, headers: customerHeaders, query: { product: "pro" },
                });
                expect(quote.statusCode, quote.body).toBe(200);
                const { estimate } = AccountPlanSwitchEstimateV1Schema.parse(quote.json());
                expect(estimate?.amountMinor).toBeGreaterThan(0);
                expect(estimate?.startsAt).toBeUndefined();
                const upgraded = await change({ offerId: "pro", reviewedSource });
                expect(upgraded.statusCode, upgraded.body).toBe(200);
                expect.soft(BillingPlanChangeResultV1Schema.parse(upgraded.json())).toEqual({ status: "changed" });
                expect.soft(writes).toEqual([{ id: subscription.id, body: { product_id: proProduct, proration_behavior: "invoice" } }]);
                const newPlan = await readPlan();
                expect.soft(newPlan).toMatchObject({ id: "pro", subscriptionId: subscription.id });
                expect.soft(newPlan).not.toHaveProperty("nextPlan");
                const homePlan = await readHomePlan();
                expect.soft(homePlan).toMatchObject({ planId: "pro" });
                expect.soft(homePlan).not.toHaveProperty("nextPlan");
            }
        } finally {
            vi.unstubAllGlobals();
            vi.unstubAllEnvs();
            await app.close();
        }
    });

    it("changes a Polar payer's plan through the live subscription", async () => {
        const savedConfig = process.env.HAPPIER_PLANS__CONFIG;
        const savedToken = process.env.POLAR_ACCESS_TOKEN;
        const plusProduct = "897b5f06-d925-45a8-8de7-af2815372d11";
        const yearlyPlusProduct = "897b5f06-d925-45a8-8de7-af2815372d13";
        const proProduct = "897b5f06-d925-45a8-8de7-af2815372d12";
        const orderId = "billing-polar-last-order";
        const { planId: yearlyPlanId, ...yearlyPrice } = HAPPIER_CLOUD_YEARLY_PLUS_PRICE_V1;
        process.env.HAPPIER_PLANS__CONFIG = JSON.stringify({ ...HAPPIER_CLOUD_PLANS_CONFIG_V1,
            plans: HAPPIER_CLOUD_PLANS_CONFIG_V1.plans.map((plan) => ({ ...plan,
                prices: [
                    ...plan.prices.map((price) => ({ ...price, polarProductId: plan.id === "plus" ? plusProduct : proProduct })),
                    // The payer still holds the previous yearly product, which Polar identifies by its tag.
                    ...(plan.id === yearlyPlanId ? [{ ...yearlyPrice, polarProductId: "897b5f06-d925-45a8-8de7-af2815372d14" }] : []),
                ],
            })),
        });
        process.env.POLAR_ACCESS_TOKEN = "test-token";
        const target = await db.account.create({ data: { publicKey: "billing-polar-target", encryptionMode: "plain", plan: "plus", planSource: "polar" } });
        vi.stubEnv("HAPPIER_FEATURE_PLANS__ENABLED", "true");
        let liveProduct = yearlyPlusProduct;
        let pendingProduct: string | null = null;
        let endsAt: string | undefined;
        const productWrites: Array<{ product_id: string; proration_behavior: string }> = [];
        let liveKind = "plus";
        let rejectNextPatch: number | null = null;
        const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
            const path = new URL(String(input)).pathname;
            if (path === "/v1/subscriptions/") return Response.json({ items: [{
                id: "polar-live", status: "active", product_id: liveProduct,
                recurring_interval: liveProduct === yearlyPlusProduct ? "year" : "month", recurring_interval_count: 1,
                product: { metadata: { happier_kind: liveKind, happier_interval: liveProduct === yearlyPlusProduct ? "year" : "month" } },
                current_period_end: endsAt, pending_update: pendingProduct ? { product_id: pendingProduct } : null,
                metadata: { reference_id: target.id },
            }], pagination: { total_count: 1, max_page: 1 } });
            if (path === "/v1/subscriptions/polar-live" && init?.method === "PATCH") {
                if (rejectNextPatch !== null) {
                    const status = rejectNextPatch;
                    rejectNextPatch = null;
                    return Response.json({ detail: "provider-private" }, { status });
                }
                if (JSON.parse(String(init.body)).cancel_at_period_end === true) {
                    return Response.json({ id: "polar-live", status: "active", cancel_at_period_end: true });
                }
                const body = JSON.parse(String(init.body));
                productWrites.push(body);
                if (body.proration_behavior === "next_period") {
                    pendingProduct = body.product_id;
                } else {
                    pendingProduct = null;
                    liveProduct = body.product_id;
                    liveKind = liveProduct === plusProduct ? "plus" : "pro";
                }
                return Response.json({ id: "polar-live", status: "active", product_id: liveProduct });
            }
            if (path === "/v1/subscriptions/polar-live" && init?.method === "DELETE") return new Response(null, { status: 204 });
            const paidOrder = { id: orderId, status: "paid", paid: true,
                net_amount: 1200, tax_amount: 200, refundable_amount: 1200, refundable_tax_amount: 200,
                refunded_amount: 0, currency: "usd", created_at: "2026-12-01T00:00:00Z",
                metadata: { reference_id: target.id }, customer: { external_id: target.id },
                subscription_id: "polar-live", product_id: plusProduct,
            };
            const voicePack = { ...paidOrder, id: "separate-voice-pack", created_at: "2026-12-02T00:00:00Z",
                subscription_id: null, product_id: "voice-pack-product",
            };
            if (path === `/v1/orders/${orderId}`) return Response.json(paidOrder);
            if (path === `/v1/orders/${voicePack.id}`) return Response.json(voicePack);
            if (path === "/v1/orders/") return Response.json({ items: [voicePack, paidOrder], pagination: { total_count: 2, max_page: 1 } });
            if (path === "/v1/refunds/" && (init?.method ?? "GET") === "GET") return Response.json({ items: [], pagination: { max_page: 1, total_count: 0 } });
            if (path === "/v1/refunds/" && init?.method === "POST") {
                const refund = JSON.parse(String(init.body));
                if (refund.amount !== 1200) {
                    return Response.json({ detail: "Invalid refundable subtotal" }, { status: 422 });
                }
                return Response.json({ id: "polar-refund-last", order_id: refund.order_id, status: "pending",
                    amount: 1200, tax_amount: 200, currency: "usd", created_at: "2026-12-06T00:00:00Z" }, { status: 201 });
            }
            throw new Error(`unexpected Polar call: ${path}`);
        });
        const originalFetch = globalThis.fetch;
        globalThis.fetch = fetchImpl;
        const app = Fastify({ logger: false });
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        const typed = app.withTypeProvider<ZodTypeProvider>();
        enableAuthentication(typed);
        homeGovernanceRoutes(typed);
        registerAccountPlanRoute(typed);
        try {
            const owner = await db.account.create({ data: { publicKey: "billing-polar-owner", homeRole: "owner", encryptionMode: "plain" } });
            const other = await db.account.create({ data: { publicKey: "billing-polar-other", homeRole: "member", encryptionMode: "plain" } });
            const token = (accountId: string) => auth.createToken(accountId, undefined, { signIn: { none: "readiness" },
                kind: "account", authority: "present_user",
                authenticationEvidence: [{ kind: "home_method", methodId: "key_challenge" }],
            });
            const post = (bearer: string, input: object = {}) => app.inject({ method: "POST", url: "/v1/home/billing/plan/set",
                headers: { authorization: `Bearer ${bearer}` },
                payload: { accountId: target.id, planId: "pro", reason: "Owner correction", ...input },
            });
            const ownerToken = await token(owner.id);
            const reviewedPayer = async () => {
                const result = await app.inject({ method: "POST", url: "/v1/home/billing/people/get",
                    headers: { authorization: `Bearer ${ownerToken}` }, payload: { accountId: target.id } });
                expect(result.statusCode, result.body).toBe(200);
                const { polarSubscriptionId, providerPlans } = result.json();
                const { planId, interval = "month", endsAt, renews } = providerPlans.find(
                    (plan: { source: string }) => plan.source === "polar");
                return { subscriptionId: polarSubscriptionId, planId, interval, endsAt, renews };
            };
            expect((await post(await token(other.id))).json()).toEqual({ error: "home_governance_forbidden" });
            expect(fetchImpl).not.toHaveBeenCalled();
            // The stored effective projection still says Polar, but verified provider facts only name a store payer.
            await inTx(tx => writeProviderPlanCandidatesInTx(tx, target.id, [{
                planId: "pro", source: "app_store", endsAt: null, renews: true, voiceBillingBlocked: false,
            }], true));
            const storeRefusal = await post(ownerToken);
            expect(storeRefusal.statusCode).toBe(409);
            expect(storeRefusal.json()).toEqual({ error: "home_billing_provider_managed" });
            expect(liveProduct).toBe(yearlyPlusProduct);
            const formerPayer = await post(ownerToken, { effectiveAt: "now" });
            expect(formerPayer.statusCode, formerPayer.body).toBe(409);
            expect(formerPayer.json()).toEqual({ error: "home_billing_plan_changed" });
            expect(fetchImpl).not.toHaveBeenCalled();
            await inTx(tx => writeProviderPlanCandidatesInTx(tx, target.id, [{
                planId: "plus", source: "polar", interval: "year", subscriptionId: "polar-live",
                endsAt: null, renews: true, voiceBillingBlocked: false,
            }], true));
            const shown = await reviewedPayer();
            const staleGrant = await post(ownerToken, { endsAt: null });
            expect(staleGrant.statusCode, staleGrant.body).toBe(409);
            expect(staleGrant.json()).toEqual({ error: "home_billing_plan_changed" });
            expect(fetchImpl).not.toHaveBeenCalled();
            liveProduct = proProduct;
            liveKind = "pro";
            const stalePaid = await post(ownerToken, { planId: "plus", effectiveAt: "now", reviewedSource: shown });
            expect(stalePaid.statusCode, stalePaid.body).toBe(409);
            expect(stalePaid.json()).toEqual({ error: "home_billing_plan_changed" });
            expect(fetchImpl.mock.calls.map(([input, init]) => `${init?.method ?? "GET"} ${new URL(String(input)).pathname}`)).toEqual([
                "GET /v1/subscriptions/", "GET /v1/subscriptions/", "GET /v1/orders/",
            ]);
            expect(await db.planGrant.count({ where: { accountId: target.id } })).toBe(0);
            const currentPayer = await reviewedPayer();
            expect(currentPayer).toMatchObject({ subscriptionId: "polar-live", planId: "pro", interval: "month" });
            expect(liveProduct).toBe(proProduct);
            const retriedPlan = await post(ownerToken, { planId: "plus", effectiveAt: "now", reviewedSource: currentPayer });
            expect(retriedPlan.statusCode, retriedPlan.body).toBe(200);
            const firstPatch = fetchImpl.mock.calls.find(([input, init]) =>
                new URL(String(input)).pathname === "/v1/subscriptions/polar-live" && init?.method === "PATCH");
            expect(JSON.parse(String(firstPatch?.[1]?.body))).toMatchObject({ product_id: plusProduct });
            expect(liveProduct).toBe(plusProduct);
            expect((await post(ownerToken, { effectiveAt: "now", reviewedSource: await reviewedPayer() })).statusCode).toBe(200);
            expect(fetchImpl.mock.calls.some(([input, init]) => new URL(String(input)).pathname === "/v1/subscriptions/polar-live" && init?.method === "PATCH")).toBe(true);
            expect(await db.planGrant.count({ where: { accountId: target.id } })).toBe(0);
            const readPlan = async () => {
                const response = await app.inject({ url: "/v1/account/plan",
                    headers: { authorization: `Bearer ${await token(target.id)}` } });
                expect(response.statusCode, response.body).toBe(200);
                return AccountPlanResponseV1Schema.parse(response.json()).plan;
            };
            const resync = async () => {
                const response = await app.inject({ method: "POST", url: "/v1/home/billing/resync",
                    headers: { authorization: `Bearer ${ownerToken}` }, payload: { accountId: target.id } });
                expect(response.statusCode, response.body).toBe(200);
            };
            expect(await readPlan()).toMatchObject({ id: "pro", renews: true });
            const request = { planId: "plus", effectiveAt: "renewal", reviewedSource: await reviewedPayer() };
            // The Home applies the first request, but this client never consumes its response.
            productWrites.length = 0;
            const beforeSchedule = (await db.accountChange.findFirstOrThrow({
                where: { accountId: target.id, entityId: ACCOUNT_PLAN_CHANGE_ENTITY_ID },
            })).cursor;
            await post(ownerToken, request);
            expect(pendingProduct).toBe(plusProduct);
            expect.soft(await readPlan()).toMatchObject({ id: "pro", nextPlan: { planId: "plus", interval: "month" } });
            const reopened = await app.inject({ method: "POST", url: "/v1/home/billing/people/get",
                headers: { authorization: `Bearer ${await token(owner.id)}` }, payload: { accountId: target.id } });
            expect(reopened.statusCode, reopened.body).toBe(200);
            expect.soft(HomeBillingPersonGetResultV1Schema.parse(reopened.json()).providerPlans)
                .toMatchObject([{ planId: "pro", nextPlan: { planId: "plus", interval: "month" } }]);
            const afterSchedule = (await db.accountChange.findFirstOrThrow({
                where: { accountId: target.id, entityId: ACCOUNT_PLAN_CHANGE_ENTITY_ID },
            })).cursor;
            expect.soft(afterSchedule).toBeGreaterThan(beforeSchedule);
            expect((await post(await token(owner.id), request)).statusCode).toBe(200);
            expect.soft(productWrites).toEqual([{ product_id: plusProduct, proration_behavior: "next_period" }]);
            expect((await post(ownerToken, { ...request, effectiveAt: "now" })).statusCode).toBe(200);
            expect(liveProduct).toBe(plusProduct);
            expect(pendingProduct).toBeNull();

            liveProduct = yearlyPlusProduct;
            const nextRenewal = Date.now() + 30 * 86_400_000;
            endsAt = new Date(nextRenewal).toISOString();
            await resync();
            expect(await readPlan()).toMatchObject({ id: "plus", interval: "year", endsAt: nextRenewal });
            // Replace an outstanding same-tier interval switch with the Home's scheduled tier change.
            pendingProduct = plusProduct;
            await resync();
            expect(await readPlan()).toMatchObject({ id: "plus", interval: "year", nextInterval: "month" });
            expect((await post(ownerToken, { effectiveAt: "renewal", reviewedSource: await reviewedPayer() })).statusCode).toBe(200);
            expect(pendingProduct).toBe(proProduct);
            expect.soft(await readPlan()).toMatchObject({ id: "plus", interval: "year", endsAt: nextRenewal,
                nextPlan: { planId: "pro", interval: "month" } });
            expect(await readPlan()).not.toHaveProperty("nextInterval");
            // Polar advances the billed product and period.
            liveProduct = proProduct;
            liveKind = "pro";
            pendingProduct = null;
            const followingRenewal = nextRenewal + 31 * 86_400_000;
            endsAt = new Date(followingRenewal).toISOString();
            await resync();
            const settled = await readPlan();
            expect(settled).toMatchObject({ id: "pro", endsAt: followingRenewal });
            expect(settled).not.toHaveProperty("nextPlan");
            const grant = await db.planGrant.create({ data: {
                accountId: target.id, planId: "plus", source: "home_admin", startsAt: new Date(),
            } });
            const periodEnd = await app.inject({ method: "POST", url: "/v1/home/billing/plan/cancel",
                headers: { authorization: `Bearer ${await token(owner.id)}` },
                payload: { accountId: target.id, target: "polar", subscriptionId: "polar-live", timing: "period_end" },
            });
            expect(periodEnd.statusCode, periodEnd.body).toBe(200);
            expect(fetchImpl.mock.calls.some(([input, init]) => new URL(String(input)).pathname === "/v1/subscriptions/polar-live"
                && init?.method === "PATCH" && JSON.parse(String(init.body)).cancel_at_period_end === true)).toBe(true);
            const cancelled = await app.inject({ method: "POST", url: "/v1/home/billing/plan/cancel",
                headers: { authorization: `Bearer ${await token(owner.id)}` },
                payload: { accountId: target.id, target: "polar", subscriptionId: "polar-live", reason: "Owner correction", refundLastOrder: true },
            });
            expect(cancelled.statusCode).toBe(200);
            expect(cancelled.json()).toMatchObject({ kind: "polar", subscriptionId: "polar-live",
                refund: { status: "submitted", orderId, refundId: "polar-refund-last", amountCents: 1400, providerStatus: "pending" },
            });
            expect(fetchImpl.mock.calls.some(([input, init]) => new URL(String(input)).pathname === "/v1/subscriptions/polar-live" && init?.method === "DELETE")).toBe(true);
            expect(await db.planGrant.findUniqueOrThrow({ where: { id: grant.id }, select: { revokedAt: true } }))
                .toEqual({ revokedAt: null });
            expect(fetchImpl.mock.calls.filter(([input, init]) => new URL(String(input)).pathname === "/v1/refunds/" && init?.method === "POST")).toHaveLength(1);
            const refundRequest = fetchImpl.mock.calls.find(([input, init]) =>
                new URL(String(input)).pathname === "/v1/refunds/" && init?.method === "POST");
            expect(JSON.parse(String(refundRequest?.[1]?.body))).toMatchObject({ order_id: orderId, amount: 1200 });
            for (const providerStatus of [402, 409]) {
                rejectNextPatch = providerStatus;
                const rejected = await app.inject({ method: "POST", url: "/v1/home/billing/plan/set",
                    headers: { authorization: `Bearer ${await token(owner.id)}` },
                    payload: { accountId: target.id, planId: "plus", effectiveAt: "now", reviewedSource: await reviewedPayer() },
                });
                expect(rejected.statusCode).toBe(providerStatus === 402 ? 402 : 409);
                expect(rejected.json()).toEqual({ error: "home_billing_provider_rejected", providerStatus });
            }
        } finally {
            globalThis.fetch = originalFetch;
            vi.unstubAllEnvs();
            await app.close();
            if (savedConfig === undefined) delete process.env.HAPPIER_PLANS__CONFIG;
            else process.env.HAPPIER_PLANS__CONFIG = savedConfig;
            if (savedToken === undefined) delete process.env.POLAR_ACCESS_TOKEN;
            else process.env.POLAR_ACCESS_TOKEN = savedToken;
        }
    });
    it("only the Home owner can resync another person from Billing", async () => {
        vi.stubEnv("HAPPIER_PLANS__CONFIG", JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1));
        vi.stubEnv("POLAR_ACCESS_TOKEN", "");
        vi.stubEnv("POLAR_SERVER", "sandbox");
        vi.stubEnv("REVENUECAT_SECRET_KEY", "");
        const app = Fastify({ logger: false });
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        const typed = app.withTypeProvider<ZodTypeProvider>();
        enableAuthentication(typed);
        homeGovernanceRoutes(typed);
        try {
            const owner = await db.account.create({ data: { publicKey: "billing-resync-owner", homeRole: "owner", encryptionMode: "plain" } });
            const other = await db.account.create({ data: { publicKey: "billing-resync-other", homeRole: "member", encryptionMode: "plain" } });
            const target = await db.account.create({ data: { publicKey: "billing-resync-target", encryptionMode: "plain" } });
            const token = (accountId: string) => auth.createToken(accountId, undefined, { signIn: { none: "readiness" },
                kind: "account", authority: "present_user",
                authenticationEvidence: [{ kind: "home_method", methodId: "key_challenge" }],
            });
            const post = (bearer: string) => app.inject({ method: "POST", url: "/v1/home/billing/resync",
                headers: { authorization: `Bearer ${bearer}` }, payload: { accountId: target.id },
            });
            const ownerToken = await token(owner.id);
            const unavailable = await post(ownerToken);
            expect(unavailable.statusCode).toBe(503);
            expect(unavailable.json()).toEqual({ error: "home_billing_provider_unavailable" });

            vi.stubEnv("POLAR_ACCESS_TOKEN", "fixture-token");
            const refreshed: Array<{ ref: string; path: string }> = [];
            vi.stubGlobal("fetch", async (input: string | URL | Request) => {
                const url = new URL(input instanceof Request ? input.url : input);
                const ref = url.searchParams.get("metadata[reference_id]");
                if (!ref) throw new Error("Expected an Account-scoped provider read");
                refreshed.push({ ref, path: url.pathname.replace(/\/$/, "") });
                return Response.json({ items: [], pagination: { total_count: 0, max_page: 1 } });
            });
            const denied = await post(await token(other.id));
            expect(denied.statusCode).toBe(403);
            expect(denied.json()).toEqual({ error: "home_governance_forbidden" });
            expect(refreshed).toEqual([]);

            const resynced = await post(ownerToken);
            expect(resynced.statusCode, resynced.body).toBe(200);
            expect(resynced.json()).toEqual({ changed: false });
            expect(refreshed).toEqual(expect.arrayContaining([
                { ref: target.id, path: "/v1/subscriptions" },
                { ref: target.id, path: "/v1/orders" },
            ]));
            expect(refreshed).toHaveLength(2);
        } finally {
            await app.close();
            vi.unstubAllGlobals();
            vi.unstubAllEnvs();
        }
    });

    it("the owner adjusts purchased voice credits with a stable movement key", async () => {
        const saved = process.env.HAPPIER_PLANS__CONFIG;
        process.env.HAPPIER_PLANS__CONFIG = JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1);
        const app = Fastify({ logger: false });
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        const typed = app.withTypeProvider<ZodTypeProvider>();
        enableAuthentication(typed);
        homeGovernanceRoutes(typed);
        try {
            const owner = await db.account.create({ data: { publicKey: "billing-credit-owner", homeRole: "owner", encryptionMode: "plain" } });
            const other = await db.account.create({ data: { publicKey: "billing-credit-other", homeRole: "member", encryptionMode: "plain" } });
            const target = await db.account.create({ data: { publicKey: "billing-credit-target", encryptionMode: "plain" } });
            const token = (accountId: string) => auth.createToken(accountId, undefined, { signIn: { none: "readiness" },
                kind: "account", authority: "present_user",
                authenticationEvidence: [{ kind: "home_method", methodId: "key_challenge" }],
            });
            const post = (bearer: string) => app.inject({ method: "POST", url: "/v1/home/billing/credits/adjust",
                headers: { authorization: `Bearer ${bearer}` },
                payload: { accountId: target.id, meter: "voice_seconds", amount: 120, key: "support-120", reason: "Correction" },
            });
            expect((await post(await token(other.id))).json()).toEqual({ error: "home_governance_forbidden" });
            expect((await post(await token(owner.id))).json()).toMatchObject({ balance: 120 });
            expect((await post(await token(owner.id))).json()).toMatchObject({ balance: 120 });
            expect(await db.homeAdministrationEvent.count({ where: {
                action: "billing.credits.adjust", targetId: target.id,
            } })).toBe(1);
        } finally {
            await app.close();
            if (saved === undefined) delete process.env.HAPPIER_PLANS__CONFIG;
            else process.env.HAPPIER_PLANS__CONFIG = saved;
        }
    });

    it.each([
        { provider: null, providerPlan: null, effectiveSource: "manual", grant: "pro" },
        { provider: "polar", providerPlan: "pro", effectiveSource: "polar", grant: "plus" },
        { provider: "app_store", providerPlan: "plus", effectiveSource: "manual", grant: "pro" },
    ] as const)("the owner cancels a manual grant with provider $provider", async ({ provider, providerPlan, effectiveSource, grant }) => {
        const saved = process.env.HAPPIER_PLANS__CONFIG;
        process.env.HAPPIER_PLANS__CONFIG = JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1);
        const app = Fastify({ logger: false });
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        const typed = app.withTypeProvider<ZodTypeProvider>();
        enableAuthentication(typed);
        homeGovernanceRoutes(typed);
        try {
            const owner = await db.account.create({ data: { publicKey: `billing-cancel-owner-${provider}`, homeRole: "owner", encryptionMode: "plain" } });
            const providerEndsAt = new Date(Date.now() + 86_400_000);
            const target = await db.account.create({ data: {
                publicKey: `billing-cancel-target-${provider}`, encryptionMode: "plain",
                plan: "pro", planSource: effectiveSource,
                ...(effectiveSource === "polar" && { planEndsAt: providerEndsAt, planRenews: true }),
            } });
            await db.planGrant.create({ data: { accountId: target.id, planId: grant, source: "home_admin", startsAt: new Date() } });
            if (provider) {
                await inTx(tx => writeProviderPlanCandidatesInTx(tx, target.id, [{
                    planId: providerPlan, source: provider, endsAt: providerEndsAt,
                    renews: true, voiceBillingBlocked: false,
                }]));
            }
            const token = await auth.createToken(owner.id, undefined, { signIn: { none: "readiness" },
                kind: "account", authority: "present_user",
                authenticationEvidence: [{ kind: "home_method", methodId: "key_challenge" }],
            });
            const readBillingPerson = () => app.inject({ method: "POST", url: "/v1/home/billing/people/get",
                headers: { authorization: `Bearer ${token}` }, payload: { accountId: target.id },
            });
            const billingPerson = await readBillingPerson();
            expect(billingPerson.statusCode, billingPerson.body).toBe(200);
            expect(billingPerson.json()).toMatchObject({
                effective: { planId: "pro", source: effectiveSource },
                manualGrant: { planId: grant, endsAt: null },
                ...(provider && { providerPlanAfterGrantEnds: providerPlan }),
            });
            const unsupportedRefund = await app.inject({ method: "POST", url: "/v1/home/billing/plan/cancel",
                headers: { authorization: `Bearer ${token}` },
                payload: { accountId: target.id, target: "grant", refundLastOrder: true },
            });
            expect(unsupportedRefund.statusCode).toBe(409);
            expect(unsupportedRefund.json()).toEqual({ error: "home_billing_operation_unsupported" });
            expect(await db.planGrant.count({ where: { accountId: target.id, revokedAt: null } })).toBe(1);
            const response = await app.inject({ method: "POST", url: "/v1/home/billing/plan/cancel",
                headers: { authorization: `Bearer ${token}` },
                payload: { accountId: target.id, target: "grant", reason: "Requested by member" },
            });
            expect(response.statusCode).toBe(200);
            expect(await db.planGrant.count({ where: { accountId: target.id, revokedAt: null } })).toBe(0);
            const billingPersonAfterCancellation = await readBillingPerson();
            expect(billingPersonAfterCancellation.statusCode, billingPersonAfterCancellation.body).toBe(200);
            expect(billingPersonAfterCancellation.json()).toMatchObject({ manualGrant: null });
            const effective = await db.account.findUniqueOrThrow({ where: { id: target.id } });
            expect(effective.planEndsAt).not.toBeNull();
            if (provider) expect(effective).toMatchObject({ plan: providerPlan, planSource: provider, planRenews: true, planEndsAt: providerEndsAt });
        } finally {
            await app.close();
            if (saved === undefined) delete process.env.HAPPIER_PLANS__CONFIG;
            else process.env.HAPPIER_PLANS__CONFIG = saved;
        }
    });

    it("the owner grants a current-period usage reset to one Account", async () => {
        const saved = process.env.HAPPIER_PLANS__CONFIG;
        process.env.HAPPIER_PLANS__CONFIG = JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1);
        const app = Fastify({ logger: false });
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        const typed = app.withTypeProvider<ZodTypeProvider>();
        enableAuthentication(typed);
        homeGovernanceRoutes(typed);
        try {
            const owner = await db.account.create({ data: { publicKey: "billing-reset-owner", homeRole: "owner", encryptionMode: "plain" } });
            const target = await db.account.create({ data: { publicKey: "billing-reset-target", encryptionMode: "plain" } });
            const token = await auth.createToken(owner.id, undefined, { signIn: { none: "readiness" },
                kind: "account", authority: "present_user",
                authenticationEvidence: [{ kind: "home_method", methodId: "key_challenge" }],
            });
            const give = (key: string) => app.inject({ method: "POST", url: "/v1/home/billing/reset/grant",
                headers: { authorization: `Bearer ${token}` },
                payload: { accountId: target.id, meter: "hosted_ingress_events", amount: 25_000, reason: "Outage", key },
            });
            const response = await give("initial-gift");
            expect(response.statusCode).toBe(200);
            expect(await db.usageGrant.count({ where: { accountId: target.id, meter: "hosted_ingress_events", status: "applied" } })).toBe(1);
            const team = await db.team.create({ data: { name: "Billing reset pooled Team", paidSeats: 2 } });
            await db.teamMembership.create({ data: { teamId: team.id, accountId: target.id,
                role: "member", status: "active" } });
            const personalReplay = await give("initial-gift");
            expect(personalReplay.statusCode).toBe(200);
            expect(personalReplay.json()).toEqual(response.json());
            const pooled = await give("pooled-gift");
            expect(pooled.statusCode).toBe(200);
            expect(pooled.json().grantId).not.toBe(response.json().grantId);
            const pooledReplay = await give("pooled-gift");
            expect(pooledReplay.statusCode).toBe(200);
            expect(pooledReplay.json()).toEqual(pooled.json());
            expect(await db.homeAdministrationEvent.count({ where: {
                targetId: target.id, action: "billing.reset.grant",
            } })).toBe(2);
            expect(await db.usageGrant.count({ where: { ownerKind: "team", ownerId: team.id,
                meter: "hosted_ingress_events", status: "applied" } })).toBe(1);
            const voice = await app.inject({ method: "POST", url: "/v1/home/billing/reset/grant",
                headers: { authorization: `Bearer ${token}` },
                payload: { accountId: target.id, meter: "voice_seconds", amount: 60 },
            });
            expect(voice.statusCode).toBe(200);
            expect(await db.usageGrant.count({ where: { ownerKind: "account", ownerId: target.id,
                meter: "voice_seconds", status: "applied" } })).toBe(1);
        } finally {
            await app.close();
            if (saved === undefined) delete process.env.HAPPIER_PLANS__CONFIG;
            else process.env.HAPPIER_PLANS__CONFIG = saved;
        }
    });

    it("the requester owner grants a non-payer Pro while another person cannot", async () => {
        const saved = process.env.HAPPIER_PLANS__CONFIG;
        process.env.HAPPIER_PLANS__CONFIG = JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1);
        const app = Fastify({ logger: false });
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        const typed = app.withTypeProvider<ZodTypeProvider>();
        enableAuthentication(typed);
        homeGovernanceRoutes(typed);
        try {
            const owner = await db.account.create({ data: { publicKey: "billing-mutation-owner", homeRole: "owner", encryptionMode: "plain" } });
            const outsider = await db.account.create({ data: { publicKey: "billing-mutation-outsider", homeRole: "member", encryptionMode: "plain" } });
            const target = await db.account.create({ data: { publicKey: "billing-mutation-target", encryptionMode: "plain" } });
            const token = (accountId: string) => auth.createToken(accountId, undefined, { signIn: { none: "readiness" },
                kind: "account", authority: "present_user",
                authenticationEvidence: [{ kind: "home_method", methodId: "key_challenge" }],
            });
            const post = (bearer: string) => app.inject({ method: "POST", url: "/v1/home/billing/plan/set",
                headers: { authorization: `Bearer ${bearer}` },
                payload: { accountId: target.id, planId: "pro", reason: "Support grant" },
            });
            expect((await post(await token(outsider.id))).json()).toEqual({ error: "home_governance_forbidden" });
            expect((await post(await token(owner.id))).statusCode).toBe(200);
            expect(await db.account.findUnique({ where: { id: target.id }, select: { plan: true, planSource: true } }))
                .toEqual({ plan: "pro", planSource: "manual" });
            const withoutReason = await db.account.create({ data: { publicKey: "billing-mutation-optional-note", encryptionMode: "plain" } });
            const optionalNote = await app.inject({ method: "POST", url: "/v1/home/billing/plan/set",
                headers: { authorization: `Bearer ${await token(owner.id)}` },
                payload: { accountId: withoutReason.id, planId: "pro" },
            });
            expect(optionalNote.statusCode).toBe(200);
        } finally {
            await app.close();
            if (saved === undefined) delete process.env.HAPPIER_PLANS__CONFIG;
            else process.env.HAPPIER_PLANS__CONFIG = saved;
        }
    });

    it("keeps a replacement Home grant when an owner ends the grant they previously reviewed", async () => {
        vi.stubEnv("HAPPIER_PLANS__CONFIG", JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1));
        const app = Fastify({ logger: false });
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        const typed = app.withTypeProvider<ZodTypeProvider>();
        enableAuthentication(typed);
        homeGovernanceRoutes(typed);
        try {
            const owner = await db.account.create({ data: { publicKey: "billing-grant-review-owner", homeRole: "owner", encryptionMode: "plain" } });
            const target = await db.account.create({ data: { publicKey: "billing-grant-review-target", encryptionMode: "plain" } });
            const token = await auth.createToken(owner.id, undefined, { signIn: { none: "readiness" },
                kind: "account", authority: "present_user",
                authenticationEvidence: [{ kind: "home_method", methodId: "key_challenge" }],
            });
            const post = (path: string, input: object = {}) => app.inject({
                method: "POST", url: `/v1/home/billing/${path}`, headers: { authorization: `Bearer ${token}` },
                payload: { accountId: target.id, ...input },
            });
            const set = async (planId: "plus" | "pro") => {
                const response = await post("plan/set", { planId });
                expect(response.statusCode, response.body).toBe(200);
                expect(response.json()).toMatchObject({ kind: "grant" });
                return response.json().grantId;
            };
            const read = async () => {
                const response = await post("people/get");
                expect(response.statusCode, response.body).toBe(200);
                return HomeBillingPersonGetResultV1Schema.parse(response.json());
            };
            const end = (grantId?: string) => post("plan/cancel", { target: "grant", grantId, reason: "End reviewed grant" });
            const audit = () => db.homeAdministrationEvent.findMany({
                where: { action: "billing.plan.cancel", targetKind: "account", targetId: target.id },
                select: { summary: true },
            });

            // An earlier App did not send the grant ID and can still end a grant.
            await set("plus");
            const legacy = await end();
            expect(legacy.statusCode, legacy.body).toBe(200);
            expect(HomeBillingPlanCancelResultV1Schema.parse(legacy.json())).toMatchObject({ kind: "grant", revoked: 1 });
            expect((await read()).manualGrant).toBeNull();

            const plusId = await set("plus");
            const reviewed = (await read()).manualGrant;
            expect(reviewed).toMatchObject({ planId: "plus" });
            const proId = await set("pro");
            expect(proId).not.toBe(plusId);
            const refused = await end(reviewed?.grantId);
            expect.soft(refused.statusCode, refused.body).toBe(409);
            expect.soft(refused.json()).toEqual({ error: "home_billing_plan_changed" });
            const replacement = await read();
            expect.soft(replacement.effective).toMatchObject({ planId: "pro", source: "manual", endsAt: null });
            expect.soft(await audit()).toEqual([{ summary: { reason: "End reviewed grant", revoked: 1 } }]);
            expect(reviewed?.grantId).toBe(plusId);
            expect(replacement.manualGrant).toMatchObject({ grantId: proId, planId: "pro" });

            const ended = await end(replacement.manualGrant?.grantId);
            expect(ended.statusCode, ended.body).toBe(200);
            expect(HomeBillingPlanCancelResultV1Schema.parse(ended.json())).toMatchObject({ kind: "grant", revoked: 1 });
            expect((await read()).manualGrant).toBeNull();
            expect(await audit()).toHaveLength(2);
        } finally {
            vi.unstubAllEnvs();
            await app.close();
        }
    });

    it.each(["same period", "next period"] as const)("completes an interrupted bulk reset in the admitted month (%s)", async (period) => {
        const provider = getDbProviderFromEnv(process.env, "sqlite");
        let mysql: import("mariadb").Connection | undefined;
        const removeInterruption = () => {
            if (provider === "mysql") return mysql?.query("DROP TRIGGER IF EXISTS interrupt_bulk_second_page");
            return provider === "postgres"
                ? db.$executeRaw`ALTER TABLE "UsageGrant" DROP CONSTRAINT IF EXISTS "interrupt_bulk_second_page"`
                : db.$executeRaw`DROP TRIGGER IF EXISTS interrupt_bulk_second_page`;
        };
        const saved = process.env.HAPPIER_PLANS__CONFIG;
        process.env.HAPPIER_PLANS__CONFIG = JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1);
        const app = Fastify({ logger: false });
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        const typed = app.withTypeProvider<ZodTypeProvider>();
        enableAuthentication(typed);
        homeGovernanceRoutes(typed);
        try {
            const admittedAt = new Date("2026-01-31T23:59:00Z");
            vi.useFakeTimers({ toFake: ["Date"] });
            vi.setSystemTime(admittedAt);
            const owner = await db.account.create({ data: {
                publicKey: `billing-bulk-month-owner-${period}`, homeRole: "owner", encryptionMode: "plain",
            } });
            const otherOwner = await db.account.create({ data: {
                publicKey: `billing-bulk-month-other-${period}`, homeRole: "owner", encryptionMode: "plain",
            } });
            const firstPage = Array.from({ length: USAGE_GRANT_BATCH_OWNER_CHUNK_SIZE }, (_, index) =>
                `billing-bulk-month-a-${String(index).padStart(3, "0")}`);
            const lastOwner = "billing-bulk-month-z";
            const source = "bulk_month_fixture";
            await db.account.createMany({ data: [...firstPage, lastOwner].map(id => ({
                id, publicKey: id, plan: "plus", planSource: source, encryptionMode: "plain",
            })) });
            if (provider === "sqlite") {
                await db.$executeRaw`CREATE TRIGGER interrupt_bulk_second_page BEFORE INSERT ON "UsageGrant"
                    WHEN NEW."ownerId" = 'billing-bulk-month-z'
                    BEGIN SELECT RAISE(ABORT, 'fixture interruption'); END`;
            } else if (provider === "mysql") {
                // MySQL needs the text protocol for trigger DDL. The harness has verified this disposable database URL.
                const { createConnection } = await import("mariadb");
                const url = new URL(process.env.HAPPIER_TEST_MYSQL_DATABASE_URL ?? "");
                url.protocol = "mariadb:";
                mysql = await createConnection(url.toString());
                await mysql.query(`CREATE TRIGGER interrupt_bulk_second_page BEFORE INSERT ON UsageGrant FOR EACH ROW
                    BEGIN
                        IF NEW.ownerId = 'billing-bulk-month-z' THEN
                            SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'fixture interruption';
                        END IF;
                    END`);
            } else {
                await db.$executeRaw`ALTER TABLE "UsageGrant" ADD CONSTRAINT "interrupt_bulk_second_page"
                    CHECK ("ownerId" <> 'billing-bulk-month-z')`;
            }
            const issueToken = (accountId: string) => auth.createToken(accountId, undefined, { signIn: { none: "readiness" },
                kind: "account", authority: "present_user",
                authenticationEvidence: [{ kind: "home_method", methodId: "key_challenge" }],
            });
            const token = await issueToken(owner.id);
            const batchId = `billing-bulk-month-resume-${period}`;
            const olderBatchId = "billing-bulk-month-older";
            const grant = { meter: "hosted_ingress_events", amount: 25_000 };
            const filter = { source };
            const note = "Outage recovery";
            const post = (action: "apply" | "preview", payload: object, bearer = token) => app.inject({
                method: "POST", url: `/v1/home/billing/bulk/${action}`,
                headers: { authorization: `Bearer ${bearer}` }, payload,
            });
            const apply = (id = batchId, resumedGrant = grant, resumedNote = note) =>
                post("apply", { batchId: id, filter, grant: resumedGrant, note: resumedNote });
            const preview = async (selection = filter, meter = grant.meter, bearer = token) => {
                const reply = await post("preview", { filter: selection, grant: { meter, amount: 1 } }, bearer);
                expect(reply.statusCode, reply.body).toBe(200);
                return HomeBillingBulkPreviewResultV1Schema.parse(reply.json());
            };
            expect((await apply()).statusCode).toBe(500);
            expect(await db.usageGrant.count({ where: { batchId } })).toBe(firstPage.length);
            expect(await db.usageGrantBatch.findUnique({ where: { id: batchId }, select: { cursor: true } }))
                .toEqual({ cursor: firstPage.at(-1) });
            await removeInterruption();
            const expectedOwners = [...firstPage, lastOwner];
            const grantedOwners = (id: string) => db.usageGrant.findMany({
                where: { batchId: id }, select: { ownerId: true, amount: true }, orderBy: { ownerId: "asc" },
            });
            const expectedGrants = expectedOwners.map(ownerId => ({ ownerId, amount: grant.amount }));
            let complete;
            if (period === "same period") {
                await db.usageGrantBatch.create({ data: {
                    id: olderBatchId, meter: grant.meter, amount: 1, status: "running",
                    selection: { filter }, issuedByAccountId: owner.id, createdAt: new Date("2026-01-15T12:00:00Z"),
                } });
                expect(await preview(filter, grant.meter, await issueToken(otherOwner.id))).toEqual({ matchCount: expectedOwners.length });
                expect(await preview({ source: "other_source" })).toEqual({ matchCount: 0 });
                expect(await preview(filter, "analytics_events")).toEqual({ matchCount: expectedOwners.length });
                const reopened = await preview();
                expect(reopened).toEqual({ matchCount: expectedOwners.length, unfinished: { batchId, amount: grant.amount, note } });
                await db.usageGrantBatch.delete({ where: { id: olderBatchId } });
                const unfinished = reopened.unfinished!;
                complete = await apply(unfinished.batchId, { meter: grant.meter, amount: unfinished.amount }, unfinished.note);
            } else {
                vi.setSystemTime(new Date("2026-02-01T00:01:00Z"));
                expect(await preview()).toEqual({ matchCount: expectedOwners.length });
                complete = await apply();
            }
            expect(complete.statusCode, complete.body).toBe(200);
            const receipt = HomeBillingBulkApplyResultV1Schema.parse(complete.json());
            expect(receipt).toEqual({ batchId, affectedCount: expectedOwners.length });
            expect(await db.usageGrant.findMany({ where: { batchId, ownerId: lastOwner }, select: { period: true, expiresAt: true } }))
                .toEqual([{ period: formatUtcUsagePeriod(admittedAt), expiresAt: new Date("2026-02-01T00:00:00Z") }]);
            expect((await apply()).json()).toEqual(receipt);
            expect(await grantedOwners(batchId)).toEqual(expectedGrants);
            if (period === "same period") {
                expect(await preview()).toEqual({ matchCount: expectedOwners.length });
                const nextBatchId = "billing-bulk-month-repeat";
                const repeat = await apply(nextBatchId);
                expect(repeat.statusCode, repeat.body).toBe(200);
                expect(HomeBillingBulkApplyResultV1Schema.parse(repeat.json()))
                    .toEqual({ batchId: nextBatchId, affectedCount: expectedOwners.length });
                expect(await grantedOwners(nextBatchId)).toEqual(expectedGrants);
            }
        } finally {
            vi.useRealTimers();
            try {
                await removeInterruption();
            } finally {
                await mysql?.end();
                await app.close();
                const ids = await db.usageGrantBatch.findMany({
                    where: { id: { startsWith: "billing-bulk-month-" } }, select: { id: true },
                });
                await db.usageGrant.deleteMany({ where: { batchId: { in: ids.map(({ id }) => id) } } });
                await db.usageGrantBatch.deleteMany({ where: { id: { in: ids.map(({ id }) => id) } } });
                await db.account.deleteMany({ where: { publicKey: { startsWith: "billing-bulk-month-" } } });
            }
            if (saved === undefined) delete process.env.HAPPIER_PLANS__CONFIG;
            else process.env.HAPPIER_PLANS__CONFIG = saved;
        }
    });

    it("previews and applies the whole filtered selection with one batch audit event", async () => {
        const saved = process.env.HAPPIER_PLANS__CONFIG;
        process.env.HAPPIER_PLANS__CONFIG = JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1);
        const app = Fastify({ logger: false });
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        const typed = app.withTypeProvider<ZodTypeProvider>();
        enableAuthentication(typed);
        homeGovernanceRoutes(typed);
        try {
            const owner = await db.account.create({ data: {
                publicKey: "billing-bulk-owner", homeRole: "owner", encryptionMode: "plain",
            } });
            const outsider = await db.account.create({ data: {
                publicKey: "billing-bulk-outsider", homeRole: "member", encryptionMode: "plain",
            } });
            await db.account.createMany({ data: Array.from({ length: 5 }, (_, i) => ({
                publicKey: `billing-bulk-${i}`, plan: "plus", planSource: "manual",
            })) });
            const token = await auth.createToken(owner.id, undefined, { signIn: { none: "readiness" },
                kind: "account", authority: "present_user",
                authenticationEvidence: [{ kind: "home_method", methodId: "key_challenge" }],
            });
            const payload = { filter: { planId: "plus", source: "manual" },
                grant: { meter: "hosted_ingress_events", amount: 25_000 }, note: "Outage recovery" };
            const applyPayload = { ...payload, batchId: "billing-bulk-batch-one" };
            const post = (action: "preview" | "apply") => app.inject({
                method: "POST", url: `/v1/home/billing/bulk/${action}`,
                headers: { authorization: `Bearer ${token}` }, payload: action === "apply" ? applyPayload : payload,
            });
            const initialAuditCount = await db.homeAdministrationEvent.count({ where: { action: "billing.bulk.apply" } });
            expect((await post("preview")).json()).toMatchObject({ matchCount: 5 });
            const missingKey = await app.inject({ method: "POST", url: "/v1/home/billing/bulk/apply",
                headers: { authorization: `Bearer ${token}` }, payload,
            });
            expect(missingKey.statusCode).toBe(400);
            const outsiderToken = await auth.createToken(outsider.id, undefined, { signIn: { none: "readiness" },
                kind: "account", authority: "present_user",
                authenticationEvidence: [{ kind: "home_method", methodId: "key_challenge" }],
            });
            const denied = await app.inject({ method: "POST", url: "/v1/home/billing/bulk/apply",
                headers: { authorization: `Bearer ${outsiderToken}` }, payload: applyPayload,
            });
            expect(denied.json()).toEqual({ error: "home_governance_forbidden" });
            const hiddenMeter = await app.inject({ method: "POST", url: "/v1/home/billing/bulk/apply",
                headers: { authorization: `Bearer ${outsiderToken}` },
                payload: { ...applyPayload, grant: { ...applyPayload.grant, meter: "not_a_meter" } },
            });
            expect(hiddenMeter.json()).toEqual({ error: "home_governance_forbidden" });
            const applied = await post("apply");
            expect(applied.statusCode, applied.body).toBe(200);
            const result = HomeBillingBulkApplyResultV1Schema.parse(applied.json());
            expect(result).toEqual({ batchId: applyPayload.batchId, affectedCount: 5 });
            const replay = await app.inject({ method: "POST", url: "/v1/home/billing/bulk/apply",
                headers: { authorization: `Bearer ${token}` },
                payload: applyPayload,
            });
            expect(replay.statusCode, replay.body).toBe(200);
            expect(replay.json()).toEqual(result);
            expect(await db.usageGrant.count({ where: { batchId: applyPayload.batchId } })).toBe(5);
            const conflicting = await app.inject({ method: "POST", url: "/v1/home/billing/bulk/apply",
                headers: { authorization: `Bearer ${token}` },
                payload: { ...applyPayload, grant: { ...applyPayload.grant, amount: 25_001 } },
            });
            expect(conflicting.statusCode).toBe(409);
            expect(conflicting.json()).toEqual({ error: "home_billing_batch_conflict" });
            const changedSelection = await app.inject({ method: "POST", url: "/v1/home/billing/bulk/apply",
                headers: { authorization: `Bearer ${token}` },
                payload: { ...applyPayload, filter: { planId: "pro", source: "manual" } },
            });
            expect(changedSelection.statusCode).toBe(409);
            expect(changedSelection.json()).toEqual({ error: "home_billing_batch_conflict" });
            expect(await db.homeAdministrationEvent.count({ where: { action: "billing.bulk.apply" } })).toBe(initialAuditCount + 1);

            // Resume a batch whose first chunk was committed before its response was lost.
            const crossIds = Array.from({ length: 79 }, (_, i) => `billing-bulk-cross-${String(i).padStart(3, "0")}`);
            await db.account.createMany({ data: crossIds.map((id) => ({
                id, publicKey: id, plan: "plus", planSource: "bulk_fixture",
            })) });
            const team = await db.team.create({ data: { name: "Billing bulk shared Team", paidSeats: 2 } });
            await db.teamMembership.createMany({ data: [crossIds[0]!, crossIds.at(-1)!].map((accountId) => ({
                teamId: team.id, accountId, role: "member", status: "active",
            })) });
            const crossPayload = { ...payload, batchId: "billing-bulk-batch-cross", filter: { source: "bulk_fixture" } };
            const firstOwners = crossIds.slice(1, 1 + USAGE_GRANT_BATCH_OWNER_CHUNK_SIZE);
            await db.usageGrantBatch.create({ data: {
                id: crossPayload.batchId, meter: payload.grant.meter, amount: payload.grant.amount,
                status: "running", cursor: firstOwners.at(-1), issuedByAccountId: owner.id,
                // JSON stores may return fields in a different order than the request.
                selection: { note: crossPayload.note, filter: crossPayload.filter },
            } });
            await inTx((tx) => applyUsageGrantsInTx(tx, {
                owners: firstOwners.map((ownerId) => ({ ownerKind: "account" as const, ownerId })),
                meter: "hosted_ingress_events", amount: payload.grant.amount, now: new Date(),
                batchId: crossPayload.batchId,
            }));
            expect(await db.homeAdministrationEvent.count({ where: { action: "billing.bulk.apply" } })).toBe(initialAuditCount + 1);
            const cross = await app.inject({ method: "POST", url: "/v1/home/billing/bulk/apply",
                headers: { authorization: `Bearer ${token}` },
                payload: crossPayload,
            });
            expect(cross.statusCode, cross.body).toBe(200);
            expect(cross.json().affectedCount).toBe(77);
            expect(await db.usageGrant.count({ where: { batchId: cross.json().batchId, ownerKind: "team", ownerId: team.id } })).toBe(0);
            expect(await db.homeAdministrationEvent.count({ where: { action: "billing.bulk.apply" } })).toBe(initialAuditCount + 2);
            const crossReplay = await app.inject({ method: "POST", url: "/v1/home/billing/bulk/apply",
                headers: { authorization: `Bearer ${token}` }, payload: crossPayload,
            });
            expect(crossReplay.json().affectedCount).toBe(77);
            expect(await db.homeAdministrationEvent.count({ where: { action: "billing.bulk.apply" } })).toBe(initialAuditCount + 2);

            const nearIds = ['billing-bulk-near-low', 'billing-bulk-near-high'];
            await db.account.createMany({ data: nearIds.map(id => ({
                id, publicKey: id, plan: 'plus', planSource: 'bulk_near_fixture',
            })) });
            await db.hostedUsageBucket.createMany({ data: nearIds.map((ownerId, index) => ({
                ownerKind: 'account', ownerId, period: formatUtcUsagePeriod(new Date()),
                metric: 'hosted_ingress_events', reserved: index === 0 ? 3_999 : 4_200, settled: 0,
            })) });
            const nearPayload = { ...payload, filter: { planId: 'plus', source: 'bulk_near_fixture', nearLimit: true } };
            const nearPreview = await app.inject({ method: 'POST', url: '/v1/home/billing/bulk/preview',
                headers: { authorization: `Bearer ${token}` }, payload: nearPayload,
            });
            expect(nearPreview.statusCode, nearPreview.body).toBe(200);
            expect(nearPreview.json()).toEqual({ matchCount: 1 });
            const nearApplied = await app.inject({ method: 'POST', url: '/v1/home/billing/bulk/apply',
                headers: { authorization: `Bearer ${token}` }, payload: { ...nearPayload, batchId: 'bulk-near-limit' },
            });
            expect(nearApplied.statusCode, nearApplied.body).toBe(200);
            expect(nearApplied.json()).toEqual({ batchId: 'bulk-near-limit', affectedCount: 1 });
            expect(await db.usageGrant.findMany({ where: { batchId: 'bulk-near-limit' }, select: { ownerId: true } }))
                .toEqual([{ ownerId: nearIds[1] }]);
        } finally {
            await app.close();
            if (saved === undefined) delete process.env.HAPPIER_PLANS__CONFIG;
            else process.env.HAPPIER_PLANS__CONFIG = saved;
        }
    });

    it.each([
        { operation: "set", write: "PATCH", status: 200 },
        { operation: "cancel", write: "DELETE", status: 200 },
        { operation: "schedule-cancel", write: "PATCH", status: 200 },
        { operation: "customer-change", write: "PATCH", status: 200 },
        { operation: "customer-unconfirmed", write: "PATCH", status: 503, error: "plan_change_unconfirmed" },
        { operation: "plan_ending", status: 409, error: "plan_ending" },
        { operation: "plan_changed", status: 409, error: "plan_changed" },
        { operation: "unchanged", status: 200 },
    ] as const)("marks provider facts on readback failure only after a write ($operation)", async test => {
        const { operation } = test;
        const write = "write" in test ? test.write : undefined;
        const customerChange = operation !== "set" && operation !== "cancel" && operation !== "schedule-cancel";
        const plusProduct = "897b5f06-d925-45a8-8de7-af2815372d11";
        const proProduct = "897b5f06-d925-45a8-8de7-af2815372d12";
        vi.stubEnv("HAPPIER_PLANS__CONFIG", JSON.stringify({ ...HAPPIER_CLOUD_PLANS_CONFIG_V1,
            plans: HAPPIER_CLOUD_PLANS_CONFIG_V1.plans.map(plan => ({ ...plan,
                prices: plan.prices.map(price => ({ ...price, polarProductId: plan.id === "plus" ? plusProduct : proProduct })),
            })),
        }));
        vi.stubEnv("POLAR_ACCESS_TOKEN", "test-token");
        const app = Fastify({ logger: false });
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        const typed = app.withTypeProvider<ZodTypeProvider>();
        enableAuthentication(typed);
        homeGovernanceRoutes(typed);
        registerAccountPlanRoute(typed);
        const prefix = `000-reconcile-${operation}`;
        const endsAt = Date.now() + 86_400_000;
        const targetId = operation === "set" ? "00000000-0000-4000-8000-000000000001" : "00000000-0000-4000-8000-000000000002";
        const subscription = {
            id: `${prefix}-subscription`, status: "active", product_id: plusProduct,
            recurring_interval: "month", recurring_interval_count: 1,
            product: { metadata: { happier_kind: "plus", happier_interval: "month" } },
            current_period_end: new Date(endsAt).toISOString(), cancel_at_period_end: operation === "plan_ending",
            metadata: { reference_id: "" },
        };
        let mutationConfirmed = false;
        let subscriptionReads = 0;
        let failedRead = false;
        const calls: string[] = [];
        const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
            const path = new URL(String(input)).pathname;
            calls.push(`${init?.method ?? "GET"} ${path}`);
            if (path === "/v1/subscriptions/") {
                subscriptionReads++;
                if (subscriptionReads === 2) {
                    failedRead = true;
                    return new Response(null, { status: 503 });
                }
                const items = operation === "cancel" && mutationConfirmed ? [] : [subscription];
                return Response.json({ items, pagination: { max_page: 1, total_count: items.length } });
            }
            if (path === `/v1/subscriptions/${subscription.id}` && init?.method === "PATCH") {
                mutationConfirmed = true;
                if (operation === "schedule-cancel") {
                    expect(JSON.parse(String(init.body))).toEqual({ cancel_at_period_end: true });
                    subscription.cancel_at_period_end = true;
                } else {
                    subscription.product_id = proProduct;
                    subscription.product.metadata.happier_kind = "pro";
                }
                if (operation === "customer-unconfirmed") return new Response(null, { status: 503 });
                return Response.json(subscription);
            }
            if (path === `/v1/subscriptions/${subscription.id}` && init?.method === "DELETE") {
                mutationConfirmed = true;
                return new Response(null, { status: 204 });
            }
            if (path === "/v1/orders/") return Response.json({ items: [], pagination: { max_page: 1, total_count: 0 } });
            throw new Error(`unexpected Polar call: ${path}`);
        });
        const originalFetch = globalThis.fetch;
        globalThis.fetch = fetchImpl;
        try {
            billingRoutes(typed);
            const owner = await db.account.create({ data: {
                publicKey: `${prefix}-owner`, homeRole: "owner", encryptionMode: "plain",
            } });
            const target = await db.account.create({ data: {
                id: targetId, publicKey: `${prefix}-target`, encryptionMode: "plain", plan: "plus", planSource: "polar",
                planEndsAt: new Date(endsAt), planRenews: true,
            } });
            subscription.metadata.reference_id = target.id;
            await inTx(tx => writeProviderPlanCandidatesInTx(tx, target.id, [{
                planId: "plus", source: "polar", interval: "month", subscriptionId: subscription.id,
                endsAt: new Date(endsAt), renews: true, voiceBillingBlocked: false,
            }], true));
            const token = await auth.createToken(owner.id, undefined, { signIn: { none: "readiness" },
                kind: "account", authority: "present_user",
                authenticationEvidence: [{ kind: "home_method", methodId: "key_challenge" }],
            });
            const readPerson = () => app.inject({ method: "POST", url: "/v1/home/billing/people/get",
                headers: { authorization: `Bearer ${token}` }, payload: { accountId: target.id },
            });
            const before = await readPerson();
            expect(before.statusCode, before.body).toBe(200);
            expect(before.json()).toMatchObject({ providerFactsVerified: true, providerPlans: [{ planId: "plus" }] });
            const customerToken = await auth.createToken(target.id, undefined, { signIn: { none: "readiness" },
                kind: "account", authority: "present_user",
                authenticationEvidence: [{ kind: "home_method", methodId: "key_challenge" }],
            });
            const customerHeaders = { authorization: `Bearer ${customerToken}` };
            const readPlan = async () => {
                const result = await app.inject({ url: "/v1/account/plan", headers: customerHeaders });
                expect(result.statusCode, result.body).toBe(200);
                return AccountPlanResponseV1Schema.parse(result.json()).plan;
            };
            const mutation = customerChange
                ? await app.inject({ method: "POST", url: BILLING_PLAN_CHANGE_PATH_V1, headers: customerHeaders, payload: {
                    offerId: operation === "unchanged" ? "plus" : "pro", reviewedSource: {
                        subscriptionId: operation === "plan_changed" ? "previous-subscription" : subscription.id,
                        planId: "plus", interval: "month", endsAt, renews: operation !== "plan_ending",
                    },
                } })
                : operation === "set"
                ? await app.inject({ method: "POST", url: "/v1/home/billing/plan/set",
                    headers: { authorization: `Bearer ${token}` }, payload: { accountId: target.id, planId: "pro", reason: "operator_request",
                        effectiveAt: "now", reviewedSource: { subscriptionId: subscription.id, planId: "plus", interval: "month", endsAt, renews: true } } })
                : await app.inject({ method: "POST", url: "/v1/home/billing/plan/cancel",
                    headers: { authorization: `Bearer ${token}` }, payload: { accountId: target.id, subscriptionId: subscription.id,
                        refundLastOrder: false, ...(operation === "schedule-cancel" && { timing: "period_end" }) } });
            expect(mutation.statusCode, mutation.body).toBe(test.status);
            if ("error" in test) {
                expect(mutation.json()).toEqual({ error: test.error });
            } else if (customerChange) {
                expect(BillingPlanChangeResultV1Schema.parse(mutation.json())).toEqual({ status: write ? "changed" : "unchanged" });
            } else {
                expect(mutation.json()).toMatchObject({ kind: "polar" });
            }
            expect(calls.filter(call => call.startsWith("PATCH ") || call.startsWith("DELETE "))).toEqual(
                write ? [`${write} /v1/subscriptions/${subscription.id}`] : [],
            );
            expect(failedRead, calls.join(", ")).toBe(true);
            if (operation === "schedule-cancel") {
                expect(await readPlan()).toMatchObject({ id: "plus", source: "polar", renews: false, endsAt });
            } else if (operation !== "cancel") {
                const expectedPlan = operation === "customer-change" || operation === "set" ? "pro" : "plus";
                expect(await readPlan()).toMatchObject({ id: expectedPlan, source: "polar" });
            }
            const second = await readPerson();
            expect(second.statusCode, second.body).toBe(200);
            expect(second.json()).toMatchObject(write
                ? { providerFactsVerified: false, providerPlans: [] }
                : { providerFactsVerified: true, providerPlans: [{ planId: "plus" }] });
            if (!write) return;
            const queue = await app.inject({ method: "POST", url: "/v1/home/billing/queue/list",
                headers: { authorization: `Bearer ${token}` }, payload: { issue: "provider_recovery", limit: 100 },
            });
            expect(queue.statusCode, queue.body).toBe(200);
            expect(queue.json().items).toEqual(expect.arrayContaining([
                expect.objectContaining({ accountId: target.id, provider: expect.objectContaining({ state: "recovery_needed" }), issueReasons: expect.arrayContaining(["provider_recovery"]) }),
            ]));
            const recovered = await app.inject({ method: "POST", url: "/v1/home/billing/resync",
                headers: { authorization: `Bearer ${token}` }, payload: { accountId: target.id },
            });
            expect(recovered.statusCode, recovered.body).toBe(200);
            expect(recovered.json()).toEqual({ changed: true });
            const after = await readPerson();
            expect(after.statusCode, after.body).toBe(200);
            expect(after.json()).toMatchObject({ providerFactsVerified: true,
                providerPlans: operation === "cancel" ? []
                    : operation === "schedule-cancel" ? [{ planId: "plus", renews: false }] : [{ planId: "pro" }], });
            if (customerChange) expect(await readPlan()).toMatchObject({ id: "pro", source: "polar" });
        } finally {
            globalThis.fetch = originalFetch;
            vi.unstubAllEnvs();
            await app.close();
            await db.account.deleteMany({ where: { publicKey: { startsWith: prefix } } });
        }
    });

});
