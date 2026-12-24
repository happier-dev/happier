import {
    ACCOUNT_SIGN_INS_LIST_HTTP_PATH_V1,
    ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1,
    ACCOUNT_SIGN_INS_OTHER_COMPUTER_HTTP_PATH_V1,
    ACCOUNT_SIGN_INS_REVOKE_HTTP_PATH_V1,
    ACCOUNT_SIGN_INS_REVOKE_LEGACY_HTTP_PATH_V1,
    AccountSignInForOtherComputerInputSchema,
    AccountSignInForOtherComputerOutputSchema,
    AccountSignInNotFoundSchema,
    AccountSignInsListInputSchema,
    AccountSignInsListOutputSchema,
    AccountSignInsRevokeInputSchema,
    AccountSignInsRevokeOutputSchema,
    RecordedAccountSignInRequiredSchema,
    RevokeLegacyAccountSignInsInputSchema,
} from "@happier-dev/protocol/auth/accountSignIns";
import type { OtherComputerSignInV1 } from "@happier-dev/protocol/auth/authToken";
import { type Fastify } from "../../types";
import { auth } from "@/app/auth/auth";
import { z } from "zod/mini";
import { requireNonMachinePresentUserSignIn, requireOwnSignIn, requirePresentUser, PresentUserRequiredResponseSchema } from "@/app/api/utils/requirePresentUser";
import { ensureOtherComputerSignInInTx, listAccountSignIns, revokeAccountSignInInTx } from "@/app/auth/accountSignIns";
import { eventRouter } from "@/app/events/eventRouter";
import { completeAccountContentRootUpgradeInTx, readAccountUpgradeBlockingMachineIdsInTx } from "@/app/encryption/completeAccountContentRootUpgrade";
import { acquireAccountSessionOwnerMetadataFenceInTx } from "@/app/encryption/accountSessionOwnerMetadataFence";
import { inReadSnapshot, inTx } from "@/storage/inTx";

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

/** Lists, makes and revokes sign-ins for the Account admitted by the request credential. */
export function registerAccountSignInRoutes(app: Fastify): void {
    const preHandler = [app.authenticate, requirePresentUser];
    const revokeOtherSignIns = [app.authenticate, requireNonMachinePresentUserSignIn];
    app.post(ACCOUNT_SIGN_INS_LIST_HTTP_PATH_V1, {
        preHandler,
        schema: {
            body: AccountSignInsListInputSchema,
            querystring: z.object({
                includeUpgradeBlockers: z.optional(z.literal("1")),
                includeCurrentSignInMachineAccess: z.optional(z.literal("1")),
            }),
            response: { 200: AccountSignInsListOutputSchema, 403: PresentUserRequiredResponseSchema },
        },
    }, async (request, reply) => {
        const result = await listAccountSignIns(request.userId, request.authSignInId, {
            includeCurrentSignInMachineAccess: request.query.includeCurrentSignInMachineAccess === "1",
        });
        const needsBlockers = request.body.includeUpgradeBlockers || request.query.includeUpgradeBlockers === "1";
        if (!needsBlockers) return reply.send(result);
        const upgradeBlockingMachineIds = await inReadSnapshot(tx => readAccountUpgradeBlockingMachineIdsInTx(tx, request.userId));
        return reply.send({ ...result, upgradeBlockingMachineIds });
    });

    // What the person's work on another person's computer signs in with. The Home signs the computer into it, so
    // the holder keeps this Account's work there and nothing that manages the Account. That computer's own access
    // is decided where the work is admitted; this answer says nothing about it.
    app.post(ACCOUNT_SIGN_INS_OTHER_COMPUTER_HTTP_PATH_V1, {
        preHandler: [app.authenticate, requireOwnSignIn],
        schema: {
            body: AccountSignInForOtherComputerInputSchema,
            response: { 200: AccountSignInForOtherComputerOutputSchema, 403: PresentUserRequiredResponseSchema },
        },
    }, async (request, reply) => {
        const otherComputer: OtherComputerSignInV1 = { v: 1, machineId: request.body.machineId };
        const token = await inTx(async tx => auth.createTokenInTx(tx, request.userId, { otherComputer }, {
            signIn: { existing: await ensureOtherComputerSignInInTx(tx, request.userId, otherComputer.machineId) },
            kind: "terminal",
            authority: "account_automation",
            ...(request.authTokenAuthenticationEvidence?.length ? { authenticationEvidence: request.authTokenAuthenticationEvidence } : {}),
        }));
        return await reply.send({ token });
    });

    app.post(ACCOUNT_SIGN_INS_REVOKE_HTTP_PATH_V1, {
        preHandler: revokeOtherSignIns,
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
        preHandler: [
            ...preHandler,
            async (request, reply) => {
                if (!request.authSignInId) return reply.code(403).send({ error: "recorded_sign_in_required" });
            },
            requireNonMachinePresentUserSignIn,
        ],
        schema: {
            body: RevokeLegacyAccountSignInsInputSchema,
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
