import { z } from '../../zodRuntimePolicy.js';

import { lazyZodSchema } from '../../lazyZodSchema.js';
import { createStoredReadSchema } from '../../json/storedReadSchema.js';

export const SESSION_CAPABILITY_NOTICE_SIDECAR_KEY = 'capabilityNoticeV1';
export const SESSION_CAPABILITY_NOTICE_LOCAL_ID_PREFIX = 'capability-notice:';
/** The Session runs on somebody else's computer, which can't start this item for its person yet. */
export const SESSION_ON_OTHERS_MACHINE_NOTICE_CODE_V1 = 'session_on_others_machine';

const sessionCapabilityKinds = ['mcp_server', 'skill', 'prompt_library', 'git_identity', 'project_setup'] as const;

export const RunStartContentOmissionsV1Schema = lazyZodSchema(() =>
  z.array(z.enum(sessionCapabilityKinds)).check(z.minLength(1)));
export type RunStartContentOmissionsV1 = z.infer<typeof RunStartContentOmissionsV1Schema>;

/** An unsealed plain guest start carries none of this launch content. */
export const UNSEALED_PLAIN_GUEST_START_OMISSIONS_V1: RunStartContentOmissionsV1 = ['project_setup', 'skill'];

export const SessionCapabilityNoticeV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  items: z.array(z.strictObject({
    kind: z.enum(sessionCapabilityKinds),
    name: z.string().check(z.minLength(1)),
    itemId: z.optional(z.string().check(z.minLength(1))),
    code: z.string().check(z.minLength(1)),
    detail: z.optional(z.string().check(z.minLength(1))),
    requestId: z.optional(z.uuid()),
  })),
}));
export type SessionCapabilityNoticeV1 = z.infer<typeof SessionCapabilityNoticeV1Schema>;

/** A malformed or future notice leaves the ordinary message text readable. */
export function readSessionCapabilityNoticeV1(event: unknown): SessionCapabilityNoticeV1 | null {
  if (!event || typeof event !== 'object' || Array.isArray(event)) return null;
  const record = event as Record<string, unknown>;
  if (record.type !== 'message') return null;
  const parsed = createStoredReadSchema(SessionCapabilityNoticeV1Schema)
    .safeParse(record[SESSION_CAPABILITY_NOTICE_SIDECAR_KEY]);
  return parsed.success ? parsed.data : null;
}
