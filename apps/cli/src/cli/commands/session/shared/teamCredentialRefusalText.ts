import { isRecord } from '@happier-dev/protocol/inputs/inputRecords';
import {
  DIRECT_SHARED_SIGN_IN_ACCESS_REMOVED_V1,
  isDirectSharedSignInWaitCodeV1,
  projectTeamCredentialBorrowerRefusalV1,
  readTeamCredentialRefusalCodeV1,
  SessionTeamCredentialBindingRejectionV1Schema,
  type SessionTeamCredentialBindingRejectionV1,
} from '@happier-dev/protocol/teams/credentials/sessionBindingRejectionV1';

import { PAIRING_CONTENT_RELINK_REQUIRED } from '@happier-dev/protocol/crypto/pairingProvisioning';
import { formatHomeSignInAgain } from '@/auth/formatHomeSignInAgain';
import { readCliToolName } from '@/cli/runtime/publicReleaseChannel';

const SHARED_SIGN_IN_WAITING = 'This shared sign-in is waiting for the computer of the person who shared it. Try again once that computer is online, or choose another account.';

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

export function describeDirectSharedSignInRefusal(code: unknown): string | undefined {
  if (isDirectSharedSignInWaitCodeV1(code)) return SHARED_SIGN_IN_WAITING;
  if (code === DIRECT_SHARED_SIGN_IN_ACCESS_REMOVED_V1) return SENTENCES.access_removed;
  if (code === PAIRING_CONTENT_RELINK_REQUIRED) return formatHomeSignInAgain(readCliToolName());
  return undefined;
}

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
