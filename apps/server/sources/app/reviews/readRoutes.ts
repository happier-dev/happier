import { z } from 'zod/mini';
import {
    ReviewCommentReadErrorV1Schema, REVIEW_LIST_ROUND_EVIDENCE_QUERY_V1, ReviewListHttpBodyV1Schema, ReviewListResponseV1Schema,
    REVIEW_GET_CONTENT_ARTIFACT_QUERY_V1, REVIEW_GET_HEADER_ARTIFACT_QUERY_V1, ReviewGetHttpBodyV1Schema, ReviewGetHttpResponseV1Schema,
    REVIEW_GET_ROUND_EVIDENCE_QUERY_V1, reviewRoundEvidenceKeyV1,
    REVIEW_GET_FINDINGS_HTTP_PROJECTION_V1, REVIEW_GET_KNOWN_CONTENT_ARTIFACT_TAG_QUERY_V1, ReviewContentArtifactTagV1Schema, computeReviewContentArtifactTagV1,
    ReviewHistoryRequestV1Schema, ReviewHistoryResponseV1Schema,
} from '@happier-dev/protocol/reviews/reviewListV1';
import { isApiTokenGrantActionAllowedV1, isApiTokenGrantRestrictedV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { isSealedLimitedTokenReviewIdV1, matchesSealedLimitedTokenReviewIdV1 } from '@happier-dev/protocol/reviews/reviewStart';
import { ReviewHumanErrorV1Schema } from '@happier-dev/protocol/reviews/reviewHumanV1';
import { REVIEW_CREATION_AUDIENCE_PREVIEW_ACTION_ID_V1, REVIEW_GET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ReviewCreationAudienceErrorV1Schema,
    ReviewCreationAudienceRequestV1Schema, ReviewCreationAudienceV1Schema } from '@happier-dev/protocol/reviews/reviewCreationAudienceV1';
import { TeamErrorCodeV1Schema, TeamErrorV1Schema, teamErrorHttpStatusV1 } from '@happier-dev/protocol/teams/errors';
import type { Fastify } from '@/app/api/types';
import { homeDomainActionPathForMethod } from '@/app/api/routes/actions/homeDomainActionRoute';
import { inReadSnapshot, type Tx } from '@/storage/inTx';
import { readBodiesForAdmittedArtifactHeadersInTx } from '@/app/artifacts/artifactAccessService';
import { projectArtifactHttpHeaderRead, projectArtifactHttpRead } from '@/app/artifacts/artifactHttpRead';
import { readSessionAccessAuthenticationFromRequest, type SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { listReviewsInTx, projectAdmittedReviewDetail, readAdmittedReviewTaskLinksInTx, readAdmittedReviewCountsInTx, readAdmittedReviewRoundFactsInTx, readReviewHistoryInTx } from './reviewListService';
import { resolveReviewAccessInTx, reviewNotFoundInTx } from './reviewAccess';
import { readAdmittedReviewHumanStateInTx } from './reviewHumanService';
import { reviewHumanErrorBody, reviewHumanErrorHttpStatus } from './reviewHumanRoutes';
import { ReviewCommentOperationError } from './comments/errors';
import { readAdmittedReviewFindingsInTx } from './comments/store';
import { resolveReviewCreationPolicyInTx } from './reviewCreationPolicy';

const ReadErrorSchema = z.union([
    ReviewCommentReadErrorV1Schema,
    ReviewHumanErrorV1Schema,
    TeamErrorV1Schema,
]);
const errorResponses = { 400: ReadErrorSchema, 403: ReadErrorSchema, 404: ReadErrorSchema,
    409: ReadErrorSchema, 503: ReadErrorSchema } as const;

type ReadErrorReply = { code(status: 400 | 403 | 404 | 409 | 503): {
    send(payload: z.infer<typeof ReadErrorSchema>): unknown;
} };

function sendReadError(reply: ReadErrorReply, error: unknown) {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
    if (code === 'review_comment_invalid_filter') return reply.code(400).send({ error: code,
        ...(error instanceof ReviewCommentOperationError ? { message: error.message } : {}) });
    const human = reviewHumanErrorBody(error);
    if (human) return reply.code(reviewHumanErrorHttpStatus(human.error)).send(human);
    const team = TeamErrorCodeV1Schema.safeParse(code);
    if (team.success) return reply.code(teamErrorHttpStatusV1(team.data)).send({ error: team.data });
    throw error;
}

/** Composed detail + human read: runs counts, reviewer requests, and verdicts serially in the admitted transaction. */
export async function readAdmittedReviewGetInTx(tx: Tx, input: Readonly<{
    actorAccountId: string;
    authentication?: SessionAccessAuthentication;
    reviewId: string;
    roundOrdinal?: number;
    includeContentArtifact: boolean;
    includeRoundEvidence?: boolean;
    includeFindings?: boolean;
    includeHeaderArtifact?: boolean;
    knownContentArtifactTag?: string;
}>) {
    const roundOrdinal = input.roundOrdinal;
    const evidenceOrdinal = input.includeRoundEvidence ? roundOrdinal : undefined;
    const includeRoundEvidence = evidenceOrdinal !== undefined;
    const deferContentBody = !includeRoundEvidence && input.includeContentArtifact && input.knownContentArtifactTag !== undefined;
    const access = await resolveReviewAccessInTx(tx, { actorAccountId: input.actorAccountId, authentication: input.authentication, reviewId: input.reviewId,
        includeDetail: true,
        includeContentArtifact: includeRoundEvidence || (input.includeContentArtifact && !deferContentBody),
        includeHeaderArtifact: input.includeHeaderArtifact || deferContentBody });
    if (!access) throw await reviewNotFoundInTx(tx, input);
    const currentRoundOrdinal = access.detail.metadata.currentRoundOrdinal;
    // The round writer admits every ordinal in sequence from one.
    if (roundOrdinal !== undefined && roundOrdinal > currentRoundOrdinal) {
        throw Object.assign(new Error('review_round_not_admitted'), { code: 'review_round_not_admitted' });
    }
    const countsById = await readAdmittedReviewCountsInTx(tx, [access.reviewId]);
    const human = await readAdmittedReviewHumanStateInTx(tx, { actorAccountId: input.actorAccountId, access,
        round: roundOrdinal === undefined ? undefined : { ordinal: roundOrdinal, historical: roundOrdinal < currentRoundOrdinal },
        facts: {
            currentRoundOrdinal,
            pendingDecisionCount: countsById.get(access.reviewId)?.needsDecision ?? 0,
        } });
    const taskLinks = await readAdmittedReviewTaskLinksInTx(tx, input, [{ reviewId: access.reviewId, owningTask: access.detail.metadata.owningTask }]);
    const review = projectAdmittedReviewDetail(access, countsById.get(access.reviewId) ?? { total: 0, needsDecision: 0 },
        input.actorAccountId, taskLinks.get(access.reviewId));
    const findings = input.includeFindings ? await readAdmittedReviewFindingsInTx(tx, access) : undefined;
    const detail = { review, human, ...(findings === undefined ? {} : { reviewFindings: findings }) };
    if (deferContentBody) {
        const admittedHeader = access.header?.ok ? access.header.artifact : null;
        const projectedHeader = admittedHeader ? projectArtifactHttpHeaderRead(admittedHeader) : null;
        if (projectedHeader && input.knownContentArtifactTag === computeReviewContentArtifactTagV1(projectedHeader)) {
            return { ...detail, contentArtifactUnchanged: true as const,
                ...(input.includeHeaderArtifact ? { headerArtifact: projectedHeader } : {}) };
        }
        const loadedBody = admittedHeader
            ? (await readBodiesForAdmittedArtifactHeadersInTx(tx, new Map([[admittedHeader.id, admittedHeader]])))[0]
            : undefined;
        return { ...detail,
            ...(loadedBody ? { contentArtifact: projectArtifactHttpRead(loadedBody) } : {}),
            ...(input.includeHeaderArtifact ? { headerArtifact: loadedBody ? projectArtifactHttpHeaderRead(loadedBody) : null } : {}) };
    }
    const content = access.content;
    const header = content ?? access.header;
    const address = content?.ok && evidenceOrdinal !== undefined ? { reviewId: access.reviewId, roundOrdinal: evidenceOrdinal } : undefined;
    const roundFacts = address ? (await readAdmittedReviewRoundFactsInTx(tx, [address])).get(reviewRoundEvidenceKeyV1(address)) : undefined;
    return { ...detail,
        ...(roundFacts ? { roundFacts } : {}),
        ...(content?.ok ? { contentArtifact: projectArtifactHttpRead(content.artifact) } : {}),
        ...(input.includeHeaderArtifact ? { headerArtifact: header?.ok ? projectArtifactHttpHeaderRead(header.artifact) : null } : {}) };
}

/** The Artifact query owner authorizes metadata; transport supplies only the authenticated Account. */
function canReadReviewContent(request: {
    apiTokenPrincipal?: Readonly<{ grant: Parameters<typeof isApiTokenGrantRestrictedV1>[0] }>;
    externalActionExecutionAuthorizationBinding?: Parameters<typeof matchesSealedLimitedTokenReviewIdV1>[0];
}, reviewId: string) {
    return !isSealedLimitedTokenReviewIdV1(reviewId) || !request.apiTokenPrincipal
        || !isApiTokenGrantRestrictedV1(request.apiTokenPrincipal.grant)
        || matchesSealedLimitedTokenReviewIdV1(request.externalActionExecutionAuthorizationBinding, reviewId);
}

export function registerReviewReadRoutes(app: Fastify) {
    // This preview is advisory. Executable Review starts admit policy at the writer.
    app.post(homeDomainActionPathForMethod(REVIEW_CREATION_AUDIENCE_PREVIEW_ACTION_ID_V1, 'POST'), {
        config: { allowApiToken: true, allowAdmittedRemoteMcpAction: REVIEW_CREATION_AUDIENCE_PREVIEW_ACTION_ID_V1 },
        preHandler: app.authenticate,
        attachValidation: true,
        schema: { body: ReviewCreationAudienceRequestV1Schema, response: { 200: ReviewCreationAudienceV1Schema,
            400: ReviewCreationAudienceErrorV1Schema, 403: ReviewCreationAudienceErrorV1Schema, 404: ReviewCreationAudienceErrorV1Schema } },
    }, async (request, reply) => {
        if (request.validationError) return reply.code(400).send({ error: 'source_invalid' });
        const result = await inReadSnapshot(tx => resolveReviewCreationPolicyInTx(tx, {
            actorAccountId: request.userId, projectSourceId: request.body.projectSourceId,
            authentication: readSessionAccessAuthenticationFromRequest(request),
        }));
        if (result.ok) return reply.send({ teams: result.teams,
            ...(result.requiredReviewerPolicySources.length ? { requiredReviewerPolicySources: result.requiredReviewerPolicySources } : {}),
        });
        const status = result.error === 'source_unavailable' ? 404 : result.error === 'source_invalid' ? 400 : 403;
        return reply.code(status).send({ error: result.error });
    });

    app.post(homeDomainActionPathForMethod('reviews.list', 'POST'), {
        config: { allowApiToken: true, allowAdmittedRemoteMcpAction: 'reviews.list' },
        preHandler: app.authenticate,
        attachValidation: true,
        schema: { body: ReviewListHttpBodyV1Schema,
            querystring: z.object({ [REVIEW_LIST_ROUND_EVIDENCE_QUERY_V1]: z.optional(z.literal('true')) }),
            response: { 200: ReviewListResponseV1Schema, ...errorResponses } },
    }, async (request, reply) => {
        if (request.validationError) return reply.code(400).send({ error: 'review_comment_invalid_request' });
        try {
            return reply.send(await inReadSnapshot(tx => listReviewsInTx(tx, {
                ...request.body, actorAccountId: request.userId, authentication: readSessionAccessAuthenticationFromRequest(request),
                // The list carries evidence only to a token that may also open the Review itself.
                includeRoundEvidence: request.body.includeRoundEvidence
                    ?? (request.query[REVIEW_LIST_ROUND_EVIDENCE_QUERY_V1] === 'true' ? true : undefined),
                canReadEvidence: reviewId => (!request.apiTokenPrincipal
                    || isApiTokenGrantActionAllowedV1(request.apiTokenPrincipal.grant, REVIEW_GET_ACTION_ID_V1))
                    && canReadReviewContent(request, reviewId),
            })));
        } catch (error) { sendReadError(reply, error); return reply; }
    });

    app.post(homeDomainActionPathForMethod(REVIEW_GET_ACTION_ID_V1, 'POST'), {
        config: { allowApiToken: true, allowAdmittedRemoteMcpAction: REVIEW_GET_ACTION_ID_V1 },
        preHandler: app.authenticate,
        attachValidation: true,
        schema: {
            body: ReviewGetHttpBodyV1Schema,
            querystring: z.object({ [REVIEW_GET_CONTENT_ARTIFACT_QUERY_V1]: z.optional(z.literal('true')),
                [REVIEW_GET_HEADER_ARTIFACT_QUERY_V1]: z.optional(z.literal('true')),
                [REVIEW_GET_ROUND_EVIDENCE_QUERY_V1]: z.optional(z.literal('true')),
                [REVIEW_GET_KNOWN_CONTENT_ARTIFACT_TAG_QUERY_V1]: z.optional(ReviewContentArtifactTagV1Schema) }),
            response: { 200: ReviewGetHttpResponseV1Schema, ...errorResponses },
        },
    }, async (request, reply) => {
        if (request.validationError) return reply.code(400).send({ error: 'review_invalid_request' });
        if (!canReadReviewContent(request, request.body.reviewId)) {
            return reply.code(404).send({ error: 'review_not_found' });
        }
        try {
            return reply.send(await inReadSnapshot(tx => readAdmittedReviewGetInTx(tx, {
                actorAccountId: request.userId,
                authentication: readSessionAccessAuthenticationFromRequest(request),
                reviewId: request.body.reviewId,
                roundOrdinal: request.body.roundOrdinal,
                includeContentArtifact: !!request.query[REVIEW_GET_CONTENT_ARTIFACT_QUERY_V1],
                includeRoundEvidence: !!request.query[REVIEW_GET_ROUND_EVIDENCE_QUERY_V1],
                includeFindings: request.admittedInternalActionId === REVIEW_GET_ACTION_ID_V1
                    || request.headers.accept === REVIEW_GET_FINDINGS_HTTP_PROJECTION_V1,
                includeHeaderArtifact: !!request.query[REVIEW_GET_HEADER_ARTIFACT_QUERY_V1],
                knownContentArtifactTag: request.query[REVIEW_GET_KNOWN_CONTENT_ARTIFACT_TAG_QUERY_V1],
            })));
        } catch (error) { sendReadError(reply, error); return reply; }
    });

    app.post(homeDomainActionPathForMethod('review.history.list', 'POST'), {
        config: { allowApiToken: true, allowAdmittedRemoteMcpAction: 'review.history.list' },
        preHandler: app.authenticate,
        attachValidation: true,
        schema: { body: ReviewHistoryRequestV1Schema, response: { 200: ReviewHistoryResponseV1Schema, ...errorResponses } },
    }, async (request, reply) => {
        if (request.validationError) return reply.code(400).send({ error: 'review_comment_invalid_request' });
        try {
            return reply.send(await inReadSnapshot(tx => readReviewHistoryInTx(tx, {
                ...request.body, actorAccountId: request.userId, authentication: readSessionAccessAuthenticationFromRequest(request),
            })));
        } catch (error) { sendReadError(reply, error); return reply; }
    });
}
