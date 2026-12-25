import type { ResolvedRoleV1 } from '@happier-dev/protocol/prompts/roles/rolesV1';
import {
  hasStoredSessionRolesV1, writeSessionRoleConfigurationV1ToMetadata, writeSessionRoleIdV1ToMetadata,
} from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';
import type { SessionAttachFilePayload } from '@/agent/runtime/sessionAttachPayload';
import type { StoredCredentials } from '@/persistence';

import { updateResumedSessionMetadata } from './updateResumedSessionMetadata';

/** Retain the converted role on the existing Session before the runner reads its prompt. */
export async function retainPresetRoleOnResume({ role, ...session }: Readonly<{
  credentials: StoredCredentials;
  sessionId: string;
  role: ResolvedRoleV1;
  attach: SessionAttachFilePayload;
  signal?: AbortSignal;
}>): Promise<SessionAttachFilePayload> {
  return await updateResumedSessionMetadata({ ...session, prepareUpdate: () => metadata => {
    if (hasStoredSessionRolesV1(metadata)) return metadata;
    return writeSessionRoleIdV1ToMetadata(writeSessionRoleConfigurationV1ToMetadata(metadata,
      { overrides: {}, sessionRoles: { [role.roleId]: role }, notes: '' }), role.roleId);
  } });
}
