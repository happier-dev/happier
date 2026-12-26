import {
    AccountSupporterPutRequestV1Schema,
    AccountSupporterResponseV1Schema,
    SupporterLookupRequestV1Schema,
    SupporterLookupResponseV1Schema,
} from "@happier-dev/protocol";
import { z } from "zod/mini";
import {
    SUPPORTER_RING_PATH_V1, SupporterRingSetInputV1Schema, SupporterRingSetRefusalV1Schema, SupporterRingSetResultV1Schema,
} from "@happier-dev/protocol/plans/supporterV1";

import type { Fastify } from "@/app/api/types";
import { resolveApiHotEndpointRateLimit } from "@/app/api/utils/apiRateLimitCatalog";
import { publicProfileServerDependencies } from "@/app/account/profile/publicProfileDependencies";
import { readPublicProfileForAccount } from "@/app/account/profile/publicProfileRead";
import { createServerFeatureGatedRouteApp } from "@/app/features/catalog/serverFeatureGate";
import { readRequestHomeEnv } from "@/app/home/settings/requestHomeEnv";
import { markAccountChangedForPlanInTx, writeAccountPlanStateInTx } from "@/app/plans/accountPlanState";
import { CONTRIBUTOR_PASS_SELECT, toContributorPass } from "@/app/supporter/contributorRecords";
import { readSupporterLookupRecord, SUPPORTER_PROFILE_SELECT, toSupporterProfile } from "@/app/supporter/supporterPerks";
import { registerSupporterWalletRoutes } from "@/app/supporter/wallet/registerSupporterWalletRoutes";
import { db, isPrismaErrorCode } from "@/storage/db";
import { inTx } from "@/storage/inTx";

import {
    hasAccountSupporterPerksInTx, shouldClearSupporterRingAfterGrantLossInTx, SUPPORTER_RECORD_SELECT,
    toSupporterFactsV1, writeAccountSupporterRecordInTx,
} from "./supporterRecords";

/**
 * Supporter identity routes (plan 03 M9, M10). Proof rule: a session for the Account's own record,
 * or the random code in a request body (never a URL, since request URLs are logged).
 */
export function registerSupporterRoutes(app: Fastify, params: Readonly<{ billingConfigured: boolean }>): void {
    const gated = createServerFeatureGatedRouteApp(app, "supporter");
    registerSupporterWalletRoutes(gated);

    // The session's own record, with its code (the app carries it to another server). Not an Action.
    gated.get("/v1/account/supporter", {
        preHandler: app.authenticate,
        schema: { response: { 200: AccountSupporterResponseV1Schema } },
    }, async (request, reply) => {
        const record = await db.supporterRecord.findUnique({
            where: { accountId: request.userId },
            select: { ...SUPPORTER_RECORD_SELECT, ...SUPPORTER_PROFILE_SELECT },
        });
        return reply.send({ record: record ? {
            ...toSupporterFactsV1(record),
            code: record.code,
            ...(params.billingConfigured ? toSupporterProfile(record) : {}),
        } : null });
    });

    // Self-hosted only: the app stores a minted code, then the facts Happier Cloud's lookup returned.
    // Refused where billing is configured, so nobody can claim a number on Cloud.
    gated.put("/v1/account/supporter", {
        preHandler: app.authenticate,
        schema: {
            body: AccountSupporterPutRequestV1Schema,
            response: {
                200: AccountSupporterResponseV1Schema,
                403: z.object({ error: z.literal("billing_configured") }),
                409: z.object({ error: z.enum(["supporter_record_conflict", "supporter_code_in_use"]) }),
            },
        },
    }, async (request, reply) => {
        if (params.billingConfigured) return reply.code(403).send({ error: "billing_configured" });
        const body = request.body as z.infer<typeof AccountSupporterPutRequestV1Schema>;
        try {
            const result = await inTx(async (tx) => {
                const write = await writeAccountSupporterRecordInTx(tx, {
                    accountId: request.userId,
                    code: body.code,
                    facts: body.facts ?? null,
                });
                if (write === "conflict" || !write.changed) return write;
                const clearRing = write.lostSupporterGrant && await shouldClearSupporterRingAfterGrantLossInTx(tx, request.userId);
                const cleared = clearRing && (await writeAccountPlanStateInTx(
                    tx, request.userId, { supporterRing: false }, { supporterRing: true },
                )).changed;
                if (!cleared) await markAccountChangedForPlanInTx(tx, request.userId, { supporterRing: true });
                return write;
            }, { isolationLevel: "Serializable" });
            if (result === "conflict") return reply.code(409).send({ error: "supporter_record_conflict" });
            return reply.send({ record: { ...toSupporterFactsV1(result.record), code: result.record.code } });
        } catch (error) {
            // Another Account on this server already holds this code or number.
            if (isPrismaErrorCode(error, "P2002")) return reply.code(409).send({ error: "supporter_code_in_use" });
            throw error;
        }
    });

    // `supporter.ring.set`: the person's own consent to show the ring to others. Only their own
    // session writes true (a purchase never does), with a Supporter grant or verified Contributor record.
    gated.put(SUPPORTER_RING_PATH_V1, {
        preHandler: app.authenticate,
        schema: {
            body: z.object(SupporterRingSetInputV1Schema.shape),
            response: {
                200: SupporterRingSetResultV1Schema,
                409: SupporterRingSetRefusalV1Schema,
            },
        },
    }, async (request, reply) => {
        const { visible, includePublicProfile } = request.body as z.infer<typeof SupporterRingSetInputV1Schema>;
        const env = includePublicProfile ? await readRequestHomeEnv(request) : null;
        const result = await inTx(async (tx) => {
            if (visible && !await hasAccountSupporterPerksInTx(tx, request.userId)) return "not_a_supporter" as const;
            await writeAccountPlanStateInTx(tx, request.userId, { supporterRing: visible });
            if (!env) return { visible };
            const profile = await readPublicProfileForAccount(request.userId, env, publicProfileServerDependencies, tx);
            return { visible, hasPublishedPublicProfile: profile.kind === 'published' };
        }, { isolationLevel: "Serializable" });
        if (result === "not_a_supporter") return reply.code(409).send({ error: "not_a_supporter" });
        return reply.send(result);
    });

    if (!params.billingConfigured) return;

    // Happier Cloud: a code reads its own facts, attached or detached. Profile writes stay detached-only.
    app.post("/v1/supporter/lookup", {
        config: { rateLimit: resolveApiHotEndpointRateLimit(process.env, "supporter.lookup") },
        schema: {
            body: SupporterLookupRequestV1Schema,
            response: {
                200: SupporterLookupResponseV1Schema,
                404: z.object({ error: z.literal("not_found") }),
            },
        },
    }, async (request, reply) => {
        const { code } = request.body as z.infer<typeof SupporterLookupRequestV1Schema>;
        const [record, contributor] = await Promise.all([
            readSupporterLookupRecord(db, code),
            db.contributorRecord.findUnique({ where: { code }, select: CONTRIBUTOR_PASS_SELECT }),
        ]);
        if (!record && !contributor) return reply.code(404).send({ error: "not_found" });
        return reply.send({
            ...toSupporterFactsV1(record),
            ...(record ? toSupporterProfile(record) : {}),
            ...(contributor ? { contributor: toContributorPass(contributor) } : {}),
        });
    });
}
