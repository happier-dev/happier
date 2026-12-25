import { resolvePermissionPrivilegeOrdinal } from '@happier-dev/protocol/actions/permissionPrivilege';

type StartLimits = Readonly<Partial<Record<'work' | 'allowedTools' | 'unlistedTools' | 'workspaceWrites' | 'nativeSandbox'
  | 'permissionMode' | 'permissionModeUpdatedAt' | 'approvalProfileId' | 'approvalProfileTeamOrGroupDerived' | 'replaySeedV1', unknown>>>;

/**
 * A runner that holds only the Session key reads the owner's settings once, at its start. Later refreshes carry the shared
 * part, which holds none of them, so what limits the start stays with the runner: its tools, sandbox, approval profile,
 * a permission mode stricter than 'default' and the whole Role. Tools the start merely allows, and a sandbox switched off,
 * are no limits and are not kept. The recap
 * of a Session that moved here stays with it too: nobody else gets it.
 */
export function keepSessionStartLimits<T extends object>(held: StartLimits | Readonly<Record<string, unknown>> | null,
  refreshed: T & Pick<StartLimits, 'work'>): T {
  const heldWork = readWork(held);
  const roles = heldWork && 'sessionRolesV1' in heldWork ? heldWork.sessionRolesV1 : undefined;
  return {
    ...refreshed,
    ...(held?.unlistedTools === 'deny' ? { allowedTools: held.allowedTools, unlistedTools: held.unlistedTools } : {}),
    ...(held?.workspaceWrites === 'deny' ? { workspaceWrites: held.workspaceWrites } : {}),
    ...(held?.nativeSandbox === 'on' ? { nativeSandbox: held.nativeSandbox } : {}),
    ...(isStricterThanDefault(held?.permissionMode) ? { permissionMode: held?.permissionMode,
      permissionModeUpdatedAt: held?.permissionModeUpdatedAt } : {}),
    ...(held?.approvalProfileId ? { approvalProfileId: held.approvalProfileId,
      approvalProfileTeamOrGroupDerived: held.approvalProfileTeamOrGroupDerived } : {}),
    ...(held?.replaySeedV1 ? { replaySeedV1: held.replaySeedV1 } : {}),
    ...(roles ? { work: { ...readWork(refreshed), sessionRolesV1: roles } } : {}),
  };
}

function isStricterThanDefault(mode: unknown): boolean {
  const ordinal = resolvePermissionPrivilegeOrdinal(mode);
  return ordinal !== null && ordinal < resolvePermissionPrivilegeOrdinal('default')!;
}

function readWork(metadata: Pick<StartLimits, 'work'> | null): object | undefined {
  return typeof metadata?.work === 'object' && metadata.work ? metadata.work : undefined;
}
