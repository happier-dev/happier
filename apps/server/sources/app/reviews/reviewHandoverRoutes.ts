import { ReviewHandoverSetInputV1Schema } from '@happier-dev/protocol/reviews/reviewHumanV1';
import { z } from 'zod/mini';
import type { Fastify } from '@/app/api/types';
import { inTx } from '@/storage/inTx';
import { readSessionAccessAuthenticationFromRequest } from '@/app/session/access/sessionAccessAuthentication';
import { setReviewHandoverInTx } from './reviewHandoverService';
import { reviewHumanErrorBody, reviewHumanErrorHttpStatus } from './reviewHumanRoutes';

const handoverErrors = z.enum([
  'review_handover_forbidden', 'review_handover_task_owned',
  'review_handover_recipient_access_required', 'review_handover_round_mismatch', 'review_handover_note_required',
  'review_handover_content_mode_mismatch', 'review_handover_content_mismatch',
]);

export function registerReviewHandoverRoutes(app: Fastify) {
  const params = z.strictObject({ reviewId: z.string() });
  app.post('/v1/reviews/:reviewId/handover', { preHandler: app.authenticate, attachValidation: true, schema: { params } }, async (request, reply) => {
    if (request.authAuthority !== 'present_user') return reply.code(403).send({ error: 'present_user_required' });
    const parsed = ReviewHandoverSetInputV1Schema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'review_invalid_request' });
    try {
      return reply.send(await inTx(tx => setReviewHandoverInTx(tx, { actorAccountId: request.userId, reviewId: request.params.reviewId, request: parsed.data, authentication: readSessionAccessAuthenticationFromRequest(request) })));
    } catch (error) {
      const human = reviewHumanErrorBody(error);
      if (human) return reply.code(reviewHumanErrorHttpStatus(human.error)).send(human);
      const parsed = handoverErrors.safeParse(error && typeof error === 'object' && 'code' in error ? error.code : undefined);
      if (!parsed.success) throw error;
      const code = parsed.data;
      return reply.code(code === 'review_handover_forbidden' || code === 'review_handover_recipient_access_required' ? 403
        : code === 'review_handover_task_owned' ? 409 : 400).send({ error: code });
    }
  });
}
