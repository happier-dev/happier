import { afterEach, describe, expect, it, vi } from 'vitest';

// The phone's certificate store: held outside the App.
const device = vi.hoisted(() => ({
    status: 'available',
    async readBinding() { return { status: device.status }; },
    async startEndpoint() { throw new Error('unused'); },
    async stopEndpoint() {},
    async isEndpointListening() { return false; },
}));
vi.mock('@/sync/runtime/homeClientCertificates/native', () => ({ homeClientCertificateNative: device }));

import { createHomeCertificateEndpointSupervisor } from '@/sync/runtime/homeClientCertificates/endpoint';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';

import { createHomeTransportFetch } from './createHomeTransportFetch';

const origin = 'https://home.example.test:8443';

async function protectedHomeFetch(direct = false, isEndpointListening = async () => true) {
    const supervisor = createHomeCertificateEndpointSupervisor({
        async startEndpoint() {
            return { handle: 'native-endpoint', port: direct ? 8443 : 49151, capability: 'local-admission', ...(direct ? { direct: true as const } : {}) };
        },
        async stopEndpoint() {},
        isEndpointListening,
    });
    const bindingId = 'chosen';
    const endpoint = await supervisor.acquire({ origin, bindingId });
    const request = createHomeTransportFetch(null, undefined, undefined, { certificateEndpoint: { origin, bindingId, endpoint } });
    return { request, endpoint, release: endpoint.release };
}

afterEach(() => resetRuntimeFetch());

describe('Home certificate forwarder results', () => {
    it('passes a mediated redirect to the original request owner without permitting local follow', async () => {
        setRuntimeFetch(async (input, init) => {
            expect(String(input)).toBe('http://127.0.0.1:49151/prefix/features');
            expect(init?.redirect).toBe('manual');
            return new Response(null, {
                status: 502,
                headers: {
                    'x-happier-home-client-certificate-status': '307',
                    location: 'https://other.example.test/prefix/features',
                },
            });
        });
        const { request, release } = await protectedHomeFetch();
        try {
            const response = await request(`${origin}/prefix/features`);
            expect(response.status).toBe(307);
            expect(response.headers.get('location')).toBe('https://other.example.test/prefix/features');
            expect(response.headers.has('x-happier-home-client-certificate-status')).toBe(false);
        } finally {
            await release();
        }
    });

    it('uses the exact approved HTTPS URL for a direct native endpoint and leaves remote failures generic', async () => {
        const otherOrigin = 'https://home.example.test:9443/prefix/features';
        setRuntimeFetch(async (input, init) => {
            const headers = new Headers(init?.headers);
            if (String(input) === otherOrigin) {
                expect(headers.has('x-happier-home-client-certificate-admission')).toBe(false);
                return new Response(null, { status: 204 });
            }
            expect(String(input)).toBe(`${origin}/prefix/features`);
            expect(init?.redirect).toBe('manual');
            expect(headers.get('cookie')).toBeNull();
            expect(headers.get('x-happier-home-client-certificate-admission')).toBe('local-admission');
            return new Response(null, {
                status: 502,
                headers: { 'x-happier-home-client-certificate-failure': 'client_certificate_required' },
            });
        });
        const { request, endpoint, release } = await protectedHomeFetch(true);
        try {
            await expect(request(`${origin}/prefix/features`, { headers: { cookie: 'ambient' } })).resolves.toMatchObject({ status: 502 });
            expect(() => endpoint.requestUrl(otherOrigin)).toThrow('client_certificate_origin_mismatch');
            await expect(request(otherOrigin)).resolves.toMatchObject({ status: 204 });
        } finally {
            await release();
        }
    });

    it('surfaces a native certificate alert while keeping a generic gateway 400 unclassified', async () => {
        setRuntimeFetch(async input => {
            const path = new URL(String(input)).pathname;
            if (path === '/alert') return new Response(null, {
                status: 502,
                headers: { 'x-happier-home-client-certificate-failure': 'client_certificate_required' },
            });
            return new Response(null, { status: 400 });
        });
        const { request, release } = await protectedHomeFetch();
        try {
            await expect(request(`${origin}/alert`)).rejects.toMatchObject({ code: 'client_certificate_required' });
            await expect(request(`${origin}/bare-bad-request`)).resolves.toMatchObject({ status: 400 });
        } finally {
            await release();
        }
    });

    it.each([
        { usable: false, status: 'expired', expected: { code: 'client_certificate_expired' } },
        { usable: false, status: 'unavailable', expected: { code: 'client_certificate_unavailable' } },
        // The person has replaced it meanwhile, or the certificate is fine and the Home didn't answer.
        { usable: false, status: 'available', expected: { message: 'fetch failed' } },
        { usable: true, status: 'expired', expected: { message: 'fetch failed' } },
    ])('says why a direct route stopped sending (usable: $usable, saved certificate: $status)', async ({ usable, status, expected }) => {
        let listening = true;
        device.status = status;
        setRuntimeFetch(async () => { throw new TypeError('fetch failed'); });
        const { request, release } = await protectedHomeFetch(true, async () => listening);
        listening = usable;
        try {
            await expect(request(`${origin}/v1/auth/ping`)).rejects.toMatchObject(expected);
        } finally {
            await release();
        }
    });
});
