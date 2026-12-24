import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

/**
 * A person's Resume without a message, for a Session that runs on someone else's computer. It waits at the Home like a
 * message and starts the Session the same way, then ends: it's never part of the conversation. What it is stands only
 * inside the Session's sealed content. It names nothing, because the Session continues as it was started.
 */
export const SessionOpenRequestV1Schema = lazyZodSchema(() => z.strictObject({
  role: z.literal('session'),
  content: z.strictObject({ type: z.literal('open_request'), v: z.literal(1) }),
}));
export type SessionOpenRequestV1 = z.infer<typeof SessionOpenRequestV1Schema>;

export const SESSION_OPEN_REQUEST_V1: SessionOpenRequestV1 = { role: 'session', content: { type: 'open_request', v: 1 } };

export function isSessionOpenRequestV1(value: unknown): value is SessionOpenRequestV1 {
  return SessionOpenRequestV1Schema.safeParse(value).success;
}
