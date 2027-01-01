import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';

const text = lazyZodSchema(() => z.string().check(z.minLength(1)));

export const SessionStartToolServersRequestV1Schema = lazyZodSchema(() => z.strictObject({ sessionId: text }));

/**
 * The tool servers a Session on another person's computer got from its own start, by name.
 * `code` says why one can't start there, in the words of the Session's capability notice.
 */
export const SessionStartToolServersResponseV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ ok: z.literal(true), servers: z.array(z.strictObject({ id: text, name: text, code: z.optional(text) })) }),
  z.strictObject({ ok: z.literal(false), errorCode: z.enum(['session_start_tool_servers_unavailable', 'mcp_catalog_unavailable']) }),
]));
export type SessionStartToolServersResponseV1 = z.infer<typeof SessionStartToolServersResponseV1Schema>;
