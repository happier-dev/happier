import { DiscussionSettingsResponderProjectionQueryV1Schema, DISCUSSION_SETTINGS_DEFAULT_RESPONDER_ACCEPT_V1, DiscussionPostSlotNoticeQueryV1Schema, projectDiscussionPostResponseV1, DISCUSSION_HTTP_PATHS_V1, DISCUSSION_NOT_TRACKED_CODE_V1, DiscussionCreateRequestV1Schema, DiscussionCreateResponseV1Schema, DiscussionDetailsResponseV1Schema, DiscussionErrorResponseV1Schema, DiscussionListQueryV1Schema, DiscussionListResponseV1Schema, DiscussionMessagesQueryV1Schema, type DiscussionMessagesQueryV1, DiscussionMessagesResponseV1Schema, DiscussionPostRequestV1Schema, DiscussionPostDefaultResponderResponseV1Schema, DiscussionReadRequestV1Schema, DiscussionReadResponseV1Schema, DiscussionRenameRequestV1Schema, DiscussionRouteDiscussionParamsV1Schema } from '@happier-dev/protocol/discussions/api';
import { DiscussionReactionErrorResponseV1Schema, DISCUSSION_LIST_DOC_PROPOSAL_ACCEPT_V1, DISCUSSION_LIST_ARCHIVE_ACCEPT_V1, DISCUSSION_EXACT_MESSAGE_KEY_CONTEXT_ACCEPT_V1, DISCUSSION_MESSAGE_REACTIONS_ACCEPT_V1, DiscussionExactMessagesRequestV1Schema, DiscussionExactMessagesResponseV1Schema } from '@happier-dev/protocol/discussions/api';
import { DISCUSSION_MESSAGE_REACTIONS_PATH, DiscussionMessageReactionMutationResponseV1Schema, MessageReactionMutationV1Schema } from '@happier-dev/protocol/expressions/reactionsV1';

