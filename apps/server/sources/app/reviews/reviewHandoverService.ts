import { openReviewHandoverNoteContentV1, ReviewHandoverStoredV1Schema, projectReviewHandoverFactV1, type ReviewHandoverSetInputV1, type ReviewHandoverSetResponseV1 } from '@happier-dev/protocol/reviews/reviewHumanV1';
import { isStoredJsonContentEnvelopeModeCompatible } from '@happier-dev/protocol/storage/storedJsonContentEnvelope';
import { hasResourceAccessLevelV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';
import { TaskResourceAddressV1Schema, type TaskResourceAddressV1 } from '@happier-dev/protocol/todos/taskResourceAddressV1';
import type { Prisma as PrismaTypes } from '@prisma/client';
import type { Tx } from '@/storage/inTx';
import { getActivePrismaRuntime } from '@/storage/prisma';
import { acquireArtifactPublicationLocksInTx } from '@/app/artifacts/artifactAccessService';
import { publishReviewChangeInTx } from './comments/store';
import { teamReachAuthentication, type SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { resolveReviewAccessInTx, reviewNotFoundInTx } from './reviewAccess';

/** Giving grants nothing: the recipient must already be able to open the Review. */
async function canReviewHandoverRecipientOpenInTx(tx: Tx, input: Readonly<{ reviewId: string; recipientAccountId: string }>): Promise<boolean> {
  return await resolveReviewAccessInTx(tx, { actorAccountId: input.recipientAccountId, reviewId: input.reviewId,
    authentication: teamReachAuthentication() }) !== null;
}

/** Why a Task can't be given together with this Review; null when it can. A Review without a stored Task fits any Task. */
export async function findTaskReviewHandoverRefusalInTx(tx: Tx, input: Readonly<{
  actorAccountId: string; authentication?: SessionAccessAuthentication;
  reviewId: string; recipientAccountId: string; task: TaskResourceAddressV1;
}>): Promise<'review_handover_recipient_access_required' | 'review_handover_task_owned' | null> {
  // A giver who can't open the Review gets the answer of an unknown id, before anything else is read.
  const giverAccess = await resolveReviewAccessInTx(tx, { actorAccountId: input.actorAccountId, reviewId: input.reviewId, authentication: input.authentication });
  if (!giverAccess || !await canReviewHandoverRecipientOpenInTx(tx, input)) return 'review_handover_recipient_access_required';
  const { owningTask } = await tx.reviewMetadata.findUniqueOrThrow({ where: { artifactId: input.reviewId }, select: { owningTask: true } });
  if (owningTask === null) return null;
  const owner = TaskResourceAddressV1Schema.parse(owningTask);
  return owner.ownerAccountId === input.task.ownerAccountId && owner.taskId === input.task.taskId ? null : 'review_handover_task_owned';
}

export async function setReviewHandoverInTx(tx: Tx, input: Readonly<{
  actorAccountId: string;
  reviewId: string;
  request: ReviewHandoverSetInputV1;
  authentication?: SessionAccessAuthentication;
}>): Promise<ReviewHandoverSetResponseV1> {
  await acquireArtifactPublicationLocksInTx(tx, input.reviewId);
  const access = await resolveReviewAccessInTx(tx, { actorAccountId: input.actorAccountId, reviewId: input.reviewId, authentication: input.authentication });
  if (!access) throw await reviewNotFoundInTx(tx, { actorAccountId: input.actorAccountId, reviewId: input.reviewId });
  // Whoever holds the Review now may end that with View access; everything else needs Edit.
  const endsOwnHandover = input.request.recipientAccountId === null && access.handoverRecipientAccountId === input.actorAccountId;
  if (!endsOwnHandover && !hasResourceAccessLevelV1(access.level, 'edit')) throw Object.assign(new Error('review_handover_forbidden'), { code: 'review_handover_forbidden' as const });
  const current = await tx.reviewMetadata.findUniqueOrThrow({ where: { artifactId: input.reviewId }, select: { currentRoundOrdinal: true, owningTask: true } });
  if (current.owningTask !== null) throw Object.assign(new Error('review_handover_task_owned'), { code: 'review_handover_task_owned' as const });
  if (input.request.recipientAccountId === null) {
    const { DbNull } = getActivePrismaRuntime();
    await tx.reviewMetadata.update({ where: { artifactId: input.reviewId }, data: { handoverRecipientAccountId: null, handover: DbNull } });
    await publishReviewChangeInTx(tx, { reviewId: input.reviewId });
    return { handover: null };
  }
  if (!await canReviewHandoverRecipientOpenInTx(tx, { reviewId: input.reviewId, recipientAccountId: input.request.recipientAccountId })) throw Object.assign(new Error('review_handover_recipient_access_required'), { code: 'review_handover_recipient_access_required' as const });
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
