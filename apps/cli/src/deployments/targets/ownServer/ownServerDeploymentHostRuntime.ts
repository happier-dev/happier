import { createActionExecuteFailureError, projectActionFailureCauseV1, type ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionErrorClassV1';
import { DEPLOYMENT_COLLECTOR_PRIVATE_BINDING_FAILURE_PHASE_V1 } from '@happier-dev/protocol/deployments/deploymentFailureRecoveryV1';
import { refuseDeploymentAuthorization } from '@/deployments/deploymentAuthorizationFailure';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { nativeCaddyProfile, createNativeCaddySetupInput, createNativeCaddyBindings,
    createCaddyContainerSetupSteps, ensureNativeCaddyContainer, nativeCaddyTelemetryNetwork, type NativeCaddyFirewallExposure } from '@happier-dev/cli-common/machineSetup';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { machineNativeEffectAdmission, type MachineNativeEffectKey } from '@/daemon/local/services/launch/machineNativeEffectAdmission';
import { runElevatedMachineSetupIntent } from '@/machines/adminAccess/runElevatedEffect';
import { resolveMachineEffectCli } from '@/machines/adminAccess/machineEffectCli';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { ActionExecutorContext } from '@happier-dev/protocol';
import { isDeploymentBackupActionIdV1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import type { DeploymentOwnServerContentV1, DeploymentEnvironmentDetailV1, DeploymentReceiptHeaderV1, DeploymentSourceIntentV1 } from '@happier-dev/deployments/contracts/v1';
import type { EnvironmentSecretLaunchAdmissionBodyV1 } from '@happier-dev/protocol/deployments/environmentSecretLaunchAdmissionV1';
import { DeploymentOwnServerContentV1Schema } from '@happier-dev/deployments/contracts/v1';
import { decodeBase64 } from '@/api/encryption';
import { configuration } from '@/configuration';
import { logger } from '@/ui/logger';
import { settleDeploymentCleanup } from '@/deployments/settleDeploymentCleanup';
import { requireOpenedDeploymentEnvironmentForHost } from '../../readEnvironmentForHost';
import { readInstallationIdentityIfExistsSync, readOrCreateInstallationXWingSeed } from '@/daemon/identity/store';
import type { StoredCredentials } from '@/persistence';
import { readDeploymentSourceIntentForHost } from '@/deployments/readDeploymentSourceIntentForHost';
import { captureRetainedDeploymentFolderForHost } from '@/deployments/captureDeploymentFolderSourceForHost';
import { computeWorkspaceSyncRootFingerprint } from '@/workspaces/sync/workspaceSyncRootIdentity';
import { executeScmSourceReadForRequester, resolveScmHostingRefForHost } from '@/scm/hostingProviders/resolveRefForHost';
import { localWorkspaceSource } from '@/workspaces/source/localWorkspaceSource';
import { runWithWorkspaceSource } from '@/workspaces/source/workspaceSource';
import { createDeploymentManagedPostgresqlBackupSourceV1, createDeploymentLogicalBackupSourceChoicesV1, createDeploymentVolumeBackupSourceIdV1,
    isManagedPostgresqlDataLinkV1 } from '@happier-dev/deployments';
import { readPluginExecProcessCustodyForHost } from '@/plugins/runtime/invocation/services/exec';
import type { ProjectManagedServiceHandle } from '@/plugins/runtime/invocation/services/managedServicesOwner';
import type { PluginRuntimeRegistryLease } from '@/plugins/runtime/reload/controller';
import { readAdmittedDeploymentUrlForHost, resolveEnvironmentDeploymentFactForHost } from '@/deployments/secrets/deploymentFacts';
import { resolveDaemonRegistryConfigRoot } from '@/deployments/secrets/environmentRegistryConfig';
import { preparePreviewDomainFactForHost } from '@/deployments/previewDomainForHost';
import type { prepareEnvironmentSecretBindingsForLaunch } from '@/deployments/secrets/prepareEnvironmentSecretBindingsForLaunch';
import { requireDeploymentSavedForEnvironment, type requireSecretsSavedForEnvironment } from '@/deployments/secrets/environmentSecretAnchor';
import { readEnvironmentSecretLaunchAdmissionForHost } from '@/deployments/secrets/readEnvironmentSecretLaunchAdmissionForHost';
import { findOwnServerRetainedFolderSource } from './ownServerTargetAdmission';
import type { OwnServerDeploymentReceipt, OwnServerDeploymentMaterialization, OwnServerDeploymentRuntime, OwnServerDeploymentRuntimeAcquisition, OwnServerDeploymentRuntimeRequest } from './ownServerDeploymentTarget';
import { resolveDeploymentSourcePathForHost, createDeploymentSourceMaterializationPort,
    selectDeploymentSourceMaterializationForHost } from './exactCommitRelease';
import { createNativeComposeLifecycle } from '@/daemon/local/services/launch/nativeComposeLifecycle';
import { resolveOwnServerDeploymentIdentityForHost, resolveOwnServerDeploymentRootForHost } from './paths';
import { resolveOwnServerImageArchivePathForHost } from './releaseProvenance';
import { createDeploymentImageArchiveCopyForHost } from './imageArchiveCopy';
import { isDeploymentFolderSnapshotHolder, openDeploymentFolderSnapshot, publishDeploymentFolderSnapshot } from './folderSnapshot';
import { createOwnServerNativeRuntime } from './nativeRuntime';
import { acquirePrivateServiceReferenceForwardForHost, observePrivateServiceReferenceAddressesForHost, resolvePrivateServiceReferenceMaterialForHost } from './privateServiceReference';
import { createServiceReferenceForwardCustody, releaseRemovedServiceReferenceForwards } from './serviceReferenceForwardCustody';
import { createOwnServerTelemetryRelayForward, ownServerTelemetryRelayKey } from './localTelemetryRelay';
import { acquirePrivateServiceContainerBridge, PrivateServiceContainerBridgeUnavailableError } from './privateServiceContainerBridge';
import { resolvePrivateServiceLocalContainerAddress } from './privateServiceLocalNetwork';
import type { ServiceExportMachineForward } from '@/daemon/peer/iroh/serviceExportMachineForward';
import { privateServiceForwardAcquisitionError, projectDeploymentFailure } from '../../deploymentFailure';
import { openDeploymentBackupDestinationForHost, prepareOwnServerPreMigrationBackupOperandsForHost, prepareOwnServerBackupRunOperandsForHost, prepareOwnServerBackupRepositoryOperandsForHost } from './backupDestination';
import { enrollOwnServerAppServices } from './appEnrollment';
import { notifyInstalledInfrastructureDeclarationChanged } from '@/daemon/local/services/launch/installedInfrastructureDeclarationChanges';
export { openDeploymentBackupDestinationForHost, prepareOwnServerPreMigrationBackupOperandsForHost, prepareOwnServerBackupRunOperandsForHost } from './backupDestination';

type LaunchInput = Parameters<typeof prepareEnvironmentSecretBindingsForLaunch>[0];
export type OwnServerSecretLaunchAdmissionRequest = Readonly<{
    credentials: StoredCredentials;
    serverId: string;
    serverHttpBaseUrl: string;
    machineId: string;
    installationId: string;
    environmentId: string;
    /** The opened Environment these secrets will be used with, or null when none of them is opened. */
    environment: (Parameters<typeof requireSecretsSavedForEnvironment>[0]['environment'] & Readonly<{ plainContent?: true }>) | null;
    materialization: OwnServerDeploymentMaterialization
        | Extract<EnvironmentSecretLaunchAdmissionBodyV1['materialization'], { kind: 'copySourceRead' }>;
    /** Restoration consumes the current receipt's original accepted generation. */
    actionOperationId?: string;
    targetLinkId: string;
    context: ActionExecutorContext;
    signal: AbortSignal;
}>;
export type OwnServerSecretLaunchAdmission = Readonly<{
    grants: LaunchInput['grants'];
    requiredGrantAnchor?: LaunchInput['requiredGrantAnchor'];
    assertCurrent(): Promise<void>;
    release?(): void | Promise<void>;
}>;
export type OwnServerDeploymentRuntimeHostInput = Readonly<{
    credentials: StoredCredentials;
    resolveRequesterIdentity: import('@/deployments/readDeploymentSourceIntentForHost').DeploymentSourceRequesterIdentityResolver;
    /** Installed daemon profile identity; never inferred from the stable Server id. */
    credentialProfileId?: string;
    finiteTransferAccountId?: string;
    resolveServerFeaturesSnapshot?: () => Promise<import('@/features/serverFeaturesClient').CliServerFeaturesSnapshot | undefined>
        | import('@/features/serverFeaturesClient').CliServerFeaturesSnapshot | undefined;
    serverId: string;
    serverHttpBaseUrl: string;
    machineId: string;
    readMachine?: (machineId: string, options?: Readonly<{ signal?: AbortSignal }>) => Promise<import('@/api/types').Machine | null>;
    ensureServiceObservations?: import('@/plugins/runtime/invocation/services/environmentServiceRecovery').EnsureEnvironmentServices;
    acquireServiceExportForward?: (input: Readonly<{
        targetMachineId: string;
        serviceExport: import('@happier-dev/protocol/machines/peer/mediation/directRouteGrantScopesV1').TcpTunnelServiceExportBindingV1;
        context: ActionExecutorContext;
        signal: AbortSignal;
        preferredListenPort?: number;
        onFailure?(error: import('@/daemon/peer/iroh/machineCarrier').MachineCarrierError): void;
        onRecovered?(): void;
    }>) => Promise<import('@/daemon/peer/iroh/serviceExportMachineForward').ServiceExportMachineForward>;
    acquirePluginRuntimeRegistryLease(): Promise<PluginRuntimeRegistryLease>;
    /** Admitted installed-holder lifetime, independently of requester content custody. */
    assertInstalledCurrent?(): Promise<void>;
    /** P42's authenticated storage reader. Never an actor catalog or value supplier. */
    readEnvironmentSecretLaunchAdmission?: (input: OwnServerSecretLaunchAdmissionRequest) => Promise<OwnServerSecretLaunchAdmission>;
    signal?: AbortSignal;
}>;

const refuse = (code: string, details?: unknown, failureCause?: ActionFailureCauseV1): never => {
    throw createActionExecuteFailureError({ ok: false, errorCode: code, error: code,
        ...(details === undefined ? {} : { details }), ...(failureCause === undefined ? {} : { failureCause }) });
};

/** Installed host composition; the registry lends its one existing service owner. */
export function createOwnServerDeploymentRuntimeForHost(host: OwnServerDeploymentRuntimeHostInput): OwnServerDeploymentRuntime {
    const readSecretAdmission = host.readEnvironmentSecretLaunchAdmission ?? readEnvironmentSecretLaunchAdmissionForHost;
    const readRootIdentity = (environmentId: string) => resolveOwnServerDeploymentIdentityForHost({
        happierHomeDir: configuration.happyHomeDir, serverId: host.serverId, environmentId });
    const readRetainedFolder = async (environmentId: string,
        retained: NonNullable<ReturnType<typeof findOwnServerRetainedFolderSource>>, assertAuthority: () => Promise<void>) => {
        const retainedIdentity = await readRootIdentity(environmentId);
        const deploymentRoot = await realpath(retainedIdentity.deploymentRoot).catch(() => null);
        if (!deploymentRoot) return refuse('deployment_source_unavailable');
        const rootPath = resolveDeploymentSourcePathForHost({ ...retainedIdentity, deploymentRoot,
            deploymentId: retained.deploymentId, restorationForDeploymentId: retained.restorationForDeploymentId });
        const assertRetainedRoot = async () => {
            await assertAuthority();
            if (await realpath(rootPath).catch(() => null) !== rootPath
                || await computeWorkspaceSyncRootFingerprint(rootPath).catch(() => null) !== retained.rootFingerprint)
                return refuse('deployment_source_unavailable');
        };
        await assertRetainedRoot();
        const folderExport = await runWithWorkspaceSource(localWorkspaceSource, () => captureRetainedDeploymentFolderForHost({
            rootPath, assertCurrentAuthority: assertAuthority, manifest: retained.manifestEntries,
            manifestFingerprint: retained.manifestFingerprint }));
        try { await assertRetainedRoot(); }
        catch (error) {
            await settleDeploymentCleanup('folder_export', () => folderExport.dispose(), 'deployment.own_server.runtime.cleanup');
            throw error;
        }
        return folderExport;
    };
    const readHeldFolderSnapshot = async (
        retained: OwnServerDeploymentReceipt,
        sourceIntent: Extract<DeploymentSourceIntentV1, { kind: 'folder' }>,
        placement: Awaited<ReturnType<typeof readRootIdentity>>,
        installation: Readonly<{ machineId: string; installationId: string }>,
        signal: AbortSignal,
        assertAuthority: () => Promise<void>,
    ) => {
        const { folderSnapshot } = retained.content;
        if (folderSnapshot && isDeploymentFolderSnapshotHolder(folderSnapshot, { ...installation, serverId: placement.homeServerIdentityId })) {
            await assertAuthority();
            return openDeploymentFolderSnapshot({ snapshot: folderSnapshot, signal,
                placement: { ...placement, deploymentId: retained.deployment.contentArtifactId },
                environmentId: retained.deployment.environmentId, manifestFingerprint: sourceIntent.manifestFingerprint });
        }
        return undefined;
    };
    const readJoinedFolderSnapshot = async (
        retained: OwnServerDeploymentReceipt,
        sourceIntent: Extract<DeploymentSourceIntentV1, { kind: 'folder' }>,
        placement: Awaited<ReturnType<typeof readRootIdentity>>,
        history: AsyncIterable<OwnServerDeploymentReceipt>,
        signal: AbortSignal,
        assertAuthority: () => Promise<void>,
    ) => {
        const environmentId = retained.deployment.environmentId;
        // A successful exact join can leave a local copy under the join's artifact, even if its holder has left.
        for await (const { deployment, content } of history) {
            const snapshot = content.servingFolderSnapshot;
            if (deployment.environmentId !== environmentId || deployment.operation !== 'deploy'
                || deployment.predecessorDeploymentId !== retained.deployment.id
                || (deployment.state !== 'succeeded' && deployment.state !== 'running_unverified')
                || !snapshot || snapshot.holder.serverId !== placement.homeServerIdentityId
                || !isDeepStrictEqual(content.sourceIntent, sourceIntent)
                || !isDeepStrictEqual(content.images, retained.content.images)
                || !content.ownServer?.sources?.some(source => source.role === 'runtime'
                    && source.deploymentId === retained.deployment.id && source.restorationForDeploymentId === deployment.id
                    && source.manifestFingerprint === sourceIntent.manifestFingerprint)) continue;
            await assertAuthority();
            try {
                return await openDeploymentFolderSnapshot({ snapshot, signal, environmentId,
                    placement: { ...placement, deploymentId: deployment.contentArtifactId },
                    manifestFingerprint: sourceIntent.manifestFingerprint });
            } catch (error) {
                if (readActionErrorCodeV1(error) !== 'deployment_source_unavailable') throw error;
            }
        }
        return undefined;
    };
    async function acquire(request: Pick<OwnServerDeploymentRuntimeRequest, 'actionId' | 'context' | 'executionRole'> & Readonly<{
        input: Pick<OwnServerDeploymentRuntimeRequest['input'], 'serverId' | 'environmentId' | 'targetLinkId'>
            & Partial<Pick<OwnServerDeploymentRuntimeRequest['input'], 'contentArtifactId'>>;
    }> & (Pick<OwnServerDeploymentRuntimeRequest, 'materialization'> | Readonly<{
        sourceIntent?: DeploymentSourceIntentV1;
        sha?: string;
        stageContent(sourceIntent: DeploymentSourceIntentV1, sourceRepository?: DeploymentOwnServerContentV1['sourceRepository']): Promise<string>;
    }>), snapshot: Readonly<{ environment: DeploymentEnvironmentDetailV1; content?: DeploymentOwnServerContentV1;
        retainedSourceIntent?: DeploymentOwnServerContentV1['sourceIntent'] | null;
        retainedFolderReceipt?: OwnServerDeploymentReceipt;
        retainedFolderHistory?(): AsyncIterable<OwnServerDeploymentReceipt>;
        servingFolderSnapshot?: DeploymentOwnServerContentV1['servingFolderSnapshot'];
        deployment?: DeploymentReceiptHeaderV1;
        requirePublishedCommit?: true;
        readReferenceEnvironment?: import('./ownServerDeploymentTarget').OwnServerDeploymentTargetHostInput['readEnvironment'];
        readTelemetryCollectorDomain?: import('./ownServerDeploymentTarget').OwnServerDeploymentTargetHostInput['readTelemetryCollectorDomain'];
        readPreviewDomain?: import('./ownServerDeploymentTarget').OwnServerDeploymentTargetHostInput['readPreviewDomain'] }>): Promise<OwnServerDeploymentRuntimeAcquisition & Readonly<{
            sourceIntent: DeploymentOwnServerContentV1['sourceIntent'];
        }>> {
            const environment = requireOpenedDeploymentEnvironmentForHost(snapshot.environment);
            const { content } = snapshot;
            if (content) requireDeploymentSavedForEnvironment(environment.content.secretAnchor, content);
            const hostSignal = host.signal ?? new AbortController().signal;
            const requestSignal = request.context.signal;
            const signal = requestSignal ? AbortSignal.any([hostSignal, requestSignal]) : hostSignal;
            const readSignal = () => {
                const current = request.context.signal;
                return current && current !== requestSignal ? AbortSignal.any([hostSignal, current]) : signal;
            };
            signal.throwIfAborted();
            if (request.input.serverId !== host.serverId || request.input.environmentId !== environment.environment.id) return refuse('target_mismatch');
            const identity = readInstallationIdentityIfExistsSync();
            const selectedLink = environment.targetLinks.find(item => item.targetLink.id === request.input.targetLinkId);
            const link = selectedLink?.targetLink;
            const nativeOrigin = selectedLink?.content?.nativeOrigin;
            const build = request.executionRole === 'build';
            const requestedMaterialization = 'materialization' in request ? request.materialization : undefined;
            const preparation = !requestedMaterialization || requestedMaterialization.kind === 'review';
            const accepted = snapshot.deployment?.acceptedExecution;
            if (!identity || !link || (build ? (preparation ? environment.environment.buildMachineId !== host.machineId
                : accepted?.builder?.machineId !== host.machineId || accepted.builder.installationId !== identity.installationId)
                || content !== undefined && content.buildMachineId !== host.machineId
                : !link.members.some(member => member.machineId === host.machineId
                    && member.installationId === identity.installationId))) return refuse('target_mismatch');

            const assertAuthority = async () => {
                const signal = readSignal();
                signal.throwIfAborted();
                const authorization = request.context.externalActionExecutionAuthorization;
                if (authorization && !authorization.requesterAccountProjection) return refuseDeploymentAuthorization('requester_account_projection_missing');
                if (authorization && !authorization.requesterHttpProjection) return refuseDeploymentAuthorization('requester_http_projection_missing');
                signal.throwIfAborted();
            };
            // Admit installed custody once per acquisition; finite native work
            // retains that custody and observes cancellation through its local signal.
            await host.assertInstalledCurrent?.();
            const retainedSourceIntent = snapshot.retainedSourceIntent
                ?? (requestedMaterialization?.kind === 'restoration' ? content?.sourceIntent : undefined);
            let lease: PluginRuntimeRegistryLease | undefined;
            let buildExecutionDirectory: string | undefined;
            let backupRepositoryDirectory: string | undefined;
            let registryConfigDirectory: string | undefined;
            const removeRegistryConfigDirectory = async () => {
                if (!registryConfigDirectory) return;
                await rm(registryConfigDirectory, { recursive: true, force: true });
                registryConfigDirectory = undefined;
            };
            const privateSeed = await readOrCreateInstallationXWingSeed(identity);
            let captured: Awaited<ReturnType<typeof readDeploymentSourceIntentForHost>> | undefined;
            let secretAdmission: OwnServerSecretLaunchAdmission | undefined;
            try {
                const selectedIntent = content?.sourceIntent ?? ('sourceIntent' in request ? request.sourceIntent : undefined);
                const folderIntent = selectedIntent?.kind === 'folder' ? selectedIntent : undefined;
                const retainedReceipt = snapshot.retainedFolderReceipt;
                const matchingReceipt = retainedReceipt && folderIntent
                    && isDeepStrictEqual(retainedReceipt.content.sourceIntent, folderIntent) ? retainedReceipt : undefined;
                const installation = { machineId: host.machineId, installationId: identity.installationId };
                const retained = matchingReceipt && findOwnServerRetainedFolderSource(matchingReceipt.content, installation);
                const rootIdentity = await readRootIdentity(environment.environment.id);
                const restoring = requestedMaterialization?.kind === 'restoration';
                const candidateFolder = restoring ? snapshot.servingFolderSnapshot
                    : request.actionId === 'deployments.deploy' || request.actionId === 'deployments.rollback' ? content?.folderSnapshot : undefined;
                const nativeArchiveCopy = () => createDeploymentImageArchiveCopyForHost({ credentials: host.credentials,
                    deploymentRoot: rootIdentity.deploymentRoot, finiteTransferAccountId: host.finiteTransferAccountId,
                    resolveServerFeaturesSnapshot: host.resolveServerFeaturesSnapshot,
                    credentialProfileId: host.credentialProfileId ?? refuse('filesystem_transfer_custody_required'),
                    serverId: rootIdentity.homeServerIdentityId, serverHttpBaseUrl: host.serverHttpBaseUrl,
                    machineId: host.machineId, installationId: identity.installationId });
                const openCandidateFolder = async (sourceIntent: NonNullable<typeof folderIntent>,
                    folderSnapshot: NonNullable<DeploymentOwnServerContentV1['folderSnapshot']>) => {
                    const contentArtifactId = request.input.contentArtifactId;
                    if (!contentArtifactId || folderSnapshot.holder.serverId !== rootIdentity.homeServerIdentityId) return refuse('target_mismatch');
                    const folderExport = await openDeploymentFolderSnapshot({ snapshot: folderSnapshot, signal,
                        placement: { ...rootIdentity, deploymentId: contentArtifactId }, environmentId: request.input.environmentId,
                        manifestFingerprint: sourceIntent.manifestFingerprint,
                        ...(isDeploymentFolderSnapshotHolder(folderSnapshot, { ...installation, serverId: rootIdentity.homeServerIdentityId }) ? {} : {
                            copy: destination => nativeArchiveCopy()({ archive: folderSnapshot, candidateFolder: true, destination,
                                context: request.context, signal, assertCurrent: assertAuthority }),
                        }) });
                    return { sourceIntent, folderExport, assertSourceCurrent: assertAuthority };
                };
                const repoOnlyBackup = content !== undefined && (request.actionId === 'deployments.backups.inventory'
                    || request.actionId === 'deployments.backups.verify'
                    || request.actionId === 'deployments.backups.prune');
                let retainedFolder: Awaited<ReturnType<typeof readRetainedFolder>> | undefined;
                if (!repoOnlyBackup && folderIntent && matchingReceipt) {
                    try {
                        retainedFolder = retained
                            ? await readRetainedFolder(matchingReceipt.deployment.environmentId, retained, assertAuthority)
                            : await readHeldFolderSnapshot(matchingReceipt, folderIntent, rootIdentity, installation, signal, assertAuthority);
                    } catch (error) {
                        if ((!snapshot.retainedFolderHistory && !(retained && candidateFolder))
                            || readActionErrorCodeV1(error) !== 'deployment_source_unavailable') throw error;
                    }
                }
                let candidateSource: Awaited<ReturnType<typeof openCandidateFolder>> | undefined;
                if (!repoOnlyBackup && folderIntent && !retainedFolder && candidateFolder) {
                    try {
                        candidateSource = await openCandidateFolder(folderIntent, candidateFolder);
                    } catch (error) {
                        if (!matchingReceipt || !snapshot.retainedFolderHistory
                            || readActionErrorCodeV1(error) !== 'deployment_source_unavailable') throw error;
                    }
                }
                if (!repoOnlyBackup && folderIntent && matchingReceipt && !retainedFolder && !candidateSource && snapshot.retainedFolderHistory) {
                    retainedFolder = await readJoinedFolderSnapshot(matchingReceipt, folderIntent, rootIdentity,
                        snapshot.retainedFolderHistory(), signal, assertAuthority);
                }
                const capturedSource = captured = repoOnlyBackup
                    ? { sourceIntent: content.sourceIntent, folderExport: undefined, assertSourceCurrent: assertAuthority }
                    : folderIntent && retainedFolder ? { sourceIntent: folderIntent,
                        folderExport: retainedFolder, assertSourceCurrent: assertAuthority }
                    : candidateSource ? candidateSource
                    : folderIntent && retainedReceipt ? refuse('deployment_source_unavailable')
                    : await readDeploymentSourceIntentForHost({ host: { ...host, signal, assertAuthority,
                        ...(snapshot.requirePublishedCommit ? { resolveRepositoryRef: (repository, ref, context) => resolveScmHostingRefForHost({
                            repository, ref, context, acquireRuntimeRegistryLease: host.acquirePluginRuntimeRegistryLease,
                            executeSourceReadAction: (action, input, current) => executeScmSourceReadForRequester(undefined, action, input, current) }) } : {}) },
                        request: { environment, retainFolderExport: true, context: request.context, actionId: request.actionId,
                            ...(retainedSourceIntent ? { retainedSourceIntent } : {}),
                            ...(snapshot.requirePublishedCommit ? { requirePublishedCommit: true as const } : {}),
                            ...(content ? { sourceIntent: content.sourceIntent } : 'sourceIntent' in request && request.sourceIntent
                                ? { sourceIntent: request.sourceIntent } : {}),
                            ...('sha' in request && request.sha ? { sha: request.sha } : {}) } });
                const nativeSource = DeploymentOwnServerContentV1Schema.shape.sourceIntent.safeParse(capturedSource.sourceIntent);
                if (!nativeSource.success) return refuse('deployment_invalid');
                const intent = nativeSource.data;
                // Persist the actual resolved source intent before P42 re-admits
                // this exact candidate Artifact. Discovery later updates that head.
                const materialization = 'stageContent' in request
                    ? { kind: 'review' as const, contentArtifactId: await request.stageContent(intent, captured.sourceRepository) }
                    : request.materialization;
                const materializationId = materialization.kind === 'review' ? materialization.contentArtifactId
                    : materialization.kind === 'restoration' ? materialization.sourceDeploymentId : materialization.deploymentId;
                const restorationForDeploymentId = materialization.kind === 'restoration' ? materialization.deploymentId : undefined;
                const maintenanceOperationId = isDeploymentBackupActionIdV1(request.actionId)
                    ? request.context.operationAcceptance?.operationId ?? request.context.actionRequestId ?? undefined : undefined;
                const admission = secretAdmission = await readSecretAdmission({ credentials: host.credentials,
                    serverId: host.serverId, serverHttpBaseUrl: host.serverHttpBaseUrl, machineId: host.machineId,
                    installationId: identity.installationId, environmentId: environment.environment.id, environment,
                    materialization: materialization.kind === 'restoration' ? { kind: 'deployment',
                        deploymentId: materialization.deploymentId } : materialization,
                    ...(materialization.kind === 'restoration' ? { actionOperationId: snapshot.deployment?.actionOperationId } : {}),
                    targetLinkId: request.input.targetLinkId, context: request.context, signal });
                lease = await host.acquirePluginRuntimeRegistryLease();
                let released = false;
                const assertSourceCurrent = async () => {
                    if (released) return refuse('deployment_source_unavailable');
                    // Source selection and its workspace were admitted above.
                    // Retained native work keeps local custody; a new phase
                    // resolves the current Source through acquisition again.
                    await assertAuthority();
                };
                const assertCurrent = assertSourceCurrent;
                await assertCurrent();
                const { deploymentRoot, environmentInstanceId, homeServerIdentityId } = rootIdentity;
                const releasePath = resolveDeploymentSourcePathForHost({ deploymentRoot,
                    environmentInstanceId, deploymentId: materializationId,
                    ...(build ? { materializationRole: 'build' } : {}),
                    ...(maintenanceOperationId === undefined ? {} : { maintenanceOperationId }),
                    ...(restorationForDeploymentId === undefined ? {} : { restorationForDeploymentId }) });
                if (build) {
                    const buildRoot = join(configuration.happyHomeDir, 'tmp', 'deployment-build');
                    await mkdir(buildRoot, { recursive: true, mode: 0o700 });
                    buildExecutionDirectory = await mkdtemp(join(buildRoot, 'native-'));
                }
                if (repoOnlyBackup) {
                    backupRepositoryDirectory = await mkdtemp(join(tmpdir(), 'happier-backup-repo-'));
                } else {
                    const registryRoot = resolveDaemonRegistryConfigRoot(configuration.daemonLockFile);
                    await mkdir(registryRoot, { recursive: true, mode: 0o700 });
                    registryConfigDirectory = await mkdtemp(join(registryRoot, 'native-'));
                }
                const { exec, nativeIo, settleNative } = createOwnServerNativeRuntime({ cwd: backupRepositoryDirectory ?? releasePath,
                    ...(buildExecutionDirectory ? { buildExecutionDirectory } : {}),
                    get signal() { return readSignal(); }, nativeIoSignal: hostSignal,
                    isCurrent: () => !released });
                const retainedLease = lease;
                let referenceContainerNetwork: Parameters<NonNullable<OwnServerDeploymentRuntimeAcquisition['prepareReferenceContainerNetwork']>>[0] | undefined;
                const referenceBridges = new Map<ServiceExportMachineForward, {
                    routeKey: string;
                    preserveHttpOrigin?: true;
                    bridge?: ReturnType<typeof acquirePrivateServiceContainerBridge>;
                    local?: Extract<import('./privateServiceReference').PrivateServiceExportAdmissionForHost, { kind: 'local' }>;
                    address?: Awaited<ReturnType<typeof resolvePrivateServiceLocalContainerAddress>>;
                }>();
                let telemetryForward: ServiceExportMachineForward | undefined;
                const releaseBridge = async (forward: ServiceExportMachineForward) => {
                    try {
                        // A failed acquisition has already settled and has no bridge to close.
                        const bridge = await referenceBridges.get(forward)?.bridge?.catch(() => undefined);
                        await bridge?.close();
                    } finally { referenceBridges.delete(forward); }
                };
                const materializeBridge = async (forward: ServiceExportMachineForward, ensureTelemetryRunning = false) => {
                    const retained = referenceBridges.get(forward)!;
                    if (retained.local) return retained.address ?? forward;
                    const network = referenceContainerNetwork;
                    if (!network?.networkId) return forward;
                    const existing = retained.bridge;
                    retained.bridge ??= acquirePrivateServiceContainerBridge({ ...network,
                        networkId: network.networkId, forward, route: { key: retained.routeKey },
                        preserveHttpOrigin: retained.preserveHttpOrigin, isRetained: referenceForwards.isRetained, signal: hostSignal });
                    try {
                        const bridge = await retained.bridge;
                        if (!existing || !ensureTelemetryRunning || forward !== telemetryForward) return bridge;
                        const running = await bridge.ensureRunning(network.docker, network.signal);
                        retained.bridge = Promise.resolve(running);
                        return running;
                    } catch (error) {
                        if (forward === telemetryForward && error instanceof PrivateServiceContainerBridgeUnavailableError) return refuse('collector_unreachable', {
                            ...error.details, nextActions: ['use_native_linux_docker', 'configure_public_collector_route'],
                        }, error.failureCause);
                        throw error;
                    }
                };
                const referenceForwards = createServiceReferenceForwardCustody({ signal: hostSignal, async acquire(selected, lifetimeSignal) {
                    const acquisition = new AbortController();
                    const abort = () => acquisition.abort(signal.reason);
                    signal.throwIfAborted();
                    signal.addEventListener('abort', abort, { once: true });
                    let nativeForward: ServiceExportMachineForward;
                    try {
                        nativeForward = await acquirePrivateServiceReferenceForwardForHost(selected, remote => {
                            if (!host.acquireServiceExportForward) return refuse('machine_carrier_unavailable');
                            return host.acquireServiceExportForward({ targetMachineId: remote.machineId,
                                serviceExport: remote.serviceExport, context: request.context,
                                onFailure(error) {
                                    const failure = privateServiceForwardAcquisitionError(error);
                                    referenceForwards.reportFailure(selected, projectDeploymentFailure(failure.code, failure));
                                },
                                onRecovered() { referenceForwards.reportFailure(selected, null); },
                                signal: AbortSignal.any([lifetimeSignal, acquisition.signal]) });
                        });
                    }
                    finally { signal.removeEventListener('abort', abort); }
                    const forward: ServiceExportMachineForward = { ...nativeForward, async close() {
                        try { await releaseBridge(forward); }
                        finally { await nativeForward.close(); }
                    } };
                    const routeKey = JSON.stringify([environmentInstanceId, materializationId, 'service',
                        selected.serviceExport.service.environmentId, selected.serviceExport.exportKey]);
                    referenceBridges.set(forward, { routeKey, ...(selected.kind === 'local' ? { local: selected } : {}) });
                    return forward;
                } });
                const selectedArchives = structuredClone(content?.ownServer?.imageArchives ?? []);
                const environmentName = environment.content.name;
                const commitSha = intent.kind === 'repository' ? intent.sha : undefined;
                let previewDomain: Promise<Readonly<{ domainId: string; url: string }>> | undefined;
                const readPreviewDomain = (source: Parameters<NonNullable<OwnServerDeploymentRuntimeAcquisition['secrets']['resolveNonSecret']>>[0]) => previewDomain ??= (async () => {
                    const captured = content?.previewDomain ?? request.context.invocationServices?.deploymentPreviewDomain;
                    if (captured) return captured;
                    if (!snapshot.readReferenceEnvironment || !snapshot.readPreviewDomain)
                        return refuse('reference_unavailable');
                    return await preparePreviewDomainFactForHost({ serverId: host.serverId,
                        provenance: environment.content.previewProvenance, sources: [source] }, {
                        readTemplate: environmentId => snapshot.readReferenceEnvironment!({ environmentId, context: request.context }),
                        readDomain: input => snapshot.readPreviewDomain!({ ...input, context: request.context }),
                    }) ?? refuse('reference_unavailable');
                })();
                const collectorMachineId = environment.environment.telemetryMachineId;
                let collectorDomain: ReturnType<NonNullable<typeof snapshot.readTelemetryCollectorDomain>> | undefined;
                const deferredTelemetryCollectorMachineId = materialization.kind === 'review' && collectorMachineId
                    && collectorMachineId !== host.machineId && environment.content.bindings.some(binding =>
                        binding.purpose === 'variable' && binding.source.kind === 'deploymentFact' && binding.source.fact === 'telemetryEndpoint')
                    ? collectorMachineId : undefined;
                const referenceInput = { environment, homeServerIdentityId, readEnvironment: snapshot.readReferenceEnvironment,
                    host, context: request.context, actionId: request.actionId, signal,
                    owner: retainedLease.registry.projectManagedServices,
                    installationId: identity.installationId, privateKey: decodeBase64(identity.privateKey, 'base64url') };
                const secrets: OwnServerDeploymentRuntimeAcquisition['secrets'] = {
                    installationXWingSeed: privateSeed, grants: admission.grants,
                    requiredGrantAnchor: admission.requiredGrantAnchor,
                    registryConfigBaseDir: registryConfigDirectory,
                    async resolveNonSecret(source) {
                        // These primitives belong to the already admitted acquisition.
                        if (source.kind === 'deploymentFact') {
                            if (source.fact === 'telemetryEndpoint') {
                                // Compose review needs a value for interpolation. The private route
                                // itself can only be read by launch with an accepted Receipt.
                                if (deferredTelemetryCollectorMachineId) return 'http://collector-at-launch.invalid';
                                let readEndpoint = retainedLease.registry.readTelemetryCollectorEndpoint;
                                let preserveHttpOrigin: true | undefined;
                                if (collectorMachineId !== host.machineId) {
                                    if (!collectorMachineId || !snapshot.readTelemetryCollectorDomain || !snapshot.deployment)
                                        return refuse('collector_unreachable', { reason: 'collector_route_unavailable' });
                                    const route = await (collectorDomain ??= snapshot.readTelemetryCollectorDomain({ environmentId: environment.environment.id,
                                        targetLinkId: request.input.targetLinkId ?? environment.environment.runtimeTargetLinkId!,
                                        collectorMachineId, deployment: snapshot.deployment, environmentOwner: environment.environment.owner,
                                        context: request.context }));
                                    if (route.kind !== 'ready') return route.reason === 'private_scope_unenforceable'
                                        ? refuse(route.reason,
                                            route.failure && 'details' in route.failure ? route.failure.details : undefined,
                                            (route.failure && 'failureCause' in route.failure ? route.failure.failureCause : undefined) ?? {
                                                phase: DEPLOYMENT_COLLECTOR_PRIVATE_BINDING_FAILURE_PHASE_V1,
                                                errorClass: 'Error', errorCode: route.reason, httpStatus: null })
                                        : refuse('collector_unreachable', { reason: route.reason });
                                    if (!route.viaHost) return route.endpoint;
                                    readEndpoint = () => route.endpoint;
                                    preserveHttpOrigin = true;
                                } else {
                                    let endpoint: string | null | undefined;
                                    try {
                                        endpoint = await retainedLease.registry.resolveTelemetryCollectorEndpoint?.(signal);
                                    } catch (error) {
                                        signal.throwIfAborted();
                                        const cause = projectActionFailureCauseV1(error, 'deployment.telemetry.collector.startup', { allowUnknownErrorCode: true });
                                        return refuse(cause.errorCode === 'daemon_database_quota_exceeded' ? cause.errorCode : 'collector_unreachable',
                                            undefined, cause);
                                    }
                                    if (!endpoint) return refuse('collector_unreachable', {
                                        reason: 'receiver_unavailable', nextActions: ['enable_telemetry_role'],
                                    });
                                }
                                if (!telemetryForward) {
                                    const target = createOwnServerTelemetryRelayForward(() => readEndpoint?.());
                                    const forward: ServiceExportMachineForward = { get host() { return target.host; },
                                        get port() { return target.port; }, observedPath: 'direct', close: () => releaseBridge(forward) };
                                    referenceBridges.set(forward, { preserveHttpOrigin,
                                        routeKey: ownServerTelemetryRelayKey(environmentInstanceId, materializationId, preserveHttpOrigin ? 'domain' : undefined) });
                                    telemetryForward = referenceForwards.adopt(forward);
                                }
                                const address = await materializeBridge(telemetryForward);
                                return `http://${address.host}:${address.port}`;
                            }
                            if (source.fact === 'domainUrl' || source.fact === 'primaryUrl') {
                                const captured = content?.domainUrlFacts ?? request.context.invocationServices?.deploymentDomainUrlFacts;
                                const urlSource = source.fact === 'domainUrl' ? source : {
                                    kind: 'deploymentFact', fact: source.fact,
                                } satisfies Parameters<typeof readPreviewDomain>[0];
                                const planned = captured ? undefined : await readPreviewDomain(urlSource);
                                return readAdmittedDeploymentUrlForHost(urlSource, captured, planned) ?? refuse('reference_unavailable');
                            }
                            return resolveEnvironmentDeploymentFactForHost(source.fact, { environmentName, commitSha,
                                deploymentId: materialization.kind === 'review' ? undefined : materializationId,
                                domainUrl: undefined, primaryUrl: undefined, telemetryEndpoint: undefined });
                        }
                        if (source.kind === 'reference') return resolvePrivateServiceReferenceMaterialForHost({
                            source, ...referenceInput,
                            acquireForward: referenceForwards.acquire,
                            materializeForwardAddress: materializeBridge,
                        });
                        return refuse('reference_unavailable');
                    },
                };
                return { exec, nativeIo, projectManagedServices: retainedLease.registry.projectManagedServices,
                    enrollAppServices: input => enrollOwnServerAppServices(input, {
                        credentials: host.credentials, credentialProfileId: host.credentialProfileId,
                        serverId: host.serverId, serverHttpBaseUrl: host.serverHttpBaseUrl,
                        machineId: host.machineId, identity, context: request.context, nativeIo,
                    }),
                    async prepareReferenceContainerNetwork(network) {
                        referenceContainerNetwork = network;
                        // Local exports borrow their source network. Remote
                        // carriers and host telemetry receive a private relay.
                        await Promise.all([...referenceBridges].map(async ([forward, retained]) => {
                            const local = retained.local;
                            if (local && network.localReferences?.some(reference => reference.source.environmentId === local.serviceExport.service.environmentId
                                && reference.source.export === local.serviceExport.exportKey)) {
                                retained.address = await resolvePrivateServiceLocalContainerAddress({ admission: local,
                                    owner: retainedLease.registry.projectManagedServices, homeServerIdentityId,
                                    docker: network.docker, signal: network.signal });
                            } else await materializeBridge(forward, true);
                        }));
                        return { localNetworks: [...referenceBridges.values()].flatMap(retained => retained.local && retained.address
                            ? [{ source: { environmentId: retained.local.serviceExport.service.environmentId,
                                export: retained.local.serviceExport.exportKey }, networkId: retained.address.networkId }] : []) };
                    },
                    observeServiceReferences: applied => observePrivateServiceReferenceAddressesForHost(referenceInput,
                        applied.filter(reference => reference.machineId === host.machineId && reference.installationId === identity.installationId)),
                    retainServiceReferences(consumers, keys) {
                        referenceForwards.retain(consumers.map(consumer => consumer.retirementSignal),
                            failure => { for (const consumer of consumers) consumer.reportDependencyFailure?.(failure); }, keys);
                    },
                    currentDomainEdgeObservation: retainedLease.registry.currentDomainEdgeObservation,
                    readHealthAlertSource: retainedLease.registry.readHealthAlertSource, sourceIntent: intent,
                    ...(buildExecutionDirectory === undefined ? {} : { buildExecutionDirectory }),
                    ...(backupRepositoryDirectory === undefined ? {} : { backupRepositoryDirectory }),
                    source: { environmentId: environment.environment.id, environmentInstanceId,
                        deploymentId: materializationId, machineId: host.machineId, installationId: identity.installationId,
                        ...(build ? { materializationRole: 'build' as const } : {}),
                        ...(maintenanceOperationId === undefined ? {} : { maintenanceOperationId }),
                        ...(restorationForDeploymentId === undefined ? {} : { restorationForDeploymentId }),
                        ...(repoOnlyBackup ? { repositoryOnly: true as const } : selectDeploymentSourceMaterializationForHost(capturedSource)),
                        ...(nativeOrigin ? { nativeOrigin } : {}), deploymentRoot,
                        artifactDirectory: join(configuration.happyHomeDir, 'tmp', 'deployment-source') },
                    secrets,
                    ...(deferredTelemetryCollectorMachineId ? { deferredTelemetryCollectorMachineId } : {}),
                    async acquireCopySourceSecrets(source) {
                        await assertCurrent();
                        return readSecretAdmission({ credentials: host.credentials, serverId: host.serverId,
                            serverHttpBaseUrl: host.serverHttpBaseUrl, machineId: host.machineId,
                            installationId: identity.installationId, environmentId: source.environmentId, environment: source.environment,
                            targetLinkId: source.targetLinkId, materialization: { kind: 'copySourceRead',
                                deploymentId: source.deploymentId, actionOperationId: source.actionOperationId },
                            context: request.context, signal });
                    },
                    async openBackupDestination(configuration, options) {
                        return openDeploymentBackupDestinationForHost({ registry: retainedLease.registry,
                            configuration, context: request.context, signal, ...options,
                            vaultHost: { credentials: host.credentials, serverHttpBaseUrl: host.serverHttpBaseUrl } });
                    },
                    async prepareBackupRepositoryOperands(options) {
                        return prepareOwnServerBackupRepositoryOperandsForHost({ registry: retainedLease.registry,
                            vaultHost: { credentials: host.credentials, serverHttpBaseUrl: host.serverHttpBaseUrl },
                            configuration: environment.content.backup,
                            vaultOperation: options?.vaultOperation ?? 'read',
                            preparation: { ...secrets, environmentId: environment.environment.id, machineId: host.machineId,
                                installationId: identity.installationId, bindings: environment.content.bindings, assertCurrent },
                            context: request.context, signal, isCurrent: () => !released });
                    },
                    async preparePreMigrationBackupOperands(options) {
                        return prepareOwnServerPreMigrationBackupOperandsForHost({ registry: retainedLease.registry,
                            vaultHost: { credentials: host.credentials, serverHttpBaseUrl: host.serverHttpBaseUrl },
                            vaultOperation: options?.vaultOperation,
                            configuration: environment.content.backup, data: environment.content.template?.data,
                            preparation: { ...secrets, environmentId: environment.environment.id, machineId: host.machineId,
                                installationId: identity.installationId, bindings: environment.content.bindings, assertCurrent },
                            context: request.context, signal, isCurrent: () => !released });
                    },
                    async prepareBackupRunOperands() {
                        return prepareOwnServerBackupRunOperandsForHost({ registry: retainedLease.registry,
                            vaultHost: { credentials: host.credentials, serverHttpBaseUrl: host.serverHttpBaseUrl },
                            configuration: environment.content.backup, data: environment.content.template?.data,
                            preparation: { ...secrets, environmentId: environment.environment.id, machineId: host.machineId,
                                installationId: identity.installationId, bindings: environment.content.bindings, assertCurrent },
                            context: request.context, signal, isCurrent: () => !released });
                    },
                    assertCurrent, assertSourceCurrent, settleNative,
                    ...('stageContent' in request && capturedSource.folderExport ? {
                        publishFolderSnapshot: source => publishDeploymentFolderSnapshot({
                            placement: { ...rootIdentity, deploymentId: materializationId },
                            holder: { serverId: homeServerIdentityId, machineId: host.machineId, installationId: identity.installationId },
                            source, signal, assertCurrent }),
                    } : {}),
                    async copyDeploymentImageArchive(copy: Parameters<NonNullable<OwnServerDeploymentRuntimeAcquisition['copyDeploymentImageArchive']>>[0]) {
                        const archive = selectedArchives.find(candidate => isDeepStrictEqual(candidate, copy.archive));
                        if (!archive || !host.credentialProfileId) throw new PluginError({ code: 'filesystem_transfer_custody_required',
                            message: 'The selected receipt and installed credential profile are required for image transfer' });
                        const copySignal = AbortSignal.any([signal, copy.signal]);
                        const assertCopyCurrent = async () => {
                            copySignal.throwIfAborted();
                            await assertCurrent();
                            await copy.assertCurrent();
                            copySignal.throwIfAborted();
                        };
                        await assertCopyCurrent();
                        const destination = resolveOwnServerImageArchivePathForHost({ deploymentRoot,
                            environmentInstanceId, deploymentId: materializationId,
                            ...(restorationForDeploymentId === undefined ? {} : { restorationForDeploymentId }) }, archive.sha256);
                        return await nativeArchiveCopy()({
                            archive, destination, context: request.context, signal: copySignal, assertCurrent: assertCopyCurrent });
                    },
                    async release() {
                        if (released) return;
                        released = true;
                        // Detached observations keep this canonical IO capture. Its
                        // later controls carry their own signals/admission; ending
                        // this finite caller must not close their generation IO.
                        const processCustody = readPluginExecProcessCustodyForHost(exec);
                        await settleDeploymentCleanup('settle_native', () => settleNative(), 'deployment.own_server.runtime.cleanup');
                        await settleDeploymentCleanup('stop_exec_processes', () => processCustody.requestStop(), 'deployment.own_server.runtime.cleanup');
                        privateSeed.fill(0);
                        // Follow the incumbent launch-lease settlement
                        // contract without holding an incomplete-stop
                        // response open or deleting another acquisition.
                        await settleDeploymentCleanup('registry_config_cleanup', () => {
                            const cleanupRegistry = processCustody.waitForSettlement().then(removeRegistryConfigDirectory);
                            if (processCustody.hasUnsettledProcesses()) {
                                void cleanupRegistry.catch(cleanupError => {
                                    logger.warnLocalFile('[Deployment] Cleanup failed', {
                                        step: 'registry_config_cleanup',
                                        failureCause: projectActionFailureCauseV1(cleanupError, 'deployment.own_server.runtime.cleanup'),
                                    });
                                });
                                return;
                            }
                            return cleanupRegistry;
                        }, 'deployment.own_server.runtime.cleanup');
                        const buildDir = buildExecutionDirectory;
                        await settleDeploymentCleanup('build_execution_directory', buildDir
                            ? () => rm(buildDir, { recursive: true, force: true }) : undefined, 'deployment.own_server.runtime.cleanup');
                        const backupDir = backupRepositoryDirectory;
                        await settleDeploymentCleanup('backup_repository_directory', backupDir
                            ? () => rm(backupDir, { recursive: true, force: true }) : undefined, 'deployment.own_server.runtime.cleanup');
                        await settleDeploymentCleanup('reference_forwards', () => referenceForwards.release(), 'deployment.own_server.runtime.cleanup');
                        await settleDeploymentCleanup('folder_export', capturedSource.folderExport
                            ? () => capturedSource.folderExport!.dispose() : undefined, 'deployment.own_server.runtime.cleanup');
                        await settleDeploymentCleanup('secret_admission', admission.release
                            ? () => admission.release!() : undefined, 'deployment.own_server.runtime.cleanup');
                        await settleDeploymentCleanup('plugin_runtime_registry_lease', () => retainedLease.release(), 'deployment.own_server.runtime.cleanup');
                    },
                };
            } catch (error) {
                privateSeed.fill(0);
                await settleDeploymentCleanup('registry_config_cleanup', () => removeRegistryConfigDirectory(), 'deployment.own_server.runtime.cleanup');
                const buildDir = buildExecutionDirectory;
                await settleDeploymentCleanup('build_execution_directory', buildDir
                    ? () => rm(buildDir, { recursive: true, force: true }) : undefined, 'deployment.own_server.runtime.cleanup');
                const backupDir = backupRepositoryDirectory;
                await settleDeploymentCleanup('backup_repository_directory', backupDir
                    ? () => rm(backupDir, { recursive: true, force: true }) : undefined, 'deployment.own_server.runtime.cleanup');
                const capturedFolderExport = captured?.folderExport;
                await settleDeploymentCleanup('folder_export', capturedFolderExport
                    ? () => capturedFolderExport.dispose() : undefined, 'deployment.own_server.runtime.cleanup');
                const secretAdmissionRelease = secretAdmission?.release;
                await settleDeploymentCleanup('secret_admission', secretAdmissionRelease
                    ? () => secretAdmissionRelease() : undefined, 'deployment.own_server.runtime.cleanup');
                const activeLease = lease;
                await settleDeploymentCleanup('plugin_runtime_registry_lease', activeLease
                    ? () => activeLease.release() : undefined, 'deployment.own_server.runtime.cleanup');
                throw error;
            }
    }
    const acquireNative = async (input: Readonly<{ machineId: string; installationId: string;
        request: Readonly<{ input: Readonly<{ serverId: string }>; context: ActionExecutorContext }> }>, recheck: () => Promise<void>) => {
        const identity = readInstallationIdentityIfExistsSync();
        if (!identity || input.machineId !== host.machineId || input.installationId !== identity.installationId
            || input.request.input.serverId !== host.serverId) return refuse('target_mismatch');
        const context = input.request.context;
        const signal = context.signal && host.signal ? AbortSignal.any([context.signal, host.signal])
            : context.signal ?? host.signal ?? new AbortController().signal;
        signal.throwIfAborted();
        const authorization = context.externalActionExecutionAuthorization;
        if (authorization && !authorization.requesterAccountProjection) return refuseDeploymentAuthorization('requester_account_projection_missing');
        if (authorization && !authorization.requesterHttpProjection) return refuseDeploymentAuthorization('requester_http_projection_missing');
        if (!authorization && (context.externalActionCredential || context.rpcSessionAuthorization)) return refuseDeploymentAuthorization('requester_authorization_missing');
        let released = false;
        const assertCurrent = async () => {
            signal.throwIfAborted();
            if (released) return refuse('deployment_source_unavailable');
        };
        await host.assertInstalledCurrent?.();
        await recheck();
        const deploymentRoot = await resolveOwnServerDeploymentRootForHost(configuration.happyHomeDir, host.serverId);
        const native = createOwnServerNativeRuntime({ cwd: deploymentRoot, signal, isCurrent: () => !released });
        type ObserverScope = Readonly<{ homeServerIdentityId: string; environmentId: string }>;
        const visitEnvironmentObservers = async (scope: ObserverScope, visit: (handle: ProjectManagedServiceHandle) => void | Promise<void>) => {
            const lease = await host.acquirePluginRuntimeRegistryLease();
            try {
                for (const handle of lease.registry.projectManagedServices.listProjectServices()) {
                    if (handle.kind === 'environment' && handle.machineId === input.machineId
                        && handle.homeServerIdentityId === scope.homeServerIdentityId && handle.environmentId === scope.environmentId) {
                        await visit(handle);
                    }
                }
            } finally { await settleDeploymentCleanup('plugin_runtime_registry_lease', () => lease.release(), 'deployment.own_server.runtime.cleanup'); }
        };
        return { ...native, deploymentRoot, assertCurrent,
          async expectEnvironmentStop(scope: ObserverScope) {
            const undo: (() => void)[] = [];
            const undoExpectedStop = () => { for (const restore of undo) restore(); };
            try {
                await visitEnvironmentObservers(scope, handle => {
                    const restore = handle.expectNativeStop?.();
                    if (restore) undo.push(restore);
                });
            } catch (error) {
                undoExpectedStop();
                throw error;
            }
            return undoExpectedStop;
          },
          async releaseEnvironmentServiceReferences(scope: ObserverScope, keys: readonly MachineNativeEffectKey[]) {
            const consumers = new Set<AbortSignal>();
            await visitEnvironmentObservers(scope, handle => { consumers.add(handle.retirementSignal); });
            await releaseRemovedServiceReferenceForwards(consumers, keys);
          },
          retireEnvironmentObservers(scope: ObserverScope) {
            return visitEnvironmentObservers(scope, handle => handle.dispose());
          },
          async release() {
            if (released) return;
            released = true;
            try { await native.settleNative(); }
            finally { await readPluginExecProcessCustodyForHost(native.exec).requestStop(); }
        } };
    };
    return {
        async publishRetainedFolderSnapshot({ retained, history, builder, contentArtifactId, context }) {
            const identity = readInstallationIdentityIfExistsSync();
            if (builder.machineId !== host.machineId || !identity || builder.installationId !== identity.installationId)
                return refuse('deployment_source_unavailable');
            const { sourceIntent } = retained.content;
            if (sourceIntent.kind !== 'folder') return refuse('deployment_source_unavailable');
            const signal = host.signal && context.signal ? AbortSignal.any([host.signal, context.signal])
                : host.signal ?? context.signal ?? new AbortController().signal;
            const assertCurrent = async () => { signal.throwIfAborted(); };
            await assertCurrent();
            await host.assertInstalledCurrent?.();
            const environmentId = retained.deployment.environmentId;
            const placement = await readRootIdentity(environmentId);
            let folderExport: Awaited<ReturnType<typeof openDeploymentFolderSnapshot>> | undefined;
            const source = findOwnServerRetainedFolderSource(retained.content, builder);
            if (source) {
                try {
                    folderExport = await readRetainedFolder(environmentId, source, assertCurrent);
                } catch (error) {
                    if (readActionErrorCodeV1(error) !== 'deployment_source_unavailable') throw error;
                }
            }
            if (!source) {
                try {
                    folderExport = await readHeldFolderSnapshot(retained, sourceIntent, placement, builder, signal, assertCurrent);
                } catch (error) {
                    if (readActionErrorCodeV1(error) !== 'deployment_source_unavailable') throw error;
                }
            }
            if (!folderExport && history) {
                folderExport = await readJoinedFolderSnapshot(retained, sourceIntent, placement, history, signal, assertCurrent);
            }
            if (!folderExport) return refuse('deployment_source_unavailable');
            const captured = folderExport;
            try {
                return await publishDeploymentFolderSnapshot({
                    placement: { ...placement, deploymentId: contentArtifactId },
                    holder: { ...builder, serverId: placement.homeServerIdentityId },
                    source: captured, signal, assertCurrent,
                });
            } finally {
                await settleDeploymentCleanup('folder_export', () => captured.dispose(), 'deployment.own_server.runtime.cleanup');
            }
        },
        async prepareBackupSourceChoices({ environment: rawEnvironment, context }) {
            const environment = requireOpenedDeploymentEnvironmentForHost(rawEnvironment);
            const signal = context.signal && host.signal ? AbortSignal.any([context.signal, host.signal])
                : context.signal ?? host.signal ?? new AbortController().signal;
            signal.throwIfAborted();
            await host.assertInstalledCurrent?.();
            const identity = readInstallationIdentityIfExistsSync();
            if (!identity) return refuse('target_unavailable');
            const managedChoices = environment.targetLinks.filter(link => isManagedPostgresqlDataLinkV1(link))
                .map(link => createDeploymentManagedPostgresqlBackupSourceV1(link.targetLink.id));
            const definition = environment.content.definition;
            if (managedChoices.length > 0 && definition.kind !== 'stored' && !definition.compose) return managedChoices;
            const placement = await resolveOwnServerDeploymentIdentityForHost({ happierHomeDir: configuration.happyHomeDir,
                serverId: host.serverId, environmentId: environment.environment.id });
            const temporaryRoot = join(configuration.happyHomeDir, 'tmp', 'deployment-definition');
            await mkdir(temporaryRoot, { recursive: true, mode: 0o700 });
            const root = await mkdtemp(join(temporaryRoot, 'backup-'));
            let source: Awaited<ReturnType<ReturnType<typeof createDeploymentSourceMaterializationPort>['materialize']>> | undefined;
            let project: Pick<import('@/daemon/local/services/launch/nativeComposeLifecycle').NativeComposeEnvironmentProject,
                'reviewDefinition' | 'dispose'> | undefined;
            let native: ReturnType<typeof createOwnServerNativeRuntime> | undefined;
            let released = false;
            let capturedSource: Awaited<ReturnType<typeof readDeploymentSourceIntentForHost>> | undefined;
            try {
                const captured = capturedSource = await readDeploymentSourceIntentForHost({ host: { ...host, signal,
                    async assertAuthority() { signal.throwIfAborted(); } },
                    request: { environment, context, retainFolderExport: true, actionId: 'deployments.environments.update' } });
                const intent = captured.sourceIntent;
                const nativeOrigin = environment.targetLinks.find(item => item.targetLink.id === environment.environment.runtimeTargetLinkId)?.content?.nativeOrigin;
                const port = createDeploymentSourceMaterializationPort({ async admit() {
                    return { environmentId: environment.environment.id, environmentInstanceId: placement.environmentInstanceId,
                        deploymentId: 'definition', machineId: host.machineId, installationId: identity.installationId,
                        deploymentRoot: root, artifactDirectory: join(root, 'artifacts'), assertCurrent: captured.assertSourceCurrent,
                        ...selectDeploymentSourceMaterializationForHost(captured), ...(nativeOrigin ? { nativeOrigin } : {}) };
                } });
                source = await port.materialize({ environmentId: environment.environment.id, deploymentId: 'definition' }, { signal });
                native = createOwnServerNativeRuntime({ cwd: source.rootPath, signal, isCurrent: () => !released });
                const compose = intent.kind === 'stored' ? { path: 'compose.yaml', ...intent } : intent.compose;
                // Keeps the pre-existing uncoded failure for a Compose-less source; a coded refusal needs its own decision.
                if (!compose) throw new TypeError('Definition review requires a Compose source');
                project = createNativeComposeLifecycle({ kind: 'environmentDefinition', phase: 'build',
                    exec: native.exec, io: native.nativeIo, settleNative: native.settleNative, source,
                    sourceKind: intent.kind, files: [compose.path],
                    ...(intent.kind === 'repository' && intent.railpack !== undefined ? { railpack: intent.railpack } : {}),
                    profiles: compose.profiles, services: compose.services });
                const review = await project.reviewDefinition({ signal });
                const choices = createDeploymentLogicalBackupSourceChoicesV1(environment.content.template?.data,
                    review.services.map(service => service.name));
                const seen = new Set<string>();
                for (const service of review.services) for (const mount of service.mounts) {
                    if (mount.type !== 'volume' || !mount.source) continue;
                    const sourceId = createDeploymentVolumeBackupSourceIdV1(service.name, mount.source);
                    if (seen.has(sourceId)) continue;
                    seen.add(sourceId);
                    choices.push({ kind: 'volume', sourceId, service: service.name, volume: mount.source,
                        consistency: 'stopDuringCopy' });
                }
                return [...choices, ...managedChoices];
            } finally {
                const phase = 'deployment.own_server.runtime.cleanup';
                await settleDeploymentCleanup('native_processes', () => native?.settleNative(), phase);
                released = true;
                await settleDeploymentCleanup('compose_project', () => project?.dispose(), phase);
                await settleDeploymentCleanup('deployment_source', () => source?.abort(), phase);
                await settleDeploymentCleanup('folder_export', () => capturedSource?.folderExport?.dispose(), phase);
                await settleDeploymentCleanup('backup_review_directory', () => rm(root, { recursive: true, force: true }), phase);
            }
        },
        prepareDomainCaddy(request) {
            const telemetry = request.domain.target.kind === 'telemetry';
            const replicaNetworks = [...new Set(request.replicas.flatMap(replica => [...replica.networkNames]))];
            // A standalone collector's relay belongs on the owned alias-capable network.
            const routedNetworks = replicaNetworks.length ? replicaNetworks : telemetry ? [nativeCaddyTelemetryNetwork] : [];
            if (!telemetry && !request.replicas.length) return { status: 'unavailable', reason: 'required_fact_unavailable',
                details: { requiredFact: 'deployed_replicas' } };
            if (!routedNetworks.length) return { status: 'unavailable', reason: 'required_fact_unavailable',
                details: { requiredFact: 'replica_networks' } };
            // Workload exports select the private network, never Caddy's port.
            // No export is required for an unpublished container-network app.
            const networks = [...new Set((request.environment.ownServer?.serviceExports ?? []).filter(item =>
                item.service === request.domain.target.service && item.containerPort === request.domain.target.containerPort
                && item.exposure === 'privateNetwork').map(item => item.privateNetwork!))];
            if (networks.length > 1) return { status: 'unavailable', reason: 'private_scope_unenforceable' };
            const exposures: NativeCaddyFirewallExposure[] = [];
            // Caddy is shared: reconciling a Tunnel's network must retain the
            // public listeners/publications already serving sibling Domains.
            const servesPublicly = !request.environment.ingress || request.environment.ingress.kind === 'edgeCaddy'
                && request.environment.ingress.edgeMachineId === host.machineId;
            const startsPublic = servesPublicly || !!request.stoppedPublicBindings?.length;
            const publicIngress = startsPublic
                || request.retainedCaddy?.servers.some(server => server.tls && server.endpoints.length > 0) === true;
            if (publicIngress) exposures.push(...(request.stoppedPublicBindings ?? nativeCaddyProfile.publicPortRequirements.map(requirement => ({
                requirementId: requirement.id, exposure: requirement.exposure, protocol: requirement.protocol,
                containerPort: requirement.containerPort, hostPort: requirement.hostPort, hostAddress: request.publicAddress,
            }))));
            let candidates = request.privateNetworks.filter(network => network.state === 'ready'
                && network.interfaceName && network.networkIdentity && (!networks.length || network.networkIdentity === networks[0]));
            // Only another Machine's Caddy and telemetry need a private network here. Otherwise keep the one already served.
            if (candidates.length > 1 && !telemetry && request.environment.ingress?.kind !== 'edgeCaddy') {
                candidates = candidates.filter(network => request.retainedCaddy?.servers.some(server =>
                    server.endpoints.some(endpoint => network.addresses.includes(endpoint.hostAddress))));
            }
            if (candidates.length > 1) return { status: 'unavailable', reason: 'private_scope_unenforceable' };
            if (candidates.length) {
                const network = candidates[0]!;
                if (!network.addresses.length) return { status: 'unavailable', reason: 'required_fact_unavailable',
                    details: { requiredFact: 'private_network_addresses' } };
                const requirement = nativeCaddyProfile.portRequirement;
                exposures.push({ requirementId: requirement.id, exposure: requirement.exposure, protocol: requirement.protocol,
                    hostPort: requirement.hostPort, containerPort: requirement.containerPort,
                    hostAddress: network.addresses[0]!, networkIdentity: network.networkIdentity!,
                    providerId: 'kind' in network.provider ? network.provider.id : buildQualifiedPluginContributionKey(network.provider) });
            }
            const bindings = createNativeCaddyBindings({ originPort: nativeCaddyProfile.portRequirement.containerPort,
                exposures, privateNetworks: request.privateNetworks });
            if (bindings.status !== 'ready') return bindings;
            const input = createNativeCaddySetupInput({ daemonGroup: request.daemonGroup, daemonGroupId: request.daemonGroupId,
                rootlessDaemonUsername: request.rootlessDaemonUsername,
                routedNetworks, initialConfig: nativeCaddyProfile.initialConfig(publicIngress ? 'public' : 'private'),
                bindings: { privateBinding: bindings.privateBinding, publicBindings: bindings.publicBindings } });
            // Both owned startup seeds are exact known predecessors of each
            // other. The native file owner also accepts the exact old Software seed.
            // Live routes/certificates remain in Caddy's separate autosave state.
            const steps = createCaddyContainerSetupSteps(input, {
                previousInitialConfig: nativeCaddyProfile.initialConfig(publicIngress ? 'private' : 'public'),
            });
            return { status: 'ready', input, steps,
                async ensure({ setup, context, actionId, installationId, dockerEngineId, run, signal }) {
                    const operationId = context.operationAcceptance?.operationId ?? context.actionRequestId;
                    if (!operationId) return refuse('operation_unavailable');
                    const desired = await setup.readDesired();
                    if (desired.status !== 'ready') return refuse('required_fact_unavailable', { requiredFact: 'machine_setup_desired_state' });
                    const basis = { kind: 'setup' as const, machineId: host.machineId, desiredRevision: desired.policy.revision };
                    const elevation = { ...setup.elevation, installationId, ...resolveMachineEffectCli() };
                    return machineNativeEffectAdmission.run({ operation: { operationId, kind: actionId, signal },
                        keys: [{ kind: 'machineSetup' }, { kind: 'dockerEngine', dockerEndpoint: dockerEngineId }] }, async native => {
                        let applied: import('@happier-dev/cli-common/machineSetup').MachineSetupApplyResultV1 | undefined;
                        const elevated = await machineNativeEffectAdmission.runStage(native, () => runElevatedMachineSetupIntent({
                            machineId: host.machineId, operationId, signal, basis, steps,
                            onSetupApplied(result) { applied = result; },
                        }, { ...elevation, verifyCurrent: async () => !signal.aborted }));
                        if (elevated.outcome !== 'applied') return refuse('reasonCode' in elevated ? elevated.reasonCode : elevated.outcome, {
                            ...('recovery' in elevated && elevated.recovery ? { recovery: elevated.recovery } : {}),
                            ...('preauthorizationIssue' in elevated && elevated.preauthorizationIssue
                                ? { preauthorizationIssue: elevated.preauthorizationIssue } : {}),
                            ...('failure' in elevated && elevated.failure ? { failure: elevated.failure,
                                remedy: elevated.failure.remedy ?? (elevated.outcome === 'outcome_unknown'
                                    ? 'Inspect and reconcile Caddy setup on this Machine before retrying the Domain action.'
                                    : 'Check Caddy setup prerequisites on this Machine, including parent directories and the configured owner/group, then retry the Domain action.'),
                            } : {}),
                        });
                        if (!applied) return refuse('outcome_unknown');
                        if ((input.privateBinding || input.publicBindings?.length) && !setup.settleCaddyFirewall) return refuse('private_scope_unenforceable');
                        const setupResult = applied;
                        const result = await machineNativeEffectAdmission.runStage(native, () => ensureNativeCaddyContainer(input, { run, signal, setupResult, privateNetworks: request.privateNetworks,
                            settleBindings: async () => {
                                // This address names the ports it is about to serve; what others serve is observed.
                                if (input.privateBinding || input.publicBindings?.length) await setup.settleCaddyFirewall!({ machineId: host.machineId, installationId,
                                    operationId, basis, caddy: { privateBinding: input.privateBinding,
                                        ...(startsPublic ? { publicBindings: input.publicBindings } : {}) },
                                    caddyObservation: { privateNetworks: [...request.privateNetworks] },
                                    runNative: run, native, elevation, signal });
                            } }));
                        notifyInstalledInfrastructureDeclarationChanged(host.machineId);
                        return result;
                    });
                } };

        },
        acquire,
        acquireRetention: acquireNative,
        acquireTeardown: acquireNative,
        acquireNativeRead: acquireNative,
        acquireCandidate(request, environment) {
            return acquire({ actionId: 'deployments.deploy', context: request.context, executionRole: 'build',
                input: { serverId: host.serverId, environmentId: request.environmentId, targetLinkId: request.targetLinkId },
                ...(request.sourceIntent ? { sourceIntent: request.sourceIntent } : {}),
                ...(request.sha ? { sha: request.sha } : {}),
                stageContent: request.stageContent }, { environment, retainedFolderReceipt: request.retainedFolderReceipt, readReferenceEnvironment: request.readReferenceEnvironment,
                    readPreviewDomain: request.readPreviewDomain, readTelemetryCollectorDomain: request.readTelemetryCollectorDomain });
        },
    };
}
