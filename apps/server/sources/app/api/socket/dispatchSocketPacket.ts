import type { Socket } from 'socket.io';
import { RPC_ERROR_CODES, RPC_ERROR_MESSAGES } from '@happier-dev/protocol/rpcErrors';
import { readRuntimeHomeBaseEnv } from '@/app/home/settings/startupHomeEnv';
import { withWebLatencyProducerTrace } from '@/utils/webLatencyTrace';

/** Called only after connect admission has installed the socket's handlers. */
export function dispatchSocketPacket(socket: Pick<Socket, 'listenerCount'>, packet: unknown[], next: () => void): void {
    const method = packet[0];
    if (typeof method !== 'string') {
        next();
        return;
    }
    const acknowledge = packet[packet.length - 1];
    const hasAck = typeof acknowledge === 'function';
    const traceEnabled = (readRuntimeHomeBaseEnv() ?? process.env).HAPPIER_WEB_LATENCY_TRACE === '1';
    if (!hasAck && !traceEnabled) {
        next();
        return;
    }
    const listeners = socket.listenerCount(method);
    if (hasAck && listeners === 0) {
        acknowledge({ ok: false, error: RPC_ERROR_MESSAGES.METHOD_NOT_FOUND,
            errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND, method });
        return;
    }
    if (traceEnabled && listeners > 0) {
        // Socket.IO schedules the handler from next(); retain its producer root
        // through that continuation without recording packet contents.
        withWebLatencyProducerTrace(`producer.socket.${method}`, next);
    } else {
        next();
    }
}
