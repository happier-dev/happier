import { AnyClientUpgradeRequiredV1Schema, CLIENT_UPGRADE_REQUIRED_ERROR_CODE, CLIENT_UPGRADE_REQUIRED_HTTP_STATUS } from '@happier-dev/protocol/clientCompatibility/upgradeRequiredV1';
import { SESSION_ORGANIZATION_CURRENT_PROJECTION_VERSION, SESSION_ORGANIZATION_LEGACY_MAX_ATTENTION_STANDINGS } from '@happier-dev/protocol/sessions/organization/constants';
import { SessionOrganizationFolderWriteRequestSchema, CreateOrUpdateSessionOrganizationFolderResponseSchema, CreateOrUpdateSessionOrganizationTagRequestSchema, CreateOrUpdateSessionOrganizationTagResponseSchema, DeleteSessionOrganizationLabelRequestSchema, DeleteSessionOrganizationLabelResponseSchema, DeleteSessionOrganizationFolderRequestSchema, DeleteSessionOrganizationFolderResponseSchema, DeleteSessionOrganizationTagRequestSchema, DeleteSessionOrganizationTagResponseSchema, ImportLegacySessionOrganizationRequestSchema, ImportLegacySessionOrganizationResponseSchema, MoveSessionFolderAssignmentsRequestSchema, MoveSessionFolderAssignmentsResponseSchema, ReorderSessionOrganizationRequestSchema, ReorderSessionOrganizationResponseSchema, UpsertSessionOrganizationLabelRequestSchema, UpsertSessionOrganizationLabelResponseSchema } from '@happier-dev/protocol/sessions/organization/mutations';
import { getResolvedLazyDefinitionValue } from '@happier-dev/protocol/lazyZodSchema';
import { SessionOrganizationSnapshotRequestSchema, SessionOrganizationSnapshotResponseSchema, sessionOrganizationSnapshotRequestFromQueryV1 } from '@happier-dev/protocol/sessions/organization/snapshot';

let resolvedSnapshotRequestSchema: typeof SessionOrganizationSnapshotRequestSchema | null = null;
function getResolvedSnapshotRequestSchema(): typeof SessionOrganizationSnapshotRequestSchema {
    if (resolvedSnapshotRequestSchema === null) {
        void SessionOrganizationSnapshotRequestSchema._zod;
        resolvedSnapshotRequestSchema = getResolvedLazyDefinitionValue(
            SessionOrganizationSnapshotRequestSchema,
        ) as typeof SessionOrganizationSnapshotRequestSchema;
    }
    return resolvedSnapshotRequestSchema;
}
import { SetSessionAppearanceRequestSchema, SetSessionAppearanceResponseSchema } from '@happier-dev/protocol/sessions/organization/appearances';
import { z } from "zod/mini";
import { ResourceSpaceMembershipMutationV1Schema, ResourceSpaceMembershipMutationResultV1Schema, ResourceSpaceMembershipQueryV1Schema, ResourceSpaceMembershipQueryResultV1Schema } from '@happier-dev/protocol/collections/spaces/resourceSpaceMembershipV1';
import { mutateResourceSpaceMembership } from '@/app/session/organization/organizationMutations';
import { fetchResourceSpaceMemberships } from '@/app/session/organization/organizationQueries';

