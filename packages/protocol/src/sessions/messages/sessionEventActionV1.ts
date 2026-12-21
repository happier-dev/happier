import { z } from '../../zodRuntimePolicy.js';

import { lazyZodSchema } from '../../lazyZodSchema.js';

/**
 * The link a person follows to resolve a failure, such as Google's account verification page.
 * A runtime issue's `usageLimit.action` and a session notice's {@link SESSION_EVENT_ACTION_SIDECAR_KEY}
 * sidecar share this shape, so one reader and one control render both.
 */
export const SessionOpenUrlActionV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('open_url'),
  /** A known label from {@link SESSION_OPEN_URL_ACTION_LABEL_KEYS}; readers fall back to a generic label. */
  labelKey: z.optional(z.string().check(z.trim(), z.minLength(1))),
  url: z.string().check(z.url()),
}));
export type SessionOpenUrlActionV1 = z.infer<typeof SessionOpenUrlActionV1Schema>;

export const SESSION_OPEN_URL_ACTION_LABEL_KEYS = {
  verifyAccount: 'verify_account',
  cursorBilling: 'cursor_billing',
} as const;

/**
 * Sidecar key on the passthrough `type:'message'` agent-event arm. A reader that does not know it
 * renders the prose, so a writer keeps the URL in the prose as well.
 */
export const SESSION_EVENT_ACTION_SIDECAR_KEY = 'actionV1';

/** The notice's link, or `null` when it carries none or an unusable one. Only http(s) links open. */
export function readSessionEventOpenUrlActionV1(event: unknown): SessionOpenUrlActionV1 | null {
  if (!event || typeof event !== 'object' || Array.isArray(event)) return null;
  const parsed = SessionOpenUrlActionV1Schema.safeParse((event as Record<string, unknown>)[SESSION_EVENT_ACTION_SIDECAR_KEY]);
  if (!parsed.success) return null;
  return /^https?:\/\//iu.test(parsed.data.url) ? parsed.data : null;
}
