import type { ExternalActionRequesterHttpProjectionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import type { StartProjectV1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';

import type { StoppedScopedSession } from '../sessionRegistry';
import { readRestrictedDaemonSessionEnvironment, startProjectMissing } from './readRestrictedDaemonSessionEnvironment';
import { openRestrictedDaemonSession } from './resolveRestrictedDaemonSessionAttach';
import { readScopedSessionHomeAuthority } from './scopedSessionHomeCalls';

/** The guest's own Project for their Session here, as their device sealed it last. It is opened for one launch and kept nowhere. */
export async function readScopedSessionStartProject(home: Parameters<typeof readScopedSessionHomeAuthority>[0], sessionId: string,
  requester: StoppedScopedSession['scopedSessionRequester'], signal?: AbortSignal): Promise<Readonly<{
    project: StartProjectV1; authorization: NonNullable<Awaited<ReturnType<typeof readScopedSessionHomeAuthority>>>['authorization'];
    requester: ExternalActionRequesterHttpProjectionV1;
  }>> {
  const signed = await readScopedSessionHomeAuthority(home, requester);
  if (signed) {
    const { authorization, authority } = signed;
    const session = { sessionId, binding: authorization.binding, authority, token: home.token, signal };
    const grants = await readRestrictedDaemonSessionEnvironment({ ...session, selection: [], connectedSelection: [], teamSelection: [],
      suppliedSecretNames: [], chosenSkills: [], bringsProject: true,
      openSession: () => openRestrictedDaemonSession({ ...session, sessionKeyDigest: requester.sessionKeyDigest }) });
    if (grants && 'startProject' in grants && grants.startProject) return { project: grants.startProject, authorization, requester: authority.projection };
  }
  throw Object.assign(new Error(startProjectMissing.message), { code: startProjectMissing.code });
}
