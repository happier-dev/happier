import * as React from 'react';
import type { PendingOccurrenceOrder } from '@/activity/presentation/rankPendingOccurrences';

import { applyInboxPendingRequestRead, type InboxSessionPresentation } from '@/activity/presentation/buildInboxSessionPresentation';
import { isHydratedSessionCurrentForListState } from '@/sync/domains/session/hasAuthoritativeSessionRouteData';
import { areSessionAddressesEqual, normalizeSessionAddress, sessionAddressKey } from '@/sync/domains/session/sessionAddress';
import { pendingRequestDetailRevision, usePendingRequestDetails } from './usePendingRequestDetails';

/** Use the existing Inbox membership for demand and fill request details only while it is presented. */
export function useInboxPendingRequests(
    presentation: InboxSessionPresentation,
    enabled: boolean,
    order?: PendingOccurrenceOrder,
): InboxSessionPresentation {
    // The compact row's request observation drives replacement, independent of render and clock ticks.
    const key = React.useMemo(() => {
        if (!enabled || presentation.pendingRequestHydrationTargets.length === 0) return '[]';
        const targets = new Set(presentation.pendingRequestHydrationTargets.map(sessionAddressKey));
        return JSON.stringify(presentation.sessionsNeedingAttention.flatMap(entry => {
            const address = entry.candidate.address;
            if (!address || !targets.has(sessionAddressKey(address))) return [];
            return [[address.serverId, address.sessionId, pendingRequestDetailRevision(entry.candidate.session)]];
        }).sort());
    }, [enabled, presentation]);
    const reads = usePendingRequestDetails(key);

    return React.useMemo(() => {
        if (!enabled || reads.size === 0) return presentation;
        const targets = new Set(presentation.pendingRequestHydrationTargets.map(sessionAddressKey));
        const rows = presentation.sessionsNeedingAttention.map(entry => {
            const { address, presentationSource } = entry.candidate;
            if (!address) return entry;
            const addressKey = sessionAddressKey(address);
            const details = targets.has(addressKey) ? reads.get(addressKey) : undefined;
            if (!details?.binding.isCurrent() || details.revision !== pendingRequestDetailRevision(entry.candidate.session)
                || details.result.kind !== 'available') return entry;
            const { session } = details.result;
            if (!areSessionAddressesEqual(address, normalizeSessionAddress(session.serverId, session.id))
                || !isHydratedSessionCurrentForListState(session, presentationSource ? () => presentationSource.row : undefined)) return entry;
            return applyInboxPendingRequestRead(entry, details.result, order);
        });
        return rows.every((row, index) => row === presentation.sessionsNeedingAttention[index])
            ? presentation : { ...presentation, sessionsNeedingAttention: rows };
    }, [enabled, reads, presentation, order]);
}
