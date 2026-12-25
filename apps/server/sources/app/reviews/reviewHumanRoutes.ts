import { REVIEW_HUMAN_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/actionIdsReviewHumanV1';
import { ReviewHumanErrorV1Schema, ReviewHumanGetInputV1Schema, ReviewReviewersSetInputV1Schema, ReviewVerdictSubmitInputV1Schema, type ReviewHumanErrorCodeV1, type ReviewHumanErrorV1 } from '@happier-dev/protocol/reviews/reviewHumanV1';
import { z } from 'zod/mini';
import type { Fastify } from '@/app/api/types';
import { httpEntityTagOnSend } from '@/app/api/utils/httpEntityTagOnSend';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { readSessionAccessAuthenticationFromRequest } from '@/app/session/access/sessionAccessAuthentication';
import { resolveReviewAccessInTx, reviewNotFoundInTx } from './reviewAccess';
import { readAdmittedReviewHumanStateInTx, setAdmittedReviewersInTx, submitAdmittedReviewVerdictInTx } from './reviewHumanService';

export function reviewHumanErrorHttpStatus(code: ReviewHumanErrorCodeV1): 400 | 403 | 404 | 409 {
    if (code === 'review_access_forbidden' || code === 'present_user_required') return 403;
    if (code === 'review_not_found' || code === 'review_reviewer_not_requested') return 404;
    if (code === 'review_verdict_revision_mismatch') return 409;
    return 400;
}

/** The typed refusal a Review route answers, or undefined for anything it does not own. */
export function reviewHumanErrorBody(error: unknown): ReviewHumanErrorV1 | undefined {
    if (!error || typeof error !== 'object' || !('code' in error)) return undefined;
    const body = ReviewHumanErrorV1Schema.safeParse({ error: error.code, ...('signInTeamId' in error ? { signInTeamId: error.signInTeamId } : {}) });
    return body.success ? body.data : undefined;
}

function sendError(reply: { code(status: number): { send(body: ReviewHumanErrorV1): unknown } }, error: unknown) {
    const body = reviewHumanErrorBody(error);
    if (!body) throw error;
    return reply.code(reviewHumanErrorHttpStatus(body.error)).send(body);
}

export function registerReviewHumanRoutes(app: Fastify) {
    const params = z.strictObject({ reviewId: z.string() });
    app.get('/v1/reviews/:reviewId/human', {
        config: { allowApiToken: true, allowAdmittedRemoteMcpAction: REVIEW_HUMAN_ACTION_IDS_V1.get },
        onSend: httpEntityTagOnSend, preHandler: app.authenticate, attachValidation: true, schema: { params },
    }, async (request, reply) => {
        const parsed = ReviewHumanGetInputV1Schema.safeParse({ reviewId: request.params.reviewId });
        if (!parsed.success) return reply.code(400).send({ error: 'review_invalid_request' });
        try {
            return reply.send(await inReadSnapshot(async tx => {
                const reader = { actorAccountId: request.userId, reviewId: parsed.data.reviewId,
                    authentication: readSessionAccessAuthenticationFromRequest(request) };
                const access = await resolveReviewAccessInTx(tx, reader);
                if (!access) throw await reviewNotFoundInTx(tx, reader);
                return readAdmittedReviewHumanStateInTx(tx, { actorAccountId: request.userId, access });
            }));
        } catch (error) { return sendError(reply, error); }
    });
    app.post('/v1/reviews/:reviewId/reviewers', {
        config: { allowApiToken: true, allowAdmittedRemoteMcpAction: REVIEW_HUMAN_ACTION_IDS_V1.setReviewers },
        preHandler: app.authenticate, attachValidation: true, schema: { params },
    }, async (request, reply) => {
        const parsed = ReviewReviewersSetInputV1Schema.safeParse(request.body !== null && typeof request.body === 'object'
            ? { ...request.body, reviewId: request.params.reviewId } : { reviewId: request.params.reviewId });
        if (!parsed.success) return reply.code(400).send({ error: 'review_invalid_request' });
        try {
            return reply.send(await inTx(async tx => {
                const reader = { actorAccountId: request.userId, reviewId: parsed.data.reviewId,
                    authentication: readSessionAccessAuthenticationFromRequest(request) };
                const access = await resolveReviewAccessInTx(tx, reader);
                if (!access) throw await reviewNotFoundInTx(tx, reader);
                return setAdmittedReviewersInTx(tx, { actorAccountId: request.userId, access, request: parsed.data });
            }));
        } catch (error) { return sendError(reply, error); }
    });
    app.post('/v1/reviews/:reviewId/verdicts', { preHandler: app.authenticate, attachValidation: true, schema: { params } }, async (request, reply) => {
        if (request.authAuthority !== 'present_user') return reply.code(403).send({ error: 'present_user_required' });
        const parsed = ReviewVerdictSubmitInputV1Schema.safeParse(request.body !== null && typeof request.body === 'object'
            ? { ...request.body, reviewId: request.params.reviewId } : { reviewId: request.params.reviewId });
        if (!parsed.success) return reply.code(400).send({ error: 'review_invalid_request' });
        try {
            return reply.send(await inTx(async tx => {
                const reader = { actorAccountId: request.userId, reviewId: parsed.data.reviewId,
                    authentication: readSessionAccessAuthenticationFromRequest(request) };
                const access = await resolveReviewAccessInTx(tx, reader);
                if (!access) throw await reviewNotFoundInTx(tx, reader);
                return submitAdmittedReviewVerdictInTx(tx, { actorAccountId: request.userId, access, request: parsed.data });
            }));
        } catch (error) { return sendError(reply, error); }
    });
}
