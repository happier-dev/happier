import type { StoppedScopedSession } from '../sessionRegistry';
import { readRestrictedDaemonSessionEnvironment, type RestrictedDaemonSessionGrants } from './readRestrictedDaemonSessionEnvironment';
import { openRestrictedDaemonSession } from './resolveRestrictedDaemonSessionAttach';
import { readScopedSessionHomeAuthority } from './scopedSessionHomeCalls';

/** What a guest's own device sealed last for their Session here, read with the start their Home signed. Null when it isn't there or doesn't open. */
export async function readScopedSessionGrants(home: Parameters<typeof readScopedSessionHomeAuthority>[0], sessionId: string,
  requester: StoppedScopedSession['scopedSessionRequester'], wanted: Readonly<{ bringsProject: true } | { bringsSignIn: true }>, signal?: AbortSignal) {
  const signed = await readScopedSessionHomeAuthority(home, requester);
  if (!signed) return null;
  const { authorization, authority } = signed;
  const session = { sessionId, binding: authorization.binding, authority, token: home.token, signal };
  const read = await readRestrictedDaemonSessionEnvironment({ ...session, selection: [], connectedSelection: [], teamSelection: [],
    suppliedSecretNames: [], chosenSkills: [], bringsProject: false, ...wanted,
    openSession: () => openRestrictedDaemonSession({ ...session, sessionKeyDigest: requester.sessionKeyDigest }) });
  const grants: RestrictedDaemonSessionGrants | null = read && 'environment' in read ? read : null;
  return grants && { grants, authorization, requester: authority.projection };
}
