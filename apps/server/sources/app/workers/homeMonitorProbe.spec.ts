import type { LookupAddress, LookupAllOptions } from 'node:dns';
import { lookup, Resolver } from 'node:dns/promises';
import { EventEmitter } from 'node:events';
import { createConnection, type Socket, type TcpNetConnectOpts } from 'node:net';
import { connect as connectTls } from 'node:tls';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { OutboundIdentityEndpointError } from '@/app/net/outboundIdentityNetworkPolicy';
import { probeHomeMonitor } from './homeMonitorProbe';

vi.mock('node:dns/promises', async importOriginal => ({
    ...await importOriginal<typeof import('node:dns/promises')>(), lookup: vi.fn(),
}));
vi.mock('node:net', async importOriginal => ({
    ...await importOriginal<typeof import('node:net')>(), createConnection: vi.fn(),
}));
vi.mock('node:tls', async importOriginal => ({
    ...await importOriginal<typeof import('node:tls')>(), connect: vi.fn(),
}));

const probeContext = { signal: AbortSignal.timeout(1_000), now: () => 1_000 };
const timing = { intervalSeconds: 60, timeoutMs: 1_000, consecutiveFailuresBeforeAlerting: 1 };

describe('Home monitor probe lifetime', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        // Node's native AbortSignal timeout uses an internal timer outside Vitest's fake clock.
        vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => {
            const controller = new AbortController();
            setTimeout(() => controller.abort(new DOMException('Deadline reached', 'TimeoutError')), ms);
            return controller.signal;
        });
    });

    afterEach(() => {
        vi.restoreAllMocks();
        vi.mocked(createConnection).mockReset();
        vi.mocked(connectTls).mockReset();
        vi.useRealTimers();
    });

    it.each([
        { kind: 'http', target: { endpoint: 'https://93.184.216.34/health', expectStatus: 200 } },
        { kind: 'certificate', target: { endpoint: 'https://93.184.216.34/health', expectStatus: 200 } },
        { kind: 'tcp', target: { host: '93.184.216.34', port: 443 } },
        { kind: 'dns', target: { hostname: 'example.com', recordType: 'A' } },
    ] as const)('settles a hung $kind probe at 30 seconds with a longer requested timeout', async check => {
        const stopped = vi.fn();
        const events = new EventEmitter();
        const socket = Object.assign(events, { destroy: vi.fn(() => { events.emit('close'); }) });
        vi.mocked(connectTls).mockReturnValue(socket as unknown as ReturnType<typeof connectTls>);
        const connectTcp: (options: TcpNetConnectOpts) => Socket = createConnection;
        vi.mocked(connectTcp).mockImplementation(options => {
            options.signal?.addEventListener('abort', () => {
                socket.emit('error', options.signal?.reason);
            }, { once: true });
            return socket as unknown as ReturnType<typeof createConnection>;
        });
        vi.spyOn(Resolver.prototype, 'resolve').mockImplementation(() => new Promise(() => {}));
        const cancelDns = vi.spyOn(Resolver.prototype, 'cancel').mockImplementation(() => {});
        const http = vi.fn((_url: string, signal: AbortSignal) => {
            signal.addEventListener('abort', stopped, { once: true });
            return new Promise<number>(() => {});
        });
        const complete = vi.fn();
        const probe = probeHomeMonitor({ ...timing, ...check, timeoutMs: 60_000 }, {
            now: Date.now, signal: new AbortController().signal, http,
        }).then(complete);
        await vi.advanceTimersByTimeAsync(29_999);
        expect(complete).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(complete).toHaveBeenCalledWith({ status: 'down', cause: expect.objectContaining({ kind: check.kind, reason: 'timeout' }) });
        if (check.kind === 'http') expect(stopped).toHaveBeenCalledOnce();
        else if (check.kind === 'dns') expect(cancelDns).toHaveBeenCalledOnce();
        else expect(socket.destroy).toHaveBeenCalledOnce();
        await probe;
    });

    it('honors a shorter HTTP deadline and propagates worker shutdown separately', async () => {
        const controller = new AbortController();
        const check = { ...timing, kind: 'http', target: { endpoint: 'https://example.com/health', expectStatus: 200 } } as const;
        const probe = () => probeHomeMonitor(check, { now: Date.now, signal: controller.signal,
            http: (_url, signal) => new Promise((_resolve, reject) => {
                signal.addEventListener('abort', () => reject(signal.reason), { once: true });
            }) });
        const outcome = probe();
        await vi.advanceTimersByTimeAsync(1_000);
        await expect(outcome).resolves.toMatchObject({ status: 'down', cause: { kind: 'http', vantage: 'outside', reason: 'timeout' } });
        const shutdown = expect(probe()).rejects.toThrow('worker shutdown');
        controller.abort(new Error('worker shutdown'));
        await shutdown;
    });
});

