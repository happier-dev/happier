import { isRecord } from '@happier-dev/protocol/inputs/inputRecords';
import {
  SessionTeamCredentialBindingRejectionV1Schema,
  type SessionTeamCredentialBindingRejectionV1,
} from '@happier-dev/protocol/teams/credentials/sessionBindingRejectionV1';

/** The App says the same in its own translations (session.startFailure.teamCredentialBinding). */
const SENTENCES = {
  connected_service_credential_reconnect_required: 'The account behind this Team model needs reconnecting. Ask the person who shared it to reconnect it.',
  invalid_input: 'This Session’s Team model choice couldn’t be read. Choose the Team model again.',
  feature_disabled: 'This Home doesn’t offer Team models. Choose another model.',
  session_missing: 'The Session was removed before its Team model was set up. Start a new Session.',
  session_owner_mismatch: 'This Session belongs to another Account, so its Team model can’t be set up from here. Start a new Session.',
  resource_missing: 'This Team model is no longer shared. Choose another model.',
  resource_changed: 'The Team’s shared model was updated. Choose it again for a new Session.',
  access_removed: 'You no longer have access to this Team model. Choose another model.',
  model_not_allowed: 'The selected model is not allowed by this Team share. Choose another model.',
  team_seat_required: 'This Team model needs a Team seat. Ask a Team admin for one, or choose another model.',
  disabled: 'This Team model is turned off. Choose another model.',
  resource_corrupt: 'This Team model couldn’t be read. Ask the person who shared it to set it up again.',
  source_owner_required: 'Only the person who shared this Team model can use it here. Choose another model.',
  source_replaced_or_missing: 'This Team model’s connection was replaced or removed. Ask the person who shared it to set it up again.',
  restricted_direct_new_session_required: 'Start a new Session to use this model on this computer.',
  team_context_required: 'This Team model works only in Sessions that belong to its Team. Start the Session in that Team.',
  team_visibility_required: 'This Team model needs an audience that includes its Team. Choose that audience or choose another model.',
  broker_unavailable: 'The computer that shares this Team model can’t be reached right now. Try again later, or choose another model.',
  update_required: 'This Team model needs a newer Happier version. Update Happier, then try again.',
  authentication_required: 'This Team asks you to sign in before you use its models. Sign in to the Team, then try again.',
  authentication_unavailable: 'This Team’s sign-in policy couldn’t be checked. Try again in a moment.',
} as const satisfies Record<SessionTeamCredentialBindingRejectionV1, string>;

export function describeTeamCredentialRefusal(errorCode: string | undefined, details: unknown): string | undefined {
  if (errorCode !== 'session_team_credential_binding_rejected' || !isRecord(details)) return undefined;
  const reason = SessionTeamCredentialBindingRejectionV1Schema.safeParse(details.reason);
  return reason.success ? SENTENCES[reason.data] : undefined;
}
