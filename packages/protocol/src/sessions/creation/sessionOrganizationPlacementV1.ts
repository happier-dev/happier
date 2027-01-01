import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { SESSION_ORGANIZATION_MAX_ASSIGNMENTS_PER_MUTATION } from '../organization/constants.js';
import { SessionCreationOpaqueIdV1Schema } from './sessionExecutionTargetV1.js';

/**
 * Creation-time Account organization intent. Existing Session organization
 * edits are a separate domain and must not be inferred from this snapshot.
 */
const uniquePlacementTagIds = z.superRefine<{ tagIds: string[] }>((value, context) => {
  const seen = new Set<string>();
  for (const [index, tagId] of value.tagIds.entries()) {
    if (seen.has(tagId)) {
      context.addIssue({
        code: "custom",
        path: ['tagIds', index],
        message: 'Organization placement tag ids must be unique.',
      });
    }
    seen.add(tagId);
  }
});
export const SessionOrganizationPlacementV1Schema = lazyZodSchema(() => z.strictObject({
  folderId: z.nullable(SessionCreationOpaqueIdV1Schema),
  tagIds: z.array(SessionCreationOpaqueIdV1Schema).check(z.maxLength(SESSION_ORGANIZATION_MAX_ASSIGNMENTS_PER_MUTATION)),
}).check(uniquePlacementTagIds));
export type SessionOrganizationPlacementV1 = z.infer<typeof SessionOrganizationPlacementV1Schema>;

/** Public Action vocabulary; birth, correspondence and daemon DTOs retain folderId. */
export const SessionSectionPlacementV1Schema = lazyZodSchema(() => z.strictObject({
  sectionId: SessionOrganizationPlacementV1Schema.shape.folderId,
  tagIds: SessionOrganizationPlacementV1Schema.shape.tagIds,
}).check(uniquePlacementTagIds));
