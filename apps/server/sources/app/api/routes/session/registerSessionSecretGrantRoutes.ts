import { z } from "zod/mini";
import {
    SessionRefreshImportV1Schema,
    SessionSecretGrantRequestV1Schema,
    SessionSecretGrantResultV1Schema,
} from "@happier-dev/protocol/deployments/machineSessionSecretGrantV1";

import {
    accessSessionSecretGrantsInTx,
    listSessionRefreshImportsInTx,
    settleSessionRefreshImportInTx,
} from "@/app/session/secretGrants/sessionSecretGrants";
import { AccountRouteAuthenticationForbiddenResponseSchema } from "@/app/api/utils/enableAuthentication";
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
        const access = (tx: Parameters<typeof accessSessionSecretGrantsInTx>[0]) =>
            accessSessionSecretGrantsInTx(tx, request.userId, request.body);
        const value = request.body.operation === "read" ? await inReadSnapshot(access) : await inTx(access);
        return reply.code(value.ok ? 200 : value.error === "grant_invalid" ? 400
            : value.error === "machine_unavailable" ? 403 : 404).send(value);
    });

    // Trusted-device import of refreshed credentials. No restricted binding: a
    // Restricted Machine's login cannot list or clear Account refresh imports.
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
