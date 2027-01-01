import { type Fastify } from "../../types";
import { db } from "@/storage/db";
import { z } from "zod/mini";
import { SESSION_PUBLIC_LINK_OWNER_PATH_V1, SessionPublicLinkSettingsUpdateRequestV1Schema } from "@happier-dev/protocol/sessions/access/sessionAccessActionsV1";
import { resolveSessionAccessForOperation } from "@/app/session/access/sessionAccess";
import { resolveApiHotEndpointRateLimit } from "@/app/api/utils/apiRateLimitCatalog";
import { createSessionMetadataPrivacyUpgradeRequiredResponse } from "@/app/session/metadata/sessionMetadataRecipientProjection";
import { readSessionAccessAuthenticationFromRequest } from "@/app/session/access/sessionAccessAuthentication";
import { writeSessionPublicShare, deleteSessionPublicShare, projectPublicShareAddressRevision } from "@/app/share/storedContentPublicShare";
import { resolveStoredContentPublicShareOrigin } from "@/app/share/storedContentPublicShareOrigin";
import { readRequestHomeEnv } from "@/app/home/settings/requestHomeEnv";

export function registerPublicShareOwnerRoutes(app: Fastify): void {
    /**
     * Create or update the public-link desired state for a Session.
     * An exact retry returns the stored state without resetting usage,
     * advancing timestamps, or publishing duplicate invalidations.
     */
    app.post(SESSION_PUBLIC_LINK_OWNER_PATH_V1, {
        preHandler: app.authenticate,
        config: {
            apiTokenSessionAction: 'session.public_link.create',
            restrictedCredentialBinding: { scope: 'session', session: 'params.sessionId', allowSessionRuntime: false },
            rateLimit: resolveApiHotEndpointRateLimit(process.env, "share.public.manage"),
        },
        schema: {
            params: z.object({
                sessionId: z.string()
            }),
            body: z.union([SessionPublicLinkSettingsUpdateRequestV1Schema, z.strictObject({
                lookupId: z.optional(z.string().check(z.minLength(1))), // fragment-link lookup capability (required when creating or rotating)
                keyDerivation: z.optional(z.literal("fragment_v1")),
                encryptedDataKey: z.optional(z.string()), // base64 encoded (required when creating or rotating)
                expiresAt: z.optional(z.nullable(z.number())), // timestamp or no expiry
                maxUses: z.optional(z.number().check(z.int(), z.positive())),
                isConsentRequired: z.optional(z.boolean()), // require consent for detailed logging
                networkOff: z.optional(z.boolean()),
            })]),
        }
    }, async (request, reply) => {
        const userId = request.userId;
        const { sessionId } = request.params;
        const authentication = readSessionAccessAuthenticationFromRequest(request);
        const input = 'updateSettings' in request.body ? { updateSettings: request.body.updateSettings } : request.body;

        // Authorization is enforced once by writeSessionPublicShare; avoid repeating
        // resolveSessionAccessForOperation here before delegating to the canonical owner.
        const configEnv = await readRequestHomeEnv(request);
        const result = await writeSessionPublicShare({ ...input, userId, sessionId, authentication, configEnv });

        if (result.type === "forbidden") {
            return reply.code(403).send({ error: "session_access_forbidden" });
        }
        if (result.type === 'publication-error') {
            return reply.code(409).send({ error: result.error, code: result.code });
        }
        if (result.type === "external-sharing-error") {
            return reply.code(
                result.error === "session_access_authentication_unavailable"
                    ? 503
                    : result.error === "session_access_external_sharing_requires_team_admin"
                    || result.error === "session_access_external_sharing_disabled"
                    || result.error === "session_access_authentication_required"
                    ? 403
                    : 409,
            )
                .send({ error: result.error });
        }
        if (result.type === "privacy-error") {
            return reply.code(409).send(createSessionMetadataPrivacyUpgradeRequiredResponse());
        }
        if (result.type === 'error') {
            return reply.code(result.error === "public_share_isolation_unavailable" ? 503 : 400).send({
                error: result.error,
                ...("missingPrerequisites" in result ? { missingPrerequisites: result.missingPrerequisites } : {}),
            });
        }
        const publicShare = result.publicShare;

        return reply.send({
            ...('updateSettings' in input ? { updated: true } : {}),
            ...(publicShare.keyDerivation === "fragment_v1" ? { viewerOrigin: resolveStoredContentPublicShareOrigin(publicShare.id, configEnv) } : {}),
            publicShare: {
                id: publicShare.id,
                keyDerivation: publicShare.keyDerivation,
                addressRevision: projectPublicShareAddressRevision(publicShare),
                token: 'lookupId' in input ? input.lookupId ?? null : null,
                expiresAt: publicShare.expiresAt?.getTime() ?? null,
                maxUses: publicShare.maxUses,
                useCount: publicShare.useCount,
                isConsentRequired: publicShare.isConsentRequired,
                networkOff: publicShare.networkOff,
                createdAt: publicShare.createdAt.getTime(),
                updatedAt: publicShare.updatedAt.getTime()
            }
        });
    });

    /**
     * Get public share info for a session
     */
    app.get(SESSION_PUBLIC_LINK_OWNER_PATH_V1, {
        preHandler: app.authenticate,
        config: { apiTokenSessionAction: 'session.public_link.get',
            restrictedCredentialBinding: { scope: 'session', session: 'params.sessionId', allowSessionRuntime: false } },
        schema: {
            params: z.object({
                sessionId: z.string()
            })
        }
    }, async (request, reply) => {
        const userId = request.userId;
        const { sessionId } = request.params;
        const authentication = readSessionAccessAuthenticationFromRequest(request);

        // Only owner can view public share settings
        const admission = await resolveSessionAccessForOperation(db, {
            accountId: userId,
            sessionId,
            authentication,
            capability: "managePublicLink",
        });
        if (admission.status !== "allowed" || !admission.access.capabilities.managePublicLink) {
            return reply.code(403).send({ error: 'session_access_forbidden' });
        }

        const publicShare = await db.publicSessionShare.findUnique({
            where: { sessionId },
            select: {
                id: true,
                keyDerivation: true,
                tokenHash: true,
                expiresAt: true,
                maxUses: true,
                useCount: true,
                isConsentRequired: true,
                networkOff: true,
                createdAt: true,
                updatedAt: true,
            },
        });

        if (!publicShare) {
            return reply.send({ publicShare: null });
        }

        const configEnv = await readRequestHomeEnv(request);
        return reply.send({
            ...(publicShare.keyDerivation === "fragment_v1" ? { viewerOrigin: resolveStoredContentPublicShareOrigin(publicShare.id, configEnv) } : {}),
            publicShare: {
                id: publicShare.id,
                keyDerivation: publicShare.keyDerivation,
                addressRevision: projectPublicShareAddressRevision(publicShare),
                token: null,
                expiresAt: publicShare.expiresAt?.getTime() ?? null,
                maxUses: publicShare.maxUses,
                useCount: publicShare.useCount,
                isConsentRequired: publicShare.isConsentRequired,
                networkOff: publicShare.networkOff,
                createdAt: publicShare.createdAt.getTime(),
                updatedAt: publicShare.updatedAt.getTime()
            }
        });
    });

    /**
     * Delete public share (disable public link)
     */
    app.delete(SESSION_PUBLIC_LINK_OWNER_PATH_V1, {
        preHandler: app.authenticate,
        config: { apiTokenSessionAction: 'session.public_link.remove',
            restrictedCredentialBinding: { scope: 'session', session: 'params.sessionId', allowSessionRuntime: false } },
        schema: {
            params: z.object({
                sessionId: z.string()
            })
        }
    }, async (request, reply) => {
        const userId = request.userId;
        const { sessionId } = request.params;
        const authentication = readSessionAccessAuthenticationFromRequest(request);

        const result = await deleteSessionPublicShare({ userId, sessionId, authentication });
        if (result.type === "forbidden") {
            return reply.code(403).send({ error: "session_access_forbidden" });
        }
        if (result.type === "not-found") {
            return reply.code(404).send({ error: 'Share not found' });
        }

        return reply.send({ success: true });
    });
}
