import Fastify from "fastify";
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from "fastify-type-provider-zod";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HAPPIER_CLOUD_PLANS_CONFIG_V1 } from "@happier-dev/protocol/plans/happierCloudPlansCatalog";

import { auth } from "@/app/auth/auth";
import { db } from "@/storage/db";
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
    it("uses requester owner authority and the plans gate", async () => {
        const app = Fastify({ logger: false });
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        const typed = app.withTypeProvider<ZodTypeProvider>();
        enableAuthentication(typed);
        homeGovernanceRoutes(typed);
        const owner = await actor("owner");
        const admin = await actor("admin");
        await db.account.create({ data: { publicKey: "billing-person", plan: "pro", planSource: "manual" } });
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
            expect(result.json().items).toEqual([expect.objectContaining({ planId: "pro", source: "manual" })]);
        } finally {
            if (saved === undefined) delete process.env.HAPPIER_PLANS__CONFIG;
            else process.env.HAPPIER_PLANS__CONFIG = saved;
            await app.close();
        }
    });
});
