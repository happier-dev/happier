import Fastify from "fastify";
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from "fastify-type-provider-zod";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { HAPPIER_CLOUD_PLANS_CONFIG_V1 } from "@happier-dev/protocol/plans/happierCloudPlansCatalog";
import { HomeBillingQueueListResultV1Schema } from "@happier-dev/protocol/home/governance";
import { HomeEconomicsOverviewV1Schema } from "@happier-dev/protocol/home/economics";

import { auth } from "@/app/auth/auth";
import { registerHomeEconomicsRoutes } from "@/app/economics/homeEconomicsRoutes";
import { writeProviderPlanCandidatesInTx } from "@/app/billing/providerPlanCandidates";
import { formatUtcUsagePeriod } from "@/app/plans/hostedUsageBucket";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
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
            publicKey: "billing-team-effective-member", plan: "lite", planSource: "manual", encryptionMode: "plain",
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
            expect(detail.json().effective).toMatchObject({ planId: "pro", source: "team" });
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

    it("filters near-limit usage before the People cursor", async () => {
        const app = Fastify({ logger: false });
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        const typed = app.withTypeProvider<ZodTypeProvider>();
        enableAuthentication(typed);
        homeGovernanceRoutes(typed);
        const owner = await db.account.create({ data: { publicKey: "billing-near-owner", homeRole: "owner", encryptionMode: "plain" } });
        const near = await db.account.create({ data: { publicKey: "billing-near-target", encryptionMode: "plain", plan: "lite", planSource: "manual" } });
        const below = await db.account.create({ data: { publicKey: "billing-below-target", encryptionMode: "plain", plan: "lite", planSource: "manual" } });
        const period = formatUtcUsagePeriod(new Date());
        await db.hostedUsageBucket.createMany({ data: [
            { ownerKind: "account", ownerId: near.id, period, metric: "hosted_ingress_events", reserved: 2_100, settled: 0 },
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
                payload: { filter: { planId: "lite", source: "manual", nearLimit: true }, limit: 1 },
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
        const recovery = await db.account.create({ data: { id: "billing-queue-a-recovery", publicKey: "billing-queue-recovery", encryptionMode: "plain",
            plan: "pro", planSource: "polar" } });
        const near = await db.account.create({ data: { id: "billing-queue-b-near", publicKey: "billing-queue-near", encryptionMode: "plain",
            plan: "lite", planSource: "manual" } });
        const grace = await db.account.create({ data: { id: "billing-queue-c-grace", publicKey: "billing-queue-grace", encryptionMode: "plain",
            plan: "lite", planSource: "manual", planEndsAt: new Date(Date.now() - 86_400_000) } });
        const unknownPlan = await db.account.create({ data: { id: "billing-queue-d-unknown", publicKey: "billing-queue-unknown",
            encryptionMode: "plain", plan: "retired_plan", planSource: "manual" } });
        await db.hostedUsageBucket.create({ data: { ownerKind: "account", ownerId: near.id, period: formatUtcUsagePeriod(new Date()),
            metric: "hosted_ingress_events", reserved: 2_100, settled: 0,
        } });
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
                headers: { authorization: `Bearer ${bearer}` }, payload: { issuesOnly: true, limit: 1 },
            });
            expect((await post(await token(other.id))).json()).toEqual({ error: "home_governance_forbidden" });
            const response = await post(await token(owner.id));
            expect(response.statusCode).toBe(200);
            expect(response.json().items).toEqual([expect.objectContaining({ accountId: recovery.id,
                issueReasons: expect.arrayContaining(["provider_recovery"]) })]);
            expect(response.json().items.some((item: { accountId: string }) => item.accountId === healthy.id)).toBe(false);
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
        } finally {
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
        await inTx((tx) => writeProviderPlanCandidatesInTx(tx, target.id, [{
            planId: "plus", source: "app_store", endsAt: new Date(Date.now() + 86_400_000),
            renews: true, voiceBillingBlocked: false,
        }], true));
        const token = (accountId: string) => auth.createToken(accountId, undefined, { signIn: { none: "readiness" },
            kind: "account", authority: "present_user",
            authenticationEvidence: [{ kind: "home_method", methodId: "key_challenge" }],
        });
        const saved = process.env.HAPPIER_PLANS__CONFIG;
        process.env.HAPPIER_PLANS__CONFIG = JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1);
        try {
            const post = (bearer: string) => app.inject({ method: "POST", url: "/v1/home/billing/people/get",
                headers: { authorization: `Bearer ${bearer}` }, payload: { accountId: target.id },
            });
            expect((await post(await token(other.id))).json()).toEqual({ error: "home_governance_forbidden" });
            expect((await post(await token(owner.id))).json()).toMatchObject({
                effective: { planId: "pro", source: "manual" },
                providerFactsVerified: true,
                providerPlans: [expect.objectContaining({ planId: "plus", source: "app_store" })],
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