import { enforceCurrentAccountStoredContentCompatibilityForHttpRequest } from "@/app/clientCompatibility/accountStoredContentCompatibility";
import { createServerFeatureGatedRouteApp, isServerFeatureEnabledForHome } from "@/app/features/catalog/serverFeatureGate";
import { AccountRouteAuthenticationForbiddenResponseSchema } from '@/app/api/utils/enableAuthentication';
import { recordAssembledResponse } from '@/app/api/utils/enableSchemaValidation';
import { makeHttpEntityTag, sendJsonWithHttpEntityTag } from '@/app/api/utils/httpEntityTag';
import { PRESENT_USER_REQUIRED_ERROR, requirePresentUser } from '@/app/api/utils/requirePresentUser';
import { SESSION_ORGANIZATION_BATCH_HTTP_PATH_V1, SESSION_ORGANIZATION_BATCH_OP_ACTION_IDS_V1, SessionOrganizationBatchRequestV1Schema, SessionOrganizationBatchResponseV1Schema } from '@happier-dev/protocol/sessions/organization/batch';
import {
    deleteSessionOrganizationFolder,
    deleteSessionOrganizationLabel,
    deleteSessionOrganizationTag,
    importLegacySessionOrganization,
    moveSessionFolderAssignments,
    applySessionOrganizationBatch,
    isWorkflowFolderFilingAdmitted,
    setSessionAppearance,
    upsertSessionOrganizationLabel,
    upsertSessionOrganizationTag,
    upsertSessionOrganizationFolder,
} from "@/app/session/organization/organizationMutations";
import { fetchSessionOrganizationSnapshot } from "@/app/session/organization/organizationQueries";
import { reorderSessionOrganization, reorderSessionPins } from "@/app/session/organization/organizationOrdering";
import { readSessionAccessAuthenticationFromRequest } from "@/app/session/access/sessionAccessAuthentication";
import { type Fastify } from "../../types";

const sessionIdParamsSchema = z.object({
    sessionId: z.string().check(z.minLength(1)),
});

const folderIdParamsSchema = z.object({
    folderId: z.string().check(z.minLength(1)),
});

const tagIdParamsSchema = z.object({
    tagId: z.string().check(z.minLength(1)),
});

