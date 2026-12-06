import {
    ACCOUNT_SIGN_INS_LIST_HTTP_PATH_V1,
    ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1,
    ACCOUNT_SIGN_INS_REVOKE_HTTP_PATH_V1,
    ACCOUNT_SIGN_INS_REVOKE_LEGACY_HTTP_PATH_V1,
    AccountSignInNotFoundSchema,
    AccountSignInsListInputSchema,
    AccountSignInsListOutputSchema,
    AccountSignInsRevokeInputSchema,
    AccountSignInsRevokeOutputSchema,
    RecordedAccountSignInRequiredSchema,
} from "@happier-dev/protocol/auth/accountSignIns";
import { type Fastify } from "../../types";
import { auth } from "@/app/auth/auth";
import { z } from "zod/mini";
import { requirePresentUser, PresentUserRequiredResponseSchema } from "@/app/api/utils/requirePresentUser";
import { listAccountSignIns, revokeAccountSignInInTx } from "@/app/auth/accountSignIns";
import { eventRouter } from "@/app/events/eventRouter";
import { completeAccountContentRootUpgradeInTx } from "@/app/encryption/completeAccountContentRootUpgrade";
import { acquireAccountSessionOwnerMetadataFenceInTx } from "@/app/encryption/accountSessionOwnerMetadataFence";
import { inTx } from "@/storage/inTx";

async function revoke(accountId: string, signInId: string): Promise<boolean> {
    const removed = await inTx(async tx => {
        await acquireAccountSessionOwnerMetadataFenceInTx(tx, accountId, "exclusive");
        const withdrew = await revokeAccountSignInInTx(tx, accountId, signInId);
        if (withdrew) await completeAccountContentRootUpgradeInTx(tx, accountId);
        return withdrew;
    });
    if (removed) eventRouter.disconnectSignInSockets(accountId, signInId);
    return removed;
}

/** Lists and revokes sign-ins for the Account admitted by the request credential. */
export function registerAccountSignInRoutes(app: Fastify): void {
    const preHandler = [app.authenticate, requirePresentUser];
    app.post(ACCOUNT_SIGN_INS_LIST_HTTP_PATH_V1, {
        preHandler,
        schema: {
            body: AccountSignInsListInputSchema,
            response: { 200: AccountSignInsListOutputSchema, 403: PresentUserRequiredResponseSchema },
        },
    }, async (request, reply) => {
        return reply.send(await listAccountSignIns(request.userId, request.authSignInId));
    });

    app.post(ACCOUNT_SIGN_INS_REVOKE_HTTP_PATH_V1, {
        preHandler,
        schema: {
            body: AccountSignInsRevokeInputSchema,
            response: { 200: AccountSignInsRevokeOutputSchema, 403: PresentUserRequiredResponseSchema, 404: AccountSignInNotFoundSchema },
        },
    }, async (request, reply) => {
        if (!await revoke(request.userId, request.body.signInId)) {
            return await reply.code(404).send({ error: "sign_in_not_found" });
        }
        return await reply.send({ status: "signed_out" });
    });

    app.post(ACCOUNT_SIGN_INS_REVOKE_LEGACY_HTTP_PATH_V1, {
        preHandler,
        schema: {
            body: AccountSignInsListInputSchema,
            response: {
                200: AccountSignInsRevokeOutputSchema,
                403: z.union([PresentUserRequiredResponseSchema, RecordedAccountSignInRequiredSchema]),
            },
        },
    }, async (request, reply) => {
        if (!await auth.signOutLegacySignIns(request.userId, request.authSignInId)) {
            return await reply.code(403).send({ error: "recorded_sign_in_required" });
        }
        eventRouter.disconnectLegacySignInSockets(request.userId);
        return await reply.send({ status: "signed_out" });
    });

    app.post(ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1, {
        preHandler,
        schema: {
            body: AccountSignInsListInputSchema,
            response: { 200: AccountSignInsRevokeOutputSchema, 403: PresentUserRequiredResponseSchema, 404: AccountSignInNotFoundSchema },
        },
    }, async (request, reply) => {
        if (!request.authSignInId) return await reply.code(404).send({ error: "sign_in_not_found" });
        await revoke(request.userId, request.authSignInId);
        return await reply.send({ status: "signed_out" });
    });
}
