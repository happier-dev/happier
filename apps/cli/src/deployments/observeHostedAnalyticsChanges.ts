import { randomUUID } from 'node:crypto';
import type { HostedAnalyticsSourceAddressV1 } from '@happier-dev/protocol/deployments/hostedAnalyticsQueryV1';
import { bindHostedAnalyticsChanges } from '@happier-dev/sync-client';

import { observeSessionSocketEvents } from '@/session/transport/socket/sessionSocketAgentState';

export function observeHostedAnalyticsChanges(input: Readonly<{
    account: { token: string; serverUrl: string };
    source: HostedAnalyticsSourceAddressV1;
    signal: AbortSignal;
    invalidate(): void;
    retire(): void;
}>) {
    const subscriptionId = randomUUID();
    return observeSessionSocketEvents({ ...input.account, scope: 'user' }, {
        bindSocket(socket) {
            const watch = bindHostedAnalyticsChanges({
                socket: socket as Parameters<typeof bindHostedAnalyticsChanges>[0]['socket'],
                socketId: () => socket.id, source: input.source,
                subscriptionId, signal: input.signal, isCurrent: () => !input.signal.aborted,
                invalidate: input.invalidate,
            });
            watch.declare();
            return watch.dispose;
        },
        onError: input.retire,
    });
}
