import { bindRestrictedSessionSocketSigningPathV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';

import { projectExternalActionRequesterHttpAuthorization } from '@/api/externalActionExecutionAuthorization';
import { addRestrictedSessionRuntimeCallProof } from '@/api/session/client/transport/restrictedSessionRuntimeCallProof';
import { readInstallationIdentityIfExistsSync } from '@/daemon/identity/store';

import { readScopedSessionRequester, type StoppedScopedSession } from '../sessionRegistry';
import { readRestrictedSessionHttpAuthority } from './commitRestrictedDaemonSessionBirth';

type ScopedSessionHome = Readonly<{ token: string; serverId: string; serverHttpBaseUrl: string }>;

/** Signs this Machine's Home calls for a scoped Session with the start the Home signed. The Home checks each one as always. */
export async function readScopedSessionHomeAuthority(home: ScopedSessionHome, requester: StoppedScopedSession['scopedSessionRequester']) {
  const { start } = requester;
  const installation = readInstallationIdentityIfExistsSync();
  if (!start || !installation) return null;
  const authorization = await projectExternalActionRequesterHttpAuthorization({ authorization: start, serverId: home.serverId,
    serverIdentityId: requester.homeServerIdentityId, serverHttpBaseUrl: home.serverHttpBaseUrl, target: start.binding.target,
    installationId: installation.installationId, privateKey: installation.privateKey, rootAdmitted: true });
  const authority = authorization && readRestrictedSessionHttpAuthority(authorization, home.token);
  return authorization && authority ? { authorization, authority } : null;
}

/** Lets this Machine make a scoped Session's own Home calls when its runner no longer can. Does nothing for other Sessions. */
export async function addScopedSessionHomeCallProof(home: ScopedSessionHome, sessionId: string): Promise<void> {
  const requester = await readScopedSessionRequester(sessionId);
  const signed = requester && await readScopedSessionHomeAuthority(home, requester);
  const proof = await signed?.authority.authorizeRequest({ method: 'GET', path: bindRestrictedSessionSocketSigningPathV1(sessionId) });
  if (proof) addRestrictedSessionRuntimeCallProof({ sessionId, serverUrl: home.serverHttpBaseUrl, token: home.token, proof });
}
