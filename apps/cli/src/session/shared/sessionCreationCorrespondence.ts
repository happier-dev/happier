import { type RoleWorkspaceWritesV1 } from '@happier-dev/protocol/prompts/roles/roleWorkspaceWritesV1';
import { randomUUID } from 'node:crypto';
import type { ResolvedRoleV1 } from '@happier-dev/protocol/prompts/roles/rolesV1';
import type { SpawnSessionOptions } from './spawnSessionContract';
import { buildSessionCreationCorrespondence, type SessionCreationRecipeInputV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';

export { buildSessionCreationCorrespondence };

/** A fresh Session owns a snapshot of its admitted Role and write ceiling. */
export function projectSessionBirthRole(role: ResolvedRoleV1): Pick<SpawnSessionOptions, 'initialSessionRolesV1'> & { workspaceWrites?: RoleWorkspaceWritesV1 } {
  return { initialSessionRolesV1: { roleId: role.roleId, overrides: {}, sessionRoles: { [role.roleId]: role }, notes: '' },
    ...(role.workspaceWrites !== 'allow' ? { workspaceWrites: role.workspaceWrites } : {}),
  };
}

/** Bind the admitted foreground start recipe to the placement selected by the daemon. */
export function bindRawSpawnStartCorrespondence(input: Readonly<{
  recipe: Omit<SessionCreationRecipeInputV1, 'execution' | 'organization'>;
  execution: SessionCreationRecipeInputV1['execution'];
  sessionCreationTag?: SpawnSessionOptions['sessionCreationTag'];
}>) {
  return buildSessionCreationCorrespondence({
    identity: input.sessionCreationTag ? { sessionCreationTag: input.sessionCreationTag }
      : { callerCreationNamespace: 'daemon.spawn', creationKey: randomUUID() },
    recipe: { ...input.recipe, execution: input.execution, organization: { folderId: null, tagIds: [] } },
  });
}

import type { AgentSessionConfigurationSnapshotV1 } from '@happier-dev/protocol/runtime/agentSessionConfigurationV1';

/** Materialize only the configuration needed by an actual native-sandbox choice. */
export function withSessionNativeSandbox(
  configuration: AgentSessionConfigurationSnapshotV1 | null | undefined,
  nativeSandbox: 'on' | 'off' | undefined,
): AgentSessionConfigurationSnapshotV1 | undefined {
  if (nativeSandbox === undefined) return configuration ?? undefined;
  return { ...(configuration ?? {
    mode: { value: null, updatedAtMs: 0 },
    model: { value: null, updatedAtMs: 0, selectionSource: 'inherited' },
    permissionIntent: { value: null, updatedAtMs: 0 }, options: {},
  }), nativeSandbox };
}
