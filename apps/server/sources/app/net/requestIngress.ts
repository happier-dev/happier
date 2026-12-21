import type { IncomingMessage } from 'node:http';
import type { Socket } from 'node:net';

/** An ingress label, never an attributed client IP or peer-selected identity. */
export const IROH_REQUEST_IP = 'iroh';

const irohSockets = new WeakSet<object>();
const ingressRequestIps = new WeakMap<object, string>();
const certificateGatewayRequests = new WeakSet<object>();

/** Classify the actual accepted peer using the API listener's startup-compiled proxy policy. */
export function admitCertificateGatewayRequest(
    request: Pick<IncomingMessage, 'socket'>,
    trustGateway: (address: string, hop: number) => boolean,
): void {
    const peer = request.socket.remoteAddress;
    if (peer && readIngressRequestIp(request) === null && trustGateway(peer, 0)) {
        certificateGatewayRequests.add(request);
    }
}

export function isCertificateGatewayRequest(request: Pick<IncomingMessage, 'socket'>): boolean {
    return certificateGatewayRequests.has(request) && readIngressRequestIp(request) === null;
}

/** Internal listeners receive no trusted proxy hop; peer-supplied forwarding headers are dropped. */
export function removeUntrustedProxyHeaders(request: IncomingMessage): void {
    for (const header of ['forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-forwarded-port', 'x-real-ip']) {
        delete request.headers[header];
    }
}

/** Called only by the dedicated internal listener's connection event. */
export function admitIrohIngressSocket(socket: Socket): void {
    irohSockets.add(socket);
}

export function isIrohIngressRequest(request: Pick<IncomingMessage, 'socket'>): boolean {
    return irohSockets.has(request.socket);
}

/** Called only by an internal listener, before it forwards the request into the API server. */
export function assignIngressRequestIp(request: IncomingMessage, ip: string): void {
    ingressRequestIps.set(request, ip);
}

/** The client address an internal listener fixed for this request; null for the API's own listeners. */
export function readIngressRequestIp(request: Readonly<{ socket?: unknown }>): string | null {
    const { socket } = request;
    if (typeof socket === 'object' && socket !== null && irohSockets.has(socket)) return IROH_REQUEST_IP;
    return ingressRequestIps.get(request) ?? null;
}
