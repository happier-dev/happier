import type { ExternalActionExecutionAuthorizationV1, ExternalActionRequesterHttpProjectionV1 } from '@happier-dev/protocol/actions/externalActionApi';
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

/** Bind Account-row reads to the one opened Project that the Session received. */
export function projectScopedSessionAccountRows({ project, authorization, requester }: Readonly<{
  project: StartProjectV1; authorization: ExternalActionExecutionAuthorizationV1;
  requester: ExternalActionRequesterHttpProjectionV1;
}>): ExternalActionExecutionAuthorizationV1 {
  return { ...authorization, requesterHttpProjection: requester, requesterAccountProjection: {
    accountId: requester.accountId, serverId: requester.serverId, isCurrent: requester.isCurrent,
    accountEncryptionMode: requester.accountEncryptionMode ?? authorization.binding.accountEncryptionMode ?? 'e2ee',
    projectRequestRows: { sent: project.rows, current: project.rows.workspaceRefs },
    readArtifact: async () => null,
    projectAccountRowCipher: { open: () => { throw Object.assign(new Error('requester_account_material_unavailable'),
      { code: 'requester_account_material_unavailable' }); } },
  } };
}
