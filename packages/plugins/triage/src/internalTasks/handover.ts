import { isPluginActionApprovalRequestCreated, type ActionApprovalRequestCreatedResult } from '@happier-dev/plugin-sdk/actions';
import type { PluginUiActionInputFor, PluginUiActionResultFor, PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import type { ReviewCommentV1 } from '@happier-dev/plugin-sdk/reviews';
import type { TriageAdmittedReviewV1, TriageTaskFieldsV1 } from '@happier-dev/triage-protocol/v1';

import {
  TRIAGE_READ_ENTRY_DETAIL_ACTION_LOCAL_ID_V1,
  TriageReadEntryDetailResultV1Schema,
} from '../actions/entryDetailProtocol.js';
import {
  TRIAGE_RESOLVE_RESOURCE_ACTION_LOCAL_ID_V1,
  TriageResolveResourceActionResultV1Schema,
} from '../actions/resolveResourceProtocol.js';
import type { InternalTaskDetailLinkV1, InternalTaskEarlierResultV1 } from './detailData.js';

export async function readTriageReturnedTaskReviewOnPress(
  host: Pick<PluginUiHostApi, 'executeAction'>,
  earlier: InternalTaskEarlierResultV1 | undefined,
  signal: AbortSignal,
): Promise<TriageTaskHandoverReviewV1 | undefined> {
  const url = earlier?.pullRequestUrl;
  const head = earlier?.pullRequestHeadSha;
  if (url === undefined || head === undefined) return undefined;
  try {
    const resource = TriageResolveResourceActionResultV1Schema.parse(await host.executeAction(
      TRIAGE_RESOLVE_RESOURCE_ACTION_LOCAL_ID_V1, { v: 1, resource: { kind: 'pullRequest', url } }, { signal },
    ));
    if (resource.kind !== 'resolved' || signal.aborted) return undefined;
    const detail = TriageReadEntryDetailResultV1Schema.parse(await host.executeAction(
      TRIAGE_READ_ENTRY_DETAIL_ACTION_LOCAL_ID_V1, { v: 1, entryRef: resource.entryRef,
        sourceInstanceId: resource.sourceInstance.sourceInstanceId, returnedReviewHead: head },
      { signal },
    ));
    if (detail.kind !== 'read' || signal.aborted) return undefined;
    return await readTriageTaskHandoverFindingsOnPressV1(host, {
      earlier, pullRequestUrl: url, admittedReview: detail.admittedReview, signal,
    });
  } catch {
    // The returned result and the original request can still be handed over.
    return undefined;
  }
}

type ReadReviewComments = (
  action: 'reviews.comments.list',
  input: PluginUiActionInputFor<'reviews.comments.list'>,
  options?: { signal?: AbortSignal },
) => Promise<PluginUiActionResultFor<'reviews.comments.list'> | ActionApprovalRequestCreatedResult>;

export type TriageTaskHandoverReviewV1 = Readonly<{
  round: TriageAdmittedReviewV1;
  items: readonly ReviewCommentV1[];
}>;

/** Read the matching round if the caller's admitted Review read did not already provide it. */
export async function readTriageTaskHandoverFindingsV1(
  round: TriageAdmittedReviewV1,
  loaded: TriageTaskHandoverReviewV1 | undefined,
  context: Readonly<{ signal?: AbortSignal; services: { actions: { execute: ReadReviewComments } } }>,
): Promise<TriageTaskHandoverReviewV1 | undefined> {
  if (loaded?.round.reviewId === round.reviewId && loaded.round.roundOrdinal === round.roundOrdinal) return loaded;
  const result = await context.services.actions.execute('reviews.comments.list', {
    ...round, states: ['open'], allPages: true,
  }, { signal: context.signal });
  return isPluginActionApprovalRequestCreated(result) ? undefined : { round, items: result.items };
}

/** Call when preparing a handover, using the Review already admitted for the displayed PR. */
export async function readTriageTaskHandoverFindingsOnPressV1(
  host: Pick<PluginUiHostApi, 'executeAction'>,
  input: Readonly<{
    earlier: InternalTaskEarlierResultV1 | undefined;
    pullRequestUrl: string | undefined;
    admittedReview: TriageAdmittedReviewV1 | undefined;
    signal?: AbortSignal;
  }>,
): Promise<TriageTaskHandoverReviewV1 | undefined> {
  const { earlier, pullRequestUrl, admittedReview, signal } = input;
  if (!earlier?.pullRequestUrl || earlier.pullRequestUrl !== pullRequestUrl || !admittedReview) return undefined;
  return readTriageTaskHandoverFindingsV1(admittedReview, undefined, {
    ...(signal === undefined ? {} : { signal }),
    services: { actions: { execute: (action, request, options) => host.executeAction(action, request, options) } },
  });
}

/** The caller supplies links it can open and the admitted Review round for the returned work. */
export function buildTriageTaskHandoverFactsV1(
  request: Pick<TriageTaskFieldsV1, 'title' | 'body'>,
  earlier: InternalTaskEarlierResultV1 | undefined,
  openableLinks: readonly InternalTaskDetailLinkV1[],
  review?: TriageTaskHandoverReviewV1,
  sessionTitle?: string,
) {
  const original = { title: request.title, body: request.body };
  if (earlier === undefined) return { request: original };
  const { by, version, addedAtSave, report, branch } = earlier;
  return { request: original, earlierResult: {
    by, version,
    ...(addedAtSave === undefined ? {} : { addedAtSave }),
    ...(report === undefined ? {} : { report }),
    ...(branch === undefined ? {} : { branch }),
    ...(sessionTitle ? { sessionTitle } : {}),
    links: openableLinks,
    ...(review === undefined ? {} : { openFindings: review.items.filter(comment =>
      comment.state === 'open' && comment.findingId !== undefined && comment.parentCommentId === undefined) }),
  } };
}
