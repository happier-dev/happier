import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { isIP, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { assignIngressRequestIp, removeUntrustedProxyHeaders } from '@/app/net/requestIngress';

const PUBLIC_EXPOSURE_PATH_PREFIX = '/v1/local-services/public/';
const RELAY_BASE = 'http://relay.invalid';
/** Cloudflare's edge sets this from the visitor's address; only the quick tunnel reaches this listener. */
const RELAY_CLIENT_IP_HEADER = 'cf-connecting-ip';
/** A relayed request without a usable visitor address: one shared bucket, never the Home's own loopback. */
const RELAY_UNATTRIBUTED_REQUEST_IP = 'relay';

export type LocalServicePublicRelayRequest = Readonly<{ exposureId: string }>;

const relayRequests = new WeakMap<object, LocalServicePublicRelayRequest>();

/** Set only by a share's own relay listener, before the request reaches the Home's router. */
export function readLocalServicePublicRelayRequest(request: object | undefined): LocalServicePublicRelayRequest | null {
    return request ? relayRequests.get(request) ?? null : null;
}

/**
 * Every request a share's relay receives addresses that share only. Only origin-form targets
 * (one leading "/") are accepted; absolute-form, authority-form, "*", "//" and "/\" targets are
 * refused. Dot segments and encoded dots are resolved before the share's prefix is added, so no
 * spelling reaches another Home route.
 */
export function rewriteLocalServicePublicRelayUrl(rawUrl: string | undefined, exposureId: string): string | null {
    if (!rawUrl || rawUrl[0] !== '/' || rawUrl[1] === '/' || rawUrl[1] === '\\') return null;
    let url: URL;
    try {
        url = new URL(rawUrl, RELAY_BASE);
    } catch {
        return null;
    }
    if (url.origin !== RELAY_BASE) return null;
    // Always prefixed, even a path that already names this share: the share's own control
    // routes (revoke) sit at its bare prefix, and the share link is the tunnel's root anyway.
    return `${PUBLIC_EXPOSURE_PATH_PREFIX}${encodeURIComponent(exposureId)}${url.pathname}${url.search}`;
}

function readClientIp(request: IncomingMessage): string {
    const raw = request.headers[RELAY_CLIENT_IP_HEADER];
    const value = (Array.isArray(raw) ? raw[0] : raw)?.trim();
    return value && isIP(value) ? value : RELAY_UNATTRIBUTED_REQUEST_IP;
}

export type LocalServicePublicRelayIngress = Readonly<{
    /**
     * The origin the quick tunnel forwards to: a Unix socket in a fresh private directory on
     * Linux and macOS, removed on close, so a connector that outlives its Home reaches nothing.
     * Windows uses a loopback port.
     */
    url: string;
    /** Admit traffic for the share once it exists. Before this every request is refused. */
    bind(input: Readonly<{ exposureId: string; publicHost: string }>): void;
    close(): Promise<void>;
}>;

type RelayTarget = Readonly<{
    emit(event: 'request' | 'upgrade', ...args: unknown[]): boolean;
    requestTimeout?: number;
    headersTimeout?: number;
    keepAliveTimeout?: number;
}>;

async function listen(server: Server, platform: NodeJS.Platform): Promise<Readonly<{ url: string; release(): Promise<void> }>> {
    const listening = (target: string | number) => new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        const done = () => { server.removeListener('error', reject); resolve(); };
        if (typeof target === 'string') server.listen(target, done);
        else server.listen(target, '127.0.0.1', done);
    });
    if (platform !== 'win32') {
        const dir = await mkdtemp(join(tmpdir(), 'happier-share-'));
        const path = join(dir, 'relay.sock');
        try {
            await listening(path);
        } catch (error) {
            await rm(dir, { recursive: true, force: true });
            throw error;
        }
        return { url: `unix:${path}`, release: () => rm(dir, { recursive: true, force: true }) };
    }
    await listening(0);
    const address = server.address();
    if (!address || typeof address === 'string') {
        server.close();
        throw new Error('Relay ingress port unavailable');
    }
    return { url: `http://127.0.0.1:${address.port}/`, release: async () => {} };
}

/**
 * One unadvertised listener per relayed share. Like the Iroh ingress it forwards the original
 * request and upgrade events into the Home's server, but only after rewriting them onto this
 * share's routes, so the Home's API and Socket.IO paths are unreachable through the tunnel.
 */
export async function openLocalServicePublicRelayIngress(
    target: RelayTarget,
    platform: NodeJS.Platform = process.platform,
): Promise<LocalServicePublicRelayIngress> {
    let binding: Readonly<{ exposureId: string; publicHost: string }> | null = null;
    const sockets = new Set<Socket>();
    const admit = (request: IncomingMessage): boolean => {
        if (!binding || request.method === 'CONNECT') return false;
        const url = rewriteLocalServicePublicRelayUrl(request.url, binding.exposureId);
        if (!url) return false;
        // Fixed here and applied by the API's early onRequest hook, so the rate limiter, logs and
        // the share's per-client bucket all see the visitor, never this loopback hop.
        assignIngressRequestIp(request, readClientIp(request));
        removeUntrustedProxyHeaders(request);
        relayRequests.set(request, { exposureId: binding.exposureId });
        request.url = url;
        // The share's isolated origin is the tunnel host, whatever Host the connector sent.
        request.headers.host = binding.publicHost;
        return true;
    };
    const server = createServer({
        ...(target.requestTimeout === undefined ? {} : { requestTimeout: target.requestTimeout }),
        ...(target.headersTimeout === undefined ? {} : { headersTimeout: target.headersTimeout }),
        ...(target.keepAliveTimeout === undefined ? {} : { keepAliveTimeout: target.keepAliveTimeout }),
    }, (request, reply) => {
        if (!admit(request)) {
            reply.writeHead(binding ? 400 : 503).end();
            return;
        }
        target.emit('request', request, reply);
    });
    server.on('connection', (socket) => {
        sockets.add(socket);
        socket.once('close', () => sockets.delete(socket));
    });
    server.on('upgrade', (request, socket, head) => {
        if (!admit(request) || !target.emit('upgrade', request, socket, head)) socket.destroy();
    });
    const origin = await listen(server, platform);
    let closed: Promise<void> | null = null;
    return {
        url: origin.url,
        bind: (next) => { binding = next; },
        close: () => {
            closed ??= new Promise<void>((resolve) => {
                binding = null;
                server.close(() => resolve());
                // Includes upgraded WebSockets, which closeAllConnections omits.
                for (const socket of sockets) socket.destroy();
            }).then(origin.release);
            return closed;
        },
    };
}
