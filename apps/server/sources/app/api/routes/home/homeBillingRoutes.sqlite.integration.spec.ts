import Fastify from "fastify";
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from "fastify-type-provider-zod";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { HAPPIER_CLOUD_PLANS_CONFIG_V1 } from "@happier-dev/protocol/plans/happierCloudPlansCatalog";
import { HomeBillingPersonGetResultV1Schema, HomeBillingQueueListResultV1Schema } from "@happier-dev/protocol/home/governance";
import { HomeEconomicsOverviewV1Schema } from "@happier-dev/protocol/home/economics";

import { auth } from "@/app/auth/auth";
import { registerHomeEconomicsRoutes } from "@/app/economics/homeEconomicsRoutes";
import { writeProviderPlanCandidatesInTx } from "@/app/billing/providerPlanCandidates";
import { formatUtcUsagePeriod } from "@/app/plans/hostedUsageBucket";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";
import { enableAuthentication } from "../../utils/enableAuthentication";
import { homeGovernanceRoutes } from "./homeGovernanceRoutes";

let harness: LightSqliteHarness;

async function actor(role: "owner" | "admin" | "member") {
    const account = await db.account.create({ data: {
        publicKey: `billing-${role}`, homeRole: role, encryptionMode: "plain",
    } });
    const token = await auth.createToken(account.id, undefined, { signIn: { none: "readiness" },
        kind: "account", authority: "present_user",
        authenticationEvidence: [{ kind: "home_method", methodId: "key_challenge" }],
    });
    return { account, token };
}

beforeAll(async () => {
    harness = await createLightSqliteHarness({
        tempDirPrefix: "happier-home-billing-route-", initAuth: true, initEncrypt: true, initFiles: true,
    });
});
afterAll(async () => { if (harness) await harness.close(); });

