import type { Metadata } from '../types';

/**
 * A runner that holds only the Session key reads the owner's settings once, at its start. Later refreshes carry the shared
 * part, which holds none of them, so what limits the start stays with the runner: its tools, sandbox, approval profile
 * and the whole Role. Tools the start merely allows, and a sandbox switched off, are no limits and are not kept.
 */
export function keepSessionStartLimits(held: Metadata | null, refreshed: Metadata): Metadata {
  const roles = held?.work?.sessionRolesV1;
  return {
    ...refreshed,
    ...(held?.unlistedTools === 'deny' ? { allowedTools: held.allowedTools, unlistedTools: held.unlistedTools } : {}),
    ...(held?.workspaceWrites === 'deny' ? { workspaceWrites: held.workspaceWrites } : {}),
    ...(held?.nativeSandbox === 'on' ? { nativeSandbox: held.nativeSandbox } : {}),
    ...(held?.approvalProfileId ? { approvalProfileId: held.approvalProfileId,
      approvalProfileTeamOrGroupDerived: held.approvalProfileTeamOrGroupDerived } : {}),
    ...(roles ? { work: { ...refreshed.work, sessionRolesV1: roles } } : {}),
  };
}
