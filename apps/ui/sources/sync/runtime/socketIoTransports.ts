import { config } from '@/config';

export type SocketIoTransportOptions = Readonly<{
    transports: string[];
    engineOptions?: Readonly<{ tryAllTransports: true }>;
}>;

export function resolveSocketIoTransports(): string[] | undefined {
    if (config.socketForceWebsocketOnly) return ['websocket'];
    // Legacy callers that do not pass `engineOptions` (such as `tryAllTransports`) keep Engine.IO's
    // default polling-first behavior so proxies that block WebSocket upgrades never fail closed.
    return undefined;
}

export function resolveSocketIoTransportsForCarrier(
    carrier: 'https' | 'iroh' | undefined,
    fallback: string[] | undefined = resolveSocketIoTransports(),
): string[] | undefined {
    return carrier === 'iroh' ? ['websocket'] : fallback;
}

/**
 * Canonical v0.3 Socket.IO transport options: connect WebSocket-first to skip HTTP long-polling
 * handshakes while setting `tryAllTransports: true` so Engine.IO automatically falls back to
 * HTTP long-polling when a corporate proxy or gateway refuses WebSocket upgrades.
 */
export function resolveSocketIoTransportOptions(): SocketIoTransportOptions {
    if (config.socketForceWebsocketOnly) {
        return { transports: ['websocket'] };
    }
    return {
        transports: ['websocket', 'polling'],
        engineOptions: { tryAllTransports: true },
    };
}

export function resolveSocketIoTransportOptionsForCarrier(
    carrier: 'https' | 'iroh' | undefined,
): SocketIoTransportOptions {
    if (carrier === 'iroh') {
        return { transports: ['websocket'] };
    }
    return resolveSocketIoTransportOptions();
}
