import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

import type { PendingProviderAction } from '../pending/pendingProviderAction.js';
import type { PendingRequestedActionV1 } from '../pending/pendingRequestedActionV1.js';

// Settlement-only request. The stored blocking reason remains runtime_config_blocked.
export const BLOCK_UNDISPATCHED_PENDING_RUNTIME_CONFIG = 'block_undispatched_pending_runtime_config';
export const DIRECT_SIGN_IN_RESTART_FAILURE_PHASE = 'session_runner.direct_sign_in_restart';

export const TEAM_ACCESS_REMOVED = 'team_access_removed';
export const PROVIDER_REJECTED_BEFORE_ACCEPTANCE = 'provider_rejected_before_acceptance';
/** An Agent's cause for that rejection when the person stopped the turn before it read the message. */
export const INPUT_STOPPED_BEFORE_READ = 'input_stopped_before_read';
/** The person stopped the turn, and the Agent could not confirm whether it read the input. */
export const INPUT_STOPPED_DELIVERY_UNCERTAIN = 'input_stopped_delivery_uncertain';
/** The turn a message was meant to join takes it no more. Nothing reached the Agent, so the message waits for its own turn. */
export const STEER_REQUIRES_OWN_TURN = 'native_steer_requires_turn_admission';

export const PENDING_DELIVERY_BLOCKED_REASONS = [
  'terminal_composer_draft',
  // Legacy/read-only: older rows may contain this, but current runtimes must keep capture-style
  // uncertainty transient and must not write it as a durable pending-delivery block.
  'capture_style_unavailable',
  'delivery_outcome_uncertain',
  'provider_unavailable_before_acceptance',
  'autonomous_check_in',
  'session_input_target_unavailable',
  // Queued by 0.2 without a receipt by someone other than the Session's owner: only that person can send it again.
  'author_must_resend',
  'ambiguous_terminal_delivery',
  'terminal_host_unreachable',
  'runtime_disposed_before_delivery',
  // Current host proof; historical runtime_disposed_before_delivery rows do not
  // establish that the input never crossed the native dispatch boundary.
  'host_retired_before_dispatch',
  'runtime_config_blocked',
  'invalid_prompt_text',
  'manual_user_handled',
  'attempt_expired_before_write',
  PROVIDER_REJECTED_BEFORE_ACCEPTANCE,
  TEAM_ACCESS_REMOVED,
  'steering_unavailable',
  // Settlement-only signal. Current servers atomically requeue the same conditional-steer row;
  // this value is never persisted as a durable blocked reason.
  'conditional_steer_unavailable',
  'unsupported_action',
  'payload_too_large',
  'unknown',
] as const;

/** The refusal remains recoverable, but it no longer holds a place in the delivery queue. */
export function isPendingTerminalTeamRefusal(state: string | null | undefined, reason: string | null | undefined): boolean {
  return state === 'blocked' && reason === TEAM_ACCESS_REMOVED;
}

/** Stopped inputs stay available for the person's next choice without fencing later input. */
export function isStoppedPendingInput(
  state: string | null | undefined,
  reason: string | null | undefined,
  issueCode: unknown,
): boolean {
  return state === 'blocked' && (
    (reason === PROVIDER_REJECTED_BEFORE_ACCEPTANCE && issueCode === INPUT_STOPPED_BEFORE_READ)
    || (reason === 'delivery_outcome_uncertain' && issueCode === INPUT_STOPPED_DELIVERY_UNCERTAIN)
  );
}

export const PendingDeliveryBlockedReasonSchema = lazyZodSchema(() => z.enum(PENDING_DELIVERY_BLOCKED_REASONS));

export type PendingDeliveryBlockedReason = z.infer<typeof PendingDeliveryBlockedReasonSchema>;

export function isPendingDeliveryBlockedReason(value: unknown): value is PendingDeliveryBlockedReason {
  return PendingDeliveryBlockedReasonSchema.safeParse(value).success;
}

export function normalizePendingDeliveryBlockedReason(value: unknown): PendingDeliveryBlockedReason | null {
  const parsed = PendingDeliveryBlockedReasonSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function isConditionalPendingSteerClaim(params: Readonly<{
  requestedAction: PendingRequestedActionV1 | null | undefined;
  providerAction: PendingProviderAction | null | undefined;
}>): boolean {
  return params.providerAction === 'steer' && (
    params.requestedAction?.kind === 'steer_if_active' || params.requestedAction?.kind === 'enqueue'
  );
}
