import type { AgentAcpRuntimeDefinition } from '@happier-dev/plugin-sdk/agents/runtime';

type SessionUpdateProjection = ReturnType<NonNullable<AgentAcpRuntimeDefinition['sessionUpdates']>['project']>;

function readRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

/**
 * agy's auto-review verdict for a tool call: `_meta.antigravity.autoReview` on the pending
 * `tool_call_update` (agy 1.5.25, accept-edits), `{ decision, mode, trigger?: { type } }`. Decisions
 * seen are `approved` (run without asking) and `escalated` (asked the user); the only trigger seen is
 * `default_fallback` (no auto-review rule matched). Anything else projects nothing.
 */
export function projectAntigravityAutoReview(update: unknown): SessionUpdateProjection {
  const review = readRecord(readRecord(readRecord(readRecord(update)?._meta)?.antigravity)?.autoReview);
  if (!review || (review.decision !== 'approved' && review.decision !== 'escalated')) return null;
  const trigger = readRecord(review.trigger)?.type;
  return {
    toolMetadata: {
      autoReview: {
        decision: review.decision,
        ...(typeof review.mode === 'string' && review.mode ? { mode: review.mode } : {}),
        ...(typeof trigger === 'string' && trigger ? { trigger } : {}),
      },
    },
  };
}
