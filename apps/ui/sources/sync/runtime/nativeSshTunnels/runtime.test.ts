import { describe, expect, it, vi } from 'vitest';
import type { NativeSshHostKeyPromptEvent, NativeSshHostKeyVerification, NativeSshModule } from '@happier-dev/ssh-native';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';

import type { NativeSshTunnelLease, NativeSshTunnelSnapshot, NativeSshTunnelSupervisor } from './types';

// Only the native SDK and the external socket/HTTP transports are replaced in the Account-lifecycle case.
let nativeModule: NativeSshModule | null = null;
vi.mock('@happier-dev/ssh-native', async importOriginal => ({
    ...await importOriginal<typeof import('@happier-dev/ssh-native')>(),
    getOptionalHappierSshNativeModule: () => nativeModule,
}));
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();
// Load the app graph once after its transport boundaries, before timing the
// Account/SDK lifecycle exercised by these cases.
await loadSyncSingletonForTests();

function createLease(status: NativeSshTunnelLease['status'] = 'ready'): NativeSshTunnelLease {
    return {
        leaseId: 'lease-a',
        key: 'key-a',
        remoteHostId: 'host-a',
        localUrl: 'http://127.0.0.1:49152',
        channelMode: 'loopback-port',
        purpose: 'server-http',
        status,
        startedAt: '2026-05-06T10:00:00.000Z',
    };
}

function createRequest() {
    return {
        remoteHostId: 'host-a',
        sshTarget: 'dev@10.0.0.5',
        destinationHost: '127.0.0.1' as const,
        destinationPort: 3005,
        purpose: 'server-http' as const,
        credentialsRef: {
            remoteHostId: 'host-a',
            credentialId: 'cred-a',
            storage: 'session-memory' as const,
        },
    };
}

