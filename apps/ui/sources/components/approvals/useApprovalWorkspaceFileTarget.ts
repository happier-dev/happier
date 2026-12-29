import type { ApprovalExecutionOriginV1 } from '@happier-dev/protocol/approvals/approvalRequestV1';

import type { WorkspaceFileOpenTarget } from '@/components/workspaces/files/useWorkspaceFileOpener';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { useWorkspaceScopeForSession } from '@/sync/domains/session/resolveWorkspaceScopeForSession';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { readProjectAccountWorkspaceRefs, useProjectAccountWorkspaceRefs } from '@/sync/domains/workspaces/projectAccountRows';
import { useAddressedProjectCheckoutCensus } from '@/sync/domains/workspaces/useAddressedProjectCheckoutCensus';
import { findWorkspaceRefByScope } from '@/sync/domains/workspaces/workspaceRefs';
import type { ApprovalReplayRoute } from '@/sync/ops/actions/approvalReplayRoute';
import { resolveWorkspaceFilePath } from '@/utils/workspaceFileReferences/resolveWorkspaceFileReference';

import type { readApprovalFileSource } from './approvalFileSource';

export type ApprovalWorkspaceFileContext = Readonly<{
    source: NonNullable<ReturnType<typeof readApprovalFileSource>>;
    origin: Pick<ApprovalExecutionOriginV1, 'target' | 'machineId' | 'sessionId'>;
    home: ApprovalReplayRoute;
    account: ServerAccountScopeLifetime;
}>;

/** An Inbox link uses the admitted address or the unique checkout on that same Home and Machine. */
export function useApprovalWorkspaceFileTarget({ source, origin, home, account }: ApprovalWorkspaceFileContext): WorkspaceFileOpenTarget | null {
    const { serverId } = home;
    const { rootPath, workspace } = source;
    const target = origin.target;
    const machineId = target?.kind === 'machine' ? target.machineId : origin.machineId;
    const project = target?.kind === 'machine' ? target.project : undefined;
    const path = resolveWorkspaceFilePath({ path: source.path, workspacePath: rootPath });
    const sessionId = target?.kind === 'session' ? target.sessionId : !target ? origin.sessionId : null;
    const lookupScope = Boolean(path && machineId && !workspace && !project?.workspaceRefId);
    const session = useWorkspaceScopeForSession(lookupScope ? sessionId : null, serverId, { includeOffline: true });
    // Plain File Save records a Machine and root. Resolve that scope through the same census as Projects.
    const lookupCheckout = lookupScope && !sessionId;
    const activeScope = useActiveServerAccountScope(serverId, lookupCheckout);
    const usesActiveScope = areServerAccountScopesEqual(activeScope, account.scope);
    const localRefs = useProjectAccountWorkspaceRefs(usesActiveScope);
    const { result: addressed } = useAddressedProjectCheckoutCensus(lookupCheckout && !usesActiveScope ? account : null);
    if (!machineId || !path) return null;

    if (workspace) {
        if (workspace.controller.machineId !== machineId
            || (workspace.serverId !== home.originServerId
                && !areServerProfileIdentifiersEquivalent(workspace.serverId, serverId))) return null;
        return { kind: 'project', serverId, machineId, rootPath: workspace.rootPath, workspaceRefId: workspace.workspaceId, path };
    }
    if (project?.workspaceRefId) {
        return { kind: 'project', serverId, machineId, rootPath: project.directory, workspaceRefId: project.workspaceRefId, path };
    }
    if (sessionId) return session?.machineId === machineId ? { kind: 'session', serverId, sessionId, path } : null;

    const refs = usesActiveScope ? localRefs : readProjectAccountWorkspaceRefs({ projectAccountRows: addressed?.snapshot ?? null });
    const ref = refs && findWorkspaceRefByScope(refs, { serverId, machineId, rootPath });
    return ref ? { kind: 'project', serverId, machineId, rootPath: ref.rootPath, workspaceRefId: ref.id, path } : null;
}
