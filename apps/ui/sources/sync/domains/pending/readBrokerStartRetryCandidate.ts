import { PROVIDER_REJECTED_BEFORE_ACCEPTANCE } from '@happier-dev/protocol/sessions/messages/pendingDeliveryBlockedReason';

import { SESSION_OWNER_METADATA_PROJECTION } from '@/sync/domains/session/readSessionOwnerMetadataView';
import type { PendingMessage, Session } from '@/sync/domains/state/storageTypes';

export function isRetainedBrokerStartInput(
    message: PendingMessage,
    session: Partial<Pick<Session, typeof SESSION_OWNER_METADATA_PROJECTION>> | null | undefined,
): boolean {
    const launch = session?.[SESSION_OWNER_METADATA_PROJECTION]?.ownerMetadata.runtime?.cloudBrokerStartLaunchV1;
    return message.source === 'server_pending' && !message.recipient && launch?.localId === message.localId;
}

/** Offer a fresh signed check only for the retained Start. The Broker decides whether it can run. */
export function canRequestBrokerStartRetry(
    message: PendingMessage,
    session: Partial<Pick<Session, typeof SESSION_OWNER_METADATA_PROJECTION>> | null | undefined,
): boolean {
    const launch = session?.[SESSION_OWNER_METADATA_PROJECTION]?.ownerMetadata.runtime?.cloudBrokerStartLaunchV1;
    return isRetainedBrokerStartInput(message, session) && message.pendingDeliveryStatus === 'blocked' && (
            message.pendingDeliveryBlockedReason === PROVIDER_REJECTED_BEFORE_ACCEPTANCE
            || message.pendingDeliveryBlockedReason === 'delivery_outcome_uncertain'
                && launch?.expiresAt !== undefined && launch.expiresAt <= Date.now()
        );
}
