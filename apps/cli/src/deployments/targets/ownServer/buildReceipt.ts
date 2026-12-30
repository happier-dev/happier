import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { isDeepStrictEqual } from 'node:util';
import { projectDeploymentFailure, projectDeploymentReceiptFailure } from '../../deploymentFailure';
import { configuration } from '@/configuration';
import { DeploymentOwnServerContentV1Schema, type DeploymentEnvironmentDetailV1, type DeploymentOwnServerContentV1, type DeploymentImageV1, type OwnServerDeploymentDetailsV1 } from '@happier-dev/deployments/contracts/v1';
import { createNativeComposeLifecycle } from '@/daemon/local/services/launch/nativeComposeLifecycle';
import { nativeComposeActivationPhases, planNativeComposeActivationSteps, settleRunningDeploymentSteps } from '@/daemon/local/services/launch/nativeComposeProgress';
import { nativeRailpackBuildVariableAliases } from '@/daemon/local/services/launch/nativeComposeRailpack';
import { selectEnvironmentVariableBindingsForPhaseV1 } from '@happier-dev/protocol/deployments/deploymentBindingPatchV1';
import { normalizeNativeComposePlatform } from '@/daemon/local/services/launch/nativeComposeImageIdentity';
import { machineNativeEffectAdmission } from '@/daemon/local/services/launch/machineNativeEffectAdmission';
import { createDeploymentExecEnvPortForHost } from '@/deployments/secrets/deploymentExecEnvPort';
import { prepareEnvironmentSecretBindingsForLaunch } from '@/deployments/secrets/prepareEnvironmentSecretBindingsForLaunch';
import { isProjectNativeProcessUncertain } from '@/plugins/runtime/lifecycle/contributions/targetProjectNativeAdapters';
import { createDeploymentSourceMaterializationPort, matchesDeploymentSourceIntentForHost, readDeploymentSourceCommitSubjectForHost } from './exactCommitRelease';
import { resolveOwnServerDeploymentIdentityForHost } from './paths';
import { createOwnServerNativeImageAcquisition, imagesForArchiveDistribution } from './nativeImageAcquisition';
import { admitOwnServerDeploymentSource, admitOwnServerDeploymentTargetLink } from './ownServerTargetAdmission';
import { usesCapturedPromotionSource } from '../../storedPromotionCandidate';
import { requireOpenedDeploymentEnvironmentForHost } from '../../readEnvironmentForHost';
import { adoptOwnServerImageArchives } from './releaseProvenance';
import { captureOwnServerDeploymentStageLog, openOwnServerDeploymentStageLog } from './stageLog';
import { recordDeploymentSourceProgress } from './sourceOperationLog';
import { captureOwnServerDeploymentSource, replaceOwnServerDeploymentSource } from './sourceProvenance';
import type { OwnServerDeploymentReceipt, OwnServerDeploymentRequest, OwnServerDeploymentResult, OwnServerDeploymentTargetHostInput } from './ownServerDeploymentTarget';
import { settleDeploymentCleanup } from '@/deployments/settleDeploymentCleanup';
import { selectActionRequesterCustody } from '@/scm/accountScope';

type BuildSecretRevision = NonNullable<OwnServerDeploymentDetailsV1['buildSecretRevisions']>[number];
function refuse(code: string): never { throw createActionExecuteFailureError({ ok: false, errorCode: code, error: code }); }
const imageKey = (service: string, platform: string) => JSON.stringify([service, normalizeNativeComposePlatform(platform)]);
const orderBindings = (bindings: BuildSecretRevision['bindings']) => [...bindings].sort((a, b) =>
    a.ref.localeCompare(b.ref) || a.resourceRevision - b.resourceRevision);
const requiredServicePlatforms = (basis: OwnServerDeploymentDetailsV1['approvedInputBasis']) => [...new Map(
    (basis.runtimeProjections ?? []).flatMap(projection => projection.servicePlatforms
        ?? projection.services.map(service => ({ service, platform: projection.platform })))
        .map(pair => [imageKey(pair.service, pair.platform), pair] as const)).values()];

/** Reviewed pins identify bytes, not their presence in the runtime image store.
 * Every reviewed runtime uses the admitted preparation stage for image custody,
 * including a prebuilt image on the same Machine as its builder. */
export function requiresOwnServerBuildReceipt(content: DeploymentOwnServerContentV1): boolean {
    const basis = content.ownServer?.approvedInputBasis;
    return !!basis?.buildServices?.length || !!basis?.runtimeProjections?.length;
}

