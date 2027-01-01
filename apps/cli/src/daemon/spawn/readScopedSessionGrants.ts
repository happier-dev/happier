import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { ProviderBrokerAdmissionFailureCodeV1Schema } from '@happier-dev/protocol/providers/brokerAdmissionFailureCodeV1';

import type { StoppedScopedSession } from '../sessionRegistry';
import { readRestrictedDaemonSessionEnvironment, type RestrictedDaemonSessionGrants } from './readRestrictedDaemonSessionEnvironment';
import { openRestrictedDaemonSession } from './resolveRestrictedDaemonSessionAttach';
import { readScopedSessionHomeAuthority } from './scopedSessionHomeCalls';

/** What a guest's own device sealed last for their Session here, read with the start their Home signed. Null when it isn't there or doesn't open. */
export async function readScopedSessionGrants(home: Parameters<typeof readScopedSessionHomeAuthority>[0], sessionId: string,
  requester: StoppedScopedSession['scopedSessionRequester'], wanted: Readonly<{ bringsProject: true; projectRead?: 'reopen' } | { bringsSignIn: true } | { bringsCrewStarts: true } | { discussionId: string }
    | Pick<Parameters<typeof readRestrictedDaemonSessionEnvironment>[0], 'connectedSelection' | 'automaticConnectedServices'>
    | Pick<Parameters<typeof readRestrictedDaemonSessionEnvironment>[0], 'teamSelection' | 'readRecordedTeamModel'>>,
  signal?: AbortSignal, signedStart?: NonNullable<Awaited<ReturnType<typeof readScopedSessionHomeAuthority>>>) {
  const signed = signedStart ?? await readScopedSessionHomeAuthority(home, requester);
  if (!signed) return null;
  const { authorization, authority } = signed;
  const session = { sessionId, binding: authorization.binding, authority, token: home.token, signal };
  const read = await readRestrictedDaemonSessionEnvironment({ ...session, selection: [], connectedSelection: [], teamSelection: [],
    suppliedSecretNames: [], chosenSkills: [], bringsProject: false, ...wanted,
    ...(requester.guestWorkKey ? { keptConnectedAccountAuthority: {
      key: requester.guestWorkKey, original: requester.startConnectedAccounts ?? [],
    } } : {}),
    openSession: () => openRestrictedDaemonSession({ ...session, sessionKeyDigest: requester.sessionKeyDigest }) });
  if (read && ('refusal' in read || 'withheld' in read || 'connectedAccountMissing' in read || 'teamCredentialMissing' in read
    || 'projectAuthenticationFailure' in read)) return read;
  const grants: RestrictedDaemonSessionGrants | null = read && 'environment' in read ? read : null;
  return grants && { grants, authorization, requester: authority.projection };
}

/** Retain Home's exact reason alongside the existing Session refusal used to present it. */
export function createScopedConnectedAccountGrantRefusal(
  read: Awaited<ReturnType<typeof readScopedSessionGrants>>,
): PluginError | null {
  if (!read || 'grants' in read) return null;
  const refusal = 'refusal' in read ? read.refusal : undefined;
  const withheld = 'withheld' in read ? read.withheld : refusal && 'reason' in refusal ? refusal.reason : undefined;
  const reason = withheld ?? refusal?.error;
  const code = withheld
    ? ProviderBrokerAdmissionFailureCodeV1Schema.safeParse(withheld).data ?? 'team_credential_provider_selection_not_current'
    : refusal && (refusal.error === 'machine_unavailable' || refusal.error === 'credential_scope_denied' || refusal.error === 'session_unavailable')
      ? 'permission_denied'
      : 'teamCredentialMissing' in read ? 'team_credential_provider_selection_not_current' : 'credential_unavailable';
  return new PluginError({ code, message: code, retryable: false, failureCause: {
    phase: 'session.connected_account_grant', errorClass: 'Error', errorCode: code, httpStatus: null,
    ...(reason ? { nativeErrorReason: reason } : {}),
  } });
}
