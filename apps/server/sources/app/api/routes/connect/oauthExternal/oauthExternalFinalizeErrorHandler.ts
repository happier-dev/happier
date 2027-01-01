import { teamErrorHttpStatusV1, TeamSeatsRequiredDetailsV1Schema } from "@happier-dev/protocol/teams/errors";
import { z } from "zod/mini";
import type { FastifyError, FastifyReply, FastifyRequest } from "fastify";

import { accountDirectoryAuthErrorHandler } from "@/app/accountDirectory/accountDirectoryErrors";
import { deleteOAuthPendingBestEffort } from "../connectRoutes.oauthPending";
import { AUTH_PROVIDER_CONFIGURATION_CHANGED_ERROR, ExternalOAuthAccountProofRejected, OAuthProviderConfigurationChangedError } from "./oauthExternalErrors";
import { TeamOAuthAdmissionAbort } from "@/app/teams/memberships/teamOAuthAdmission";
import { InvalidUsernameError, UsernameTakenError } from "@/app/social/usernameUpdate";
import { FreshAccountProvisionAbort } from '@/app/auth/provisionFreshAccountInTx';

export const ExternalOAuthTeamCapacityRefusalSchema = z.strictObject({
    error: z.literal("team_seats_required"),
    details: TeamSeatsRequiredDetailsV1Schema,
});

export async function oauthExternalFinalizeErrorHandler(error: FastifyError, request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply> {
    if (error.validation) {
        return reply.code(400).send({ error: 'invalid-proof' });
    }
    if (error instanceof FreshAccountProvisionAbort && error.code === 'terms_acceptance_required') {
        return reply.code(403).send({ error: 'terms_acceptance_required' });
    }
    if (error instanceof ExternalOAuthAccountProofRejected) {
        reply.code(400).send({ error: 'invalid-signature' });
        return reply;
    }
    // Another submit used this sign-in, or it expired meanwhile: the person starts it again.
    if (error.message === 'invalid-pending') {
        reply.code(400).send({ error: 'invalid-pending' });
        return reply;
    }
    if (error instanceof UsernameTakenError) {
        reply.code(409).send({ error: 'username-taken' });
        return reply;
    }
    if (error instanceof InvalidUsernameError) {
        reply.code(400).send({ error: 'invalid-username' });
        return reply;
    }
    if (error instanceof TeamOAuthAdmissionAbort) {
        // The bounded continuation participates in the rejected transaction.
        // Keep its rolled-back, still-expiring row intact so a recoverable policy
        // or mailbox correction can retry without leaving partial Account facts.
        if (error.refusal) {
            return reply.code(teamErrorHttpStatusV1(error.refusal.error)).send(error.refusal);
        }
        if (error.code === "team_authentication_required") {
            reply.code(403).send({ error: error.code });
        } else {
            reply.code(503).send({ error: error.code });
        }
        return reply;
    }
    if (!(error instanceof OAuthProviderConfigurationChangedError)
        && error.message !== AUTH_PROVIDER_CONFIGURATION_CHANGED_ERROR
        && error.message !== "auth_provider_unavailable") {
        accountDirectoryAuthErrorHandler(error, request, reply);
        return reply;
    }
    // Run outside the rejected mutation transaction so its rollback cannot revive stale state.
    const pendingKey = error instanceof OAuthProviderConfigurationChangedError
        ? error.pendingKey
        : request.body && typeof request.body === "object" && "pending" in request.body
            && typeof request.body.pending === "string" ? request.body.pending : "";
    await deleteOAuthPendingBestEffort(pendingKey);
    reply.code(409).send({ error: AUTH_PROVIDER_CONFIGURATION_CHANGED_ERROR });
    return reply;
}
