import { describe, expect, it, vi } from 'vitest';
import axios, { AxiosHeaders } from 'axios';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { buildAccountIdentitiesChangeV1, type ChangeEntry } from '@happier-dev/protocol/changes';
import { acquireRequesterAccountEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentnessObservation';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { createHash } from 'node:crypto';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { MachineServicesDetailResultV1Schema, MachineServicesListResultV1Schema,
    type MachineMetadataFieldReadV1, type MachineServiceWatchV1 } from '@happier-dev/protocol';
import type { Machine } from '@/api/types';
import { readOpenedMachineMetadataSnapshot } from '@/api/machine/machineMetadataPublication';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import type { ProjectNativeRuntimeFacts } from '@/plugins/runtime/invocation/services/managedProcessSupervisor';
import { createDeploymentSourceMaterializationPort } from '@/deployments/targets/ownServer/exactCommitRelease';
import { createScmBackendRegistry } from '@/scm/registry';
import { createMinuteHistoryStore } from '@/daemon/vitals/history/minuteHistoryStore';
import { createMachineVitalsSampler } from '@/daemon/vitals/createMachineVitalsSampler';
import { createLinuxMachineVitalsReader } from '@/daemon/vitals/readers/linux';
import { registerDaemonMachineVitalsRpcHandlers } from '@/rpc/handlers/daemonMachineVitals';
import type { RpcHandlerMap, RpcHandlerContext } from '@/api/rpc/types';
import { createMachineServicesRuntime } from './machineServices';
import { createNativeComposeLifecycle } from './nativeComposeLifecycle';
import { createCliActionExecutor } from '@/session/actions/createCliActionExecutor';
import { publishServerHttpRuntimeOrigin } from '@/api/client/serverHttpBaseUrl';
import { registerDaemonContributionRegistryProjectionHandler } from '@/rpc/handlers/daemonContributionRegistryProjection';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { DaemonPluginUiResourceReadResponseSchema, DaemonPluginUiResourceWatchNextResponseSchema, DAEMON_PLUGIN_UI_RESOURCE_WATCH_MIN_WAIT_MS } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import type { RpcHandler } from '@/api/rpc/types';
import * as persistence from '@/persistence';

