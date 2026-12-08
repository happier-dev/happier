import dns from 'node:dns';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { createGlobalFetchRuntime } from './globalFetchRuntime';
import { assertVoiceSpeechPlaintextDestinationLocal } from '../lifecycle/contributions/voiceSpeechHttpPolicy';

const servers: Server[] = [];
let received = 0;

async function listen(): Promise<number> {
    const server = createServer((request, response) => {
        received += 1;
        if (request.url === '/redirect') {
            response.writeHead(302, { location: 'http://127.0.0.1:1/' }).end();
            return;
        }
        response.writeHead(200).end('ok');
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return (server.address() as AddressInfo).port;
}

// DNS is the genuine system boundary: the name resolves at connect time.
function resolveHostnameTo(address: string) {
    vi.spyOn(dns, 'lookup').mockImplementation(((_host: string, options: unknown, callback: (...args: unknown[]) => void) => {
        const all = typeof options === 'object' && options !== null && (options as { all?: boolean }).all;
        if (all) callback(null, [{ address, family: address.includes(':') ? 6 : 4 }]);
        else callback(null, address, address.includes(':') ? 6 : 4);
    }) as unknown as typeof dns.lookup);
}

const guarded = () => createGlobalFetchRuntime({ plaintextDestinationGuard: assertVoiceSpeechPlaintextDestinationLocal });
const get = (url: string) => ({ method: 'GET' as const, url, headers: { authorization: 'Bearer secret' }, redirect: 'manual' as const });

afterEach(async () => {
    vi.restoreAllMocks();
    received = 0;
    await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))));
});

describe('plaintext Voice transport destination', () => {
    it('refuses plaintext when the consented hostname connects to a public address, sending nothing', async () => {
        resolveHostnameTo('93.184.216.34');
        const runtime = guarded();
        await expect(runtime.request(get('http://speech.lan.test:11434/v1/audio/speech'))).rejects
            .toMatchObject({ code: 'provider_unavailable' });
        await expect(runtime.requestStream!(get('http://speech.lan.test:11434/v1/audio/speech'))).rejects
            .toMatchObject({ code: 'provider_unavailable' });
        expect(received).toBe(0);
    });

    it('refuses a public literal address', async () => {
        await expect(guarded().request(get('http://93.184.216.34/v1'))).rejects
            .toMatchObject({ code: 'provider_unavailable' });
    });

    it('reaches a hostname that connects to a private address', async () => {
        const port = await listen();
        resolveHostnameTo('127.0.0.1');
        const response = await guarded().request(get(`http://speech.lan.test:${port}/ok`));
        expect(response.status).toBe(200);
        expect(received).toBe(1);
    });

    it('still refuses redirects', async () => {
        const port = await listen();
        resolveHostnameTo('127.0.0.1');
        const response = await guarded().request(get(`http://speech.lan.test:${port}/redirect`));
        expect(response.status).toBe(302);
    });
});
