import { expectedDeploymentContentOwner } from '../deploymentContentOwner';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { refuseDeploymentArtifactRead } from '@/deployments/deploymentFailure';
import { carryActionFailureDiagnostic, normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';
import axios from '@/api/client/credentialAxios';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { DeploymentBindingsSetInputV1Schema, DeploymentBindingsPreparedInputV1Schema, captureDeploymentBindingSavedSecretRevisionsV1, matchesDeploymentBindingSavedSecretCapturesV1, applyEnvironmentSecretBindingsPatchV1, keepsAuthoredDeploymentVariableBindingV1, readConflictedDeploymentVariableRemovalNamesV1,
    isManagedDeploymentDataRoleBindingPatchV1, isManagedDeploymentDataRoleBindingV1,
    isOwnServerDataRoleBindingRemovalV1, readRemovedDataRoleSecretResourcesV1 } from '@happier-dev/protocol/deployments/deploymentBindingPatchV1';
import { DeploymentEnvironmentGetResultV1Schema, DeploymentEnvironmentGetInputV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { readDeploymentManagedHostedPreviewCleanupV1 } from '@happier-dev/protocol/deployments/deploymentPreviewProvenanceV1';
import { resolveDeploymentTelemetryCapabilitiesV1 } from '@happier-dev/protocol/deployments/deploymentTelemetryV1';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { bindHomeDomainHttpRequestV1 } from '@happier-dev/protocol/actions/homeDomainHttpBinding';
import { createDeploymentEnvironmentContentArtifactIdV1, createDeploymentLinkContentArtifactIdV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { readHostAdmittedReviewedChildV1, readHostAdmittedReviewedChildRoleV1 } from '@happier-dev/protocol/actions/actionExecutor';
import { createDeploymentPreparationContentArtifactIdV1 } from '@happier-dev/protocol/deployments/deploymentCandidatePublicationV1';
import { deploymentPreparationOperationForActionV1 } from '@happier-dev/protocol/deployments/deploymentPreparationAdmissionV1';
import { DEPLOYMENT_BACKUP_BINDINGS_CHILD_ROLE_V1 } from '@happier-dev/protocol/actions/specs/deploymentPreparationScope';
import { DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1, DEPLOYMENT_DATABASE_READ_ACCESS_BINDINGS_CHILD_ROLE_V1,
    DEPLOYMENT_TELEMETRY_BINDINGS_CHILD_ROLE_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionExecutorContext, DeploymentActionIdV1, DeploymentBindingsSetInputV1 } from '@happier-dev/protocol';
type DeploymentEnvironmentGetResultV1 = ReturnType<typeof DeploymentEnvironmentGetResultV1Schema.parse>;
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol';
import { readDeploymentTargetLinkForHost } from '../readTargetLinkForHost';
import { isDeploymentEnvironmentBindingsOnlyUpdateV1, isEnvironmentSecretBindingManagedByBindingsWriterV1, readRetainedOperationalEnvironmentBindingGrantsV1, type DeploymentTargetLinkContentV1, type DeploymentTargetLinkHeaderV1, type DeploymentEnvironmentContentV1, type DeploymentOwnServerContentV1 } from '@happier-dev/deployments/contracts/v1';
import { readDeploymentEnvironmentContentForHost } from '../readEnvironmentForHost';
import { machineSecretGrantSubjectKey, type MachineSecretGrantV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { isSettledEnvironmentSecretBindingV1 } from '@happier-dev/protocol/deployments/storedAppInputV1';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { ArtifactEncryptionMaterialUnavailableError, createCredentialedAccountArtifactStore, type ArtifactRequestAuthorizationHeaders } from '@/api/artifacts/accountArtifactStore';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { readInstallationIdentityIfExistsSync } from '@/daemon/identity/store';
import type { StoredCredentials } from '@/persistence';
import { readSavedSecretMaterializerForOperation } from '@/settings/secrets/savedSecretCatalogRead';
import { createSavedSecretMaterializerFromSnapshotV1 } from '@/settings/secrets/savedSecretCatalog';
import { materializeSavedSecretReferenceBinding } from '@/settings/secrets/secretReferenceOverlay';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { readRequesterAccountActionContext, resolveRequesterSavedSecretActionCustody } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { createRequesterSettingsUnavailableError } from '@/settings/secrets/savedSecretOperationContext';
import { resolveDeploymentTeamPublisher } from '../teamPublisherForHost';
import { readRequesterDeploymentArtifactStore } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { isBackupVaultDestinationRefV1 } from '@happier-dev/protocol/plugins/contributions/backupDestinations';
import type { DeploymentBindingPreparationRequestV1, DeploymentBindingPreparationResultV1, PreparedDeploymentBindingStorageV1 } from '../createCliDeploymentActionDeps';
import { createDeploymentArtifactForHost } from '../createArtifactForHost';
import { environmentSecretMarkV1 } from '@happier-dev/protocol/deployments/environmentSecretAnchorV1';
import type { ProjectSourceRepositorySelectorV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { createEnvironmentSecretAnchorForHost, requireTargetLinkSavedForEnvironment, runningDeploymentDigestForEnvironment } from './environmentSecretAnchor';
import type { EnvironmentSecretMaterialRequestV1 } from '@happier-dev/deployments';
import { prepareEnvironmentSecretBindings, type EnvironmentSecretInstallation } from './environmentSecretBindingService';
import { createSecretRecipientProof } from './proveSecretRecipient';
import { assertDeploymentSecretInvocationCurrent, readEnvironmentSecretBindingPreparationForHost } from './readEnvironmentSecretLaunchAdmissionForHost';
import { deploymentUnavailableError, projectDeploymentFailure, readHomeStorageRefusal } from '../deploymentFailure';

const refuse = (code: string): never => { throw createActionExecuteFailureError({ ok: false, errorCode: code, error: code }); };
/**
 * Every `deployment_conflict` this phase returns precedes the Environment candidate publication in
 * `complete`; a conflict after publication comes from the Home commit in another phase.
 */
export const DEPLOYMENT_BINDINGS_PREPARE_PHASE = 'deployment.bindings.prepare';
function failure(error: unknown): ActionExecuteFailure {
    const { errorCode } = normalizeActionExecutorThrownError(error);
    return projectDeploymentFailure(errorCode, error, DEPLOYMENT_BINDINGS_PREPARE_PHASE);
}
export { captureDeploymentBindingSavedSecretRevisionsV1 } from '@happier-dev/protocol/deployments/deploymentBindingPatchV1';

/** The native data owner resolves exact service destinations before any selected secret is acquired. */
export type PrepareDataRoleBindingsForHost = (input: Readonly<{
    input: DeploymentBindingsSetInputV1;
    environment: Extract<DeploymentEnvironmentGetResultV1, { ok: true }>;
    content: DeploymentEnvironmentContentV1;
    /** The content is stored unencrypted. */
    plainContent?: true;
    previousContent: DeploymentEnvironmentContentV1;
    context: ActionExecutorContext;
    runtimeInstallations: readonly EnvironmentSecretInstallation[];
    existingGrants: readonly MachineSecretGrantV1[];
}>) => Promise<Readonly<{
    operationalDestinations: NonNullable<Parameters<typeof prepareEnvironmentSecretBindings>[0]['operationalDestinations']>;
    complete(grants: readonly MachineSecretGrantV1[]): Promise<void>;
    dispose(): Promise<void> | void;
}>>;

export type PreparePlatformBindingsForHost = (request: Readonly<{
    input: DeploymentBindingsSetInputV1; environment: Extract<DeploymentEnvironmentGetResultV1, { ok: true }>;
    content: DeploymentEnvironmentContentV1; previousContent: DeploymentEnvironmentContentV1;
    targetLink: DeploymentTargetLinkHeaderV1; linkContent: DeploymentTargetLinkContentV1; context: ActionExecutorContext;
    acknowledgeTelemetryBearer?: (source: Readonly<{ ref: string; resourceRevision: number }>) => Promise<string>;
}>) => Promise<Readonly<{ linkContent: DeploymentTargetLinkContentV1;
    telemetrySyncAcknowledgement?: PreparedDeploymentBindingStorageV1['telemetrySyncAcknowledgement'];
    providerVariables: NonNullable<PreparedDeploymentBindingStorageV1['providerVariables']>;
    completeProviderVariables?: PreparedDeploymentBindingStorageV1['completeProviderVariables'] }>>;

/** Explicit author preparation only. P40's single bindings CAS remains the sole writer. */
export function createPrepareDeploymentBindingsForHost(host: Readonly<{
    credentials: StoredCredentials;
    /** The sign-in of this computer's owner, for a Team's variables that somebody else saves here. */
    installedCredentials?: StoredCredentials;
    accountArtifacts?: ReturnType<typeof createCredentialedAccountArtifactStore>;
    serverId: string;
    serverHttpBaseUrl: string;
    machineId: string | null;
    savedSecretOperationContext?: SavedSecretOperationContextV1;
    prepareDataRoleBindings?: PrepareDataRoleBindingsForHost;
    preparePlatformBindings?: PreparePlatformBindingsForHost;
    readProjectRepository?(projectSourceId: string, context: ActionExecutorContext): Promise<ProjectSourceRepositorySelectorV1 | undefined>;
    /** The opened deployment that is running now, or null. Undefined while another one is in progress. */
    readRunningDeployment?(request: Readonly<{ environmentId: string; context: ActionExecutorContext }>): Promise<Readonly<{ content: DeploymentOwnServerContentV1 }> | null | undefined>;
    resolveRequestHeaders(context: ActionExecutorContext, actionId: DeploymentActionIdV1,
        request: Parameters<ArtifactRequestAuthorizationHeaders>[0]):
        Readonly<Record<string, string>> | null | Promise<Readonly<Record<string, string>> | null>;
}>) {
    return async (request: DeploymentBindingPreparationRequestV1):
        Promise<DeploymentBindingPreparationResultV1> => runWithServerHttpBaseUrl(host.serverHttpBaseUrl, async () => {
        let providerVariables: PreparedDeploymentBindingStorageV1['providerVariables'];
        let completeProviderVariables: PreparedDeploymentBindingStorageV1['completeProviderVariables'];
        let telemetrySyncAcknowledgement: PreparedDeploymentBindingStorageV1['telemetrySyncAcknowledgement'];
        let targetLinkContent: PreparedDeploymentBindingStorageV1['targetLinkContent'];
        let admission: Awaited<ReturnType<typeof readEnvironmentSecretBindingPreparationForHost>> | undefined;
        let dataRolePreparation: Awaited<ReturnType<PrepareDataRoleBindingsForHost>> | undefined;
        try {
            const authorization = request.context.externalActionExecutionAuthorization;
            const requester = readRequesterAccountActionContext(authorization);
            const patArtifacts = authorization && !requester ? readRequesterDeploymentArtifactStore(authorization) : null;
            // Somebody else's computer never gets an encrypted person's Settings. A Team's plain variables don't need them.
            const settingsWithheld = requester?.accountSettingsContext === null
                && authorization?.binding.actionId === DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1;
            const refuseWithheldSettings = (): never => { throw createRequesterSettingsUnavailableError('saved_secret'); };
            const { credentials, operation } = patArtifacts || settingsWithheld
                ? { credentials: host.credentials, operation: undefined }
                : resolveRequesterSavedSecretActionCustody({
                    authorization,
                    credentials: host.credentials, operationContext: host.savedSecretOperationContext,
                });
            const artifacts = patArtifacts ?? host.accountArtifacts ?? createCredentialedAccountArtifactStore(credentials);
            const input = DeploymentBindingsSetInputV1Schema.parse(request.input);
            const child = readHostAdmittedReviewedChildV1(request.context);
            const childRole = readHostAdmittedReviewedChildRoleV1(request.context, DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1, request.input);
            const telemetryChild = childRole === DEPLOYMENT_TELEMETRY_BINDINGS_CHILD_ROLE_V1;
            const databaseReadAccessChild = childRole === DEPLOYMENT_DATABASE_READ_ACCESS_BINDINGS_CHILD_ROLE_V1;
            const backupBindingsChild = childRole === DEPLOYMENT_BACKUP_BINDINGS_CHILD_ROLE_V1;
            if (('telemetryMachineId' in input && input.telemetryMachineId !== undefined || 'telemetry' in input && input.telemetry !== undefined
                || 'telemetryCollector' in input && input.telemetryCollector !== undefined
                || 'eventsPublicKey' in input && input.eventsPublicKey !== undefined) && !telemetryChild)
                return refuse('action_forbidden');
            if ('set' in input && input.set.some(binding => binding.source.kind === 'secret'
                && binding.source.ref === 'person_selects')) return refuse('client_required');
            const { context } = request;
            if (input.serverId !== host.serverId) return refuse('target_mismatch');
            const assertAuthority = () => assertDeploymentSecretInvocationCurrent(context);
            const headers = async (transport: Parameters<ArtifactRequestAuthorizationHeaders>[0],
                actionId: DeploymentActionIdV1 = request.buildMachineId || request.environmentUpdate
                    ? 'deployments.environments.update' : 'deployments.bindings.set') => {
                await assertAuthority();
                const authorized = await host.resolveRequestHeaders(context, actionId, transport);
                if (!authorized) return refuse('action_forbidden');
                return { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), ...authorized };
            };
            const storageServerId = context.externalActionExecutionAuthorization?.binding.serverIdentityId ?? host.serverId;
            const issuingAccountId = context.externalActionExecutionAuthorization?.binding.accountId ?? readAccountIdFromToken(credentials.token);
            const issuer = { homeId: storageServerId, accountId: issuingAccountId };
            const proofFor = (machineIds: readonly string[], options: Pick<Parameters<typeof createSecretRecipientProof>[0], 'ownOnly' | 'environment'>) => createSecretRecipientProof({ accountId: issuingAccountId, credentials,
                installedCredentials: host.credentials, serverId: host.serverId, serverHttpBaseUrl: host.serverHttpBaseUrl, machineIds,
                ...(authorization ? { homeId: authorization.binding.serverIdentityId } : {}), ...options,
                context, signal: context.signal });
            const readMetadata = async () => {
                const transport = getActionSpec('deployments.environments.get').serverTransport;
                if (!transport) return refuse('unsupported_action');
                const { path } = bindHomeDomainHttpRequestV1({ transport, inputSchema: DeploymentEnvironmentGetInputV1Schema,
                    input: { serverId: storageServerId, environmentId: input.environmentId } });
                const response = await axios.request<unknown>({ method: 'GET', url: `${host.serverHttpBaseUrl}${path}`,
                    headers: await headers({ method: 'GET', path }, 'deployments.environments.get'), signal: context.signal, maxRedirects: 0, validateStatus: () => true });
                await assertAuthority();
                const storageRefusal = readHomeStorageRefusal(response);
                if (storageRefusal) throw createActionExecuteFailureError(storageRefusal);
                const loaded = DeploymentEnvironmentGetResultV1Schema.parse(response.data);
                if (!loaded.ok) return refuse(loaded.error);
                if (response.status !== 200) return refuse('deployment_access_denied');
                return loaded;
            };
            const loaded = request.bindingContent?.loaded ?? await readMetadata();
            if (request.bindingContent) await assertAuthority();
            if (loaded.environment.id !== input.environmentId) return refuse('target_mismatch');
            if (!loaded.environment.capabilities.manageBindings) return refuse('deployment_access_denied');
            if (loaded.environment.revision !== input.expectedRevision) return refuse('deployment_conflict');
            const team = settingsWithheld && !('copyRestoreSeal' in input)
                ? await resolveDeploymentTeamPublisher(context, loaded.environment.owner, host.installedCredentials) : undefined;
            if (settingsWithheld && !team) return refuseWithheldSettings();
            const targetLinkId = loaded.environment.runtimeTargetLinkId;
            const runtimeLink = loaded.targetLinks.find(link => link.id === targetLinkId);
            const platformLink = runtimeLink?.source.kind === 'plugin' ? runtimeLink : undefined;
            // A reviewed read-setup child writes one managed database login: the same managed-data-role writer
            // as any other managed login, never the provider Variables writer.
            const platformBindingWrite = platformLink && !request.buildMachineId && !request.environmentUpdate && !backupBindingsChild;
            const managedPlatformBindings = platformBindingWrite && isManagedDeploymentDataRoleBindingPatchV1(input);
            const expectedOwner = expectedDeploymentContentOwner(context, loaded.environment.owner);
            const open = (id: string) => artifacts.read(id, { signal: context.signal, prepareRecipients: false,
                includeSharedAudience: false, authorizationHeaders: headers, expectedOwner,
                allowHostedDeploymentRead: context.authority !== 'account_automation' })
                // This computer's owner can't open it for them either.
                .catch(error => settingsWithheld && error instanceof ArtifactEncryptionMaterialUnavailableError ? refuseWithheldSettings() : Promise.reject(error));
            if (loaded.environment.contentArtifactId === null) return refuse('deployment_content_unavailable');
            if ('copyRestoreSeal' in input) {
                // A cross-Machine Data Move: seal the source's existing backup credential for the destination's data
                // installation through the same seal owner. Content, captures and every other grant stay unchanged.
                if (child || request.buildMachineId || request.environmentUpdate || !targetLinkId || !runtimeLink)
                    return refuse('deployment_invalid');
                const opened = readDeploymentEnvironmentContentForHost(loaded.environment, await open(loaded.environment.contentArtifactId), context);
                if (!opened.ok) return refuseDeploymentArtifactRead(opened);
                const backup = opened.content.backup;
                // The destination opens the Vault using its own repository custody.
                if (backup && !('notNeeded' in backup) && backup.ownership.environmentId === loaded.environment.id
                    && isBackupVaultDestinationRefV1(backup.destinationRef) && backup.credentialBindings.length === 0) {
                    await assertAuthority();
                    return { ok: true, environmentId: loaded.environment.id, revision: loaded.environment.revision };
                }
                const backupBindings = opened.content.bindings.filter(binding => binding.purpose === 'backupDestination');
                if (!backupBindings.length) return refuse('backup_required');
                const { machineId } = host;
                if (!machineId) return refuse('machine_not_found');
                const identity = readInstallationIdentityIfExistsSync();
                if (!identity) return refuse('secret_missing');
                admission = await readEnvironmentSecretBindingPreparationForHost({ credentials,
                    serverId: storageServerId, serverHttpBaseUrl: host.serverHttpBaseUrl, machineId,
                    installationId: identity.installationId, environmentId: input.environmentId, targetLinkId,
                    createRequestHeaders: body => headers({ method: 'POST',
                        path: `/v1/deployments/environments/${encodeURIComponent(input.environmentId)}/secret-launch-admission`, body }),
                    expectedRevision: input.expectedRevision, copyRestoreRecipient: input.copyRestoreSeal,
                    context, signal: context.signal ?? new AbortController().signal });
                const sealAdmission = admission;
                const recipient = sealAdmission.bindingPreparation.copyRestoreInstallation;
                if (recipient?.machineId !== input.copyRestoreSeal.machineId
                    || recipient.installationId !== input.copyRestoreSeal.installationId) return refuse('invalid_action_output');
                const assertSealCurrent = async () => {
                    await assertAuthority();
                    if (operation && !await operation.isCurrent(context.signal)) return refuse('action_forbidden');
                    await sealAdmission.assertCurrent();
                };
                const prepared = await prepareEnvironmentSecretBindings({ issuer, environmentId: input.environmentId,
                    ...(opened.content.secretAnchor ? { secretAnchor: opened.content.secretAnchor } : {}),
                    bindings: backupBindings, previousBindings: backupBindings, existingGrants: [],
                    recipientProof: proofFor([recipient.machineId], { ownOnly: true }),
                    runtimeInstallations: [{ ...recipient, publicKey: decodeBase64(recipient.mlDsa65PublicKey, 'base64url'),
                        xWingPublicKey: decodeBase64(recipient.xWingPublicKey, 'base64url') }],
                    ...(operation ? { materializer: async () => {
                        if (!await operation.isCurrent(context.signal)) return refuse('action_forbidden');
                        const snapshot = operation.readSnapshot();
                        if (!snapshot?.scopeKey) return refuse('client_required');
                        return (await readSavedSecretMaterializerForOperation({ expectedScopeKey: snapshot.scopeKey,
                            operationContext: operation, signal: context.signal,
                            references: backupBindings.flatMap(binding => binding.source.kind === 'secret'
                                ? [{ ref: binding.source.ref, revision: binding.source.resourceRevision }] : []) })).materializer;
                    } } : {}),
                    assertCurrent: assertSealCurrent });
                await assertSealCurrent();
                return { serverId: input.serverId, environmentId: input.environmentId, expectedRevision: input.expectedRevision,
                    contentArtifactId: loaded.environment.contentArtifactId, contentHeaderVersion: loaded.environment.contentHeaderVersion,
                    contentBodyVersion: loaded.environment.contentBodyVersion,
                    referencedSavedSecretRevisions: captureDeploymentBindingSavedSecretRevisionsV1(opened.content.bindings),
                    copyRestoreSeal: input.copyRestoreSeal, grants: prepared.grants };
            }
            const currentArtifact = request.bindingContent ? null : open(loaded.environment.contentArtifactId);
            const candidateArtifact = !request.bindingContent && 'contentArtifactId' in input
                ? input.contentArtifactId === loaded.environment.contentArtifactId ? currentArtifact : open(input.contentArtifactId)
                : null;
            const platformLinkArtifact = platformBindingWrite && !managedPlatformBindings && host.preparePlatformBindings
                ? platformLink.contentArtifactId === null ? null : open(platformLink.contentArtifactId)
                : null;
            const [currentSettled, candidateSettled, platformLinkSettled] = await Promise.allSettled([
                currentArtifact, candidateArtifact, platformLinkArtifact,
            ]);
            if (currentSettled.status === 'rejected') throw currentSettled.reason;
            if (candidateSettled.status === 'rejected') throw candidateSettled.reason;
            const currentDocument = currentSettled.value;
            const candidateDocument = candidateSettled.value;
            const current = request.bindingContent ? { ok: true as const, content: request.bindingContent.currentContent }
                : readDeploymentEnvironmentContentForHost(loaded.environment, currentDocument, context);
            if (!current.ok) return refuseDeploymentArtifactRead(current);
            const { telemetryCollector: _previousPin, ...unpinned } = current.content;
            const definition = current.content.definition;
            // Writers that own managed data-role bindings can drop inherited rows for links Home has already retired.
            // Apply the authored patch afterwards so an attempt to set a retired link still reaches admission.
            const managesDataRoleBindings = !request.buildMachineId && !request.environmentUpdate
                && (!platformBindingWrite || managedPlatformBindings);
            const retiredLinkIds = new Set(managesDataRoleBindings ? loaded.targetLinks.filter(link => link.role === 'data'
                && link.source.kind === 'plugin' && (link.deletedAtMs !== undefined || link.detachedAtMs !== undefined))
                .map(link => link.id) : []);
            const incumbentBindings = retiredLinkIds.size === 0 ? current.content.bindings : current.content.bindings.filter(binding =>
                !isManagedDeploymentDataRoleBindingV1(binding) || !retiredLinkIds.has(binding.targetLinkId));
            const candidate = request.bindingContent ? { ok: true as const, content: request.bindingContent.nextContent }
                : 'set' in input ? { ok: true as const, content: { ...(input.telemetryCollector === undefined ? current.content
                : input.telemetryCollector === null ? unpinned : { ...current.content, telemetryCollector: input.telemetryCollector }),
                ...(input.telemetry === undefined ? {} : { telemetry: input.telemetry }),
                bindings: applyEnvironmentSecretBindingsPatchV1(incumbentBindings,
                    { set: input.set, remove: input.remove }, randomUUID, {
                        railpack: definition.kind === 'repository' && definition.railpack !== undefined,
                        upgradeRetainedVariableRefs: !managedPlatformBindings,
                    }) } }
                : readDeploymentEnvironmentContentForHost({ ...input, owner: loaded.environment.owner }, candidateDocument, context);
            if (!candidate.ok) return refuseDeploymentArtifactRead(candidate);
            if ('set' in input && input.eventsPublicKey !== undefined) {
                if (input.eventsPublicKey === null) delete candidate.content.eventsPublicKey;
                else candidate.content.eventsPublicKey = input.eventsPublicKey;
            }
            if (request.environmentUpdate ? false : request.buildMachineId ? !isDeepStrictEqual(current.content.bindings, candidate.content.bindings)
                : !isDeploymentEnvironmentBindingsOnlyUpdateV1(current.content, candidate.content, telemetryChild ? 'telemetry' : 'bindings')) return refuse('deployment_invalid');
            if ('providerVariables' in input && input.providerVariables) {
                const keep = new Set(input.providerVariables.keepTheirs);
                candidate.content.bindings = candidate.content.bindings.filter(binding => keepsAuthoredDeploymentVariableBindingV1(binding, keep));
            }
            if ('set' in input && currentDocument?.encryptionMode === 'e2ee') {
                // The first save of an encrypted Environment's variables starts the value its secrets are saved for.
                // A platform target linked before that is saved again in this same step, or the value waits.
                const linkedBefore = loaded.targetLinks.some(link => link.source.kind === 'plugin' && link.deletedAtMs === undefined
                    && link.detachedAtMs === undefined && !(platformBindingWrite && !managedPlatformBindings && link.id === platformLink.id));
                const startValue = async () => {
                    const started = linkedBefore ? undefined
                        : createEnvironmentSecretAnchorForHost({ credentials, mode: 'e2ee', owner: loaded.environment.owner, environmentId: input.environmentId });
                    if (!started || !runtimeLink || platformLink) return started;
                    // The running deployment is recorded with the value. While another one is in progress, or if this can't be read here, the value waits too.
                    const running = await host.readRunningDeployment?.({ environmentId: input.environmentId, context }).catch(() => undefined);
                    return running ? { ...started, runningDeployment: runningDeploymentDigestForEnvironment(running.content) } : running === null ? started : undefined;
                };
                const secretAnchor = candidate.content.secretAnchor ?? await startValue();
                if (secretAnchor) {
                    // A person saving the variables also confirms the Project's repository. Without an answer the last one stays.
                    const repository = child && secretAnchor.repository ? undefined
                        : await host.readProjectRepository?.(loaded.environment.projectSourceId, context).catch(() => undefined);
                    context.signal?.throwIfAborted();
                    candidate.content.secretAnchor = { ...secretAnchor, ...(repository ? { repository } : {}) };
                }
            }
            const { secretAnchor } = candidate.content;
            const managedBackupLinkIds = backupBindingsChild ? [...new Set(candidate.content.bindings.flatMap(binding =>
                binding.purpose === 'backupDestination' && binding.managedTargetLinkId ? [binding.managedTargetLinkId] : []))] : [];
            const retainsManagedBackup = !backupBindingsChild && current.content.bindings.some(binding =>
                binding.purpose === 'backupDestination' && binding.managedTargetLinkId !== undefined);
            const dataRoleTargetLinkIds = [...new Set(candidate.content.bindings.filter(isManagedDeploymentDataRoleBindingV1)
                .map(binding => binding.targetLinkId))];
            let selectedCaptures = captureDeploymentBindingSavedSecretRevisionsV1(candidate.content.bindings);
            if (!request.buildMachineId && !request.environmentUpdate && 'referencedSavedSecretRevisions' in input
                && !matchesDeploymentBindingSavedSecretCapturesV1(selectedCaptures,
                input.referencedSavedSecretRevisions)) return refuse('deployment_invalid');
            const assertCurrent = async () => {
                await assertAuthority();
                if (operation && !await operation.isCurrent(context.signal)) return refuse('action_forbidden');
                await admission?.assertCurrent();
            };
            const complete = async (grants: readonly MachineSecretGrantV1[]): Promise<PreparedDeploymentBindingStorageV1> => {
                const telemetryCapabilities = resolveDeploymentTelemetryCapabilitiesV1(candidate.content.telemetry);
                if ('contentArtifactId' in input) return { ...input, telemetryCapabilities, referencedSavedSecretRevisions: selectedCaptures, grants };
                // Authored changes join the same private candidate and sole server CAS
                // after current resource/installation custody has settled.
                await assertCurrent();
                const binding = context.externalActionExecutionAuthorization?.binding;
                const bindingsChild = child?.actionId === DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1;
                const artifactId = !binding ? undefined
                    // An Environment-creating root's own bindings child publishes an id bound to that invocation.
                    : bindingsChild && child.role !== 'backup.bindings' && deploymentPreparationOperationForActionV1(binding.actionId) === 'create'
                        ? createDeploymentPreparationContentArtifactIdV1(binding, 'bindings')
                    : binding.actionId === DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1 || bindingsChild
                        && (child.role === 'backup.bindings' || child.role === 'template.bindings' || telemetryChild || databaseReadAccessChild)
                        ? createDeploymentEnvironmentContentArtifactIdV1({ ...binding, actionId: DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1,
                            environmentId: input.environmentId }) : undefined;
                const created = await createDeploymentArtifactForHost({ artifacts: team?.artifacts ?? artifacts, owner: loaded.environment.owner, projectSourceId: loaded.environment.projectSourceId,
                    environmentId: input.environmentId, assertCurrent,
                    ...(artifactId ? { publication: 'create' as const } : {}),
                    content: { ...(artifactId ? { artifactId } : {}),
                        header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: candidate.content.name },
                        body: JSON.stringify(candidate.content), signal: context.signal, beforeWrite: assertCurrent,
                        ...(team?.content ?? { authorizationHeaders: headers }) } });
                await assertCurrent();
                return { ...DeploymentBindingsPreparedInputV1Schema.parse({ serverId: input.serverId,
                    environmentId: input.environmentId, expectedRevision: input.expectedRevision,
                    ...(input.telemetryMachineId === undefined ? {} : { telemetryMachineId: input.telemetryMachineId }),
                    ...(databaseReadAccessChild ? {} : { telemetryCapabilities }),
                    ...('set' in input && input.eventsPublicKey
                        ? { eventsPublicKeyHash: createHash('sha256').update(input.eventsPublicKey).digest('hex') } : {}),
                    contentArtifactId: created.artifactId, contentHeaderVersion: created.revision.headerVersion,
                    contentBodyVersion: created.revision.bodyVersion, referencedSavedSecretRevisions: selectedCaptures }), grants };
            };
            if (platformBindingWrite && !managedPlatformBindings) {
                if (!host.preparePlatformBindings) return refuse('unsupported_action');
                if (readRetainedOperationalEnvironmentBindingGrantsV1({ previousBindings: current.content.bindings,
                    bindings: candidate.content.bindings, existingGrants: [], writer: 'variables' }) === null) return refuse('deployment_invalid');
                if (platformLinkSettled.status === 'rejected') throw platformLinkSettled.reason;
                const opened = readDeploymentTargetLinkForHost(platformLink, platformLinkSettled.value, context,
                    { id: input.environmentId, owner: loaded.environment.owner });
                if (!opened.ok) return refuseDeploymentArtifactRead(opened);
                requireTargetLinkSavedForEnvironment(current.content.secretAnchor,
                    { targetLink: platformLink, content: opened.content, savedFor: opened.savedFor });
                if (team) {
                    // The provider changes before the content is saved, so what would refuse the save has to come first.
                    if (candidate.content.bindings.some(binding => binding.purpose === 'variable' && binding.source.kind === 'secret')) return refuseWithheldSettings();
                    await team.requireCreation();
                }
                const synchronized = await host.preparePlatformBindings({ input, environment: loaded, content: candidate.content,
                    previousContent: current.content, targetLink: platformLink, linkContent: opened.content, context,
                    ...(telemetryChild ? { async acknowledgeTelemetryBearer(source: Readonly<{ ref: string; resourceRevision: number }>) {
                        const expectedScopeKey = operation ? operation.readSnapshot()?.scopeKey : resolveAccountSettingsScopeKey(credentials);
                        if (!expectedScopeKey) return refuse('client_required');
                        await assertCurrent();
                        const reference = { ref: source.ref, revision: source.resourceRevision };
                        const { materializer } = await readSavedSecretMaterializerForOperation({ expectedScopeKey,
                            operationContext: operation, signal: context.signal, references: [reference] });
                        const bearer = materializeSavedSecretReferenceBinding({ requirementName: source.ref, binding: reference,
                            materializer, exactReference: true });
                        if (bearer == null) return refuse('secret_missing');
                        return createHash('sha256').update(bearer).digest('hex');
                    } } : {}) });
                providerVariables = synchronized.providerVariables;
                if ('set' in input && providerVariables.failures.length) {
                    const managedPreview = readDeploymentManagedHostedPreviewCleanupV1(loaded.environment, platformLink, opened.content);
                    const retainPrevious = managedPreview
                        // A preview push retries failed writes with the previous authored state.
                        ? new Set(providerVariables.failures.map(failure => failure.key))
                        : readConflictedDeploymentVariableRemovalNamesV1(providerVariables.failures,
                            input.remove.filter(binding => binding.purpose === 'variable').map(binding => binding.name),
                            candidate.content.bindings);
                    if (retainPrevious.size > 0) {
                        candidate.content.bindings = [
                            ...candidate.content.bindings.filter(binding => binding.purpose !== 'variable' || !retainPrevious.has(binding.name)),
                            ...current.content.bindings.filter(binding => binding.purpose === 'variable' && retainPrevious.has(binding.name)),
                        ];
                        selectedCaptures = captureDeploymentBindingSavedSecretRevisionsV1(candidate.content.bindings);
                    }
                }
                telemetrySyncAcknowledgement = synchronized.telemetrySyncAcknowledgement;
                completeProviderVariables = synchronized.completeProviderVariables;
                const binding = context.externalActionExecutionAuthorization?.binding;
                const artifactId = binding && (binding.actionId === DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1 || telemetryChild)
                    ? createDeploymentLinkContentArtifactIdV1({ ...binding, actionId: DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1,
                        deploymentLinkAdmission: { environmentId: input.environmentId } }) : undefined;
                const createTargetLinkArtifact = () => createDeploymentArtifactForHost({ artifacts: team?.artifacts ?? artifacts, owner: loaded.environment.owner, projectSourceId: loaded.environment.projectSourceId,
                    environmentId: input.environmentId, assertCurrent, ...(secretAnchor ? { secretMark: environmentSecretMarkV1(secretAnchor, 'target') } : {}),
                    ...(artifactId ? { publication: 'create' as const } : {}), content: { ...(artifactId ? { artifactId } : {}),
                        header: { kind: DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, title: candidate.content.name },
                        body: JSON.stringify(synchronized.linkContent), signal: context.signal, beforeWrite: assertCurrent, ...(team?.content ?? { authorizationHeaders: headers }) } });
                if (dataRoleTargetLinkIds.length === 0) {
                    const [linkResult, completedResult] = await Promise.allSettled([createTargetLinkArtifact(), complete([])]);
                    if (linkResult.status === 'rejected') throw linkResult.reason;
                    if (completedResult.status === 'rejected') throw completedResult.reason;
                    const created = linkResult.value;
                    targetLinkContent = { targetLinkId: platformLink.id,
                        expectedTargetLinkRevision: platformLink.revision, contentArtifactId: created.artifactId,
                        contentHeaderVersion: created.revision.headerVersion, contentBodyVersion: created.revision.bodyVersion };
                    return { ...completedResult.value, providerVariables, targetLinkContent,
                        ...(completeProviderVariables ? { completeProviderVariables } : {}),
                        ...(telemetrySyncAcknowledgement ? { telemetrySyncAcknowledgement } : {}) };
                }
                const created = await createTargetLinkArtifact();
                targetLinkContent = { targetLinkId: platformLink.id,
                    expectedTargetLinkRevision: platformLink.revision, contentArtifactId: created.artifactId,
                    contentHeaderVersion: created.revision.headerVersion, contentBodyVersion: created.revision.bodyVersion };
            }
            if (!request.buildMachineId && !request.environmentUpdate && !child
                && 'set' in input && input.set.length === 0 && input.remove.length > 0
                && input.remove.every(binding => binding.purpose === 'dataRole' && 'service' in binding)
                && runtimeLink?.source.kind === 'host' && runtimeLink.targetKind === 'ownServer'
                && dataRoleTargetLinkIds.length === 0) {
                const removed = readRemovedDataRoleSecretResourcesV1(
                    captureDeploymentBindingSavedSecretRevisionsV1(current.content.bindings), selectedCaptures);
                if (removed && isOwnServerDataRoleBindingRemovalV1(current.content.bindings, candidate.content.bindings, removed)) {
                    return { ...await complete([]), retainGrantsForOwnServerDataRoleRemoval: true };
                }
            }
            if (candidate.content.bindings.length === 0 && current.content.bindings.length === 0) {
                await assertAuthority();
                return await complete([]);
            }
            // References can be authored before placement. The shared binding owner
            // decides which uses need a destination; no secret is acquired without one.
            if (!targetLinkId && !loaded.environment.buildMachineId && !request.buildMachineId
                && dataRoleTargetLinkIds.length === 0 && managedBackupLinkIds.length === 0 && !retainsManagedBackup) {
                const prepared = await prepareEnvironmentSecretBindings({ issuer, environmentId: input.environmentId, secretAnchor,
                    bindings: candidate.content.bindings, previousBindings: current.content.bindings,
                    runtimeInstallations: [], existingGrants: [], assertCurrent });
                return await complete(prepared.grants);
            }
            if (targetLinkId && !runtimeLink)
                throw deploymentUnavailableError('deployment.bindings.prepare.target_link', 'not_found');
            const { machineId } = host;
            if (!machineId) return refuse('machine_not_found');
            const identity = readInstallationIdentityIfExistsSync();
            if (!identity) return refuse('secret_missing');
            admission = await readEnvironmentSecretBindingPreparationForHost({ credentials,
                serverId: storageServerId, serverHttpBaseUrl: host.serverHttpBaseUrl, machineId,
                installationId: identity.installationId, environmentId: input.environmentId,
                ...(targetLinkId ? { targetLinkId } : {}),
                createRequestHeaders: body => headers({ method: 'POST',
                    path: `/v1/deployments/environments/${encodeURIComponent(input.environmentId)}/secret-launch-admission`, body }),
                expectedRevision: input.expectedRevision, ...(request.buildMachineId ? { buildMachineId: request.buildMachineId } : {}),
                ...(request.environmentUpdate ? { environmentUpdate: true } : {}),
                domainIds: request.environmentUpdate || managedPlatformBindings ? [] : [...new Set([...candidate.content.bindings, ...current.content.bindings].flatMap(binding =>
                    binding.purpose === 'domainCredential' ? [binding.domainId] : []))],
                dataRoleTargetLinkIds: [...new Set([...dataRoleTargetLinkIds, ...managedBackupLinkIds])],
                context, signal: context.signal ?? new AbortController().signal });
            const retainedAdmission = admission;
            const writer = managedPlatformBindings ? 'managedDataRoles' : request.environmentUpdate ? 'environment'
                : backupBindingsChild ? 'backupBindings' : retainsManagedBackup ? 'bindings' : undefined;
            const retainedOperationalGrants = writer
                ? readRetainedOperationalEnvironmentBindingGrantsV1({ previousBindings: current.content.bindings,
                    bindings: candidate.content.bindings, existingGrants: retainedAdmission.grants, writer }) : [];
            if (retainedOperationalGrants === null) return refuse('deployment_invalid');
            if (retainedAdmission.bindingPreparation.buildInstallation?.machineId !== loaded.environment.buildMachineId
                || request.buildMachineId && retainedAdmission.bindingPreparation.proposedBuildInstallation?.machineId !== request.buildMachineId) {
                return refuse('deployment_conflict');
            }
            const scopedBindings = (bindings: DeploymentEnvironmentContentV1['bindings']) => writer
                ? bindings.filter(binding => isEnvironmentSecretBindingManagedByBindingsWriterV1(binding, writer)) : bindings;
            const preparedBindings = scopedBindings(candidate.content.bindings);
            const previousBindings = scopedBindings(current.content.bindings);
            const variableSave = operation && 'set' in input && !child && !request.bindingContent
                && !request.buildMachineId && !request.environmentUpdate
                && runtimeLink?.source.kind === 'host' && runtimeLink.targetKind === 'ownServer';
            const writtenVariables = variableSave
                ? input.set.flatMap(binding => binding.purpose === 'variable' && 'phase' in binding && binding.source.kind === 'secret'
                    && isSettledEnvironmentSecretBindingV1(binding) ? [binding] : [])
                : undefined;
            const materializer = operation ? async (requests: readonly EnvironmentSecretMaterialRequestV1[]) => {
                if (!await operation.isCurrent(context.signal)) return refuse('action_forbidden');
                const snapshot = operation.readSnapshot();
                if (!snapshot?.scopeKey) return refuse('client_required');
                const cached = variableSave ? createSavedSecretMaterializerFromSnapshotV1(snapshot, { operationContext: operation }) : null;
                const references = cached ? requests.flatMap(({ source, missingGrant }) => {
                    // Authenticated non-vault content at this revision can already use its retained grant.
                    if (!missingGrant && cached.matchesSharedResourceRevision(source.ref, source.resourceRevision)) {
                        const material = cached.resolveContent(source.ref);
                        if (material.status === 'ready' && !(material.content.v === 2 && material.content.source.kind === 'external')) return [];
                    }
                    return [{ ref: source.ref, revision: source.resourceRevision }];
                }) : requests.map(({ source }) => ({ ref: source.ref, revision: source.resourceRevision }));
                if (cached && references.length === 0) return cached;
                const admitted = await readSavedSecretMaterializerForOperation({ expectedScopeKey: snapshot.scopeKey,
                    operationContext: operation, signal: context.signal, references });
                return admitted.materializer;
            } : patArtifacts ? async () => refuse('client_required') : settingsWithheld ? async () => refuseWithheldSettings() : undefined;
            const decodeInstallation = (installation: typeof retainedAdmission.bindingPreparation.runtimeInstallations[number]) => ({
                ...installation, publicKey: decodeBase64(installation.mlDsa65PublicKey, 'base64url'),
                xWingPublicKey: decodeBase64(installation.xWingPublicKey, 'base64url'),
            });
            const buildInstallation = retainedAdmission.bindingPreparation.proposedBuildInstallation
                ?? retainedAdmission.bindingPreparation.buildInstallation;
            const domainDestinations = retainedAdmission.bindingPreparation.domainDestinations;
            const decodedDomainDestinations = domainDestinations ? { status: domainDestinations.status,
                domains: domainDestinations.domains.map(domain => ({ domainId: domain.domainId,
                    installations: domain.installations.map(decodeInstallation) })) } : undefined;
            const controllerInstallation = retainedAdmission.bindingPreparation.controllerInstallation;
            const managedBackupInstallations = controllerInstallation && managedBackupLinkIds.length > 0
                ? new Map(managedBackupLinkIds.map(id => [id, decodeInstallation(controllerInstallation)])) : undefined;
            const managedDataRoleDestinations = controllerInstallation
                ? [...preparedBindings, ...previousBindings].flatMap(binding => binding.purpose === 'dataRole'
                    && 'targetLinkId' in binding && dataRoleTargetLinkIds.includes(binding.targetLinkId)
                    ? [{ binding, installations: [decodeInstallation(controllerInstallation)] }] : []) : [];
            if (!request.environmentUpdate && [...preparedBindings, ...previousBindings].some(binding =>
                binding.purpose === 'dataRole' && 'service' in binding) && host.prepareDataRoleBindings) {
                dataRolePreparation = await host.prepareDataRoleBindings({ input, environment: loaded, content: candidate.content,
                    ...(currentDocument?.encryptionMode === 'plain' ? { plainContent: true as const } : {}),
                    previousContent: current.content, context,
                    runtimeInstallations: retainedAdmission.bindingPreparation.runtimeInstallations.map(decodeInstallation),
                    existingGrants: retainedAdmission.grants });
            }
            const operationalDestinations = [...(dataRolePreparation?.operationalDestinations ?? []), ...managedDataRoleDestinations];
            const { bindingPreparation } = retainedAdmission;
            const recipientProof = proofFor([...bindingPreparation.runtimeInstallations, ...(buildInstallation ? [buildInstallation] : []),
                ...(controllerInstallation ? [controllerInstallation] : []),
                ...(domainDestinations?.domains.flatMap(domain => domain.installations) ?? []),
                ...operationalDestinations.flatMap(destination => destination.installations)].map(item => item.machineId),
                { environment: { id: input.environmentId, content: current.content } });
            const prepared = await prepareEnvironmentSecretBindings({ issuer, environmentId: input.environmentId, secretAnchor,
                bindings: preparedBindings, previousBindings, recipientProof,
                runtimeInstallations: retainedAdmission.bindingPreparation.runtimeInstallations.map(decodeInstallation),
                ...(managedBackupInstallations ? { managedBackupInstallations } : {}),
                ...(buildInstallation ? { buildInstallation: decodeInstallation(buildInstallation) } : {}),
                ...(decodedDomainDestinations ? { domainDestinations: decodedDomainDestinations } : {}),
                ...(operationalDestinations.length ? { operationalDestinations } : {}),
                ...(request.buildMachineId ? { previousDestinations: {
                    runtimeInstallations: retainedAdmission.bindingPreparation.runtimeInstallations.map(decodeInstallation),
                    ...(decodedDomainDestinations ? { domainDestinations: decodedDomainDestinations } : {}),
                    ...(operationalDestinations.length ? { operationalDestinations } : {}),
                    ...(retainedAdmission.bindingPreparation.buildInstallation
                        ? { buildInstallation: decodeInstallation(retainedAdmission.bindingPreparation.buildInstallation) } : {}),
                } } : {}),
                existingGrants: retainedAdmission.grants, refreshEarlierGrants: Boolean(variableSave), writtenVariables, materializer, assertCurrent });
            if (!matchesDeploymentBindingSavedSecretCapturesV1(writer
                ? captureDeploymentBindingSavedSecretRevisionsV1(preparedBindings) : selectedCaptures,
                prepared.referencedSavedSecretRevisions)) return refuse('deployment_invalid');
            const grants = new Map([...prepared.grants, ...retainedOperationalGrants]
                .map(grant => [machineSecretGrantSubjectKey(grant), grant]));
            if (dataRolePreparation) await team?.requireCreation();
            await dataRolePreparation?.complete([...grants.values()]);
            const secretRecipients = recipientProof.recipients();
            const confirmed = await recipientProof.confirmed();
            if (confirmed) candidate.content.confirmedSecretRecipients = confirmed;
            return { ...await complete([...grants.values()]), ...(providerVariables ? { providerVariables } : {}),
                ...(secretRecipients.length ? { secretRecipients } : {}),
                ...(targetLinkContent ? { targetLinkContent } : {}),
                ...(completeProviderVariables ? { completeProviderVariables } : {}),
                ...(telemetrySyncAcknowledgement ? { telemetrySyncAcknowledgement } : {}) };
        } catch (error) {
            const result = failure(request.context.signal?.aborted ? { code: 'cancelled' } : error);
            return providerVariables ? carryActionFailureDiagnostic({ ...result, effectAttempted: true, details: { providerVariables } }, result) : result;
        }
        finally { try { await dataRolePreparation?.dispose(); } finally { admission?.release(); } }
    });
}
