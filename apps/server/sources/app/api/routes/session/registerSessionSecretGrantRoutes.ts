import { z } from "zod/mini";
import {
    RESTRICTED_SPAWN_PUBLICATION_PROOF_HEADER,
    REQUESTER_SIGN_IN_RENEWALS_PATH_V1,
    RequesterSignInRenewalsResponseV1Schema,
    SessionLentAccountsResponseV1Schema,
    SessionSecretGrantRequestV1Schema,
    SessionSecretGrantResultV1Schema,
} from "@happier-dev/protocol/deployments/machineSessionSecretGrantV1";

import { EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER } from "@happier-dev/protocol/actions";

import { publishApiTokenStartSecretsInTx } from "@/app/session/secretGrants/apiTokenStartSecrets";
import {
    accessSessionSecretGrantsInTx,
    readSessionLentAccountsInTx,
    readSessionProjectSelectionInTx,
    listWaitingRequesterSignInRenewalsInTx,
} from "@/app/session/secretGrants/sessionSecretGrants";
import { readSessionAccessAuthenticationFromRequest } from "@/app/session/access/sessionAccessAuthentication";
import { AccountRouteAuthenticationForbiddenResponseSchema } from "@/app/api/utils/enableAuthentication";
import { isNonMachinePresentUserSignIn, isVerifiedPresentPersonRequest } from "@/app/api/utils/requirePresentUser";
import { inReadSnapshot, inTx } from "@/storage/inTx";
import { type Fastify } from "../../types";

/** Saved Secrets and connected services delivered to one Session's admitted Machine installation. */
export function registerSessionSecretGrantRoutes(app: Fastify) {
    const result = SessionSecretGrantResultV1Schema;
    app.post("/v1/sessions/:sessionId/machine-secret-grants", {
        preHandler: app.authenticate, attachValidation: true,
        config: { restrictedCredentialBinding: { scope: "session", session: "params.sessionId", machine: "body.machineId" } },
        schema: { params: z.strictObject({ sessionId: z.string().check(z.minLength(1)) }), body: SessionSecretGrantRequestV1Schema,
            response: { 200: result, 400: result, 403: z.union([result, AccountRouteAuthenticationForbiddenResponseSchema]), 404: result } },
    }, async (request, reply) => {
        if (request.validationError || request.params.sessionId !== request.body.sessionId) {
            return reply.code(400).send({ ok: false, error: "grant_invalid" });
        }
        const restricted = request.restrictedMachineSessionAdmission;
        const proof = request.headers[RESTRICTED_SPAWN_PUBLICATION_PROOF_HEADER];
        const changesProject = request.body.operation === "set" && request.body.project !== undefined;
        const presentUserIssuer = isNonMachinePresentUserSignIn(request)
            && !(changesProject && (request.authOtherComputer || request.externalActionExecutionAuthorized));
        const actor = { accountId: request.userId, presentUserIssuer,
            ...(presentUserIssuer && request.authSignInId ? { requesterSignInIssuerEpoch: request.authTokenEpoch } : {}),
            ...(request.authSignInId && (request.authMachineId && isVerifiedPresentPersonRequest(request)
                || request.authOtherComputer?.machineId === request.body.machineId)
                ? { machineSignInId: request.authSignInId } : {}),
            ...(typeof proof === 'string' ? { restrictedSpawnPublicationProof: proof } : {}),
            ...(request.body.operation === "pick" ? { authentication: readSessionAccessAuthenticationFromRequest(request) } : {}),
            ...(restricted?.kind === "selected_grants" && request.body.operation === "set" ? { enrolledStepIssuer: true } : {}),
            ...(restricted?.kind === "selected_grants" ? { installedReaderAccountId: restricted.custodianAccountId } : {}) };
        const access = (tx: Parameters<typeof accessSessionSecretGrantsInTx>[0]) =>
            accessSessionSecretGrantsInTx(tx, actor, request.body);
        const token = request.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER];
        const start = restricted?.kind === "selected_grants" ? restricted.apiTokenStart : undefined;
        if (request.body.operation === "read" && start && typeof token === "string") {
            await inTx(tx => publishApiTokenStartSecretsInTx(tx, { binding: start, token, sessionId: request.params.sessionId }));
        }
        const value = request.body.operation === "read" ? await inReadSnapshot(access) : await inTx(access);
        return reply.code(value.ok ? 200 : value.error === "grant_invalid" ? 400
            : value.error === "machine_unavailable" ? 403 : 404).send(value);
    });
    app.get(REQUESTER_SIGN_IN_RENEWALS_PATH_V1, {
        preHandler: app.authenticate,
        schema: { querystring: z.strictObject({ machineId: z.optional(z.string().check(z.minLength(1))) }),
            response: { 200: RequesterSignInRenewalsResponseV1Schema, 403: z.union([result, AccountRouteAuthenticationForbiddenResponseSchema]) } },
    }, async (request, reply) => {
        if (!isNonMachinePresentUserSignIn(request)) return reply.code(403).send({ ok: false, error: "machine_unavailable" });
        const { machineId } = request.query;
        return { sessions: await inReadSnapshot(tx => listWaitingRequesterSignInRenewalsInTx(tx, request.userId, machineId ? [machineId] : undefined)) };
    });
    app.get("/v1/sessions/:sessionId/machine-secret-grants/lent", {
        preHandler: app.authenticate,
        schema: { params: z.strictObject({ sessionId: z.string().check(z.minLength(1)) }),
            querystring: z.object({ project: z.optional(z.literal("1")) }),
            response: { 200: SessionLentAccountsResponseV1Schema, 403: z.union([result, AccountRouteAuthenticationForbiddenResponseSchema]) } },
    }, async (request, reply) => {
        const project = request.query.project === "1";
        if (!isNonMachinePresentUserSignIn(request) || (project && (request.authOtherComputer || request.externalActionExecutionAuthorized))) {
            return reply.code(403).send({ ok: false, error: "machine_unavailable" });
        }
        const input = { accountId: request.userId, sessionId: request.params.sessionId };
        return inReadSnapshot(async tx => ({
            lent: await readSessionLentAccountsInTx(tx, input),
            ...(project ? { projectSelection: await readSessionProjectSelectionInTx(tx, input) } : {}),
        }));
    });
}
