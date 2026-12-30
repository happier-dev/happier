import type { FeaturesResponse } from '@happier-dev/protocol/features/payload/featuresResponseSchema';

/** An exact checkout's Source may be written only when this Home declares support. */
export function readPublishableSessionProjectSourceId(
  sourceId: string | undefined,
  features: Pick<FeaturesResponse, 'capabilities'> | null | undefined,
): string | undefined {
  return features?.capabilities.session?.projectSourceId === true ? sourceId : undefined;
}
