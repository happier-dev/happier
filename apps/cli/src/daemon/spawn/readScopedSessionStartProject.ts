import type { ExternalActionRequesterHttpProjectionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import type { StartProjectV1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';

import type { StoppedScopedSession } from '../sessionRegistry';
import { startProjectMissing } from './readRestrictedDaemonSessionEnvironment';
import { readScopedSessionGrants } from './readScopedSessionGrants';
import type { readScopedSessionHomeAuthority } from './scopedSessionHomeCalls';

/** The guest's own Project for their Session here, as their device sealed it last. It is opened for one launch and kept nowhere. */
export async function readScopedSessionStartProject(home: Parameters<typeof readScopedSessionHomeAuthority>[0], sessionId: string,
  requester: StoppedScopedSession['scopedSessionRequester'], signal?: AbortSignal): Promise<Readonly<{
    project: StartProjectV1; authorization: NonNullable<Awaited<ReturnType<typeof readScopedSessionHomeAuthority>>>['authorization'];
    requester: ExternalActionRequesterHttpProjectionV1;
  }>> {
  const read = await readScopedSessionGrants(home, sessionId, requester, { bringsProject: true }, signal);
  if (read && 'grants' in read && read.grants.startProject) return { project: read.grants.startProject, authorization: read.authorization, requester: read.requester };
  throw Object.assign(new Error(startProjectMissing.message), { code: startProjectMissing.code });
}
