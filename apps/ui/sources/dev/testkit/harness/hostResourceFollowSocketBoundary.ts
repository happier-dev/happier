import { vi } from 'vitest';
import type { Socket } from 'socket.io-client';
import { DaemonPluginUiResourceWatchNextResponseSchema, DaemonPluginUiResourceWatchOpenResponseSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionResponseEnvelopeV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SOCKET_RPC_EVENTS, SocketRpcContinuationDeliveryV1Schema } from '@happier-dev/protocol/socketRpc';
import { configureConnectedServerSocketBoundary } from './serverAccountConnectionHarness';

const originalEmit = new WeakMap<Socket, Socket['emit']>();

/** One finite Resource page, in the wire form the daemon's follow stream carries. */
export type HostResourceFollowPage = Readonly<{ contentType: string; digest: string; bytesBase64: string }>;

/**
 * The receiving daemon's side of an admitted host Resource follow (`daemon.plugin_ui.host_resource_follow`).
 *
 * The client carries the follow over an ephemeral Home socket call with a continuation feed: the daemon answers the
 * watch-open as the first frame, supplies the finite baseline for an admitted host Resource as the first `pages`
 * event, then pushes `invalidated` events until the client cancels. Frames are validated with the protocol's own
 * schemas, and the call's final acknowledgement is the Action response the client reads after cancellation.
 * Home HTTP (mint, finite reads) stays the suite's own boundary; this is only the socket half.
 */
export function createHostResourceFollowSocketBoundary(params: Readonly<{
    /** The finite baseline the first follow stream supplies (the current page of the Resource). */
    readBaseline(): HostResourceFollowPage;
}>) {
    const live = new Map<string, Readonly<{ subscriptionId: string; push(event: unknown): void; close(): void }>>();
    let opened = 0;
    return {
        /** Pass to `installDisconnectedServerSocketBoundary`. */
        configure(socket: Socket): void {
            configureConnectedServerSocketBoundary(socket);
            vi.spyOn(socket, 'timeout').mockReturnValue(socket);
            // A retained pooled socket is configured again when a later fixture answers it: wrap the real emit once.
            const emit = originalEmit.get(socket) ?? socket.emit.bind(socket);
            originalEmit.set(socket, emit);
            vi.spyOn(socket, 'emit').mockImplementation(((event: string, ...args: unknown[]) => {
                const cancelled = event === SOCKET_RPC_EVENTS.CANCEL && args[0] && typeof args[0] === 'object' ? Reflect.get(args[0], 'requestId') : undefined;
                if (typeof cancelled === 'string') live.get(cancelled)?.close();
                return (emit as (...input: unknown[]) => Socket)(event, ...args);
            }) as typeof socket.emit);
            vi.spyOn(socket, 'emitWithAck').mockImplementation((async (event: string, payload: unknown) => {
                if (event !== SOCKET_RPC_EVENTS.CALL) return { ok: true };
                const call = payload as { method: string; params: unknown; requestId?: string; continuation?: true };
                if (!call.method.endsWith(`:${RPC_METHODS.DAEMON_PLUGIN_UI_HOST_RESOURCE_FOLLOW}`) || !call.requestId || !call.continuation) {
                    throw new Error(`Unexpected Machine RPC ${call.method}`);
                }
                const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(call.params);
                if (!request.executionAuthorization) throw new Error('Unexpected Machine RPC without an execution authorization');
                const actionId = request.executionAuthorization.binding.actionId;
                const requestId = call.requestId;
                const subscriptionId = readSubscriptionId(call.params);
                const response = (result: unknown) => ExternalActionResponseEnvelopeV1Schema.parse({
                    v: 1, actionId, requestId: request.envelope.requestId, execution: { ok: true, result } });
                const deliver = (frame: Record<string, unknown>) => {
                    const delivery = SocketRpcContinuationDeliveryV1Schema.parse({ requestId, ...frame });
                    for (const listener of socket.listeners(SOCKET_RPC_EVENTS.CONTINUATION)) listener(delivery);
                };
                let sequence = 0;
                const send = (result: unknown) => deliver({ senderSocketId: 'daemon-socket', callId: (++sequence).toString(16).padStart(32, '0'),
                    params: response(result) });
                const baseline = params.readBaseline();
                const finished = new Promise<unknown>(resolve => {
                    live.set(requestId, { subscriptionId,
                        push: event => send(DaemonPluginUiResourceWatchNextResponseSchema.parse({ ok: true, status: 'event', event })),
                        close: () => { live.delete(requestId); resolve(response({ ok: true, status: 'idle' })); },
                    });
                });
                opened += 1;
                deliver({ selectedSocketId: 'daemon-socket' });
                send(DaemonPluginUiResourceWatchOpenResponseSchema.parse({ ok: true, subscriptionId, digest: baseline.digest }));
                live.get(requestId)!.push({ version: 1, kind: 'pages', subscriptionId, pages: [baseline] });
                return { ok: true, result: await finished };
            }) as typeof socket.emitWithAck);
        },
        /** The daemon pushes a change of the followed Resource to every open follow stream. */
        invalidate(digest: string): void {
            for (const stream of live.values()) stream.push({ version: 1, kind: 'invalidated', subscriptionId: stream.subscriptionId, digest });
        },
        /** Follow streams opened so far, across every socket. */
        get opened(): number { return opened; },
    };
}

function readSubscriptionId(value: unknown): string {
    const found = /"subscriptionId":"([^"]+)"/u.exec(JSON.stringify(value))?.[1];
    if (!found) throw new Error('Host Resource follow request carries no subscription id');
    return found;
}
