import { z } from "zod/mini";
import {
    RESTRICTED_SPAWN_PUBLICATION_PROOF_HEADER,
    SessionRefreshImportV1Schema,
    SessionSecretGrantRequestV1Schema,
    SessionSecretGrantResultV1Schema,
} from "@happier-dev/protocol/deployments/machineSessionSecretGrantV1";

import {
    accessSessionSecretGrantsInTx,
    listSessionRefreshImportsInTx,
    settleSessionRefreshImportInTx,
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
        if (request.body.operation === "refresh") {
            return reply.code(403).send({ ok: false, error: "machine_unavailable" });
        }
        const restricted = request.restrictedMachineSessionAdmission;
        const proof = request.headers[RESTRICTED_SPAWN_PUBLICATION_PROOF_HEADER];
        const actor = { accountId: request.userId, presentUserIssuer: isNonMachinePresentUserSignIn(request),
            ...(request.authSignInId && (request.authMachineId && isVerifiedPresentPersonRequest(request)
                || request.authOtherComputer?.machineId === request.body.machineId)
                ? { machineSignInId: request.authSignInId } : {}),
            ...(typeof proof === 'string' ? { restrictedSpawnPublicationProof: proof } : {}),
            ...(request.body.operation === "pick" ? { authentication: readSessionAccessAuthenticationFromRequest(request) } : {}),
            ...(restricted?.kind === "selected_grants" ? { installedReaderAccountId: restricted.custodianAccountId } : {}) };
        const access = (tx: Parameters<typeof accessSessionSecretGrantsInTx>[0]) =>
            accessSessionSecretGrantsInTx(tx, actor, request.body);
        const value = request.body.operation === "read" ? await inReadSnapshot(access) : await inTx(access);
        return reply.code(value.ok ? 200 : value.error === "grant_invalid" ? 400
            : value.error === "machine_unavailable" ? 403 : 404).send(value);
    });
}

/** Mounted alongside the trusted Account importer once write-back is available. */
export function registerSessionSecretGrantRefreshImportRoutes(app: Fastify) {
    app.get("/v1/account/machine-secret-grant-refreshes", {
        preHandler: app.authenticate,
        schema: { response: { 200: z.strictObject({ imports: z.array(SessionRefreshImportV1Schema) }) } },
    }, async (request, reply) => reply.send({
        imports: await inReadSnapshot(tx => listSessionRefreshImportsInTx(tx, request.userId)),
    }));
    app.post("/v1/account/machine-secret-grant-refreshes/settle", {
        preHandler: app.authenticate, attachValidation: true,
        schema: { body: SessionRefreshImportV1Schema, response: { 200: z.strictObject({ settled: z.boolean() }),
            400: z.strictObject({ settled: z.literal(false) }) } },
    }, async (request, reply) => {
        if (request.validationError) return reply.code(400).send({ settled: false });
        return reply.send({ settled: await inTx(tx => settleSessionRefreshImportInTx(tx, request.userId, request.body)) });
    });
}
