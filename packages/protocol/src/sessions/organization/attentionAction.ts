export { SESSION_ATTENTION_SET_ACTION_ID } from './attentionActionIdsV1.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

import { SessionOrganizationBatchResponseV1Schema, SessionOrganizationBatchSessionIdsV1Schema } from './batch.js';
import {
  SetSessionAttentionStandingRequestSchema,
  type SetSessionAttentionStandingRequest,
} from './standings.js';

/**
 * The batch op's single-entity request plus the Sessions it names. Exactly one of `standing` /
 * `remindAt` is required; the executor refuses anything else before the port runs, matching the
 * route's own refinement.
 */
export const SessionAttentionSetInputV1Schema = lazyZodSchema(() => z.strictObject({
  ...SetSessionAttentionStandingRequestSchema.shape,
  sessionIds: SessionOrganizationBatchSessionIdsV1Schema,
}));
export type SessionAttentionSetInputV1 = z.infer<typeof SessionAttentionSetInputV1Schema>;

export const SessionAttentionSetResultV1Schema = SessionOrganizationBatchResponseV1Schema;
export type SessionAttentionSetResultV1 = z.infer<typeof SessionAttentionSetResultV1Schema>;

/** The batch op request for one parsed Action input, or null when it does not change exactly one field. */
export function resolveSessionAttentionStandingRequest(
  input: SessionAttentionSetInputV1,
): SetSessionAttentionStandingRequest | null {
  const { sessionIds: _sessionIds, ...body } = input;
  const request = SetSessionAttentionStandingRequestSchema.safeParse(body);
  return request.success ? request.data : null;
}
