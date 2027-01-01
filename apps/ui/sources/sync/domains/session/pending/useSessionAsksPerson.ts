import * as React from 'react';
import { OFFICE_ACTION_REFS, OfficeInspectInputSchema } from '@happier-dev/plugins-document-previews/office-action-contract';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';

import type { OpenApprovalAttentionArtifactForSession } from '@/sync/domains/artifacts/approvalArtifacts';
import { resolveMachineAbsolutePath } from '@/sync/domains/fileSystem/resolveMachineAbsolutePath';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useStorage } from '@/sync/domains/state/storage';
import { useOpenApprovalArtifactsForSession, useSessionAcceptedWorkspaceRef, useSessionOpenApproval } from '@/sync/store/hooks';

import { useWorkspaceScopeForSession } from '../resolveWorkspaceScopeForSession';
import { selectHomeQualifiedSession } from '../selectHomeQualifiedSession';
import { derivePendingRequestFlagsFromSession } from './listPendingSessionRequests';

const officeEditActionId = formatQualifiedPluginActionId(OFFICE_ACTION_REFS.edit);

/** The Office file a question is about, or null when it names none. */
function readAskedOfficeSource(approval: OpenApprovalAttentionArtifactForSession['approval']) {
    if (!('kind' in approval) || approval.qualifiedActionId !== officeEditActionId) return null;
    const input = approval.input;
    if (!input || typeof input !== 'object' || !('address' in input)) return null;
    const read = OfficeInspectInputSchema.safeParse({ address: input.address });
    return read.success && 'address' in read.data ? read.data.address.source : null;
}

/**
 * Whether this Session waits for the person: with a question inside it, or an approval, which lies beside it.
 * `elsewhere`: every question is about another file than the open one at `path`, so none of them belongs there.
 */
export function useSessionAsksPerson(sessionId: string, serverId: string | null, path: string | null): 'here' | 'elsewhere' | null {
    const scope = useServerCredentialAccountScopeBinding(serverId).binding?.scope ?? null;
    const accountServerId = scope?.serverId;
    const openApproval = useSessionOpenApproval(serverId, sessionId);
    const atFile = path !== null && openApproval !== null;
    const address = React.useMemo(() => atFile && serverId ? { serverId, sessionId } : null, [atFile, serverId, sessionId]);
    const approvals = useOpenApprovalArtifactsForSession(address);
    const checkoutRoot = useSessionAcceptedWorkspaceRef(atFile ? sessionId : null, scope)?.rootPath;
    const sessionRoot = useWorkspaceScopeForSession(atFile ? sessionId : null, serverId, { includeOffline: true })?.rootPath;
    const asks = useStorage(state => {
        const session = selectHomeQualifiedSession(state, sessionId, serverId, accountServerId);
        if (!session) return false;
        const pending = derivePendingRequestFlagsFromSession(session);
        return pending.hasPendingPermissionRequests || pending.hasPendingUserActionRequests;
    }, { sessions: [sessionId] });
    if (asks) return 'here';
    if (!openApproval) return null;
    if (path === null || approvals.length === 0 || !sessionRoot) return 'here';
    const open = resolveMachineAbsolutePath({ rootPath: sessionRoot, requestPath: path, pathKind: 'workspace_entry' });
    return approvals.some(({ approval }) => {
        const source = readAskedOfficeSource(approval);
        return !source || (source.kind === 'workspaceFile'
            && resolveMachineAbsolutePath({ rootPath: checkoutRoot ?? sessionRoot, requestPath: source.path, pathKind: 'workspace_entry' }) === open);
    }) ? 'here' : 'elsewhere';
}
