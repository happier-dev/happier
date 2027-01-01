import type { Socket } from 'socket.io-client';
import type { ManagedConnectionTransport } from '@happier-dev/connection-supervisor';
import { emitWithAckCancellable } from '@happier-dev/sync-client';
import { SESSION_CONSUMPTION_REPLACE_EVENT, SessionConsumptionReplaceAckV1Schema, type SessionConsumptionReplaceV1 } from '@happier-dev/protocol/sessions';
import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import { fireAndForget } from '@/utils/system/fireAndForget';

const sessionConsumptionReplaceAckAnswer = answerReader(SessionConsumptionReplaceAckV1Schema);

/** The connection-local declaration boundary, shared by managed sync and scoped Session consumers. */
export async function replaceSessionConsumption(input: Readonly<{
    socket: Parameters<typeof emitWithAckCancellable>[0]['socket'];
    declaration: SessionConsumptionReplaceV1;
    signal: AbortSignal;
}>): Promise<Readonly<{
    liveSessionIds: readonly string[];
    fullyAdmitted: boolean;
}>> {
    const declare = async (payload: SessionConsumptionReplaceV1) => sessionConsumptionReplaceAckAnswer.safeParse(
        await emitWithAckCancellable({ socket: input.socket, event: SESSION_CONSUMPTION_REPLACE_EVENT,
            payload, timeoutMs: null, signal: input.signal }),
    );
    let parsed = await declare(input.declaration);
    if (input.declaration.latestMessageSessionIds?.length && parsed.success && !parsed.data.ok && parsed.data.error === 'invalid_request') {
        // Older Homes reject unknown fields. Keep existing transcript consumption available.
        const { latestMessageSessionIds: _latestMessages, ...releasedDeclaration } = input.declaration;
        parsed = await declare(releasedDeclaration);
    }
    if (!parsed.success) throw new Error('session_consumption_invalid_ack');
    if (!parsed.data.ok) throw new Error(`session_consumption_${parsed.data.error}`);
    const requestedLive = new Set(input.declaration.liveSessionIds);
    const liveSessionIds = parsed.data.liveSessionIds.filter(id => requestedLive.has(id));
    const admittedLive = new Set(liveSessionIds);
    const admittedDurable = new Set(parsed.data.durableSessionIds);
    return {
        liveSessionIds,
        fullyAdmitted: input.declaration.liveSessionIds.every(id => admittedLive.has(id))
            && input.declaration.durableSessionIds.every(id => admittedDurable.has(id)),
    };
}

/** Captures the authenticated transport lifetime; replacement disposes every source subscription. */
export function attachManagedSessionConsumptionSocket(input: Readonly<{
    serverId: string;
    socket: Socket;
    transport: Pick<ManagedConnectionTransport, 'isConnected' | 'onConnected' | 'onDisconnected'>;
    onLiveConsumptionAdmitted?: (sessionIds: readonly string[]) => void;
}>): () => void {
    let disposed = false;
    let detach: (() => void) | undefined;
    const fail = (error: unknown) => {
        if (disposed) return;
        const failure = error instanceof Error ? error : new Error('session_consumption_unavailable');
        console.warn('[session-consumption]', failure.message);
    };
    // Keep socket construction out of the storage/Voice/sync module cycle.
    fireAndForget(import('./sessionLiveConsumption').then(({ createSessionConsumptionProjection }) => {
        if (disposed) return;
        const projection = createSessionConsumptionProjection(input.serverId);
        let controller = new AbortController();
        let request = 0;
        let projectionSendQueued = false;
        let admittedLive = new Set<string>();
        const send = () => {
            projectionSendQueued = false;
            if (disposed || !input.transport.isConnected()) return;
            const declaration = projection.read();
            const requestId = ++request;
            const signal = controller.signal;
            const isCurrent = () => !disposed && !signal.aborted && requestId === request
                && input.transport.isConnected() && declaration === projection.read();
            fireAndForget((async () => {
                const result = await replaceSessionConsumption({ socket: input.socket, declaration, signal });
                if (!isCurrent()) return;
                const next = new Set(result.liveSessionIds);
                const increased = [...next].filter(id => !admittedLive.has(id));
                admittedLive = next;
                if (increased.length > 0) input.onLiveConsumptionAdmitted?.(increased);
                if (!result.fullyAdmitted) {
                    fail(new Error('session_consumption_partial_admission'));
                }
            })(), { onError: error => { if (isCurrent()) fail(error); } });
        };
        const disconnected = () => {
            ++request;
            controller.abort();
            controller = new AbortController();
            admittedLive.clear();
        };
        const offProjection = projection.subscribe(() => {
            if (projectionSendQueued) return;
            projectionSendQueued = true;
            // A route commit can release the origin and activate the target in
            // one turn. Send the settled demand instead of the intermediate set.
            queueMicrotask(() => { if (projectionSendQueued) send(); });
        });
        const offConnected = input.transport.onConnected(send);
        const offDisconnected = input.transport.onDisconnected(disconnected);
        detach = () => { disconnected(); offProjection(); offConnected(); offDisconnected(); projection.dispose(); };
        send();
    }), { onError: fail });
    return () => { disposed = true; detach?.(); };
}
