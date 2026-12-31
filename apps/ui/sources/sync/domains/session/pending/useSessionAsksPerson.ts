import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useStorage } from '@/sync/domains/state/storage';
import { useSessionOpenApproval } from '@/sync/store/hooks';

import { selectHomeQualifiedSession } from '../selectHomeQualifiedSession';
import { derivePendingRequestFlagsFromSession } from './listPendingSessionRequests';

/** Whether this Session waits for the person: a question inside it, or an approval, which lies beside it. */
export function useSessionAsksPerson(sessionId: string, serverId: string | null): boolean {
    const accountServerId = useServerCredentialAccountScopeBinding(serverId).binding?.scope.serverId;
    const openApproval = useSessionOpenApproval(serverId, sessionId);
    const asks = useStorage(state => {
        const session = selectHomeQualifiedSession(state, sessionId, serverId, accountServerId);
        if (!session) return false;
        const pending = derivePendingRequestFlagsFromSession(session);
        return pending.hasPendingPermissionRequests || pending.hasPendingUserActionRequests;
    }, { sessions: [sessionId] });
    return openApproval !== null || asks;
}
