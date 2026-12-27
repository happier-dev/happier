import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import type { FollowEventV1 } from '../follow/sessionFollowPolicyV1.js';

/**
 * The bounded material event kinds one Account can be considered for. The
 * semantic classifier that produces them runs over authorized canonical facts;
 * this owner only decides recipient candidacy (L09B-R6/R7). Device policy,
 * quiet hours, previews, sound and channel remain the existing delivery owner's.
 */
export const SessionPersonalEventKindV1Schema = lazyZodSchema(() => z.enum([
  'assigned',
  'directly_shared',
  'discussion_mention',
  'ready',
  'failed',
  'cancelled',
  'permission_required',
  'user_action_required',
  'human_message',
  'message',
  'source_unavailable',
]));
export type SessionPersonalEventKindV1 = z.infer<typeof SessionPersonalEventKindV1Schema>;

/** Thin adapter from committed personal facts, never a second event-selection table. */
export function resolveSessionPersonalFollowEventV1(event: SessionPersonalEventKindV1): FollowEventV1 | null {
  switch (event) {
    case 'ready': return { kind: 'finished' };
    case 'failed': case 'cancelled': return { kind: 'failed_or_stopped' };
    case 'permission_required': return { kind: 'needs_you', type: 'approval' };
    case 'user_action_required': return { kind: 'needs_you', type: 'decision' };
    case 'human_message': return { kind: 'person_wrote' };
    case 'message': return { kind: 'message' };
    // Relationship changes, mentions and access-repair notices have their own
    // committed targeted producers; they are not fabricated Follow occurrences.
    default: return null;
  }
}
