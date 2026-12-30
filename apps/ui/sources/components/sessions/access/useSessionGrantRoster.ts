import * as React from 'react';
import type { SessionAccessGrantsListResponseV1 } from '@happier-dev/protocol/sessions/access/sessionAccessOperationsV1';

import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { createSessionAccessClient, type SessionAccessRequestOptions } from '@/sync/api/session/sessionAccessApi';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { retainIfEqual } from '@/sync/domains/state/structuralSharing';

import { subscribeSessionAccessChange } from './subscribeSessionAccessChange';

export function readSessionGrantRoster(options: SessionAccessRequestOptions & { sessionId: string }) {
    return createSessionAccessClient(options).list();
}

/** Observe Share's roster while this presentation needs it. */
export function useSessionGrantRoster(input: Readonly<{
    scope: ServerAccountScope | null;
    sessionId: string | null;
    enabled: boolean;
}>): SessionAccessGrantsListResponseV1 | null {
    const { serverId, accountId } = input.scope ?? {};
    const { sessionId } = input;
    const active = useLayoutPresentationActive();
    const target = React.useMemo(() => serverId && accountId && sessionId
        ? { scope: { serverId, accountId }, sessionId }
        : null, [accountId, serverId, sessionId]);
    const [settled, setSettled] = React.useState<{
        target: typeof target;
        roster: SessionAccessGrantsListResponseV1 | null;
    }>();

    React.useEffect(() => {
        if (!input.enabled || !active || !target) return;
        let pending: AbortController | undefined;
        const read = async () => {
            pending?.abort();
            const request = new AbortController();
            pending = request;
            const roster = await readSessionGrantRoster({ ...target, availability: 'available', signal: request.signal }).catch(() => null);
            if (request.signal.aborted) return;
            setSettled(previous => previous?.target === target
                ? retainIfEqual(previous, { target, roster })
                : { target, roster });
        };
        const unsubscribe = subscribeSessionAccessChange(target.scope.serverId, target.sessionId, () => { void read(); });
        void read();
        return () => { unsubscribe(); pending?.abort(); };
    }, [active, input.enabled, target]);

    return input.enabled && settled?.target === target ? settled.roster : null;
}
