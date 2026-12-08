import { once } from 'node:events';
import { createServer } from 'node:net';
import { describe, expect, it } from 'vitest';

import { openOutboundTcp } from './outboundIdentityFetch';

describe('pinned outbound TCP', () => {
    it('opens an approved address through the canonical network policy', async () => {
        const server = createServer(socket => socket.end());
        server.listen(0, '127.0.0.1');
        await once(server, 'listening');
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('test listener has no port');
        try {
            const socket = await openOutboundTcp({
                host: 'database.invalid', port: address.port, signal: new AbortController().signal,
                policy: { address: { kind: 'privateAllowlist', hostnames: ['database.invalid'], cidrs: ['127.0.0.0/8'] },
                    allowedPorts: [address.port], allowLoopbackHttp: false },
                resolveAddresses: async () => ['127.0.0.1'],
            });
            expect(socket.remoteAddress).toBe('127.0.0.1');
            socket.destroy();
        } finally {
            await new Promise<void>(resolve => server.close(() => resolve()));
        }
    });

    it('refuses private and mixed public DNS answers, and a disallowed port before dialing', async () => {
        const signal = new AbortController().signal;
        const base = { host: 'database.invalid', port: 5432, signal,
            policy: { address: { kind: 'publicOnly' as const }, allowedPorts: [5432], allowLoopbackHttp: false } };
        await expect(openOutboundTcp({ ...base, resolveAddresses: async () => ['127.0.0.1'] }))
            .rejects.toMatchObject({ code: 'outbound_address_forbidden' });
        await expect(openOutboundTcp({ ...base, resolveAddresses: async () => ['93.184.216.34', '10.0.0.1'] }))
            .rejects.toMatchObject({ code: 'outbound_address_forbidden' });
        await expect(openOutboundTcp({ ...base, port: 3306, resolveAddresses: async () => ['93.184.216.34'] }))
            .rejects.toMatchObject({ code: 'outbound_port_forbidden' });
    });
});
