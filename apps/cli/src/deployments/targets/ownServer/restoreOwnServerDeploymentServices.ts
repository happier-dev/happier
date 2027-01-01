import { join } from 'node:path';
import { DEPLOYMENT_SERVICE_NOT_RUNNING_REASON_V1 } from '@happier-dev/deployments/projection/deploymentHealthAggregate';
import { machineNativeEffectAdmission } from '@/daemon/local/services/launch/machineNativeEffectAdmission';
import { createActionExecuteFailureError, projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { EnvironmentServiceRecoveryRow } from '@/plugins/runtime/invocation/services/environmentServiceRecovery';
import { getDeploymentTargetLinkLineageV1, type DeploymentReceiptDetailV1, type DeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/contracts/v1';
import type { createManagedServicesOwner, EnvironmentProjectManagedServiceHandle } from '@/plugins/runtime/invocation/services/managedServicesOwner';
import { configuration } from '@/configuration';
import { authorizePluginExecLaunchForHost, readPluginExecProcessCustodyForHost } from '@/plugins/runtime/invocation/services/exec';
import { produceEnvironmentProjectServices } from '@/daemon/local/services/launch/projectDeclarations';
import { readRetainedNativeComposeTargetsForHost, readNativeComposeTelemetryRelayCandidates } from '@/daemon/local/services/launch/nativeComposeDiscovery';
import { resolveNativeComposeCandidateProjectName } from '@/daemon/local/services/launch/nativeComposeLifecycle';
import { readNativeComposeEngine, retainNativeDockerContainerRemoval } from '@/daemon/local/services/launch/nativeComposeEngine';
import { createOwnServerNativeRuntime } from './nativeRuntime';
import { resolveOwnServerDeploymentIdentityForHost } from './paths';
import { createOwnServerSourceCustodyReader } from './sourceProvenance';
import { observeRetainedDeploymentSourceForHost } from './exactCommitRelease';
import type { NativeDockerEngineFacts } from '@happier-dev/cli-common/machineSetup';
import type { ProjectNativeDockerPort } from '@/plugins/runtime/invocation/services/managedProcessSupervisor';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { createOwnServerTelemetryRelayForward, ownServerTelemetryRelayKey } from './localTelemetryRelay';
import { acquirePrivateServiceContainerBridge, resolvePrivateServiceContainerRelayHost, type PrivateServiceContainerBridge } from './privateServiceContainerBridge';
import { retainServiceReferenceForwardCleanup } from './serviceReferenceForwardCustody';
import { logger } from '@/ui/logger';
import { settleDeploymentCleanup } from '@/deployments/settleDeploymentCleanup';

type RestoredServiceReferences = Readonly<{ close(): Promise<void>;
    hasApplied?: Parameters<typeof retainServiceReferenceForwardCleanup>[3] }>;

export type RestoreOwnServerDeploymentServicesInput = Readonly<{
    serverId: string;
    machineId: string;
    installationId: string;
    receipt: DeploymentReceiptDetailV1;
    targetLink?: DeploymentTargetLinkHeaderV1;
    targetLinks?: readonly DeploymentTargetLinkHeaderV1[];
    owner: Pick<ReturnType<typeof createManagedServicesOwner>, 'superviseProject' | 'resolveEnvironmentService' | 'machineServiceRows'>;
    signal: AbortSignal;
    isCurrent(): boolean;
    readReceipt?(deploymentId: string): Promise<DeploymentReceiptDetailV1>;
    readTelemetryCollectorEndpoint?(): string | null;
    observeServices?(input: Readonly<{ homeServerIdentityId: string;
        handles: readonly EnvironmentProjectManagedServiceHandle[] }>): void;
    restoreServiceReferences?(input: Readonly<{ docker: ProjectNativeDockerPort; engine: NativeDockerEngineFacts;
        onFailure(failure: ActionExecuteFailure | null): void }>): Promise<RestoredServiceReferences | undefined>;
}>;

/** Restore observations and local dependencies for surviving workloads. The receipt supplies definition/source custody;
 * the same cold native read as logs supplies surviving container identities. */
export async function restoreOwnServerDeploymentServices(input: RestoreOwnServerDeploymentServicesInput): Promise<readonly EnvironmentServiceRecoveryRow[]> {
    const { receipt } = input;
    const basis = receipt.content.ownServer?.approvedInputBasis;
    if (!basis) throw createActionExecuteFailureError({ ok: false, errorCode: 'deployment_source_unavailable', error: 'Retained runtime definition is unavailable' });
    const inBasisMembers = basis.members.some(value => value.machineId === input.machineId
        && value.installationId === input.installationId);
    const inAdmittedTargetLink = !inBasisMembers && input.targetLink !== undefined
        && input.targetLink.environmentId === receipt.deployment.environmentId
        && input.targetLink.targetKind === 'ownServer'
        && input.targetLink.members.some(member => member.machineId === input.machineId
            && member.installationId === input.installationId && member.state === 'active')
        && getDeploymentTargetLinkLineageV1(input.targetLink, input.targetLinks ?? []).has(receipt.deployment.targetLinkId);
    const projection = basis.runtimeProjections?.find(value => value.machineId === input.machineId
        && value.installationId === input.installationId)
        ?? (inAdmittedTargetLink || !basis.runtimeProjections ? basis : undefined);
    if (!projection || (!inBasisMembers && !inAdmittedTargetLink)) {
        throw createActionExecuteFailureError({ ok: false, errorCode: 'deployment_source_unavailable', error: 'Retained runtime definition is unavailable' });
    }
    const identity = await resolveOwnServerDeploymentIdentityForHost({ happierHomeDir: configuration.happyHomeDir,
        serverId: input.serverId, environmentId: receipt.deployment.environmentId });
    const serviceIdentity = (composeService: string) => ({ kind: 'deployment' as const, machineId: input.machineId,
        environmentId: identity.environmentId, environmentInstanceId: identity.environmentInstanceId, composeService,
        serviceId: `${identity.environmentInstanceId}/${composeService}` });
    const existingHandles = projection.services.map(service => input.owner.resolveEnvironmentService(identity.homeServerIdentityId,
        serviceIdentity(service)));
    // A partial recovery can be requested again while the healthy services still own their relays.
    const pendingServices = new Set(projection.services.filter((_, index) => existingHandles[index]?.deploymentId !== receipt.deployment.id));
    if (!pendingServices.size) return [];
    const assertCurrent = async () => {
        input.signal.throwIfAborted();
        if (!input.isCurrent()) throw createActionExecuteFailureError({ ok: false, errorCode: 'service_unavailable', error: 'Service observation is unavailable' });
    };
    await assertCurrent();
    const custody = createOwnServerSourceCustodyReader({ ...identity, machineId: input.machineId,
        installationId: input.installationId, assertCurrent,
        observeScaleRestoration: { deploymentId: receipt.deployment.id, manifestFingerprint: projection.manifestFingerprint },
        history: (async function* () { yield receipt; })(),
        ...(input.readReceipt ? { readIncumbentReceipt: fact => input.readReceipt!(fact.restorationForDeploymentId ?? fact.sourceDeploymentId) } : {}) });
    const runtime = createOwnServerNativeRuntime({ cwd: configuration.happyHomeDir, signal: input.signal,
        isCurrent: input.isCurrent });
    let launch: Awaited<ReturnType<typeof authorizePluginExecLaunchForHost>> | undefined;
    let serviceReferences: RestoredServiceReferences | undefined;
    const telemetryRelays = new Map<string, Promise<PrivateServiceContainerBridge>>();
    const relayObservations: Array<Readonly<{ dispose(): void }>> = [];
    let forwardCleanup: ReturnType<typeof retainServiceReferenceForwardCleanup> | undefined;
    let closingReferences: Promise<void> | undefined;
    const closeReferences = (): Promise<void> => closingReferences ??= (async () => {
        try {
            for (const observation of relayObservations) {
                await settleDeploymentCleanup('telemetry_relay_observation', () => observation.dispose(), 'deployment.service_restoration.cleanup');
            }
            await settleDeploymentCleanup('service_references', serviceReferences ? () => serviceReferences!.close() : undefined, 'deployment.service_restoration.cleanup');
            for (const pending of telemetryRelays.values()) {
                await settleDeploymentCleanup('telemetry_relay', async () => {
                    const relay = await pending.catch(() => undefined);
                    await relay?.close();
                }, 'deployment.service_restoration.cleanup');
            }
        } finally { forwardCleanup?.forget(); }
    })();
    const consumers: Awaited<ReturnType<typeof produceEnvironmentProjectServices>>[number][] = [];
    const recoveryRows: EnvironmentServiceRecoveryRow[] = [];
    const unavailable = (services: readonly string[], error: unknown) => {
        input.signal.throwIfAborted();
        const failureCause = projectActionFailureCauseV1(error, 'service.restoration');
        for (const composeService of services) {
            const service = serviceIdentity(composeService);
            recoveryRows.push({ identity: service, serviceId: service.serviceId, name: composeService,
                authority: 'project', lifecyclePurpose: 'deployment', environmentId: identity.environmentId,
                generation: null, state: 'unknown', unavailableReason: 'unavailable', failureCause,
                deployment: { deploymentId: receipt.deployment.id, installationId: input.installationId, service },
                health: { status: 'unknown', observedAtMs: null, freshness: 'unavailable',
                    ...(failureCause.errorCode ? { reason: failureCause.errorCode } : {}) },
                capabilities: { exec: false, start: false, stop: false, restart: false, logs: false, accounting: false } });
        }
    };
    let referenceFailure: ActionExecuteFailure | undefined;
    let references = 1;
    const release = async () => {
        if (--references !== 0) return;
        await settleDeploymentCleanup('close_service_references', () => closeReferences(), 'deployment.service_restoration.cleanup');
        await settleDeploymentCleanup('launch_lease', launch ? () => launch!.release() : undefined, 'deployment.service_restoration.cleanup');
        await settleDeploymentCleanup('settle_native', () => runtime.settleNative(), 'deployment.service_restoration.cleanup');
        await settleDeploymentCleanup('stop_exec_processes', () => readPluginExecProcessCustodyForHost(runtime.exec).requestStop(), 'deployment.service_restoration.cleanup');
    };
    try {
        const tool = await runtime.exec.systemTools.resolve({ toolId: 'docker', purpose: 'deployment-native-compose',
            cwd: configuration.happyHomeDir, signal: input.signal });
        launch = await authorizePluginExecLaunchForHost(runtime.exec, { executable: tool.executable, args: [],
            cwd: configuration.happyHomeDir }, { agentIsolation: null, signal: input.signal });
        const tuple = launch;
        const run = (args: readonly string[]) => runtime.nativeIo.run({ command: tuple.command,
            args: [...tuple.args, ...args], cwd: tuple.cwd!, env: tuple.env, signal: input.signal });
        const engine = await readNativeComposeEngine({ io: runtime.nativeIo, command: tuple.command, prefix: tuple.args,
            cwd: tuple.cwd!, env: tuple.env, signal: input.signal });
        const forward = input.readTelemetryCollectorEndpoint ? createOwnServerTelemetryRelayForward(input.readTelemetryCollectorEndpoint) : undefined;
        const uid = process.getuid?.();
        const docker: ProjectNativeDockerPort = { engineId: engine.id,
            removeOwnedContainer: retainNativeDockerContainerRemoval({ command: tuple.command, prefix: tuple.args,
                cwd: tuple.cwd!, env: tuple.env }),
            async run(args, signal) {
                const result = await runtime.nativeIo.run({ command: tuple.command, args: [...tuple.args, ...args],
                    cwd: tuple.cwd!, env: tuple.env, signal: signal ?? input.signal });
                return { ...result, exitCode: result.exitCode ?? -1 };
            },
        };
        const restoreTelemetryRelays = async (
            candidates: Awaited<ReturnType<typeof readNativeComposeTelemetryRelayCandidates>>, deploymentId: string,
        ) => {
            if (uid === undefined || closingReferences) return;
            const standaloneKey = ownServerTelemetryRelayKey(identity.environmentInstanceId, deploymentId);
            const domainKey = ownServerTelemetryRelayKey(identity.environmentInstanceId, deploymentId, 'domain');
            for (const { host, networkIds } of candidates) {
                let pending = telemetryRelays.get(host);
                if (!pending) {
                    const domainNetwork = networkIds.find(networkId => host === resolvePrivateServiceContainerRelayHost({
                        uid, engineId: engine.id, networkId, key: domainKey,
                    }));
                    const standaloneNetwork = forward && !domainNetwork ? networkIds.find(networkId => host === resolvePrivateServiceContainerRelayHost({
                        uid, engineId: engine.id, networkId, key: standaloneKey,
                    })) : undefined;
                    const bridge = { docker, engine, signal: input.signal };
                    const acquisition = domainNetwork ? acquirePrivateServiceContainerBridge({ ...bridge, networkId: domainNetwork,
                        route: { key: domainKey }, restoreHttpOrigin: true })
                        : forward && standaloneNetwork ? acquirePrivateServiceContainerBridge({ ...bridge, networkId: standaloneNetwork,
                            route: { key: standaloneKey }, forward }) : undefined;
                    if (!acquisition) continue;
                    pending = acquisition
                        .catch(error => {
                            telemetryRelays.delete(host);
                            throw error;
                        });
                    telemetryRelays.set(host, pending);
                }
                await pending;
            }
        };
        const hasActiveEffect = () => machineNativeEffectAdmission.hasActiveComposeProjectEffect(engine.id, projection.physicalProjectName);
        const effectWasActive = hasActiveEffect();
        const inventory = await readRetainedNativeComposeTargetsForHost({ ...identity, projectName: projection.physicalProjectName,
            candidateForDeploymentId: receipt.deployment.id, composeServices: projection.services, run,
            observeTelemetryRelay: uid !== undefined });
        if (!inventory) throw createActionExecuteFailureError({ ok: false, errorCode: 'service_unavailable', error: 'Native service inventory is unavailable' });
        const { presentServices, targets } = inventory;
        const missing = [...pendingServices].filter(service => !presentServices.has(service));
        if (missing.length) {
            await assertCurrent();
            // Deployment and restore already hold the project's native effect admission.
            // A gap while it owns the project is not proof of an outage.
            const transitioning = effectWasActive || hasActiveEffect();
            const observedAtMs = Date.now();
            for (const composeService of missing) {
                const service = serviceIdentity(composeService);
                recoveryRows.push({ identity: service, serviceId: service.serviceId, name: composeService,
                    authority: 'project', lifecyclePurpose: 'deployment', environmentId: identity.environmentId,
                    generation: null, state: transitioning ? 'unknown' : 'unhealthy',
                    deployment: { deploymentId: receipt.deployment.id, installationId: input.installationId, service },
                    health: transitioning ? { status: 'unknown', observedAtMs: null, freshness: 'unavailable' }
                        : { status: 'down', observedAtMs, freshness: 'current', reason: DEPLOYMENT_SERVICE_NOT_RUNNING_REASON_V1 },
                    ...(transitioning ? {} : { runningCopies: 0 }),
                    capabilities: { exec: false, start: false, stop: false, restart: false, logs: false, accounting: false } });
            }
        }
        // Only a proved native generation can become an executable handle.
        const projectName = targets.find(Boolean)?.project;
        if (!projectName) return recoveryRows;
        serviceReferences = await input.restoreServiceReferences?.({ engine,
            onFailure(failure) { referenceFailure = failure ?? undefined; for (const consumer of consumers) consumer.reportDependencyFailure?.(failure); },
            docker });
        const admissionProjectName = projectName === resolveNativeComposeCandidateProjectName(projection.physicalProjectName, receipt.deployment.id)
            ? projection.physicalProjectName : projectName;
        const keys = [{ kind: 'composeProject', dockerEndpoint: engine.id, projectName: admissionProjectName }] as const;
        const restoreTargetRelays = async (target: NonNullable<typeof targets[number]>,
            candidates: Awaited<ReturnType<typeof readNativeComposeTelemetryRelayCandidates>>) => {
            for (const source of target.sources) {
                await restoreTelemetryRelays(candidates.filter(candidate => source.containerIds.includes(candidate.containerId)), source.deploymentId);
            }
        };
        // Prove all sources of the service before registering its replica roster.
        const servicesBySources = new Map<string, { paths: string[]; services: string[] }>();
        for (const [index, service] of projection.services.entries()) {
            const target = targets[index];
            if (!target || !pendingServices.has(service)) continue;
            const paths = target.sources.map(source => source.sourcePath).sort();
            const key = JSON.stringify(paths);
            const group = servicesBySources.get(key) ?? { paths, services: [] };
            group.services.push(service);
            servicesBySources.set(key, group);
        }
        for (const { paths, services } of servicesBySources.values()) {
            try {
                const proveSource = async (path: string) => {
                    const source = await custody(path);
                    if (!source) throw createActionExecuteFailureError({ ok: false, errorCode: 'deployment_source_unavailable', error: 'Retained source is unavailable' });
                    return source;
                };
                const proveSources = async () => {
                    const [firstPath, ...remainingPaths] = paths;
                    const firstSource = await proveSource(firstPath!);
                    for (const path of remainingPaths) await proveSource(path);
                    return firstSource;
                };
                const source = await proveSources();
                for (const service of services) {
                    const target = targets[projection.services.indexOf(service)]!;
                    await restoreTargetRelays(target, target.telemetryRelayCandidates ?? []);
                }
                const releaseSource = observeRetainedDeploymentSourceForHost({ environmentId: identity.environmentId,
                    environmentInstanceId: identity.environmentInstanceId, deploymentId: receipt.deployment.id,
                    machineId: input.machineId, installationId: input.installationId, rootPath: source.rootPath,
                    manifestFingerprint: projection.manifestFingerprint, manifest: source.manifest, async assertCurrent() { await proveSources(); } });
                const composeArgs = ['compose', '--project-name', projectName];
                const handles = await produceEnvironmentProjectServices({ owner: input.owner, serverId: identity.homeServerIdentityId,
                    appliedServiceExports: basis.ownServer?.serviceExports,
                    release: releaseSource, specIdentity: receipt.deployment.id, signal: input.signal, isCurrent: input.isCurrent,
                    recovery: true,
                    copyFacts: { environmentRoot: join(identity.deploymentRoot, identity.environmentInstanceId), receipt: receipt.deployment.id },
                    nativeEffects: { keys, settleNative: runtime.settleNative },
                    io: runtime.nativeIo, project: { composeArgs,
                        services,
                        nativeIdsForService: service => targets[projection.services.indexOf(service)]?.containerIds ?? [],
                        // Retain structural facts from the exact cold native read,
                        // without reconstructing the secret-bearing activation render.
                        nativeFactsForService(service) {
                            const configuration = targets[projection.services.indexOf(service)]?.configuration;
                            return configuration ? { configuration, containerImages: [] } : undefined;
                        },
                        authorizeServiceObserver() {
                            references += 1;
                            let released = false;
                            return { ...tuple, args: [...tuple.args, ...composeArgs], async release() {
                                if (released) return;
                                released = true;
                                await release();
                            } };
                        } } });
                consumers.push(...handles);
                for (const handle of handles) {
                    const target = targets[projection.services.indexOf(handle.composeService)];
                    const candidates = target?.telemetryRelayCandidates;
                    if (!target || !candidates?.some(candidate => !telemetryRelays.has(candidate.host))) continue;
                    let startedAtMs: number | null | undefined;
                    // Stopped exporters retain their relay origin, but may have no network attachment until Docker starts them.
                    const observation = handle.observe(snapshot => {
                        if (snapshot.nativePhase !== 'running') {
                            startedAtMs = undefined;
                            return;
                        }
                        if (startedAtMs === snapshot.startedAtMs || handle.retirementSignal.aborted
                            || closingReferences || candidates.every(candidate => telemetryRelays.has(candidate.host))) return;
                        startedAtMs = snapshot.startedAtMs;
                        void readNativeComposeTelemetryRelayCandidates(target.containerIds, run).then(async current => {
                            if (!handle.retirementSignal.aborted) await restoreTargetRelays(target, current);
                        }).catch(error => {
                            if (!handle.retirementSignal.aborted && !closingReferences) {
                                logger.warnLocalFile('[Deployment] Telemetry relay restoration failed',
                                    projectActionFailureCauseV1(error, 'deployment.telemetry_relay.restore', { allowUnknownErrorCode: false }));
                            }
                        });
                    });
                    relayObservations.push(observation);
                }
                if (referenceFailure) for (const handle of handles) handle.reportDependencyFailure?.(referenceFailure);
            } catch (error) { unavailable(services, error); }
        }
        if ((serviceReferences || telemetryRelays.size || relayObservations.length) && consumers.length) {
            forwardCleanup = retainServiceReferenceForwardCleanup(consumers.map(consumer => consumer.retirementSignal), keys, closeReferences,
                serviceReferences?.hasApplied);
        }
    } catch (error) {
        unavailable([...pendingServices].filter(service => !consumers.some(handle => handle.composeService === service)
            && !recoveryRows.some(row => row.identity?.kind === 'deployment' && row.identity.composeService === service)), error);
    } finally { await release(); }
    const restored = consumers.filter(handle => !existingHandles.includes(handle));
    if (restored.length) input.observeServices?.({ homeServerIdentityId: identity.homeServerIdentityId, handles: restored });
    return recoveryRows;
}