describe('Machine Services exact demand cost', () => {
    it.skipIf(process.platform !== 'linux')('reports an unmanaged TCP listener only when the exact advisory query includes its port', async () => {
        const fixture = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, runtimeOptions: { pluginIds: [] } });
        const listener = createServer();
        const target = { serverId: 'home', machineId: 'machine' };
        const runtime = createMachineServicesRuntime({ target,
            readMetadata: () => ({ status: 'ready', metadataVersion: 1,
                metadata: { serviceWatchesV1: { v: 1, watches: [] } } }),
            captureMetadataPort() { throw new Error('Preflight cannot write metadata'); } });
        try {
            await new Promise<void>((resolve, reject) => {
                listener.once('error', reject);
                listener.listen(0, '127.0.0.1', resolve);
            });
            const address = listener.address();
            if (!address || typeof address === 'string') throw new Error('Expected TCP address');
            const list = (ports: number[]) => runtime.execute({ actionId: 'machines.services.list',
                input: { ...target, preflight: { ports, nativeNames: [] } },
                context: { surface: 'cli', authority: 'present_user' }, canReadEnvironments: async () => new Set() });
            expect(await list([address.port])).toEqual({ kind: 'snapshot', services: [], coverage: 'managed_services',
                nativeConflicts: { ports: [address.port], names: [] } });
            expect(await list([])).toEqual({ kind: 'snapshot', services: [], coverage: 'managed_services' });
        } finally {
            await new Promise<void>(resolve => listener.close(() => resolve()));
            await runtime.dispose();
            await fixture.dispose();
        }
    });

    it('reads saved Home identity once for a minute of alias accounting and excludes foreign handles', async () => {
        const fixture = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, runtimeOptions: { pluginIds: [] } });
        const target = { serverId: 'srv_accounting_home', machineId: 'machine' };
        const runtime = createMachineServicesRuntime({ target, readMetadata: () => ({ status: 'unavailable' }),
            captureMetadataPort() { throw new Error('Accounting cannot write metadata'); } });
        const savedSettings = await persistence.readSettingsWithServerProfileObservations();
        const profile = (id: string, homeServerIdentityId: string) => {
            const serverUrl = `https://${id}.example.test`;
            return { id, name: id, serverUrl, webappUrl: serverUrl, createdAt: 1, updatedAt: 1,
                homeConnectionDescriptorAuthority: 'exact' as const,
                homeConnectionDescriptor: { v: 1 as const, homeServerIdentityId, canonicalServerUrl: serverUrl, revision: 1,
                    endpoints: [{ kind: 'https' as const, url: serverUrl }] } };
        };
        // Supply one saved settings snapshot at the filesystem boundary and count reads of it.
        const readSettings = vi.spyOn(persistence, 'readSettingsWithServerProfileObservations').mockResolvedValue({ ...savedSettings, servers: {
            local: profile('local', target.serverId), foreign: profile('foreign', 'srv_accounting_foreign'),
        } });
        const statsCommands: string[][] = [];
        let failedContainer: string | undefined;
        const handles: Array<Awaited<ReturnType<typeof fixture.registry.projectManagedServices.superviseProject>>> = [];
        try {
            expect(await runtime.sampleUsage()).toEqual([]);
            expect(readSettings).toHaveBeenCalledTimes(0);
            const services = ['web', 'worker', 'other-context', 'foreign'];
            const document = `services:\n${services.map(service => `  ${service}:\n    image: example/web\n`).join('')}`;
            const materializer = createDeploymentSourceMaterializationPort({ registry: createScmBackendRegistry([]), async admit() {
                return { environmentId: 'environment', environmentInstanceId: 'instance', deploymentId: 'deployment',
                    machineId: target.machineId, installationId: 'installation', deploymentRoot: join(fixture.happyHomeDir, 'deployments'),
                    artifactDirectory: join(fixture.happyHomeDir, 'artifacts'), definition: { kind: 'stored' as const, contentRevision: 1,
                        document, composeDigest: `sha256:${createHash('sha256').update(document).digest('hex')}`,
                        profiles: [], services }, async assertCurrent() {} };
            } });
            const release = await materializer.materialize({ environmentId: 'environment', deploymentId: 'deployment' });
            await release.commit();
            const nativeIds = services.map((_, index) => String(index + 1).repeat(64));
            const secondWebReplica = '5'.repeat(64);
            const projectName = 'minute-accounting';
            const args = ['compose', '--project-name', projectName, '--file', join(release.rootPath, 'compose.yaml')];
            const io = {
                async events() { return { async dispose() {} }; },
                async run(request: Readonly<{ args: readonly string[] }>) {
                    if (request.args[0] === 'stats') {
                        const ids = request.args.slice(5);
                        statsCommands.push([...ids]);
                        if (failedContainer && ids.includes(failedContainer)) return { exitCode: 1, stdout: '' };
                        return { exitCode: 0, stdout: ids.map(id =>
                            JSON.stringify({ ID: id, CPUPerc: id === secondWebReplica ? '35%' : '25%',
                                MemUsage: id === secondWebReplica ? '512B / 1GiB' : '256B / 1GiB' })).join('\n') };
                    }
                    return { exitCode: 0, stdout: JSON.stringify(request.args.slice(3).map(id => ({
                        Id: id, Config: { Labels: { 'com.docker.compose.project': projectName,
                            'com.docker.compose.service': id === secondWebReplica ? 'web' : services[nativeIds.indexOf(id)],
                            'com.docker.compose.container-number': id === secondWebReplica ? '2' : '1' } },
                        State: { Status: 'running' }, NetworkSettings: { Ports: {} },
                    }))) };
                },
            };
            for (const [index, composeService] of services.entries()) {
                const capture = createNativeComposeLifecycle({ args, engineId: 'minute-accounting', io,
                    environment: { composeService, containerIds: composeService === 'web' ? [nativeIds[index]!, secondWebReplica] : [nativeIds[index]!] } });
                capture.bindLaunch({ command: '/docker', args, cwd: release.rootPath,
                    env: composeService === 'other-context' ? { DOCKER_CONTEXT: 'other' } : {}, release() {} });
                handles.push(await fixture.registry.projectManagedServices.superviseProject({ kind: 'environment',
                    serverId: composeService === 'foreign' ? 'foreign' : 'local',
                    machineId: target.machineId,
                    environmentId: release.environmentId, environmentInstanceId: release.environmentInstanceId,
                    deploymentId: release.deploymentId, release, composeService, serviceId: `instance/${composeService}`,
                    specIdentity: composeService, isCurrent: () => true, releaseObservation: async () => {}, nativeEffects: { keys: [] },
                    processSpec: { mode: { kind: 'native', observationOnly: true, builtinLifecycle: capture.lifecycle } },
                }));
            }
            readSettings.mockClear();
            const webUsage = { serviceId: 'instance/web', cpuPercent: 60, memoryBytes: 768, replicas: [[1, 25, 256], [2, 35, 512]] };
            expect(await runtime.sampleUsage()).toEqual([webUsage, ...['worker', 'other-context'].map(service =>
                ({ serviceId: `instance/${service}`, cpuPercent: 25, memoryBytes: 256 }))]);
            expect(statsCommands.map(ids => [...ids].sort())).toEqual([[nativeIds[0], nativeIds[1], secondWebReplica], [nativeIds[2]]]);
            expect(readSettings).toHaveBeenCalledTimes(1);
            failedContainer = nativeIds[1];
            expect(await runtime.sampleUsage()).toEqual([
                webUsage,
                { serviceId: 'instance/worker', cpuPercent: null, memoryBytes: null },
                { serviceId: 'instance/other-context', cpuPercent: 25, memoryBytes: 256 },
            ]);
        } finally {
            readSettings.mockRestore();
            for (const handle of handles) await handle.dispose();
            await runtime.dispose(); await fixture.dispose();
        }
    });

    it('observes native inventory without Account credentials and retires before Environment disclosure needs observation', async () => {
        const fixture = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, runtimeOptions: { pluginIds: [] } });
        const target = { serverId: 'home', machineId: 'machine' };
        const metadata: MachineMetadataFieldReadV1 = { status: 'ready', metadataVersion: 1,
            metadata: { serviceWatchesV1: { v: 1, watches: [] } } };
        const runtime = createMachineServicesRuntime({ target, readMetadata: () => metadata,
            captureMetadataPort() { throw new Error('Observation cannot write metadata'); } });
        const demand = new AbortController();
        let held: { dispose(): void | Promise<void> } | undefined;
        let retired = 0;
        let context: ActionExecutorContext = { surface: 'cli', authority: 'present_user', machineServicesListResource: {
            observation: { signal: demand.signal, invalidate() {}, retire() { retired++; demand.abort(); },
                accept(subscription) { held = subscription; } },
        } };
        const list = (input: typeof target & { environmentId?: string } = target,
            admitEnvironmentWatch?: (ids: readonly string[]) => Promise<ReadonlySet<string>>) => runtime.execute({ actionId: 'machines.services.list', input, context,
            ...(admitEnvironmentWatch ? { admitEnvironmentWatch } : {}),
            canReadEnvironments: async ids => new Set(ids),
            // The credentialed Account feed is unavailable; the native producer and disclosure remain real.
            observeEnvironmentAccessChanges: async () => ({ ok: false, errorCode: 'admission_unavailable', error: 'admission_unavailable' }),
        });
        try {
            expect(await list({ ...target, environmentId: 'not-present' }), 'an explicit Environment observation cannot fall back to native inventory')
                .toMatchObject({ ok: false, errorCode: 'admission_unavailable' });
            expect(await list()).toMatchObject({ kind: 'snapshot', services: [] });
            const document = 'services:\n  web:\n    image: example/web\n';
            const materializer = createDeploymentSourceMaterializationPort({ registry: createScmBackendRegistry([]), async admit() {
                return { environmentId: 'environment', environmentInstanceId: 'instance', deploymentId: 'deployment',
                    machineId: target.machineId, installationId: 'installation', deploymentRoot: join(fixture.happyHomeDir, 'deployments'),
                    artifactDirectory: join(fixture.happyHomeDir, 'artifacts'), definition: { kind: 'stored' as const, contentRevision: 1,
                        document, composeDigest: `sha256:${createHash('sha256').update(document).digest('hex')}`,
                        profiles: [], services: ['web'] }, async assertCurrent() {} };
            } });
            const release = await materializer.materialize({ environmentId: 'environment', deploymentId: 'deployment' });
            await release.commit();
            await fixture.registry.projectManagedServices.superviseProject({ kind: 'environment', ...target,
                environmentId: release.environmentId, environmentInstanceId: release.environmentInstanceId, deploymentId: release.deploymentId,
                release, composeService: 'web', serviceId: 'instance/web', specIdentity: 'web', isCurrent: () => true,
                releaseObservation: async () => {}, nativeEffects: { keys: [] }, processSpec: { mode: { kind: 'native', observationOnly: true,
                    builtinLifecycle: { async inspect() { return { phase: 'running', readiness: 'not_reported', endpoint: null }; },
                        async stop() { throw new Error('Observation cannot stop native work'); } } } },
            });
            await vi.waitFor(() => expect(retired).toBe(1));
            await held?.dispose();
            const nextDemand = new AbortController();
            context = { ...context, machineServicesListResource: { observation: { signal: nextDemand.signal, invalidate() {}, retire() { nextDemand.abort(); },
                accept(subscription) { held = subscription; } } } };
            expect(await list(), 'an Environment row still needs its live access observer').toMatchObject({ ok: false, errorCode: 'admission_unavailable' });
            nextDemand.abort();
            const homeDemand = new AbortController();
            context = { ...context, machineServicesListResource: { observation: { signal: homeDemand.signal,
                invalidate() {}, retire() { homeDemand.abort(); }, accept(subscription) { held = subscription; } } } };
            try {
                expect(await list({ ...target, environmentId: 'environment' }, async ids => new Set(ids)))
                    .toMatchObject({ kind: 'snapshot', services: [{ serviceId: 'instance/web' }] });
            } finally { homeDemand.abort(); }
        } finally {
            demand.abort(); await held?.dispose(); await runtime.dispose(); await fixture.dispose();
        }
    });

    it('opens a cold Machine Resource quietly and consumes changed rows and intent without speculative reads or accounting', async () => {
        const fixture = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, runtimeOptions: { pluginIds: [] } });
        const target = { serverId: 'home', machineId: 'machine' };
        let metadata: MachineMetadataFieldReadV1 = { status: 'ready', metadataVersion: 1,
            metadata: { serviceWatchesV1: { v: 1, watches: [] } } };
        const runtime = createMachineServicesRuntime({ target, readMetadata: () => metadata,
            captureMetadataPort() { throw new Error('Resource projections cannot write metadata'); } });
        const owner = fixture.registry.projectManagedServices;
        const document = 'services:\n  web:\n    image: example/web\n  worker:\n    image: example/worker\n';
        const materializer = createDeploymentSourceMaterializationPort({ registry: createScmBackendRegistry([]), async admit() {
            return { environmentId: 'environment', environmentInstanceId: 'instance', deploymentId: 'deployment',
                machineId: target.machineId, installationId: 'installation', deploymentRoot: join(fixture.happyHomeDir, 'deployments'),
                artifactDirectory: join(fixture.happyHomeDir, 'artifacts'), definition: { kind: 'stored' as const, contentRevision: 1,
                    document, composeDigest: `sha256:${createHash('sha256').update(document).digest('hex')}`,
                    profiles: [], services: ['web', 'worker'] }, async assertCurrent() {} };
        } });
        const release = await materializer.materialize({ environmentId: 'environment', deploymentId: 'deployment' });
        await release.commit();
        let phase: 'running' | 'stopped' = 'stopped';
        let accountingSamples = 0;
        const handles = [];
        for (const composeService of ['web', 'worker']) handles.push(await owner.superviseProject({ kind: 'environment', ...target,
            environmentId: release.environmentId, environmentInstanceId: release.environmentInstanceId, deploymentId: release.deploymentId,
            release, composeService, serviceId: `instance/${composeService}`, specIdentity: composeService,
            isCurrent: () => true, releaseObservation: async () => {}, nativeEffects: { keys: [] },
            // Substitute native IO only; Resource transport, Action admission,
            // visibility, supervision and row publication remain real.
            processSpec: { mode: { kind: 'native', observationOnly: true, builtinLifecycle: {
                async inspect() { return { phase, readiness: 'not_reported', endpoint: null }; },
                async readAccounting() { accountingSamples++; return { kind: 'sample', samples: [
                    { nativeResourceId: composeService, cpuPercent: null, memoryBytes: 256 },
                ] }; },
                async stop() { throw new Error('Resource reads cannot stop native work'); },
            } } },
        }));
        const accountId = 'services-resource-reader';
        const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
        const serverBaseUrl = 'https://services-resource.invalid';
        const releaseHome = publishServerHttpRuntimeOrigin(serverBaseUrl, 'https');
        const channel = await createRequesterCurrentnessSocketHarness();
        const accessHttp = vi.spyOn(axios, 'request').mockImplementation(async () => ({ status: 200, statusText: 'OK',
            headers: {}, config: { headers: new AxiosHeaders() }, data: { ok: true, items: [{ environmentId: 'environment', read: true, deploy: false }] },
        }));
        const currentnessHttp = vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
            if (new URL(url).pathname === '/v1/account/encryption/currentness') return { status: 200,
                data: { mode: 'plain', version: 1, updatedAt: 1, signingKeyFingerprint: null, contentKeyFingerprint: null } };
            if (new URL(url).pathname === '/v2/changes') return { status: 200, data: { changes: [], nextCursor: 0 } };
            throw new Error('Unexpected Resource currentness HTTP read');
        });
        const account = acquireRequesterAccountEncryptionCurrentness({ accountId, token, serverBaseUrl });
        const executor = createCliActionExecutor({ token, credentials: { token, encryption: null }, mode: 'plain', ctx: null,
            sessionId: 'cli-global', serverId: target.serverId, serverHttpBaseUrl: serverBaseUrl,
            actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }) },
            machineActionDirectTargetTransport: { machineId: target.machineId, machineServiceAction: runtime.execute,
                invoke: async () => { throw new Error('Local Resource reads cannot re-enter Machine RPC'); } },
        });
        const actions = vi.spyOn(executor, 'execute');
        const listReads = () => actions.mock.calls.filter(([actionId]) => actionId === 'machines.services.list').length;
        const handlers = new Map<string, RpcHandler<unknown, unknown>>();
        registerDaemonContributionRegistryProjectionHandler({ registerHandler(method, handler) {
            handlers.set(method, handler as RpcHandler<unknown, unknown>);
        } }, { resolveRuntimeRegistry: async () => fixture.registry, resolveHostActionExecutor: () => executor,
            readHostResourceAccountId: () => accountId });
        const open = handlers.get(RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_OPEN)!;
        const next = handlers.get(RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_NEXT)!;
        const close = handlers.get(RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_CLOSE)!;
        const read = handlers.get(RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ)!;
        const listInput = { ...target, includeUsage: true as const };
        const request = { machineId: target.machineId, resource: { hostRead: 'machines.services.list', input: listInput },
            subscriptionId: 'services-resource-cost' };
        const readRequest = { machineId: target.machineId, resource: request.resource };
        const context = { surface: 'cli' as const, authority: 'present_user' as const };
        const ingress = { signal: new AbortController().signal, localActionContext: context };
        try {
            await account.read(); await channel.settleTransport();
            expect(await open(request, ingress)).toMatchObject({ ok: true });
            expect(await next({ ...request, waitMs: DAEMON_PLUGIN_UI_RESOURCE_WATCH_MIN_WAIT_MS }, ingress),
                'initial Machine intent belongs to the OPEN baseline, not a second consumer read')
                .toMatchObject({ ok: true, status: 'idle' });
            expect(accountingSamples, 'opening a projection does not sample accounting').toBe(0);
            const baseline = listReads();
            for (let index = 0; index < 100; index++) await handles[0]!.inspectCurrentOccurrence();
            expect(listReads(), 'equal producer observations do not reread Services').toBe(baseline);
            phase = 'running';
            await handles[0]!.inspectCurrentOccurrence();
            expect(await next({ ...request, waitMs: DAEMON_PLUGIN_UI_RESOURCE_WATCH_MIN_WAIT_MS }, ingress))
                .toMatchObject({ ok: true, status: 'event', event: { kind: 'pages' } });
            expect.soft(listReads(), 'a changed fact requires no speculative list read or full-list hash').toBe(baseline);
            const snapshot = DaemonPluginUiResourceReadResponseSchema.parse(await read(readRequest, ingress));
            expect(snapshot).toMatchObject({ ok: true });
            if (!snapshot.ok) throw new Error('Expected admitted Services projection');
            expect(MachineServicesListResultV1Schema.parse(JSON.parse(Buffer.from(snapshot.bytesBase64, 'base64').toString('utf8'))))
                .toMatchObject({ kind: 'snapshot', services: expect.arrayContaining([
                    expect.objectContaining({ serviceId: 'instance/web', state: 'running' }),
                ]) });
            expect.soft(listReads(), 'one consumed change needs one admitted list Action').toBe(baseline + 1);
            expect.soft(accountingSamples, 'push projections do not sample unrelated native accounting').toBe(0);
            expect(await executor.execute('machines.services.list', listInput, context)).toMatchObject({ ok: true,
                result: { kind: 'snapshot', services: expect.arrayContaining([expect.objectContaining({ serviceId: 'instance/web', state: 'running' })]) } });
            expect(accountingSamples, 'the one-shot Action uses the same passive List').toBe(0);
            expect(listReads()).toBe(baseline + 2);
            metadata = { status: 'ready', metadataVersion: 2, metadata: { serviceWatchesV1: { v: 1, watches: [{
                v: 1, watchId: 'unavailable-watch', name: 'Unavailable native service',
                adapter: { pluginId: 'example.native', localId: 'systemd' }, nativeResourceId: 'example.service', lifecyclePurpose: 'infrastructure',
            }] } } };
            await runtime.reconcile();
            expect(await next({ ...request, waitMs: DAEMON_PLUGIN_UI_RESOURCE_WATCH_MIN_WAIT_MS }, ingress))
                .toMatchObject({ ok: true, status: 'event', event: { kind: 'pages' } });
            expect(listReads(), 'a later intent change remains a producer fact, not a speculative read').toBe(baseline + 2);
            const changedIntent = DaemonPluginUiResourceReadResponseSchema.parse(await read(readRequest, ingress));
            expect(changedIntent).toMatchObject({ ok: true });
            if (!changedIntent.ok) throw new Error('Expected admitted changed Services intent');
            expect(MachineServicesListResultV1Schema.parse(JSON.parse(Buffer.from(changedIntent.bytesBase64, 'base64').toString('utf8'))))
                .toMatchObject({ kind: 'snapshot', services: expect.arrayContaining([
                    expect.objectContaining({ serviceId: 'unavailable-watch', state: 'unknown' }),
                ]) });
            expect(listReads()).toBe(baseline + 3);
            expect(accountingSamples).toBe(0);
            // History owns one accounting read per admitted service at its existing minute boundary.
            expect(await runtime.sampleUsage()).toEqual([
                { serviceId: 'instance/web', cpuPercent: null, memoryBytes: 256 },
                { serviceId: 'instance/worker', cpuPercent: null, memoryBytes: 256 },
            ]);
            expect(accountingSamples).toBe(2);
            const usageEvent = DaemonPluginUiResourceWatchNextResponseSchema.parse(await next(
                { ...request, waitMs: DAEMON_PLUGIN_UI_RESOURCE_WATCH_MIN_WAIT_MS }, ingress));
            if (!usageEvent.ok || usageEvent.status !== 'event' || usageEvent.event.kind !== 'pages') throw new Error('Expected the usage snapshot push');
            const [usagePage] = usageEvent.event.pages;
            expect(MachineServicesListResultV1Schema.parse(JSON.parse(Buffer.from(usagePage!.bytesBase64, 'base64').toString('utf8'))))
                .toMatchObject({ kind: 'snapshot', services: expect.arrayContaining([
                    expect.objectContaining({ serviceId: 'instance/web', usage: { sampledAt: expect.any(Number), cpuPercent: null, memoryBytes: 256 } }),
                    expect.objectContaining({ serviceId: 'instance/worker', usage: null }),
                ]) });
            expect(listReads()).toBe(baseline + 3);
            // These callbacks are the Account HTTP access-read boundary used by disclosure.
            expect(await runtime.canReadHistory('instance/web', { requesterAccountId: accountId,
                canReadEnvironments: async () => new Set(['environment']) })).toBe(true);
            expect(await runtime.canReadHistory('instance/web', { requesterAccountId: 'other',
                canReadEnvironments: async () => new Set() })).toBe(false);
            expect(await runtime.canReadHistory('missing', { requesterAccountId: accountId })).toBe(false);
            expect(accountingSamples).toBe(2);
            const historyStore = await createMinuteHistoryStore({ directory: join(fixture.happyHomeDir, 'vitals') });
            const sampler = createMachineVitalsSampler({ historyStore, readers: createLinuxMachineVitalsReader({ root: fixture.happyHomeDir }) });
            const routes: RpcHandlerMap = new Map();
            let readable = true;
            registerDaemonMachineVitalsRpcHandlers({ registerHandler: (method, handler) => { routes.set(method, handler); } }, {
                machineId: target.machineId, sampler, target: () => ({ ...target, installationId: 'installation', custodianAccountId: 'owner' }),
                canReadServiceHistory: (serviceId, admitted) => runtime.canReadHistory(serviceId, {
                    requesterAccountId: admitted.accountId,
                    machineAdmission: admitted,
                    canReadEnvironments: async () => new Set(readable ? ['environment'] : []),
                }),
            });
            const historyIngress: RpcHandlerContext = { signal: new AbortController().signal, machineAdmission: {
                ...target, installationId: 'installation', custodianAccountId: 'owner', actorAccountId: accountId, role: 'use', encryptionMode: 'plain',
            } };
            const readHistory = routes.get(RPC_METHODS.MACHINES_VITALS_HISTORY_GET)!;
            expect(await readHistory({ ...target, range: '24h', serviceId: 'instance/web' }, historyIngress))
                .toMatchObject({ service: { serviceId: 'instance/web', points: expect.any(Array) } });
            readable = false;
            await expect(readHistory({ ...target, range: '24h', serviceId: 'instance/web' }, historyIngress))
                .rejects.toMatchObject({ rpcErrorCode: 'RPC_FORBIDDEN' });
            expect(accountingSamples).toBe(2);
        } finally {
            await close(request, ingress); await account.dispose(); await channel.close();
            actions.mockRestore(); accessHttp.mockRestore(); currentnessHttp.mockRestore(); releaseHome();
            for (const handle of handles) await handle.dispose();
            await runtime.dispose(); await fixture.dispose();
        }
    });

    it.each([undefined, 'web'])('feeds only demanded Environment rows (composeService=%s) without unrelated reads or clock-only publications', async composeService => {
        const fixture = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, runtimeOptions: { pluginIds: [] } });
        const target = { serverId: 'home', machineId: 'machine' };
        const runtime = createMachineServicesRuntime({ target, readMetadata: () => ({ status: 'ready', metadataVersion: 1,
            metadata: { serviceWatchesV1: { v: 1, watches: [] } } }),
            captureMetadataPort() { throw new Error('Health reads cannot write metadata'); } });
        const owner = fixture.registry.projectManagedServices;
        const composeServices = ['web', 'worker', 'database', 'extra'];
        const document = `services:\n${composeServices.map(name => `  ${name}:\n    image: example/${name}\n`).join('')}`;
        const materializer = createDeploymentSourceMaterializationPort({ registry: createScmBackendRegistry([]), async admit(input) {
            return { environmentId: input.environmentId, environmentInstanceId: input.environmentId,
                deploymentId: input.deploymentId, machineId: target.machineId, installationId: 'installation',
                deploymentRoot: join(fixture.happyHomeDir, 'deployments'), artifactDirectory: join(fixture.happyHomeDir, 'artifacts'),
                definition: { kind: 'stored' as const, contentRevision: 1, document,
                    composeDigest: `sha256:${createHash('sha256').update(document).digest('hex')}`, profiles: [], services: composeServices },
                async assertCurrent() {} };
        } });
        const states = new Map<string, { phase: 'running' | 'stopped'; readiness: 'ready' | 'not_ready'; observedAt: number }>();
        const releases = new Map<string, Awaited<ReturnType<typeof materializer.materialize>>>();
        const owned: Array<Awaited<ReturnType<typeof owner.superviseProject>>> = [];
        const supervise = async (environmentId: string, composeService: string) => {
            let release = releases.get(environmentId);
            if (!release) {
                release = await materializer.materialize({ environmentId, deploymentId: `${environmentId}-deployment` });
                await release.commit();
                releases.set(environmentId, release);
            }
            const state = { phase: 'running' as 'running' | 'stopped', readiness: 'ready' as 'ready' | 'not_ready', observedAt: 41 };
            states.set(`${environmentId}/${composeService}`, state);
            const handle = await owner.superviseProject({ kind: 'environment', ...target, environmentId, environmentInstanceId: environmentId,
                deploymentId: release.deploymentId, release, composeService, serviceId: `${environmentId}/${composeService}`,
                specIdentity: `${environmentId}/${composeService}`, isCurrent: () => true, releaseObservation: async () => {}, nativeEffects: { keys: [] },
                processSpec: { mode: { kind: 'native', observationOnly: true, builtinLifecycle: {
                    async inspect() { return { phase: state.phase, readiness: state.readiness, endpoint: null }; },
                    runtimeFacts() { return { configuration: null, observedAt: state.observedAt, freshness: 'current' }; },
                    async stop() { state.phase = 'stopped'; return { status: 'stopped' }; },
                } } },
            });
            owned.push(handle);
            return handle;
        };
        const demand = new AbortController();
        let retained: { dispose(): void | Promise<void> } | undefined;
        let secondRetained: { dispose(): void | Promise<void> } | undefined;
        let publications = 0;
        let reads = 0;
        const context = { surface: 'cli' as const, authority: 'present_user' as const };
        const read = async (observe = false) => {
            reads++;
            return MachineServicesListResultV1Schema.parse(await runtime.execute({ actionId: 'machines.services.list',
                input: { ...target, environmentId: 'environment', ...(composeService ? { composeService } : {}) }, canReadEnvironments: async ids => new Set(ids),
                context: { ...context, ...(observe ? { machineServicesListResource: { observation: {
                    signal: demand.signal, invalidate() { publications++; }, retire() { demand.abort(); },
                    accept(subscription: { dispose(): void | Promise<void> }) { retained = subscription; },
                } } } : {}) },
            }));
        };
        try {
            const web = await supervise('environment', 'web');
            const worker = await supervise('environment', 'worker');
            await supervise('environment', 'database');
            const unrelated = await supervise('another', 'web');
            for (const name of ['worker', 'database', 'extra']) await supervise('another', name);
            // QA-DEPLOY-PERF-1109: Machine M7, Environment S3, selected runtime log S1.
            expect(owner.listProjectServices()).toHaveLength(7);
            const rowReads = vi.spyOn(owner.machineServiceRows, 'read');
            const initial = await read(true);
            const expectedRows = composeService ? 1 : 3;
            expect(initial.kind === 'snapshot' ? initial.services : []).toHaveLength(expectedRows);
            expect(rowReads, 'native projection reads are proportional to demanded rows').toHaveBeenCalledTimes(expectedRows);
            expect(initial).toMatchObject({ kind: 'snapshot', services: [
                { serviceId: 'environment/web', state: 'healthy', health: { observedAtMs: 41, freshness: 'current' },
                    deployment: { deploymentId: 'environment-deployment', installationId: 'installation', service: { machineId: 'machine' } } },
                ...(composeService ? [] : [{ serviceId: 'environment/worker' }, { serviceId: 'environment/database' }]),
            ] });
            let secondPublications = 0;
            await runtime.execute({ actionId: 'machines.services.list', input: { ...target, environmentId: 'another' },
                canReadEnvironments: async ids => new Set(ids), context: { ...context, machineServicesListResource: { observation: {
                    signal: demand.signal, invalidate() { secondPublications++; }, retire() { demand.abort(); },
                    accept(subscription: { dispose(): void | Promise<void> }) { secondRetained = subscription; },
                } } },
            });
            await unrelated.inspectCurrentOccurrence();
            expect(secondPublications, 'a second scoped observer establishes its own unchanged baseline').toBe(0);
            rowReads.mockClear();
            for (let index = 0; index < 8; index++) {
                states.get('another/web')!.readiness = index % 2 ? 'ready' : 'not_ready';
                await unrelated.inspectCurrentOccurrence();
                states.get('environment/web')!.observedAt++;
                await web.inspectCurrentOccurrence();
                if (composeService) {
                    states.get('environment/worker')!.readiness = index % 2 ? 'ready' : 'not_ready';
                    await worker.inspectCurrentOccurrence();
                }
            }
            expect({ publications, reads }, 'other Environment changes and equal native observations are quiet').toEqual({ publications: 0, reads: 1 });
            expect(rowReads, 'unrelated pushes never project demanded rows').not.toHaveBeenCalled();
            const sibling = owner.machineServiceRows.read(worker);
            rowReads.mockClear();
            states.get('environment/web')!.readiness = 'not_ready';
            await web.inspectCurrentOccurrence();
            expect(publications, 'one selected native health change wakes one existing Resource').toBe(1);
            expect(await read()).toMatchObject({ kind: 'snapshot', services: [
                { state: 'unhealthy', health: { observedAtMs: 49, freshness: 'current', reason: 'not_ready' } },
                ...(composeService ? [] : [{ serviceId: 'environment/worker' }, { serviceId: 'environment/database' }]),
            ] });
            expect(rowReads, 'one consumed change projects only demanded rows').toHaveBeenCalledTimes(expectedRows);
            expect(owner.machineServiceRows.read(worker)).toBe(sibling);
            await web.controlNative('stop', { operation: { operationId: 'stop-selected', kind: 'serviceControl' } });
            await web.inspectCurrentOccurrence();
            expect(await read()).toMatchObject({ kind: 'snapshot', services: [
                { state: 'stopped', native: { phase: 'stopped' }, health: { expectedDown: 'stop' } },
                ...(composeService ? [] : [{ serviceId: 'environment/worker' }, { serviceId: 'environment/database' }]),
            ] });
        } finally {
            demand.abort(); await retained?.dispose(); await secondRetained?.dispose();
            for (const handle of owned) await handle.dispose();
            await runtime.dispose(); await fixture.dispose();
        }
    });

    it('selects exact native names instead of returning an inventory or matching display labels', async () => {
        const fixture = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, runtimeOptions: { pluginIds: [] } });
        const target = { serverId: 'home', machineId: 'machine' };
        const adapter = { pluginId: 'example.native', localId: 'compose' };
        const captures = vi.spyOn(fixture.registry, 'resolveProjectNativeAdapter');
        const watches = Array.from({ length: 256 }, (_, index) => ({ v: 1 as const, watchId: `watch-${index}`,
            name: index === 0 ? 'runtime-17' : `Display ${index}`, adapter, nativeResourceId: `runtime-${index}`,
            lifecyclePurpose: 'deployment' as const }));
        let metadata: MachineMetadataFieldReadV1 = { status: 'ready', metadataVersion: 1, metadata: { serviceWatchesV1: { v: 1, watches } } };
        const demand = new AbortController();
        let subscription: { dispose(): void | Promise<void> } | undefined;
        let publications = 0;
        const runtime = createMachineServicesRuntime({ target,
            readMetadata: () => metadata,
            captureMetadataPort() { throw new Error('Preflight cannot mutate metadata'); } });
        let observe = true;
        const read = (nativeResourceId: string, pluginId = adapter.pluginId) => runtime.execute({ actionId: 'machines.services.list',
            context: { surface: 'cli', authority: 'present_user', ...(observe ? { machineServicesListResource: { observation: {
                signal: demand.signal, invalidate() { publications++; }, retire() { demand.abort(); },
                accept(value: { dispose(): void | Promise<void> }) { subscription = value; },
            } } } : {}) }, input: { ...target,
                preflight: { ports: [], nativeNames: [{ adapter: { ...adapter, pluginId }, nativeResourceId }] } } });
        try {
            const selected = MachineServicesListResultV1Schema.parse(await read('runtime-17'));
            expect(selected.kind === 'snapshot' ? selected.services.map(service => service.serviceId) : null).toEqual(['watch-17']);
            observe = false;
            expect(await read('Display 17')).toEqual({ kind: 'snapshot', services: [], coverage: 'managed_services' });
            expect(await read('runtime-17', 'other.native')).toEqual({ kind: 'snapshot', services: [], coverage: 'managed_services' });
            expect(captures, 'exact retained-fact review cannot establish every saved native observation').not.toHaveBeenCalled();
            const selectedEdit = watches.map(watch => watch.watchId === 'watch-17' ? { ...watch, name: 'Selected edit' } : watch);
            metadata = { status: 'ready', metadataVersion: 2, metadata: { serviceWatchesV1: { v: 1, watches: selectedEdit } } };
            await runtime.reconcile();
            expect(publications, 'the first lifecycle reconciliation still settles an already-open exact query').toBe(1);
            metadata = { status: 'ready', metadataVersion: 3, metadata: { serviceWatchesV1: { v: 1,
                watches: selectedEdit.map(watch => watch.watchId === 'watch-0' ? { ...watch, name: 'Unrelated edit' } : watch) } } };
            await runtime.reconcile();
            expect(publications, 'unrelated saved-watch intent does not invalidate exact selection').toBe(1);
        } finally { demand.abort(); await subscription?.dispose(); await runtime.dispose(); await fixture.dispose(); }
    });

    it('reads narrow cached health metadata without inflating lists or inspecting native state', async () => {
        const fixture = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, runtimeOptions: { pluginIds: [] } });
        const target = { serverId: 'home', machineId: 'machine' };
        const metadata: MachineMetadataFieldReadV1 = { status: 'ready', metadataVersion: 1,
            metadata: { serviceWatchesV1: { v: 1, watches: [] } } };
        const runtime = createMachineServicesRuntime({ target, readMetadata: () => metadata,
            captureMetadataPort() { throw new Error('Read-only Services cannot write metadata'); } });
        const context = { surface: 'cli' as const, authority: 'present_user' as const };
        // The receiving Action supplies the captured Account access result.
        const canReadEnvironments = async (ids: readonly string[]) => new Set(ids.filter(id => id === 'environment'));
        let inspections = 0;
        let samples = 0;
        let accountingUncertain = false;
        let facts: ProjectNativeRuntimeFacts = { configuration: {
            name: 'web', replicas: null, resources: { cpus: null, memory: null },
            restartPolicy: 'unless-stopped', healthcheck: 'absent',
            ports: [
                { target: 5432, published: '15432', bindAddress: '10.20.0.7', protocol: 'tcp' },
                { target: '8080', published: 18080, bindAddress: '127.0.0.1', protocol: 'udp' },
                { target: 5433, published: null, bindAddress: null, protocol: 'tcp' },
            ],
            mounts: [{ type: 'bind', source: '/private/data', target: '/data', readOnly: true }],
        }, observedAt: 41, freshness: 'current', accounting: { startedAtMs: 1700000000000 }, healthSince: 1700000001000 };
        try {
            const document = 'services:\n  web:\n    image: example/web\n  worker:\n    image: example/worker\n';
            const materializer = createDeploymentSourceMaterializationPort({ registry: createScmBackendRegistry([]), async admit() {
                return { environmentId: 'environment', environmentInstanceId: 'instance', deploymentId: 'deployment',
                    machineId: target.machineId, installationId: 'installation', deploymentRoot: join(fixture.happyHomeDir, 'deployments'),
                    artifactDirectory: join(fixture.happyHomeDir, 'artifacts'), definition: { kind: 'stored' as const, contentRevision: 1,
                        document, composeDigest: `sha256:${createHash('sha256').update(document).digest('hex')}`,
                        profiles: [], services: ['web', 'worker'] }, async assertCurrent() {} };
            } });
            const release = await materializer.materialize({ environmentId: 'environment', deploymentId: 'deployment' });
            await release.commit();
            for (const composeService of ['web', 'worker'] as const) await fixture.registry.projectManagedServices.superviseProject({
                kind: 'environment', ...target, environmentId: release.environmentId, environmentInstanceId: release.environmentInstanceId,
                deploymentId: release.deploymentId, release, composeService, serviceId: `${release.environmentInstanceId}/${composeService}`,
                specIdentity: composeService, isCurrent: () => true, releaseObservation: async () => {}, nativeEffects: { keys: [] },
                // Only the native lifecycle IO is substituted; materialization,
                // supervision, disclosure and result parsing remain canonical.
                processSpec: { mode: { kind: 'native', observationOnly: true, builtinLifecycle: {
                    async inspect() { inspections++; return { phase: 'running', readiness: 'not_reported', endpoint: null,
                        displayName: `happier-${composeService === 'web' ? '' : 'g-'}${'a'.repeat(64)}` }; },
                    runtimeFacts() { return facts; },
                    ...(composeService === 'web' ? {
                        nativeContainers() {
                            return [{ id: 'c1', composeProject: `happier-${'a'.repeat(64)}`, service: 'web', containerName: 'cedar-ridge-harbor' }];
                        },
                    } : {}),
                    async readAccounting() {
                        samples++;
                        if (accountingUncertain) {
                            throw Object.assign(new Error('Native accounting cleanup is unconfirmed'), { code: 'plugin_exec_termination_incomplete' });
                        }
                        facts = { ...facts, accounting: { ...facts.accounting, memoryBytes: 2097152 } };
                        return { kind: 'sample' as const, samples: [{ nativeResourceId: composeService, cpuPercent: null, memoryBytes: 2097152 }] };
                    },
                    async stop() { throw new Error('Reading Services must not stop native work'); },
                } } },
            });
            {
                const demand = new AbortController();
                let subscription: { dispose(): void | Promise<void> } | undefined;
                let publications = 0;
                await runtime.execute({ actionId: 'machines.services.list',
                    input: { ...target, preflight: { ports: [15432], nativeNames: [] } }, canReadEnvironments,
                    context: { ...context, machineServicesListResource: { observation: {
                        signal: demand.signal, invalidate() { publications++; }, retire() { demand.abort(); },
                        accept(value: { dispose(): void | Promise<void> }) { subscription = value; },
                    } } },
                });
                try {
                    const retainedFacts = facts;
                    const web = fixture.registry.projectManagedServices.listProjectServices().find(handle => handle.serviceId === 'instance/web')!;
                    const worker = fixture.registry.projectManagedServices.listProjectServices().find(handle => handle.serviceId === 'instance/worker')!;
                    facts = { ...facts, configuration: { ...facts.configuration!, ports: [] } };
                    await web.inspectCurrentOccurrence();
                    expect(publications, 'a selected service leaving the query invalidates its previous result').toBe(1);
                    await worker.inspectCurrentOccurrence();
                    expect(publications).toBe(2);
                    facts = { ...facts, healthSince: 1700000002000 };
                    await web.inspectCurrentOccurrence();
                    expect(publications, 'changes outside the exact query do not invalidate it').toBe(2);
                    facts = retainedFacts;
                    await web.inspectCurrentOccurrence();
                    expect(publications, 'a service entering the exact query invalidates it').toBe(3);
                } finally { demand.abort(); await subscription?.dispose(); }
            }
            const nativeAtRest = inspections;
            const preflight = (ports: number[], displayNames?: string[], read = canReadEnvironments) => runtime.execute({ actionId: 'machines.services.list',
                input: { ...target, preflight: { ports, nativeNames: [], ...(displayNames ? { displayNames } : {}) } },
                context, canReadEnvironments: read });
            expect(await preflight([15432])).toMatchObject({ kind: 'snapshot', services: [
                { serviceId: 'instance/web' }, { serviceId: 'instance/worker' },
            ] });
            // The test host can have unmanaged listeners on these ports. Neither
            // port is published by a managed service in this fixture.
            expect(await preflight([5432])).toMatchObject({ kind: 'snapshot', services: [], coverage: 'managed_services' });
            expect(await preflight([5433])).toMatchObject({ kind: 'snapshot', services: [], coverage: 'managed_services' });
            expect(await preflight([])).toEqual({ kind: 'snapshot', services: [], coverage: 'managed_services' });
            expect(await preflight([], ['web'])).toMatchObject({ kind: 'snapshot', services: [
                { serviceId: 'instance/web', name: 'web' },
            ] });
            expect(await preflight([], ['web'], async () => new Set())).toEqual({ kind: 'snapshot', services: [], coverage: 'managed_services' });
            expect(await preflight([], ['cedar-ridge-harbor'])).toMatchObject({ kind: 'snapshot', services: [
                { serviceId: 'instance/web', name: 'web' },
            ] });
            expect(await preflight([], ['cedar-ridge-harbor'], async () => new Set())).toEqual({ kind: 'snapshot', services: [], coverage: 'managed_services' });
            expect(samples, 'advisory preflight never acquires native accounting').toBe(0);
            expect(inspections).toBe(nativeAtRest);
            const list = async () => MachineServicesListResultV1Schema.parse(await runtime.execute({
                actionId: 'machines.services.list', input: target, context, canReadEnvironments,
            }));
            const detail = async () => MachineServicesDetailResultV1Schema.parse(await runtime.execute({
                actionId: 'machines.services.detail', input: { ...target, serviceId: 'instance/web' }, context, canReadEnvironments,
            }));
            const listed = await list();
            expect(listed).toMatchObject({ kind: 'snapshot', services: [
                { serviceId: 'instance/web', accounting: { startedAtMs: 1700000000000 }, health: { observedAtMs: 41, freshness: 'current', since: 1700000001000 } },
                { serviceId: 'instance/worker', accounting: { startedAtMs: 1700000000000 }, health: { observedAtMs: 41, freshness: 'current', since: 1700000001000 } },
            ] });
            expect(samples, 'one-shot List never samples the inventory').toBe(0);
            if (listed.kind === 'snapshot') for (const service of listed.services) {
                const composeService = service.name;
                expect(service.identity).toEqual({ kind: 'deployment', machineId: target.machineId,
                    environmentId: 'environment', environmentInstanceId: 'instance', composeService,
                    serviceId: `instance/${composeService}` });
                expect(service.native?.displayName, 'native hashes resolve through their admitted Environment service').toBe(composeService);
            }
            expect(JSON.stringify(listed)).not.toContain('/private/data');
            expect(JSON.stringify(listed)).not.toContain('runtimeFacts');
            if (listed.kind === 'snapshot') for (const service of listed.services) {
                expect(service.configuration).toEqual({ ports: facts.configuration!.ports });
            }
            expect(await detail()).toMatchObject({ kind: 'service', runtimeFacts: facts,
                accounting: { kind: 'sample', samples: [{ nativeResourceId: 'web', memoryBytes: 2097152 }] } });
            expect(samples, 'Detail samples only the selected service').toBe(1);
            accountingUncertain = true;
            await expect(detail()).rejects.toMatchObject({ code: 'plugin_exec_termination_incomplete' });
            accountingUncertain = false;
            facts = { ...facts, freshness: 'unavailable' };
            expect(await detail()).toMatchObject({ kind: 'service', runtimeFacts: facts });
            facts = { configuration: null, observedAt: null, freshness: 'unavailable' };
            expect(await detail()).toMatchObject({ kind: 'service', runtimeFacts: facts });
            const detailSamples = samples;
            for (let index = 0; index < 10; index++) await list();
            expect(samples).toBe(detailSamples);
            expect(inspections).toBe(nativeAtRest);
            // A retained Services read consumes the real Account observer, not a native-event ACL poll.
            const channel = await createRequesterCurrentnessSocketHarness();
            let cursor = 0;
            let changes: ChangeEntry[] = [];
            let feedReads = 0;
            const http = vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
                if (url.endsWith('/currentness')) return { status: 200, data: { mode: 'plain', version: 1,
                    updatedAt: 1, signingKeyFingerprint: null, contentKeyFingerprint: null } };
                if (new URL(url).pathname !== '/v2/changes') throw new Error('Unexpected Services observer HTTP read');
                feedReads++;
                return { status: 200, data: { changes, nextCursor: cursor } };
            });
            const account = acquireRequesterAccountEncryptionCurrentness({ accountId: 'services-reader', token: 'services-reader',
                serverBaseUrl: 'https://services-access.example' });
            const demand = new AbortController();
            let retired = 0;
            let held: { dispose(): void | Promise<void> } | undefined;
            const observation: NonNullable<NonNullable<ActionExecutorContext['machineServicesListResource']>['observation']> = {
                signal: demand.signal, invalidate() {},
                retire() { retired++; demand.abort(); }, accept(subscription) { held = subscription; },
            };
            try {
                await account.read();
                await channel.settleTransport();
                const samplesBeforeWatchAdmission = samples;
                const result = await runtime.execute({ actionId: 'machines.services.list', input: target,
                    context: { ...context, machineServicesListResource: { observation } }, canReadEnvironments,
                    async observeEnvironmentAccessChanges(listener) {
                        const unsubscribe = account.subscribeEnvironmentAccess(listener);
                        return { async dispose() { unsubscribe(); } };
                    } });
                expect(result).toMatchObject({ kind: 'snapshot', services: [{ environmentId: 'environment' }, { environmentId: 'environment' }] });
                expect(samples, 'watch admission projects the retained baseline without native samples').toBe(samplesBeforeWatchAdmission);
                await vi.waitFor(() => expect(feedReads).toBe(1));
                expect(retired).toBe(0);
                changes = [{ ...buildAccountIdentitiesChangeV1(), cursor: ++cursor, changedAt: cursor }];
                await channel.hintAccountChange(cursor);
                await vi.waitFor(() => expect(retired).toBe(1));
                expect(inspections).toBe(nativeAtRest);
            } finally {
                demand.abort();
                await held?.dispose();
                await account.dispose();
                await channel.close();
                http.mockRestore();
            }
        } finally { await runtime.dispose(); await fixture.dispose(); }
    });

    it('retains equal rows and siblings without native reads, then exposes one changed watch', async () => {
        const fixture = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, runtimeOptions: { pluginIds: [] } });
        const target = { serverId: 'home', machineId: 'machine' };
        const adapter = { pluginId: 'example.native', localId: 'service' };
        const watches = ['web', 'worker'].map(watchId => ({
            v: 1 as const, watchId, name: watchId, adapter, nativeResourceId: watchId,
            lifecyclePurpose: 'deployment' as const,
        }));
        let metadata: MachineMetadataFieldReadV1 = { status: 'ready', metadataVersion: 1,
            metadata: { serviceWatchesV1: { v: 1, watches } } };
        let nativeReads = 0;
        let nativeStops = 0;
        const runtime = createMachineServicesRuntime({ target, readMetadata: () => metadata,
            captureMetadataPort: () => ({ read: async () => metadata,
                compareAndSwap: async () => ({ status: 'unavailable' as const }) }) });
        const supervise = (watch: MachineServiceWatchV1) => fixture.registry.projectManagedServices.superviseMachine({
            ...target, watch, isCurrent: () => true, releaseObservation: async () => {},
            lifecycle: {
                async inspect() { nativeReads++; return { phase: 'running', readiness: 'not_reported', endpoint: null,
                    displayName: `happier-${'a'.repeat(64)}` }; },
                async stop() { nativeStops++; return { status: 'stopped' }; },
            },
        });
        try {
            const initialHandles = await Promise.all(watches.map(supervise));
            const read = async () => {
                const value = await runtime.execute({ actionId: 'machines.services.list', input: target,
                    context: { surface: 'cli', authority: 'present_user' } });
                if (!('kind' in value) || value.kind !== 'snapshot' || !('services' in value)) throw new Error('Expected retained service rows');
                return value.services;
            };
            const first = await read();
            expect(first[0]?.identity).toEqual({ kind: 'adopted', machineId: target.machineId,
                serviceId: 'web', watchId: 'web', watchRevision: first[0]?.watchRevision });
            expect(first[0]?.native?.displayName, 'non-Compose native names remain visible').toBe(`happier-${'a'.repeat(64)}`);
            const nativeAtRest = nativeReads;
            for (let index = 0; index < 10; index++) {
                const equal = await read();
                expect(equal[0]).toBe(first[0]);
                expect(equal[1]).toBe(first[1]);
            }
            expect(nativeReads).toBe(nativeAtRest);
            metadata = { status: 'ready', metadataVersion: 2, metadata: { serviceWatchesV1: { v: 1,
                watches: [watches[0]!, { ...watches[1]!, name: 'Renamed worker' }] } } };
            const changed = await read();
            expect(changed[0]).toBe(first[0]);
            expect(changed[1]).not.toBe(first[1]);
            expect(changed[1]).toMatchObject({ serviceId: 'worker', name: 'Renamed worker' });
            expect((await read())[1]).toBe(changed[1]);
            expect(nativeReads).toBe(nativeAtRest);
            expect(nativeStops).toBe(0);
            expect(initialHandles[1]!.retirementSignal.aborted).toBe(true);
            expect(initialHandles[1]!.watch.name).toBe('worker');
            // A changed watch gets a new canonical occurrence; the retained old handle stays unchanged.
            const restored = await supervise({ ...watches[1]!, name: 'Renamed worker' });
            const replacement = await supervise({ ...watches[1]!, name: 'Renamed again' });
            expect(replacement).not.toBe(restored);
            expect(restored.retirementSignal.aborted).toBe(true);
            expect(restored.watch.name).toBe('Renamed worker');
            expect(replacement.watch.name).toBe('Renamed again');
            expect(fixture.registry.projectManagedServices.listMachineServices().find(handle => handle.watch.watchId === 'web'))
                .toBe(initialHandles[0]);
            expect(nativeStops).toBe(0);
        } finally {
            await runtime.dispose();
            await fixture.dispose();
        }
        expect(nativeStops).toBe(0);
    });

    it('retains admitted keyed watches across exact reads and unrelated metadata changes', async () => {
        const target = { serverId: 'home', machineId: 'machine' };
        let admissions = 0;
        const watches: MachineServiceWatchV1[] = Array.from({ length: 384 }, (_, index) => ({
            v: 1, watchId: `watch-${index}`, get name() { admissions++; return `Worker ${index}`; },
            adapter: { pluginId: 'acme.unavailable', localId: 'native' },
            nativeResourceId: `user/worker-${index}.service`, lifecyclePurpose: 'deployment',
        }));
        const policy = { v: 1 as const, watches };
        const machine: Machine = { id: target.machineId, encryptionMode: 'plain', metadataVersion: 1,
            daemonState: null, daemonStateVersion: 0, metadata: { host: 'test', platform: 'linux', happyCliVersion: '0.3.0',
                homeDir: '/home/test', happyHomeDir: '/home/test/.happier', serviceWatchesV1: policy } };
        let contentReady = true;
        let reads = 0;
        const runtime = createMachineServicesRuntime({ target, readMetadata() {
            reads++; return readOpenedMachineMetadataSnapshot(machine, contentReady);
        },
            captureMetadataPort() { throw new Error('A detail read cannot write metadata'); } });
        const fixture = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
            runtimeOptions: { pluginIds: [] } });
        const context = { surface: 'cli' as const, authority: 'present_user' as const };
        const detail = () => runtime.execute({ actionId: 'machines.services.detail', context,
            input: { ...target, serviceId: 'watch-17' } });
        try {
            await runtime.reconcile();
            admissions = 0; reads = 0;
            expect(await detail()).toMatchObject({ kind: 'service', service: { name: 'Worker 17', state: 'unknown' } });
            expect(admissions).toBe(0);
            // Admission/currentness plus the pre/post-disclosure projection bases.
            expect(reads).toBeLessThanOrEqual(4);
            machine.metadataVersion++;
            machine.metadata = { ...machine.metadata!, displayName: 'Unrelated change' };
            expect(await detail()).toMatchObject({ kind: 'service', service: { name: 'Worker 17' } });
            expect(admissions).toBe(0);
            machine.metadataVersion++;
            machine.metadata = { ...machine.metadata!, serviceWatchesV1: {
                v: 1, watches: watches.map(watch => watch.watchId === 'watch-17' ? { ...watch, name: 'Renamed worker' } : watch),
            } };
            expect(await detail()).toMatchObject({ kind: 'service', service: { name: 'Renamed worker' } });
            contentReady = false;
            expect(await detail()).toMatchObject({ ok: false, errorCode: 'admission_unavailable',
                failureCause: { phase: 'service.metadata.read', errorCode: 'admission_unavailable' } });
            contentReady = true;
            expect(await detail()).toMatchObject({ kind: 'service', service: { name: 'Renamed worker' } });
        } finally { await runtime.dispose(); await fixture.dispose(); }
    });

    it('pushes updated machines.services.list snapshots via observation.emit with pages delivery instead of digest-only invalidations', async () => {
        const fixture = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, runtimeOptions: { pluginIds: [] } });
        const target = { serverId: 'home', machineId: 'machine' };
        const adapter = { pluginId: 'example.native', localId: 'service' };
        const watch: MachineServiceWatchV1 = {
            v: 1, watchId: 'web', name: 'Web', adapter, nativeResourceId: 'web', lifecyclePurpose: 'deployment',
        };
        let phase: 'stopped' | 'running' = 'stopped';
        const metadata: MachineMetadataFieldReadV1 = { status: 'ready', metadataVersion: 1,
            metadata: { serviceWatchesV1: { v: 1, watches: [watch] } } };
        const runtime = createMachineServicesRuntime({ target, readMetadata: () => metadata,
            captureMetadataPort: () => ({ read: async () => metadata,
                compareAndSwap: async () => ({ status: 'unavailable' as const }) }) });
        const handle = await fixture.registry.projectManagedServices.superviseMachine({
            ...target, watch, isCurrent: () => true, releaseObservation: async () => {},
            lifecycle: {
                async inspect() { return { phase, readiness: 'not_reported', endpoint: null }; },
                async stop() { return { status: 'stopped' }; },
            },
        });
        const demand = new AbortController();
        const invalidated: string[] = [];
        const emitted: Array<{ value: unknown; delivery?: string }> = [];
        let held: { dispose(): void | Promise<void> } | undefined;
        try {
            await handle.inspectCurrentOccurrence();
            const initial = await runtime.execute({
                actionId: 'machines.services.list',
                input: target,
                context: {
                    surface: 'cli',
                    authority: 'present_user',
                    machineServicesListResource: {
                        observation: {
                            signal: demand.signal,
                            invalidate(digest) { invalidated.push(digest); },
                            emit(value: unknown, delivery?: 'pages') { emitted.push({ value, delivery }); },
                            retire() { demand.abort(); },
                            accept(subscription) { held = subscription; },
                        },
                    },
                },
            });
            expect(initial).toMatchObject({ kind: 'snapshot', services: [expect.objectContaining({ serviceId: 'web', state: 'stopped' })] });
            phase = 'running';
            await handle.inspectCurrentOccurrence();
            await vi.waitFor(() => expect(emitted).toHaveLength(1));
            expect(emitted[0]).toMatchObject({
                delivery: 'pages',
                value: { kind: 'snapshot', services: [expect.objectContaining({ serviceId: 'web', state: 'running' })] },
            });
            expect(invalidated).toHaveLength(0);
        } finally {
            demand.abort();
            await held?.dispose();
            await runtime.dispose();
            await fixture.dispose();
        }
    });

    it('emits zero bogus unknown snapshots when runtime.dispose() or watch dispose() runs while a push is triggered or in flight', async () => {
        const fixture = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, runtimeOptions: { pluginIds: [] } });
        const target = { serverId: 'home', machineId: 'machine' };
        const adapter = { pluginId: 'example.native', localId: 'service' };
        const watch: MachineServiceWatchV1 = {
            v: 1, watchId: 'web', name: 'Web', adapter, nativeResourceId: 'web', lifecyclePurpose: 'deployment',
        };
        const metadata: MachineMetadataFieldReadV1 = { status: 'ready', metadataVersion: 1,
            metadata: { serviceWatchesV1: { v: 1, watches: [watch] } } };
        const runtime = createMachineServicesRuntime({ target, readMetadata: () => metadata,
            captureMetadataPort: () => ({ read: async () => metadata,
                compareAndSwap: async () => ({ status: 'unavailable' as const }) }) });
        const handle = await fixture.registry.projectManagedServices.superviseMachine({
            ...target, watch, isCurrent: () => true, releaseObservation: async () => {},
            lifecycle: {
                async inspect() { return { phase: 'running', readiness: 'not_reported', endpoint: null }; },
                async stop() { return { status: 'stopped' }; },
            },
        });
        const demand = new AbortController();
        const emitted: unknown[] = [];
        const invalidated: string[] = [];
        let held: { dispose(): void | Promise<void> } | undefined;
        try {
            await handle.inspectCurrentOccurrence();
            const initial = await runtime.execute({
                actionId: 'machines.services.list',
                input: target,
                context: {
                    surface: 'cli',
                    authority: 'present_user',
                    machineServicesListResource: {
                        observation: {
                            signal: demand.signal,
                            invalidate(digest) { invalidated.push(digest); },
                            emit(value: unknown) { emitted.push(value); },
                            retire() { demand.abort(); },
                            accept(subscription) { held = subscription; },
                        },
                    },
                },
            });
            expect(initial).toMatchObject({ kind: 'snapshot', services: [expect.objectContaining({ serviceId: 'web', state: 'running' })] });
            // runtime.dispose() retires the supervised handle without aborting the caller's demand signal;
            // drainPush must exit cleanly without emitting a bogus state:'unknown' snapshot.
            await runtime.dispose();
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(emitted).toEqual([]);
            expect(invalidated).toEqual([]);
            await held?.dispose();
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(emitted).toEqual([]);
            expect(invalidated).toEqual([]);
        } finally {
            demand.abort();
            await held?.dispose();
            await runtime.dispose();
            await fixture.dispose();
        }
    });

    it.each(['requester', 'original'] as const)('fences the admitted list baseline and later pages when %s.isCurrent() is revoked', async revokedActor => {
        const { createDaemonHostResourceRead } = await import('@/rpc/handlers/daemonHostResourceRead');
        const { requesterActionContext } = await import('@/daemon/sessionEncryption/requesterAccountActionContext');
        const { retainVerifiedExternalActionRequester } = await import('@/daemon/agentIsolation/verifiedExternalActionRequester');
        let requesterCurrent = true;
        let reads = 0;
        let originalCurrent = true;
        let capturedObservation: NonNullable<ActionExecutorContext['machineServicesListResource']>['observation'];
        const reference = {
            hostRead: 'machines.services.list' as const,
            input: { serverId: 'home', machineId: 'machine' },
        };
        const hostRead = createDaemonHostResourceRead({
            readAccountId: () => 'account',
            resolveActionExecutor: async () => ({
                execute: async (_actionId, _input, context) => {
                    reads++;
                    capturedObservation = context?.machineServicesListResource?.observation;
                    capturedObservation?.accept({ dispose() {} });
                    return { ok: true as const, result: { kind: 'snapshot' as const, services: [] } };
                },
            }),
        });
        const projection = {
            [requesterActionContext]: {
                isCurrent: async () => requesterCurrent,
                retain: () => async () => {},
                savedSecretOperationContext: undefined,
            },
        };
        const baseAuthorization = {
            v: 1 as const,
            token: 'token',
            binding: {
                serverIdentityId: 'home',
                accountId: 'account',
                authentication: { kind: 'account' as const, tokenEpoch: 0 },
                actionId: 'machines.services.list',
                requestId: 'req-1',
                target: { kind: 'machine' as const, machineId: 'machine' },
                machineId: 'machine',
                installationId: 'installation',
                custodianAccountId: 'account',
                accountEncryptionMode: 'plain' as const,
                requestEnvelopeDigest: 'sha256:0000000000000000000000000000000000000000000000000000000000000000',
            },
            requesterAccountProjection: projection,
        } as unknown as NonNullable<RpcHandlerContext['callerInputAuthorization']>;
        const authorization = retainVerifiedExternalActionRequester({
            authorization: baseAuthorization,
            isCurrent: async () => originalCurrent,
        });
        const controller = new AbortController();
        const forwarded: Array<{ digest: string; pages: unknown }> = [];
        let ended = 0;
        const watch = await hostRead.observeAdmitted(
            reference,
            'machine',
            { signal: controller.signal, callerInputAuthorization: authorization } as RpcHandlerContext,
            controller.signal,
            (digest, pages) => { forwarded.push({ digest, pages }); },
            () => { ended++; },
            true,
        );
        try {
            expect(capturedObservation?.emit).toBeDefined();
            const observe = capturedObservation!;
            const initial = await watch.readInitialContent!();
            expect(initial.digest).toBe(watch.digest);
            expect(JSON.parse(Buffer.from(initial.bytesBase64, 'base64').toString('utf8'))).toEqual({ kind: 'snapshot', services: [] });
            expect(reads).toBe(1);
            await observe.emit!({ kind: 'snapshot', services: [] }, 'pages');
            expect(forwarded).toHaveLength(1);
            expect(ended).toBe(0);
            const pending = await hostRead.observeAdmitted(reference, 'machine', {
                signal: controller.signal, callerInputAuthorization: authorization,
            } as RpcHandlerContext, controller.signal, () => {}, () => {}, true);
            try {
                if (revokedActor === 'requester') requesterCurrent = false;
                else originalCurrent = false;
                await expect(pending.readInitialContent!()).rejects.toMatchObject({ code: 'service_unavailable' });
            } finally { await pending.dispose(); }
            await observe.emit!({ kind: 'snapshot', services: [] }, 'pages');
            expect(forwarded).toHaveLength(1);
            expect(ended).toBe(1);
        } finally {
            controller.abort();
            await watch.dispose();
        }
    });
});