/** The signed builder stage requires exact reviewed images and archive custody
 * only for archive distribution. Controller ACK recovery uses this owner. */
export function isOwnServerBuildReceiptComplete(content: DeploymentOwnServerContentV1): boolean {
    const ownServer = content.ownServer;
    const basis = ownServer?.approvedInputBasis;
    if (!basis?.runtimeProjections?.length || !ownServer?.buildSecretRevisions) return false;
    const expected = new Set(requiredServicePlatforms(basis).map(pair => imageKey(pair.service, pair.platform)));
    if (content.images.length !== expected.size || content.images.some(image => !expected.delete(imageKey(image.service, image.platform)))
        || expected.size !== 0) return false;
    const revisions = ownServer.buildSecretRevisions;
    const buildServices = basis.buildServices ?? [];
    // The native build graph may also build cache-only dependencies. Preserve
    // their secret history without demanding an unrequested output archive.
    if ((!buildServices.length && revisions.length) || new Set(revisions.map(row => row.service)).size !== revisions.length
        || revisions.some(row => row.machineId !== content.buildMachineId || row.installationId !== revisions[0]?.installationId)
        || buildServices.some(service => !revisions.some(row => row.service === service))) return false;
    if (content.sourceIntent.kind === 'repository' && content.sourceIntent.railpack !== undefined && buildServices.length) {
        if (ownServer.railpackBuilds?.length !== content.images.length || content.images.some(image =>
            ownServer.railpackBuilds?.filter(build => build.service === image.service
                && normalizeNativeComposePlatform(build.platform) === normalizeNativeComposePlatform(image.platform)
                && build.manifestDigest === image.manifestDigest).length !== 1)) return false;
    }
    const archiveImages = imagesForArchiveDistribution(content.images, basis);
    if (!archiveImages.length) return true;
    // Older receipts may also retain registry image archives. Those are not
    // prerequisites for distribution and need not be re-exported or adopted.
    const archives = (ownServer.imageArchives ?? []).filter(archive => archiveImages.some(image =>
        imageKey(image.service, image.platform) === imageKey(archive.image.service, archive.image.platform)));
    const installationId = revisions[0]?.installationId ?? archives[0]?.holder.installationId;
    if (!installationId || revisions.some(row => row.installationId !== installationId)) return false;
    return archives.length === archiveImages.length && archiveImages.every(image => archives.filter(archive =>
        isDeepStrictEqual(archive.image, image) && archive.holder.machineId === content.buildMachineId
        && archive.holder.installationId === installationId).length === 1);
}

/** One admitted build leg of the existing receipt operation; no independent
 * receipt admission, image distribution policy or native execution owner. */
