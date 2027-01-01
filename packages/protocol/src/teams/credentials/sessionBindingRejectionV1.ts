import { isRecord } from '../../inputs/inputRecords.js';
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

/** The App says the same in its own translations (session.startFailure.teamCredentialBinding). */
const SENTENCES = {
  connected_service_credential_reconnect_required: 'Connected account needs reconnect. Ask the person who shared this credential to fix it.',
  invalid_input: 'This Session’s shared model choice couldn’t be read. Choose the shared model again.',
  feature_disabled: 'This Home doesn’t offer shared models. Choose another model.',
  session_missing: 'The Session was removed before its shared model was set up. Start a new Session.',
  session_owner_mismatch: 'This Session belongs to another Account, so its shared model can’t be set up from here. Start a new Session.',
  resource_missing: 'This model is no longer shared. Choose another model.',
  resource_changed: 'This shared model was updated. Choose it again for a new Session.',
  access_removed: 'You no longer have access to this shared model. Choose another model.',
  model_not_allowed: "This share doesn't allow that model. Choose another one.",
  team_seat_required: 'This Team model needs a Team seat. Ask a Team admin for one, or choose another model.',
  disabled: 'This shared model is turned off. Choose another model.',
  resource_corrupt: 'This shared model couldn’t be read. Ask the person who shared it to set it up again.',
  source_owner_required: 'Only the person who shared this model can use it here. Choose another model.',
  source_replaced_or_missing: 'This shared model’s connection was replaced or removed. Ask the person who shared it to set it up again.',
  team_context_required: 'This Team model works only in Sessions that belong to its Team. Start the Session in that Team.',
  team_visibility_required: 'This Team model needs an audience that includes its Team. Choose that audience or choose another model.',
  broker_unavailable: 'The computer that shares this model can’t be reached right now. Try again later, or choose another model.',
  update_required: 'This shared model needs a newer Happier version. Update Happier, then try again.',
  authentication_required: 'This Team asks you to sign in before you use its models. Sign in to the Team, then try again.',
  authentication_unavailable: 'This Team’s sign-in policy couldn’t be checked. Try again in a moment.',
} as const satisfies Record<SessionTeamCredentialBindingRejectionV1, string>;

export function describeTeamCredentialBindingRejection(reason: SessionTeamCredentialBindingRejectionV1): string {
  return SENTENCES[reason];
}

export function describeTeamCredentialRefusal(errorCode: string | undefined, details: unknown): string | undefined {
  const encodedReason = readTeamCredentialRefusalCodeV1(errorCode);
  if (encodedReason) return SENTENCES[projectTeamCredentialBorrowerRefusalV1(encodedReason)];
  if (errorCode !== 'session_team_credential_binding_rejected' || !isRecord(details)) return undefined;
  const reason = SessionTeamCredentialBindingRejectionV1Schema.safeParse(details.reason);
  return reason.success ? describeTeamCredentialBindingRejection(projectTeamCredentialBorrowerRefusalV1(reason.data)) : undefined;
}
