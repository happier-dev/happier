import { describe, expect, it, vi } from 'vitest';

import { createHomeCertificateEndpointSupervisor } from './endpoint';
import { readHomeClientCertificateFailure } from './types';

function createNativeListenerBoundary() {
    const active = new Map<string, { origin: string; bindingId: string }>();
    let listeners = 0;
    return {
        active,
        async startEndpoint(origin: string, bindingId: string) {
            const handle = `listener-${++listeners}`;
            active.set(handle, { origin, bindingId });
            return { handle, port: 49150 + listeners, capability: `admission-${listeners}` };
        },
        async stopEndpoint(handle: string) { active.delete(handle); },
        async isEndpointListening(origin: string, bindingId: string) {
            return [...active.values()].some(entry => entry.origin === origin && entry.bindingId === bindingId);
        },
    };
}

describe('protected Home endpoint supervision', () => {
    it.each([80, 8443])('keeps the native direct HTTPS endpoint on port %i through resume', async (port) => {
        const scope = { origin: `https://home.example.test:${port}`, bindingId: 'original' };
        let open = false;
        const endpoints = createHomeCertificateEndpointSupervisor({
            async startEndpoint() {
                open = true;
                return { handle: 'direct', port, capability: 'admission', direct: true };
            },
            async stopEndpoint() { open = false; },
            async isEndpointListening(origin, bindingId, requestedPort) {
                return open && origin === scope.origin && bindingId === scope.bindingId && requestedPort === port;
            },
        });

        const endpoint = await endpoints.acquire(scope);
        const url = `${scope.origin}/home/v1/features`;
        expect(endpoint.requestUrl(url)).toBe(url);

        endpoints.markSuspended();
        await expect(endpoints.markForeground()).resolves.toEqual([]);
        expect(endpoint.socketDial(url).endpoint).toBe(url);
        await endpoint.release();
        expect(open).toBe(false);
    });

    it('never gives a returning Home a native handle that the last holder is already closing', async () => {
        const native = createNativeListenerBoundary();
        let finishStop!: () => void;
        const stopStarted = new Promise<void>(resolve => {
            finishStop = resolve;
        });
        const endpoints = createHomeCertificateEndpointSupervisor({
            ...native,
            async stopEndpoint(handle) {
                if (handle === 'listener-1') await stopStarted;
                await native.stopEndpoint(handle);
            },
        });
        const scope = { origin: 'https://home.example.test', bindingId: 'original' };
        const old = await endpoints.acquire(scope);

        const release = old.release();
        const reopened = endpoints.acquire(scope);
        finishStop();
        const successor = await reopened;
        await release;
        expect(successor.socketDial(scope.origin).endpoint).toBe('http://127.0.0.1:49152/');
        expect(native.active.has('listener-2')).toBe(true);
        await successor.release();
        expect(native.active.size).toBe(0);
    });

    it('drops dead-listener references on foreground recovery and retires its successor on last release', async () => {
        const native = createNativeListenerBoundary();
        const endpoints = createHomeCertificateEndpointSupervisor(native);
        const scope = { origin: 'https://home.example.test', bindingId: 'original' };
        const disconnected = await endpoints.acquire(scope);

        endpoints.markSuspended();
        native.active.delete('listener-1');
        await expect(endpoints.markForeground()).resolves.toEqual(['listener-1']);
        const recovered = await endpoints.acquire(scope);
        expect(recovered.leaseId).toBe('listener-2');
        await disconnected.release();
        expect(native.active.has('listener-2')).toBe(true);
        await recovered.release();
        expect(native.active.size).toBe(0);
    });

    it.each([true, false])('defers a request while the resumed endpoint is rechecked (still listening: %s)', async (listening) => {
        const native = createNativeListenerBoundary();
        let settle!: (value: boolean) => void;
        let resumed = false;
        const endpoints = createHomeCertificateEndpointSupervisor({
            ...native,
            isEndpointListening: async (origin, bindingId) => resumed
                ? await new Promise<boolean>(resolve => { settle = resolve; })
                : await native.isEndpointListening(origin, bindingId),
        });
        const endpoint = await endpoints.acquire({ origin: 'https://home.example.test', bindingId: 'original' });
        const request = () => {
            try { return endpoint.requestUrl('https://home.example.test/v1/features'); } catch (error) { return error; }
        };
        endpoints.markSuspended();
        resumed = true;
        const recheck = endpoints.markForeground();
        await vi.waitFor(() => expect(settle).toBeDefined());

        const early = request();
        expect(early).toMatchObject({ name: 'AbortError' });
        expect(readHomeClientCertificateFailure(early)).toBeUndefined();

        settle(listening);
        await recheck;
        if (listening) expect(request()).toBe('http://127.0.0.1:49151/v1/features');
        else expect(readHomeClientCertificateFailure(request())).toEqual({ code: 'client_certificate_unavailable' });
        await endpoint.release();
    });

    it('keeps the endpoint the open Home uses when another request arrives during the resume recheck', async () => {
        const native = createNativeListenerBoundary();
        let settle!: (value: boolean) => void;
        let resumed = false;
        const endpoints = createHomeCertificateEndpointSupervisor({
            ...native,
            isEndpointListening: async (origin, bindingId) => resumed
                ? await new Promise<boolean>(resolve => { settle = resolve; })
                : await native.isEndpointListening(origin, bindingId),
        });
        const scope = { origin: 'https://home.example.test', bindingId: 'original' };
        const openHome = await endpoints.acquire(scope);
        endpoints.markSuspended();
        resumed = true;
        const recheck = endpoints.markForeground();
        await vi.waitFor(() => expect(settle).toBeDefined());

        const request = endpoints.acquire(scope);
        await new Promise(resolve => setTimeout(resolve, 0));
        resumed = false;
        settle(true);

        await expect(recheck).resolves.toEqual([]);
        await (await request).release();
        expect(openHome.requestUrl('https://home.example.test/v1/features')).toBe('http://127.0.0.1:49151/v1/features');
        await openHome.release();
        expect(native.active.size).toBe(0);
    });

    it('retains a healthy local endpoint and retires its upstream pool before rechecking on resume', async () => {
        const native = createNativeListenerBoundary();
        const checks: boolean[] = [];
        let staleUpstream = false;
        const endpoints = createHomeCertificateEndpointSupervisor({
            ...native,
            async retireUpstreamConnections() { staleUpstream = false; },
            async isEndpointListening() {
                checks.push(staleUpstream);
                return native.active.has('listener-1');
            },
        });
        const scope = { origin: 'https://home.example.test', bindingId: 'original' };
        const before = await endpoints.acquire(scope);

        endpoints.markSuspended();
        staleUpstream = true;
        await expect(endpoints.markForeground()).resolves.toEqual([]);
        expect(checks).toEqual([false, false]);
        const resumed = await endpoints.acquire(scope);
        expect(resumed.leaseId).toBe(before.leaseId);

        await Promise.all([before.release(), resumed.release()]);
        expect(native.active.size).toBe(0);
    });

    it('never applies one Home dial to a different HTTPS origin and allows two live bindings', async () => {
        const native = createNativeListenerBoundary();
        const endpoints = createHomeCertificateEndpointSupervisor(native);
        const origin = 'https://home.example.test:8443';
        const scope = { origin, bindingId: 'original' };
        const first = await endpoints.acquire(scope);
        const second = await endpoints.acquire({ origin, bindingId: 'replacement' });
        const other = await endpoints.acquire({ origin: 'https://home.example.test:9443', bindingId: 'original' });

        expect(first.requestUrl(`${origin}/prefix/health?check=true`)).toBe('http://127.0.0.1:49151/prefix/health?check=true');
        expect(first.socketDial(`${origin}/prefix`).endpoint).toBe('http://127.0.0.1:49151/prefix');
        expect(first.requestHeaders(new Headers({ Cookie: 'ambient' })).has('cookie')).toBe(false);
        expect(() => first.socketDial('https://home.example.test:9443/prefix')).toThrow('client_certificate_origin_mismatch');
        expect(second.socketDial(`${origin}/prefix`).extraHeaders).not.toEqual(first.socketDial(`${origin}/prefix`).extraHeaders);

        await endpoints.retire(scope);
        const reopened = await endpoints.acquire(scope);
        await first.release();
        expect(native.active).toEqual(new Map([
            ['listener-2', { origin, bindingId: 'replacement' }],
            ['listener-3', { origin: 'https://home.example.test:9443', bindingId: 'original' }],
            ['listener-4', scope],
        ]));

        await Promise.all([second.release(), other.release(), reopened.release()]);
        expect(native.active.size).toBe(0);
    });
});