import { createServerFeatureGatedRouteApp } from "@/app/features/catalog/serverFeatureGate";
import { resolveApiHotEndpointRateLimit } from "@/app/api/utils/apiRateLimitCatalog";
import { AccountRouteAuthenticationForbiddenResponseSchema } from '@/app/api/utils/enableAuthentication';
import { admitImmutableResponse } from '@/app/api/utils/enableSchemaValidation';
import { makeHttpEntityTag, sendJsonWithHttpEntityTag } from '@/app/api/utils/httpEntityTag';
import {
    PresentUserRequiredResponseSchema,
    requirePresentUser,
} from "@/app/api/utils/requirePresentUser";
import { requireRouteActionAuthority } from "@/app/api/utils/requireRouteActionAuthority";
import {
    archiveDiscussion,
    createDiscussion,
    postDiscussionMessage,
    renameDiscussion,
    restoreDiscussion,
} from "@/app/discussions/mutations";
import {
    getDiscussion,
    listDiscussions,
    readDiscussionMessages,
    readDiscussionSummaries,
    readExactDiscussionMessages,
} from "@/app/discussions/queries";
import { setDiscussionReadCursor } from "@/app/discussions/readState";
import { setDiscussionMessageReaction } from '@/app/discussions/setDiscussionMessageReaction';
import { DISCUSSION_RECIPIENT_PREPARATION_ACTION_IDS } from '@/app/discussions/discussionRecipientPreparationActionIds';
import { isMessageReactionMutationError, statusForMessageReactionMutationError } from '../messageReactionHttpResponse';
import { discussionFailure, discussionFailureBody, type DiscussionFailure, type DiscussionFailureCode } from "@/app/discussions/serviceTypes";
import type { FastifyError, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod/mini";
import { type Fastify } from "../../types";
import { readOwnSecondOpinionAskingMachineV1 } from '@happier-dev/protocol/approvals/resolveApprovalExecutor';
import { isMachineCliSignIn } from "@/app/auth/accountSignIns";
import { readSessionAccessAuthenticationFromRequest, readSignedSessionAuthenticationFromRequest, type SessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication";
import { DiscussionAccessGrantsListResponseV1Schema, DiscussionAccessGrantSetRequestV1Schema, DiscussionAccessGrantRemoveRequestV1Schema, DiscussionAccessGrantMutationResponseV1Schema, DiscussionLeaveResponseV1Schema, DiscussionAccessRecipientCensusResponseV1Schema, DiscussionRecipientKeyEnvelopeCommitInputV1Schema, DiscussionRecipientKeyEnvelopeCommitResponseV1Schema } from "@happier-dev/protocol/discussions/access";
import { DiscussionParticipantsProjectionQueryV1Schema, DISCUSSION_AUDIENCE_ACCEPT_V1, DISCUSSION_REVIEWED_AUDIENCE_HEADER_V1, DiscussionAudiencePreviewV1Schema, DiscussionStoredInviteRequestV1Schema, DiscussionInviteResponseV1Schema, DiscussionRemoveParticipantResponseV1Schema, DiscussionOwnerTransferRequestV1Schema, DiscussionParticipantRouteParamsV1Schema, DiscussionStoredParticipantsListResponseV1Schema, DiscussionRemoveParticipantRequestV1Schema, DiscussionParticipantPolicySetRequestV1Schema } from "@happier-dev/protocol/discussions/participants";
import { listDiscussionGrants, setDiscussionGrant, removeDiscussionGrant, listDiscussionParticipants, inviteDiscussionParticipant, removeDiscussionParticipant, setDiscussionParticipantPolicy, leaveDiscussion, transferDiscussionOwner, readDiscussionRecipientCensus, commitDiscussionRecipientKeyEnvelopes } from "@/app/discussions/accessService";
import { DISCUSSION_SECOND_OPINION_PREVIEW_HTTP_PATH_V1, DiscussionSecondOpinionPreviewInputV1Schema,
    DiscussionSecondOpinionPreviewResponseV1Schema } from '@happier-dev/protocol/discussions/secondOpinion';
import { previewDiscussionSecondOpinion } from '@/app/discussions/secondOpinion';
import { DiscussionReviewedArtifactQueryV1Schema, DiscussionReviewedArtifactResponseV1Schema, DiscussionTaskAudienceQueryV1Schema, DiscussionAttentionQueryV1Schema, DiscussionAttentionResponseV1Schema, DiscussionReadBatchRequestV1Schema, DiscussionReadBatchResponseV1Schema } from '@happier-dev/protocol/discussions/api';
import { readDiscussionAttention } from '@/app/discussions/attentionFacts';
import { readTaskDiscussionAudience } from '@/app/discussions/taskDiscussionAudience';
import { DiscussionSettingsSetRequestV1Schema, DiscussionSettingsNegotiatedResponseV1Schema, type DiscussionSettingsNegotiatedResponseV1 } from '@happier-dev/protocol/discussions/settings';
import { getDiscussionSettings, setDiscussionSettings } from '@/app/discussions/settings';
import { registerDiscussionAttachmentRoutes } from './registerDiscussionAttachmentRoutes';

/**
 * The typed result → HTTP mapping.
 *
 * Denial and absence deliberately collapse to 404 for a named discussion so a
 * probe cannot confirm that one exists outside the caller's resource grants. The
 * service decides which of the two it returns; the route never re-derives it.
 */
type DiscussionFailureStatus = 400 | 403 | 404 | 409;

export function statusForDiscussionFailure(error: DiscussionFailureCode): DiscussionFailureStatus {
    switch (error) {
        case "discussions_unavailable":
            return 404;
        case "discussion_not_found":
        case "discussion_creation_required":
        case "discussion_read_denied":
            return 404;
        case "discussion_post_denied":
        case "discussion_manage_denied":
        case "discussion_access_forbidden":
        case 'team_authentication_required':
        case 'team_authentication_unavailable':
            return 403;
        case "discussion_archived":
        case "discussion_idempotency_conflict":
        case "discussion_participant_launch_unavailable":
        case "discussion_audience_changed":
        case "discussion_guest_comment_changed":
        case "discussion_guest_comment_deleted":
        case "discussion_task_share_required":
        case "discussion_task_thread_exists":
        case "task_version_conflict":
        case "discussion_owner_transfer_required":
        case "discussion_data_key_changed":
        case "discussion_content_unavailable":
        case "recipient_key_unavailable":
        case DISCUSSION_NOT_TRACKED_CODE_V1:
            return 409;
        default:
            return 400;
    }
}

/**
 * A rejected request body, parameter or query is a caller-visible discussion
 * failure, not a transport crash.
 *
 * The strict Protocol schemas are what keep a public caller from asserting
 * host-stamped Agent provenance or malformed stored content, so their rejection
 * must arrive as this family's own typed 400. Fastify's generic validation body
 * cannot be serialized by the declared error union and would otherwise surface
 * as an opaque 500, hiding exactly the refusal the client needs to see.
 */
function discussionRouteErrorHandler(
    error: FastifyError,
    _request: FastifyRequest,
    reply: FastifyReply,
): unknown {
    if (error.validation) {
        return reply.code(400).send({ error: "discussion_invalid_content" });
    }
    return reply.send(error);
}

const DiscussionErrorResponses = {
    400: DiscussionErrorResponseV1Schema,
    403: DiscussionErrorResponseV1Schema,
    404: DiscussionErrorResponseV1Schema,
    409: DiscussionErrorResponseV1Schema,
} as const;

function projectDiscussionSettingsResponse(value: DiscussionSettingsNegotiatedResponseV1, accept: string | undefined, slots: boolean) {
    const { defaultResponder, ...legacySettings } = value.settings;
    return { discussionId: value.discussionId, settings: accept === DISCUSSION_SETTINGS_DEFAULT_RESPONDER_ACCEPT_V1
        ? { ...legacySettings, defaultResponder: defaultResponder?.kind === 'model' && !slots ? null : defaultResponder ?? null } : legacySettings };
}

const PresentUserDiscussionErrorResponses = {
    ...DiscussionErrorResponses,
    403: z.union([DiscussionErrorResponseV1Schema, PresentUserRequiredResponseSchema]),
} as const;

async function sendMessages(request: FastifyRequest<{ Params: { discussionId: string }; Querystring: DiscussionMessagesQueryV1 }>, reply: FastifyReply,
    authentication: SessionAccessAuthentication) {
    const includeReactions = request.headers.accept === DISCUSSION_MESSAGE_REACTIONS_ACCEPT_V1;
    reply.header('Vary', 'Accept');
    const result = await readDiscussionMessages({
        actorAccountId: request.userId,
        discussionId: request.params.discussionId,
        includeKeyContext: includeReactions || request.headers.accept === DISCUSSION_EXACT_MESSAGE_KEY_CONTEXT_ACCEPT_V1,
        includeReactions,
        ...(request.query.messageId === undefined ? {} : { messageId: request.query.messageId }),
        ...(request.query.localId === undefined ? {} : { localId: request.query.localId }),
        ...(request.query.beforeSeq === undefined ? {} : { beforeSeq: request.query.beforeSeq }),
        ...(request.query.afterSeq === undefined ? {} : { afterSeq: request.query.afterSeq }),
        ...(request.query.throughSeq === undefined ? {} : { throughSeq: request.query.throughSeq }),
        ...(request.query.limit === undefined ? {} : { limit: request.query.limit }),
        authentication,
    });
    if (!result.ok) return reply.code(statusForDiscussionFailure(result.error)).send(discussionFailureBody(result));
    return sendJsonWithHttpEntityTag(request, reply, result.value);
}

/**
 * Home-scoped Discussion transport.
 *
 * Every route authenticates, feature-gates, parses the Protocol schema and calls
 * exactly one service function. Authorization, encryption-mode enforcement,
 * sequence allocation, idempotency and invalidation all live at that service; a
 * route never re-implements or relaxes them.
 */
export function registerDiscussionRoutes(app: Fastify) {
    registerDiscussionAttachmentRoutes(app, statusForDiscussionFailure, discussionRouteErrorHandler);
    const discussionsApp = createServerFeatureGatedRouteApp(
        app,
        "sessions.conversations",
        process.env,
        // The declared error union is the family's only response vocabulary, so
        // the shared gate refuses with the code this family already maps to 404
        // rather than a body its own 404 schema cannot serialize.
        { error: "discussions_unavailable" },
    );
    const rateLimit = resolveApiHotEndpointRateLimit(process.env, "session.discussions");

    discussionsApp.get(DISCUSSION_HTTP_PATHS_V1.settings, {
        preHandler: app.authenticate, config: { allowApiToken: true, rateLimit }, errorHandler: discussionRouteErrorHandler,
        schema: { params: DiscussionRouteDiscussionParamsV1Schema, querystring: DiscussionSettingsResponderProjectionQueryV1Schema,
            response: { 200: DiscussionSettingsNegotiatedResponseV1Schema, 304: z.undefined(), ...DiscussionErrorResponses } },
    }, async (request, reply) => {
        const result = await getDiscussionSettings({ actorAccountId: request.userId, discussionId: request.params.discussionId,
            authentication: readSessionAccessAuthenticationFromRequest(request) });
        if (!result.ok) return reply.code(statusForDiscussionFailure(result.error)).send({ error: result.error });
        reply.header('Vary', 'Accept');
        return sendJsonWithHttpEntityTag(request, reply, projectDiscussionSettingsResponse(result.value, request.headers.accept, request.query.responderSlots === '1'));
    });
    discussionsApp.put(DISCUSSION_HTTP_PATHS_V1.settings, {
        preHandler: [app.authenticate, requireRouteActionAuthority('discussion.settings.set', 'account')], config: { rateLimit }, errorHandler: discussionRouteErrorHandler,
        schema: { params: DiscussionRouteDiscussionParamsV1Schema, body: DiscussionSettingsSetRequestV1Schema,
            querystring: DiscussionSettingsResponderProjectionQueryV1Schema,
            response: { 200: DiscussionSettingsNegotiatedResponseV1Schema, ...PresentUserDiscussionErrorResponses } },
    }, async (request, reply) => {
        if (request.body.settings.defaultResponder?.kind === 'model' && request.query.responderSlots !== '1') {
            return reply.code(400).send({ error: 'discussion_invalid_content' });
        }
        const result = await setDiscussionSettings({ actorAccountId: request.userId, discussionId: request.params.discussionId,
            settings: request.body.settings, authentication: readSessionAccessAuthenticationFromRequest(request) });
        if (!result.ok) return reply.code(statusForDiscussionFailure(result.error)).send({ error: result.error });
        reply.header('Vary', 'Accept');
        return reply.send(projectDiscussionSettingsResponse(result.value, request.headers.accept, request.query.responderSlots === '1'));
    });

    let emptyAttentionComplete: z.infer<typeof DiscussionAttentionResponseV1Schema> | undefined;
    let emptyAttentionIncomplete: z.infer<typeof DiscussionAttentionResponseV1Schema> | undefined;
    const emptyAttentionCompleteEtag = makeHttpEntityTag(JSON.stringify({ discussions: [], nextCursor: null, incomplete: false }));
    const emptyAttentionIncompleteEtag = makeHttpEntityTag(JSON.stringify({ discussions: [], nextCursor: null, incomplete: true }));
    discussionsApp.get(DISCUSSION_HTTP_PATHS_V1.attention, {
        preHandler: app.authenticate, config: { allowApiToken: true, rateLimit }, errorHandler: discussionRouteErrorHandler,
        schema: { querystring: DiscussionAttentionQueryV1Schema,
            response: { 200: DiscussionAttentionResponseV1Schema, 304: z.undefined(), ...DiscussionErrorResponses } },
    }, async (request, reply) => {
        const result = await readDiscussionAttention({ actorAccountId: request.userId,
            authentication: readSessionAccessAuthenticationFromRequest(request), ...request.query });
        if (!result.ok) return reply.code(statusForDiscussionFailure(result.error)).send({ error: result.error });
        if (result.value.discussions.length === 0 && result.value.nextCursor === null) {
            const preSerialized = result.value.incomplete
                ? (emptyAttentionIncomplete ??= admitImmutableResponse(DiscussionAttentionResponseV1Schema, {
                    discussions: [], nextCursor: null, incomplete: true,
                }))
                : (emptyAttentionComplete ??= admitImmutableResponse(DiscussionAttentionResponseV1Schema, {
                    discussions: [], nextCursor: null, incomplete: false,
                }));
            return sendJsonWithHttpEntityTag(request, reply, preSerialized, result.value.incomplete ? emptyAttentionIncompleteEtag : emptyAttentionCompleteEtag);
        }
        return sendJsonWithHttpEntityTag(request, reply, result.value);
    });

    discussionsApp.post(DISCUSSION_SECOND_OPINION_PREVIEW_HTTP_PATH_V1, {
        preHandler: app.authenticate,
        config: { allowApiToken: true, rateLimit },
        errorHandler: discussionRouteErrorHandler,
        schema: { body: DiscussionSecondOpinionPreviewInputV1Schema,
            response: { 200: DiscussionSecondOpinionPreviewResponseV1Schema, ...DiscussionErrorResponses } },
    }, async (request, reply) => {
        const authentication = readSessionAccessAuthenticationFromRequest(request);
        const signed = request.externalActionExecutionAuthorized === true;
        const askingMachineId = signed ? readOwnSecondOpinionAskingMachineV1(request.externalActionExecutionAuthorizationBinding,
            request.userId, request.body.publisherSessionId) : undefined;
        const result = await previewDiscussionSecondOpinion({ actorAccountId: request.userId, request: request.body, authentication,
            askedInApp: !signed && authentication.verifiedPresentAccountCredential === true && !isMachineCliSignIn(request),
            ...(askingMachineId ? { askingMachineId } : {}) });
        return reply.send(result.ok ? result : { ok: false as const, ...discussionFailureBody(result) });
    });

    discussionsApp.get(DISCUSSION_HTTP_PATHS_V1.collection, {
        preHandler: app.authenticate,
        config: {
            allowApiToken: true,
            rateLimit,
        },
        errorHandler: discussionRouteErrorHandler,
        schema: {
            querystring: DiscussionListQueryV1Schema,
            response: { 200: DiscussionListResponseV1Schema, 304: z.undefined(), ...DiscussionErrorResponses },
        },
    }, async (request, reply) => {
        const result = await listDiscussions({
            actorAccountId: request.userId,
            includeArchivedExistence: request.headers.accept === DISCUSSION_LIST_ARCHIVE_ACCEPT_V1,
            includeCurrentDocProposal: request.headers.accept === DISCUSSION_LIST_DOC_PROPOSAL_ACCEPT_V1,
            ...(request.query.scope === undefined ? {} : { scope: request.query.scope }),
            ...(request.query.state === undefined ? {} : { state: request.query.state }),
            ...(request.query.cursor === undefined ? {} : { cursor: request.query.cursor }),
            ...(request.query.anchorKinds === undefined ? {} : { anchorKinds: request.query.anchorKinds }),
            ...(request.query.anchorSessionId === undefined ? {} : { anchorSessionId: request.query.anchorSessionId }),
            ...(request.query.anchorDocArtifactId === undefined ? {} : { anchorDocArtifactId: request.query.anchorDocArtifactId }),
            ...(request.query.anchorCanvasArtifactId === undefined ? {} : { anchorCanvasArtifactId: request.query.anchorCanvasArtifactId }),
            ...(request.query.producerRunId === undefined ? {} : { producerRunId: request.query.producerRunId }),
            ...(request.query.anchorTask === undefined ? {} : { anchorTask: request.query.anchorTask }),
            ...(request.query.creationLocalId === undefined ? {} : { creationLocalId: request.query.creationLocalId }),
            ...(request.query.sharedWithTeamId === undefined ? {} : { sharedWithTeamId: request.query.sharedWithTeamId }),
            ...(request.query.publicReviewArtifactId === undefined ? {} : { publicReviewArtifactId: request.query.publicReviewArtifactId }),
            ...(request.query.limit === undefined ? {} : { limit: request.query.limit }),
            authentication: readSessionAccessAuthenticationFromRequest(request),
        });
        if (!result.ok) return reply.code(statusForDiscussionFailure(result.error)).send({ error: result.error });
        reply.header('Vary', 'Accept');
        return sendJsonWithHttpEntityTag(request, reply, result.value);
    });

    discussionsApp.post(DISCUSSION_HTTP_PATHS_V1.readBatch, {
        preHandler: app.authenticate,
        config: { allowApiToken: true, rateLimit },
        errorHandler: discussionRouteErrorHandler,
        schema: {
            body: DiscussionReadBatchRequestV1Schema,
            response: { 200: DiscussionReadBatchResponseV1Schema, ...PresentUserDiscussionErrorResponses },
        },
    }, async (request, reply) => {
        const result = await readDiscussionSummaries({
            actorAccountId: request.userId, discussionIds: request.body.discussionIds,
            authentication: readSessionAccessAuthenticationFromRequest(request),
        });
        return result.ok ? reply.send(result.value) : reply.code(statusForDiscussionFailure(result.error)).send({ error: result.error });
    });

    discussionsApp.post(DISCUSSION_HTTP_PATHS_V1.collection, {
        preHandler: [app.authenticate, requireRouteActionAuthority("discussion.create", "account")],
        config: { rateLimit },
        errorHandler: discussionRouteErrorHandler,
        schema: {
            body: DiscussionCreateRequestV1Schema,
            response: { 200: DiscussionCreateResponseV1Schema, ...PresentUserDiscussionErrorResponses },
        },
    }, async (request, reply) => {
        const result = await createDiscussion({
            actorAccountId: request.userId,
            request: request.body,
            authentication: readSessionAccessAuthenticationFromRequest(request),
        });
        if (!result.ok) return reply.code(statusForDiscussionFailure(result.error)).send({ error: result.error });
        return reply.send(result.value);
    });

    discussionsApp.get(DISCUSSION_HTTP_PATHS_V1.discussion, {
        preHandler: app.authenticate,
        config: {
            allowApiToken: true,
            rateLimit,
        },
        errorHandler: discussionRouteErrorHandler,
        schema: {
            params: DiscussionRouteDiscussionParamsV1Schema,
            querystring: DiscussionReviewedArtifactQueryV1Schema,
            response: { 200: DiscussionReviewedArtifactResponseV1Schema, 304: z.undefined(), ...PresentUserDiscussionErrorResponses },
        },
    }, async (request, reply) => {
        const result = await getDiscussion({
            includeReviewedArtifact: request.query.reviewedArtifact === '1',
            actorAccountId: request.userId,
            discussionId: request.params.discussionId,
            authentication: readSessionAccessAuthenticationFromRequest(request),
        });
        if (!result.ok) return reply.code(statusForDiscussionFailure(result.error)).send(discussionFailureBody(result));
        return sendJsonWithHttpEntityTag(request, reply, result.value);
    });

    discussionsApp.patch(DISCUSSION_HTTP_PATHS_V1.discussion, {
        preHandler: [app.authenticate, requireRouteActionAuthority("discussion.rename", "account")],
        config: { rateLimit },
        errorHandler: discussionRouteErrorHandler,
        schema: {
            params: DiscussionRouteDiscussionParamsV1Schema,
            body: DiscussionRenameRequestV1Schema,
            response: { 200: DiscussionDetailsResponseV1Schema, ...PresentUserDiscussionErrorResponses },
        },
    }, async (request, reply) => {
        const result = await renameDiscussion({
            actorAccountId: request.userId,
            discussionId: request.params.discussionId,
            titleContent: request.body.titleContent,
            authentication: readSessionAccessAuthenticationFromRequest(request),
        });
        if (!result.ok) return reply.code(statusForDiscussionFailure(result.error)).send({ error: result.error });
        return reply.send(result.value);
    });

    discussionsApp.post(DISCUSSION_HTTP_PATHS_V1.archive, {
        preHandler: [app.authenticate, requireRouteActionAuthority("discussion.archive", "account")],
        config: { rateLimit },
        errorHandler: discussionRouteErrorHandler,
        schema: {
            params: DiscussionRouteDiscussionParamsV1Schema,
            response: { 200: DiscussionDetailsResponseV1Schema, ...PresentUserDiscussionErrorResponses },
        },
    }, async (request, reply) => {
        const result = await archiveDiscussion({
            actorAccountId: request.userId,
            discussionId: request.params.discussionId,
            authentication: readSessionAccessAuthenticationFromRequest(request),
        });
        if (!result.ok) return reply.code(statusForDiscussionFailure(result.error)).send({ error: result.error });
        return reply.send(result.value);
    });

    discussionsApp.post(DISCUSSION_HTTP_PATHS_V1.restore, {
        preHandler: [app.authenticate, requireRouteActionAuthority("discussion.restore", "account")],
        config: { rateLimit },
        errorHandler: discussionRouteErrorHandler,
        schema: {
            params: DiscussionRouteDiscussionParamsV1Schema,
            response: { 200: DiscussionDetailsResponseV1Schema, ...PresentUserDiscussionErrorResponses },
        },
    }, async (request, reply) => {
        const result = await restoreDiscussion({
            actorAccountId: request.userId,
            discussionId: request.params.discussionId,
            authentication: readSessionAccessAuthenticationFromRequest(request),
        });
        if (!result.ok) return reply.code(statusForDiscussionFailure(result.error)).send({ error: result.error });
        return reply.send(result.value);
    });

    discussionsApp.get(DISCUSSION_HTTP_PATHS_V1.messages, {
        preHandler: app.authenticate,
        config: {
            allowApiToken: true,
            rateLimit,
        },
        errorHandler: discussionRouteErrorHandler,
        schema: {
            params: DiscussionRouteDiscussionParamsV1Schema,
            querystring: DiscussionMessagesQueryV1Schema,
            response: { 200: DiscussionMessagesResponseV1Schema, 304: z.undefined(), ...DiscussionErrorResponses },
        },
    }, async (request, reply) => sendMessages(request, reply, readSessionAccessAuthenticationFromRequest(request)));

    // A Session on another person's computer, without its person's sign-in there, reads the Discussions it takes part in.
    discussionsApp.get('/v2/sessions/:sessionId/discussions/:discussionId/messages', {
        preHandler: app.authenticate,
        config: { rateLimit },
        errorHandler: discussionRouteErrorHandler,
        schema: {
            params: z.extend(DiscussionRouteDiscussionParamsV1Schema, { sessionId: z.string().check(z.minLength(1)) }),
            querystring: DiscussionMessagesQueryV1Schema,
            response: { 200: DiscussionMessagesResponseV1Schema, 304: z.undefined(), ...DiscussionErrorResponses },
        },
    }, async (request, reply) => {
        const authentication = readSignedSessionAuthenticationFromRequest(request);
        if (authentication) return sendMessages(request, reply, authentication);
        return reply.code(statusForDiscussionFailure('discussion_not_found')).send(discussionFailureBody(discussionFailure('discussion_not_found')));
    });

    discussionsApp.post(DISCUSSION_HTTP_PATHS_V1.exactMessages, {
        preHandler: app.authenticate,
        config: { rateLimit },
        errorHandler: discussionRouteErrorHandler,
        schema: { body: DiscussionExactMessagesRequestV1Schema,
            response: { 200: DiscussionExactMessagesResponseV1Schema, ...DiscussionErrorResponses } },
    }, async (request, reply) => {
        const result = await readExactDiscussionMessages({
            actorAccountId: request.userId, messages: request.body.messages,
            authentication: readSessionAccessAuthenticationFromRequest(request),
            includeReactions: request.headers.accept === DISCUSSION_MESSAGE_REACTIONS_ACCEPT_V1,
        });
        reply.header('Vary', 'Accept');
        if (!result.ok) return reply.code(statusForDiscussionFailure(result.error)).send(discussionFailureBody(result));
        return reply.send(result.value);
    });

    discussionsApp.put(DISCUSSION_MESSAGE_REACTIONS_PATH, {
        preHandler: [app.authenticate, requirePresentUser],
        config: { rateLimit },
        errorHandler: discussionRouteErrorHandler,
        schema: {
            params: z.extend(DiscussionRouteDiscussionParamsV1Schema, { messageId: z.string().check(z.minLength(1)) }),
            body: MessageReactionMutationV1Schema,
            response: { 200: DiscussionMessageReactionMutationResponseV1Schema, 400: DiscussionReactionErrorResponseV1Schema,
                403: z.union([DiscussionReactionErrorResponseV1Schema, AccountRouteAuthenticationForbiddenResponseSchema]),
                404: DiscussionReactionErrorResponseV1Schema, 409: DiscussionReactionErrorResponseV1Schema },
        },
    }, async (request, reply) => {
        const result = await setDiscussionMessageReaction({
            ...request.params, actorAccountId: request.userId, request: request.body,
            authentication: readSessionAccessAuthenticationFromRequest(request),
        });
        if (result.ok) return reply.send(result.value);
        if (isMessageReactionMutationError(result.error)) {
            return reply.code(statusForMessageReactionMutationError(result.error)).send({ error: result.error });
        }
        return reply.code(statusForDiscussionFailure(result.error)).send(discussionFailureBody({ ...result, error: result.error }));
    });

    discussionsApp.post(DISCUSSION_HTTP_PATHS_V1.messages, {
        preHandler: [app.authenticate, requireRouteActionAuthority("discussion.post", "account", "discussion.reply")],
        config: {
            rateLimit,
        },
        errorHandler: discussionRouteErrorHandler,
        schema: {
            params: DiscussionRouteDiscussionParamsV1Schema,
            querystring: DiscussionPostSlotNoticeQueryV1Schema,
            body: DiscussionPostRequestV1Schema,
            response: { 200: DiscussionPostDefaultResponderResponseV1Schema, ...PresentUserDiscussionErrorResponses },
        },
    }, async (request, reply) => {
        // Authorship is the authenticated Account. The strict public body has
        // no producer field and this public route never accepts descriptive
        // Agent provenance from its caller; the writer derives it from the
        // verified request authority it already receives.
        const result = await postDiscussionMessage({
            actorAccountId: request.userId,
            discussionId: request.params.discussionId,
            request: request.body,
            authentication: readSessionAccessAuthenticationFromRequest(request),
        });
        if (!result.ok) return reply.code(statusForDiscussionFailure(result.error)).send(discussionFailureBody(result));
        reply.header('Vary', 'Accept');
        return reply.send(projectDiscussionPostResponseV1(result.value, request.headers.accept,
            request.query.slotNotice === '1'));
    });

    discussionsApp.put(DISCUSSION_HTTP_PATHS_V1.read, {
        preHandler: [app.authenticate, requireRouteActionAuthority("discussion.read_state.set", "account")],
        config: { rateLimit },
        errorHandler: discussionRouteErrorHandler,
        schema: {
            params: DiscussionRouteDiscussionParamsV1Schema,
            body: DiscussionReadRequestV1Schema,
            response: { 200: DiscussionReadResponseV1Schema, ...PresentUserDiscussionErrorResponses },
        },
    }, async (request, reply) => {
        const result = await setDiscussionReadCursor({
            actorAccountId: request.userId,
            discussionId: request.params.discussionId,
            lastReadSeq: request.body.lastReadSeq,
            authentication: readSessionAccessAuthenticationFromRequest(request),
        });
        if (!result.ok) return reply.code(statusForDiscussionFailure(result.error)).send({ error: result.error });
        return reply.send(result.value);
    });

    discussionsApp.get(DISCUSSION_HTTP_PATHS_V1.taskAudience, {
        preHandler: app.authenticate, config: { allowApiToken: true, rateLimit }, errorHandler: discussionRouteErrorHandler,
        schema: { querystring: DiscussionTaskAudienceQueryV1Schema, response: { 200: DiscussionAudiencePreviewV1Schema, ...DiscussionErrorResponses } },
    }, async (request, reply) => {
        reply.header('Cache-Control', 'no-store');
        const reviewedAudience = request.headers[DISCUSSION_REVIEWED_AUDIENCE_HEADER_V1];
        const result = await readTaskDiscussionAudience({
            actorAccountId: request.userId, ref: request.query.anchorTask,
            authentication: readSessionAccessAuthenticationFromRequest(request),
            ...(typeof reviewedAudience === 'string' ? { reviewedAudience } : {}),
        });
        if (!result.ok) return reply.code(statusForDiscussionFailure(result.error)).send(discussionFailureBody(result));
        return reply.send(result.value);
    });

    discussionsApp.get(DISCUSSION_HTTP_PATHS_V1.participants, {
        preHandler: app.authenticate, config: { allowApiToken: true, rateLimit }, errorHandler: discussionRouteErrorHandler,
        schema: { params: DiscussionRouteDiscussionParamsV1Schema, querystring: DiscussionParticipantsProjectionQueryV1Schema, response: { 200: DiscussionStoredParticipantsListResponseV1Schema, 304: z.undefined(), ...DiscussionErrorResponses } },
    }, async (request, reply) => {
        reply.header('Vary', 'Accept');
        const reviewedAudience = request.headers[DISCUSSION_REVIEWED_AUDIENCE_HEADER_V1];
        const result = await listDiscussionParticipants({
            actorAccountId: request.userId, discussionId: request.params.discussionId,
            authentication: readSessionAccessAuthenticationFromRequest(request),
            includeAudience: request.headers.accept === DISCUSSION_AUDIENCE_ACCEPT_V1,
            ...(typeof reviewedAudience === 'string' ? { reviewedAudience } : {}),
            includeInviters: request.query.inviters === '1',
        });
        if (!result.ok) return reply.code(statusForDiscussionFailure(result.error)).send({ error: result.error });
        if (result.value.audiencePreview) return reply.header('Cache-Control', 'no-store').send(result.value);
        return sendJsonWithHttpEntityTag(request, reply, result.value);
    });

    discussionsApp.post(DISCUSSION_HTTP_PATHS_V1.invite, {
        preHandler: [app.authenticate, requireRouteActionAuthority("discussion.invite", "account")], config: { rateLimit }, errorHandler: discussionRouteErrorHandler,
        schema: { params: DiscussionRouteDiscussionParamsV1Schema, body: DiscussionStoredInviteRequestV1Schema, response: { 200: DiscussionInviteResponseV1Schema, ...PresentUserDiscussionErrorResponses } },
    }, async (request, reply) => {
        const result = await inviteDiscussionParticipant({ actorAccountId: request.userId, discussionId: request.params.discussionId, request: request.body, authentication: readSessionAccessAuthenticationFromRequest(request) });
        if (!result.ok) return reply.code(statusForDiscussionFailure(result.error)).send(discussionFailureBody(result));
        return reply.send(result.value);
    });

    discussionsApp.put(DISCUSSION_HTTP_PATHS_V1.participantPolicy, {
        preHandler: [app.authenticate, requireRouteActionAuthority("discussion.participant.policy.set", "account")], config: { rateLimit }, errorHandler: discussionRouteErrorHandler,
        schema: { params: DiscussionParticipantRouteParamsV1Schema, body: DiscussionParticipantPolicySetRequestV1Schema,
            response: { 200: DiscussionAccessGrantMutationResponseV1Schema, ...PresentUserDiscussionErrorResponses } },
    }, async (request, reply) => {
        const result = await setDiscussionParticipantPolicy({ actorAccountId: request.userId, discussionId: request.params.discussionId,
            request: request.body, authentication: readSessionAccessAuthenticationFromRequest(request) });
        if (!result.ok) return reply.code(statusForDiscussionFailure(result.error)).send({ error: result.error });
        return reply.send(result.value);
    });

    discussionsApp.delete(DISCUSSION_HTTP_PATHS_V1.participant, {
        preHandler: [app.authenticate, requireRouteActionAuthority("discussion.participant.remove", "account")], config: { rateLimit }, errorHandler: discussionRouteErrorHandler,
        schema: { params: DiscussionParticipantRouteParamsV1Schema, body: DiscussionRemoveParticipantRequestV1Schema, response: { 200: DiscussionRemoveParticipantResponseV1Schema, ...PresentUserDiscussionErrorResponses } },
    }, async (request, reply) => {
        const result = await removeDiscussionParticipant({ actorAccountId: request.userId, discussionId: request.params.discussionId, request: request.body, authentication: readSessionAccessAuthenticationFromRequest(request) });
        if (!result.ok) return reply.code(statusForDiscussionFailure(result.error)).send({ error: result.error });
        return reply.send(result.value);
    });

    discussionsApp.post(DISCUSSION_HTTP_PATHS_V1.leave, {
        preHandler: [app.authenticate, requireRouteActionAuthority("discussion.leave", "account")], config: { rateLimit }, errorHandler: discussionRouteErrorHandler,
        // Fastify represents an absent body as null. Both absence and an empty
        // object carry no authority; any caller-supplied operand stays invalid.
        schema: { params: DiscussionRouteDiscussionParamsV1Schema, body: z.nullish(z.strictObject({})), response: { 200: DiscussionLeaveResponseV1Schema, ...PresentUserDiscussionErrorResponses } },
    }, async (request, reply) => {
        const result = await leaveDiscussion({ actorAccountId: request.userId, discussionId: request.params.discussionId, authentication: readSessionAccessAuthenticationFromRequest(request) });
        if (!result.ok) return reply.code(statusForDiscussionFailure(result.error)).send({ error: result.error });
        return reply.send(result.value);
    });

    discussionsApp.put(DISCUSSION_HTTP_PATHS_V1.ownerTransfer, {
        preHandler: [app.authenticate, requireRouteActionAuthority("discussion.owner.transfer", "account")], config: { rateLimit }, errorHandler: discussionRouteErrorHandler,
        schema: { params: DiscussionRouteDiscussionParamsV1Schema, body: DiscussionOwnerTransferRequestV1Schema, response: { 200: DiscussionAccessGrantMutationResponseV1Schema, ...PresentUserDiscussionErrorResponses } },
    }, async (request, reply) => {
        const result = await transferDiscussionOwner({ actorAccountId: request.userId, discussionId: request.params.discussionId, request: request.body, authentication: readSessionAccessAuthenticationFromRequest(request) });
        if (!result.ok) return reply.code(statusForDiscussionFailure(result.error)).send({ error: result.error });
        return reply.send(result.value);
    });

    discussionsApp.get(DISCUSSION_HTTP_PATHS_V1.grants, {
        preHandler: app.authenticate, config: { allowApiToken: true, rateLimit }, errorHandler: discussionRouteErrorHandler,
        schema: { params: DiscussionRouteDiscussionParamsV1Schema, response: { 200: DiscussionAccessGrantsListResponseV1Schema, 304: z.undefined(), ...DiscussionErrorResponses } },
    }, async (request, reply) => {
        const result = await listDiscussionGrants({ actorAccountId: request.userId, discussionId: request.params.discussionId, authentication: readSessionAccessAuthenticationFromRequest(request) });
        if (!result.ok) return reply.code(statusForDiscussionFailure(result.error)).send({ error: result.error });
        return sendJsonWithHttpEntityTag(request, reply, result.value);
    });

    discussionsApp.put(DISCUSSION_HTTP_PATHS_V1.grants, {
        preHandler: [app.authenticate, requireRouteActionAuthority("discussion.access.grants.set", "account")], config: { rateLimit }, errorHandler: discussionRouteErrorHandler,
        schema: { params: DiscussionRouteDiscussionParamsV1Schema, body: DiscussionAccessGrantSetRequestV1Schema, response: { 200: DiscussionAccessGrantMutationResponseV1Schema, ...PresentUserDiscussionErrorResponses } },
    }, async (request, reply) => {
        const result = await setDiscussionGrant({ actorAccountId: request.userId, discussionId: request.params.discussionId, request: request.body, authentication: readSessionAccessAuthenticationFromRequest(request) });
        if (!result.ok) return reply.code(statusForDiscussionFailure(result.error)).send({ error: result.error });
        return reply.send(result.value);
    });

    discussionsApp.delete(DISCUSSION_HTTP_PATHS_V1.grants, {
        preHandler: [app.authenticate, requireRouteActionAuthority("discussion.access.grants.remove", "account")], config: { rateLimit }, errorHandler: discussionRouteErrorHandler,
        schema: { params: DiscussionRouteDiscussionParamsV1Schema, body: DiscussionAccessGrantRemoveRequestV1Schema, response: { 200: DiscussionAccessGrantMutationResponseV1Schema, ...PresentUserDiscussionErrorResponses } },
    }, async (request, reply) => {
        const result = await removeDiscussionGrant({ actorAccountId: request.userId, discussionId: request.params.discussionId, request: request.body, authentication: readSessionAccessAuthenticationFromRequest(request) });
        if (!result.ok) return reply.code(statusForDiscussionFailure(result.error)).send({ error: result.error });
        return reply.send(result.value);
    });

    discussionsApp.get(DISCUSSION_HTTP_PATHS_V1.recipientCensus, {
        preHandler: app.authenticate, config: { allowApiToken: true, rateLimit }, errorHandler: discussionRouteErrorHandler,
        schema: { params: DiscussionRouteDiscussionParamsV1Schema, response: { 200: DiscussionAccessRecipientCensusResponseV1Schema, ...DiscussionErrorResponses } },
    }, async (request, reply) => {
        const result = await readDiscussionRecipientCensus({ actorAccountId: request.userId, discussionId: request.params.discussionId, authentication: readSessionAccessAuthenticationFromRequest(request) });
        if (!result.ok) return reply.code(statusForDiscussionFailure(result.error)).send({ error: result.error });
        return reply.send(result.value);
    });

    const [recipientPreparationAction, ...otherRecipientPreparationActions] = DISCUSSION_RECIPIENT_PREPARATION_ACTION_IDS;
    discussionsApp.put(DISCUSSION_HTTP_PATHS_V1.recipientEnvelopes, {
        preHandler: [app.authenticate, requireRouteActionAuthority(recipientPreparationAction, "account", ...otherRecipientPreparationActions)], config: { rateLimit }, errorHandler: discussionRouteErrorHandler,
        schema: { params: DiscussionRouteDiscussionParamsV1Schema, body: DiscussionRecipientKeyEnvelopeCommitInputV1Schema, response: { 200: DiscussionRecipientKeyEnvelopeCommitResponseV1Schema, ...PresentUserDiscussionErrorResponses } },
    }, async (request, reply) => {
        const result = await commitDiscussionRecipientKeyEnvelopes({ actorAccountId: request.userId, discussionId: request.params.discussionId, request: request.body, authentication: readSessionAccessAuthenticationFromRequest(request) });
        if (!result.ok) return reply.code(statusForDiscussionFailure(result.error)).send({ error: result.error });
        return reply.send(result.value);
    });
}
