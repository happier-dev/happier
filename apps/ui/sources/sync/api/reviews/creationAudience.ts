import {
  REVIEW_CREATION_AUDIENCE_PATH_V1,
  ReviewCreationAudienceErrorV1Schema,
  ReviewCreationAudienceV1Schema,
  type ReviewCreationAudienceV1,
} from '@happier-dev/protocol/reviews/reviewCreationAudienceV1';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { captureActionAccountTransport } from '@/sync/ops/actions/actionAccountContext';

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
  const transport = await captureActionAccountTransport(scope, signal);
  try {
    const response = await transport.request(REVIEW_CREATION_AUDIENCE_PATH_V1, {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectSourceId }),
    });
    if (!response.ok) {
      const refusal = ReviewCreationAudienceErrorV1Schema.safeParse(await response.json().catch(() => null));
      return refusal.success ? { kind: 'refused', code: refusal.data.error } : { kind: 'unavailable' };
    }
    const parsed = ReviewCreationAudienceV1Schema.safeParse(
      await response.json(),
    );
    return parsed.success
      ? { kind: 'completed', value: parsed.data }
      : { kind: 'unavailable' };
  } finally {
    transport.dispose();
  }
}
