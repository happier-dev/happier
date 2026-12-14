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
  socket, socketId, source, subscriptionId, signal, timeoutMs, isCurrent, invalidate,
}: Readonly<{
  socket: WatchSocket;
  socketId(): string | null | undefined;
  source: HostedAnalyticsSourceAddressV1;
  subscriptionId: string;
  signal: AbortSignal;
  timeoutMs?: number;
  isCurrent(): boolean;
  invalidate(): void;
}>) {
  const address = { v: 1, subscriptionId, ...source } as const;
  let declaredSocketId: string | undefined;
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
    void emitWithAckCancellable({
      socket, event: HOSTED_ANALYTICS_WATCH_EVENT_V1, payload: { ...address, active: true },
      signal, timeoutMs, cancelIssuedRequest: false,
    }).then(raw => {
      // The read carries any typed source refusal to the surface.
      HostedAnalyticsWatchResultV1Schema.parse(raw);
    }).catch(() => undefined).then(() => {
      if (current() && socketId() === id) invalidate();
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
      if (socket.connected && declaredSocketId && declaredSocketId === socketId()) {
        socket.emit(HOSTED_ANALYTICS_WATCH_EVENT_V1, { ...address, active: false });
      }
    },
  };
}
