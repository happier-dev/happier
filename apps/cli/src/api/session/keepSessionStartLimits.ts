import { resolveWorkspaceWritesV1, RoleWorkspaceWritesV1Schema } from '@happier-dev/protocol/prompts/roles/roleWorkspaceWritesV1';

type StartLimits = Readonly<Partial<Record<'work' | 'allowedTools' | 'unlistedTools' | 'workspaceWrites' | 'nativeSandbox'
  | 'tellLeadWhenQuietAfterMs' | 'sessionMessageCollect' | 'permissionMode' | 'permissionModeUpdatedAt' | 'approvalProfileId' | 'approvalProfileTeamOrGroupDerived' | 'replaySeedV1', unknown>>>;

/**
 * A runner that holds only the Session key reads the owner's settings once, at its start. Later refreshes carry the shared
 * part, which holds none of them, so what limits the start stays with the runner: its tools, sandbox, approval profile
 * and the whole Role. Tools the start merely allows, and a sandbox switched off, are no limits and are not kept. Its
 * person's permission mode, admitted start settings and the receiving Session's collection interval stay too, as does the recap of a Session that moved here.
 */
export function keepSessionStartLimits<T extends object>(held: StartLimits | Readonly<Record<string, unknown>> | null,
  refreshed: T & Pick<StartLimits, 'work' | 'workspaceWrites'>): T {
  const heldWork = readWork(held);
  const roles = heldWork && 'sessionRolesV1' in heldWork ? heldWork.sessionRolesV1 : undefined;
  const heldWrites = RoleWorkspaceWritesV1Schema.safeParse(held?.workspaceWrites).data;
  const refreshedWrites = RoleWorkspaceWritesV1Schema.safeParse(refreshed.workspaceWrites).data;
  const workspaceWrites = resolveWorkspaceWritesV1(heldWrites, refreshedWrites);
  const startSettings = heldWork && 'sessionStartSettingsV1' in heldWork ? heldWork.sessionStartSettingsV1 : undefined;
  return {
    ...refreshed,
    ...(held?.unlistedTools === 'deny' ? { allowedTools: held.allowedTools, unlistedTools: held.unlistedTools } : {}),
    ...(workspaceWrites && workspaceWrites !== refreshedWrites ? { workspaceWrites } : {}),
    ...(held?.nativeSandbox === 'on' ? { nativeSandbox: held.nativeSandbox } : {}),
    ...(held?.tellLeadWhenQuietAfterMs === undefined ? {} : { tellLeadWhenQuietAfterMs: held.tellLeadWhenQuietAfterMs }),
    ...(held?.sessionMessageCollect === undefined ? {} : { sessionMessageCollect: held.sessionMessageCollect }),
    ...(held?.permissionMode ? { permissionMode: held.permissionMode, permissionModeUpdatedAt: held.permissionModeUpdatedAt } : {}),
    ...(held?.approvalProfileId !== undefined ? { approvalProfileId: held.approvalProfileId,
      approvalProfileTeamOrGroupDerived: held.approvalProfileTeamOrGroupDerived } : {}),
    ...(held?.replaySeedV1 ? { replaySeedV1: held.replaySeedV1 } : {}),
    ...(roles || startSettings ? { work: {
      ...readWork(refreshed),
      ...(roles ? { sessionRolesV1: roles } : {}),
      ...(startSettings ? { sessionStartSettingsV1: startSettings } : {}),
    } } : {}),
  };
}

function readWork(metadata: Pick<StartLimits, 'work'> | null): object | undefined {
  return typeof metadata?.work === 'object' && metadata.work ? metadata.work : undefined;
}
