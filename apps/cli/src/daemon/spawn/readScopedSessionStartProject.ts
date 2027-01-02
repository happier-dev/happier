import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { ExternalActionExecutionAuthorizationV1, ExternalActionRequesterHttpProjectionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import type { StartProjectV1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import type { ProjectAccountWorkspaceRefKeyV1 } from '@happier-dev/protocol/projects/workspaceRefKeyV1';

import type { StoppedScopedSession } from '../sessionRegistry';
import { startProjectMissing } from './readRestrictedDaemonSessionEnvironment';
import { readScopedSessionGrants } from './readScopedSessionGrants';
import type { readScopedSessionHomeAuthority } from './scopedSessionHomeCalls';

/** The guest's own Project for this exact Session here, as their device sealed it last. */
export async function readScopedSessionStartProject(home: Parameters<typeof readScopedSessionHomeAuthority>[0], sessionId: string,
  requester: StoppedScopedSession['scopedSessionRequester'], signal?: AbortSignal): Promise<Readonly<{
    projectWorkspaceRef?: ProjectAccountWorkspaceRefKeyV1;
    project: StartProjectV1; authorization: NonNullable<Awaited<ReturnType<typeof readScopedSessionHomeAuthority>>>['authorization'];
    requester: ExternalActionRequesterHttpProjectionV1;
  }>> {
  const read = await readScopedSessionGrants(home, sessionId, requester, { bringsProject: true }, signal);
  return requireScopedProject(read);
}

/** Native launch uses the original birth grant when present. */
export async function readScopedSessionLaunchProject(home: Parameters<typeof readScopedSessionHomeAuthority>[0], sessionId: string,
  requester: StoppedScopedSession['scopedSessionRequester'], signal: AbortSignal) {
  const read = await readScopedSessionGrants(home, sessionId, requester, { bringsProject: true, projectRead: 'reopen' }, signal);
  if (read && 'grants' in read && !read.grants.startProject) return null;
  return requireScopedProject(read);
}

function requireScopedProject(read: Awaited<ReturnType<typeof readScopedSessionGrants>>) {
  if (read && 'grants' in read && read.grants.startProject) {
    return { project: read.grants.startProject,
      ...(read.grants.projectWorkspaceRef ? { projectWorkspaceRef: read.grants.projectWorkspaceRef } : {}),
      authorization: read.authorization, requester: read.requester };
  }
  if (read && 'projectAuthenticationFailure' in read) {
    throw new PluginError(read.projectAuthenticationFailure);
  }
  if (read && 'refusal' in read) {
    const { error } = read.refusal;
    const reason = 'reason' in read.refusal ? read.refusal.reason : undefined;
    throw new PluginError({ code: error, ...(reason ? { details: { reason } } : {}) });
  }
  throw Object.assign(new Error(startProjectMissing.message), { code: startProjectMissing.code });
}

/** Bind Account-row reads to the one opened Project that the Session received. */
export function projectScopedSessionAccountRows({ project, authorization, requester }: Readonly<{
  project: StartProjectV1; authorization: ExternalActionExecutionAuthorizationV1;
  requester: ExternalActionRequesterHttpProjectionV1;
}>): ExternalActionExecutionAuthorizationV1 {
  return { ...authorization, requesterHttpProjection: requester,
    requesterAccountProjection: createScopedProjectAccountRowsProjection(project.rows, authorization, requester) };
}

export function createScopedProjectAccountRowsProjection(rows: StartProjectV1['rows'],
  authorization: ExternalActionExecutionAuthorizationV1, requester: ExternalActionRequesterHttpProjectionV1
): NonNullable<ExternalActionExecutionAuthorizationV1['requesterAccountProjection']> {
  return {
    accountId: requester.accountId, serverId: requester.serverId, isCurrent: requester.isCurrent,
    accountEncryptionMode: requester.accountEncryptionMode ?? authorization.binding.accountEncryptionMode ?? 'e2ee',
    projectRequestRows: { sent: rows, current: rows.workspaceRefs },
    readArtifact: async () => null,
    projectAccountRowCipher: { open: () => { throw Object.assign(new Error('requester_account_material_unavailable'),
      { code: 'requester_account_material_unavailable' }); } },
  };
}
