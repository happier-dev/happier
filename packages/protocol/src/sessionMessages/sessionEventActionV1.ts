import { z } from 'zod';
import { lazySchema } from '../lazySchema.js';

/**
 * The link a user follows to resolve a failure, such as Google's account verification page.
 * A runtime issue's `usageLimit.action` and a session notice's {@link SESSION_EVENT_ACTION_SIDECAR_KEY}
 * sidecar share this shape, so one reader and one control render both.
 */
export const SessionOpenUrlActionV1Schema = lazySchema(() => z.object({
  kind: z.literal('open_url'),
  /** A known label from {@link SESSION_OPEN_URL_ACTION_LABEL_KEYS}; readers fall back to a generic label. */
  labelKey: z.string().trim().min(1).optional(),
  url: z.string().url(),
}).strict());
export type SessionOpenUrlActionV1 = z.infer<typeof SessionOpenUrlActionV1Schema>;

export const SESSION_OPEN_URL_ACTION_LABEL_KEYS = {
  verifyAccount: 'verify_account',
} as const;

/**
 * Continue the conversation in a fresh native session seeded with this Session's history, through
 * the existing Replay continuation. A runtime offers it when the Agent's own conversation is gone,
 * so its native session cannot be resumed but Happier still holds the transcript.
 */
export const SessionContinueWithHistoryActionV1Schema = lazySchema(() => z.object({
  kind: z.literal('continue_with_history'),
}).strict());
export type SessionContinueWithHistoryActionV1 = z.infer<typeof SessionContinueWithHistoryActionV1Schema>;

/**
 * Every action a session notice can carry. A reader that does not know a kind treats the notice as
 * plain prose, so a new kind is added here and never changes an existing one.
 */
export const SessionEventActionV1Schema = lazySchema(() => z.discriminatedUnion('kind', [
  SessionOpenUrlActionV1Schema,
  SessionContinueWithHistoryActionV1Schema,
]));
export type SessionEventActionV1 = z.infer<typeof SessionEventActionV1Schema>;

/**
 * Sidecar key on the passthrough `type:'message'` agent-event arm. A reader that does not know it
 * renders the prose, so a writer keeps the URL in the prose as well.
 */
export const SESSION_EVENT_ACTION_SIDECAR_KEY = 'actionV1';

/** The notice's action, or `null` when it carries none, an unknown kind or an unusable link. Only http(s) links open. */
export function readSessionEventActionV1(event: unknown): SessionEventActionV1 | null {
  if (!event || typeof event !== 'object') return null;
  const parsed = SessionEventActionV1Schema.safeParse((event as Record<string, unknown>)[SESSION_EVENT_ACTION_SIDECAR_KEY]);
  if (!parsed.success) return null;
  if (parsed.data.kind === 'open_url' && !/^https?:\/\//iu.test(parsed.data.url)) return null;
  return parsed.data;
}
