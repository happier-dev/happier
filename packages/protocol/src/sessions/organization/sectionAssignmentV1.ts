import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { SESSION_ORGANIZATION_MAX_ID_LENGTH } from './constants.js';
import { SetSessionFolderAssignmentRequestSchema } from './folderAssignmentInputV1.js';
import type { SessionOrganizationBatchRequestV1 } from './batch.js';

/**
 * `sessionIds` are Workflow ids for a `folder` op with `entityKind: 'workflow'`.
 * The application HTTP body limit owns request size (as for `POST /v2/sessions/read-batch`);
 * the Home commits in measured chunks, so there is no competing id cap here.
 */
export const SessionOrganizationBatchSessionIdsV1Schema = lazyZodSchema(() => z.array(
  z.string().check(z.trim(), z.minLength(1), z.maxLength(SESSION_ORGANIZATION_MAX_ID_LENGTH)),
).check(z.minLength(1), z.refine(ids => new Set(ids).size === ids.length, { message: 'Session ids must be unique' })));

const sectionAssignmentId = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1)));
export const SessionSectionSetInputV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ sessionIds: SessionOrganizationBatchSessionIdsV1Schema, folderId: z.nullable(sectionAssignmentId) }),
  z.strictObject({ entityKind: z.literal('workflow'), entityId: sectionAssignmentId, folderId: z.nullable(sectionAssignmentId) }),
]));

export const SessionOrganizationBatchFolderOpV1Schema = lazyZodSchema(() => z.strictObject({ kind: z.literal('folder'), request: SetSessionFolderAssignmentRequestSchema }));

const WorkflowFilingRequestV1Schema = lazyZodSchema(() => z.strictObject({
  sessionIds: SessionOrganizationBatchSessionIdsV1Schema,
  op: SessionOrganizationBatchFolderOpV1Schema,
}));

/** Recover the real operand of the legacy batch DTO, whose list field is named `sessionIds`. */
export function readSessionOrganizationWorkflowFilingV1(body: unknown): SessionOrganizationBatchRequestV1 | null {
  const parsed = WorkflowFilingRequestV1Schema.safeParse(body);
  return parsed.success && parsed.data.op.request.entityKind === 'workflow'
    ? parsed.data : null;
}
