import * as React from 'react';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import type { Session } from '@/sync/domains/state/storageTypes';
import { useSessionSelector } from '@/sync/domains/state/storage';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { projectUiSessionAwareness } from '@/sync/domains/session/awareness/sessionAwareness';
import { isSessionAwarenessContentReadableV1 } from '@happier-dev/protocol/sessions/awareness/availability';
import { isVoiceConversationCustodySessionMetadata } from '@/voice/persistence/voiceConversationSystemSessionLookup';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';

export type VoiceHistoryPendingRecovery = Readonly<{
    address: SessionAddress;
    openAction: Readonly<{ actionId: 'workspace.tabs.open'; input: Readonly<{ href: string }> }>;
}>;

/**
 * History borrows the exact conversation/request address from its binding, independently of
 * the person-facing coding target. Only that Session's pushed summary is needed here; opening
 * the incumbent Session route lets Pending load its own rows and recovery Actions on demand.
 */
function isVoiceHistoryPendingRecoveryAvailable(address: SessionAddress | null, session: Session | null): boolean {
    if (!address || !session
        || !isVoiceConversationCustodySessionMetadata(readSessionOwnerMetadataView(session))) return false;
    const awareness = projectUiSessionAwareness(session, Date.now(), { includeTitle: false, includeWorkspace: false });
    // This is the shared owner's already-classified fact, including when a failure or real
    // request owns the primary word. History never classifies or replays individual inputs.
    return isSessionAwarenessContentReadableV1(awareness.encryption)
        && awareness.operational.reasons.includes('blocked_input');
}

function buildVoiceHistoryPendingRecovery(address: SessionAddress): VoiceHistoryPendingRecovery {
    return { address, openAction: { actionId: 'workspace.tabs.open', input: {
        href: buildScopedSessionRouteHref({ sessionId: address.sessionId, serverId: address.serverId }),
    } } };
}

export function readVoiceHistoryPendingRecovery(address: SessionAddress | null, session: Session | null): VoiceHistoryPendingRecovery | null {
    if (!address || !isVoiceHistoryPendingRecoveryAvailable(address, session)) return null;
    return buildVoiceHistoryPendingRecovery(address);
}

export function useVoiceHistoryPendingRecovery(address: SessionAddress | null): VoiceHistoryPendingRecovery | null {
    const canRecover = useSessionSelector(
        address?.sessionId ?? '',
        address?.serverId,
        React.useCallback(
            (session: Session | null) => isVoiceHistoryPendingRecoveryAvailable(address, session),
            [address],
        ),
    );
    return React.useMemo(
        () => (address && canRecover ? buildVoiceHistoryPendingRecovery(address) : null),
        [address, canRecover],
    );
}
