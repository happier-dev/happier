import type { Session } from '@/sync/domains/state/storageTypes';
import { useSessionSelector } from '@/sync/domains/state/storage';
import { isSessionAccessRecipient } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { useHomeAccountDisplayName } from '@/components/account/useHomeAccountProfiles';
import { t } from '@/text';

function selectRecipientOwnerAccountId(session: Session | null): string | null {
    if (!session || !isSessionAccessRecipient(session.access, session.accessLevel)) return null;
    return session.ownerAccountId ?? session.owner ?? '';
}

/** Explain a missing Ask using the Session row already available on its Home. */
export function useApprovalSessionOwnerOnlyMessage(
    sessionId: string | null | undefined,
    serverId: string | null | undefined,
): string | null {
    const ownerAccountId = useSessionSelector(serverId ? sessionId ?? '' : '', serverId, selectRecipientOwnerAccountId);
    const name = useHomeAccountDisplayName(serverId, ownerAccountId);
    return ownerAccountId === null ? null : name ? t('status.approvalOwnerOnlyNamed', { name }) : t('status.approvalOwnerOnly');
}
