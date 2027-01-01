import { createAnswerReadSchema } from '../../json/storedReadSchema.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES } from '../../connect/connectedServiceUxDiagnostics.js';
import type { TeamCredentialDirectMaterialUnavailableReason } from './directMaterialOpenerV1.js';

export const SessionTeamCredentialBindingRejectionV1Schema = lazyZodSchema(() => z.enum([
  CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.connectedServiceCredentialReconnectRequired,
  'invalid_input',
  'feature_disabled',
  'session_missing',
  'session_owner_mismatch',
  'resource_missing',
  'resource_changed',
  'access_removed',
  'model_not_allowed',
  'team_seat_required',
  'disabled',
  'resource_corrupt',
  'source_owner_required',
  'source_replaced_or_missing',
  'team_context_required',
  'team_visibility_required',
  'broker_unavailable',
  'update_required',
  'authentication_required',
  'authentication_unavailable',
]));
export type SessionTeamCredentialBindingRejectionV1 = z.infer<
  typeof SessionTeamCredentialBindingRejectionV1Schema
>;

export const SessionTeamCredentialBindingMutationRejectionV1Schema = lazyZodSchema(() => z.strictObject({
  code: z.literal('session_team_credential_binding_rejected'),
  reason: SessionTeamCredentialBindingRejectionV1Schema,
}));
export const SessionTeamCredentialBindingMutationRejectionV1AnswerSchema: typeof SessionTeamCredentialBindingMutationRejectionV1Schema =
  createAnswerReadSchema(SessionTeamCredentialBindingMutationRejectionV1Schema);

export const DIRECT_SHARED_SIGN_IN_WAIT_CODES_V1 = {
  preparing: 'plugin_connected_account_direct_material_preparing',
  source_changed: 'plugin_connected_account_direct_material_source_changed',
  recipient_binding_changed: 'plugin_connected_account_direct_material_recipient_binding_changed',
} as const satisfies Partial<Record<TeamCredentialDirectMaterialUnavailableReason, string>>;
export const DIRECT_SHARED_SIGN_IN_ACCESS_REMOVED_V1 = 'plugin_connected_account_direct_access_removed';

export const TEAM_CREDENTIAL_REFUSAL_CODE_PREFIX_V1 = 'team_credential_';
export const TEAM_CREDENTIAL_ACCESS_REMOVED_CODE_V1 = `${TEAM_CREDENTIAL_REFUSAL_CODE_PREFIX_V1}access_removed` as const;
export const TEAM_CREDENTIAL_SHARED_RECONNECT_CODE_V1 =
  `${TEAM_CREDENTIAL_REFUSAL_CODE_PREFIX_V1}${CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.connectedServiceCredentialReconnectRequired}` as const;

/** The one code for a Team credential a started Session couldn't get: both senders and the Machine's launch use it. */
export function teamCredentialRefusalCodeV1(
  reason: SessionTeamCredentialBindingRejectionV1 | TeamCredentialDirectMaterialUnavailableReason | 'binding_missing',
): string {
  return `${TEAM_CREDENTIAL_REFUSAL_CODE_PREFIX_V1}${reason}`;
}

export function isDirectSharedSignInWaitCodeV1(code: unknown): boolean {
  if (typeof code !== 'string') return false;
  const reason = code.startsWith(TEAM_CREDENTIAL_REFUSAL_CODE_PREFIX_V1)
    ? code.slice(TEAM_CREDENTIAL_REFUSAL_CODE_PREFIX_V1.length) : null;
  return reason !== null ? Object.hasOwn(DIRECT_SHARED_SIGN_IN_WAIT_CODES_V1, reason)
    : Object.values(DIRECT_SHARED_SIGN_IN_WAIT_CODES_V1).some(waitCode => waitCode === code);
}

/** A borrower cannot use a share that is no longer available to them. */
export function projectTeamCredentialBorrowerRefusalV1(
  reason: SessionTeamCredentialBindingRejectionV1,
): SessionTeamCredentialBindingRejectionV1 {
  return reason === 'disabled' || reason === 'resource_missing' ? 'access_removed' : reason;
}

/** The Team's reason in such a code. Other Team credential codes share the prefix, so only a known reason is read. */
export function readTeamCredentialRefusalCodeV1(code: unknown): SessionTeamCredentialBindingRejectionV1 | null {
  if (typeof code !== 'string' || !code.startsWith(TEAM_CREDENTIAL_REFUSAL_CODE_PREFIX_V1)) return null;
  const reason = SessionTeamCredentialBindingRejectionV1Schema.safeParse(code.slice(TEAM_CREDENTIAL_REFUSAL_CODE_PREFIX_V1.length));
  return reason.success ? reason.data : null;
}
