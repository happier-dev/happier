import { SESSION_USAGE_LIMIT_WAITS_PATH_V1, SessionUsageLimitWaitPageV1Schema } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';
import { SESSION_LIST_PAGE_DEFAULT_LIMIT, SESSION_LIST_PAGE_MAX_LIMIT } from '@happier-dev/protocol/sessions/listing/query';
import { readSessionUsageLimitWaits } from '@/app/session/metadata/sessionUsageLimitWait';
import { decodeSessionStoredContent, withSessionContentSelect } from '@/storage/sessionMachineStoredContent';
import { UsageSessionTimingV1Schema } from '@happier-dev/protocol/usage/usageWorkEvidence';
import { z } from "zod/mini";
import { SESSION_METADATA_LAYOUT_VERSION_V1, SessionMetadataActiveConflictV1Schema, SessionMetadataInactiveModelIntentOwnerPatchV1Schema, SessionMetadataInactiveModelIntentPatchSuccessV1Schema, SessionMetadataInactiveModelIntentPatchV1Schema, SessionMetadataInactiveModelIntentVersionConflictV1Schema, SessionMetadataTuplePatchSuccessV1Schema, SessionMetadataTuplePatchV1Schema, SessionMetadataVersionConflictV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';

import {
    patchSession,
    updateAdmittedSessionMetadataEnvelopeTuple,
} from "@/app/session/sessionWriteService";
import {
    createSessionMetadataPrivacyUpgradeRequiredResponse,
} from "@/app/session/metadata/sessionMetadataRecipientProjection";
import { publishSessionCurrentViewUpdates, publishSessionCurrentViewRecoveryWake } from "@/app/session/metadata/publishSessionCurrentViewUpdates";
import { db } from "@/storage/db";
import {
    enforceCurrentAccountStoredContentCompatibilityForHttpRequest,
} from "@/app/clientCompatibility/accountStoredContentCompatibility";
import { type Fastify } from "../../types";
import { readSessionAccessAuthenticationFromRequest } from "@/app/session/access/sessionAccessAuthentication";
import { SessionTeamCredentialBindingMetadataPatchV1Schema, SessionTeamCredentialBindingMutationRejectionV1Schema } from '@happier-dev/protocol/teams/credentials/sessionBindingV1';
import { PRESENT_USER_REQUIRED_ERROR } from "@/app/api/utils/apiTokenRouteAdmission";
import { AccountRouteAuthenticationForbiddenResponseSchema } from "@/app/api/utils/enableAuthentication";
import { log } from "@/utils/logging/log";
import {
    SessionExternalIdentityClaimConflictV1Schema,
    SessionExternalIdentityClaimRequestV1Schema,
    SessionExternalIdentityClaimResponseV1Schema,
} from "@happier-dev/protocol/sessions/control/contract";
import { sessionExternalIdentityClaim } from "@/app/session/external/sessionExternalIdentityClaim";

export function registerSessionPatchRoute(app: Fastify) {
    app.get(SESSION_USAGE_LIMIT_WAITS_PATH_V1, {
        preHandler: app.authenticate,
        schema: { querystring: z.strictObject({
            sessionId: z.optional(z.string().check(z.minLength(1))),
            cursor: z.optional(z.string().check(z.minLength(1))),
            limit: z._default(z.coerce.number().check(z.int(), z.minimum(1), z.maximum(SESSION_LIST_PAGE_MAX_LIMIT)), SESSION_LIST_PAGE_DEFAULT_LIMIT),
        }), response: { 200: SessionUsageLimitWaitPageV1Schema } },
    }, async request => readSessionUsageLimitWaits({ accountId: request.userId, ...request.query }));
    const legacyPatchBodySchema = z.strictObject({
        usageTimingV1: z.optional(UsageSessionTimingV1Schema),
        metadata: z.optional(z.strictObject({
            ciphertext: z.string(),
            expectedVersion: z.number().check(z.int(), z.minimum(0)),
        })),
        agentState: z.optional(z.strictObject({
            ciphertext: z.nullable(z.string()),
            expectedVersion: z.number().check(z.int(), z.minimum(0)),
        })),
    });
    app.patch('/v2/sessions/:sessionId', {
        preHandler: app.authenticate,
        attachValidation: true,
        config: { restrictedCredentialBinding: { scope: "session", session: "params.sessionId" } },
        schema: {
            params: z.object({ sessionId: z.string() }),
            body: z.union([
                SessionMetadataTuplePatchV1Schema,
                SessionMetadataInactiveModelIntentOwnerPatchV1Schema,
                SessionMetadataInactiveModelIntentPatchV1Schema,
                SessionTeamCredentialBindingMetadataPatchV1Schema,
                SessionExternalIdentityClaimRequestV1Schema,
                legacyPatchBodySchema,
            ]),
            response: {
                200: z.union([
                    SessionExternalIdentityClaimResponseV1Schema,
                    SessionMetadataTuplePatchSuccessV1Schema,
                    SessionMetadataInactiveModelIntentPatchSuccessV1Schema,
                    SessionMetadataInactiveModelIntentVersionConflictV1Schema,
                    z.object({
                        success: z.literal(true),
                        metadata: z.optional(z.object({ version: z.number() })),
                        agentState: z.optional(z.object({ version: z.number() })),
                    }),
                    z.object({
                        success: z.literal(false),
                        error: z.literal("version-mismatch"),
                        metadataLayoutVersion: z.optional(z.number().check(z.int(), z.nonnegative())),
                        metadata: z.optional(z.object({ version: z.number(), value: z.nullable(z.string()) })),
                        agentState: z.optional(z.object({ version: z.number(), value: z.nullable(z.string()) })),
                    }),
                ]),
                400: z.object({ error: z.literal("Invalid parameters") }),
                403: z.union([
                    SessionTeamCredentialBindingMutationRejectionV1Schema,
                    AccountRouteAuthenticationForbiddenResponseSchema,
                    z.object({ error: z.literal("Forbidden") }),
                    z.object({ error: z.literal(PRESENT_USER_REQUIRED_ERROR) }),
                    z.object({ error: z.literal("session_access_authentication_required") }),
                    z.object({ error: z.literal("team_seat_required") }),
                ]),
                404: z.object({ error: z.literal("Session not found") }),
                409: z.union([
                    z.object({
                        error: z.literal("Session metadata privacy upgrade required"),
                        code: z.literal("metadata_privacy_upgrade_required"),
                    }),
                    SessionMetadataVersionConflictV1Schema,
                    SessionMetadataActiveConflictV1Schema,
                    z.strictObject({
                        code: z.literal(
                            "session_publisher_authority_lost",
                        ),
                    }),
                    SessionTeamCredentialBindingMutationRejectionV1Schema,
                    SessionExternalIdentityClaimConflictV1Schema,
                ]),
                426: z.unknown(),
                503: z.object({ error: z.literal("session_access_authentication_unavailable") }),
                500: z.object({ error: z.literal("Failed to update session") }),
            },
        },
    }, async (request, reply) => {
        if (request.validationError) {
            return reply.code(400).send({ error: "Invalid parameters" });
        }
        // A restricted Runner credential is issued for its own Session's shared
        // editor tuple. The owner metadata modes this endpoint also carries —
        // model intent and Team credential binding — remain present-user writes,
        // so the Runner is refused here rather than at the credential boundary,
        // which knows only the Session this request names. The Runner may also
        // record the external identity of the conversation its Session hosts.
        if (
            request.authTokenKind === "ephemeral_session_runner"
            && !("mode" in request.body && request.body.mode === "shared_editor")
            && !("externalIdentityTag" in request.body)
        ) {
            return reply.code(403).send({ error: "Forbidden" });
        }
        const userId = request.userId;
        const { sessionId } = request.params;
        if ("externalIdentityTag" in request.body) {
            const claim = await sessionExternalIdentityClaim({
                actorUserId: userId,
                sessionId,
                externalIdentityTag: request.body.externalIdentityTag,
                authentication: readSessionAccessAuthenticationFromRequest(request),
            });
            if (claim.ok) return reply.send({ externalIdentity: claim.externalIdentity });
            if (claim.error === "conflict") {
                return reply.code(409).send({ code: "session_external_identity_conflict" as const, reason: claim.reason });
            }
            if (claim.error === "session_access_authentication_unavailable") {
                return reply.code(503).send({ error: "session_access_authentication_unavailable" });
            }
            return reply.code(403).send({ error: claim.error === "forbidden" ? "Forbidden" as const : claim.error });
        }
        if ("mode" in request.body) {
            const tupleBody = request.body;
            if (
                !await enforceCurrentAccountStoredContentCompatibilityForHttpRequest(
                    request,
                    reply,
                )
            ) {
                return;
            }
            const tupleInput = tupleBody.mode === "shared_editor"
                || tupleBody.mode === "owner_team_credential_binding"
                ? {
                    ...tupleBody,
                    actorUserId: userId,
                    sessionId,
                    authentication: readSessionAccessAuthenticationFromRequest(request),
                }
                : { ...tupleBody, actorUserId: userId, sessionId };
            const tupleResult = await updateAdmittedSessionMetadataEnvelopeTuple(tupleInput, { publishCurrentView: true });
            if (!tupleResult.ok) {
                if (tupleResult.error === "invalid-params") return reply.code(400).send({ error: "Invalid parameters" });
                if (tupleResult.error === "forbidden") return reply.code(403).send({ error: "Forbidden" });
                if (tupleResult.error === "session_access_authentication_required") {
                    return reply.code(403).send({ error: "session_access_authentication_required" });
                }
                if (tupleResult.error === "session_access_authentication_unavailable") {
                    return reply.code(503).send({ error: "session_access_authentication_unavailable" });
                }
                if (tupleResult.error === "team_seat_required") return reply.code(403).send({ error: tupleResult.error });
                if (tupleResult.error === "session-not-found") return reply.code(404).send({ error: "Session not found" });
                if (tupleResult.error === "session_active") {
                    return reply.code(409).send({
                        code: "session_active" as const,
                    });
                }
                if (tupleResult.error === "publisher-superseded") {
                    return reply.code(409).send({
                        code:
                            "session_publisher_authority_lost" as const,
                    });
                }
                if (tupleResult.error === "session_team_credential_binding_rejected") {
                    if (!tupleResult.reason) {
                        return reply.code(500).send({ error: "Failed to update session" });
                    }
                    return reply.code(tupleResult.reason === 'team_seat_required' ? 403 : 409).send({
                        code: "session_team_credential_binding_rejected" as const,
                        reason: tupleResult.reason,
                    });
                }
                if (tupleResult.error === "metadata_privacy_upgrade_required") {
                    return reply.code(409).send(
                        createSessionMetadataPrivacyUpgradeRequiredResponse(),
                    );
                }
                if (tupleResult.error === "version-mismatch") {
                    if (!tupleResult.current) {
                        return reply.code(500).send({ error: "Failed to update session" });
                    }
                    if (
                        tupleResult.current.metadataLayoutVersion
                        !== SESSION_METADATA_LAYOUT_VERSION_V1
                    ) {
                        return reply.code(409).send(
                            createSessionMetadataPrivacyUpgradeRequiredResponse(),
                        );
                    }
                    return reply.code(409).send({
                        code: "session_metadata_version_conflict" as const,
                        metadataLayoutVersion:
                            SESSION_METADATA_LAYOUT_VERSION_V1,
                        sharedMetadata: {
                            version: tupleResult.current.sharedMetadata.version,
                        },
                        ...(tupleResult.current.agentState
                            ? {
                                agentState: {
                                    version: tupleResult.current.agentState.version,
                                },
                            }
                            : {}),
                    });
                }
                return reply.code(500).send({ error: "Failed to update session" });
            }

            // The tuple and its recipient cursors are committed. Realtime
            // publication cannot hold or contradict that mutation receipt.
            log({ module: "session-metadata", sessionId, mode: tupleBody.mode, phase: "committed" }, "Session metadata mutation committed");
            reply.send({
                success: true as const,
                metadataLayoutVersion: tupleResult.metadataLayoutVersion,
                sharedMetadata: { version: tupleResult.sharedMetadata.version },
                ...(tupleBody.mode !== "shared_editor"
                    ? { agentState: { version: tupleResult.agentState.version } }
                    : {}),
            });
            log({ module: "session-metadata", sessionId, mode: tupleBody.mode, phase: "publication_started" }, "Publishing committed Session metadata");
            try {
                const published = await publishSessionCurrentViewUpdates({
                    sessionId,
                    recipientCursors: tupleResult.recipientCursors,
                    source: {
                        kind: "envelope_tuple_v1",
                        sessionOwnerId: tupleResult.sessionOwnerId,
                        ownerAccountMode: tupleResult.ownerAccountMode,
                        sharedMetadata: tupleResult.sharedMetadata,
                        ownerMetadata: tupleResult.ownerMetadata,
                        agentState: tupleResult.agentState,
                        runtimeProjection: tupleResult.runtimeProjection,
                        ...(tupleResult.changed ? { changed: tupleResult.changed } : {}),
                        ...(tupleResult.projectKey !== undefined ? { projectKey: tupleResult.projectKey } : {}),
                        ...(tupleResult.workspaceId !== undefined ? { workspaceId: tupleResult.workspaceId } : {}),
                        ...(tupleResult.botPausedAt !== undefined ? { botPausedAt: tupleResult.botPausedAt } : {}),
                    },
                });
                log({ module: "session-metadata", sessionId, mode: tupleBody.mode,
                    phase: published.ok ? "publication_submitted" : "publication_failed",
                    ...(published.ok ? {} : { level: "warn" }) },
                published.ok ? "Submitted committed Session metadata publication" : "Failed to publish committed Session metadata");
            } catch {
                log({ module: "session-metadata", level: "warn", sessionId, mode: tupleBody.mode, phase: "publication_failed" }, "Failed to publish committed Session metadata");
            }
            return reply;
        }

        const conditionedMutation = "inactiveModelIntent" in request.body
            ? request.body.inactiveModelIntent
            : null;
        const metadata = conditionedMutation?.metadata
            ?? (
                "metadata" in request.body
                    ? request.body.metadata
                    : undefined
            );
        const agentState = "agentState" in request.body
            ? request.body.agentState
            : undefined;
        const sessionExpectation =
            conditionedMutation?.sessionExpectation;

        const result = await patchSession({
            publishCurrentView: true,
            actorUserId: userId,
            sessionId,
            authentication: readSessionAccessAuthenticationFromRequest(request),
            metadata: metadata ? { ciphertext: metadata.ciphertext, expectedVersion: metadata.expectedVersion } : undefined,
            agentState: agentState ? { ciphertext: agentState.ciphertext, expectedVersion: agentState.expectedVersion } : undefined,
            sessionExpectation,
            usageTimingV1: request.body.usageTimingV1,
        });

        if (!result.ok) {
            if (result.error === "invalid-params") return reply.code(400).send({ error: "Invalid parameters" });
            if (result.error === "forbidden") return reply.code(403).send({ error: "Forbidden" });
            if (result.error === "session-not-found") return reply.code(404).send({ error: "Session not found" });
            if (result.error === "session_active") {
                return reply.code(409).send({
                    code: "session_active" as const,
                });
            }
            if (result.error === "metadata_privacy_upgrade_required") {
                return reply.code(409).send(
                    createSessionMetadataPrivacyUpgradeRequiredResponse(),
                );
            }
            if (result.error === "version-mismatch") {
                if (!result.current) {
                    return reply.code(500).send({ error: "Failed to update session" });
                }
                if (conditionedMutation) {
                    if (!result.current.metadata) {
                        return reply.code(500).send({
                            error: "Failed to update session",
                        });
                    }
                    return reply.send(
                        SessionMetadataInactiveModelIntentVersionConflictV1Schema
                            .parse({
                                success: false as const,
                                error: "version-mismatch" as const,
                                metadata: result.current.metadata,
                            }),
                    );
                }
                return reply.send({
                    success: false as const,
                    error: "version-mismatch" as const,
                    ...(result.current?.metadata ? { metadata: result.current.metadata } : {}),
                    ...(result.current?.agentState ? { agentState: result.current.agentState } : {}),
                });
            }
            return reply.code(500).send({ error: "Failed to update session" });
        }

        const mode = conditionedMutation ? "inactive_model_intent" : "legacy";
        log({ module: "session-metadata", sessionId, mode, phase: "committed" }, "Session metadata mutation committed");
        if (conditionedMutation) {
            if (!result.metadata) {
                return reply.code(500).send({
                    error: "Failed to update session",
                });
            }
            reply.send(
                SessionMetadataInactiveModelIntentPatchSuccessV1Schema.parse({
                    success: true as const,
                    metadata: { version: result.metadata.version },
                }),
            );
        } else {
            reply.send({
                success: true as const,
                ...(result.metadata ? { metadata: { version: result.metadata.version } } : {}),
                ...(result.agentState ? { agentState: { version: result.agentState.version } } : {}),
            });
        }
        log({ module: "session-metadata", sessionId, mode, phase: "publication_started" }, "Publishing committed Session metadata");
        try {
            const currentSession = await db.session.findUnique({
                where: { id: sessionId },
                select: withSessionContentSelect({
                    accountId: true,
                    metadata: true,
                    metadataVersion: true,
                    metadataLayoutVersion: true,
                    ownerMetadata: true,
                    agentState: true,
                    agentStateVersion: true,
                }),
            }).then(decodeSessionStoredContent);
            const published = currentSession ? await publishSessionCurrentViewUpdates({
                sessionId,
                recipientCursors: result.recipientCursors,
                source: { kind: "legacy_v0", sessionOwnerId: userId, session: currentSession },
            }) : { ok: false };
            if (!currentSession) publishSessionCurrentViewRecoveryWake({ sessionId, recipientCursors: result.recipientCursors,
                source: { kind: 'legacy_v0', sessionOwnerId: userId } });
            log({ module: "session-metadata", sessionId, mode,
                phase: published.ok ? "publication_submitted" : "publication_failed",
                ...(published.ok ? {} : { level: "warn" }) },
            published.ok ? "Submitted committed Session metadata publication" : "Failed to publish committed Session metadata");
        } catch {
            publishSessionCurrentViewRecoveryWake({ sessionId, recipientCursors: result.recipientCursors,
                source: { kind: 'legacy_v0', sessionOwnerId: userId } });
            log({ module: "session-metadata", level: "warn", sessionId, mode, phase: "publication_failed" }, "Failed to publish committed Session metadata");
        }
        return reply;
    });
}