describe("Home Billing People route", () => {
    it("hides Home Billing and Economics when the Home only has base limits", async () => {
        const app = Fastify({ logger: false });
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        const typed = app.withTypeProvider<ZodTypeProvider>();
        enableAuthentication(typed);
        homeGovernanceRoutes(typed);
        registerHomeEconomicsRoutes(typed);
        const owner = await db.account.create({ data: {
            publicKey: "billing-base-limits-owner", homeRole: "owner", encryptionMode: "plain",
        } });
        const token = await auth.createToken(owner.id, undefined, { signIn: { none: "readiness" },
            kind: "account", authority: "present_user",
            authenticationEvidence: [{ kind: "home_method", methodId: "key_challenge" }],
        });
        const billing = () => app.inject({ method: "POST", url: "/v1/home/billing/queue/list",
            headers: { authorization: `Bearer ${token}` }, payload: { issuesOnly: false, limit: 1 } });
        const issueResetToken = () => app.inject({ method: "POST", url: "/v1/home/billing/reset/token/issue",
            headers: { authorization: `Bearer ${token}` }, payload: { accountId: owner.id, meter: "voice_seconds", amount: 1 } });
        const economics = () => app.inject({ method: "POST", url: "/v1/home/economics/overview",
            headers: { authorization: `Bearer ${token}` }, payload: { fromDay: "2026-02-01", toDay: "2026-02-02" } });
        try {
            vi.stubEnv("HAPPIER_PLANS__CONFIG", "cloud");
            HomeBillingQueueListResultV1Schema.parse((await billing()).json());
            HomeEconomicsOverviewV1Schema.parse((await economics()).json());
            vi.stubEnv("HAPPIER_SESSION_PINS__MAX", "20");
            vi.stubEnv("HAPPIER_PLANS__CONFIG", JSON.stringify({ v: 1, graceDays: 0, plans: [], teams: null, supporter: null }));
            const results = await Promise.all([billing(), issueResetToken(), economics()]);
            expect(results.map(response => response.statusCode)).toEqual([404, 404, 404]);
            expect(results.map(response => response.json())).toEqual([
                { error: "home_plans_unavailable" }, { error: "home_plans_unavailable" }, { error: "not_found" },
            ]);
        } finally {
            vi.unstubAllEnvs();
            await app.close();
        }
    });

    it("shows a seated Team member's effective plan in People, detail, and queue", async () => {
        const app = Fastify({ logger: false });
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        const typed = app.withTypeProvider<ZodTypeProvider>();
        enableAuthentication(typed);
        homeGovernanceRoutes(typed);
        const owner = await db.account.create({ data: {
            publicKey: "billing-team-effective-owner", homeRole: "owner", encryptionMode: "plain",
        } });
        const member = await db.account.create({ data: {
            publicKey: "billing-team-effective-member", plan: "plus", planSource: "manual", encryptionMode: "plain",
        } });
        const team = await db.team.create({ data: { name: "Billing effective Team", paidSeats: 1 } });
        await db.teamMembership.create({ data: {
            teamId: team.id, accountId: member.id, role: "member", status: "active",
        } });
        const token = await auth.createToken(owner.id, undefined, { signIn: { none: "readiness" },
            kind: "account", authority: "present_user",
            authenticationEvidence: [{ kind: "home_method", methodId: "key_challenge" }],
        });
        const saved = process.env.HAPPIER_PLANS__CONFIG;
        process.env.HAPPIER_PLANS__CONFIG = JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1);
        try {
            const post = (path: string, payload: Record<string, unknown>) => app.inject({ method: "POST", url: path,
                headers: { authorization: `Bearer ${token}` }, payload,
            });
            const people = await post("/v1/home/billing/people/list", { filter: { planId: "pro", source: "team" } });
            expect(people.statusCode).toBe(200);
            expect(people.json().items).toContainEqual(expect.objectContaining({
                accountId: member.id, planId: "pro", source: "team",
            }));
            const detail = await post("/v1/home/billing/people/get", { accountId: member.id });
            expect(detail.statusCode).toBe(200);
            const person = HomeBillingPersonGetResultV1Schema.parse(detail.json());
            expect(person.effective).toMatchObject({ planId: "pro", source: "team" });
            expect(person.quota?.meters).toEqual(expect.arrayContaining([
                expect.objectContaining({ metric: "hosted_ingress_events", ownerKind: "team" }),
                expect.objectContaining({ metric: "voice_seconds", ownerKind: "account" }),
            ]));
            const queue = await post("/v1/home/billing/queue/list", { issuesOnly: false, limit: 100 });
            expect(queue.statusCode).toBe(200);
            expect(queue.json().items).toContainEqual(expect.objectContaining({
                accountId: member.id, planId: "pro", source: "team",
            }));
        } finally {
            if (saved === undefined) delete process.env.HAPPIER_PLANS__CONFIG;
            else process.env.HAPPIER_PLANS__CONFIG = saved;
            await app.close();
        }
    });

    it("shows unused Pro computer hours only while the person has that allowance", async () => {
        const app = Fastify({ logger: false });
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        const typed = app.withTypeProvider<ZodTypeProvider>();
        enableAuthentication(typed);
        homeGovernanceRoutes(typed);
        const proEndsAt = new Date("2026-03-15T12:00:00Z");
        const owner = await db.account.create({ data: {
            publicKey: "billing-compute-owner", homeRole: "owner", encryptionMode: "plain",
        } });
        const target = await db.account.create({ data: {
            publicKey: "billing-compute-person", encryptionMode: "plain",
            plan: "pro", planSource: "polar", planEndsAt: proEndsAt,
        } });
        vi.stubEnv("HAPPIER_PLANS__CONFIG", "cloud");
        vi.useFakeTimers({ toFake: ["Date"] });
        try {
            vi.setSystemTime(new Date("2026-03-15T11:00:00Z"));
            const token = await auth.createToken(owner.id, undefined, { signIn: { none: "readiness" },
                kind: "account", authority: "present_user",
                authenticationEvidence: [{ kind: "home_method", methodId: "key_challenge" }],
            });
            const readPerson = async () => {
                const response = await app.inject({ method: "POST", url: "/v1/home/billing/people/get",
                    headers: { authorization: `Bearer ${token}` }, payload: { accountId: target.id },
                });
                expect(response.statusCode).toBe(200);
                return HomeBillingPersonGetResultV1Schema.parse(response.json());
            };

            expect((await readPerson()).quota?.live).toMatchObject({
                sandboxIncludedMillicredits: 30_000, sandboxAvailableMillicredits: 30_000,
            });

            // Pro still names the history grace, but the person has no computer allowance.
            vi.setSystemTime(proEndsAt);
            const ended = await readPerson();
            expect(ended.effective).toMatchObject({ planId: "pro", endsAt: proEndsAt.getTime() });
            expect.soft(ended.quota?.live).toMatchObject({ sandboxAvailableMillicredits: 0 });
            expect.soft(ended.quota?.live).not.toHaveProperty("sandboxIncludedMillicredits");

            await db.account.update({ where: { id: target.id }, data: { plan: "plus", planEndsAt: null, planRenews: true } });
            const plus = await readPerson();
            expect(plus.effective.planId).toBe("plus");
            expect.soft(plus.quota?.live).toMatchObject({ sandboxAvailableMillicredits: 0 });
            expect.soft(plus.quota?.live).not.toHaveProperty("sandboxIncludedMillicredits");
        } finally {
            vi.useRealTimers();
            vi.unstubAllEnvs();
            await db.account.deleteMany({ where: { id: { in: [owner.id, target.id] } } });
            await app.close();
        }
    });

    it("filters near-limit usage before the People cursor", async () => {
        const app = Fastify({ logger: false });
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        const typed = app.withTypeProvider<ZodTypeProvider>();
        enableAuthentication(typed);
        homeGovernanceRoutes(typed);
        const owner = await db.account.create({ data: { publicKey: "billing-near-owner", homeRole: "owner", encryptionMode: "plain" } });
        const near = await db.account.create({ data: { publicKey: "billing-near-target", encryptionMode: "plain", plan: "plus", planSource: "manual" } });
        const below = await db.account.create({ data: { publicKey: "billing-below-target", encryptionMode: "plain", plan: "plus", planSource: "manual" } });
        const period = formatUtcUsagePeriod(new Date());
        await db.hostedUsageBucket.createMany({ data: [
            { ownerKind: "account", ownerId: near.id, period, metric: "hosted_ingress_events", reserved: 4_200, settled: 0 },
            { ownerKind: "account", ownerId: below.id, period, metric: "hosted_ingress_events", reserved: 1_000, settled: 0 },
        ] });
        const saved = process.env.HAPPIER_PLANS__CONFIG;
        process.env.HAPPIER_PLANS__CONFIG = JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1);
        try {
            const token = await auth.createToken(owner.id, undefined, { signIn: { none: "readiness" },
                kind: "account", authority: "present_user",
                authenticationEvidence: [{ kind: "home_method", methodId: "key_challenge" }],
            });
            const response = await app.inject({ method: "POST", url: "/v1/home/billing/people/list",
                headers: { authorization: `Bearer ${token}` },
                payload: { filter: { planId: "plus", source: "manual", nearLimit: true }, limit: 1 },
            });
            expect(response.statusCode).toBe(200);
            expect(response.json().items).toEqual([expect.objectContaining({ accountId: near.id })]);
            expect(response.json().nextCursor).toBeNull();
        } finally {
            if (saved === undefined) delete process.env.HAPPIER_PLANS__CONFIG;
            else process.env.HAPPIER_PLANS__CONFIG = saved;
            await app.close();
        }
    });
    it("pages the issue queue past healthy Accounts without disclosing it to another person", async () => {
        const app = Fastify({ logger: false });
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        const typed = app.withTypeProvider<ZodTypeProvider>();
        enableAuthentication(typed);
        homeGovernanceRoutes(typed);
        const owner = await db.account.create({ data: { publicKey: "billing-queue-owner", homeRole: "owner", encryptionMode: "plain" } });
        const other = await db.account.create({ data: { publicKey: "billing-queue-other", homeRole: "member", encryptionMode: "plain" } });
        const healthy = await db.account.create({ data: { id: "billing-queue-0-healthy", publicKey: "billing-queue-healthy", encryptionMode: "plain" } });
        const health = { lastVerifiedAt: new Date().toISOString(), statuses: [], livePlanSubscriptionCount: 0,
            pastDue: false, cancelling: false, cancelAt: null };
        await inTx(async (tx) => {
            for (const accountId of [owner.id, other.id, healthy.id]) {
                await writeProviderPlanCandidatesInTx(tx, accountId, [], true, { polar: health, revenueCat: null });
            }
        });
        const token = (accountId: string) => auth.createToken(accountId, undefined, { signIn: { none: "readiness" },
            kind: "account", authority: "present_user",
            authenticationEvidence: [{ kind: "home_method", methodId: "key_challenge" }],
        });
        const saved = process.env.HAPPIER_PLANS__CONFIG;
        process.env.HAPPIER_PLANS__CONFIG = JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1);
        try {
            const post = (bearer: string) => app.inject({ method: "POST", url: "/v1/home/billing/queue/list",
                headers: { authorization: `Bearer ${bearer}` }, payload: { issuesOnly: true, limit: 1, includeCounts: true },
            });
            const baselineResponse = await post(await token(owner.id));
            const baseline = HomeBillingQueueListResultV1Schema.parse(baselineResponse.json()).counts!;
            const recovery = await db.account.create({ data: { id: "10000000-0000-4000-8000-000000000001",
                publicKey: "billing-queue-recovery", encryptionMode: "plain", plan: "pro", planSource: "polar" } });
            const near = await db.account.create({ data: { id: "20000000-0000-4000-8000-000000000001",
                publicKey: "billing-queue-near", encryptionMode: "plain", plan: "plus", planSource: "manual" } });
            const grace = await db.account.create({ data: { id: "30000000-0000-4000-8000-000000000001",
                publicKey: "billing-queue-grace", encryptionMode: "plain",
                plan: "plus", planSource: "manual", planEndsAt: new Date(Date.now() - 86_400_000) } });
            const unknownPlan = await db.account.create({ data: { id: "40000000-0000-4000-8000-000000000001",
                publicKey: "billing-queue-unknown", encryptionMode: "plain", plan: "retired_plan", planSource: "manual" } });
            await db.hostedUsageBucket.create({ data: { ownerKind: "account", ownerId: near.id, period: formatUtcUsagePeriod(new Date()),
                metric: "hosted_ingress_events", reserved: 4_200, settled: 0,
            } });
            expect((await post(await token(other.id))).json()).toEqual({ error: "home_governance_forbidden" });
            const response = await post(await token(owner.id));
            expect(response.statusCode).toBe(200);
            expect(response.json().items).toEqual([expect.objectContaining({ accountId: recovery.id,
                issueReasons: expect.arrayContaining(["provider_recovery"]) })]);
            expect(response.json().items.some((item: { accountId: string }) => item.accountId === healthy.id)).toBe(false);
            expect(response.json().counts).toEqual({ all: baseline.all + 4, resyncable: baseline.resyncable + 1,
                byIssue: { ...baseline.byIssue,
                    provider_recovery: baseline.byIssue.provider_recovery + 1,
                    near_limit: baseline.byIssue.near_limit + 1, grace: baseline.byIssue.grace + 1,
                    quota_unavailable: baseline.byIssue.quota_unavailable + 1,
                },
            });
            const filtered = await app.inject({ method: "POST", url: "/v1/home/billing/queue/list",
                headers: { authorization: `Bearer ${await token(owner.id)}` },
                payload: { issue: 'near_limit', limit: 1 },
            });
            expect(filtered.statusCode, filtered.body).toBe(200);
            expect(filtered.json().items).toEqual([expect.objectContaining({ accountId: near.id })]);
            expect(filtered.json()).not.toHaveProperty('counts');
            const foreignCursor = await app.inject({ method: "POST", url: "/v1/home/billing/queue/list",
                headers: { authorization: `Bearer ${await token(owner.id)}` },
                payload: { issue: 'near_limit', limit: 1, cursor: response.json().nextCursor },
            });
            expect(foreignCursor.json()).toEqual({ error: 'invalid_home_cursor' });
            const second = await app.inject({ method: "POST", url: "/v1/home/billing/queue/list",
                headers: { authorization: `Bearer ${await token(owner.id)}` },
                payload: { issuesOnly: true, limit: 1, cursor: response.json().nextCursor },
            });
            expect(second.json().items).toEqual([expect.objectContaining({ accountId: near.id,
                issueReasons: expect.arrayContaining(["near_limit"]) })]);
            const third = await app.inject({ method: "POST", url: "/v1/home/billing/queue/list",
                headers: { authorization: `Bearer ${await token(owner.id)}` },
                payload: { issuesOnly: true, limit: 1, cursor: second.json().nextCursor },
            });
            expect(third.json().items).toEqual([expect.objectContaining({ accountId: grace.id,
                issueReasons: expect.arrayContaining(["grace"]) })]);
            const fourth = await app.inject({ method: "POST", url: "/v1/home/billing/queue/list",
                headers: { authorization: `Bearer ${await token(owner.id)}` },
                payload: { issuesOnly: true, limit: 1, cursor: third.json().nextCursor },
            });
            expect(fourth.json().items).toEqual([expect.objectContaining({ accountId: unknownPlan.id,
                issueReasons: ["quota_unavailable"] })]);

            const refreshed: string[] = [];
            let providerAvailable = false;
            vi.stubEnv('POLAR_ACCESS_TOKEN', '');
            vi.stubEnv('POLAR_SERVER', 'sandbox');
            vi.stubEnv('REVENUECAT_SECRET_KEY', '');
            vi.stubGlobal('fetch', async (input: string | URL | Request) => {
                const url = new URL(input instanceof Request ? input.url : input);
                const ref = url.searchParams.get('metadata[reference_id]');
                if (!ref) throw new Error('Expected an Account-scoped provider read');
                refreshed.push(ref);
                if (!providerAvailable) return new Response(null, { status: 503 });
                return Response.json({ items: [], pagination: { total_count: 0, max_page: 1 } });
            });
            const resyncQueue = async (accountId: string) => app.inject({ method: 'POST', url: '/v1/home/billing/resync',
                headers: { authorization: `Bearer ${await token(accountId)}` }, payload: { queue: true },
            });
            const denied = await resyncQueue(other.id);
            expect(denied.statusCode, denied.body).toBe(403);
            expect(denied.json()).toEqual({ error: 'home_governance_forbidden' });
            expect(refreshed).toEqual([]);
            const unavailable = await resyncQueue(owner.id);
            expect(unavailable.statusCode, unavailable.body).toBe(503);
            expect(unavailable.json()).toEqual({ error: 'home_billing_provider_unavailable' });
            expect(refreshed).toEqual([]);

            vi.stubEnv('POLAR_ACCESS_TOKEN', 'fixture-token');
            const failed = await resyncQueue(owner.id);
            expect(failed.statusCode, failed.body).toBe(200);
            expect(failed.json()).toEqual({ attempted: 1, changed: 0, failed: 1, recoveryNeeded: 0 });
            expect(new Set(refreshed)).toEqual(new Set([recovery.id]));

            refreshed.length = 0;
            providerAvailable = true;
            const secondRecovery = await db.account.create({ data: {
                publicKey: "billing-queue-second-recovery", plan: "plus", planSource: "polar", encryptionMode: "plain",
            } });
            let auditWrites = 0;
            const stop = observeSqliteRequests({ before: ({ model, action }) => {
                if (model === "HomeAdministrationEvent" && (action === "createOne" || action === "createMany")) auditWrites++;
            } });
            const recovered = await resyncQueue(owner.id).finally(stop);
            expect(recovered.statusCode, recovered.body).toBe(200);
            expect(recovered.json()).toMatchObject({ attempted: 2, failed: 0, recoveryNeeded: 0 });
            expect(new Set(refreshed)).toEqual(new Set([recovery.id, secondRecovery.id]));
            const audited = await db.homeAdministrationEvent.findMany({
                where: { actorAccountId: owner.id, action: "billing.resync" },
                select: { targetKind: true, targetId: true },
            });
            expect(audited).toEqual(expect.arrayContaining([
                { targetKind: "account", targetId: recovery.id },
                { targetKind: "account", targetId: secondRecovery.id },
            ]));
            expect(audited).toHaveLength(2);
            expect(auditWrites).toBe(1);
            const after = await app.inject({ method: 'POST', url: '/v1/home/billing/queue/list',
                headers: { authorization: `Bearer ${await token(owner.id)}` }, payload: { issue: 'provider_recovery' },
            });
            expect(after.json()).toMatchObject({ items: [], nextCursor: null });
        } finally {
            vi.unstubAllGlobals();
            vi.unstubAllEnvs();
            if (saved === undefined) delete process.env.HAPPIER_PLANS__CONFIG;
            else process.env.HAPPIER_PLANS__CONFIG = saved;
            await app.close();
        }
    });
    it("shows the effective grant and verified underlying payer facts only to an owner", async () => {
        const app = Fastify({ logger: false });
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        const typed = app.withTypeProvider<ZodTypeProvider>();
        enableAuthentication(typed);
        homeGovernanceRoutes(typed);
        const owner = await db.account.create({ data: { publicKey: "billing-detail-owner", homeRole: "owner", encryptionMode: "plain" } });
        const other = await db.account.create({ data: { publicKey: "billing-detail-other", homeRole: "member", encryptionMode: "plain" } });
        const target = await db.account.create({ data: {
            publicKey: "billing-detail-target", plan: "pro", planSource: "manual", encryptionMode: "plain",
        } });
        await db.planGrant.create({ data: {
            accountId: target.id, planId: "pro", source: "home_admin", startsAt: new Date(),
        } });
        await inTx((tx) => writeProviderPlanCandidatesInTx(tx, target.id, [{
            planId: "plus", source: "app_store", endsAt: new Date(Date.now() + 86_400_000),
            renews: true, voiceBillingBlocked: false,
        }], true));
        const [storePayer, seatedPayer] = await Promise.all(['store', 'team'].map(fixture => db.account.create({ data: {
            publicKey: `billing-detail-polar-${fixture}`, plan: 'pro', planSource: 'polar', encryptionMode: 'plain',
        } })));
        const storeEndsAt = new Date(Date.now() + 86_400_000);
        const polarEndsAt = new Date(Date.now() + 2 * 86_400_000);
        const polar = { planId: 'pro', source: 'polar', endsAt: polarEndsAt, renews: true, voiceBillingBlocked: false } as const;
        await inTx(async tx => {
            await writeProviderPlanCandidatesInTx(tx, storePayer.id, [polar, {
                planId: 'plus', source: 'app_store', endsAt: storeEndsAt, renews: false, voiceBillingBlocked: false,
            }], true);
            await writeProviderPlanCandidatesInTx(tx, seatedPayer.id, [polar], true);
        });
        const team = await db.team.create({ data: { name: 'Covered Team', paidSeats: 2 } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: seatedPayer.id, role: 'member', status: 'active' } });
        const token = (accountId: string) => auth.createToken(accountId, undefined, { signIn: { none: "readiness" },
            kind: "account", authority: "present_user",
            authenticationEvidence: [{ kind: "home_method", methodId: "key_challenge" }],
        });
        const saved = process.env.HAPPIER_PLANS__CONFIG;
        process.env.HAPPIER_PLANS__CONFIG = JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1);
        try {
            const post = (bearer: string, accountId = target.id) => app.inject({ method: "POST", url: "/v1/home/billing/people/get",
                headers: { authorization: `Bearer ${bearer}` }, payload: { accountId },
            });
            expect((await post(await token(other.id))).json()).toEqual({ error: "home_governance_forbidden" });
            expect((await post(await token(owner.id))).json()).toMatchObject({
                effective: { planId: "pro", source: "manual" },
                manualGrant: { planId: "pro", endsAt: null },
                providerFactsVerified: true,
                providerPlans: [expect.objectContaining({ planId: "plus", source: "app_store" })],
                providerPlanAfterGrantEnds: "plus",
            });
            const ownerToken = await token(owner.id);
            const storePreview = await post(ownerToken, storePayer.id);
            expect(storePreview.statusCode).toBe(200);
            expect(storePreview.json()).toMatchObject({
                effective: { planId: 'pro', source: 'polar' },
                manualGrant: null,
                providerFactsVerified: true,
                polarCancellationPlans: { now: 'plus', periodEnd: null },
            });
            const teamPreview = await post(ownerToken, seatedPayer.id);
            expect(teamPreview.statusCode).toBe(200);
            expect(teamPreview.json()).toMatchObject({
                effective: { planId: 'pro', source: 'polar' },
                polarCancellationPlans: { now: 'pro', periodEnd: 'pro' },
            });
        } finally {
            if (saved === undefined) delete process.env.HAPPIER_PLANS__CONFIG;
            else process.env.HAPPIER_PLANS__CONFIG = saved;
            await app.close();
        }
    });

    it("uses requester owner authority and the plans gate", async () => {
        const app = Fastify({ logger: false });
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        const typed = app.withTypeProvider<ZodTypeProvider>();
        enableAuthentication(typed);
        homeGovernanceRoutes(typed);
        const owner = await actor("owner");
        const admin = await actor("admin");
        const target = await db.account.create({ data: { publicKey: "billing-person", plan: "pro", planSource: "manual" } });
        const post = (token: string) => app.inject({
            method: "POST", url: "/v1/home/billing/people/list",
            headers: { authorization: `Bearer ${token}` },
            payload: { filter: { planId: "pro", source: "manual" } },
        });
        const saved = process.env.HAPPIER_PLANS__CONFIG;
        try {
            delete process.env.HAPPIER_PLANS__CONFIG;
            expect((await post(owner.token)).json()).toEqual({ error: "home_plans_unavailable" });
            process.env.HAPPIER_PLANS__CONFIG = JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1);
            expect((await post(admin.token)).json()).toEqual({ error: "home_governance_forbidden" });
            const result = await post(owner.token);
            expect(result.statusCode).toBe(200);
            expect(result.json().items).toContainEqual(expect.objectContaining({ accountId: target.id,
                planId: "pro", source: "manual" }));
            process.env.HAPPIER_PLANS__CONFIG = "{";
            const nearUnavailable = await app.inject({ method: "POST", url: "/v1/home/billing/people/list",
                headers: { authorization: `Bearer ${owner.token}` },
                payload: { filter: { nearLimit: true } },
            });
            expect(nearUnavailable.statusCode).toBe(404);
            expect(nearUnavailable.json()).toEqual({ error: "home_plans_unavailable" });
            const queueUnavailable = await app.inject({ method: "POST", url: "/v1/home/billing/queue/list",
                headers: { authorization: `Bearer ${owner.token}` }, payload: { issuesOnly: true },
            });
            expect(queueUnavailable.statusCode).toBe(404);
            expect(queueUnavailable.json()).toEqual({ error: "home_plans_unavailable" });
        } finally {
            if (saved === undefined) delete process.env.HAPPIER_PLANS__CONFIG;
            else process.env.HAPPIER_PLANS__CONFIG = saved;
            await app.close();
        }
    });
});
