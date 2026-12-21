import { afterEach, describe, expect, it } from 'vitest';

import { createHomeCertificateEndpointSupervisor } from '@/sync/runtime/homeClientCertificates/endpoint';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';

import { createHomeTransportFetch } from './createHomeTransportFetch';

const origin = 'https://home.example.test:8443';

async function protectedHomeFetch() {
    const supervisor = createHomeCertificateEndpointSupervisor({
        async startEndpoint() { return { handle: 'listener', port: 49151, capability: 'local-admission' }; },
        async stopEndpoint() {},
        async isEndpointListening() { return true; },
    });
    const bindingId = 'chosen';
    const endpoint = await supervisor.acquire({ origin, bindingId });
    const request = createHomeTransportFetch(null, undefined, undefined, { certificateEndpoint: { origin, bindingId, endpoint } });
    return { request, release: endpoint.release };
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
});
