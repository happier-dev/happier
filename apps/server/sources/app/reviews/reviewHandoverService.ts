import { openReviewHandoverNoteContentV1, ReviewHandoverStoredV1Schema, projectReviewHandoverFactV1, type ReviewHandoverSetInputV1, type ReviewHandoverSetResponseV1 } from '@happier-dev/protocol/reviews/reviewHumanV1';
import { isStoredJsonContentEnvelopeModeCompatible } from '@happier-dev/protocol/storage/storedJsonContentEnvelope';
import { hasResourceAccessLevelV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';
import type { Prisma as PrismaTypes } from '@prisma/client';
import type { Tx } from '@/storage/inTx';
import { getActivePrismaRuntime } from '@/storage/prisma';
import { acquireArtifactPublicationLocksInTx } from '@/app/artifacts/artifactAccessService';
import { publishReviewChangeInTx } from './comments/store';
import { teamReachAuthentication, type SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { resolveReviewAccessInTx, reviewNotFoundInTx } from './reviewAccess';

export async function setReviewHandoverInTx(tx: Tx, input: Readonly<{
  actorAccountId: string;
  reviewId: string;
  request: ReviewHandoverSetInputV1;
  authentication?: SessionAccessAuthentication;
}>): Promise<ReviewHandoverSetResponseV1> {
  await acquireArtifactPublicationLocksInTx(tx, input.reviewId);
  const access = await resolveReviewAccessInTx(tx, { actorAccountId: input.actorAccountId, reviewId: input.reviewId, authentication: input.authentication });
  if (!access) throw await reviewNotFoundInTx(tx, { actorAccountId: input.actorAccountId, reviewId: input.reviewId });
  if (!hasResourceAccessLevelV1(access.level, 'edit')) throw Object.assign(new Error('review_handover_forbidden'), { code: 'review_handover_forbidden' as const });
  const current = await tx.reviewMetadata.findUniqueOrThrow({ where: { artifactId: input.reviewId }, select: { currentRoundOrdinal: true, owningTask: true } });
  if (current.owningTask !== null) throw Object.assign(new Error('review_handover_task_owned'), { code: 'review_handover_task_owned' as const });
  if (input.request.recipientAccountId === null) {
    const { DbNull } = getActivePrismaRuntime();
    await tx.reviewMetadata.update({ where: { artifactId: input.reviewId }, data: { handoverRecipientAccountId: null, handover: DbNull } });
    await publishReviewChangeInTx(tx, { reviewId: input.reviewId });
    return { handover: null };
  }
  const recipientAccess = await resolveReviewAccessInTx(tx, { actorAccountId: input.request.recipientAccountId, reviewId: input.reviewId,
    authentication: teamReachAuthentication() });
  if (!recipientAccess) throw Object.assign(new Error('review_handover_recipient_access_required'), { code: 'review_handover_recipient_access_required' as const });
  if (input.request.roundOrdinal !== undefined && input.request.roundOrdinal !== current.currentRoundOrdinal) {
    throw Object.assign(new Error('review_handover_round_mismatch'), { code: 'review_handover_round_mismatch' as const });
  }
  if (!input.request.note) throw Object.assign(new Error('review_handover_note_required'), { code: 'review_handover_note_required' as const });
  if (!access.encryptionMode || !isStoredJsonContentEnvelopeModeCompatible(access.encryptionMode, input.request.note)) {
    throw Object.assign(new Error('review_handover_content_mode_mismatch'), { code: 'review_handover_content_mode_mismatch' as const });
  }
  const roundOrdinal = input.request.roundOrdinal ?? current.currentRoundOrdinal;
  if (input.request.note.t === 'plain') {
    await openReviewHandoverNoteContentV1({ content: input.request.note,
      expected: { reviewId: input.reviewId, roundOrdinal, fromAccountId: input.actorAccountId, toAccountId: input.request.recipientAccountId },
      open: async content => content.t === 'plain' ? content.v : null });
  }
  const stored = ReviewHandoverStoredV1Schema.parse({ roundOrdinal, giverAccountId: input.actorAccountId, note: input.request.note });
  await tx.reviewMetadata.update({ where: { artifactId: input.reviewId }, data: { handoverRecipientAccountId: input.request.recipientAccountId, handover: stored as PrismaTypes.InputJsonObject } });
  await publishReviewChangeInTx(tx, { reviewId: input.reviewId });
  return { handover: projectReviewHandoverFactV1({ handoverRecipientAccountId: input.request.recipientAccountId,
    handover: stored, readerAccountId: input.request.recipientAccountId }) ?? null };
}
