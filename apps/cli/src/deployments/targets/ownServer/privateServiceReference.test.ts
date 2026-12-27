import { expect, it, vi } from 'vitest';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readDeploymentFailureRecoveryV1 } from '@happier-dev/protocol/deployments/deploymentFailureRecoveryV1';
import { projectDeploymentException } from '../../deploymentFailure';
import { readDeploymentEnvironmentForHost } from '../../readEnvironmentForHost';
import { compareDeploymentReferenceAddressesForHost } from './deploymentReferenceComparison';
import axios from 'axios';
import * as installationStore from '@/daemon/identity/store';
import { createOwnServerDeploymentReads } from './ownServerDeploymentReads';
import { projectOwnServerDeploymentReview } from './ownServerDeploymentReview';
import { ApiClient } from '@/api/api';
import nacl from 'tweetnacl';
import { tryAcquireAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';
import { withOwnServerBuildFixture, withOwnServerRemoteReferenceFixture } from './buildReceipt.testkit';
import { observePrivateServiceReferenceAddressesForHost, resolvePrivateServiceReferenceForHost, resolvePrivateServiceExportAdmissionForHost, resolvePrivateServiceReferenceMaterialForHost } from './privateServiceReference';
import { DeploymentReferenceAddressV1Schema } from '@happier-dev/protocol/deployments/deploymentReadsV1';
import { DeploymentReferenceSourceV1Schema, DeploymentServiceExportV1Schema } from '@happier-dev/protocol/deployments/storedAppInputV1';

it('directs a deploy to repair its reference when the source Environment was removed', async () => {
    await withOwnServerBuildFixture(async ({ host, request, environment, referenceEnvironment, custody }) => {
        const open = vi.fn(async () => null);
        const failure = await resolvePrivateServiceReferenceMaterialForHost({
            source: { kind: 'reference', environmentId: 'source-database', export: 'database', via: 'privateNetwork' },
            environment, host, context: request.context, actionId: request.actionId, signal: new AbortController().signal,
            owner: undefined, homeServerIdentityId: host.serverId, installationId: 'installation-c',
            privateKey: nacl.sign.keyPair.fromSeed(custody.installations[0]!.seed).secretKey,
            readEnvironment: async source => {
                const detail = await readDeploymentEnvironmentForHost(source, {
                    readMetadata: async () => ({ ok: true, environment: { ...referenceEnvironment.environment, deletedAtMs: 2000 }, targetLinks: [] }),
                    open, assertCurrent: async () => {},
                });
                return { ...detail, targetLinks: detail.targetLinks.map(targetLink => ({ targetLink })) };
            },
        }).then(() => { throw new Error('Expected the removed source to block deployment'); }, error => projectDeploymentException(error));

        expect(failure).toMatchObject({ errorCode: 'reference_unavailable', failureCause: { errorCode: 'environment_removed' } });
        const recovery = readDeploymentFailureRecoveryV1(failure.errorCode, failure.details, undefined, failure.failureCause);
        expect(recovery.nextAction.destination).toBe('variables');
        expect(recovery.remedy).toContain('database');
        expect(recovery.remedy).toContain('removed');
        expect(open).not.toHaveBeenCalled();
    }, { buildReference: true });
});

it('verifies B against its applied declarations without reading a later saved Environment', async () => {
    await withOwnServerBuildFixture(async ({ host, request, environment, referenceEnvironment, custody }) => {
        const lease = tryAcquireAuthoritativePluginRuntimeRegistryLease();
        if (!lease) throw new Error('The real source service owner must be mounted');
        try {
            const admission = await resolvePrivateServiceExportAdmissionForHost({
                source: { kind: 'reference', environmentId: 'source-database', export: 'database', via: 'privateNetwork' },
                environment, readEnvironment: async () => referenceEnvironment, host,
                context: request.context, actionId: request.actionId, signal: new AbortController().signal,
                owner: lease.registry.projectManagedServices, homeServerIdentityId: host.serverId,
                installationId: 'installation-c', privateKey: nacl.sign.keyPair.fromSeed(custody.installations[0]!.seed).secretKey,
            });
            if (admission.kind !== 'local') throw new Error('Expected admitted Iroh source');
            const handle = lease.registry.projectManagedServices.resolveEnvironmentService(host.serverId, admission.serviceExport.service);
            if (!handle) throw new Error('Expected the serving source handle');
            // A save is not an applied deployment. B keeps the declaration it admitted.
            referenceEnvironment.content.ownServer!.serviceExports![0]!.key = 'saved-but-not-deployed';
            const applied = { kind: 'applied' as const, exportKey: 'database', machineId: host.machineId,
                installationId: 'installation-c', exports: handle.appliedServiceExports ?? [],
                row: lease.registry.projectManagedServices.machineServiceRows.read(handle), signal: new AbortController().signal };
            expect(await resolvePrivateServiceExportAdmissionForHost(applied)).toEqual({ kind: 'iroh',
                machineId: admission.machineId, scheme: admission.scheme, serviceExport: admission.serviceExport });
            // An exposed target is observable but cannot supply a host forward destination.
            await expect(resolvePrivateServiceExportAdmissionForHost({ ...applied, row: { ...applied.row,
                configuration: { ports: [{ target: 5432, published: null, bindAddress: null, protocol: 'tcp' }] },
            } })).rejects.toMatchObject({ code: 'reference_unavailable', failureCause: { phase: 'deployment.reference.resolve', errorCode: 'service_export_unavailable' } });
            await expect(resolvePrivateServiceExportAdmissionForHost({ ...applied, exports: [] }))
                .rejects.toMatchObject({ code: 'reference_unavailable', failureCause: { phase: 'deployment.reference.resolve', errorCode: 'service_export_unavailable' } });
            await expect(resolvePrivateServiceExportAdmissionForHost({ ...applied, installationId: 'replacement' }))
                .rejects.toMatchObject({ code: 'reference_unavailable', failureCause: { phase: 'deployment.reference.resolve', errorCode: 'service_export_unavailable' } });
        } finally { await lease.release(); }
    }, { buildReference: true, referenceBindAddress: '127.0.0.1', referenceIroh: true });
});

it.each([undefined, 'host', 'port'] as const)('uses the current source member native service when a partial rollout leaves an older or absent uniform pointer (%s)', async component => {
    await withOwnServerBuildFixture(async ({ host, request, environment, referenceEnvironment, custody }) => {
        const lease = tryAcquireAuthoritativePluginRuntimeRegistryLease();
        if (!lease) throw new Error('The real source service owner must be mounted');
        try {
            const resolve = () => resolvePrivateServiceReferenceForHost({
                source: DeploymentReferenceSourceV1Schema.parse({ kind: 'reference', environmentId: 'source-database', export: 'database', via: 'privateNetwork',
                    ...(component ? { component } : {}) }),
                environment, readEnvironment: async () => referenceEnvironment, host,
                context: request.context, actionId: request.actionId, signal: new AbortController().signal,
                owner: lease.registry.projectManagedServices, homeServerIdentityId: host.serverId,
                installationId: 'installation-c', privateKey: nacl.sign.keyPair.fromSeed(custody.installations[0]!.seed).secretKey,
            });
            referenceEnvironment.targetLinks[0]!.targetLink.activeDeploymentId = 'previous-uniform-generation';
            await expect(resolve()).resolves.toBe(component === 'host' ? '100.64.0.7' : component === 'port' ? '25432' : 'postgres://100.64.0.7:25432');
            delete referenceEnvironment.targetLinks[0]!.targetLink.activeDeploymentId;
            await expect(resolve()).resolves.toBe(component === 'host' ? '100.64.0.7' : component === 'port' ? '25432' : 'postgres://100.64.0.7:25432');
        } finally { await lease.release(); }
    }, { buildReference: true, referenceDualPublication: true });
});

it('admits the actual loopback publication and exact managed occurrence for an Iroh export', async () => {
    await withOwnServerBuildFixture(async ({ host, request, environment, referenceEnvironment, custody }) => {
        referenceEnvironment.content.ownServer!.serviceExports = [{ key: 'database', service: 'db', containerPort: 5432,
            scheme: 'postgres', exposure: 'loopback', transport: { kind: 'iroh' } }];
        const lease = tryAcquireAuthoritativePluginRuntimeRegistryLease();
        if (!lease) throw new Error('The real source service owner must be mounted');
        try {
            const input = {
                source: { kind: 'reference' as const, environmentId: 'source-database', export: 'database', via: 'privateNetwork' as const },
                environment, readEnvironment: async () => referenceEnvironment, host,
                context: request.context, actionId: request.actionId, signal: new AbortController().signal,
                owner: lease.registry.projectManagedServices, homeServerIdentityId: host.serverId,
                installationId: 'installation-c', privateKey: nacl.sign.keyPair.fromSeed(custody.installations[0]!.seed).secretKey,
            };
            const admission = await resolvePrivateServiceExportAdmissionForHost(input);
            expect(admission).toMatchObject({ kind: 'local', machineId: host.machineId, scheme: 'postgres',
                serviceExport: { exportKey: 'database', installationId: 'installation-c', deploymentId: 'source-release',
                    service: { environmentId: 'source-database', composeService: 'db' },
                    destination: { host: '127.0.0.1', port: 25432 } } });
            if (admission.kind !== 'local') throw new Error('Iroh admission required');
            expect(admission.serviceExport.generation).toBeTruthy();
            await expect(resolvePrivateServiceExportAdmissionForHost({ ...input, targetMachineId: 'another-machine' }))
                .rejects.toMatchObject({ code: 'reference_unavailable', failureCause: { phase: 'deployment.reference.resolve', errorCode: 'service_export_unavailable' } });
            referenceEnvironment.targetLinks[0]!.targetLink.members[0]!.installationId = 'replacement-installation';
            await expect(resolvePrivateServiceExportAdmissionForHost(input)).rejects.toMatchObject({ code: 'reference_unavailable', failureCause: { phase: 'deployment.reference.resolve', errorCode: 'service_export_unavailable' } });
        } finally { await lease.release(); }
    }, { buildReference: true, referenceBindAddress: '127.0.0.1' });
});

it('refuses an Iroh export when its actual TCP publication is on a private interface', async () => {
    await withOwnServerBuildFixture(async ({ host, request, environment, referenceEnvironment, custody }) => {
        referenceEnvironment.content.ownServer!.serviceExports = [{ key: 'database', service: 'db', containerPort: 5432,
            scheme: 'postgres', exposure: 'loopback', transport: { kind: 'iroh' } }];
        const lease = tryAcquireAuthoritativePluginRuntimeRegistryLease();
        if (!lease) throw new Error('The real source service owner must be mounted');
        try {
            await expect(resolvePrivateServiceExportAdmissionForHost({
                source: { kind: 'reference', environmentId: 'source-database', export: 'database', via: 'privateNetwork' },
                environment, readEnvironment: async () => referenceEnvironment, host,
                context: request.context, actionId: request.actionId, signal: new AbortController().signal,
                owner: lease.registry.projectManagedServices, homeServerIdentityId: host.serverId,
                installationId: 'installation-c', privateKey: nacl.sign.keyPair.fromSeed(custody.installations[0]!.seed).secretKey,
            })).rejects.toMatchObject({ code: 'reference_unavailable', failureCause: { phase: 'deployment.reference.resolve', errorCode: 'service_export_unavailable' } });
        } finally { await lease.release(); }
    }, { buildReference: true });
});

it.each([undefined, 'host', 'port'] as const)('materializes a same-Machine loopback export locally and records the native route (%s)', async component => {
    await withOwnServerBuildFixture(async ({ host, request, environment, referenceEnvironment, custody }) => {
        referenceEnvironment.content.ownServer!.serviceExports = [{ key: 'database', service: 'db', containerPort: 5432,
            scheme: 'postgres', exposure: 'loopback', transport: { kind: 'iroh' } }];
        const lease = tryAcquireAuthoritativePluginRuntimeRegistryLease();
        if (!lease) throw new Error('The real source service owner must be mounted');
        try {
            const material = await resolvePrivateServiceReferenceMaterialForHost({
                source: DeploymentReferenceSourceV1Schema.parse({ kind: 'reference', environmentId: 'source-database', export: 'database', via: 'privateNetwork',
                    ...(component ? { component } : {}) }),
                environment, readEnvironment: async () => referenceEnvironment, host,
                context: request.context, actionId: request.actionId, signal: new AbortController().signal,
                owner: lease.registry.projectManagedServices, homeServerIdentityId: host.serverId,
                installationId: 'installation-c', privateKey: nacl.sign.keyPair.fromSeed(custody.installations[0]!.seed).secretKey,
            });
            expect(material).toEqual({ value: component === 'host' ? '127.0.0.1' : component === 'port' ? '25432' : 'postgres://127.0.0.1:25432',
                route: { kind: 'local' } });
        } finally { await lease.release(); }
    }, { buildReference: true, referenceBindAddress: '127.0.0.1' });
});

// Owner ruling 2026-11-18: a same-Machine observed publication is local;
// native Compose can attach its consumer to the source network.
it.each([
    { via: 'auto', shared: true, iroh: true, expected: 'localNetwork' },
    { via: 'auto', shared: true, iroh: false, expected: 'localNetwork' },
    { via: 'auto', shared: false, iroh: true, expected: 'local' },
    { via: 'auto', shared: false, iroh: false, expected: 'refusal' },
    { via: 'privateNetwork', shared: true, iroh: true, expected: 'localNetwork' },
] as const)('selects $expected with via=$via shared=$shared iroh=$iroh', async ({ via, shared, iroh, expected }) => {
    await withOwnServerBuildFixture(async ({ host, request, environment, referenceEnvironment, custody }) => {
        const lease = tryAcquireAuthoritativePluginRuntimeRegistryLease();
        if (!lease) throw new Error('The real source service owner must be mounted');
        try {
            const input = { source: { kind: 'reference' as const, environmentId: 'source-database', export: 'database', via },
                environment, readEnvironment: async () => referenceEnvironment, host,
                context: request.context, actionId: request.actionId, signal: new AbortController().signal,
                owner: lease.registry.projectManagedServices, homeServerIdentityId: host.serverId,
                installationId: 'installation-c', privateKey: nacl.sign.keyPair.fromSeed(custody.installations[0]!.seed).secretKey };
            if (expected === 'refusal') {
                await expect(resolvePrivateServiceExportAdmissionForHost(input)).rejects.toMatchObject({ code: 'reference_unavailable', failureCause: { phase: 'deployment.reference.resolve', errorCode: 'service_export_unavailable' } });
                return;
            }
            const admission = await resolvePrivateServiceExportAdmissionForHost(input);
            // The authored declaration must also cross the real schema.
            expect(DeploymentServiceExportV1Schema.safeParse(referenceEnvironment.content.ownServer!.serviceExports![0]).success).toBe(true);
            if (expected === 'localNetwork') {
                expect(admission).toMatchObject({ kind: 'local', serviceExport: { destination: { host: '100.64.0.7', port: 25432 } } });
                expect(await resolvePrivateServiceReferenceMaterialForHost(input)).toEqual({ value: 'postgres://100.64.0.7:25432',
                    route: { kind: 'local' } });
            } else {
                expect(admission).toMatchObject({ kind: 'local', serviceExport: { destination: { host: '127.0.0.1', port: 25433 } } });
            }
        } finally { await lease.release(); }
    }, { buildReference: true, referenceDualPublication: iroh, referenceNetworkObserved: shared });
});

it('reads a four-member fleet in one metadata wave and uses only the exact Iroh installation', async () => {
    await withOwnServerRemoteReferenceFixture(async ({ host, request, environment, referenceEnvironment, custody }) => {
        const lease = tryAcquireAuthoritativePluginRuntimeRegistryLease();
        if (!lease) throw new Error('Source service owner required');
        const link = referenceEnvironment.targetLinks[0]!.targetLink;
        const replaced = ['machine-e', 'machine-f', 'machine-g'];
        const valid = link.members[0]!;
        link.members.push(...replaced.map(machineId => ({ machineId, installationId: 'prior-installation', state: 'active' as const })));
        link.machines.push(...replaced);
        const previousGet = vi.mocked(axios.get).getMockImplementation()!;
        const create = vi.spyOn(ApiClient, 'create');
        let inFlight = 0;
        let peak = 0;
        vi.mocked(axios.get).mockImplementation(async (url, options) => {
            const machineId = new URL(String(url)).pathname.split('/').at(-1)!;
            if (!String(url).includes('/v1/machines/')) return previousGet(url, options);
            peak = Math.max(peak, ++inFlight);
            try {
                await new Promise<void>(resolve => setImmediate(resolve));
                if (!replaced.includes(machineId)) return previousGet(url, options);
                const original = await previousGet(String(url).replace(machineId, valid.machineId), options) as { status: number; data: { machine: Record<string, unknown> } };
                return { ...original, data: { machine: { ...original.data.machine, id: machineId } } };
            } finally { inFlight--; }
        });
        try {
            const material = await resolvePrivateServiceReferenceMaterialForHost({
                source: { kind: 'reference', environmentId: 'source-database', export: 'database', via: 'auto' },
                environment, readEnvironment: async () => referenceEnvironment, host,
                context: request.context, actionId: request.actionId, signal: new AbortController().signal,
                owner: lease.registry.projectManagedServices, homeServerIdentityId: host.serverId, installationId: 'installation-c',
                privateKey: nacl.sign.keyPair.fromSeed(custody.installations[0]!.seed).secretKey,
                async acquireForward(admission) {
                    expect(admission).toMatchObject({ kind: 'iroh', machineId: 'builder-c' });
                    return { host: '127.0.0.1', port: 32567, observedPath: 'relay', async close() {} };
                },
            });
            expect(material).toEqual({ value: 'postgres://127.0.0.1:32567', route: { kind: 'iroh', observedPath: 'relay' } });
            expect.soft(create).toHaveBeenCalledTimes(1);
            expect(peak).toBe(5);
        } finally {
            create.mockRestore();
            vi.mocked(axios.get).mockImplementation(previousGet);
            await lease.release();
        }
    }, { referenceIroh: true, referenceBindAddress: '127.0.0.1' });
});

it('preserves an IPv6 native loopback publication and its persisted local route', async () => {
    await withOwnServerBuildFixture(async ({ host, request, environment, referenceEnvironment, custody }) => {
        const lease = tryAcquireAuthoritativePluginRuntimeRegistryLease();
        if (!lease) throw new Error('Source owner required');
        try {
            const source = { kind: 'reference', environmentId: 'source-database', export: 'database', via: 'auto' } as const;
            const material = await resolvePrivateServiceReferenceMaterialForHost({ source,
                environment, readEnvironment: async () => referenceEnvironment, host,
                context: request.context, actionId: request.actionId, signal: new AbortController().signal,
                owner: lease.registry.projectManagedServices, homeServerIdentityId: host.serverId,
                installationId: 'installation-c', privateKey: nacl.sign.keyPair.fromSeed(custody.installations[0]!.seed).secretKey,
            });
            expect(material).toEqual({ value: 'postgres://[::1]:25432', route: { kind: 'local' } });
            if (typeof material === 'string') throw new Error('Native route required');
            expect(DeploymentReferenceAddressV1Schema.parse({ machineId: host.machineId, installationId: 'installation-c',
                phase: 'runtime', name: 'DATABASE_URL', source, address: material.value, route: material.route }).route).toEqual({ kind: 'local' });
        } finally { await lease.release(); }
    }, { buildReference: true, referenceIroh: true, referenceBindAddress: '::1' });
});

it('checks a local database address from what runs, so a daemon restart leaves it checkable', async () => {
    await withOwnServerBuildFixture(async ({ host, request, environment, referenceEnvironment, custody }) => {
        const lease = tryAcquireAuthoritativePluginRuntimeRegistryLease();
        if (!lease) throw new Error('Source owner required');
        try {
            const owner = lease.registry.projectManagedServices;
            const source = { kind: 'reference', environmentId: 'source-database', export: 'database', via: 'auto' } as const;
            const input = { environment, readEnvironment: async () => referenceEnvironment, host,
                context: request.context, actionId: request.actionId, signal: new AbortController().signal,
                owner, homeServerIdentityId: host.serverId, installationId: 'installation-c',
                privateKey: nacl.sign.keyPair.fromSeed(custody.installations[0]!.seed).secretKey };
            const applied = [
                { name: 'DATABASE_URL', address: 'postgres://f0a61be8fd12:5432', source },
                { name: 'DATABASE_HOST', address: 'f0a61be8fd12', source: { ...source, component: 'host' as const } },
                { name: 'OLD_URL', address: 'postgres://replaced-container:5432', source },
            ].map(address => ({ ...address, machineId: host.machineId, installationId: 'installation-c', phase: 'runtime' as const,
                route: { kind: 'local' as const, containerNetworkId: 'source-network' } }));
            // After a restart no forward is held: Docker itself carries this address.
            const observed = await observePrivateServiceReferenceAddressesForHost(input, applied);
            expect(compareDeploymentReferenceAddressesForHost(applied, observed).map(({ name, status }) => [name, status])).toEqual([
                ['DATABASE_URL', 'unchanged'], ['DATABASE_HOST', 'unchanged'], ['OLD_URL', 'redeploy_required']]);
        } finally { await lease.release(); }
    }, { buildReference: true, referenceIroh: true, referenceBindAddress: '127.0.0.1', referenceContainerName: 'f0a61be8fd12' });
});

it('reports unknown only for references from an unreadable source Environment', async () => {
    await withOwnServerBuildFixture(async ({ host, environment, request }) => {
        environment.content.ownServer!.serviceExports = [{
            key: 'local-app', service: 'web', scheme: 'http', containerPort: 3001, exposure: 'loopback',
        }];
        const placement = { phase: 'runtime', machineId: host.machineId, installationId: 'installation-c' };
        const applied = [
            { ...placement, name: 'LOCAL_APP', address: 'http://web:3000',
                source: { kind: 'reference', environmentId: environment.environment.id, export: 'local-app', via: 'auto' } },
            { ...placement, name: 'DATABASE_URL', address: 'postgres://database:5432',
                source: { kind: 'reference', environmentId: 'unreadable-database', export: 'database', via: 'auto' } },
            { ...placement, name: 'DATABASE_PORT', address: '5432',
                source: { kind: 'reference', environmentId: 'unreadable-database', export: 'database', via: 'auto', component: 'port' } },
        ].map(value => DeploymentReferenceAddressV1Schema.parse(value));

        const sourceReads: string[] = [];
        const observed = await observePrivateServiceReferenceAddressesForHost({
            host, environment, owner: undefined, context: request.context, actionId: 'deployments.drift.read',
            signal: new AbortController().signal, homeServerIdentityId: host.serverId, installationId: 'installation-c',
            privateKey: nacl.sign.keyPair().secretKey,
            async readEnvironment({ environmentId }) {
                sourceReads.push(environmentId);
                throw createActionExecuteFailureError({ ok: false, errorCode: 'deployment_access_denied', error: 'deployment_access_denied' });
            },
        }, applied);

        expect(compareDeploymentReferenceAddressesForHost(applied, observed)).toEqual([
            { name: 'LOCAL_APP', phase: 'runtime', status: 'redeploy_required' },
            { name: 'DATABASE_URL', phase: 'runtime', status: 'unknown' },
            { name: 'DATABASE_PORT', phase: 'runtime', status: 'unknown' },
        ]);
        expect(sourceReads).toEqual(['unreadable-database']);
    }, { buildReference: true });
});

it('compares a network-only local publication in Variables and Deploy review', async () => {
    await withOwnServerBuildFixture(async ({ host, request, environment, referenceEnvironment, custody, receipt, restartReferenceObservation }) => {
        const lease = tryAcquireAuthoritativePluginRuntimeRegistryLease();
        if (!lease) throw new Error('Source service owner required');
        const installationId = 'installation-c';
        const keys = nacl.sign.keyPair.fromSeed(custody.installations[0]!.seed);
        const installed = vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({
            version: 1, installationId, createdAt: 1, publicKey: Buffer.from(keys.publicKey).toString('base64url'),
            privateKey: Buffer.from(keys.secretKey).toString('base64url'),
        });
        try {
            const link = environment.targetLinks[0]!.targetLink;
            link.activeDeploymentId = receipt.deployment.id;
            link.machines.push(host.machineId);
            link.members.push({ machineId: host.machineId, installationId, state: 'active' });
            const readEnvironment = async ({ environmentId }: { environmentId: string }) =>
                environmentId === environment.environment.id ? environment : referenceEnvironment;
            const input = { environment, host, readEnvironment, context: request.context, actionId: request.actionId,
                signal: new AbortController().signal, owner: lease.registry.projectManagedServices,
                homeServerIdentityId: host.serverId, installationId, privateKey: keys.secretKey };
            const source = { kind: 'reference', environmentId: referenceEnvironment.environment.id, export: 'database', via: 'auto' } as const;
            const material = await resolvePrivateServiceReferenceMaterialForHost({ ...input, source });
            expect(material).toEqual({ value: 'postgres://100.64.0.7:25432', route: { kind: 'local' } });
            if (typeof material === 'string') throw new Error('Local route expected');
            const applied = DeploymentReferenceAddressV1Schema.parse({ machineId: host.machineId, installationId,
                phase: 'runtime', name: 'DATABASE_URL', source, address: material.value, route: material.route });
            const basis = receipt.content.ownServer!.approvedInputBasis;
            expect(await host.writeTransition({ environmentId: environment.environment.id, deploymentId: receipt.deployment.id,
                receiptHeader: receipt.deployment, expectedRevision: receipt.deployment.revision, context: request.context, state: 'succeeded',
                content: { ...receipt.content, ownServer: { approvedInputBasis: basis, referenceAddresses: [applied] } },
            })).toMatchObject({ ok: true });
            const reads = createOwnServerDeploymentReads({ ...host, async assertCurrent() {},
                async readRetentionHeaders() { return { environment: environment.environment, deployment: receipt.deployment, link }; },
                async readEnvironmentMetadata() { return { environment: environment.environment, targetLinks: [link] }; },
                referenceReads: { host, readEnvironment },
            });
            const readVariables = () => reads('deployments.drift.read', { serverId: host.serverId, projection: 'referenceFacts',
                environmentId: environment.environment.id, targetLinkId: link.id, deploymentId: receipt.deployment.id,
                machineId: host.machineId, installationId, expectedRevision: environment.environment.revision }, request.context);
            const review = async () => {
                const servingReceipt = await host.readReceipt({ environmentId: environment.environment.id,
                    deploymentId: receipt.deployment.id, context: request.context });
                return projectOwnServerDeploymentReview({ machineId: host.machineId, environment, inputBasis: basis, servingReceipt,
                    nativeReview: { inspection: 'complete', services: [], risks: [] },
                    target: { engine: 'native', requiresAwakeComputerAndDockerDesktop: false, domains: 'notDetermined' },
                    referenceAddresses: await observePrivateServiceReferenceAddressesForHost(input, [applied]) });
            };
            const assertStatus = async (status: string) => {
                expect(await readVariables()).toMatchObject({ ok: true,
                    referenceFacts: [{ name: 'DATABASE_URL', phase: 'runtime', status }] });
            };
            await assertStatus('unchanged');
            expect(await review()).not.toHaveProperty('referenceChanges');

            if (!restartReferenceObservation) throw new Error('Source observation required');
            await restartReferenceObservation('changed-port-source-container', 35432);
            await assertStatus('redeploy_required');
            expect(await review()).toMatchObject({ referenceChanges: [{ name: 'DATABASE_URL', phase: 'runtime', route: { kind: 'local' } }] });

            const occurrence = input.owner.listProjectServices().find(handle =>
                handle.kind === 'environment' && handle.environmentId === referenceEnvironment.environment.id);
            if (!occurrence) throw new Error('Source occurrence required');
            await occurrence.dispose();
            await assertStatus('unknown');
            expect(await review()).not.toHaveProperty('referenceChanges');
        } finally { installed.mockRestore(); await lease.release(); }
    }, { buildReference: true });
});
