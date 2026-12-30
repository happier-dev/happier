import { connect, createServer } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { stat } from 'node:fs/promises';
import { once } from 'node:events';
import nacl from 'tweetnacl';
import { expect, it } from 'vitest';
import { tryAcquireAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';
import { withOwnServerBuildFixture, withOwnServerRemoteReferenceFixture } from './buildReceipt.testkit';
import { createDeploymentVariableBindingV1 } from '@happier-dev/deployment-protocol/testing/v1';
import { machineSecretGrantTestIssuer, machineSecretGrantTestKeys } from '@/deployments/secrets/machineSecretGrant.testkit';
import { sealMachineSecretGrant } from '@/deployments/secrets/machineSecretGrant';
import { prepareEnvironmentSecretBindingsForLaunch } from '@/deployments/secrets/prepareEnvironmentSecretBindingsForLaunch';
import { resolvePrivateServiceReferenceMaterialForHost, type PrivateServiceExportAdmissionForHost } from './privateServiceReference';
import { restorePrivateServiceReferencesForHost } from './privateServiceReferenceRecovery';
import { createRelayDockerFixture } from './privateServiceContainerBridge.testkit';

it('rebinds the recorded native reference address on restart and closes it with retained observation custody', async () => {
    await withOwnServerRemoteReferenceFixture(async ({ host, request, environment, referenceEnvironment, custody }) => {
        referenceEnvironment.content.ownServer!.serviceExports = [{ key: 'database', service: 'db', containerPort: 5432,
            scheme: 'postgres', exposure: 'loopback', transport: { kind: 'iroh' } }];
        const lease = tryAcquireAuthoritativePluginRuntimeRegistryLease();
        if (!lease) throw new Error('The real source service owner must be mounted');
        const server = createServer();
        server.listen(0, '127.0.0.1'); await once(server, 'listening');
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('TCP address required');
        await new Promise<void>(resolve => server.close(() => resolve()));
        try {
            const recovery = await restorePrivateServiceReferencesForHost({ environmentId: environment.environment.id,
                referenceAddresses: [{ machineId: host.machineId, installationId: 'installation-c', phase: 'runtime', name: 'DATABASE_URL',
                    source: { kind: 'reference', environmentId: 'source-database', export: 'database', via: 'privateNetwork' },
                    address: `postgres://127.0.0.1:${address.port}`, route: { kind: 'iroh', observedPath: 'direct' } }],
                host: { ...host, async acquireServiceExportForward(input) {
                    expect(input.preferredListenPort).toBe(address.port);
                    expect(input.serviceExport.destination).toEqual({ host: '127.0.0.1', port: 25432 });
                    server.listen(input.preferredListenPort, '127.0.0.1'); await once(server, 'listening');
                    return { host: '127.0.0.1', port: address.port, observedPath: 'direct',
                        close: () => new Promise<void>(resolve => server.close(() => resolve())) };
                } }, context: request.context, signal: new AbortController().signal,
                owner: lease.registry.projectManagedServices, homeServerIdentityId: host.serverId,
                installationId: 'installation-c', privateKey: nacl.sign.keyPair.fromSeed(custody.installations[0]!.seed).secretKey,
                readEnvironment: async ({ environmentId }) => environmentId === environment.environment.id ? environment : referenceEnvironment,
            });
            expect(server.listening).toBe(true);
            await recovery.close();
            expect(server.listening).toBe(false);
        } finally { if (server.listening) await new Promise<void>(resolve => server.close(() => resolve())); await lease.release(); }
    }, { buildReference: true, referenceBindAddress: '127.0.0.1' });
});

it('replays whole and split database references from the launch receipt on one original listener', async () => {
    const database = new DatabaseSync(':memory:');
    database.exec("CREATE TABLE moved_data (value TEXT); INSERT INTO moved_data VALUES ('retained row')");
    const upstream = createServer(socket => {
        const row = database.prepare('SELECT value FROM moved_data').get();
        socket.end(String(row?.value));
    });
    upstream.listen(0, '127.0.0.1');
    await once(upstream, 'listening');
    const destination = upstream.address();
    if (!destination || typeof destination === 'string') throw new Error('Database TCP address required');
    try {
        await withOwnServerRemoteReferenceFixture(async ({ host, request, environment, referenceEnvironment, receipt }) => {
            const lease = tryAcquireAuthoritativePluginRuntimeRegistryLease();
            if (!lease) throw new Error('Source service owner required');
            const installationId = 'installation-c';
            const keys = await machineSecretGrantTestKeys();
            const source = { kind: 'reference', environmentId: referenceEnvironment.environment.id,
                export: 'database', via: 'auto' } as const;
            const subject = { v: 1 as const, kind: 'environmentValues' as const, environmentId: environment.environment.id,
                machineId: host.machineId, installationId };
            const phase = 'runtime' as const;
            const bindings = [
                createDeploymentVariableBindingV1({ phase, name: 'DATABASE_USERNAME', source: { kind: 'value', value: 'reader' } }),
                createDeploymentVariableBindingV1({ phase, name: 'DATABASE_URL',
                    source: { ...source, via: 'privateNetwork', login: { username: 'DATABASE_USERNAME' } } }),
                createDeploymentVariableBindingV1({ phase, name: 'DATABASE_HOST', source: { ...source, component: 'host' } }),
                createDeploymentVariableBindingV1({ phase, name: 'DATABASE_PORT', source: { ...source, component: 'port' } }),
            ];
            const grants = await Promise.all(bindings.map(async ({ name, source: definition, grantRef }) => {
                if (!grantRef || definition.kind === 'secret') throw new Error('Reference grant expected');
                const binding = { purpose: 'variable' as const, phase, grantRef };
                return sealMachineSecretGrant({ issuer: machineSecretGrantTestIssuer,
                    subject: { ...subject, binding }, installationXWingPublicKey: keys.xWingPublicKey,
                    content: { kind: 'environmentValues', binding: { ...binding, name }, definition } });
            }));
            const intake = { host, context: request.context, owner: lease.registry.projectManagedServices,
                actionId: request.actionId, signal: new AbortController().signal, homeServerIdentityId: host.serverId,
                installationId, privateKey: nacl.sign.keyPair.fromSeed(keys.seed).secretKey,
                readEnvironment: async ({ environmentId }: { environmentId: string }) =>
                    environmentId === environment.environment.id ? environment : referenceEnvironment };
            // Only the carrier boundary is substituted. Both listener lifetimes carry real TCP.
            const listen = async (target: { host: string; port: number }, port = 0) => {
                const server = createServer(socket => {
                    const peer = connect(target);
                    peer.pipe(socket).pipe(peer);
                });
                server.listen(port, '127.0.0.1');
                await once(server, 'listening');
                const address = server.address();
                if (!address || typeof address === 'string') throw new Error('Forward TCP address required');
                return { host: '127.0.0.1', port: address.port, observedPath: 'direct' as const,
                    close: () => new Promise<void>(resolve => server.close(() => resolve())) };
            };
            const readDatabase = async (address: { host: string; port: number }) => {
                const socket = connect(address);
                try {
                    const chunks: Buffer[] = [];
                    for await (const chunk of socket) chunks.push(chunk);
                    return Buffer.concat(chunks).toString();
                } finally { socket.destroy(); }
            };
            try {
                const forward = await listen({ host: '127.0.0.1', port: destination.port });
                let splitEndpoint: { host: string; port: number };
                let wholeUrl: URL;
                try {
                    const launch = await prepareEnvironmentSecretBindingsForLaunch({ ...subject, phase, bindings, grants,
                        installationXWingSeed: keys.xWingSeed, async assertCurrent() {},
                        resolveNonSecret: source => {
                            if (source.kind !== 'reference') throw new Error('Reference expected');
                            return resolvePrivateServiceReferenceMaterialForHost({ ...intake, environment, source,
                                async acquireForward() { return forward; } });
                        } });
                    try {
                        splitEndpoint = { host: launch.env.DATABASE_HOST!, port: Number(launch.env.DATABASE_PORT) };
                        wholeUrl = new URL(launch.env.DATABASE_URL!);
                        expect(wholeUrl.username).toBe('reader');
                        expect(await readDatabase(splitEndpoint)).toBe('retained row');
                        expect(await readDatabase({ host: wholeUrl.hostname, port: Number(wholeUrl.port) })).toBe('retained row');
                        expect(await host.writeTransition({ environmentId: environment.environment.id, deploymentId: receipt.deployment.id,
                            receiptHeader: receipt.deployment, expectedRevision: receipt.deployment.revision, context: request.context, state: 'succeeded',
                            content: { ...receipt.content, ownServer: { ...receipt.content.ownServer!,
                                referenceAddresses: launch.referenceAddresses } } })).toMatchObject({ ok: true });
                    } finally { launch.dispose(); }
                } finally { await forward.close(); }

                const stored = await host.readReceipt({ environmentId: environment.environment.id,
                    deploymentId: receipt.deployment.id, context: request.context });
                const referenceAddresses = stored.content.ownServer!.referenceAddresses!;
                let recoveredForwards = 0;
                const recovered = await restorePrivateServiceReferencesForHost({ ...intake, environmentId: environment.environment.id,
                    referenceAddresses, host: { ...host, async acquireServiceExportForward({ serviceExport, preferredListenPort }) {
                        recoveredForwards++;
                        return listen(serviceExport.destination, preferredListenPort);
                    } } });
                try {
                    expect(recoveredForwards).toBe(1);
                    expect(await readDatabase(splitEndpoint)).toBe('retained row');
                    expect(await readDatabase({ host: wholeUrl.hostname, port: Number(wholeUrl.port) })).toBe('retained row');
                } finally { await recovered.close(); }

                const olderAddresses = referenceAddresses.filter(reference => reference.source.component).map(reference => {
                    if (reference.route?.kind !== 'iroh') throw new Error('Iroh route expected');
                    const { listenerUrl: _listenerUrl, ...route } = reference.route;
                    return { ...reference, route };
                });
                await expect(restorePrivateServiceReferencesForHost({ ...intake, environmentId: environment.environment.id,
                    referenceAddresses: olderAddresses, host: { ...host, async acquireServiceExportForward({ serviceExport, preferredListenPort }) {
                        recoveredForwards++;
                        return listen(serviceExport.destination, preferredListenPort);
                    } } })).rejects.toMatchObject({ errorCode: 'reference_unavailable',
                    message: 'Retained private service reference is unavailable; retry or redeploy' });
                expect(recoveredForwards).toBe(1);
            } finally { await lease.release(); }
        }, { referenceIroh: true, referenceNetworkObserved: false,
            referenceBindAddress: '127.0.0.1', referencePublishedPort: destination.port });
    } finally {
        await new Promise<void>(resolve => upstream.close(() => resolve()));
        database.close();
    }
});

it.skipIf(process.platform !== 'linux')('restores a recorded Iroh container alias without re-pinning its host forward', async () => {
    await withOwnServerRemoteReferenceFixture(async ({ host, request, environment, referenceEnvironment, custody }) => {
        referenceEnvironment.content.ownServer!.serviceExports = [{ key: 'database', service: 'db', containerPort: 5432,
            scheme: 'postgres', exposure: 'privateNetwork', privateNetwork: 'network', transport: { kind: 'iroh' } }];
        const lease = tryAcquireAuthoritativePluginRuntimeRegistryLease();
        if (!lease) throw new Error('The real source service owner must be mounted');
        const fixture = createRelayDockerFixture('consumer-network');
        const alias = 'happier-relay-00000000000000000000000000000001';
        const server = createServer();
        try {
            const recovery = await restorePrivateServiceReferencesForHost({ environmentId: environment.environment.id,
                referenceAddresses: [{ machineId: host.machineId, installationId: 'installation-c', phase: 'runtime', name: 'DATABASE_URL',
                    source: { kind: 'reference', environmentId: 'source-database', export: 'database', via: 'auto' },
                    address: `postgres://${alias}:8080`, route: { kind: 'iroh', observedPath: 'direct', containerNetworkId: 'consumer-network' } }],
                host: { ...host, async acquireServiceExportForward(input) {
                    expect(input.preferredListenPort).toBeUndefined();
                    expect(input.serviceExport.destination).toEqual({ host: '127.0.0.1', port: 25433 });
                    server.listen(0, '127.0.0.1'); await once(server, 'listening');
                    const address = server.address();
                    if (!address || typeof address === 'string') throw new Error('TCP address required');
                    return { host: '127.0.0.1', port: address.port, observedPath: 'direct',
                        close: () => new Promise<void>(resolve => server.close(() => resolve())) };
                } }, context: request.context, signal: new AbortController().signal,
                docker: fixture.docker, engine: { id: 'local', kind: 'native' },
                owner: lease.registry.projectManagedServices, homeServerIdentityId: host.serverId,
                installationId: 'installation-c', privateKey: nacl.sign.keyPair.fromSeed(custody.installations[0]!.seed).secretKey,
                readEnvironment: async ({ environmentId }) => environmentId === environment.environment.id ? environment : referenceEnvironment,
            });
            try { expect((await stat(fixture.socketPath(alias))).isSocket()).toBe(true); }
            finally { await recovery.close(); }
            expect(server.listening).toBe(false);
            expect(fixture.hasRelay(alias)).toBe(false);
        } finally { if (server.listening) await new Promise<void>(resolve => server.close(() => resolve())); await lease.release(); }
    }, { buildReference: true, referenceDualPublication: true });
});

it('recovers a native local reference without acquiring an Iroh self-route', async () => {
    await withOwnServerBuildFixture(async ({ host, request, environment, referenceEnvironment, custody }) => {
        const lease = tryAcquireAuthoritativePluginRuntimeRegistryLease();
        if (!lease) throw new Error('Source owner required');
        try {
            const restored = await restorePrivateServiceReferencesForHost({ environmentId: environment.environment.id,
                referenceAddresses: [{ machineId: host.machineId, installationId: 'installation-c', phase: 'runtime', name: 'DATABASE_URL',
                    source: { kind: 'reference', environmentId: 'source-database', export: 'database', via: 'auto' },
                    address: 'postgres://127.0.0.1:25432', route: { kind: 'local' } }],
                host: { ...host, async acquireServiceExportForward() { throw new Error('Iroh self-route attempted'); } },
                context: request.context, signal: new AbortController().signal, owner: lease.registry.projectManagedServices,
                homeServerIdentityId: host.serverId, installationId: 'installation-c',
                privateKey: nacl.sign.keyPair.fromSeed(custody.installations[0]!.seed).secretKey,
                readEnvironment: async ({ environmentId }) => environmentId === referenceEnvironment.environment.id ? referenceEnvironment : environment,
            });
            await restored.close();
        } finally { await lease.release(); }
    }, { buildReference: true, referenceIroh: true, referenceBindAddress: '127.0.0.1' });
});

it('leaves retained local container DNS and split host/port references with Docker after daemon recovery', async () => {
    await withOwnServerBuildFixture(async ({ host, request, environment, custody }) => {
        const lease = tryAcquireAuthoritativePluginRuntimeRegistryLease();
        if (!lease) throw new Error('Source owner required');
        try {
            const source = { kind: 'reference', environmentId: 'source-database', export: 'database', via: 'auto' } as const;
            const restored = await restorePrivateServiceReferencesForHost({ environmentId: environment.environment.id,
                referenceAddresses: [
                    { name: 'DATABASE_URL', address: 'postgres://source-project-db-1:5432', source },
                    { name: 'DB_MOVE_HOST', address: 'source-project-db-1', source: { ...source, component: 'host' as const } },
                    { name: 'DB_MOVE_PORT', address: '5432', source: { ...source, component: 'port' as const } },
                ].map(address => ({ ...address, machineId: host.machineId, installationId: 'installation-c', phase: 'runtime' as const,
                    route: { kind: 'local' as const, containerNetworkId: 'source-network' } })),
                host: { ...host, async acquireServiceExportForward() { throw new Error('A direct Docker route needs no forward'); } },
                context: request.context, signal: new AbortController().signal, owner: lease.registry.projectManagedServices,
                homeServerIdentityId: host.serverId, installationId: 'installation-c',
                privateKey: nacl.sign.keyPair.fromSeed(custody.installations[0]!.seed).secretKey,
                async readEnvironment() { throw new Error('Native container networking does not need listener recovery'); },
            });
            await restored.close();
        } finally { await lease.release(); }
    }, { buildReference: true, referenceIroh: true, referenceBindAddress: '127.0.0.1' });
});

it('deduplicates, memoizes environment reads, restores concurrently, and closes all acquired resources on partial failure', async () => {
    await withOwnServerRemoteReferenceFixture(async ({ host, request, environment, referenceEnvironment, custody }) => {
        referenceEnvironment.content.ownServer!.serviceExports = [
            { key: 'database', service: 'db', containerPort: 5432, scheme: 'postgres', exposure: 'loopback', transport: { kind: 'iroh' } },
            { key: 'database_ro', service: 'db', containerPort: 5432, scheme: 'postgres', exposure: 'loopback', transport: { kind: 'iroh' } },
        ];
        const lease = tryAcquireAuthoritativePluginRuntimeRegistryLease();
        if (!lease) throw new Error('The real source service owner must be mounted');
        const readEnvCounts = new Map<string, number>();
        let inFlight = 0;
        let maxInFlight = 0;
        let forwardAcquisitions = 0;
        const closedPorts: number[] = [];
        const restoredExports: Extract<PrivateServiceExportAdmissionForHost, { kind: 'iroh' }>[] = [];
        try {
            // 1) Happy path: 2 distinct exports + 1 duplicate entry
            const recovery = await restorePrivateServiceReferencesForHost({
                environmentId: environment.environment.id,
                referenceAddresses: [
                    { machineId: host.machineId, installationId: 'installation-c', phase: 'runtime', name: 'DATABASE_URL',
                        source: { kind: 'reference', environmentId: 'source-database', export: 'database', via: 'privateNetwork' },
                        address: 'postgres://127.0.0.1:45431', route: { kind: 'iroh', observedPath: 'direct' } },
                    { machineId: host.machineId, installationId: 'installation-c', phase: 'runtime', name: 'DATABASE_URL_DUP',
                        source: { kind: 'reference', environmentId: 'source-database', export: 'database', via: 'privateNetwork' },
                        address: 'postgres://reader@127.0.0.1:45431/records', route: { kind: 'iroh', observedPath: 'direct' } },
                    { machineId: host.machineId, installationId: 'installation-c', phase: 'runtime', name: 'DATABASE_RO_URL',
                        source: { kind: 'reference', environmentId: 'source-database', export: 'database_ro', via: 'privateNetwork' },
                        address: 'postgres://127.0.0.1:45432', route: { kind: 'iroh', observedPath: 'direct' } },
                ],
                host: {
                    ...host,
                    async acquireServiceExportForward(input) {
                        forwardAcquisitions += 1;
                        inFlight += 1;
                        maxInFlight = Math.max(maxInFlight, inFlight);
                        await new Promise<void>(resolve => setTimeout(resolve, 25));
                        inFlight -= 1;
                        const port = input.preferredListenPort!;
                        restoredExports.push({ kind: 'iroh', machineId: input.targetMachineId, scheme: 'postgres', serviceExport: input.serviceExport });
                        return { host: '127.0.0.1', port, observedPath: 'direct', async close() { closedPorts.push(port); } };
                    },
                },
                context: request.context, signal: new AbortController().signal,
                owner: lease.registry.projectManagedServices, homeServerIdentityId: host.serverId,
                installationId: 'installation-c', privateKey: nacl.sign.keyPair.fromSeed(custody.installations[0]!.seed).secretKey,
                readEnvironment: async ({ environmentId }) => {
                    readEnvCounts.set(environmentId, (readEnvCounts.get(environmentId) ?? 0) + 1);
                    return environmentId === environment.environment.id ? environment : referenceEnvironment;
                },
            });
            expect(forwardAcquisitions).toBe(2);
            expect(readEnvCounts.get(environment.environment.id)).toBe(1);
            expect(readEnvCounts.get('source-database')).toBe(1);
            expect(maxInFlight).toBe(2);
            // The check of a running release's addresses finds what the restart brought back.
            expect(restoredExports.map(admission => recovery.hasApplied(admission))).toEqual([true, true]);
            const [first] = restoredExports;
            expect(recovery.hasApplied({ ...first!, serviceExport: { ...first!.serviceExport, generation: 'replaced' } })).toBe(false);
            await recovery.close();
            expect(recovery.hasApplied(first!)).toBe(false);
            expect(closedPorts.sort()).toEqual([45431, 45432]);

            // 2) Partial failure: ref 1 resolves slowly AFTER ref 2 rejects; ref 1 must still be closed!
            let slowForwardClosed = false;
            await expect(restorePrivateServiceReferencesForHost({
                environmentId: environment.environment.id,
                referenceAddresses: [
                    { machineId: host.machineId, installationId: 'installation-c', phase: 'runtime', name: 'DATABASE_URL',
                        source: { kind: 'reference', environmentId: 'source-database', export: 'database', via: 'privateNetwork' },
                        address: 'postgres://127.0.0.1:45433', route: { kind: 'iroh', observedPath: 'direct' } },
                    { machineId: host.machineId, installationId: 'installation-c', phase: 'runtime', name: 'DATABASE_RO_URL',
                        source: { kind: 'reference', environmentId: 'source-database', export: 'database_ro', via: 'privateNetwork' },
                        address: 'postgres://127.0.0.1:45434', route: { kind: 'iroh', observedPath: 'direct' } },
                ],
                host: {
                    ...host,
                    async acquireServiceExportForward(input) {
                        if (input.preferredListenPort === 45434) {
                            throw new Error('forward_failed');
                        }
                        await new Promise<void>(resolve => setTimeout(resolve, 40));
                        return { host: '127.0.0.1', port: 45433, observedPath: 'direct', async close() { slowForwardClosed = true; } };
                    },
                },
                context: request.context, signal: new AbortController().signal,
                owner: lease.registry.projectManagedServices, homeServerIdentityId: host.serverId,
                installationId: 'installation-c', privateKey: nacl.sign.keyPair.fromSeed(custody.installations[0]!.seed).secretKey,
                readEnvironment: async ({ environmentId }) => environmentId === environment.environment.id ? environment : referenceEnvironment,
            })).rejects.toThrow();
            expect(slowForwardClosed).toBe(true);
        } finally { await lease.release(); }
    }, { buildReference: true, referenceBindAddress: '127.0.0.1' });
});

it('isolates PrivateServiceReferenceResolutionMemo across source environments and principals', async () => {
    await withOwnServerRemoteReferenceFixture(async ({ host, request, environment, referenceEnvironment, custody }) => {
        const { resolvePrivateServiceExportAdmissionForHost } = await import('./privateServiceReference');
        const { ApiClient } = await import('@/api/api');
        const { vi } = await import('vitest');
        referenceEnvironment.content.ownServer!.serviceExports = [
            { key: 'database', service: 'db', containerPort: 5432, scheme: 'postgres', exposure: 'loopback', transport: { kind: 'iroh' } },
        ];
        const secondSourceEnvironment = {
            ...referenceEnvironment,
            environment: { ...referenceEnvironment.environment, id: 'source-other' },
        };
        const lease = tryAcquireAuthoritativePluginRuntimeRegistryLease();
        if (!lease) throw new Error('The real source service owner must be mounted');
        const getMachineCalls: string[] = [];
        const createSpy = vi.spyOn(ApiClient, 'create').mockImplementation(async () => ({
            getMachine: async (machineId: string) => {
                getMachineCalls.push(machineId);
                return null;
            },
        }) as unknown as Awaited<ReturnType<typeof ApiClient.create>>);
        try {
            const memo = { machines: new WeakMap(), remoteServiceRows: new WeakMap() };
            const baseInput = {
                environment,
                host,
                context: request.context,
                actionId: 'machines.services.list',
                signal: new AbortController().signal,
                owner: lease.registry.projectManagedServices,
                homeServerIdentityId: host.serverId,
                installationId: 'installation-c',
                privateKey: nacl.sign.keyPair.fromSeed(custody.installations[0]!.seed).secretKey,
                retainedRoute: 'iroh' as const,
                memo,
                readEnvironment: async ({ environmentId }: { environmentId: string }) =>
                    environmentId === 'source-other' ? secondSourceEnvironment : referenceEnvironment,
            };

            // Call 1 & Call 2: same source.environmentId & same principal -> memo hit on Call 2
            await expect(resolvePrivateServiceExportAdmissionForHost({
                ...baseInput,
                source: { kind: 'reference', environmentId: 'source-database', export: 'database', via: 'privateNetwork' },
            })).rejects.toThrow();
            const afterFirst = getMachineCalls.length;
            expect(afterFirst).toBeGreaterThan(0);

            await expect(resolvePrivateServiceExportAdmissionForHost({
                ...baseInput,
                source: { kind: 'reference', environmentId: 'source-database', export: 'database', via: 'privateNetwork' },
            })).rejects.toThrow();
            expect(getMachineCalls.length).toBe(afterFirst);

            // Call 3: different source.environmentId with SAME memo & SAME principal -> MUST NOT reuse Call 1's machine cache
            await expect(resolvePrivateServiceExportAdmissionForHost({
                ...baseInput,
                source: { kind: 'reference', environmentId: 'source-other', export: 'database', via: 'privateNetwork' },
            })).rejects.toThrow();
            const afterSecondEnv = getMachineCalls.length;
            expect(afterSecondEnv).toBeGreaterThan(afterFirst);

            // Call 4: same source.environmentId ('source-database') with DIFFERENT credentials object -> MUST NOT reuse Call 1's cache
            await expect(resolvePrivateServiceExportAdmissionForHost({
                ...baseInput,
                host: { ...host, credentials: { ...host.credentials } },
                source: { kind: 'reference', environmentId: 'source-database', export: 'database', via: 'privateNetwork' },
            })).rejects.toThrow();
            expect(getMachineCalls.length).toBeGreaterThan(afterSecondEnv);
        } finally {
            createSpy.mockRestore();
            await lease.release();
        }
    }, { buildReference: true, referenceBindAddress: '127.0.0.1' });
});
