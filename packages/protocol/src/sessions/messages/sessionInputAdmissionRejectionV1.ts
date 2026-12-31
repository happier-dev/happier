import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import type { SessionAccessErrorCodeV1 } from '../access/sessionAccessOperationsV1.js';

export const SESSION_INPUT_STEER_ACCESS_REQUIRED_MESSAGE =
  'You can’t send messages here. Ask the session owner for Can steer.';

export const SESSION_INPUT_TARGET_UNAVAILABLE_MESSAGE =
  'Your message was not sent. Its session could not be started: the computer it runs on can’t be reached, or you no longer have access to it.';

// A refinement of attachment_unavailable in the existing runtime issue cause.
export const MODEL_IMAGE_INPUT_UNSUPPORTED_CODE = 'model_image_input_unsupported';

export const SESSION_MODEL_TRANSITION_APPLY_FAILED_CODE = 'session_model_transition_apply_failed';
export const SESSION_INPUT_PERMISSION_CEILING_REJECTED_CODE = 'session_input_permission_ceiling_rejected';

const PRE_DISPATCH_INPUT_REJECTION_CODES = [
  'model_not_granted',
  'permission_mode_not_granted',
  SESSION_INPUT_PERMISSION_CEILING_REJECTED_CODE,
  SESSION_MODEL_TRANSITION_APPLY_FAILED_CODE,
  'attachment_unavailable',
  'session_input_target_unavailable',
  'team_credential_binding_not_current',
  'session_team_credential_binding_rejected',
] as const;
export type PreDispatchInputRejectionCodeV1 = (typeof PRE_DISPATCH_INPUT_REJECTION_CODES)[number];

export function isPreDispatchInputRejectionCodeV1(code: unknown): code is PreDispatchInputRejectionCodeV1 {
  return PRE_DISPATCH_INPUT_REJECTION_CODES.some(candidate => candidate === code);
}

/**
 * Dependency-light owner for rejection codes shared by Session input and
 * Session creation settlement. Keeping this leaf outside the full admission
 * graph prevents Action-spec imports from forming an initialization cycle.
 */
export const SESSION_INPUT_ADMISSION_REJECTION_CODES_V1 = [
  'session_input_invalid',
  ...PRE_DISPATCH_INPUT_REJECTION_CODES,
  'session_input_archived',
  'session_input_unauthorized',
  'session_access_forbidden' satisfies SessionAccessErrorCodeV1,
  'session_input_machine_binding_unavailable',
  'session_input_muted',
  'session_input_recovery_stale',
  'session_input_storage_unavailable',
  'session_input_target_update_required',
  'session_input_cancelled',
  'session_input_untrusted_assertion',
  'session_input_idempotency_conflict',
  'session_input_workflow_return_not_accepted',
  'session_input_run_handover_not_accepted',
  'session_input_source_authority_mismatch',
  'session_input_encryption_mode_mismatch',
] as const;

export const SessionInputAdmissionRejectionCodeV1Schema = lazyZodSchema(() => z.enum(
  SESSION_INPUT_ADMISSION_REJECTION_CODES_V1,
));
export type SessionInputAdmissionRejectionCodeV1 = z.infer<
  typeof SessionInputAdmissionRejectionCodeV1Schema
>;