export function registerSessionOrganizationRoutes(app: Fastify) {
    app.post('/v2/session-organization/resource-space-memberships', {
        preHandler: app.authenticate,
        schema: { body: ResourceSpaceMembershipMutationV1Schema,
            response: { 200: ResourceSpaceMembershipMutationResultV1Schema, 404: z.strictObject({ error: z.literal('not-found') }) } },
    }, async (request, reply) => {
        const result = await mutateResourceSpaceMembership({ accountId: request.userId, input: request.body });
        if ('error' in result) return reply.code(404).send(result);
        return reply.send(result);
    });
    app.get('/v2/session-organization/resource-space-memberships', {
        preHandler: app.authenticate,
        schema: { querystring: ResourceSpaceMembershipQueryV1Schema, response: { 200: ResourceSpaceMembershipQueryResultV1Schema } },
    }, async (request, reply) => reply.send(await fetchResourceSpaceMemberships({ accountId: request.userId, spaceId: request.query.spaceId })));

    app.get("/v2/session-organization", {
        preHandler: app.authenticate,
        schema: {
            response: {
                200: SessionOrganizationSnapshotResponseSchema,
                304: z.optional(z.null()),
                400: z.object({ error: z.literal("invalid-session-organization-snapshot-request") }),
                403: AccountRouteAuthenticationForbiddenResponseSchema,
                426: AnyClientUpgradeRequiredV1Schema,
            },
        },
    }, async (request, reply) => {
        const parsedRequest = getResolvedSnapshotRequestSchema().safeParse(sessionOrganizationSnapshotRequestFromQueryV1(request.query));
        if (!parsedRequest.success) {
            return reply.code(400).send({ error: "invalid-session-organization-snapshot-request" });
        }
        if (parsedRequest.data.entityKind === 'workflow') {
            await requirePresentUser(request, reply);
            if (reply.sent) return reply;
        }

        const snapshot = await fetchSessionOrganizationSnapshot({
            accountId: request.userId,
            request: parsedRequest.data,
            authentication: readSessionAccessAuthenticationFromRequest(request),
        });

        // Released strict readers cannot parse more than 500 standings. Keep all data and
        // writes intact; only this incompatible read requires an updated projection reader.
        if (
            parsedRequest.data.projectionVersion !== SESSION_ORGANIZATION_CURRENT_PROJECTION_VERSION
            && (snapshot.attentionStandings?.length ?? 0) > SESSION_ORGANIZATION_LEGACY_MAX_ATTENTION_STANDINGS
        ) {
            return reply.code(CLIENT_UPGRADE_REQUIRED_HTTP_STATUS).send({
                error: CLIENT_UPGRADE_REQUIRED_ERROR_CODE,
                requirement: {
                    v: 1,
                    kind: "session-organization",
                    minimumProtocolVersion: SESSION_ORGANIZATION_CURRENT_PROJECTION_VERSION,
                },
            });
        }

        const hasUnavailableDisplayState = (entry: Readonly<{ displayState?: Readonly<{ status: string }> }>) =>
            entry.displayState?.status === "unavailable";
        const includesCurrentOnlyDisplayState = snapshot.folders.some(hasUnavailableDisplayState)
            || snapshot.tags.some(hasUnavailableDisplayState)
            || snapshot.labels.some(hasUnavailableDisplayState)
            || (snapshot.sessionAppearances?.some(hasUnavailableDisplayState) ?? false);
        if (
            includesCurrentOnlyDisplayState
            && !await enforceCurrentAccountStoredContentCompatibilityForHttpRequest(
                request,
                reply,
            )
        ) {
            return;
        }

        const responsePayload = { snapshot };
        const etag = makeHttpEntityTag(JSON.stringify(responsePayload));
        const isEmptySnapshot = snapshot.schemaVersion === 1
            && Number.isSafeInteger(snapshot.version)
            && snapshot.version >= 0
            && snapshot.pins.length === 0
            && snapshot.folders.length === 0
            && snapshot.folderAssignments.length === 0
            && snapshot.tags.length === 0
            && snapshot.tagAssignments.length === 0
            && snapshot.orderEntries.length === 0
            && snapshot.labels.length === 0
            && (snapshot.entityFolderAssignments === undefined || snapshot.entityFolderAssignments.length === 0)
            && (snapshot.attentionStandings === undefined || snapshot.attentionStandings.length === 0)
            && (snapshot.sessionAppearances === undefined || snapshot.sessionAppearances.length === 0);
        return sendJsonWithHttpEntityTag(
            request,
            reply,
            isEmptySnapshot
                ? recordAssembledResponse(SessionOrganizationSnapshotResponseSchema, responsePayload)
                : responsePayload,
            etag,
        );
    });

    app.put("/v2/session-organization/appearances/:sessionId", {
        preHandler: app.authenticate,
        schema: {
            params: sessionIdParamsSchema,
            body: SetSessionAppearanceRequestSchema,
            response: {
                200: SetSessionAppearanceResponseSchema,
                400: z.object({ error: z.literal("invalid-session-appearance") }),
                404: z.object({ error: z.literal("Session not found") }),
                409: z.object({ error: z.literal("session-appearance-limit-exceeded") }),
            },
        },
    }, async (request, reply) => {
        const parsedParams = sessionIdParamsSchema.safeParse(request.params);
        const parsedBody = SetSessionAppearanceRequestSchema.safeParse(request.body);
        if (!parsedParams.success || !parsedBody.success) return reply.code(400).send({ error: "invalid-session-appearance" });
        const access = { accountId: request.userId, sessionId: parsedParams.data.sessionId,
            authentication: readSessionAccessAuthenticationFromRequest(request) };
        const result = await setSessionAppearance({ ...access, request: parsedBody.data });
        if ("error" in result) {
            if (result.error === "session-not-found") return reply.code(404).send({ error: "Session not found" });
            if (result.error === "invalid-display-envelope") return reply.code(400).send({ error: "invalid-session-appearance" });
            return reply.code(409).send({ error: result.error });
        }
        return reply.send(result);
    });

    app.put("/v2/session-organization/order", {
        preHandler: app.authenticate,
        schema: {
            body: ReorderSessionOrganizationRequestSchema,
            response: {
                200: ReorderSessionOrganizationResponseSchema,
                400: z.object({ error: z.literal("invalid-session-organization-order") }),
            },
        },
    }, async (request, reply) => {
        const parsedBody = ReorderSessionOrganizationRequestSchema.safeParse(request.body);
        if (!parsedBody.success) {
            return reply.code(400).send({ error: "invalid-session-organization-order" });
        }

        if (parsedBody.data.scopeKind === "pinned") {
            if (parsedBody.data.entries.some((entry) => entry.itemKind !== "session")) {
                return reply.code(400).send({ error: "invalid-session-organization-order" });
            }
            const result = await reorderSessionPins({
                accountId: request.userId,
                request: parsedBody.data,
                authentication: readSessionAccessAuthenticationFromRequest(request),
            });
            if ("error" in result) {
                return reply.code(400).send({ error: "invalid-session-organization-order" });
            }
            return reply.send(result);
        }

        const result = await reorderSessionOrganization({
            accountId: request.userId,
            request: parsedBody.data,
            authentication: readSessionAccessAuthenticationFromRequest(request),
        });
        if ("error" in result) {
            return reply.code(400).send({ error: "invalid-session-organization-order" });
        }
        return reply.send(result);
    });

    app.post("/v2/session-organization/pins/reorder", {
        preHandler: app.authenticate,
        schema: {
            body: ReorderSessionOrganizationRequestSchema,
            response: {
                200: ReorderSessionOrganizationResponseSchema,
                400: z.object({ error: z.literal("invalid-session-organization-order") }),
            },
        },
    }, async (request, reply) => {
        const parsedBody = ReorderSessionOrganizationRequestSchema.safeParse(request.body);
        if (
            !parsedBody.success ||
            parsedBody.data.scopeKind !== "pinned" ||
            parsedBody.data.entries.some((entry) => entry.itemKind !== "session")
        ) {
            return reply.code(400).send({ error: "invalid-session-organization-order" });
        }

        const result = await reorderSessionPins({
            accountId: request.userId,
            request: parsedBody.data,
            authentication: readSessionAccessAuthenticationFromRequest(request),
        });
        if ("error" in result) {
            return reply.code(400).send({ error: "invalid-session-organization-order" });
        }

        return reply.send(result);
    });

    const folderRoutes = createServerFeatureGatedRouteApp(app, "sessions");

    folderRoutes.post("/v2/session-organization/folders", {
        preHandler: app.authenticate,
        schema: {
            body: SessionOrganizationFolderWriteRequestSchema,
            response: {
                200: CreateOrUpdateSessionOrganizationFolderResponseSchema,
                400: z.object({ error: z.enum(["invalid-session-organization-folder", "invalid-parent-folder"]) }),
                409: z.object({ error: z.literal("session-organization-folder-limit-exceeded") }),
            },
        },
    }, async (request, reply) => {
        const parsedBody = SessionOrganizationFolderWriteRequestSchema.safeParse(request.body);
        if (!parsedBody.success) {
            return reply.code(400).send({ error: "invalid-session-organization-folder" });
        }

        const result = await upsertSessionOrganizationFolder({
            accountId: request.userId,
            request: parsedBody.data,
        });
        if ("error" in result) {
            if (result.error === "session-organization-folder-limit-exceeded") {
                return reply.code(409).send({ error: result.error });
            }
            return reply.code(400).send({ error: result.error === "invalid-parent-folder"
                ? result.error : "invalid-session-organization-folder" });
        }
        return reply.send(result);
    });

    folderRoutes.delete("/v2/session-organization/folders/:folderId", {
        preHandler: app.authenticate,
        schema: {
            params: folderIdParamsSchema,
            body: z.optional(DeleteSessionOrganizationFolderRequestSchema),
            response: {
                200: DeleteSessionOrganizationFolderResponseSchema,
                400: z.object({ error: z.literal("invalid-session-organization-folder-delete") }),
            },
        },
    }, async (request, reply) => {
        const parsedParams = folderIdParamsSchema.safeParse(request.params);
        if (!parsedParams.success) {
            return reply.code(400).send({ error: "invalid-session-organization-folder-delete" });
        }
        const body = request.body ?? { folderId: parsedParams.data.folderId };
        const parsedBody = DeleteSessionOrganizationFolderRequestSchema.safeParse(body);
        if (!parsedBody.success || parsedBody.data.folderId !== parsedParams.data.folderId) {
            return reply.code(400).send({ error: "invalid-session-organization-folder-delete" });
        }

        return reply.send(await deleteSessionOrganizationFolder({
            accountId: request.userId,
            request: parsedBody.data,
        }));
    });

    folderRoutes.post("/v2/session-organization/folder-assignments/move", {
        preHandler: app.authenticate,
        schema: {
            body: MoveSessionFolderAssignmentsRequestSchema,
            response: {
                200: MoveSessionFolderAssignmentsResponseSchema,
                400: z.object({ error: z.literal("invalid-session-folder-assignment-move") }),
            },
        },
    }, async (request, reply) => {
        const parsedBody = MoveSessionFolderAssignmentsRequestSchema.safeParse(request.body);
        if (!parsedBody.success) {
            return reply.code(400).send({ error: "invalid-session-folder-assignment-move" });
        }

        const result = await moveSessionFolderAssignments({
            accountId: request.userId,
            fromFolderIds: parsedBody.data.fromFolderIds,
            toFolderId: parsedBody.data.toFolderId,
            authentication: readSessionAccessAuthenticationFromRequest(request),
        });
        if ("error" in result) {
            return reply.code(400).send({ error: "invalid-session-folder-assignment-move" });
        }
        return reply.send(result);
    });

    app.post("/v2/session-organization/labels", {
        preHandler: app.authenticate,
        schema: {
            body: UpsertSessionOrganizationLabelRequestSchema,
            response: {
                200: UpsertSessionOrganizationLabelResponseSchema,
                400: z.object({ error: z.literal("invalid-session-organization-label") }),
                409: z.object({ error: z.literal("session-organization-label-limit-exceeded") }),
            },
        },
    }, async (request, reply) => {
        const parsedBody = UpsertSessionOrganizationLabelRequestSchema.safeParse(request.body);
        if (!parsedBody.success) {
            return reply.code(400).send({ error: "invalid-session-organization-label" });
        }

        const result = await upsertSessionOrganizationLabel({
            accountId: request.userId,
            request: parsedBody.data,
        });
        if ("error" in result) {
            if (result.error === "invalid-display-envelope") {
                return reply.code(400).send({ error: "invalid-session-organization-label" });
            }
            return reply.code(409).send({ error: result.error });
        }
        return reply.send(result);
    });

    app.delete("/v2/session-organization/labels", {
        preHandler: app.authenticate,
        schema: {
            body: DeleteSessionOrganizationLabelRequestSchema,
            response: {
                200: DeleteSessionOrganizationLabelResponseSchema,
                400: z.object({ error: z.literal("invalid-session-organization-label-delete") }),
            },
        },
    }, async (request, reply) => {
        const parsedBody = DeleteSessionOrganizationLabelRequestSchema.safeParse(request.body);
        if (!parsedBody.success) {
            return reply.code(400).send({ error: "invalid-session-organization-label-delete" });
        }

        return reply.send(await deleteSessionOrganizationLabel({
            accountId: request.userId,
            request: parsedBody.data,
        }));
    });

    app.post("/v2/session-organization/import", {
        preHandler: app.authenticate,
        schema: {
            body: ImportLegacySessionOrganizationRequestSchema,
            response: {
                200: ImportLegacySessionOrganizationResponseSchema,
                400: z.object({ error: z.literal("invalid-session-organization-import") }),
                409: z.object({
                    error: z.union([
                        z.literal("session-pin-limit-exceeded"),
                        z.literal("session-organization-folder-limit-exceeded"),
                        z.literal("session-organization-tag-limit-exceeded"),
                        z.literal("session-organization-label-limit-exceeded"),
                    ]),
                }),
            },
        },
    }, async (request, reply) => {
        const parsedBody = ImportLegacySessionOrganizationRequestSchema.safeParse(request.body);
        if (!parsedBody.success) {
            return reply.code(400).send({ error: "invalid-session-organization-import" });
        }

        const result = await importLegacySessionOrganization({
            accountId: request.userId,
            request: parsedBody.data,
            authentication: readSessionAccessAuthenticationFromRequest(request),
        });
        if ("error" in result) {
            if (result.error === "invalid-session-organization-import") {
                return reply.code(400).send({ error: result.error });
            }
            return reply.code(409).send({ error: result.error });
        }

        return reply.send(result);
    });

    app.post("/v2/session-organization/tags", {
        preHandler: app.authenticate,
        schema: {
            body: CreateOrUpdateSessionOrganizationTagRequestSchema,
            response: {
                200: CreateOrUpdateSessionOrganizationTagResponseSchema,
                400: z.object({ error: z.literal("invalid-session-organization-tag") }),
                409: z.object({ error: z.literal("session-organization-tag-limit-exceeded") }),
            },
        },
    }, async (request, reply) => {
        const parsedBody = CreateOrUpdateSessionOrganizationTagRequestSchema.safeParse(request.body);
        if (!parsedBody.success) {
            return reply.code(400).send({ error: "invalid-session-organization-tag" });
        }

        const result = await upsertSessionOrganizationTag({
            accountId: request.userId,
            request: parsedBody.data,
        });
        if ("error" in result) {
            if (result.error === "invalid-display-envelope") {
                return reply.code(400).send({ error: "invalid-session-organization-tag" });
            }
            return reply.code(409).send({ error: result.error });
        }
        return reply.send(result);
    });

    app.delete("/v2/session-organization/tags/:tagId", {
        preHandler: app.authenticate,
        schema: {
            params: tagIdParamsSchema,
            body: z.optional(DeleteSessionOrganizationTagRequestSchema),
            response: {
                200: DeleteSessionOrganizationTagResponseSchema,
                400: z.object({ error: z.literal("invalid-session-organization-tag-delete") }),
            },
        },
    }, async (request, reply) => {
        const parsedParams = tagIdParamsSchema.safeParse(request.params);
        if (!parsedParams.success) {
            return reply.code(400).send({ error: "invalid-session-organization-tag-delete" });
        }
        const body = request.body ?? { tagId: parsedParams.data.tagId };
        const parsedBody = DeleteSessionOrganizationTagRequestSchema.safeParse(body);
        if (!parsedBody.success || parsedBody.data.tagId !== parsedParams.data.tagId) {
            return reply.code(400).send({ error: "invalid-session-organization-tag-delete" });
        }

        return reply.send(await deleteSessionOrganizationTag({
            accountId: request.userId,
            request: parsedBody.data,
        }));
    });

    app.post(SESSION_ORGANIZATION_BATCH_HTTP_PATH_V1, {
        preHandler: app.authenticate,
        // Scoped credentials are admitted per op, on every listed Session, before any work.
        config: { apiTokenSessionActionByBodyOp: SESSION_ORGANIZATION_BATCH_OP_ACTION_IDS_V1,
            restrictedCredentialBinding: { scope: 'session', session: 'body.sessionIds', allowSessionRuntime: false } },
        schema: {
            body: SessionOrganizationBatchRequestV1Schema,
            response: {
                200: SessionOrganizationBatchResponseV1Schema,
                403: AccountRouteAuthenticationForbiddenResponseSchema,
                404: z.strictObject({ error: z.literal('not_found') }),
            },
        },
    }, async (request, reply) => {
        const { op } = request.body;
        if (op.kind === 'folder') {
            // Folders stay behind the Sessions feature gate that owns every other folder route.
            if (!await isServerFeatureEnabledForHome('sessions', { request })) return reply.code(404).send({ error: 'not_found' });
            if (op.request.entityKind === 'workflow' && !isWorkflowFolderFilingAdmitted(request)) {
                return reply.code(403).send({ error: PRESENT_USER_REQUIRED_ERROR });
            }
        }
        // Each chunk's transaction decides access once, under the Account admission.
        return reply.send({ results: await applySessionOrganizationBatch({
            accountId: request.userId,
            request: request.body,
            authentication: readSessionAccessAuthenticationFromRequest(request),
        }) });
    });
}
