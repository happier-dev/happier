import { describe, expect, it } from 'vitest';

import { createHomeCertificateEndpointSupervisor } from './homeClientCertificates/endpoint';
import { HomeClientCertificateTransportError } from './homeClientCertificates/types';
import { resolveSocketIoDial } from './socketIoTransports';

const origin = 'https://secure-home.example.test:8443';
const failureHeader = 'x-happier-home-client-certificate-failure';

describe('protected Home socket failure evidence', () => {
    it('uses the exact local attempt for polling and native WebSocket evidence', async () => {
        const owner = createHomeCertificateEndpointSupervisor({
            async startEndpoint() { return { handle: 'native-lease-a', port: 49152, capability: 'local-only' }; },
            async stopEndpoint() {},
            async isEndpointListening() { return true; },
        });
        const endpoint = await owner.acquire({ origin, bindingId: 'native-binding-a' });
        const dial = resolveSocketIoDial(origin, { origin, bindingId: 'native-binding-a', endpoint }, {
            extraHeaders: { 'X-Runtime-Label': 'retained', 'X-Happier-Home-Client-Certificate-Admission': 'stale', Cookie: 'ambient' },
        });
        expect(dial.engineOptions?.extraHeaders).toEqual({
            'x-runtime-label': 'retained', 'x-happier-home-client-certificate-admission': 'local-only',
        });
        const classify = (error: unknown) => dial.mapTransportError?.(error) ?? error;
        const pollingFailure = (status: number, header: string | null, port = 49152) =>
            Object.assign(new Error('xhr poll error'), {
                type: 'TransportError',
                context: {
                    status,
                    responseURL: `http://127.0.0.1:${port}/v1/updates/?EIO=4&transport=polling`,
                    getResponseHeader(name: string) { return name === failureHeader ? header : null; },
                },
            });
        const websocketFailure = Object.assign(new Error('websocket error'), {
            type: 'TransportError',
            description: Object.assign(new Event('error'), {
                socketFailure: { status: 502, code: 'client_certificate_required', url: 'ws://127.0.0.1:49152/v1/updates/' },
            }),
        });

        try {
            expect(classify(pollingFailure(502, 'client_certificate_rejected')))
                .toEqual(new HomeClientCertificateTransportError('client_certificate_rejected'));
            expect(classify(websocketFailure))
                .toEqual(new HomeClientCertificateTransportError('client_certificate_required'));
            expect(classify(pollingFailure(400, null)))
                .toEqual(new HomeClientCertificateTransportError('http_bad_request'));
            const wrongDial = pollingFailure(502, 'client_certificate_rejected', 49153);
            expect(classify(wrongDial)).toBe(wrongDial);
            const otherStatus = pollingFailure(403, 'client_certificate_rejected');
            expect(classify(otherStatus)).toBe(otherStatus);
            expect(resolveSocketIoDial(origin).mapTransportError).toBeUndefined();
        } finally {
            await endpoint.release();
        }
    });

    it('keeps the approved upstream socket dial and classifies a direct gateway 400 as generic', async () => {
        const owner = createHomeCertificateEndpointSupervisor({
            async startEndpoint() { return { handle: 'native-lease-direct', port: 8443, capability: 'local-only', direct: true }; },
            async stopEndpoint() {},
            async isEndpointListening() { return true; },
        });
        const bindingId = 'native-binding-direct';
        const endpoint = await owner.acquire({ origin, bindingId });
        try {
            const dial = resolveSocketIoDial(`${origin}/prefix`, { origin, bindingId, endpoint });
            expect(dial.endpoint).toBe(`${origin}/prefix`);
            expect(dial.withCredentials).toBe(false);
            const error = Object.assign(new Error('xhr poll error'), {
                type: 'TransportError',
                context: { responseURL: `${origin}/prefix/v1/updates/?EIO=4&transport=polling`, status: 400 },
            });
            expect(dial.mapTransportError?.(error)).toEqual(new HomeClientCertificateTransportError('http_bad_request'));
            const socketFailure = {
                url: `${origin.replace(/^https:/, 'wss:')}/prefix/v1/updates/?EIO=4&transport=websocket`,
                status: 400,
            };
            const rejectedSocket = Object.assign(new Error('websocket error'), {
                type: 'TransportError', description: { socketFailure },
            });
            expect(dial.mapTransportError?.(rejectedSocket)).toEqual(new HomeClientCertificateTransportError('http_bad_request'));
            const upstream502 = Object.assign(new Error('websocket error'), {
                type: 'TransportError',
                description: { socketFailure: { ...socketFailure, status: 502, code: 'client_certificate_rejected' } },
            });
            expect(dial.mapTransportError?.(upstream502)).toBe(upstream502);
        } finally {
            await endpoint.release();
        }
    });

});
