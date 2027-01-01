import { createAnswerReadSchema } from '../../json/storedReadSchema.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

import { SessionOrganizationBatchFolderOpV1Schema, SessionOrganizationBatchSessionIdsV1Schema } from './sectionAssignmentV1.js';
export { readSessionOrganizationWorkflowFilingV1, SessionOrganizationBatchSessionIdsV1Schema, SessionSectionSetInputV1Schema } from './sectionAssignmentV1.js';
import {
  MutateSessionTagAssignmentsRequestSchema,
  SetSessionFolderAssignmentResponseSchema,
  SetSessionPinRequestSchema,
  SetSessionPinResponseSchema,
  SetSessionTagAssignmentsResponseSchema,
  SetWorkflowFolderAssignmentResponseV1Schema,
} from './mutations.js';
import {
  SESSION_ATTENTION_CHANGED,
  SetSessionAttentionStandingRequestSchema,
  SetSessionAttentionStandingResponseSchema,
} from './standings.js';

/** The one organization mutation route: every pin, standing, tag and folder edit names a list. */
export const SESSION_ORGANIZATION_BATCH_HTTP_PATH_V1 = '/v2/session-organization/batch';

/** Each op carries the existing single-entity request unchanged, so the domain rules stay in one owner. */
export const SessionOrganizationBatchOpV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('pin'), request: SetSessionPinRequestSchema }),
  z.strictObject({ kind: z.literal('attentionStanding'), request: SetSessionAttentionStandingRequestSchema }),
  z.strictObject({ kind: z.literal('tags'), request: MutateSessionTagAssignmentsRequestSchema }),
  SessionOrganizationBatchFolderOpV1Schema,
]));
export type SessionOrganizationBatchOpV1 = z.infer<typeof SessionOrganizationBatchOpV1Schema>;
export type SessionOrganizationBatchOpKindV1 = SessionOrganizationBatchOpV1['kind'];

export { SESSION_ORGANIZATION_BATCH_OP_ACTION_IDS_V1 } from './batchActionIdsV1.js';

export const SessionOrganizationBatchRequestV1Schema = lazyZodSchema(() => z.strictObject({
  sessionIds: SessionOrganizationBatchSessionIdsV1Schema,
  op: SessionOrganizationBatchOpV1Schema,
}));
export type SessionOrganizationBatchRequestV1 = z.infer<typeof SessionOrganizationBatchRequestV1Schema>;

/** A refused pin entry: the Account's pin limit is reached (the entry carries `limit`). */
export const SESSION_PIN_LIMIT_EXCEEDED_ERROR_CODE_V1 = 'session-pin-limit-exceeded';

export const SessionOrganizationBatchErrorCodeV1Schema = lazyZodSchema(() => z.enum([
  'session-not-found',
  'workflow-not-found',
  SESSION_PIN_LIMIT_EXCEEDED_ERROR_CODE_V1,
  SESSION_ATTENTION_CHANGED,
  'invalid-request',
]));
export type SessionOrganizationBatchErrorCodeV1 = z.infer<typeof SessionOrganizationBatchErrorCodeV1Schema>;

export const SessionOrganizationBatchEntityResultV1Schema = lazyZodSchema(() => z.union([
  SetSessionPinResponseSchema,
  SetSessionAttentionStandingResponseSchema,
  SetSessionTagAssignmentsResponseSchema,
  SetSessionFolderAssignmentResponseSchema,
  SetWorkflowFolderAssignmentResponseV1Schema,
]));

/** Results keep request order; a refused entity never fails its siblings. */
export const SessionOrganizationBatchResponseV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  results: z.array(z.discriminatedUnion('ok', [
    z.strictObject({ sessionId: z.string(), ok: z.literal(true), result: SessionOrganizationBatchEntityResultV1Schema }),
    z.strictObject({
      sessionId: z.string(),
      ok: z.literal(false),
      error: SessionOrganizationBatchErrorCodeV1Schema,
      limit: z.optional(z.int()),
    }),
  ])),
})));
export type SessionOrganizationBatchResponseV1 = z.infer<typeof SessionOrganizationBatchResponseV1Schema>;

export type SessionOrganizationBatchResultV1 = SessionOrganizationBatchResponseV1['results'][number];

/** The acknowledged response, only when it answers exactly the requested Sessions in request order. */
export function readSessionOrganizationBatchResponseV1(
  sessionIds: readonly string[],
  value: unknown,
): SessionOrganizationBatchResponseV1 | null {
  const parsed = SessionOrganizationBatchResponseV1Schema.safeParse(value);
  if (!parsed.success || parsed.data.results.length !== sessionIds.length) return null;
  return parsed.data.results.every((entry, index) => entry.sessionId === sessionIds[index]) ? parsed.data : null;
}
