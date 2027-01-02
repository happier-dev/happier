import { z } from "zod/mini";
import {
    RESTRICTED_SPAWN_PUBLICATION_PROOF_HEADER,
    REQUESTER_SIGN_IN_RENEWALS_PATH_V1,
    RequesterSignInRenewalsResponseV1Schema,
    SessionLentAccountsResponseV1Schema,
    SessionSecretGrantRequestV1Schema,
    SessionSecretGrantResultV1Schema,
} from "@happier-dev/protocol/deployments/machineSessionSecretGrantV1";

import { SESSION_METADATA_LAYOUT_VERSION_V1 } from "@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1";
import { enforceCurrentAccountStoredContentCompatibilityForHttpRequest } from "@/app/clientCompatibility/accountStoredContentCompatibility";
import { publishSessionCurrentViewUpdates } from "@/app/session/metadata/publishSessionCurrentViewUpdates";
import {
    matchesAdmittedDirectModelChange,
    readAdmittedDirectModelChangeInTx,
} from "@/app/session/secretGrants/directModelChange";
import { toEnvelopeTupleCurrentViewSource, updateAdmittedSessionMetadataEnvelopeTuple } from "@/app/session/sessionWriteService";
import { validateSessionTeamCredentialBindingIntentsInTx } from "@/app/teams/credentials/sessionBinding";
import { log } from "@/utils/logging/log";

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
import { isDirectMachineSignIn, isNonMachinePresentUserSignIn, isVerifiedPresentPersonRequest } from "@/app/api/utils/requirePresentUser";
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
        const token = request.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER];
        const body = request.body;
        if (restricted?.kind === "selected_grants" && body.operation === "pick"
            && (typeof proof !== "string" || proof !== token)) {
            return reply.code(403).send({ ok: false, error: "machine_unavailable" });
        }
        if (body.operation === "pick" && body.modelChange) {
            if (typeof proof !== "string") {
                return reply.code(403).send({ ok: false, error: "machine_unavailable" });
            }
            const result = await inReadSnapshot(async tx => {
                const admitted = await readAdmittedDirectModelChangeInTx(tx, {
                    proof, sessionId: body.sessionId, accountId: request.userId,
                });
                if (!admitted || admitted.placement.machineId !== body.machineId
                    || admitted.placement.installationId !== body.installationId
                    || !matchesAdmittedDirectModelChange(admitted.selection, body.teamCredentialBindings)) {
                    return { ok: false, reason: "authentication_unavailable" } as const;
                }
                return validateSessionTeamCredentialBindingIntentsInTx(tx, {
                    sessionId: body.sessionId, accountId: request.userId, intents: body.teamCredentialBindings,
                    authentication: readSessionAccessAuthenticationFromRequest(request),
                });
            });
            return result.ok ? reply.send({ ok: true, grants: [] })
                : reply.code(400).send({ ok: false, error: "grant_invalid", reason: result.reason });
        }

        if (body.operation === "set" && body.modelChange) {
            const [grant] = body.grants;
            if (typeof proof !== "string" || body.requesterSignInId || body.project !== undefined || body.grants.length !== 1 || !grant
                || grant.sessionId !== body.sessionId || grant.machineId !== body.machineId
                || grant.installationId !== body.installationId) {
                return reply.code(400).send({ ok: false, error: "grant_invalid", reason: "authentication_unavailable" });
            }
            if (!await enforceCurrentAccountStoredContentCompatibilityForHttpRequest(request, reply)) return;
            const result = await updateAdmittedSessionMetadataEnvelopeTuple({
                ...body.modelChange, actorUserId: request.userId, sessionId: body.sessionId,
                authentication: readSessionAccessAuthenticationFromRequest(request),
            }, { publishCurrentView: true }, { io: app.machineDaemonPresence },
            { requireUnarchivedSession: true, directModelPublication: { proof, grant } });
            if (!result.ok) {
                if (result.error === "version-mismatch" && result.current?.metadataLayoutVersion === SESSION_METADATA_LAYOUT_VERSION_V1) {
                    return reply.send({ ok: true, grants: [], metadataWrite: {
                        code: "session_metadata_version_conflict", metadataLayoutVersion: SESSION_METADATA_LAYOUT_VERSION_V1,
                        sharedMetadata: { version: result.current.sharedMetadata.version },
                        ...(result.current.agentState ? { agentState: { version: result.current.agentState.version } } : {}),
                    } });
                }
                if (result.error === "session-not-found") {
                    return reply.code(404).send({ ok: false, error: "session_unavailable" });
                }
                return reply.code(400).send({
                    ok: false, error: "grant_invalid", reason: result.reason ?? "authentication_unavailable",
                });
            }
            reply.send({ ok: true, grants: [], metadataWrite: {
                success: true, metadataLayoutVersion: result.metadataLayoutVersion,
                sharedMetadata: { version: result.sharedMetadata.version }, agentState: { version: result.agentState.version },
            } });
            try {
                const published = await publishSessionCurrentViewUpdates({
                    sessionId: body.sessionId, recipientCursors: result.recipientCursors,
                    source: toEnvelopeTupleCurrentViewSource(result),
                });
                if (published.ok) return reply;
            } catch {
                // Publication follows the committed mutation receipt.
            }
            log({ module: "session-metadata", sessionId: body.sessionId, level: "warn", phase: "publication_failed" },
                "Failed to publish committed Session metadata");
            return reply;
        }
        const changesAttachedSelection = request.body.operation === "set"
            && (request.body.project !== undefined || request.body.connectedAccountPick !== undefined);
        const presentUserIssuer = isNonMachinePresentUserSignIn(request)
            && !(changesAttachedSelection && (request.authOtherComputer || request.externalActionExecutionAuthorized));
        const actor = { accountId: request.userId, presentUserIssuer,
            attachedSavedSecretIssuer: presentUserIssuer && !request.authOtherComputer && isVerifiedPresentPersonRequest(request),
            ...(presentUserIssuer && request.authSignInId ? { requesterSignInIssuerEpoch: request.authTokenEpoch } : {}),
            ...(request.authTokenKind === 'terminal' && isDirectMachineSignIn(request) && isVerifiedPresentPersonRequest(request)
                ? { presentTerminalPublisherSignInId: request.authSignInId } : {}),
            ...(request.authAuthority === 'account_automation' && isDirectMachineSignIn(request)
                ? { agentMachineSignInId: request.authSignInId } : {}),
            ...(request.authSignInId && (request.authMachineId && isVerifiedPresentPersonRequest(request)
                || request.authOtherComputer?.machineId === request.body.machineId)
                ? { machineSignInId: request.authSignInId } : {}),
            ...(typeof proof === 'string' ? { restrictedSpawnPublicationProof: proof } : {}),
            ...(request.body.operation === "pick" ? { authentication: readSessionAccessAuthenticationFromRequest(request) } : {}),
            ...(restricted?.kind === "selected_grants" && (body.operation === "set" || body.operation === "pick") ? { enrolledStepIssuer: true } : {}),
            ...(restricted?.kind === "selected_grants" ? { installedReaderAccountId: restricted.custodianAccountId } : {}) };
        const access = (tx: Parameters<typeof accessSessionSecretGrantsInTx>[0]) =>
            accessSessionSecretGrantsInTx(tx, actor, request.body);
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