export async function buildOwnServerDeploymentReceipt(host: OwnServerDeploymentTargetHostInput,
    request: OwnServerDeploymentRequest, admitted?: Readonly<{
        environment: DeploymentEnvironmentDetailV1; receipt: OwnServerDeploymentReceipt;
    }>): Promise<OwnServerDeploymentResult> {
    const signal = host.signal && request.context.signal ? AbortSignal.any([host.signal, request.context.signal])
        : host.signal ?? request.context.signal ?? new AbortController().signal;
    try {
        const read = async () => {
            signal.throwIfAborted();
            if (request.input.serverId !== host.serverId || request.receipt.environmentId !== request.input.environmentId) refuse('target_mismatch');
            const [rawEnvironment, receipt] = await Promise.all([
                admitted?.environment ?? host.readEnvironment({ environmentId: request.input.environmentId, context: request.context }),
                admitted?.receipt ?? host.readReceipt({ environmentId: request.input.environmentId, deploymentId: request.receipt.deploymentId, context: request.context }),
            ]);
            const environment = requireOpenedDeploymentEnvironmentForHost(rawEnvironment);
            signal.throwIfAborted();
            const link = environment.targetLinks.find(item => item.targetLink.id === request.input.targetLinkId)?.targetLink;
            if (!link || environment.environment.id !== request.input.environmentId
                || link.revision !== request.input.expectedTargetLinkRevision) refuse('target_mismatch');
            if (request.context.operationAcceptance?.operationId !== receipt.deployment.actionOperationId) refuse('operation_unavailable');
            if (request.actionId === 'deployments.rollback') refuse('unsupported_action');
            admitOwnServerDeploymentTargetLink(link, host.machineId, host.machineId);
            const content = DeploymentOwnServerContentV1Schema.parse(receipt.content);
            let retainedSourceIntent: DeploymentOwnServerContentV1['sourceIntent'] | undefined;
            let retainedFolderSource: Readonly<{ environmentId: string; sources: NonNullable<NonNullable<OwnServerDeploymentReceipt['content']['ownServer']>['sources']> }> | undefined;
            if (usesCapturedPromotionSource(request.actionId, environment.environment.protection)) {
                if (!('sourceDeploymentId' in request.input)) refuse('target_mismatch');
                const retained = await host.readReceipt({ environmentId: request.input.sourceEnvironmentId,
                    deploymentId: request.input.sourceDeploymentId, context: request.context });
                if (retained.deployment.id !== request.input.sourceDeploymentId
                    || retained.deployment.environmentId !== request.input.sourceEnvironmentId
                    || !isDeepStrictEqual(retained.content.sourceIntent, content.sourceIntent)) refuse('target_mismatch');
                retainedSourceIntent = content.sourceIntent;
                if (content.sourceIntent.kind === 'folder') retainedFolderSource = {
                    environmentId: retained.deployment.environmentId, sources: retained.content.ownServer?.sources ?? [],
                };
            } else {
                admitOwnServerDeploymentSource(environment, content.sourceIntent);
            }
            const basis = content.ownServer?.approvedInputBasis;
            if (!basis?.runtimeProjections?.length) refuse('invalid_parameters');
            return { environment, receipt, content, basis, link, deployment: receipt.deployment, retainedSourceIntent, retainedFolderSource };
        };
        let initial = await read();
        if (initial.deployment.cancelRequestedAtMs !== undefined) return projectDeploymentFailure('cancelled');
        const approvedInputBasis = initial.basis;
        const assertApprovedInput = (content: DeploymentOwnServerContentV1) => {
            const basis = content.ownServer?.approvedInputBasis;
            if (!basis || !isDeepStrictEqual(basis, approvedInputBasis)
                || basis.environmentId !== initial.environment.environment.id || basis.environmentRevision !== request.input.expectedRevision
                || basis.targetLinkId !== initial.link.id || basis.targetLinkRevision !== initial.link.revision
                || !isDeepStrictEqual(basis.bindings, initial.environment.content.bindings) || !isDeepStrictEqual(basis.sourceIntent, content.sourceIntent)
                || !isDeepStrictEqual(content.machines, initial.link.machines)
                || !isDeepStrictEqual(basis.members, initial.link.members.map(({ machineId, installationId }) => ({ machineId, installationId })))
                || !isDeepStrictEqual(basis.ownServer, initial.environment.content.ownServer)) refuse('deployment_conflict');
        };
        assertApprovedInput(initial.content);
        if (isOwnServerBuildReceiptComplete(initial.content)) return { ok: true, environmentId: initial.receipt.deployment.environmentId,
            revision: initial.environment.environment.revision, deploymentId: initial.receipt.deployment.id,
            deploymentRevision: initial.receipt.deployment.revision, state: 'running' };
        if (!isDeepStrictEqual(initial.content.images, initial.basis.images)) refuse('deployment_conflict');
        if (initial.basis.buildServices?.length && initial.content.sourceIntent.kind === 'stored') refuse('needs_repository');
        // A build runs in this Machine owner's daemon with the owner's Docker and agents. An owner who put
        // this app here agreed to that for the people who may deploy it, with its saved repository, build and ref only.
        const requester = selectActionRequesterCustody(request.context);
        const buildsForAnotherAccount = !!initial.basis.buildServices?.length && requester.kind === 'another_account';
        if (buildsForAnotherAccount) {
            const machineOwnerId = request.context.machineAdmission?.custodianAccountId ?? requester.authorization?.binding.custodianAccountId;
            if (!initial.link.createdByAccountId || initial.link.createdByAccountId !== machineOwnerId
                || initial.content.sourceIntent.kind !== 'repository') {
                refuse('deployment_build_requires_machine_owner');
            }
            // A promotion carries its source release's build selection; here it must also be the saved one.
            admitOwnServerDeploymentSource(initial.environment, initial.content.sourceIntent);
        }
        const runtime = await host.runtime.acquire({ ...request, executionRole: 'build',
            materialization: { kind: 'deployment', deploymentId: initial.receipt.deployment.id } }, { ...initial,
                ...(initial.retainedSourceIntent ? { retainedSourceIntent: initial.retainedSourceIntent } : {}),
                ...(initial.retainedFolderSource ? { retainedFolderSource: initial.retainedFolderSource } : {}),
                ...(buildsForAnotherAccount ? { requirePublishedCommit: true as const } : {}),
                readReferenceEnvironment: host.readEnvironment, readPreviewDomain: host.readPreviewDomain });
        let stageOutput: Awaited<ReturnType<typeof openOwnServerDeploymentStageLog>> | undefined;
        try {
            const assertCurrent = async () => {
                signal.throwIfAborted();
                await runtime.assertCurrent();
                signal.throwIfAborted();
            };
            await assertCurrent();
            const expectedIdentity = await resolveOwnServerDeploymentIdentityForHost({
                happierHomeDir: configuration.happyHomeDir, serverId: host.serverId, environmentId: initial.environment.environment.id });
            if (!runtime.buildExecutionDirectory || runtime.source.environmentId !== initial.environment.environment.id
                || runtime.source.environmentInstanceId !== expectedIdentity.environmentInstanceId
                || runtime.source.deploymentId !== initial.receipt.deployment.id || runtime.source.machineId !== host.machineId
                || runtime.source.installationId !== initial.deployment.acceptedExecution?.builder?.installationId
                || !matchesDeploymentSourceIntentForHost(runtime.source, initial.content.sourceIntent)) refuse('target_mismatch');
            const previousLog = initial.content.ownServer?.stageLogs?.find(log => log.machineId === host.machineId
                && log.installationId === runtime.source.installationId);
            const publishRunningContent = async (content: DeploymentOwnServerContentV1) => {
                const written = await host.writeTransition({ environmentId: initial.receipt.deployment.environmentId,
                    deploymentId: initial.receipt.deployment.id, receiptHeader: initial.deployment,
                    expectedRevision: initial.receipt.deployment.revision, state: 'running', content, context: request.context });
                if (!written.ok) refuse(written.errorCode);
                const deployment = { ...initial.deployment, revision: written.deploymentRevision };
                initial = { ...initial, content, deployment, receipt: { ...initial.receipt, content, deployment } };
            };
            stageOutput = await openOwnServerDeploymentStageLog({ deploymentRoot: runtime.source.deploymentRoot,
                environmentInstanceId: runtime.source.environmentInstanceId, deploymentId: initial.receipt.deployment.id,
                machineId: host.machineId, installationId: runtime.source.installationId,
                ...(previousLog ? { expected: previousLog } : {}), onProvenance: provenance =>
                    publishRunningContent(captureOwnServerDeploymentStageLog(initial.content, { provenance })) });
            const sourceOutput = stageOutput;
            const source = await createDeploymentSourceMaterializationPort({ admit: async () => ({ ...runtime.source,
                assertCurrent: runtime.assertSourceCurrent }),
                onProgress: phase => recordDeploymentSourceProgress(sourceOutput, request.context, phase) })
                .materialize({ environmentId: initial.environment.environment.id, deploymentId: initial.receipt.deployment.id }, { signal });
            let committed = false;
            try {
                const sourceProvenance = await captureOwnServerDeploymentSource({ source, admission: runtime.source });
                const commitSubject = readDeploymentSourceCommitSubjectForHost(source);
                const imagePhase = initial.basis.buildServices?.length ? 'build' : 'pull';
                const admittedContent = DeploymentOwnServerContentV1Schema.parse(captureOwnServerDeploymentStageLog({ ...initial.content,
                    steps: planNativeComposeActivationSteps(initial.content.steps, imagePhase, 'running'),
                    ...(commitSubject === undefined ? {} : { commitSubject }), ownServer: {
                    ...initial.content.ownServer,
                    approvedInputBasis: initial.basis,
                    sources: replaceOwnServerDeploymentSource(initial.content.ownServer?.sources, sourceProvenance),
                } }, stageOutput));
                if (!isDeepStrictEqual(initial.content, admittedContent)) {
                    await assertCurrent();
                    const registered = await host.writeTransition({ environmentId: initial.environment.environment.id,
                        deploymentId: initial.receipt.deployment.id, expectedRevision: initial.receipt.deployment.revision,
                        receiptHeader: initial.deployment,
                        state: 'running', content: admittedContent, context: request.context });
                    if (!registered.ok) refuse(registered.errorCode);
                    const deployment = { ...initial.deployment, revision: registered.deploymentRevision };
                    initial = { ...initial, content: admittedContent, deployment,
                        receipt: { ...initial.receipt, content: admittedContent, deployment } };
                }
                const registryUses = initial.environment.content.bindings.flatMap(binding =>
                    binding.purpose === 'registry' && binding.targetLinkId === initial.link.id ? [binding] : []);
                const railpack = initial.content.sourceIntent.kind === 'repository' ? initial.content.sourceIntent.railpack : undefined;
                const railpackBuildVariableNames = railpack === undefined ? undefined : selectEnvironmentVariableBindingsForPhaseV1(
                    initial.basis.bindings, 'build', { railpack: true }).map(binding => binding.name);
                const buildVariableAliases = railpackBuildVariableNames === undefined
                    ? undefined : nativeRailpackBuildVariableAliases(railpackBuildVariableNames);
                const envPort = createDeploymentExecEnvPortForHost({ source, phase: 'build',
                    signal, isCurrent: () => !signal.aborted,
                    prepare: ({ phase }: Readonly<{ phase: 'build' | 'runtime' }>) => prepareEnvironmentSecretBindingsForLaunch({ ...runtime.secrets,
                        environmentId: source.environmentId, machineId: source.machineId, installationId: source.installationId,
                        phase, bindings: initial.environment.content.bindings, registryUses, assertCurrent,
                        ...(railpack === undefined ? {} : { railpack: true, buildVariableAliases }) }) });
                const compose = initial.content.sourceIntent.kind === 'stored' ? { ...initial.content.sourceIntent, path: 'compose.yaml' }
                    : initial.content.sourceIntent.compose;
                await stageOutput.beginStep({ stepId: 'build' });
                stageOutput.appendRedacted('stderr', Buffer.from(`${nativeComposeActivationPhases[imagePhase]}\n`));
                const referenceAddresses: NonNullable<OwnServerDeploymentDetailsV1['referenceAddresses']> = [];
                const project = createNativeComposeLifecycle({ kind: 'environmentProject', phase: 'build',
                    onReferenceAddresses: addresses => {
                        for (const address of addresses) if (!referenceAddresses.some(value => isDeepStrictEqual(value, address))) {
                            referenceAddresses.push(address);
                        }
                    },
                    executionDirectory: runtime.buildExecutionDirectory, exec: runtime.exec, envPort, source,
                    ...(railpack === undefined ? {} : { railpack }),
                    files: [compose.path], profiles: compose.profiles, services: initial.basis.services,
                    physicalProjectName: initial.basis.physicalProjectName, sourceKind: initial.content.sourceIntent.kind, images: initial.content.images,
                    imageAcquisition: createOwnServerNativeImageAcquisition({ runtime, source,
                        environment: initial.environment.content, targetLinkId: initial.link.id, operation: 'deploy', signal, assertCurrent }),
                    io: runtime.nativeIo, stageOutput, settleNative: runtime.settleNative });
                try {
                    const servicePlatforms = requiredServicePlatforms(initial.basis);
                    const described = await project.describeBuild({ servicePlatforms, signal });
                    const buildBindings = selectEnvironmentVariableBindingsForPhaseV1(initial.environment.content.bindings, 'build',
                        { railpack: railpack !== undefined }).filter(binding => binding.source.kind === 'secret');
                    const revisions: BuildSecretRevision[] = described.buildSecretVariables.map(({ service, names }) => ({ service,
                        machineId: source.machineId, installationId: source.installationId,
                        bindings: orderBindings(buildBindings.flatMap(binding => binding.purpose === 'variable'
                            && binding.source.kind === 'secret' && names.includes(binding.name)
                            ? [{ ref: binding.source.ref, resourceRevision: binding.source.resourceRevision }] : []).filter((binding, index, all) =>
                            all.findIndex(other => isDeepStrictEqual(other, binding)) === index)) }));
                    const previous = new Map<string, BuildSecretRevision>();
                    if (revisions.length > 0 && !host.readBuildHistory) refuse('deployment_executor_unavailable');
                    if (revisions.length > 0) for await (const historical of host.readBuildHistory!({ environmentId: source.environmentId,
                        targetLinkId: initial.link.id, environment: initial.environment, context: request.context })) {
                        if (historical.deployment.id === initial.receipt.deployment.id) continue;
                        for (const row of historical.content.ownServer?.buildSecretRevisions ?? []) {
                            if (row.machineId === source.machineId && row.installationId === source.installationId
                                && revisions.some(current => current.service === row.service) && !previous.has(row.service)) previous.set(row.service, row);
                        }
                        if (previous.size === revisions.length) break;
                    }
                    const noCacheServices = revisions.filter(row => previous.has(row.service)
                        ? !isDeepStrictEqual(orderBindings(previous.get(row.service)!.bindings), row.bindings) : row.bindings.length > 0).map(row => row.service);
                    const { images, imageArchives, railpackBuilds } = await machineNativeEffectAdmission.run({
                        operation: { operationId: initial.receipt.deployment.actionOperationId, kind: request.actionId, signal },
                        keys: described.keys, settleNative: project.settleNative,
                    }, async context => {
                        const { images, railpackBuilds } = await project.prepareImages({ servicePlatforms,
                            build: { noCacheServices, secretVariableNames: buildBindings.map(binding => binding.name),
                                ...(railpackBuildVariableNames === undefined ? {} : { railpackBuildVariableNames,
                                    railpackBuildBindingRevision: String(initial.basis.environmentRevision) }) },
                            signal, context });
                        for (const image of images) {
                            if (described.buildServices.includes(image.service)) continue;
                            const approved = initial.basis.images.filter(value => value.service === image.service);
                            if (!approved.some(value => isDeepStrictEqual(value, image)
                                || value.indexDigest !== undefined && value.indexDigest === image.indexDigest)) refuse('deployment_conflict');
                        }
                        const archives = await project.exportImages({ images: imagesForArchiveDistribution(images, initial.basis), signal, context });
                        const imageArchives = await adoptOwnServerImageArchives({ archives, admission: runtime.source,
                            serverId: expectedIdentity.homeServerIdentityId, signal, assertCurrent });
                        return { images, imageArchives, railpackBuilds };
                    });
                    const steps = settleRunningDeploymentSteps(initial.content.steps, 'succeeded');
                    const content = DeploymentOwnServerContentV1Schema.parse({ ...initial.content, steps, images, ownServer: {
                        ...initial.content.ownServer, imageArchives, buildSecretRevisions: revisions,
                        ...(railpackBuilds === undefined ? {} : { railpackBuilds }),
                        ...(referenceAddresses.length ? { referenceAddresses } : {}) } });
                    if (!isOwnServerBuildReceiptComplete(content)) refuse('deployment_image_unavailable');
                    await assertCurrent();
                    const latest = await host.readReceipt({ environmentId: source.environmentId,
                        deploymentId: source.deploymentId, context: request.context });
                    signal.throwIfAborted();
                    assertApprovedInput(latest.content);
                    await source.commit(); committed = true;
                    return await host.writeTransition({ environmentId: source.environmentId, deploymentId: source.deploymentId,
                        receiptHeader: initial.deployment,
                        expectedRevision: initial.receipt.deployment.revision, state: 'running',
                        content: captureOwnServerDeploymentStageLog(content, stageOutput), context: request.context });
                } finally {
                    await settleDeploymentCleanup('build_project', () => project.dispose(), 'deployment.build.cleanup');
                }
            } finally {
                if (!committed) {
                    await settleDeploymentCleanup('build_source_abort', () => source.abort(), 'deployment.build.cleanup');
                }
            }
        } catch (error) {
            const code = error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : 'deployment_failed';
            const state: 'outcome_unknown' | 'cancelled' | 'failed' = code === 'outcome_unknown' || isProjectNativeProcessUncertain(error) ? 'outcome_unknown'
                : signal.aborted ? 'cancelled' : 'failed';
            if (signal.aborted) throw error;
            const steps = settleRunningDeploymentSteps(initial.content.steps, state);
            const captured = captureOwnServerDeploymentStageLog({ ...initial.content, steps }, stageOutput);
            const written = await host.writeTransition({ environmentId: initial.receipt.deployment.environmentId,
                deploymentId: initial.receipt.deployment.id, receiptHeader: initial.deployment,
                expectedRevision: initial.receipt.deployment.revision, state: 'running',
                content: { ...captured, failure: projectDeploymentReceiptFailure(projectDeploymentFailure(code, error), 'build') },
                context: request.context });
            if (!written.ok) return written;
            throw error;
        } finally {
            const outputToClose = stageOutput;
            await settleDeploymentCleanup('build_stage_output', outputToClose ? () => outputToClose.close() : undefined, 'deployment.build.cleanup');
            await settleDeploymentCleanup('build_runtime_release', () => runtime.release(), 'deployment.build.cleanup');
        }
    } catch (error) {
        const code = error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : 'deployment_failed';
        const errorCode = code === 'outcome_unknown' || isProjectNativeProcessUncertain(error) ? 'outcome_unknown'
            : signal.aborted ? 'cancelled' : code;
        return projectDeploymentFailure(errorCode, error);
    }
}
