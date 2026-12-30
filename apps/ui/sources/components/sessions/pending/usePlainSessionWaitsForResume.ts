import { peekScopedAccountEncryptionMode, useAccountEncryptionModeRevision } from '@/components/settings/account/useAccountEncryptionMode';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { isSessionAccessOwner } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { useSessionSelector } from '@/sync/store/hooks';

/** Copy for a waiting item whose own Session stayed plain when its Account enabled encryption. */
export function usePlainSessionWaitsForResume(sessionId: string, scope: ServerAccountScope | null): boolean {
    const stoppedPlain = useSessionSelector(scope ? sessionId : '', scope?.serverId,
        session => session !== null && !session.active && session.encryptionMode === 'plain'
            && isSessionAccessOwner(session.access, session.accessLevel));
    useAccountEncryptionModeRevision(stoppedPlain ? scope?.serverId : null);
    return stoppedPlain && scope !== null && peekScopedAccountEncryptionMode(scope) === 'e2ee';
}
