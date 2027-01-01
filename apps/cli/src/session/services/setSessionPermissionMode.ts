import type { PermissionIntent } from '@happier-dev/agents';

import type { StoredCredentials } from '@/persistence';
import type { CallerInputConstraintsV1 } from '@happier-dev/protocol';

import { admitSessionPermissionMode, type SessionPermissionModeRefusal } from '@/agent/runtime/permissions/modeCanonical';
import { applyOwnerPermissionModeWorkspaceWritesV1, ownerPermissionModeReleasesWorkspaceAskV1,
  readSessionWorkspaceWriteRoleSourceIdV1, type ResolveRoleSelectionV1Input } from '@happier-dev/protocol/prompts/roles/resolveRoleSelectionV1';
import { updateSessionStateFieldForTarget } from './updateSessionStateFieldForTarget';

export async function setSessionPermissionMode(params: Readonly<{
  credentials: StoredCredentials;
  idOrPrefix: string;
  permissionMode: PermissionIntent;
  updatedAt?: number;
  expectedSessionId?: string;
  callerInputConstraints?: CallerInputConstraintsV1;
  readOwnerRoleLayers?: (roleId: string) => Promise<Omit<ResolveRoleSelectionV1Input, 'roleId' | 'sessionRoles'> | null>;
  resolveAuthorizationHeaders?: Parameters<typeof updateSessionStateFieldForTarget>[0]['resolveAuthorizationHeaders'];
}>): Promise<Awaited<ReturnType<typeof updateSessionStateFieldForTarget>> | SessionPermissionModeRefusal> {
  const admitted = admitSessionPermissionMode({
    mode: params.permissionMode,
    callerInputConstraints: params.callerInputConstraints,
  });
  if (!admitted.ok) return admitted;
  const updatedAt = params.updatedAt ?? Date.now();
  return await updateSessionStateFieldForTarget({
    credentials: params.credentials,
    ...(params.resolveAuthorizationHeaders ? { resolveAuthorizationHeaders: params.resolveAuthorizationHeaders } : {}),
    idOrPrefix: params.idOrPrefix,
    ...(params.expectedSessionId ? { expectedSessionId: params.expectedSessionId } : {}),
    fieldId: 'intent.permissionMode',
    value: {
      v: 1,
      permissionMode: admitted.mode,
      updatedAt,
    },
    metadataReason: 'cli-session-permission-mode-set',
    ...(params.readOwnerRoleLayers ? { metadataPostprocess: async (metadata) => {
      if (!ownerPermissionModeReleasesWorkspaceAskV1(metadata, admitted.mode)) return metadata;
      const roleId = readSessionWorkspaceWriteRoleSourceIdV1(metadata);
      const layers = roleId ? await params.readOwnerRoleLayers?.(roleId) : undefined;
      return applyOwnerPermissionModeWorkspaceWritesV1(metadata, admitted.mode,
        roleId && layers ? { id: roleId, layers } : undefined);
    } } : {}),
  });
}
