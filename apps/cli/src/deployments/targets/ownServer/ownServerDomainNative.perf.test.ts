import { describe, expect, it, vi } from 'vitest';
import { createOwnServerDomainNative, createOwnServerStartFirstRoutesForHost } from './ownServerDomainNative';
import { ApiClient } from '@/api/api';

function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>(r => { resolve = r; });
    return { promise, resolve };
}

vi.mock('@/daemon/identity/store', () => ({
    readInstallationIdentityIfExistsSync: () => ({
        installationId: 'inst-1',
        publicKey: Buffer.alloc(32, 1).toString('base64url'),
        privateKey: Buffer.alloc(64, 2).toString('base64url'),
    }),
}));

vi.mock('@happier-dev/cli-common/machineSetup', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@happier-dev/cli-common/machineSetup')>();
    return {
        ...actual,
        observeNativeCaddyContainer: vi.fn(async () => ({
            status: 'ready' as const,
            containerId: 'caddy-1',
            containerName: 'caddy',
            adminSocketPath: '/tmp/caddy.sock',
            networkNames: ['app_default'],
            servers: [{ serverId: 'srv-public', listen: [':443'], tls: true, automaticHttpsDisabled: false, endpoints: [] }],
            containerOrigins: [],
        })),
        connectNativeCaddyNetworks: vi.fn(async () => ({ status: 'ready' as const })),
    };
});

