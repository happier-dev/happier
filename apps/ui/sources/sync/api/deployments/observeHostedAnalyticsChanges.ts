import { bindHostedAnalyticsChanges } from '@happier-dev/sync-client';
import type { HostedAnalyticsSourceAddressV1 } from '@happier-dev/protocol/deployments/hostedAnalyticsQueryV1';

import { randomUUID } from '@/platform/randomUUID';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { serverFetch } from '@/sync/http/client';
import { createEphemeralServerSocketClient } from '@/sync/runtime/orchestration/serverScopedRpc/createEphemeralServerSocketClient';
import { createScopedSocketConnectParams } from '@/sync/runtime/orchestration/serverScopedRpc/createScopedSocketConnectParams';
import { runWithServerRequestAuthorityForServerAccountScope } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { fireAndForget } from '@/utils/system/fireAndForget';

/** Re-read the selected source once after subscription or reconnect, then only on committed changes. */
export function observeHostedAnalyticsChanges(input: Readonly<HostedAnalyticsSourceAddressV1 & {
  lifetime: ServerAccountScopeLifetime;
  signal?: AbortSignal;
}>, invalidate: () => void,
  onWatchResult?: (failure: string | null, retry: () => void) => void,
): () => void {
  const controller = new AbortController();
  const signal = controller.signal;
  const { lifetime } = input;
  const scope = lifetime.scope;
  const { serverId, environmentId } = input;
  let release: (() => void) | undefined;
  const current = () => !signal.aborted && lifetime.isCurrent();
  const close = () => {
    try { release?.(); }
    finally { controller.abort(); }
  };
  const retirement = lifetime.onRetire(close);
  if (input.signal?.aborted) close();
  else input.signal?.addEventListener('abort', close, { once: true });
  const attach = () => fireAndForget(runWithServerRequestAuthorityForServerAccountScope({
    scope, activeRequest: serverFetch, signal,
  }, async authority => {
    let retired = false;
    const connection = createScopedSocketConnectParams(authority.context, authority.transferCarrierCustody);
    const socket = await createEphemeralServerSocketClient({
      ...connection, signal,
      onCertificateRetired: () => {
        if (retired || !current()) return;
        retired = true;
        release?.();
        attach();
      },
    }).catch((error: unknown) => {
      if (!retired) throw error;
      return null;
    });
    if (!socket) return;
    if (retired || !current()) { socket.disconnect(); return; }
    const watch = bindHostedAnalyticsChanges({
      socket, socketId: () => socket.getSocketId(), source: { serverId, environmentId },
      subscriptionId: randomUUID(), signal, timeoutMs: connection.timeoutMs, isCurrent: current, invalidate, onWatchResult,
    });
    release = () => {
      release = undefined;
      try { watch.dispose(); }
      finally { socket.disconnect(); }
    };
    watch.declare();
  }), { onError: () => {
    if (!current()) return;
    onWatchResult?.('hosted_analytics_watch_unavailable', () => { if (current()) attach(); });
    invalidate();
  } });
  if (current()) attach();
  return () => {
    retirement.dispose();
    input.signal?.removeEventListener('abort', close);
    close();
  };
}
