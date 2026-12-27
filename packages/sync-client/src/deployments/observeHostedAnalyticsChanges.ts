import {
  HOSTED_ANALYTICS_CHANGED_EVENT_V1, HOSTED_ANALYTICS_WATCH_EVENT_V1, HostedAnalyticsChangedV1Schema,
  HostedAnalyticsWatchResultV1Schema, type HostedAnalyticsSourceAddressV1,
} from '@happier-dev/protocol/deployments/hostedAnalyticsQueryV1';

import { emitWithAckCancellable } from '../rpc/callSocketRpc.js';

type WatchEvent = typeof HOSTED_ANALYTICS_WATCH_EVENT_V1;
type ListenEvent = 'connect' | typeof HOSTED_ANALYTICS_CHANGED_EVENT_V1;
type WatchSocket = Parameters<typeof emitWithAckCancellable<unknown, WatchEvent>>[0]['socket'] & {
  on(event: ListenEvent, listener: (payload: unknown) => void): unknown;
  off(event: ListenEvent, listener: (payload: unknown) => void): unknown;
};

/** Match notifications to the admitted partition and renew the watch on the transport's reconnect. */
export function bindHostedAnalyticsChanges({
  socket, socketId, source, subscriptionId, signal, timeoutMs, isCurrent, invalidate, onWatchResult,
}: Readonly<{
  socket: WatchSocket;
  socketId(): string | null | undefined;
  source: HostedAnalyticsSourceAddressV1;
  subscriptionId: string;
  signal: AbortSignal;
  timeoutMs?: number;
  isCurrent(): boolean;
  invalidate(): void;
  onWatchResult?(failure: string | null, retry: () => void): void;
}>) {
  const address = { v: 1, subscriptionId, ...source } as const;
  let declaredSocketId: string | undefined;
  let requestedSocketId: string | undefined;
  let disposed = false;
  const current = () => !disposed && !signal.aborted && isCurrent();
  const receive = (payload: unknown) => {
    const notice = HostedAnalyticsChangedV1Schema.safeParse(payload);
    if (current() && notice.success && notice.data.subscriptionId === subscriptionId) invalidate();
  };
  const declare = () => {
    const id = socketId();
    if (!current() || !id || id === declaredSocketId) return;
    declaredSocketId = id;
    requestedSocketId = id;
    void emitWithAckCancellable({
      socket, event: HOSTED_ANALYTICS_WATCH_EVENT_V1, payload: { ...address, active: true },
      signal, timeoutMs, cancelIssuedRequest: false,
    }).then(raw => HostedAnalyticsWatchResultV1Schema.parse(raw))
      .catch(() => ({ ok: false as const, code: 'hosted_analytics_watch_unavailable' }))
      .then(result => {
        if (!current() || socketId() !== id) return;
        if (!result.ok) declaredSocketId = undefined;
        onWatchResult?.(result.ok ? null : result.code, declare);
        invalidate();
      }).catch(() => undefined);
  };
  socket.on(HOSTED_ANALYTICS_CHANGED_EVENT_V1, receive);
  socket.on('connect', declare);
  return {
    declare,
    dispose() {
      if (disposed) return;
      disposed = true;
      socket.off('connect', declare);
      socket.off(HOSTED_ANALYTICS_CHANGED_EVENT_V1, receive);
      if (socket.connected && requestedSocketId && requestedSocketId === socketId()) {
        socket.emit(HOSTED_ANALYTICS_WATCH_EVENT_V1, { ...address, active: false });
      }
    },
  };
}