describe('ownServerDomainNative performance (A6)', () => {
    it('parallelizes domain, environment, and targetLink artifact opens in createOwnServerDomainNative', async () => {
        const gates = new Map<string, ReturnType<typeof deferred<any>>>([
            ['dom-art', deferred()],
            ['env-art', deferred()],
            ['link-art', deferred()],
        ]);
        const started: string[] = [];

        const native = createOwnServerDomainNative({
            credentials: {} as any,
            serverId: 'srv-1',
            serverHttpBaseUrl: 'http://127.0.0.1:1',
            machineId: 'm-1',
            acquirePluginRuntimeRegistryLease: async () => ({
                registry: { projectManagedServices: { listProjectServices: () => [] } },
                release: async () => {},
            }) as any,
            async open(id) {
                started.push(id);
                if (started.length === 3) {
                    gates.get('dom-art')!.resolve(null);
                    gates.get('env-art')!.resolve(null);
                    gates.get('link-art')!.resolve(null);
                }
                return gates.get(id)!.promise;
            },
            readEnvironment: async () => { throw new Error('unused'); },
            readReceipt: async () => { throw new Error('unused'); },
        });

        const job = {
            v: 1,
            kind: 'domain' as const,
            actionId: 'deployments.domains.add' as const,
            machineId: 'm-1',
            installationId: 'inst-1',
            expectedDomainRevision: 1,
            actionOperationId: 'op-1',
            input: { serverId: 'srv-1', environmentId: 'env-1', targetLinkId: 'link-1', domainId: 'dom-1' },
            capture: {
                desired: true,
                listener: 'public' as const,
                dockerEngineId: 'eng-1',
                placement: { targetLinkId: 'link-1', machineId: 'm-1', installationId: 'inst-1', nativeServer: 'srv-public' },
                content: { contentArtifactId: 'dom-art', contentHeaderVersion: 1, contentBodyVersion: 1 },
                environmentContent: { contentArtifactId: 'env-art', contentHeaderVersion: 1, contentBodyVersion: 1 },
                targetLinkContent: { contentArtifactId: 'link-art', contentHeaderVersion: 1, contentBodyVersion: 1 },
            },
            topology: {
                members: [{ machineId: 'm-1', installationId: 'inst-1' }],
                machines: [{
                    machineId: 'm-1', installationId: 'inst-1', dockerEngineId: 'eng-1',
                    privateNetworks: [], replicas: [],
                    caddy: { status: 'ready', containerId: 'c1', containerName: 'caddy', adminSocketPath: '/tmp/s', networkNames: [], servers: [] },
                }],
            },
        } as any;

        // If opens are serial, waiting for all 3 to start deadlocks!
        await Promise.race([
            native(job, {}),
            new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Deadlock: placement artifact opens were serialized')), 500)),
        ]);
        expect(started.sort()).toEqual(['dom-art', 'env-art', 'link-art']);
    });

    it('parallelizes placement artifact reads with mapWithConcurrency and skips Home getMachine in createOwnServerStartFirstRoutesForHost', async () => {
        const getMachineSpy = vi.spyOn(ApiClient, 'create').mockImplementation(async () => {
            throw new Error('createOwnServerStartFirstRoutesForHost must not call Home getMachine for local Caddy');
        });
        const getRequesterMachineSpy = vi.spyOn(ApiClient, 'getRequesterMachine').mockImplementation(async () => {
            throw new Error('createOwnServerStartFirstRoutesForHost must not call Home getRequesterMachine for local Caddy');
        });

        try {
            const ids = ['art-1', 'art-2', 'art-3', 'art-4'];
            const gates = new Map(ids.map(id => [id, deferred<any>()]));
            const started: string[] = [];

            const readRoutes = createOwnServerStartFirstRoutesForHost({
                credentials: {} as any,
                serverId: 'srv-1',
                serverHttpBaseUrl: 'http://127.0.0.1:1',
                machineId: 'm-1',
                async open(id) {
                    started.push(id);
                    if (started.length === ids.length) {
                        for (const k of ids) {
                            gates.get(k)!.resolve({
                                artifactId: k,
                                header: { kind: 'deployment-domain.v1', title: 'Domain' },
                                body: JSON.stringify({
                                    v: 1, hostname: `${k}.example.test`, addressKind: 'custom',
                                    target: { kind: 'service', service: 'web', port: 3000 },
                                }),
                                revision: { headerVersion: 1, bodyVersion: 1 },
                            });
                        }
                    }
                    return gates.get(id)!.promise;
                },
                async list() {
                    return {
                        ok: true,
                        environmentId: 'env-1',
                        revision: 1,
                        nextCursor: null,
                        domains: ids.map((artId, idx) => ({
                            v: 1,
                            id: `dom-${idx + 1}`,
                            environmentId: 'env-1',
                            targetLinkId: 'link-1',
                            revision: 1,
                            state: 'active',
                            contentArtifactId: artId,
                            contentHeaderVersion: 1,
                            contentBodyVersion: 1,
                            createdByAccountId: 'acc',
                            createdAtMs: 1,
                            updatedAtMs: 1,
                            placements: [{
                                placement: {
                                    machineId: 'm-1',
                                    installationId: 'inst-1',
                                    targetLinkId: 'link-1',
                                    nativeServer: 'srv-public',
                                },
                                content: {
                                    contentArtifactId: artId,
                                    contentHeaderVersion: 1,
                                    contentBodyVersion: 1,
                                },
                                dockerEngineId: 'eng-1',
                                listener: 'public',
                                desired: true,
                                state: 'active',
                            }],
                        })),
                    } as any;
                },
            });

            // Without openMany provided, readRoutes must still parallelize opens with concurrency 4
            // and never call Home ApiClient for Caddy observation!
            await Promise.race([
                readRoutes({
                    actionId: 'deployments.deploy',
                    input: { environmentId: 'env-1', targetLinkId: 'link-1' },
                    context: {},
                } as any, {
                    installationId: 'inst-1',
                    affectedServices: ['web'],
                    environmentOwner: { kind: 'account', accountId: 'owner' },
                    signal: new AbortController().signal,
                    context: {} as any,
                    docker: { engineId: 'eng-1', run: async () => ({ exitCode: 0, stdout: '', stderr: '' }) } as any,
                }).catch(() => {}),
                new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Deadlock: start-first placement artifact opens were serialized')), 500)),
            ]);
            expect(started.sort()).toEqual(ids);
            expect(getMachineSpy).not.toHaveBeenCalled();
            expect(getRequesterMachineSpy).not.toHaveBeenCalled();
        } finally {
            getMachineSpy.mockRestore();
            getRequesterMachineSpy.mockRestore();
        }
    });
});