describe('Home monitor failure reason', () => {
    const http = { ...timing, kind: 'http', target: { endpoint: 'https://93.184.216.34/health', expectStatus: 404 } } as const;

    it('says which answer it got when another one was expected, and nothing about a check that passes', async () => {
        const look = (status: number) => probeHomeMonitor(http, { ...probeContext, signal: new AbortController().signal, http: async () => status });
        expect(await look(200)).toEqual({ status: 'down', cause: { kind: 'http', vantage: 'outside',
            reason: 'http_status_mismatch', httpStatus: 200, expectStatus: 404 } });
        expect(await look(404)).toEqual({ status: 'up' });
    });

    it('says that a TCP port refused the connection', async () => {
        const socket = Object.assign(new EventEmitter(), { destroy: vi.fn() });
        const connect = vi.mocked(createConnection).mockImplementation(() => {
            queueMicrotask(() => socket.emit('error', Object.assign(new Error('refused'), { code: 'ECONNREFUSED' })));
            return socket as unknown as ReturnType<typeof createConnection>;
        });
        try {
            expect(await probeHomeMonitor({ ...timing, kind: 'tcp', target: { host: '93.184.216.34', port: 443 } },
                { ...probeContext, signal: new AbortController().signal }))
                .toMatchObject({ status: 'down', cause: { kind: 'tcp', reason: 'connection_failed', remedy: expect.any(String) } });
        } finally {
            connect.mockReset();
        }
    });

    it('says that a name has no address, or that the certificate is not accepted', async () => {
        const look = (error: Error) => probeHomeMonitor(http, { ...probeContext, signal: new AbortController().signal,
            http: async () => { throw error; } });
        expect(await look(new OutboundIdentityEndpointError('outbound_dns_unresolved', '<test>')))
            .toMatchObject({ status: 'down', cause: { kind: 'http', reason: 'dns', remedy: expect.any(String) } });
        expect(await look(new OutboundIdentityEndpointError('outbound_transport_failed', '<test>', 'CERT_HAS_EXPIRED')))
            .toMatchObject({ status: 'down', cause: { kind: 'http', reason: 'tls', remedy: expect.any(String) } });
    });
});

describe('Home monitor outbound policy', () => {
    it.each(['169.254.169.254', '10.0.0.1'])('refuses private outbound HTTP, certificate, TCP and DNS targets (%s)', async host => {
        const checks = [
            { ...timing, kind: 'http', target: { endpoint: `http://${host}/health`, expectStatus: 200 } },
            { ...timing, kind: 'certificate', target: { endpoint: `https://${host}/health`, expectStatus: 200 } },
            { ...timing, kind: 'tcp', target: { host, port: 443 } },
            { ...timing, kind: 'dns', target: { hostname: host, recordType: 'A' } },
        ] as const;
        for (const check of checks) {
            const result = await probeHomeMonitor(check, { ...probeContext, signal: new AbortController().signal });
            expect(result).toEqual({ status: 'unavailable', reason: 'outbound_address_forbidden' });
        }
    });

    it('uses the accepted heartbeat timestamp for freshness and expiry', async () => {
        const check = { ...timing, kind: 'heartbeat', target: { webhookEndpointId: 'heartbeat', graceMs: 10 } } as const;
        const read = (now: number, lastAcceptedAt: number | null) => probeHomeMonitor(check, {
            ...probeContext, now: () => now, lastAcceptedAt,
        });
        expect(await read(60_010, 0)).toEqual({ status: 'up' });
        expect(await read(60_011, 0)).toEqual({ status: 'down' });
        expect(await read(60_011, null)).toEqual({ status: 'unknown' });
    });

    it('matches a public SOA record and refuses a private resolved address', async () => {
        const resolve = vi.spyOn(Resolver.prototype, 'resolve');
        const setServers = vi.spyOn(Resolver.prototype, 'setServers');
        const dns = (recordType: 'SOA' | 'A') => probeHomeMonitor({
            ...timing, kind: 'dns', target: { hostname: 'example.com', recordType },
        }, { ...probeContext, signal: new AbortController().signal });
        try {
            resolve.mockResolvedValueOnce({ nsname: 'ns.example.com', hostmaster: 'root.example.com',
                serial: 1, refresh: 2, retry: 3, expire: 4, minttl: 5 });
            expect(await dns('SOA')).toEqual({ status: 'up' });
            resolve.mockResolvedValueOnce(['10.0.0.1']);
            expect(await dns('A')).toEqual({ status: 'unavailable', reason: 'outbound_address_forbidden' });
            expect(setServers).toHaveBeenLastCalledWith(['1.1.1.1', '1.0.0.1']);
        } finally {
            resolve.mockRestore();
            setServers.mockRestore();
        }
    });

    it('connects TCP to its validated literal and refuses a different connected peer', async () => {
        const socket = Object.assign(new EventEmitter(), { remoteAddress: '93.184.216.34', destroy: vi.fn() });
        const connect = vi.mocked(createConnection).mockImplementation(() => {
            queueMicrotask(() => socket.emit('connect'));
            return socket as unknown as ReturnType<typeof createConnection>;
        });
        const lookupAll: (hostname: string, options: LookupAllOptions) => Promise<LookupAddress[]> = lookup;
        const resolve = vi.mocked(lookupAll).mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
        const probe = () => probeHomeMonitor({ ...timing, kind: 'tcp', target: { host: 'example.com', port: 443 } }, {
            ...probeContext, signal: new AbortController().signal,
        });
        try {
            expect(await probe()).toEqual({ status: 'up' });
            expect(connect).toHaveBeenLastCalledWith(expect.objectContaining({ host: '93.184.216.34', port: 443 }));
            expect(resolve).toHaveBeenCalledTimes(1);
            socket.remoteAddress = '10.0.0.1';
            expect(await probe()).toEqual({ status: 'unavailable', reason: 'outbound_peer_mismatch' });
        } finally {
            connect.mockReset();
            resolve.mockReset();
        }
    });
});
