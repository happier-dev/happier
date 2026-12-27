import { readExternalLinkedInputAuthority } from "@/app/session/externalLinkedTakeoverInputAuthority";
import { decodeSessionStoredContent, withSessionContentSelect } from '@/storage/sessionMachineStoredContent';
import { SESSION_METADATA_LAYOUT_VERSION_V1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { resolveSessionLookupByTagsLimitV2, SessionLookupByTagsRequestV2Schema, SessionLookupByTagsResponseV2Schema } from '@happier-dev/protocol/sessions/control/contract';
import { z } from "zod/mini";
import { projectSessionTurnWaitingHttpResponse } from '@/app/clientCompatibility/sessionTurnWaitingCompatibility';

import { inReadSnapshot } from "@/storage/inTx";
import { type Fastify } from "../../types";
import {
    createV2SessionOwnerRowSelect,
    mapV2SessionOwnerRow,
    readSessionResponsibilitySupporterDecision,
} from "@/app/session/listing/rows";
import { readSessionListViewerDiscussionFacts } from "@/app/session/listing/page";
import { attachSessionPendingFromOthersInTx, loadSessionLatestFailureSequencesInTx } from "@/app/session/personal/projection";
import { loadSessionRuleReadStatesInTx } from "@/app/session/personal/readState";
import { readSessionAccessAuthenticationFromRequest } from "@/app/session/access/sessionAccessAuthentication";
import {
    createSessionMetadataPrivacyUpgradeRequiredResponse,
    isSessionMetadataPrivacyUpgradeRequiredError,
    readSessionMetadataOwnerAccountMode,
} from "@/app/session/metadata/sessionMetadataRecipientProjection";
import {
    enforceCurrentAccountStoredContentCompatibilityForHttpRequest,
} from "@/app/clientCompatibility/accountStoredContentCompatibility";
import { parseProjectedSessionLookupResponse } from './sessionRecordResponse';

export function registerSessionLookupByTagsRoute(app: Fastify) {
    app.post("/v2/sessions/lookup-by-tags", {
        preSerialization: projectSessionTurnWaitingHttpResponse,
        preHandler: app.authenticate,
        schema: {
            body: SessionLookupByTagsRequestV2Schema,
            response: {
                200: SessionLookupByTagsResponseV2Schema,
                409: z.object({
                    error: z.literal("Session metadata privacy upgrade required"),
                    code: z.literal("metadata_privacy_upgrade_required"),
                }),
                426: z.unknown(),
            },
        },
    }, async (request, reply) => {
        const userId = request.userId;
        const uniqueTags = [...new Set(request.body.tags)];
        const matchExternalIdentity = request.body.matchExternalIdentity === true;
        return await inReadSnapshot(async (tx) => {
            // Each arm is served by its own unique (accountId, …) index.
            const sessions = await tx.session.findMany({
                where: matchExternalIdentity
                    ? {
                        accountId: userId,
                        OR: [{ tag: { in: uniqueTags } }, { externalIdentityTag: { in: uniqueTags } }],
                    }
                    : {
                        accountId: userId,
                        tag: { in: uniqueTags },
                    },
                orderBy: { tag: "asc" },
                take: resolveSessionLookupByTagsLimitV2(matchExternalIdentity),
                select: withSessionContentSelect({
                    ...createV2SessionOwnerRowSelect(request.userId),
                    tag: true,
                    externalIdentityTag: true,
                }),
            }).then(decodeSessionStoredContent);
            if (sessions.length === 0) {
                return reply.serializer(JSON.stringify).send(
                    matchExternalIdentity
                        ? { sessions: [], externalIdentities: [] }
                        : { sessions: [] },
                );
            }
            if (
                sessions.some((session) =>
                    session.metadataLayoutVersion
                        === SESSION_METADATA_LAYOUT_VERSION_V1)
                && !await enforceCurrentAccountStoredContentCompatibilityForHttpRequest(
                    request,
                    reply,
                )
            ) {
                return;
            }

            try {
                const requiresOwnerAccountMode = sessions.some(
                    (session) => session.metadataLayoutVersion
                        === SESSION_METADATA_LAYOUT_VERSION_V1,
                );
                const ownerAccountMode = requiresOwnerAccountMode
                    ? await readSessionMetadataOwnerAccountMode(
                        tx,
                        userId,
                    )
                    : undefined;
                const authentication = readSessionAccessAuthenticationFromRequest(request);
                const discussionFacts = await readSessionListViewerDiscussionFacts(sessions, userId, authentication, tx);
                const ownerRows = await attachSessionPendingFromOthersInTx(tx, sessions, [userId]);
                const failureSequences = await loadSessionLatestFailureSequencesInTx(tx, sessions);
                const ruleReadStates = await loadSessionRuleReadStatesInTx(tx, { accountId: userId,
                    authentication, rows: sessions });
                const matchedTags = matchExternalIdentity ? new Set(uniqueTags) : null;
                const supporterEnabled = await readSessionResponsibilitySupporterDecision(sessions, { tx, request });
                const boundSessions = await readExternalLinkedInputAuthority(ownerRows, userId, tx);
                return reply.serializer(JSON.stringify).send(parseProjectedSessionLookupResponse({
                    sessions: ownerRows.map((session) =>
                        mapV2SessionOwnerRow(session, {
                            ownerAccountMode,
                            discussionFacts,
                            latestFailureSequences: failureSequences,
                            ruleReadStates,
                            supporterEnabled,
                            externalLinkedRuntimeBound: boundSessions.has(session.id),
                        })),
                    ...(matchedTags
                        ? {
                            externalIdentities: sessions.map((session) => ({
                                sessionId: session.id,
                                externalIdentityTag: session.externalIdentityTag,
                                tagMatched: matchedTags.has(session.tag),
                            })),
                        }
                        : {}),
                }));
            } catch (error) {
                if (isSessionMetadataPrivacyUpgradeRequiredError(error)) {
                    return reply.code(409).send(createSessionMetadataPrivacyUpgradeRequiredResponse());
                }
                throw error;
            }
        });
    });
}
