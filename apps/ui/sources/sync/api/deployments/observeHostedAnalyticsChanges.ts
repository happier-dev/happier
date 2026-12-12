import {
  HOSTED_ANALYTICS_CHANGED_EVENT_V1, HOSTED_ANALYTICS_WATCH_EVENT_V1, HostedAnalyticsChangedV1Schema,
  HostedAnalyticsWatchResultV1Schema,
} from '@happier-dev/protocol/deployments/hostedAnalyticsQueryV1';
import { emitWithAckCancellable } from '@happier-dev/sync-client';

import { randomUUID } from '@/platform/randomUUID';
import { apiSocket } from '@/sync/api/session/apiSocket';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { serverFetch } from '@/sync/http/client';
import { createEphemeralServerSocketClient } from '@/sync/runtime/orchestration/serverScopedRpc/createEphemeralServerSocketClient';
import { createScopedSocketConnectParams } from '@/sync/runtime/orchestration/serverScopedRpc/createScopedSocketConnectParams';
import { runWithServerRequestAuthorityForServerAccountScope } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { fireAndForget } from '@/utils/system/fireAndForget';

/** Re-read the selected source once after subscription or reconnect, then only on committed changes. */
export function observeHostedAnalyticsChanges(input: Readonly<{
  lifetime: ServerAccountScopeLifetime;
  serverId: string;
  environmentId: string;
}>, invalidate: () => void): () => void {
  const controller = new AbortController();
  const signal = controller.signal;
  const { lifetime } = input;
  const scope = lifetime.scope;
  const address = { v: 1, subscriptionId: randomUUID(), serverId: input.serverId, environmentId: input.environmentId } as const;
  let release: (() => void) | undefined;
  const current = () => !signal.aborted && lifetime.isCurrent();
  const close = () => {
    try { release?.(); }
    finally { controller.abort(); }
  };
  const retirement = lifetime.onRetire(close);
  fireAndForget(runWithServerRequestAuthorityForServerAccountScope({ scope, activeRequest: serverFetch, signal }, async authority => {
    const connection = createScopedSocketConnectParams(authority.context, authority.transferCarrierCustody);
    const socket = await createEphemeralServerSocketClient({ ...connection, signal });
    if (!current()) { socket.disconnect(); return; }
    let declaredSocketId = '';
    const receive = (payload: unknown) => {
      const notice = HostedAnalyticsChangedV1Schema.safeParse(payload);
      if (current() && notice.success && notice.data.subscriptionId === address.subscriptionId) invalidate();
    };
    const declare = () => {
      const socketId = socket.getSocketId();
      if (!current() || !socketId || socketId === declaredSocketId) return;
      declaredSocketId = socketId;
      fireAndForget(emitWithAckCancellable({
        socket, event: HOSTED_ANALYTICS_WATCH_EVENT_V1, payload: { ...address, active: true },
        signal, timeoutMs: connection.timeoutMs, cancelIssuedRequest: false,
      }).then(raw => {
        if (!current() || socket.getSocketId() !== socketId) return;
        // The same query carries a denied watch's typed source error to the surface.
        HostedAnalyticsWatchResultV1Schema.parse(raw);
        invalidate();
      }), { onError: () => { if (current()) invalidate(); } });
    };
    socket.on(HOSTED_ANALYTICS_CHANGED_EVENT_V1, receive);
    socket.on('connect', declare);
    const offFocused = apiSocket.onStatusChange(status => { if (status === 'connected') declare(); });
    release = () => {
      offFocused();
      socket.off('connect', declare);
      socket.off(HOSTED_ANALYTICS_CHANGED_EVENT_V1, receive);
      release = undefined;
      try {
        if (socket.connected) socket.emit(HOSTED_ANALYTICS_WATCH_EVENT_V1, { ...address, active: false });
      } finally {
        socket.disconnect();
      }
    };
    declare();
  }), { onError: () => { if (current()) invalidate(); } });
  return () => { retirement.dispose(); close(); };
}
