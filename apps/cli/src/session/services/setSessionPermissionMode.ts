import type { PermissionIntent } from '@happier-dev/agents';

import type { StoredCredentials } from '@/persistence';
import type { CallerInputConstraintsV1 } from '@happier-dev/protocol';

import { admitSessionPermissionMode, type SessionPermissionModeRefusal } from '@/agent/runtime/permissions/modeCanonical';
import { updateSessionStateFieldForTarget } from './updateSessionStateFieldForTarget';

export async function setSessionPermissionMode(params: Readonly<{
  credentials: StoredCredentials;
  idOrPrefix: string;
  permissionMode: PermissionIntent;
  updatedAt?: number;
  expectedSessionId?: string;
  callerInputConstraints?: CallerInputConstraintsV1;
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
  });
}
