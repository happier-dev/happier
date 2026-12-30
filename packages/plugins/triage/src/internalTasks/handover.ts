import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import type { ReviewCommentV1 } from '@happier-dev/plugin-sdk/reviews';
import type { TriageAdmittedReviewV1, TriageTaskFieldsV1 } from '@happier-dev/triage-protocol/v1';

import type { TriageDataActionContext } from '../actions/dataContext.js';
import type { InternalTaskDetailLinkV1, InternalTaskEarlierResultV1 } from './detailData.js';

export type TriageTaskHandoverReviewV1 = Readonly<{
  round: TriageAdmittedReviewV1;
  items: readonly ReviewCommentV1[];
}>;

/** Read the matching round if the caller's admitted Review read did not already provide it. */
export async function readTriageTaskHandoverFindingsV1(
  round: TriageAdmittedReviewV1,
  loaded: TriageTaskHandoverReviewV1 | undefined,
  context: Pick<TriageDataActionContext, 'signal'> & Readonly<{ services: Pick<TriageDataActionContext['services'], 'actions'> }>,
): Promise<TriageTaskHandoverReviewV1 | undefined> {
  if (loaded?.round.reviewId === round.reviewId && loaded.round.roundOrdinal === round.roundOrdinal) return loaded;
  const result = await context.services.actions.execute('reviews.comments.list', {
    ...round, states: ['open'], allPages: true,
  }, { signal: context.signal });
  return isPluginActionApprovalRequestCreated(result) ? undefined : { round, items: result.items };
}

/** The caller supplies links it can open and the admitted Review round for the returned work. */
export function buildTriageTaskHandoverFactsV1(
  request: Pick<TriageTaskFieldsV1, 'title' | 'body'>,
  earlier: InternalTaskEarlierResultV1 | undefined,
  openableLinks: readonly InternalTaskDetailLinkV1[],
  review?: TriageTaskHandoverReviewV1,
) {
  const original = { title: request.title, body: request.body };
  if (earlier === undefined) return { request: original };
  const { by, version, addedAtSave, report, branch } = earlier;
  return { request: original, earlierResult: {
    by, version,
    ...(addedAtSave === undefined ? {} : { addedAtSave }),
    ...(report === undefined ? {} : { report }),
    ...(branch === undefined ? {} : { branch }),
    links: openableLinks,
    ...(review === undefined ? {} : { openFindings: review.items.filter(comment =>
      comment.state === 'open' && comment.findingId !== undefined && comment.parentCommentId === undefined) }),
  } };
}
