import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { isDeepStrictEqual } from 'node:util';
import { resolve } from 'node:path';
import type { ActionExecutorContext, ActionExecutorDeps } from '@happier-dev/protocol';
import type { DeploymentEnvironmentDetailV1, DeploymentReceiptHeaderV1, DeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/contracts/v1';
import { DeploymentActionInputSchemasV1, DeploymentActionOutputSchemasV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import type { DeploymentDriftReadInputV1, DeploymentHealthReadInputV1, DeploymentLogsReadInputV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { readInstallationIdentityIfExistsSync } from '@/daemon/identity/store';
import { tryAcquireAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';
import { configuration } from '@/configuration';
import { resolveOwnServerDeploymentIdentityForHost } from './paths';
import { readOwnServerDeploymentStageLogs } from './stageLog';
import { isDeploymentSourceUnchangedManifestInput } from './exactCommitRelease';
import type { OwnServerDeploymentTargetHostInput } from './ownServerDeploymentTarget';
import { withMachineServiceLogTarget } from '@/daemon/local/services/launch/machineServiceTarget';
import { resolveNativeComposeCandidateProjectName } from '@/daemon/local/services/launch/nativeComposeLifecycle';
import { projectDeploymentFailure as failure } from '@/deployments/deploymentFailure';
import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';
import { decodeBase64 } from '@/api/encryption';
import { DEPLOYMENT_DRIFT_READ_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { compareDeploymentReferenceAddressesForHost } from './deploymentReferenceComparison';
import { observePrivateServiceReferenceAddressesForHost, type PrivateServiceReferenceHostInput } from './privateServiceReference';
import { hasAppliedServiceReferenceForward } from './serviceReferenceForwardCustody';

type ReadInput = DeploymentHealthReadInputV1 | DeploymentDriftReadInputV1 | DeploymentLogsReadInputV1;
const isRuntimeLogsInput = (input: ReadInput): input is Extract<DeploymentLogsReadInputV1, { kind: 'runtime' }> =>
    'kind' in input && input.kind === 'runtime';
type Field = 'environmentRevision' | 'activeDeployment' | 'targetInstallation' | 'serviceIdentity'
    | 'composeDigest' | 'configDigest' | 'materializationReceipt' | 'ownerLabels';
const refuse = (code: string): never => { throw createActionExecuteFailureError({ ok: false, errorCode: code, error: code }); };

/** Receipt-authorized reads; runtime logs can use read-only native discovery after memory loss. */
export function createOwnServerDeploymentReads(host: Pick<OwnServerDeploymentTargetHostInput,
    'serverId' | 'machineId' | 'readReceipt'> & Readonly<{
        readRetentionHeaders: NonNullable<OwnServerDeploymentTargetHostInput['readRetentionHeaders']>;
        openReceipt?(deployment: DeploymentReceiptHeaderV1, context: ActionExecutorContext):
            ReturnType<OwnServerDeploymentTargetHostInput['readReceipt']>;
        readEnvironmentMetadata(request: Parameters<OwnServerDeploymentTargetHostInput['readEnvironment']>[0]): Promise<Readonly<{
            environment: DeploymentEnvironmentDetailV1['environment'];
            targetLinks: ReadonlyArray<DeploymentEnvironmentDetailV1['targetLinks'][number]['targetLink']>;
        }>>;
        referenceReads?: Readonly<{
            host: PrivateServiceReferenceHostInput['host'];
            readEnvironment(request: Parameters<OwnServerDeploymentTargetHostInput['readEnvironment']>[0],
                admitted?: Readonly<{ environment: DeploymentEnvironmentDetailV1['environment']; link: DeploymentTargetLinkHeaderV1 }>):
                Promise<PrivateServiceReferenceHostInput['environment']>;
        }>;
        assertCurrent(context: ActionExecutorContext): Promise<void>;
        ensureServiceObservations?: import('@/plugins/runtime/invocation/services/environmentServiceRecovery').EnsureEnvironmentServices;
    }>): NonNullable<ActionExecutorDeps['deploymentAction']> {
    return async (actionId, rawInput, context) => {
        if (actionId !== 'deployments.health.read' && actionId !== 'deployments.drift.read' && actionId !== 'deployments.logs.read') return failure('unsupported_action');
        let lease: ReturnType<typeof tryAcquireAuthoritativePluginRuntimeRegistryLease> = null;
        try {
            const parsed: ReadInput = DeploymentActionInputSchemasV1[actionId].parse(rawInput);
            if (!parsed.targetLinkId || !parsed.machineId || !parsed.installationId) return failure('target_mismatch');
            const input = { ...parsed, targetLinkId: parsed.targetLinkId, machineId: parsed.machineId, installationId: parsed.installationId };
            await host.assertCurrent(context);
            const installation = readInstallationIdentityIfExistsSync();
            if (input.serverId !== host.serverId || input.machineId !== host.machineId
                || installation?.installationId !== input.installationId) return failure('target_mismatch');
            if (actionId === 'deployments.logs.read' && isRuntimeLogsInput(input)) {
                if (input.follow) return failure('unsupported_action');
                if (!input.service) return failure('invalid_parameters');
                // Log access needs the receipt's public placement, not its private
                // content or a new secret acquisition from Home.
                const headers = await host.readRetentionHeaders({ environmentId: input.environmentId,
                    deploymentId: input.deploymentId, targetLinkId: input.targetLinkId, context });
                const { environment, deployment, link } = headers;
                if (environment.id !== input.environmentId || !environment.capabilities.read) return failure('action_forbidden');
                const nativeIdentity = await resolveOwnServerDeploymentIdentityForHost({ happierHomeDir: configuration.happyHomeDir,
                    serverId: host.serverId, environmentId: environment.id });
                if (link.id !== input.targetLinkId || link.targetKind !== 'ownServer'
                    || deployment.id !== input.deploymentId || deployment.environmentId !== environment.id
                    || deployment.targetLinkId !== link.id
                    || !link.members.some(member => member.machineId === input.machineId && member.installationId === input.installationId)
                    || input.service.environmentInstanceId !== nativeIdentity.environmentInstanceId) return failure('target_mismatch');
                const result = await withMachineServiceLogTarget({ request: { serverId: input.serverId, machineId: input.machineId,
                    serviceId: input.service.serviceId }, serverId: host.serverId, machineId: host.machineId,
                    deploymentId: deployment.id,
                    approvalScope: { kind: 'environment', environmentId: environment.id },
                    ...(context.signal ? { signal: context.signal } : {}), assertCurrent: async () => {
                        context.signal?.throwIfAborted();
                        if (readInstallationIdentityIfExistsSync()?.installationId !== input.installationId) refuse('target_mismatch');
                    } }, async handle => {
                    if (handle.kind !== 'environment' || handle.environmentId !== environment.id
                        || handle.deploymentId !== input.deploymentId) return failure('service_unavailable');
                    const { canReadIncompleteSecretMaskingForHost } = await import('@/plugins/runtime/invocation/services/managedServiceNativeLogs');
                    const logs = handle.readLogs ? await handle.readLogs({ ...(input.cursor ? { cursor: input.cursor } : {}),
                        ...(context.signal ? { signal: context.signal } : {}),
                        ...(canReadIncompleteSecretMaskingForHost(context) ? { allowIncompleteSecretMasking: true as const } : {}) })
                        : { kind: 'unavailable' as const, reason: 'unsupported' as const };
                    return DeploymentActionOutputSchemasV1[actionId].parse({ ok: true, environmentId: input.environmentId,
                        deploymentId: input.deploymentId, targetLinkId: input.targetLinkId, machineId: input.machineId,
                        installationId: input.installationId, service: input.service, kind: 'runtime', logs });
                });
                if (deployment.state === 'failed' && 'errorCode' in result && result.errorCode === 'service_unavailable') {
                    // The failed candidate may have been removed by restoration.
                    // Its protected activation range retains masked runtime output
                    // and terminal stderr without borrowing the predecessor's logs.
                    const receipt = host.openReceipt
                        ? await host.openReceipt(deployment, context)
                        : await host.readReceipt({ environmentId: input.environmentId,
                            deploymentId: input.deploymentId, context });
                    const logs = await readOwnServerDeploymentStageLogs({ deploymentRoot: nativeIdentity.deploymentRoot,
                        serverId: nativeIdentity.homeServerIdentityId, machineId: host.machineId,
                        installationId: input.installationId }, receipt, { ref: 'activate', tail: true,
                        ...(input.cursor ? { cursor: input.cursor } : {}), ...(context.signal ? { signal: context.signal } : {}) });
                    return DeploymentActionOutputSchemasV1[actionId].parse({ ok: true, environmentId: input.environmentId,
                        deploymentId: input.deploymentId, targetLinkId: input.targetLinkId, machineId: input.machineId,
                        installationId: input.installationId, service: input.service, kind: 'runtime', logs });
                }
                // An earlier version keeps no containers. Name the one that runs instead of blaming the service.
                if ('errorCode' in result && result.errorCode === 'service_unavailable' && deployment.state === 'succeeded'
                    && link.activeDeploymentId && link.activeDeploymentId !== deployment.id) {
                    const remedy = `This version isn't running any more, so it has no runtime logs. Deployment ${link.activeDeploymentId} runs now.`;
                    return { ...result, error: remedy, details: { requiredFact: 'deploymentActionResult', remedy } };
                }
                return result;
            }
            // Health reads project only the receipt header and live native service
            // facts, so they do not need to open or decrypt the receipt artifact body.
            // Build logs and drift reads share the same concurrent header fetch and
            // open the receipt artifact directly without a second receipts.get.
            const headers = await host.readRetentionHeaders({ environmentId: input.environmentId,
                deploymentId: input.deploymentId, targetLinkId: input.targetLinkId, context });
            if (headers.environment.id !== input.environmentId || !headers.environment.capabilities.read) return failure('action_forbidden');
            if (headers.link.id !== input.targetLinkId) return failure('target_mismatch');
            if (headers.link.targetKind !== 'ownServer') return failure('unsupported_action');
            const environmentHeader = headers.environment;
            const link = headers.link;
            const deploymentHeader = headers.deployment;
            if (deploymentHeader.id !== input.deploymentId
                || deploymentHeader.environmentId !== input.environmentId || deploymentHeader.targetLinkId !== link.id) return failure('target_mismatch');
            const receipt = actionId === 'deployments.health.read'
                ? undefined
                : host.openReceipt
                    ? await host.openReceipt(deploymentHeader, context)
                    : await host.readReceipt({ environmentId: input.environmentId, deploymentId: input.deploymentId, context });
            // This finite page spends the Home admission above. The next page
            // admits again; completion retains only local cancellation/custody.
            const assertReadCurrent = () => {
                context.signal?.throwIfAborted();
                if (readInstallationIdentityIfExistsSync()?.installationId !== input.installationId) refuse('target_mismatch');
            };
            const placement = { environmentId: input.environmentId, deploymentId: input.deploymentId, targetLinkId: input.targetLinkId,
                machineId: input.machineId, installationId: input.installationId };
            if (actionId === DEPLOYMENT_DRIFT_READ_ACTION_ID_V1 && 'projection' in input) {
                const reads = host.referenceReads;
                if (!reads || !receipt) return failure('unsupported_action');
                if (link.activeDeploymentId !== input.deploymentId || !link.members.some(member => member.state === 'active'
                    && member.machineId === input.machineId && member.installationId === input.installationId)) return failure('target_mismatch');
                const running = (receipt.content.ownServer?.referenceAddresses ?? []).filter(reference =>
                    reference.machineId === placement.machineId && reference.installationId === placement.installationId);
                const signal = context.signal ?? new AbortController().signal;
                const observations = running.length ? await (async () => {
                    if (running.some(reference => reference.source.environmentId !== input.environmentId
                        || reference.route?.kind === 'iroh' || reference.route?.kind === 'local')) {
                        lease = tryAcquireAuthoritativePluginRuntimeRegistryLease();
                    }
                    const identity = await resolveOwnServerDeploymentIdentityForHost({ happierHomeDir: configuration.happyHomeDir,
                        serverId: host.serverId, environmentId: input.environmentId });
                    const owner = lease?.registry.projectManagedServices;
                    const consumers = running.some(({ route }) => route?.kind === 'iroh' || route?.kind === 'local')
                        ? (receipt.content.ownServer?.approvedInputBasis?.services ?? []).flatMap(composeService => {
                            const handle = owner?.resolveEnvironmentService(identity.homeServerIdentityId, {
                                kind: 'deployment', machineId: placement.machineId, environmentId: placement.environmentId,
                                environmentInstanceId: identity.environmentInstanceId, composeService,
                                serviceId: `${identity.environmentInstanceId}/${composeService}`,
                            });
                            return handle?.deploymentId === placement.deploymentId && handle.isCurrent() ? [handle] : [];
                        }) : [];
                    const environment = await reads.readEnvironment({ environmentId: input.environmentId, context }, headers);
                    return observePrivateServiceReferenceAddressesForHost({
                        environment, context, host: reads.host, actionId, signal, owner, readEnvironment: reads.readEnvironment,
                        homeServerIdentityId: identity.homeServerIdentityId, installationId: placement.installationId,
                        privateKey: decodeBase64(installation.privateKey, 'base64url'),
                    }, running, consumers.length ? admission => consumers.some(handle =>
                        hasAppliedServiceReferenceForward(handle.retirementSignal, admission)) : undefined);
                })() : [];
                assertReadCurrent();
                return DeploymentActionOutputSchemasV1[actionId].parse({ ok: true, ...placement,
                    projection: input.projection, revision: environmentHeader.revision,
                    referenceFacts: compareDeploymentReferenceAddressesForHost(running, observations)
                        .map(({ name, phase, status }) => ({ name, phase, status })) });
            }
            if (!('service' in input)) {
                if (actionId !== 'deployments.logs.read' || !('kind' in input) || input.kind !== 'build' || !receipt) return failure('invalid_parameters');
                const nativeIdentity = await resolveOwnServerDeploymentIdentityForHost({ happierHomeDir: configuration.happyHomeDir,
                    serverId: host.serverId, environmentId: input.environmentId });
                const logs = await readOwnServerDeploymentStageLogs({ deploymentRoot: nativeIdentity.deploymentRoot,
                    serverId: nativeIdentity.homeServerIdentityId, machineId: host.machineId, installationId: input.installationId }, receipt,
                    { ...(input.cursor ? { cursor: input.cursor } : {}), ...(input.ref ? { ref: input.ref } : {}),
                        ...(input.tail ? { tail: input.tail } : {}), ...(context.signal ? { signal: context.signal } : {}),
                        ...(context.machineServiceLogsResource?.sourceRevision ? { expectedSourceRevision: context.machineServiceLogsResource.sourceRevision } : {}),
                        ...(context.machineServiceLogsResource?.observation ? { observation: context.machineServiceLogsResource.observation } : {}) });
                context.signal?.throwIfAborted();
                return DeploymentActionOutputSchemasV1[actionId].parse({ ok: true, ...placement, kind: 'build', logs });
            }
            const service = input.service;
            if (!service) return failure('invalid_parameters');
            if (!link.members.some(member => member.machineId === input.machineId && member.installationId === input.installationId)) return failure('target_mismatch');
            await host.ensureServiceObservations?.({ environmentId: input.environmentId, serviceId: service.serviceId });
            lease = tryAcquireAuthoritativePluginRuntimeRegistryLease();
            const identity = await resolveOwnServerDeploymentIdentityForHost({ happierHomeDir: configuration.happyHomeDir,
                serverId: host.serverId, environmentId: input.environmentId });
            const handle = lease?.registry.projectManagedServices.resolveEnvironmentService(identity.homeServerIdentityId, service);
            if (!handle) return failure('service_unavailable');
            const assertDisclosureCurrent = async () => {
                assertReadCurrent();
                if (!handle.isCurrent() || handle.retirementSignal.aborted) refuse('service_unavailable');
                await handle.release.assertCurrent();
                context.signal?.throwIfAborted();
            };
            await assertDisclosureCurrent();
            const target = { ...placement, service };
            const facts = handle.readNativeRuntimeFacts?.();
            const freshness = facts?.freshness === 'current' ? 'current' as const : 'unavailable' as const;
            const observedAtMs = facts?.observedAt ?? null;
            if (actionId === 'deployments.health.read') {
                const current = freshness === 'current' && handle.deploymentId === input.deploymentId;
                const dependencyFailure = current ? handle.readDependencyFailure?.() : undefined;
                if (dependencyFailure) return dependencyFailure;
                const snapshot = handle.snapshot();
                const native = { phase: snapshot.nativePhase ?? 'unknown', readiness: snapshot.readiness ?? 'not_reported' };
                const health = !current ? 'unknown'
                    : native.phase === 'stopped' || native.readiness === 'not_ready' ? 'unhealthy'
                        : native.phase === 'unknown' ? 'unknown'
                            : native.readiness === 'ready' ? 'healthy' : 'running_unverified';
                return DeploymentActionOutputSchemasV1[actionId].parse({ ok: true, ...target,
                    freshness: current ? 'current' : 'unavailable', observedAtMs: current ? observedAtMs : null,
                    native: current ? native : null, health,
                    evidence: [{ source: 'receipt', observedAtMs: null, revision: String(deploymentHeader.revision) },
                        ...(current ? [{ source: 'native', observedAtMs }] : [])] });
            }
            if (!('expectedRevision' in input) || !receipt) return failure('invalid_parameters');
            const differingFields: Field[] = [];
            const missingFields: Field[] = [];
            if (environmentHeader.revision !== input.expectedRevision) differingFields.push('environmentRevision');
            if (handle.deploymentId !== input.deploymentId || link.activeDeploymentId !== input.deploymentId) differingFields.push('activeDeployment');
            const basis = receipt.content.ownServer?.approvedInputBasis;
            if (!basis) missingFields.push('composeDigest', 'materializationReceipt', 'ownerLabels');
            else {
                if (!isDeepStrictEqual(basis.sourceIntent, receipt.content.sourceIntent)) differingFields.push('composeDigest');
                const generatedCompose = basis.sourceIntent.kind === 'repository' && basis.sourceIntent.railpack !== undefined;
                if (!basis.configInputDigests.length) missingFields.push('composeDigest');
                else if (!generatedCompose) {
                    const unchanged = await Promise.all(basis.configInputDigests.map(file =>
                        isDeploymentSourceUnchangedManifestInput(handle.release, resolve(handle.release.rootPath, file.path))));
                    if (unchanged.some(value => !value) && !differingFields.includes('composeDigest')) differingFields.push('composeDigest');
                }
                if (handle.release.manifestFingerprint !== basis.manifestFingerprint
                    || handle.release.environmentId !== input.environmentId || handle.release.deploymentId !== input.deploymentId) differingFields.push('materializationReceipt');
            }
            const containers = freshness === 'current' ? handle.readNativeContainers?.() : null;
            if (!containers?.length) {
                missingFields.push('configDigest');
                if (basis) missingFields.push('ownerLabels');
            }
            else {
                if (basis) {
                    const member = basis.runtimeProjections?.find(value => value.machineId === input.machineId
                        && value.installationId === input.installationId);
                    const baseProject = member?.physicalProjectName ?? basis.physicalProjectName;
                    const expectedProject = basis.ownServer?.rollout === 'startFirst'
                        ? resolveNativeComposeCandidateProjectName(baseProject, input.deploymentId)
                        : baseProject;
                    if (containers.some(row => row.composeProject !== expectedProject || row.service !== service.composeService)) {
                        differingFields.push('ownerLabels');
                    }
                }
                const expectedImages = receipt.content.images.filter(image => image.service === service.composeService);
                if (!expectedImages.length || containers.some(row => !row.imageConfigDigest || row.configurationMatches === undefined)) missingFields.push('configDigest');
                if (containers.some(row => row.configurationMatches === false
                    || row.imageConfigDigest && expectedImages.length && !expectedImages.some(image => image.configDigest === row.imageConfigDigest))) differingFields.push('configDigest');
            }
            await assertDisclosureCurrent();
            return DeploymentActionOutputSchemasV1[actionId].parse({ ok: true, ...target, revision: environmentHeader.revision,
                freshness, observedAtMs, status: differingFields.length ? 'drifted' : missingFields.length ? 'unknown' : 'in_sync',
                differingFields, missingFields });
        } catch (error) {
            return failure(context.signal?.aborted ? 'cancelled' : normalizeActionExecutorThrownError(error).errorCode,
                error, 'deployment.read');
        } finally { await lease?.release(); }
    };
}
