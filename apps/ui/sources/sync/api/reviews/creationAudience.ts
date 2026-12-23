import {
  ReviewCreationAudienceErrorV1Schema,
  ReviewCreationAudienceV1Schema,
  type ReviewCreationAudienceV1,
} from '@happier-dev/protocol/reviews/reviewCreationAudienceV1';
import { REVIEW_CREATION_AUDIENCE_PREVIEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { scopedHomeActionExecutor } from '@/sync/ops/actions/scopedHomeActionExecutor';

export type ReviewCreationAudienceReadResult =
  | Readonly<{ kind: 'completed'; value: ReviewCreationAudienceV1 }>
  /** The audience owner's typed refusal, carried as it answered. */
  | Readonly<{ kind: 'refused'; code: ReviewCreationAudienceRefusal }>
  | Readonly<{ kind: 'unavailable' }>;

export type ReviewCreationAudienceRefusal = ReturnType<typeof ReviewCreationAudienceErrorV1Schema.parse>['error'];

/** The composer's advisory Team audience preview; the Review writer admits the audience again at Start. */
export async function readReviewCreationAudience(
  scope: ServerAccountScope,
  projectSourceId: string,
  signal: AbortSignal,
): Promise<ReviewCreationAudienceReadResult> {
  const actionId = REVIEW_CREATION_AUDIENCE_PREVIEW_ACTION_ID_V1;
  const execute = scopedHomeActionExecutor(scope, {
    hostActionApprovalLifetime: { actionId, signal, surface: 'ui' },
  });
  const result = await execute(actionId, { projectSourceId }, {
    surface: 'ui', authority: 'present_user', serverId: scope.serverId, signal,
  });
  if (!result.ok) {
    const refusal = ReviewCreationAudienceErrorV1Schema.safeParse({ error: result.errorCode });
    return refusal.success ? { kind: 'refused', code: refusal.data.error } : { kind: 'unavailable' };
  }
  const preview = ReviewCreationAudienceV1Schema.safeParse(result.result);
  return preview.success ? { kind: 'completed', value: preview.data } : { kind: 'unavailable' };
}
