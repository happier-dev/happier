import * as React from 'react';
import type { PendingOccurrenceOrder } from '@/activity/presentation/rankPendingOccurrences';

import { applyInboxPendingRequestRead, type InboxSessionAttentionEntry, type InboxSessionPresentation } from '@/activity/presentation/buildInboxSessionPresentation';
import { isHydratedSessionCurrentForListState } from '@/sync/domains/session/hasAuthoritativeSessionRouteData';
import { areSessionAddressesEqual, normalizeSessionAddress, sessionAddressKey } from '@/sync/domains/session/sessionAddress';
import { useServerCredentialAccountScopeBindings, normalizeCredentialScopeServerId, type ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { readPendingNavigationDetailsBySessionId, type PendingNavigationDetailsResult } from '@/sync/ops/sessionPendingNavigationDetails';
import { fireAndForget } from '@/utils/system/fireAndForget';

type PresentedRequestRead = Readonly<{
    binding: ServerCredentialAccountScopeBinding;
    revision: string;
    result: PendingNavigationDetailsResult;
}>;
const NO_HOMES: readonly string[] = [];
const NO_READS: ReadonlyMap<string, PresentedRequestRead> = new Map();

function requestRevision({ candidate }: Pick<InboxSessionAttentionEntry, 'candidate'>): string {
    const { session } = candidate;
    return JSON.stringify([session.agentStateVersion, session.pendingRequestObservedAt]);
}

/** Use the existing Inbox membership for demand and fill request details only while it is presented. */
export function useInboxPendingRequests(
    presentation: InboxSessionPresentation,
    enabled: boolean,
    order?: PendingOccurrenceOrder,
): InboxSessionPresentation {
    const homes = React.useMemo(() => enabled ? presentation.pendingRequestHydrationTargets.map(address => address.serverId) : NO_HOMES,
        [enabled, presentation.pendingRequestHydrationTargets]);
    const bindings = useServerCredentialAccountScopeBindings(homes);
    // The compact row's request observation drives replacement, independent of render and clock ticks.
    const key = React.useMemo(() => {
        if (!enabled || presentation.pendingRequestHydrationTargets.length === 0) return '[]';
        const targets = new Set(presentation.pendingRequestHydrationTargets.map(sessionAddressKey));
        return JSON.stringify(presentation.sessionsNeedingAttention.flatMap(entry => {
            const address = entry.candidate.address;
            if (!address || !targets.has(sessionAddressKey(address))) return [];
            return [[address.serverId, address.sessionId, requestRevision(entry)]];
        }).sort());
    }, [enabled, presentation]);
    // Retain only the facts currently presented. Changes to one row supersede
    // its revision and leave the other visible, settled rows in place.
    const currentReads = React.useRef(NO_READS);
    const [reads, setReads] = React.useState(NO_READS);
    React.useEffect(() => {
        const groups = new Map<ServerCredentialAccountScopeBinding, Array<readonly [string, string, string]>>();
        const retained = new Map<string, PresentedRequestRead>();
        const identities: readonly (readonly [string, string, string])[] = JSON.parse(key);
        for (const [serverId, sessionId, revision] of identities) {
            const binding = bindings.get(normalizeCredentialScopeServerId(serverId));
            if (!binding?.isCurrent()) continue;
            const addressKey = sessionAddressKey({ serverId, sessionId });
            const existing = currentReads.current.get(addressKey);
            if (existing?.binding === binding && existing.revision === revision) {
                retained.set(addressKey, existing);
                continue;
            }
            const group = groups.get(binding) ?? [];
            group.push([serverId, sessionId, revision]);
            groups.set(binding, group);
        }
        const publish = (next: ReadonlyMap<string, PresentedRequestRead>) => {
            currentReads.current = next;
            setReads(next);
        };
        if (retained.size !== currentReads.current.size) publish(retained.size === 0 ? NO_READS : retained);
        const stop = [...groups].map(([binding, addresses]) => {
            const controller = new AbortController();
            const retirement = binding.onRetire(() => controller.abort());
            fireAndForget(readPendingNavigationDetailsBySessionId(binding.serverId,
                addresses.map(([, id]) => id), binding.scope, { signal: controller.signal }).then(results => {
                if (controller.signal.aborted || !binding.isCurrent()) return;
                const next = new Map(currentReads.current);
                for (const [serverId, sessionId, revision] of addresses) {
                    const result = results.get(sessionId);
                    if (result) next.set(sessionAddressKey({ serverId, sessionId }), { binding, revision, result });
                }
                publish(next);
            }), { tag: 'Inbox.pendingRequests.read' });
            return () => { controller.abort(); retirement.dispose(); };
        });
        return () => { for (const dispose of stop) dispose(); };
    }, [key, bindings]);

    return React.useMemo(() => {
        if (!enabled || reads.size === 0) return presentation;
        const targets = new Set(presentation.pendingRequestHydrationTargets.map(sessionAddressKey));
        const rows = presentation.sessionsNeedingAttention.map(entry => {
            const { address, presentationSource } = entry.candidate;
            if (!address) return entry;
            const addressKey = sessionAddressKey(address);
            const details = targets.has(addressKey) ? reads.get(addressKey) : undefined;
            if (!details?.binding.isCurrent() || details.revision !== requestRevision(entry)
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
