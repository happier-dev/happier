import { lazyZodSchema } from '../lazyZodSchema.js';
import { WorkerDeliverableReferenceV1Schema, type WorkerDeliverableReferenceV1 } from '../sessions/relations/workerUpdateV1.js';
import { z } from '../zodRuntimePolicy.js';
import { RETURNED_ITEM_ARTIFACT_KIND_V1 } from './artifactKindV1.js';

export { RETURNED_ITEM_ARTIFACT_KIND_V1 };

export type ReturnedItemReferenceV1 = Extract<WorkerDeliverableReferenceV1, { kind: 'source_item' | 'pull_request' }>;

const isReturnedItemKind = (kind: unknown) => kind === 'source_item' || kind === 'pull_request';

export function isReturnedItemReferenceV1(item: WorkerDeliverableReferenceV1): item is ReturnedItemReferenceV1 {
  return isReturnedItemKind(item.kind);
}

export const ReturnedItemArtifactHeaderV1Schema = lazyZodSchema(() => z.object({
  kind: z.literal(RETURNED_ITEM_ARTIFACT_KIND_V1),
  title: z.string().check(z.minLength(1)),
  item: z.pipe(WorkerDeliverableReferenceV1Schema, z.custom<ReturnedItemReferenceV1, WorkerDeliverableReferenceV1>(
    item => item !== null && typeof item === 'object' && 'kind' in item
      && isReturnedItemKind(item.kind),
  )),
}));

export function readReturnedItemArtifactV1(header: unknown): ReturnedItemReferenceV1 | null {
  const parsed = ReturnedItemArtifactHeaderV1Schema.safeParse(header);
  return parsed.success ? parsed.data.item : null;
}