describe('app native SSH tunnel runtime', () => {
    it('publishes only changed tunnel snapshots while retaining real lease reference counts and suspension transitions', async () => {
        const { createNativeSshTunnelSupervisor } = await import('./supervisor');
        const { createNativeSshTunnelRuntime } = await import('./runtime');
        // Native tunnel handles and HTTP health are the external boundaries; lease/refcount logic stays real.
        const supervisor = createNativeSshTunnelSupervisor({ adapter: {
            startLoopbackTunnel: async () => ({ nativeTunnelId: 'publication-native', localPort: 49152 }),
            stopLoopbackTunnel: async () => undefined,
        } });
        const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
            const url = new URL(input instanceof Request ? input.url : String(input));
            if (url.origin === 'http://127.0.0.1:49152' && url.pathname === '/health') return Response.json({ ok: true });
            throw new Error(`Unexpected tunnel health request ${url.origin}${url.pathname}`);
        });
        const runtime = createNativeSshTunnelRuntime({ supervisor });
        const notifications = vi.fn();
        const stop = runtime.subscribe(notifications);
        try {
            const lease = await runtime.ensureTunnel(createRequest());
            expect(runtime.listTunnels().leases).toHaveLength(1);
            expect(notifications).toHaveBeenCalledTimes(1);
            await runtime.ensureTunnel(createRequest());
            await runtime.releaseTunnel(lease.leaseId);
            await runtime.markForeground();
            expect(runtime.listTunnels().leases).toHaveLength(1);
            expect(notifications).toHaveBeenCalledTimes(1);
            runtime.markSuspended();
            expect(runtime.listTunnels().leases[0]?.status).toBe('degraded');
            expect(notifications).toHaveBeenCalledTimes(2);
            runtime.markSuspended();
            expect(notifications).toHaveBeenCalledTimes(2);
            await runtime.markForeground();
            expect(runtime.listTunnels().leases[0]?.status).toBe('ready');
            expect(notifications).toHaveBeenCalledTimes(3);
            await runtime.releaseTunnel(lease.leaseId);
            expect(runtime.listTunnels().leases).toEqual([]);
            expect(notifications).toHaveBeenCalledTimes(4);
            await runtime.releaseTunnel(lease.leaseId);
            expect(notifications).toHaveBeenCalledTimes(4);
        } finally { stop(); await runtime.dispose(); fetch.mockRestore(); }
    });

    it('reuses remembered host keys and remembers only an accepted replacement', async () => {
        const owner = await import('./runtime');
        const { getRemoteHostTrustedHostKeyStore } = await import('@/sync/domains/remoteHosts/hostKeys/trustedHostKeyStore');
        const store = getRemoteHostTrustedHostKeyStore();
        const request = createRequest();
        const lookup = { host: '10.0.0.5', port: 22, algorithm: 'ssh-ed25519' };
        const oldFingerprint = 'SHA256:old-fixture';
        const newFingerprint = 'SHA256:new-fixture';
        let fingerprint = oldFingerprint;
        let listener: ((event: NativeSshHostKeyPromptEvent) => void) | null = null;
        let response = createDeferred<NativeSshHostKeyVerification>();
        nativeModule = {
            getAvailability: () => ({ available: true, platform: 'android', engine: 'russh', moduleVersion: '0.0.0',
                supportsLoopbackTunnel: true, supportsPersistentHostKeyStorage: false }),
            exec: vi.fn(),
            cancelRequest: vi.fn(async () => undefined),
            addListener(eventName, callback) {
                if (eventName === 'hostKeyPrompt') listener = callback;
                return { remove() { listener = null; } };
            },
            async respondToHostKeyPrompt(_promptId, answer) { response.resolve(answer); },
            async startLoopbackTunnel(input) {
                const prompt = listener;
                if (!prompt) throw new Error('Missing host-key listener');
                response = createDeferred<NativeSshHostKeyVerification>();
                prompt({ ...lookup, requestId: input.requestId, promptId: 'host-key-fixture',
                    fingerprintSha256: fingerprint, status: 'unknown' });
                const answer = await response.promise;
                if (answer.decision !== 'accept-once' || answer.fingerprintSha256 !== fingerprint) {
                    throw new Error('Host key declined by fixture');
                }
                return { nativeTunnelId: 'trusted-native', localPort: 49152 };
            },
            stopLoopbackTunnel: vi.fn(async () => undefined),
        };
        const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ ok: true }));
        let accept = true;
        const prompt = vi.fn(async (event: NativeSshHostKeyPromptEvent): Promise<NativeSshHostKeyVerification> =>
            accept ? { decision: 'accept-once', fingerprintSha256: event.fingerprintSha256 }
                : { decision: 'reject', reason: 'Declined in test' });
        await owner.disposeNativeSshTunnelRuntime();
        store.clear();
        try {
            owner.setNativeSshTunnelHostKeyPromptResolver(prompt);
            store.trust({ ...lookup, fingerprintSha256: oldFingerprint, nowMs: 1 });
            const runtime = owner.getNativeSshTunnelRuntime();
            const connect = async () => {
                owner.setNativeSshTunnelCredentialResolution(request.credentialsRef, { auth: { username: 'dev', password: 'fixture' } });
                const lease = await runtime.ensureTunnel(request);
                await runtime.releaseTunnel(lease.leaseId);
            };

            await connect();
            expect.soft(prompt).not.toHaveBeenCalled();
            expect.soft(store.get(lookup)?.lastSeenAtMs).toBeGreaterThan(1);

            fingerprint = newFingerprint;
            accept = false;
            await expect(connect()).rejects.toThrow();
            expect.soft(prompt.mock.lastCall?.[0]).toMatchObject({
                status: 'changed', fingerprintSha256: newFingerprint, existingFingerprintSha256: oldFingerprint,
            });
            expect.soft(store.get(lookup)?.fingerprintSha256).toBe(oldFingerprint);

            accept = true;
            await connect();
            expect.soft(store.get(lookup)?.fingerprintSha256).toBe(newFingerprint);
            prompt.mockClear();
            await connect();
            expect.soft(prompt).not.toHaveBeenCalled();

            store.clear();
            prompt.mockClear();
            await connect();
            await connect();
            expect.soft(prompt.mock.calls.map(([event]) => event.status)).toEqual(['unknown', 'unknown']);
            expect.soft(store.get(lookup)).toBeNull();
        } finally {
            store.clear();
            owner.setNativeSshTunnelHostKeyPromptResolver(null);
            await owner.disposeNativeSshTunnelRuntime();
            nativeModule = null;
            fetch.mockRestore();
        }
    });

    it('withdraws pending native acceptance on Account retirement while the incumbent subscriber follows the next Account', async () => {
        const pendingReached = createDeferred<void>();
        const finishPending = createDeferred<void>();
        const releaseReached = createDeferred<void>();
        const finishRelease = createDeferred<void>();
        const liveHandles = new Set<string>();
        nativeModule = {
            getAvailability: () => ({ available: true, platform: 'android', engine: 'russh', moduleVersion: '0.0.0',
                supportsLoopbackTunnel: true, supportsPersistentHostKeyStorage: false }),
            exec: vi.fn(), cancelRequest: vi.fn(async () => undefined),
            startLoopbackTunnel: async request => {
                const pending = request.destinationPort === 3006;
                if (pending) { pendingReached.resolve(); await finishPending.promise; }
                const nativeTunnelId = pending ? 'native-pending-a' : request.auth.password === 'password-b' ? 'native-ready-b' : 'native-ready-a';
                const localPort = pending ? 49153 : 49152;
                liveHandles.add(nativeTunnelId);
                return { nativeTunnelId, localPort };
            },
            stopLoopbackTunnel: async nativeTunnelId => {
                if (nativeTunnelId === 'native-ready-a') { releaseReached.resolve(); await finishRelease.promise; }
                liveHandles.delete(nativeTunnelId);
            },
        } satisfies NativeSshModule;
        vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
            const url = new URL(input instanceof Request ? input.url : String(input));
            if (url.hostname === '127.0.0.1' && url.pathname === '/health') return Response.json({ ok: true });
            throw new Error(`Unexpected native acceptance HTTP request: ${url.origin}${url.pathname}`);
        });
        const request = async (input: string | URL | Request) => {
            const url = new URL(input instanceof Request ? input.url : String(input));
            if (url.pathname === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            if (url.pathname === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (url.pathname === '/v2/account/settings') return Response.json({ version: 0, content: { t: 'plain', v: {} } });
            if (url.pathname === '/v1/features') return Response.json(createRootLayoutFeaturesResponse());
            return Response.json({}, { status: 404 });
        };
        const owner = await import('./runtime');
        await owner.disposeNativeSshTunnelRuntime();
        let accountA: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
        let accountB: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
        let unsubscribe: (() => void) | undefined;
        let pending: Promise<Readonly<{ ok: boolean }>> | undefined;
        let releasing: Promise<void> | undefined;
        try {
            await loadSyncSingletonForTests();
            accountA = await restoreServerAccountForTest({ serverUrl: 'https://pending-native-home.example', accountId: 'account-a', request });
            const scopes = await import('@/sync/domains/scope/activeServerAccountScope');
            const lifetimeA = scopes.captureActiveServerAccountScopeLifetime();
            expect(lifetimeA?.scope.accountId).toBe('account-a');
            const caller = await import('@/components/settings/remoteHosts/remoteHostOutcomeActions');
            const config = { sshTarget: 'dev@10.0.0.5', sshPort: null, sshAuth: 'password' as const,
                password: 'password-a', identityFilePath: '', identityPrivateKey: '', sshConfigFilePath: '' };
            const tunnel = caller.buildNativeSshTunnelRequestFromRemoteHostConfig({ remoteHostId: 'host-a', config });
            const credentialsA = caller.buildNativeSshTunnelCredentialsFromRemoteHostConfig(config);
            if (!credentialsA) throw new Error('Expected native password material');
            owner.setNativeSshTunnelCredentialResolution(tunnel.credentialsRef, credentialsA);
            const runtime = owner.getNativeSshTunnelRuntime();
            const snapshots: NativeSshTunnelSnapshot[] = [];
            unsubscribe = runtime.subscribe(() => snapshots.push(runtime.listTunnels()));
            const firstLease = await runtime.ensureTunnel(tunnel);
            releasing = runtime.releaseTunnel(firstLease.leaseId);
            await releaseReached.promise;
            pending = runtime.ensureTunnel({ ...tunnel, destinationPort: 3006 })
                .then(() => ({ ok: true }), () => ({ ok: false }));
            await pendingReached.promise;
            await accountA.dispose();
            accountA = undefined;
            expect(lifetimeA?.isCurrent()).toBe(false);
            expect.soft(owner.readNativeSshTunnelCredentialResolution(tunnel.credentialsRef)).toBeNull();
            expect.soft(runtime.listTunnels().leases).toEqual([]);
            expect.soft(snapshots.at(-1)?.leases).toEqual([]);
            accountB = await restoreServerAccountForTest({ serverUrl: 'https://pending-native-home.example', accountId: 'account-b', request });
            expect(scopes.getActiveServerAccountScope()?.accountId).toBe('account-b');
            const credentialsB = caller.buildNativeSshTunnelCredentialsFromRemoteHostConfig({ ...config, password: 'password-b' });
            if (!credentialsB) throw new Error('Expected native password material');
            owner.setNativeSshTunnelCredentialResolution(tunnel.credentialsRef, credentialsB);
            expect(owner.readNativeSshTunnelCredentialResolution(tunnel.credentialsRef)).toEqual(credentialsB);
            // Join the incumbent disposal while its old SDK start is still
            // held; B's admitted material must survive A's later rejection.
            const retirement = runtime.dispose();
            finishRelease.resolve();
            await releasing;
            expect.soft(owner.readNativeSshTunnelCredentialResolution(tunnel.credentialsRef)).toEqual(credentialsB);
            // B may re-admit the same addressed credential while A's other
            // accepted operation is still settling; neither old cleanup owns it.
            owner.setNativeSshTunnelCredentialResolution(tunnel.credentialsRef, credentialsB);
            finishPending.resolve();
            expect.soft(await pending).toEqual({ ok: false });
            await retirement;
            expect.soft(owner.readNativeSshTunnelCredentialResolution(tunnel.credentialsRef)).toEqual(credentialsB);
            expect.soft(owner.getNativeSshTunnelRuntime()).toBe(runtime);
            const leaseB = await owner.getNativeSshTunnelRuntime().ensureTunnel(tunnel);
            expect.soft([...liveHandles]).toEqual(['native-ready-b']);
            expect.soft(snapshots.at(-1)?.leases.map(lease => lease.leaseId)).toEqual([leaseB.leaseId]);
        } finally {
            finishRelease.resolve();
            finishPending.resolve();
            await releasing;
            await pending;
            unsubscribe?.();
            await accountB?.dispose();
            await accountA?.dispose();
            const runtime = owner.getNativeSshTunnelRuntime();
            for (const lease of runtime.listTunnels().leases) {
                await runtime.releaseTunnel(lease.leaseId);
                await runtime.releaseTunnel(lease.leaseId);
            }
            await owner.disposeNativeSshTunnelRuntime();
            nativeModule = null;
        }
    });

    it('withdraws retired Account credentials and does not reuse its authenticated lease for the same host in another Account', async () => {
        const liveNativeHandles = new Set<string>();
        const nativeStart = vi.fn<NonNullable<NativeSshModule['startLoopbackTunnel']>>(async request => {
            if (request.auth.password !== 'account-a-password') throw Object.assign(new Error('SSH authentication failed'), { code: 'authentication-failed' });
            liveNativeHandles.add('native-account-a');
            return { nativeTunnelId: 'native-account-a', localPort: 49152 };
        });
        nativeModule = { getAvailability: () => ({ available: true, platform: 'android', engine: 'russh', moduleVersion: '0.0.0',
            supportsLoopbackTunnel: true, supportsPersistentHostKeyStorage: false }),
            exec: vi.fn(), cancelRequest: vi.fn(async () => undefined), startLoopbackTunnel: nativeStart,
            stopLoopbackTunnel: vi.fn(async nativeTunnelId => { liveNativeHandles.delete(nativeTunnelId); }) } satisfies NativeSshModule;
        vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
            const url = new URL(input instanceof Request ? input.url : String(input));
            if (url.hostname === '127.0.0.1' && url.pathname === '/health') {
                return Response.json({ ok: liveNativeHandles.size > 0 }, { status: liveNativeHandles.size > 0 ? 200 : 503 });
            }
            throw new Error(`Unexpected native tunnel test HTTP request: ${url.origin}${url.pathname}`);
        });
        const request = async (input: string | URL | Request) => {
            const url = new URL(input instanceof Request ? input.url : String(input));
            if (url.pathname === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            if (url.pathname === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (url.pathname === '/v2/account/settings') return Response.json({ version: 0, content: { t: 'plain', v: {} } });
            if (url.pathname === '/v1/features') return Response.json(createRootLayoutFeaturesResponse());
            return Response.json({}, { status: 404 });
        };
        let accountA: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
        let accountB: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
        const owner = await import('./runtime');
        await owner.disposeNativeSshTunnelRuntime();
        try {
            await loadSyncSingletonForTests();
            accountA = await restoreServerAccountForTest({ serverUrl: 'https://native-account-home.example', accountId: 'account-a', request });
            const scopes = await import('@/sync/domains/scope/activeServerAccountScope');
            const lifetimeA = scopes.captureActiveServerAccountScopeLifetime();
            expect(lifetimeA?.scope.accountId).toBe('account-a');
            const caller = await import('@/components/settings/remoteHosts/remoteHostOutcomeActions');
            const config = { sshTarget: 'dev@10.0.0.5', sshPort: null, sshAuth: 'password' as const,
                password: 'account-a-password', identityFilePath: '', identityPrivateKey: '', sshConfigFilePath: '' };
            const tunnel = caller.buildNativeSshTunnelRequestFromRemoteHostConfig({ remoteHostId: 'host-a', config });
            const credentialsA = caller.buildNativeSshTunnelCredentialsFromRemoteHostConfig(config);
            if (!credentialsA) throw new Error('Expected admitted native password material');
            owner.setNativeSshTunnelCredentialResolution(tunnel.credentialsRef, credentialsA);
            const runtime = owner.getNativeSshTunnelRuntime();
            const firstLease = await runtime.ensureTunnel(tunnel);
            const sharedLease = await runtime.ensureTunnel(tunnel);
            expect(sharedLease.leaseId).toBe(firstLease.leaseId);
            expect([...liveNativeHandles]).toEqual(['native-account-a']);
            expect(nativeStart).toHaveBeenCalledWith(expect.objectContaining({ auth: { username: 'dev', password: 'account-a-password' } }));

            // This is an actual sign-out/sign-in, not a second cold restore over
            // a mounted Account whose credential boundary still answers for A.
            await accountA.dispose();
            accountA = undefined;
            expect(lifetimeA?.isCurrent()).toBe(false);
            // Retirement must revoke the OS transport capability, not merely prevent one later caller from borrowing it.
            expect.soft([...liveNativeHandles]).toEqual([]);
            expect.soft(owner.readNativeSshTunnelCredentialResolution(tunnel.credentialsRef)).toBeNull();
            accountB = await restoreServerAccountForTest({ serverUrl: 'https://native-account-home.example', accountId: 'account-b', request });
            expect(scopes.getActiveServerAccountScope()?.accountId).toBe('account-b');
            const credentialsB = caller.buildNativeSshTunnelCredentialsFromRemoteHostConfig({ ...config, password: 'invalid-account-b-password' });
            if (!credentialsB) throw new Error('Expected admitted native password material');
            owner.setNativeSshTunnelCredentialResolution(tunnel.credentialsRef, credentialsB);
            // A healthy Account-A transport cannot stand in for authenticating Account B's admitted input.
            await expect(owner.getNativeSshTunnelRuntime().ensureTunnel(tunnel)).rejects.toMatchObject({ code: 'authentication-failed' });
        } finally {
            await accountB?.dispose();
            await accountA?.dispose();
            const runtime = owner.getNativeSshTunnelRuntime();
            for (const lease of runtime.listTunnels().leases) {
                // This case made at most three acquisitions of the same concrete lease.
                await runtime.releaseTunnel(lease.leaseId);
                await runtime.releaseTunnel(lease.leaseId);
                await runtime.releaseTunnel(lease.leaseId);
            }
            await owner.disposeNativeSshTunnelRuntime();
            nativeModule = null;
        }
    });

    it('rejects new tunnel starts while the native app is suspended without starting native work', async () => {
        const { createNativeSshTunnelSupervisor } = await import('./supervisor');
        const { createNativeSshTunnelRuntime, disposeNativeSshTunnelRuntime } = await import('./runtime');
        const adapter = {
            startLoopbackTunnel: vi.fn(async () => ({ nativeTunnelId: 'suspended-native', localPort: 49152 })),
            stopLoopbackTunnel: vi.fn(async () => undefined),
        };
        const runtime = createNativeSshTunnelRuntime({ supervisor: createNativeSshTunnelSupervisor({ adapter }) });

        runtime.markSuspended();

        await expect(runtime.ensureTunnel(createRequest())).rejects.toThrow('native_ssh_tunnel_suspended');
        expect(adapter.startLoopbackTunnel).not.toHaveBeenCalled();
        await runtime.dispose();
        await disposeNativeSshTunnelRuntime();
    });

    it('clears every credential ref that reused the same lease after final release', async () => {
        const loaded = await import('./runtime').catch(() => null);
        expect(loaded).not.toBeNull();

        let releaseCalls = 0;
        const lease = createLease();
        const supervisor: NativeSshTunnelSupervisor = {
            retireTunnel: vi.fn(async () => undefined),
            ensureTunnel: vi.fn(async () => lease),
            listTunnels: vi.fn(() => ({
                leases: releaseCalls < 2 ? [lease] : [],
                platformLimitations: [],
            })),
            releaseTunnel: vi.fn(async () => {
                releaseCalls += 1;
            }),
            markSuspended: vi.fn(),
            markForeground: vi.fn(async () => undefined),
            dispose: vi.fn(async () => undefined),
        };
        const runtime = loaded!.createNativeSshTunnelRuntime({ supervisor });
        const firstRef = createRequest().credentialsRef;
        const secondRef = {
            remoteHostId: 'host-a',
            credentialId: 'cred-b',
            storage: 'session-memory' as const,
        };
        loaded!.setNativeSshTunnelCredentialResolution(firstRef, {
            auth: {
                username: 'dev',
                password: 'secret-a',
            },
        });
        loaded!.setNativeSshTunnelCredentialResolution(secondRef, {
            auth: {
                username: 'dev',
                password: 'secret-b',
            },
        });
        // Credential material is keyed by the full ref: a sibling ref that never
        // took part in the lease is untouched by its release.
        const siblingRef = {
            remoteHostId: 'host-a',
            credentialId: 'cred-sibling',
            storage: 'session-memory' as const,
        };
        const siblingCredentials = { auth: { username: 'dev', password: 'secret-sibling' } };
        loaded!.setNativeSshTunnelCredentialResolution(siblingRef, siblingCredentials);

        await runtime.ensureTunnel(createRequest());
        await runtime.ensureTunnel({
            ...createRequest(),
            credentialsRef: secondRef,
        });
        await runtime.releaseTunnel('lease-a');

        expect(loaded!.readNativeSshTunnelCredentialResolution(firstRef)).toEqual({
            auth: {
                username: 'dev',
                password: 'secret-a',
            },
        });
        expect(loaded!.readNativeSshTunnelCredentialResolution(secondRef)).toEqual({
            auth: {
                username: 'dev',
                password: 'secret-b',
            },
        });

        await runtime.releaseTunnel('lease-a');
        expect(loaded!.readNativeSshTunnelCredentialResolution(firstRef)).toBeNull();
        expect(loaded!.readNativeSshTunnelCredentialResolution(secondRef)).toBeNull();
        expect(loaded!.readNativeSshTunnelCredentialResolution(siblingRef)).toEqual(siblingCredentials);
        await loaded!.disposeNativeSshTunnelRuntime();
    });

    it('clears credential material when tunnel establishment fails', async () => {
        const loaded = await import('./runtime').catch(() => null);
        expect(loaded).not.toBeNull();

        const supervisor: NativeSshTunnelSupervisor = {
            retireTunnel: vi.fn(async () => undefined),
            ensureTunnel: vi.fn(async () => {
                throw new Error('native_ssh_tunnel_probe_failed');
            }),
            listTunnels: vi.fn(() => ({ leases: [], platformLimitations: [] })),
            releaseTunnel: vi.fn(async () => undefined),
            markSuspended: vi.fn(),
            markForeground: vi.fn(async () => undefined),
            dispose: vi.fn(async () => undefined),
        };
        const runtime = loaded!.createNativeSshTunnelRuntime({ supervisor });
        const credentialsRef = createRequest().credentialsRef;
        loaded!.setNativeSshTunnelCredentialResolution(credentialsRef, {
            auth: {
                username: 'dev',
                password: 'secret-a',
            },
        });

        await expect(runtime.ensureTunnel(createRequest())).rejects.toThrow('native_ssh_tunnel_probe_failed');

        expect(loaded!.readNativeSshTunnelCredentialResolution(credentialsRef)).toBeNull();
        await loaded!.disposeNativeSshTunnelRuntime();
    });

    it('clears credential material when final native tunnel release fails', async () => {
        const loaded = await import('./runtime').catch(() => null);
        expect(loaded).not.toBeNull();

        const lease = createLease();
        const supervisor: NativeSshTunnelSupervisor = {
            retireTunnel: vi.fn(async () => undefined),
            ensureTunnel: vi.fn(async () => lease),
            listTunnels: vi.fn(() => ({ leases: [lease], platformLimitations: [] })),
            releaseTunnel: vi.fn(async () => {
                throw new Error('native_stop_failed');
            }),
            markSuspended: vi.fn(),
            markForeground: vi.fn(async () => undefined),
            dispose: vi.fn(async () => undefined),
        };
        const runtime = loaded!.createNativeSshTunnelRuntime({ supervisor });
        const credentialsRef = createRequest().credentialsRef;
        loaded!.setNativeSshTunnelCredentialResolution(credentialsRef, {
            auth: {
                username: 'dev',
                password: 'secret-a',
            },
        });

        await runtime.ensureTunnel(createRequest());
        await expect(runtime.releaseTunnel('lease-a')).rejects.toThrow('native_stop_failed');

        expect(loaded!.readNativeSshTunnelCredentialResolution(credentialsRef)).toBeNull();
        await loaded!.disposeNativeSshTunnelRuntime();
    });
});
