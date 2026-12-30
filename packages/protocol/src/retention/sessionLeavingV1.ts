import { z } from '../zodRuntimePolicy.js';
import { V2SessionRecordSchema } from '../sessions/control/contract.js';
import { SESSION_PIN_LIMIT_EXCEEDED_ERROR_CODE_V1 } from '../sessions/organization/batch.js';
import { SessionOrganizationPinSchema } from '../sessions/organization/pins.js';
import { SESSION_MANAGED_TARGET_BUSY_CODE } from '../sessions/spawnSession.js';

export const SESSION_RETENTION_LEAVING_KEEP_PATH_V1 = '/v2/sessions/:sessionId/retention/keep';

/** Removes only what the Home stores of a conversation; the Session and its link to the Agent's own conversation stay. */
export const SESSION_RETENTION_COPY_DELETE_PATH_V1 = '/v2/sessions/:sessionId/retention/copy';

export const SessionLeavingCompactRowV1Schema = z.object({
  id: V2SessionRecordSchema.shape.id,
  leavesAt: z.int(),
  archivedAt: V2SessionRecordSchema.shape.archivedAt,
});

export const SessionLeavingKeepInputV1Schema = z.strictObject({ sessionId: V2SessionRecordSchema.shape.id });
export const SessionLeavingKeepResultV1Schema = z.strictObject({ pin: SessionOrganizationPinSchema });
export const SessionRetentionCopyDeleteInputV1Schema = z.strictObject({ sessionId: V2SessionRecordSchema.shape.id });
export const SessionRetentionCopyDeleteResultV1Schema = z.strictObject({ success: z.literal(true) });
export const SessionLeavingKeepPinRefusalV1Schema = z.strictObject({
  error: z.literal(SESSION_PIN_LIMIT_EXCEEDED_ERROR_CODE_V1),
  details: z.strictObject({ limit: z.int() }),
});
export const SessionLeavingKeepRefusalV1Schema = z.union([
  SessionLeavingKeepPinRefusalV1Schema,
  z.strictObject({ error: z.literal(SESSION_MANAGED_TARGET_BUSY_CODE) }),
]);
