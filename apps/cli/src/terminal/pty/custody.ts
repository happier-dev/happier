import type { WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { projectWorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import type { TerminalPtyCustody, TerminalPtyProjectCustody } from './sessions';

/** Whose Project command a terminal runs: every start of one records it here, or nobody can read its output. */
export function projectTerminalCustody(workspace: WorkspaceRefV1, requester: Pick<TerminalPtyProjectCustody,
    'homeServerIdentityId' | 'serverId' | 'requesterAccountId' | 'machineId' | 'installationId'>): TerminalPtyProjectCustody {
    return { ...requester, workspaceRefId: workspace.id, projectKey: projectWorkspaceRefV1(workspace).projectKey, rootPath: workspace.rootPath };
}

/** Retained person-terminal custody, shared by terminal transport and service logs. */
export function matchesTerminalRequesterCustody(
    custody: Pick<TerminalPtyCustody, 'serverId' | 'requesterAccountId' | 'machineId' | 'installationId'>,
    requester: Readonly<{ serverId: string; accountId: string; machineId: string; installationId: string }>,
): boolean {
    return custody.serverId === requester.serverId && custody.requesterAccountId === requester.accountId
        && custody.machineId === requester.machineId && custody.installationId === requester.installationId;
}
