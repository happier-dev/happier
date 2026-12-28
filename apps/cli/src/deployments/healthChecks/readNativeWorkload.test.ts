import { describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { createPluginHttpService } from '@/plugins/runtime/fetch/service';
import { createGlobalFetchRuntime } from '@/plugins/runtime/fetch/globalFetchRuntime';
import { createDeploymentEnvironmentDetailV1, createDeploymentReceiptDetailV1, createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { createDeploymentEnvironmentHeaderV1, createDeploymentReceiptHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { DeploymentDomainHeaderV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { HealthCheckDefinitionV1Schema } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { finiteHealthCheckResult } from './finiteHealthCheckResult';
import { readHttpHealthCheckV1 } from './finiteHttpHealthCheck';
import { publishSavedServiceHealthResult } from './publishServiceHealth';
import { createCurrentDomainEdgeObservation } from './currentDomainEdgeObservation';
import { observeNativeWorkload } from './readNativeWorkload';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createScmBackendRegistry } from '@/scm/registry';
import { createProviderRedactionLease } from '@/providers/spawn/redaction';
import { createNativeComposeLifecycle } from '@/daemon/local/services/launch/nativeComposeLifecycle';
import { controlNativeServiceForHost } from '@/daemon/local/services/launch/nativeServiceControl';
import { createDeploymentSourceMaterializationPort } from '../targets/ownServer/exactCommitRelease';

describe('current workload aggregate', () => {
    it.each(['first receipt is serving', 'failed rollout restored the serving receipt'] as const)(
        'publishes Production recovery without verification after Start, Restart or a Docker restart policy when the %s',
        async latest => {
        const runtime = await createAdmittedPluginRuntimeFixture({ runtimeOptions: { pluginIds: [] } });
        const lifetime = new AbortController();
        const environment = createDeploymentEnvironmentHeaderV1({ protection: 'production' });
        const targetLink = createDeploymentTargetLinkHeaderV1({ environmentId: environment.id, machines: ['machine-a'],
            members: [{ machineId: 'machine-a', installationId: 'installation-a', state: 'active' }] });
        const receipt = createDeploymentReceiptDetailV1({ deployment: { ...createDeploymentReceiptHeaderV1({
            id: 'release-1', environmentId: environment.id, targetLinkId: targetLink.id, state: 'running_unverified',
        }), contentArtifactId: 'artifact-release-1' } });
        const member = { machineId: 'machine-a', installationId: 'installation-a' };
        receipt.content.machineResults = [{ ...member, steps: [], activation: 'succeeded', health: 'unverified', currentDeploymentId: receipt.deployment.id }];
        targetLink.activeDeploymentId = receipt.deployment.id;
        receipt.content.ownServer = { approvedInputBasis: { v: 1, environmentId: environment.id,
            environmentRevision: environment.revision, targetLinkId: targetLink.id, targetLinkRevision: targetLink.revision,
            sourceIntent: receipt.content.sourceIntent, manifestFingerprint: 'manifest', configInputDigests: [],
            physicalProjectName: 'production-compose', toolVersion: '2.40.1', services: ['web'], profiles: [],
            members: [member], bindings: [], images: [] } };
        try {
            const deploymentId = receipt.deployment.id;
            const document = JSON.stringify({ services: { web: { image: 'nginx:alpine', restart: 'always' } } });
            const materializer = createDeploymentSourceMaterializationPort({ registry: createScmBackendRegistry([]),
                async admit() { return { environmentId: environment.id, environmentInstanceId: 'production-instance',
                    deploymentId, machineId: 'machine-a', installationId: 'installation-a',
                    deploymentRoot: join(runtime.happyHomeDir, 'runtime'), artifactDirectory: join(runtime.happyHomeDir, 'artifacts'),
                    definition: { kind: 'stored' as const, contentRevision: 1, document,
                        composeDigest: `sha256:${createHash('sha256').update(document).digest('hex')}`, services: ['web'], profiles: [] },
                    async assertCurrent() {} }; } });
            const release = await materializer.materialize({ environmentId: environment.id, deploymentId });
            await release.commit();
            const id = 'a'.repeat(64);
            const args = ['compose', '--project-name', 'production-compose', '--file', '/release/compose.yaml'];
            let state = 'running';
            let dockerEvent: ((event: unknown) => void) | undefined;
            // Substitute only Docker's process and event boundary.
            const capture = createNativeComposeLifecycle({ args, engineId: 'production-recovery-engine',
                environment: { composeService: 'web', containerIds: [id] }, io: {
                    async run(request) {
                        if (request.args[0] === 'info') return { stdout: JSON.stringify({
                            ID: 'production-recovery-engine', OperatingSystem: 'Linux',
                        }), stderr: '', exitCode: 0 };
                        if (request.args[0] === 'start' || request.args[0] === 'restart') state = 'running';
                        const stdout = request.args.includes('inspect') ? JSON.stringify([{ Id: id, State: { Status: state },
                            Config: { Labels: { 'com.docker.compose.project': 'production-compose', 'com.docker.compose.service': 'web' } },
                            NetworkSettings: { Ports: {} }, HostConfig: { RestartPolicy: { Name: 'always', MaximumRetryCount: 0 } } }]) : request.args.includes('ps') ? id : '';
                        return { stdout, stderr: '', exitCode: 0 };
                    },
                    async events(request) { dockerEvent = request.event; return { async dispose() {} }; },
                } });
            capture.bindLaunch({ command: '/docker', args, cwd: '/release', env: {},
                secretRedactionLease: createProviderRedactionLease({ values: [] }), release() {} });
            const services = runtime.registry.projectManagedServices;
            const handle = await services.superviseProject({ kind: 'environment', serverId: environment.serverId,
                machineId: 'machine-a', environmentId: environment.id, environmentInstanceId: release.environmentInstanceId,
                deploymentId, release, composeService: 'web', serviceId: `${release.environmentInstanceId}/web`, specIdentity: deploymentId,
                isCurrent: () => true, releaseObservation: async () => {}, nativeEffects: { keys: [
                    { kind: 'composeProject', dockerEndpoint: 'production-recovery-engine', projectName: 'production-compose' },
                ] }, processSpec: { mode: { kind: 'native', observationOnly: true, builtinLifecycle: capture.lifecycle } } });
            const failed = createDeploymentReceiptDetailV1({ deployment: { ...createDeploymentReceiptHeaderV1({
                id: 'release-2', environmentId: environment.id, targetLinkId: targetLink.id, state: 'failed',
            }), contentArtifactId: 'artifact-release-2' } });
            failed.content.machineResults = [{ ...member, steps: [], activation: 'failed', health: 'unverified',
                restoration: 'succeeded', currentDeploymentId: deploymentId }];
            const restored = latest === 'failed rollout restored the serving receipt';
            const readReceipt = vi.fn(async (id: string) => {
                expect(id).toBe(deploymentId);
                return receipt;
            });
            const workload = { environment: createDeploymentEnvironmentDetailV1({ environment,
                    targetLinks: [{ targetLink, content: {} }] }),
                receipts: (async function* () {
                    yield restored ? failed : receipt;
                    throw new Error('The latest receipt already identifies the serving deployment');
                })(), readReceipt,
                signal: lifetime.signal, observedAtMs: 1000, local: { machineId: 'machine-a', installationId: 'installation-a',
                    rows: services.machineServiceRows, resolve: () => handle } };
            const { health } = await observeNativeWorkload(workload) ?? {};
            if (!health || !dockerEvent) throw new Error('Expected the retained workload and Docker event subscription');
            const published = vi.fn();
            health.observe(published);
            for (const operation of ['start', 'restart', 'policy'] as const) {
                state = 'exited';
                dockerEvent({ Type: 'container', Action: 'die', Actor: { ID: id } });
                await vi.waitFor(() => expect(published).toHaveBeenLastCalledWith(expect.objectContaining({
                    status: 'down', members: [expect.objectContaining({ evidence: [
                        expect.objectContaining({ status: 'down', reason: 'stopped' }),
                    ] })],
                })));
                if (operation === 'policy') {
                    state = 'running';
                    dockerEvent({ Type: 'container', Action: 'start', Actor: { ID: id } });
                } else {
                    expect(await controlNativeServiceForHost({ handle, operation, operationId: operation, context: {} }))
                        .toMatchObject({ kind: 'observed' });
                }
                await vi.waitFor(() => expect(services.machineServiceRows.read(handle).native).toMatchObject({
                    phase: 'running', readiness: 'not_reported',
                }));
                expect(published).toHaveBeenLastCalledWith(expect.objectContaining({
                    status: 'unknown', down: 0, unknown: 1, authoritativeRecovery: false,
                }));
            }
            expect(readReceipt).toHaveBeenCalledTimes(restored ? 1 : 0);
        } finally {
            lifetime.abort();
            await runtime.dispose();
        }
    });
    it('publishes the same observer’s current Domain edge fact beside unknown native members', async () => {
        const environment = createDeploymentEnvironmentHeaderV1({ controllerMachineId: 'controller',
            ingress: { kind: 'edgeCaddy', edgeMachineId: 'edge' } });
        const targetLink = createDeploymentTargetLinkHeaderV1({ environmentId: environment.id,
            machines: ['controller'], members: [{ machineId: 'controller', installationId: 'installation-controller', state: 'active' }] });
        const edge = createCurrentDomainEdgeObservation();
        const observer = { machineId: 'controller', installationId: 'installation-controller' };
        const domain = DeploymentDomainHeaderV1Schema.parse({ v: 1, id: 'domain', environmentId: environment.id,
            targetLinkId: targetLink.id, revision: 1, state: 'active', contentArtifactId: 'artifact-domain',
            contentHeaderVersion: 1, contentBodyVersion: 1, createdByAccountId: 'account',
            createdAtMs: 1000, updatedAtMs: 1000 });
        const check = HealthCheckDefinitionV1Schema.parse({ checkId: 'http',
            kind: { pluginId: 'happier.machine.services', localId: 'http' },
            binding: { kind: 'environmentHealth', domainId: domain.id, targetLinkId: targetLink.id },
            config: {}, periodMs: 1000, consecutiveFailuresBeforeAlerting: 1 });
        const proof = { sourceInstanceId: 'saved', checkId: check.checkId, kind: 'http',
            caller: { pluginId: 'happier.machine.services', machineId: observer.machineId, materializationId: 'installed' },
            occurrenceId: 'occurrence', check, environment, targetLink, domain, observer,
            result: finiteHealthCheckResult({ observer, vantage: 'outside' }, 'http', 1000, 995, 'down', { reason: 'connection' }) } as const;
        edge.publish(proof);
        const readEdge = vi.fn(edge.readAggregateObservations);
        const input = { environment: createDeploymentEnvironmentDetailV1({ environment,
                targetLinks: [{ targetLink, content: {} }] }), receipts: (async function* () {})(),
            readReceipt: async () => { throw new Error('Unexpected receipt read'); },
            signal: new AbortController().signal, observedAtMs: 1000,
            local: { machineId: 'controller', installationId: 'installation-controller',
                rows: { read: () => { throw new Error('no retained native handle'); }, subscribe: () => ({ dispose() {} }) },
                resolve: () => null },
            edge: { ...edge, readAggregateObservations: readEdge } };
        const lease = (await observeNativeWorkload(input))?.health;
        expect(lease?.snapshot()).toMatchObject({ n: 2, edgeUnreachable: true,
            members: expect.arrayContaining([expect.objectContaining({ machineId: 'edge', status: 'down' })]) });
        readEdge.mockClear();
        const otherEnvironment = createDeploymentEnvironmentHeaderV1({ ...environment,
            id: 'other-environment', runtimeTargetLinkId: 'other-link' });
        const otherLink = createDeploymentTargetLinkHeaderV1({ ...targetLink, id: 'other-link', environmentId: otherEnvironment.id });
        edge.publish({ ...proof, environment: otherEnvironment, targetLink: otherLink,
            domain: { ...domain, id: 'other-domain', environmentId: otherEnvironment.id, targetLinkId: otherLink.id },
            check: { ...check, binding: { kind: 'environmentHealth', domainId: 'other-domain', targetLinkId: otherLink.id } } });
        edge.withdrawDomain(otherEnvironment.id, 'other-domain');
        expect(readEdge).not.toHaveBeenCalled();
        // A Domain mutation retires the old check result at the controller's next action boundary.
        edge.withdrawDomain(environment.id, domain.id);
        expect(readEdge).toHaveBeenCalledTimes(1);
        expect(lease?.snapshot()).toMatchObject({ edgeUnreachable: false,
            members: expect.arrayContaining([expect.objectContaining({ machineId: 'edge', status: 'unknown' })]) });
        lease?.dispose();
    });

    it('keeps a failing member 503 visible in observeNativeWorkload beside a healthy HTTP 200 public edge observation', async () => {
        const publicServer = createServer((_req, res) => { res.writeHead(200).end('ok'); });
        const memberServer = createServer((_req, res) => { res.writeHead(503).end('unavailable'); });
        await Promise.all([
            new Promise<void>(resolve => publicServer.listen(0, '127.0.0.1', resolve)),
            new Promise<void>(resolve => memberServer.listen(0, '127.0.0.1', resolve)),
        ]);
        const runtime = await createAdmittedPluginRuntimeFixture({ runtimeOptions: { pluginIds: [] } });
        const lifetime = new AbortController();
        try {
            const publicUrl = `http://127.0.0.1:${(publicServer.address() as AddressInfo).port}/health`;
            const memberUrl = `http://127.0.0.1:${(memberServer.address() as AddressInfo).port}/health`;
            const http = createPluginHttpService({ adapter: createGlobalFetchRuntime() });
            const environment = createDeploymentEnvironmentHeaderV1({
                controllerMachineId: 'controller',
                ingress: { kind: 'edgeCaddy', edgeMachineId: 'edge' },
            });
            const targetLink = createDeploymentTargetLinkHeaderV1({
                environmentId: environment.id,
                machines: ['machine-a'],
                members: [{ machineId: 'machine-a', installationId: 'installation-a', state: 'active' }],
            });
            const member = { machineId: 'machine-a', installationId: 'installation-a' };
            const receipt = createDeploymentReceiptDetailV1({ deployment: { ...createDeploymentReceiptHeaderV1({
                id: 'release-503', environmentId: environment.id, targetLinkId: targetLink.id, state: 'succeeded',
            }), contentArtifactId: 'artifact-release-503' } });
            receipt.content.machineResults = [{ ...member, steps: [], activation: 'succeeded', health: 'healthy', currentDeploymentId: receipt.deployment.id }];
            targetLink.activeDeploymentId = receipt.deployment.id;
            receipt.content.ownServer = { approvedInputBasis: { v: 1, environmentId: environment.id,
                environmentRevision: environment.revision, targetLinkId: targetLink.id, targetLinkRevision: targetLink.revision,
                sourceIntent: receipt.content.sourceIntent, manifestFingerprint: 'manifest', configInputDigests: [],
                physicalProjectName: 'edge-member-compose', toolVersion: '2.40.1', services: ['web'], profiles: [],
                members: [member], bindings: [], images: [] } };

            const deploymentId = receipt.deployment.id;
            const document = JSON.stringify({ services: { web: { image: 'nginx:alpine', restart: 'always' } } });
            const materializer = createDeploymentSourceMaterializationPort({ registry: createScmBackendRegistry([]),
                async admit() { return { environmentId: environment.id, environmentInstanceId: 'edge-member-instance',
                    deploymentId, machineId: member.machineId, installationId: member.installationId,
                    deploymentRoot: join(runtime.happyHomeDir, 'runtime'), artifactDirectory: join(runtime.happyHomeDir, 'artifacts'),
                    definition: { kind: 'stored' as const, contentRevision: 1, document,
                        composeDigest: `sha256:${createHash('sha256').update(document).digest('hex')}`, services: ['web'], profiles: [] },
                    async assertCurrent() {} }; } });
            const release = await materializer.materialize({ environmentId: environment.id, deploymentId });
            await release.commit();
            const containerId = 'b'.repeat(64);
            const args = ['compose', '--project-name', 'edge-member-compose', '--file', '/release/compose.yaml'];
            const capture = createNativeComposeLifecycle({ args, engineId: 'edge-member-engine',
                environment: { composeService: 'web', containerIds: [containerId] }, io: {
                    async run(request) {
                        if (request.args[0] === 'info') return { stdout: JSON.stringify({
                            ID: 'edge-member-engine', OperatingSystem: 'Linux',
                        }), stderr: '', exitCode: 0 };
                        const stdout = request.args.includes('inspect') ? JSON.stringify([{ Id: containerId, State: { Status: 'running' },
                            Config: { Labels: { 'com.docker.compose.project': 'edge-member-compose', 'com.docker.compose.service': 'web' } },
                            NetworkSettings: { Ports: {} }, HostConfig: { RestartPolicy: { Name: 'always', MaximumRetryCount: 0 } } }]) : request.args.includes('ps') ? containerId : '';
                        return { stdout, stderr: '', exitCode: 0 };
                    },
                    async events() { return { async dispose() {} }; },
                } });
            capture.bindLaunch({ command: '/docker', args, cwd: '/release', env: {},
                secretRedactionLease: createProviderRedactionLease({ values: [] }), release() {} });
            const services = runtime.registry.projectManagedServices;
            const handle = await services.superviseProject({ kind: 'environment', serverId: environment.serverId,
                machineId: member.machineId, environmentId: environment.id, environmentInstanceId: release.environmentInstanceId,
                deploymentId, release, composeService: 'web', serviceId: `${release.environmentInstanceId}/web`, specIdentity: deploymentId,
                isCurrent: () => true, releaseObservation: async () => {}, nativeEffects: { keys: [
                    { kind: 'composeProject', dockerEndpoint: 'edge-member-engine', projectName: 'edge-member-compose' },
                ] }, processSpec: { mode: { kind: 'native', observationOnly: true, builtinLifecycle: capture.lifecycle } } });

            const observer = { machineId: 'controller', installationId: 'installation-controller' };
            const domain = DeploymentDomainHeaderV1Schema.parse({
                v: 1, id: 'public-domain', environmentId: environment.id,
                targetLinkId: targetLink.id, revision: 1, state: 'active',
                contentArtifactId: 'artifact-domain', contentHeaderVersion: 1, contentBodyVersion: 1,
                createdByAccountId: 'account', createdAtMs: 1000, updatedAtMs: 1000,
            });
            const envHealthCheck = HealthCheckDefinitionV1Schema.safeParse({
                checkId: 'public-http',
                kind: { pluginId: 'happier.machine.services', localId: 'http' },
                binding: { kind: 'environmentHealth', domainId: domain.id, targetLinkId: targetLink.id },
                config: {}, periodMs: 1000, consecutiveFailuresBeforeAlerting: 1,
            });
            const domainCheck = envHealthCheck.success ? envHealthCheck.data : HealthCheckDefinitionV1Schema.parse({
                checkId: 'public-http',
                kind: { pluginId: 'happier.machine.services', localId: 'http' },
                binding: { kind: 'domain', domainId: domain.id, targetLinkId: targetLink.id, condition: 'domain_probe_failed' },
                config: {}, periodMs: 1000, consecutiveFailuresBeforeAlerting: 1,
            });

            // 1) Real HTTP 200 public edge probe -> published through the real currentDomainEdgeObservation producer.
            const publicResult = await readHttpHealthCheckV1({
                sourceInstanceId: 'saved', checkId: domainCheck.checkId,
                subject: { kind: 'environment', environmentId: environment.id },
                observer, vantage: 'outside',
                target: { kind: 'environment', environmentId: environment.id, endpoint: publicUrl, expectStatus: 200 },
            }, { signal: lifetime.signal, http, now: () => 2000 });
            expect(publicResult).toMatchObject({ status: 'up', cause: { httpStatus: 200, expectStatus: 200 } });

            const edge = createCurrentDomainEdgeObservation();
            edge.publish({
                sourceInstanceId: 'saved', checkId: domainCheck.checkId, kind: 'http',
                caller: { pluginId: 'happier.machine.services', machineId: observer.machineId, materializationId: 'installed' },
                occurrenceId: 'occurrence', check: domainCheck, environment, targetLink, domain, observer,
                result: publicResult,
            });
            expect(edge.read(environment.id, targetLink.id)).toMatchObject({ role: 'edge', machineId: 'edge', status: 'up' });

            // 2) Real HTTP 503 member probe -> published through publishSavedServiceHealthResult -> real machineServiceRows -> observeNativeWorkload.
            const memberResult = await readHttpHealthCheckV1({
                sourceInstanceId: 'saved', checkId: 'member-a-http',
                subject: { kind: 'machineService', machineId: member.machineId, serviceId: handle.serviceId },
                observer, vantage: 'outside',
                target: { kind: 'machineService', machineId: member.machineId, serviceId: handle.serviceId, endpoint: memberUrl, expectStatus: 200 },
            }, { signal: lifetime.signal, http, now: () => 2000 });
            expect(memberResult).toMatchObject({ status: 'down', cause: { httpStatus: 503, expectStatus: 200, reason: 'http_status_mismatch' } });

            const { health: lease } = await observeNativeWorkload({
                environment: createDeploymentEnvironmentDetailV1({ environment, targetLinks: [{ targetLink, content: {} }] }),
                receipts: (async function* () { yield receipt; })(),
                readReceipt: async () => { throw new Error('Unexpected receipt read'); },
                signal: lifetime.signal,
                observedAtMs: 2000,
                edge,
                local: {
                    machineId: member.machineId,
                    installationId: member.installationId,
                    rows: services.machineServiceRows,
                    resolve: () => handle,
                },
            }) ?? {};
            if (!lease) throw new Error('Expected retained native workload lease');

            const memberCheck = HealthCheckDefinitionV1Schema.parse({
                checkId: 'member-a-http',
                kind: { pluginId: 'happier.machine.services', localId: 'http' },
                binding: { kind: 'healthCheck' },
                config: { endpoint: memberUrl, expectStatus: 200 }, periodMs: 1000, consecutiveFailuresBeforeAlerting: 1,
            });
            await publishSavedServiceHealthResult(services, {
                serverId: environment.serverId,
                sourceInstanceId: 'saved',
                caller: { pluginId: 'happier.machine.services', machineId: observer.machineId, materializationId: 'installed' },
                occurrenceId: 'occurrence',
                check: memberCheck,
                subject: { kind: 'machineService', machineId: member.machineId, serviceId: handle.serviceId },
                generation: handle.instanceId,
                result: memberResult,
                retirementSignal: lifetime.signal,
            });

            await vi.waitFor(() => expect(lease.snapshot()).toMatchObject({
                status: 'degraded', n: 2, down: 1, edgeUnreachable: false,
                affectedMachineIds: ['machine-a'], authoritativeRecovery: false,
                members: expect.arrayContaining([
                    expect.objectContaining({ machineId: 'edge', status: 'up' }),
                    expect.objectContaining({
                        machineId: 'machine-a', status: 'down',
                        evidence: [expect.objectContaining({ role: 'runtime', status: 'down' })],
                    }),
                ]),
            }));

            // A subsequent fresh public HTTP 200 edge update must still not mask the failing member 503.
            edge.publish({
                sourceInstanceId: 'saved', checkId: domainCheck.checkId, kind: 'http',
                caller: { pluginId: 'happier.machine.services', machineId: observer.machineId, materializationId: 'installed' },
                occurrenceId: 'occurrence', check: domainCheck, environment, targetLink, domain, observer,
                result: { ...publicResult, observedAt: 3000 },
            });
            expect(lease.snapshot()).toMatchObject({
                status: 'degraded', n: 2, down: 1, edgeUnreachable: false,
                affectedMachineIds: ['machine-a'], authoritativeRecovery: false,
            });
            lease.dispose();
        } finally {
            lifetime.abort();
            await runtime.dispose();
            await Promise.all([
                new Promise<void>(resolve => publicServer.close(() => resolve())),
                new Promise<void>(resolve => memberServer.close(() => resolve())),
            ]);
        }
    });
});
