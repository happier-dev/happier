import type { Session } from '@/sync/domains/state/storageTypes';
import { useSessionSelector } from '@/sync/domains/state/storage';
import { isSessionAccessRecipient } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { formatAccountDisplayName } from '@/sync/domains/account/formatAccountDisplayName';
import { t } from '@/text';

function selectRecipientOwnerName(session: Session | null): string | null {
    if (!session || !isSessionAccessRecipient(session.access, session.accessLevel)) return null;
    const profile = session.ownerProfile;
    return profile ? formatAccountDisplayName({
        name: [profile.firstName, profile.lastName].filter(Boolean).join(' '),
        username: profile.username,
    }) ?? '' : '';
}

/** Explain a missing Ask using the Session row already available on its Home. */
export function useApprovalSessionOwnerOnlyMessage(
    sessionId: string | null | undefined,
    serverId: string | null | undefined,
): string | null {
    const name = useSessionSelector(serverId ? sessionId ?? '' : '', serverId, selectRecipientOwnerName);
    return name === null ? null : name ? t('status.approvalOwnerOnlyNamed', { name }) : t('status.approvalOwnerOnly');
}
