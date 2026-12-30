import { WORKFLOW_PRESET_MANAGED_BY_OTHER_MEMBER } from '../../workflows/workflowOperationErrorCodeV1.js';
import { lazyDefinition } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

export const MANAGED_RENTAL_OWNER_WAKE_REQUIRED = 'managed_rental_owner_wake_required';
export const MANAGED_POWER_REQUIRED = 'managed_power_required';
/** A Session input may be kept by Pending while admitted managed lifecycle work owns the computer. */
export const MANAGED_LIFECYCLE_PENDING = 'managed_lifecycle_pending';
/** Why `credential_unavailable`: the launch names no account for the provider that creates the computer. */
export const CLOUD_ACCOUNT_NOT_CONNECTED = 'cloud_account_not_connected';
export const HOSTED_LAUNCH_REQUIRES_PLAIN_PRESET = 'hosted_launch_requires_plain_preset';
export const POOL_KEEP_READY_MET = 'pool_keep_ready_met';
export const CONCURRENT_COMPUTER_LIMIT_REACHED = 'concurrent_computer_limit_reached';
export const BROKER_SSH_CUSTODY_UNVERIFIED = 'broker_ssh_custody_unverified';

export function readHostedPresetLaunchRefusalV1(mode: 'plain' | 'e2ee' | null) {
  return mode === 'e2ee' ? HOSTED_LAUNCH_REQUIRES_PLAIN_PRESET : null;
}

export const ManagedRefusalCodeV1Schema = lazyDefinition(() => z.enum([
  // The computer that would make a Restricted one isn't signed for by the Account's current keys.
  'controller_pairing_required',
  'invalid_request', 'permission_denied', 'team_seat_required', 'account_mode_mismatch', MANAGED_POWER_REQUIRED, 'admission_unavailable', 'acquisition_disabled',
  'home_compute_policy_excluded', 'team_compute_policy_excluded',
  'broker_operation_unavailable',
  'broker_rental_entry_changed',
  BROKER_SSH_CUSTODY_UNVERIFIED,
  'controller_unavailable', 'controller_retired', 'automation_rearm_required', 'automation_resource_consent_required',
  'no_trusted_machine_online', 'full_access_required', 'credential_unavailable', 'provider_unavailable',
  'request_conflict', 'intent_changed', 'managed_not_found', 'enrollment_retired', 'resource_mismatch',
  // Only the Home could make this computer, and the preset's owner hasn't allowed cloud runs.
  'cloud_runs_required',
  'preset_not_found', 'preset_archived', 'preset_limit_reached', POOL_KEEP_READY_MET, 'pool_no_available_machine', HOSTED_LAUNCH_REQUIRES_PLAIN_PRESET,
  'enrollment_identity_review_required', 'enrollment_attendance_required', 'terms_acceptance_required', 'plan_lapsed',
  'insufficient_credits', 'spend_limit_reached', CONCURRENT_COMPUTER_LIMIT_REACHED, 'lease_unavailable',
  // Happier only works on this computer; it was made elsewhere and is changed and deleted there.
  'native_intent_unsupported', WORKFLOW_PRESET_MANAGED_BY_OTHER_MEMBER,
  // The provider account's browser sign-in ran out and its provider refused to renew it: only its owner can sign in again.
  'connected_service_credential_reconnect_required',
  // The Home can't open its sealed copy of what this computer is, so it doesn't know which one to ask its provider for.
  'computer_unreadable',
  // The account this computer was made with was disconnected or has another key now, so only its provider can end it.
  'computer_key_unavailable',
]));
