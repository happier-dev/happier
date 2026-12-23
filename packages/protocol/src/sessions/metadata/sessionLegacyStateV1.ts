import { z } from '../../zodRuntimePolicy.js';

import { SESSION_LIST_PAGE_MAX_LIMIT } from '../listing/query.js';
import { SessionUsageLimitWaitStateV1Schema } from '../state/valueSchemas/usageLimitRecovery.js';

export const SESSION_LEGACY_STATE_PATH_V1 = '/v1/session-legacy-state';

const sessionId = z.string().check(z.minLength(1));

export const SessionLegacyStatePageV1Schema = z.strictObject({
    sessionIds: z.array(sessionId).check(z.maxLength(SESSION_LIST_PAGE_MAX_LIMIT)),
    nextCursor: z.nullable(sessionId),
});

export const SessionLegacyStateBackfillV1Schema = z.strictObject({
    observedMetadataVersion: z.number().check(z.int(), z.nonnegative()),
    managerChanged: z.optional(z.literal(true)),
    usageLimitWait: z.optional(SessionUsageLimitWaitStateV1Schema),
});

export type SessionLegacyStateBackfillV1 = z.infer<typeof SessionLegacyStateBackfillV1Schema>;
