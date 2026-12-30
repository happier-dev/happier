import { z } from '../../zodRuntimePolicy.js';

import { lazyZodSchema } from '../../lazyZodSchema.js';
import { createStoredReadSchema } from '../../json/storedReadSchema.js';
import { SESSION_CAPABILITY_NOTICE_LOCAL_ID_PREFIX } from './sessionCapabilityNoticeV1.js';
import { readSessionMessageInvocationV1 } from './sessionMessageInvocationV1.js';

/**
 * What a person did with a Session's helpers, as one line in the lead's own chat. It rides on the ordinary
 * `message` event: a reader without it shows the plain sentence, and no agent is told or started by it.
 */
export const SESSION_WORK_EVENT_SIDECAR_KEY = 'sessionWorkEventV1';
/** Starts the row's own id, so a Home that cannot open the row still knows what it is. */
export const SESSION_WORK_EVENT_LOCAL_ID_PREFIX = 'session-work-event:';
export const SESSION_NOTICE_LOCAL_ID_PREFIX = 'session-notice:';

export function getGeneratedSessionEventNoticePrefix(event: Readonly<{ type: string }>): string {
  if (event.type === 'worker-report' || event.type === 'worker-update' || event.type === 'ready') return '';
  return readSessionMessageInvocationV1(event) === null ? SESSION_NOTICE_LOCAL_ID_PREFIX : '';
}

export function isPublicLinkOmittedSessionEventLocalId(localId: string | null): boolean {
  return localId !== null && (localId.startsWith(SESSION_NOTICE_LOCAL_ID_PREFIX)
    || localId.startsWith(SESSION_WORK_EVENT_LOCAL_ID_PREFIX)
    || localId.startsWith(SESSION_CAPABILITY_NOTICE_LOCAL_ID_PREFIX));
}

export const SessionWorkEventV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  kind: z.enum(['stopped_all', 'went_on_all', 'stopped', 'went_on', 'paused', 'allowed', 'wrote', 'answered', 'dismissed', 'saved_as_tasks']),
  /** Who pressed. */
  accountId: z.string().check(z.minLength(1)),
  /** The helpers it was about, named as they were then. For `went_on_all`: those that did not go on. */
  helpers: z.array(z.strictObject({
    name: z.string().check(z.minLength(1)),
    sessionId: z.optional(z.string().check(z.minLength(1))),
  })),
  /**
   * The helper's question an `answered` line is about. The answer's words stay in the helper's Session, so only
   * whoever may read that one sees them.
   */
  requestId: z.optional(z.string().check(z.minLength(1))),
}));
export type SessionWorkEventV1 = z.infer<typeof SessionWorkEventV1Schema>;

/** A malformed or future record leaves the ordinary message text readable. */
export function readSessionWorkEventV1(event: unknown): SessionWorkEventV1 | null {
  if (!event || typeof event !== 'object' || Array.isArray(event)) return null;
  const record = event as Record<string, unknown>;
  if (record.type !== 'message') return null;
  const parsed = createStoredReadSchema(SessionWorkEventV1Schema).safeParse(record[SESSION_WORK_EVENT_SIDECAR_KEY]);
  return parsed.success ? parsed.data : null;
}
