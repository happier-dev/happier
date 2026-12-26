import { describe, expect, it, vi } from 'vitest';

import type { HomeCertificateBindingResolution, HomeClientCertificateNative } from './types';

const boundary = vi.hoisted(() => ({ prepareBinding: vi.fn() }));
const appState = vi.hoisted(() => ({ current: 'active' as 'active' | 'background' }));
vi.mock('./native', () => ({ homeClientCertificateNative: boundary }));
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        Platform: { OS: 'ios' },
        AppState: { get currentState() { return appState.current; } },
    });
});

import { prepareHomeClientCertificateEndpoint } from './runtime';

describe('Home certificate endpoint preparation', () => {
    it('refuses protected acquisition and a held dial in the background while an unbound address stays ordinary', async () => {
        const protectedAddress = 'https://home.example.test:8443';
        const ordinaryAddress = 'https://home.example.test:9443';
        const startEndpoint = vi.fn(async () => ({ handle: '1', port: 49_151, capability: 'local-header' }));
        const native = {
            async prepareBinding(address: string) {
                return address === protectedAddress ? { status: 'ready', bindingId: 'approved' } : { status: 'unbound' };
            },
            startEndpoint,
            async stopEndpoint() {},
            async isEndpointListening() { return true; },
        };
        vi.resetModules();
        vi.doMock('./native', () => ({ homeClientCertificateNative: native }));
        const runtime = await import('./runtime');
        try {
            appState.current = 'background';
            await expect(runtime.prepareHomeClientCertificateEndpoint(protectedAddress, null)).rejects.toMatchObject({ name: 'AbortError' });
            await expect(runtime.prepareHomeClientCertificateEndpoint(ordinaryAddress, null)).resolves.toBeNull();
            expect(startEndpoint).not.toHaveBeenCalled();

            appState.current = 'active';
            const prepared = await runtime.prepareHomeClientCertificateEndpoint(protectedAddress, null);
            try {
                appState.current = 'background';
                expect(() => prepared?.endpoint.socketDial(protectedAddress)).toThrow(expect.objectContaining({ name: 'AbortError' }));
                appState.current = 'active';
                expect(prepared?.endpoint.socketDial(protectedAddress).endpoint).toBe('http://127.0.0.1:49151/');
            } finally {
                await prepared?.endpoint.release();
            }
        } finally {
            appState.current = 'active';
            vi.doUnmock('./native');
        }
    });

    it('withdraws just the removed listener after native retirement completes', async () => {
        const origin = 'https://home.example.test:8443';
        const neighboringOrigin = 'https://home.example.test:9443';
        const active = new Set<string>();
        let finishStop!: () => void;
        const stopping = new Promise<void>(resolve => { finishStop = resolve; });
        const native = {
            async prepareBinding() { return { status: 'ready', bindingId: 'approved' }; },
            async startEndpoint(address: string) {
                const handle = new URL(address).port;
                active.add(handle);
                return { handle, port: Number(handle), capability: 'local-header' };
            },
            async stopEndpoint(handle: string) {
                if (handle === '8443') await stopping;
                active.delete(handle);
            },
            async isEndpointListening(_origin: string, _binding: string, port: number) {
                return active.has(String(port));
            },
            async removeBinding() { return { status: 'removed', previousBindingId: 'approved' }; },
        };
        vi.resetModules();
        vi.doMock('./native', () => ({ homeClientCertificateNative: native }));
        const installed = await import('./runtime');
        const retired = vi.fn();
        const unsubscribe = installed.subscribeHomeClientCertificateEndpointRecovery(retired);
        const original = await installed.prepareHomeClientCertificateEndpoint(origin, null);
        const neighbor = await installed.prepareHomeClientCertificateEndpoint(neighboringOrigin, null);
        const removal = installed.removeHomeClientCertificate(origin);
        try {
            expect(retired).not.toHaveBeenCalled();
            finishStop();
            await expect(removal).resolves.toBeNull();
            expect(retired).toHaveBeenCalledWith({ kind: 'binding_removed', origin });
            expect(active).toEqual(new Set([neighbor?.endpoint.leaseId]));
        } finally {
            finishStop();
            await removal;
            unsubscribe();
            await Promise.all([original?.endpoint.release(), neighbor?.endpoint.release()]);
            vi.doUnmock('./native');
        }
    });

    it('reports the committed binding while the supervisor retains a failed stop for the next foreground recovery', async () => {
        const origin = 'https://home.example.test:8443';
        const binding = { label: 'Replacement', issuer: null, expiresAt: null, status: 'available', managed: false, locked: false } as const;
        let bindingId = 'previous';
        let allowStop = false;
        const listening = new Map<number, string>();
        const native = {
            async prepareBinding() { return { status: 'ready' as const, bindingId }; },
            async startEndpoint(_origin: string, id: string) {
                const port = id === 'previous' ? 49151 : 49152;
                listening.set(port, id);
                return { handle: id, port, capability: 'local-header' };
            },
            async stopEndpoint(handle: string) {
                if (handle === 'previous' && !allowStop) throw new Error('device stop failed');
                for (const [port, id] of listening) if (id === handle) listening.delete(port);
            },
            async isEndpointListening(_origin: string, id: string, port: number) { return listening.get(port) === id; },
            async commitTrial() {
                bindingId = 'replacement';
                return { status: 'committed' as const, binding, previousBindingId: 'previous', cleanupFailed: true };
            },
        };
        vi.resetModules();
        vi.doMock('./native', () => ({ homeClientCertificateNative: native }));
        const runtime = await import('./runtime');
        const { log } = await import('@/log');
        const { createHomeCertificateAttempt } = await import('./selection');
        const previous = await runtime.prepareHomeClientCertificateEndpoint(origin, null);
        try {
            const previousLogCount = log.getCount();
            await expect(runtime.commitVerifiedHomeClientCertificate(origin, createHomeCertificateAttempt(origin, 'trial'))).resolves.toBeNull();
            expect(log.getLogs().slice(previousLogCount)).toEqual(expect.arrayContaining([
                expect.stringMatching(/^\[homeClientCertificate\].*retired certificate material/),
            ]));
            expect(listening.get(49151)).toBe('previous');
            expect(() => previous?.endpoint.requestUrl(origin + '/v1/features')).toThrow('client_certificate_unavailable');
            const replacement = await runtime.prepareHomeClientCertificateEndpoint(origin, null);
            try {
                expect(replacement?.bindingId).toBe('replacement');
                allowStop = true;
                await runtime.homeClientCertificateEndpointActivity.markForeground();
                expect([...listening.values()]).toEqual(['replacement']);
            } finally {
                await replacement?.endpoint.release();
            }
        } finally {
            allowStop = true;
            await previous?.endpoint.release();
            vi.doUnmock('./native');
        }
    });

    it('retires an unsolicited native close and reacquires without touching the neighboring Home', async () => {
        const first = 'https://home.example.test:8443';
        const second = 'https://home.example.test:9443';
        const listening = new Map<number, string>();
        let nativeId = 0;
        let emitClosed: ((event: { leaseId: string }) => void) | undefined;
        const native = {
            async prepareBinding() { return { status: 'ready', bindingId: 'approved' }; },
            async startEndpoint(address: string) {
                const port = Number(new URL(address).port);
                const handle = String(++nativeId);
                listening.set(port, handle);
                return { handle, port, capability: 'local-header' };
            },
            async stopEndpoint(handle: string) {
                for (const [port, current] of listening) {
                    if (current === handle) listening.delete(port);
                }
            },
            async isEndpointListening(_origin: string, _binding: string, port: number) {
                return listening.has(port);
            },
            addListener(event: string, listener: typeof emitClosed) {
                if (event === 'endpointClosed') emitClosed = listener;
                return { remove() { emitClosed = undefined; } };
            },
        };
        vi.resetModules();
        vi.doMock('./native', () => ({ homeClientCertificateNative: native }));
        const runtime = await import('./runtime');
        const recover = vi.fn();
        const unsubscribe = runtime.subscribeHomeClientCertificateEndpointRecovery(recover);
        const old = await runtime.prepareHomeClientCertificateEndpoint(first, null);
        const neighbor = await runtime.prepareHomeClientCertificateEndpoint(second, null);
        try {
            expect(emitClosed).toBeTypeOf('function');
            if (!old || !neighbor || !emitClosed) throw new Error('Expected two live protected endpoints');
            listening.delete(8443);
            emitClosed({ leaseId: old.endpoint.leaseId });
            await vi.waitFor(() => expect(recover).toHaveBeenCalledWith({ kind: 'endpoint_lost', leaseId: old.endpoint.leaseId }));
            const next = await runtime.prepareHomeClientCertificateEndpoint(first, null);
            try {
                await old.endpoint.release();
                expect(next?.endpoint.leaseId).not.toBe(old.endpoint.leaseId);
                expect(listening.get(8443)).toBe(next?.endpoint.leaseId);
                expect(listening.get(9443)).toBe(neighbor.endpoint.leaseId);
            } finally {
                await next?.endpoint.release();
            }
        } finally {
            unsubscribe();
            await Promise.all([old?.endpoint.release(), neighbor?.endpoint.release()]);
            vi.doUnmock('./native');
        }
    });

    it('lets the old request abort even when its native binding read does not settle', async () => {
        let completeOldRead!: (binding: HomeCertificateBindingResolution) => void;
        boundary.prepareBinding
            .mockImplementationOnce(() => new Promise(resolve => { completeOldRead = resolve; }))
            .mockResolvedValueOnce({ status: 'unbound' });
        const old = new AbortController();
        const address = 'https://home.example.test:8443';
        const pending = prepareHomeClientCertificateEndpoint(address, null, old.signal);
        const result = pending.catch((error: unknown) => error);

        old.abort();
        try {
            await expect(prepareHomeClientCertificateEndpoint(address, null)).resolves.toBeNull();
            await expect(Promise.race([result, Promise.resolve('binding read still blocking')]))
                .resolves.toMatchObject({ name: 'AbortError' });
        } finally {
            completeOldRead({ status: 'unbound' });
            await result;
        }
    });

    it('refuses a selected attempt when the installed native binary has no certificate transport', async () => {
        const origin = 'https://home.example.test:8443';
        const native: HomeClientCertificateNative = {
            async prepareBinding() { return { status: 'unbound' }; },
            async readBinding() { return null; },
            async choose() {
                return {
                    status: 'selected',
                    binding: { label: 'Test certificate', issuer: null, expiresAt: null, status: 'available', managed: false, locked: false },
                };
            },
            async cancel() {},
            async commitTrial() { return { status: 'failed', code: 'client_certificate_unavailable' }; },
            async removeBinding() { return { status: 'removed', previousBindingId: null }; },
            addListener() { return { remove() {} }; },
        };
        vi.resetModules();
        const { createHomeClientCertificateSelection } = await import('./selection');
        const selection = createHomeClientCertificateSelection({ origin, native, nextAttemptId: () => 'trial', mode: 'connect' });
        await expect(selection.choose()).resolves.toBe('selected');

        vi.doMock('./native', () => ({ homeClientCertificateNative: null }));
        try {
            const installed = await import('./runtime');
            await expect(installed.prepareHomeClientCertificateEndpoint(origin, null)).resolves.toBeNull();
            await expect(installed.prepareHomeClientCertificateEndpoint(origin, selection.getSnapshot().certificateAttempt))
                .rejects.toMatchObject({ code: 'client_certificate_unsupported' });
        } finally {
            vi.doUnmock('./native');
            selection.cancel();
        }
    });
});
