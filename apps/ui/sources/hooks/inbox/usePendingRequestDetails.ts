import * as React from 'react';

import { sessionAddressKey } from '@/sync/domains/session/sessionAddress';
import { useServerCredentialAccountScopeBindings, normalizeCredentialScopeServerId, type ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { readPendingNavigationDetailsBySessionId, type PendingNavigationDetailsResult } from '@/sync/ops/sessionPendingNavigationDetails';
import type { SessionPresentationRecord } from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';
import { fireAndForget } from '@/utils/system/fireAndForget';

export type PendingRequestDetailTarget = readonly [serverId: string, sessionId: string, revision: string];

export function pendingRequestDetailRevision(session: Pick<SessionPresentationRecord, 'agentStateVersion' | 'pendingRequestObservedAt'>): string {
    return JSON.stringify([session.agentStateVersion, session.pendingRequestObservedAt]);
}

type PresentedRequestRead = Readonly<{
    binding: ServerCredentialAccountScopeBinding;
    revision: string;
    result: PendingNavigationDetailsResult;
}>;
const NO_READS: ReadonlyMap<string, PresentedRequestRead> = new Map();

/** Demand explicit Session details in one read per credential binding and observation. */
export function usePendingRequestDetails(key: string, admittedBindings?: ReadonlyMap<string, ServerCredentialAccountScopeBinding>) {
    const homes = React.useMemo(() => (JSON.parse(key) as readonly PendingRequestDetailTarget[]).map(([home]) => home), [key]);
    const ownBindings = useServerCredentialAccountScopeBindings(admittedBindings ? [] : homes);
    const bindings = admittedBindings ?? ownBindings;
    // Retain only the facts currently presented. Changes to one row supersede
    // its revision and leave the other visible, settled rows in place.
    const currentReads = React.useRef(NO_READS);
    const [reads, setReads] = React.useState(NO_READS);
    React.useEffect(() => {
        const groups = new Map<ServerCredentialAccountScopeBinding, PendingRequestDetailTarget[]>();
        const retained = new Map<string, PresentedRequestRead>();
        const identities: readonly PendingRequestDetailTarget[] = JSON.parse(key);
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
            }), { tag: 'Activity.pendingRequestDetails.read' });
            return () => { controller.abort(); retirement.dispose(); };
        });
        return () => { for (const dispose of stop) dispose(); };
    }, [key, bindings]);

    return reads;
}
