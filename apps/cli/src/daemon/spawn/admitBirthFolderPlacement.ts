import { realpath } from 'node:fs/promises';
import { admitSessionFolderPlacementV1 } from '@happier-dev/protocol/actions/sessionFolders';
import { readSessionFolderProjectFactsV1 } from '@happier-dev/protocol/sessions/organization/folders';
import type { WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { captureSessionOrganizationDisplayHost } from '@/api/sessionOrganizationDisplayHost';
import { configuration } from '@/configuration';
import type { StoredCredentials } from '@/persistence';
import { resolveServerProfileHomeIdentityId } from '@/server/serverProfiles';
import { fetchSessionOrganizationFolders } from '@/session/transport/http/sessionsHttp';
import type { SessionProjectKeyResolution } from '@/workspaces/resolveSessionProjectKey';

/**
 * A Session born into a Folder passes the same Project decision as filing an
 * existing Session. Only this Machine knows the checkout's physical root.
 */
export async function admitBirthFolderPlacement(input: Readonly<{
  credentials: StoredCredentials;
  folderId: string;
  machineId: string | undefined;
  directory: string;
  directoryKind: 'path' | 'managed';
  readProjectAssociation: () => Promise<SessionProjectKeyResolution | undefined>;
  readWorkspaceRefs: () => Promise<readonly WorkspaceRefV1[] | undefined>;
  signal?: AbortSignal;
}>): ReturnType<typeof admitSessionFolderPlacementV1> {
  const { credentials, signal, directoryKind } = input;
  const request = { token: credentials.token, ...(signal ? { signal } : {}) };
  const [sealed, display] = await Promise.all([
    fetchSessionOrganizationFolders(request),
    captureSessionOrganizationDisplayHost({ ...request, credentials, serverHttpBaseUrl: resolveServerHttpBaseUrl() }),
  ]);
  const folders = await Promise.all(sealed.map(display.openFolder));
  return await admitSessionFolderPlacementV1(folders, input.folderId, async () => {
    const profileId = credentials.requesterSessionCredentialScope?.serverId ?? configuration.activeServerId;
    const [homeId, association, path] = await Promise.all([
      resolveServerProfileHomeIdentityId(profileId),
      directoryKind === 'managed' ? undefined : input.readProjectAssociation(),
      realpath(input.directory).catch(() => input.directory),
    ]);
    const project = association?.kind === 'resolved' ? association : undefined;
    return [readSessionFolderProjectFactsV1({
      serverId: homeId ?? profileId,
      projectKey: project?.projectKey ?? null,
      workspaceId: project?.workspaceRef.id ?? null,
      metadata: { machineId: input.machineId, path,
        ...(directoryKind === 'managed' ? { sessionDirectoryV1: { v: 1, kind: 'managed' } } : {}) },
    })];
  }, directoryKind === 'managed' ? {} : { readWorkspaceRefs: async () => await input.readWorkspaceRefs() ?? [] });
}
