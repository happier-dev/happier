import type { ConnectedServicesDefaultUnavailableDetailsV1 } from '@happier-dev/protocol/connect/connectedServiceUxDiagnostics';
import { readNonBlankOpaqueIdentifier } from '@happier-dev/protocol/strings/opaqueIdentifier';
import { isAbsolute } from 'node:path';
import { resolveNativeResumeFileHintFromSessionMetadata } from '@happier-dev/agents';
import { readAgentSurfaceRuntimeDescriptorV1ForAgentFromSessionMetadata } from '@happier-dev/agents/runtime/identity/readAgentSurfaceRuntimeDescriptorV1';
import { findCatalogEntry } from '@/agent/catalog/registry';
import { readAgentCatalogSnapshot } from '@/agent/catalog/snapshot';
import { isCustomAcpAgentContributionIdentityV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { isSessionResumeSupported } from '@/session/runtime/resumeSupport';
import type { CatalogAgentId } from '@/agent/catalog/ids';
import { logger } from '@/ui/logger';
import type { TeamCredentialLaunchFailureCode, TeamCredentialLaunchFailurePhase } from '@/session/services/sessionTeamCredentialLaunchError';

import type {
    SpawnSessionOptions,
    SpawnSessionResult,
} from '@/session/shared/spawnSessionContract';
import { readCanonicalSpawnRuntimeSelection } from '@/rpc/handlers/spawnRuntimeSelection';
import {
    SPAWN_SESSION_ERROR_CODES,
    projectSpawnValidationFailure,
} from '@/session/shared/spawnSessionContract';
import {
    PersistedProviderResumeBindingError,
    readPersistedProviderResumeState,
} from '@/providers/lifecycle/readPersistedResumeSelection';
import { resolveSpawnBackendIdentity } from '../spawn/resolveSpawnBackendIdentity';
import type { DaemonSpawnHooks } from '@/daemon/spawnHooks';
import { resolveDaemonStartupSourceFromEnv } from '@/daemon/ownership/daemonOwnershipMetadata';
import { resolveDarwinBackgroundServiceSpawnDirectoryFailure } from '../spawn/resolveDarwinBackgroundServiceSpawnDirectoryFailure';
import { applyInitialTranscriptAfterSeqToAttachPayload } from '../sessionEncryption/applyInitialTranscriptAfterSeqToAttachPayload';
import { buildProviderSpawnErrorResult } from '../spawn/buildProviderSpawnErrorResult';
import { AcpCatalogUnavailableError, resolveConfiguredAcpBackendFromAccountSettings } from '@/agent/acp/catalog/configured/resolveBackend';
import type { AcpCatalogSnapshotV1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { resolvePreparedSessionDirectory } from './resolvePreparedSessionDirectory';
import { CliAccountModeDowngradeUnverifiedError, projectAccountModeRefusalLaunchError } from '@/api/client/accountModeAdmission';
import { resolveSessionMemoryCeilingBytes } from '../platform/linux/sessionMemoryCeiling';
import {
    resolveColdSessionRuntimeSnapshot,
    type ReadRetainedPreset,
    type RetainedPresetLaunch,
} from '../sessions/runtimeSnapshot/resolveSessionRuntimeSnapshot';
import { projectSessionOwnerCompatibilityViewV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { readSessionSpawnModelChoice } from '@happier-dev/protocol/actions/executor/sessionSpawn';
import { readAgentDefaultModelSelectionV1 } from '@happier-dev/protocol/providers/selection/v1';
import {
    ConnectedServicesDefaultUnavailableError,
    createCredentialsSpawnConnectedServicesTeamResourceCatalogResolver,
    resolveSessionSpawnConnectedServicesDefaultsPayload,
} from '@/session/services/spawnConnectedServicesDefaults';
import { mergeSessionTeamCredentialBindingIntents, readTeamCredentialProviderModelSelection } from '@happier-dev/protocol/teams/credentials/sessionBindingIntentV1';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { readRetainedSessionPlacement } from '@/session/creation/retainedSessionPlacement';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { applyMoveRecapOnResume, SessionMoveRecapUnavailableError } from '@/daemon/sessions/moveRecap';
import { isCustodianMachineAdmission } from '@/daemon/lifecycle/requesterWorkAttribution';
import { readDirectSessionPlacementRefusal } from '@/daemon/agentIsolation/sessionPreparation';

/**
 * A requested Agent that is not installed in the current catalog is an invalid
 * spawn request, reported through the existing spawn error vocabulary rather
 * than as an escaping `CatalogAgentNotInstalledError`.
 */
function buildAgentNotInstalledSpawnErrorResult(agentId: string): SpawnSessionResult {
    return {
        type: 'error',
        errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
        errorMessage: `Agent '${agentId}' is not installed or unavailable in the current Agent catalog`,
    };
}

type BackendIdentitySuccess = Extract<
    Awaited<ReturnType<typeof resolveSpawnBackendIdentity>>,
    { ok: true }
>;

export type PreparedExecuteSpawnSessionRequest = Readonly<{
    memoryHighBytes: number | null;
    connectedServicesDefaultWarning?: ConnectedServicesDefaultUnavailableDetailsV1;
    normalizedExistingSessionId: string;
    effectiveResume: string;
    candidatePersistedSessionFile?: string | null;
    effectiveBackendTargetV2: BackendIdentitySuccess['effectiveBackendTargetV2'];
    effectiveAgentTarget: BackendIdentitySuccess['effectiveAgentTarget'];
    sessionAttachPayload: BackendIdentitySuccess['sessionAttachPayload'];
    replacementContinuation?: BackendIdentitySuccess['replacementContinuation'];
    admittedPreset?: NonNullable<SpawnSessionOptions['sessionCreationCorrespondence']>['recipe']['admittedPresetSecretBindingsV1'];
    retainedPresetLaunch?: RetainedPresetLaunch;
    retainedInPlaceWorkspace?: NonNullable<SpawnSessionOptions['sessionCreationCorrespondence']>['recipe']['inPlaceWorkspace'];
    /** Handed off out of its managed target: record that once it runs in its new place. */
    leavesPlacement?: true;
    readExistingSessionMetadata?: () => Readonly<Record<string, unknown>> | null;
    catalogAgentId: CatalogAgentId | null;
    sessionModeDescriptor?: import('@happier-dev/agents').AgentSessionModeDescriptor | null;
    daemonSpawnHooks: DaemonSpawnHooks | null;
    environmentVariablesValidation: Readonly<{
        ok: true;
        env: Record<string, string>;
    }>;
    persistedProviderResumeState: ReturnType<typeof readPersistedProviderResumeState>;
}> & Pick<
    SpawnSessionOptions,
    | 'directory'
    | 'directoryKind'
    | 'managedTargetPlacement'
    | 'sessionCreationTag'
    | 'sessionCreationCorrespondence'
    | 'sessionId'
    | 'existingSessionId'
    | 'profileId'
    | 'permissionMode'
    | 'permissionModeUpdatedAt'
    | 'agentModeId'
    | 'agentModeUpdatedAt'
    | 'modelSelection'
    | 'runtimeDescriptorV1'
    | 'connectedServices'
    | 'connectedServicesUpdatedAt'
    | 'connectedServiceMaterializationIdentityV1'
    | 'teamCredentialBindings'
>;

export type PrepareExecuteSpawnSessionRequestInput = Readonly<{
    /** This computer. */
    machineId?: string;
    signal?: AbortSignal;
    readMachineResourcesPolicy?: import('@/processes/toolIdleTimeouts').MachineResourcesPolicyReader;
    options: SpawnSessionOptions;
    admittedExistingSessionDetail?: Parameters<typeof resolveSpawnBackendIdentity>[0]['admittedExistingSessionDetail'];
    /** Account snapshot admitted by the daemon caller; never read from ambient UI/global state. */
    accountSettings?: Readonly<Record<string, unknown>>;
    /** The credentials only carry this launch; their Account's connected defaults are not the starter's. */
    omitConnectedServiceDefaults?: boolean;
    /** Profile body already opened from the requester's signed, Session-only start. */
    admittedScopedProfile?: import('@happier-dev/protocol/profiles/read').AiLaunchProfile;
    acpCatalogSnapshot?: AcpCatalogSnapshotV1;
    /** The captured Account caller owns async hydration and custody, not this admission projection. */
    readAcpCatalogSnapshot?(): Promise<AcpCatalogSnapshotV1>;
    readRetainedPreset?: ReadRetainedPreset;
    credentials: NonNullable<Parameters<typeof resolveSpawnBackendIdentity>[0]['credentials']>;
    operationContext?: SavedSecretOperationContextV1;
    readMachineMetadataSnapshot?(): import('@happier-dev/protocol/machines/machineMetadataFieldV1').MachineMetadataFieldReadV1;
    agentIsolation?: Pick<import('../agentIsolation/agentIsolationLaunchPolicy').HostAgentIsolationLaunchContext, 'awaitReadable'>;
}>;

export async function prepareExecuteSpawnSessionRequest(
    params: Readonly<{
        request: PrepareExecuteSpawnSessionRequestInput;
        onTeamCredentialRefusal?: (refusal: Readonly<{
            code: TeamCredentialLaunchFailureCode; phase: TeamCredentialLaunchFailurePhase;
        }>) => void;
        validateEnvVarRecordStrict: (value: unknown) => Readonly<
            | {
                ok: true;
                env: Record<string, string>;
            }
            | {
                ok: false;
                error: string;
            }
        >;
    }>,
): Promise<PreparedExecuteSpawnSessionRequest | SpawnSessionResult> {
    const requested = params.request.options;
    const hostPreset = requested.spawnActionContext?.admittedPresetSecretBindingsV1;
    if (requested.profileId && !readNonBlankOpaqueIdentifier(requested.existingSessionId)
        && !requested.nativeForkSource && !(requested.resume && requested.spawnActionContext) && !hostPreset
        && params.request.admittedScopedProfile?.id !== requested.profileId) {
        return projectSpawnValidationFailure('invalid_params', 'A fresh Preset start requires Session start admission.');
    }
    let options = requested;
    if (requested.sessionCreationCorrespondence?.recipe.admittedPresetSecretBindingsV1) {
        const { admittedPresetSecretBindingsV1: _untrustedReferences, ...recipe } = requested.sessionCreationCorrespondence.recipe;
        options = {
            ...requested,
            sessionCreationCorrespondence: {
                ...requested.sessionCreationCorrespondence,
                recipe: { ...recipe, ...(hostPreset ? { admittedPresetSecretBindingsV1: hostPreset } : {}) },
            },
        };
    }
    const environmentVariableCount = options.environmentVariables && typeof options.environmentVariables === 'object'
        ? Object.keys(options.environmentVariables as Record<string, unknown>).length
        : 0;
    const environmentVariablesValidation = params.validateEnvVarRecordStrict(options.environmentVariables);
    logger.debugLargeJson('[DAEMON RUN] Preparing session spawn', {
        approvedNewDirectoryCreation: options.approvedNewDirectoryCreation,
        hasSessionId: typeof options.sessionId === 'string' && options.sessionId.trim().length > 0,
        hasExistingSessionId: typeof options.existingSessionId === 'string'
            && options.existingSessionId.trim().length > 0,
        hasMachineId: typeof options.machineId === 'string' && options.machineId.trim().length > 0,
        hasBackendTarget: options.backendTarget !== undefined,
        hasAgentTarget: options.agentTarget !== undefined,
        hasProfileId: typeof options.profileId === 'string' && options.profileId.trim().length > 0,
        hasInitialTranscriptAfterSeq: typeof options.initialTranscriptAfterSeq === 'number',
        hasResume: typeof options.resume === 'string' && options.resume.trim().length > 0,
        hasWindowsRemoteSessionLaunchMode: options.windowsRemoteSessionLaunchMode !== undefined,
        hasWindowsRemoteSessionConsole: options.windowsRemoteSessionConsole !== undefined,
        environmentVariableCount,
        environmentVariablesValid: environmentVariablesValidation.ok,
    });

    if (!environmentVariablesValidation.ok) {
        return {
            type: 'error',
            errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_ENVIRONMENT_VARIABLES,
            errorMessage: environmentVariablesValidation.error,
        };
    }

    const {
        sessionId,
        resume,
        existingSessionId,
        agentTarget,
        backendTarget,
    } = options;
    const normalizedResume = readNonBlankOpaqueIdentifier(resume) ?? '';

    const backendIdentityResolution = await resolveSpawnBackendIdentity({
        existingSessionId: typeof existingSessionId === 'string' ? existingSessionId : '',
        resume: normalizedResume,
        observedRespawnVendorResumeId: options.observedRespawnVendorResumeId,
        sessionEncryptionMode: options.sessionEncryptionMode,
        agentTarget,
        backendTarget,
        credentials: params.request.credentials,
        ...(params.request.signal ? { signal: params.request.signal } : {}),
        admittedExistingSessionDetail: params.request.admittedExistingSessionDetail,
        ...(options.admittedPendingSessionAttach ? { admittedPendingSessionAttach: options.admittedPendingSessionAttach } : {}),
    });
    if (!backendIdentityResolution.ok) {
        return backendIdentityResolution.error;
    }

    const {
        normalizedExistingSessionId,
        effectiveBackendTargetV2,
        effectiveAgentTarget,
        catalogAgentId,
        existingSessionWorkspacePath,
    } = backendIdentityResolution;
    let { effectiveResume, sessionAttachPayload, ownerMetadata } = backendIdentityResolution;
    if (sessionAttachPayload && ownerMetadata?.history?.moveRecapV1) {
        try {
            const moved = await applyMoveRecapOnResume({ credentials: params.request.credentials, sessionId: normalizedExistingSessionId,
                ownerMetadata, machineId: params.request.machineId, resume: effectiveResume, attach: sessionAttachPayload });
            effectiveResume = moved.resume;
            sessionAttachPayload = moved.attach;
            ownerMetadata = moved.attach.snapshot?.ownerMetadata ?? ownerMetadata;
        } catch (error) {
            if (!(error instanceof SessionMoveRecapUnavailableError)) throw error;
            return projectSpawnValidationFailure(error.code, error.message);
        }
    }
    const retainedRecipe = ownerMetadata?.system?.sessionCreationCorrespondenceV1?.recipe;
    // Only a handoff this Machine prepared takes a Session out of its sandbox. Whoever may open the Session may not
    // choose to run it on this Machine, so another folder in the request is ignored and it goes on where it worked.
    const staysPlaced = retainedRecipe !== undefined && !retainedRecipe.inPlaceWorkspace && options.handoffStateTransfer === undefined
        && readRetainedSessionPlacement(retainedRecipe, options.directory, options.managedTargetPlacement) !== undefined;
    const { directory, directoryKind, sessionCreationTag } = resolvePreparedSessionDirectory({
        options: staysPlaced ? { ...options, attachMetadataIdentityPolicy: undefined } : options,
        normalizedExistingSessionId, ownerMetadata, existingSessionWorkspacePath,
    });
    const admittedPreset = normalizedExistingSessionId ? retainedRecipe?.admittedPresetSecretBindingsV1 : hostPreset;
    const retainedWorkspace = retainedRecipe?.inPlaceWorkspace;
    let persistedProviderResumeState: ReturnType<typeof readPersistedProviderResumeState>;
    const attachSnapshot = sessionAttachPayload?.snapshot;
    const persistedMetadata = ownerMetadata && attachSnapshot
        ? projectSessionOwnerCompatibilityViewV1({ sharedMetadata: attachSnapshot.metadata, ownerMetadata })
        : attachSnapshot?.metadata ?? null;
    const retainedPlacement = retainedRecipe ? readRetainedSessionPlacement(retainedRecipe, directory, options.managedTargetPlacement) : undefined;
    const leavesPlacement = retainedPlacement !== undefined && !retainedWorkspace && !staysPlaced && !options.managedTargetPlacement;
    // A guest's own Session is theirs to write, its record of where it runs too. Its first start was admitted under
    // this Machine's policy; every later one that would run on the Machine itself asks the policy again.
    // A scoped reopen has no admission here, so the Home tells the person's role now. Without an answer the policy holds.
    const machineAdmission = params.request.operationContext?.machineAdmission;
    const reopenedByGuest = options.scopedSessionReopen !== undefined || Boolean(normalizedExistingSessionId
        && machineAdmission && !isCustodianMachineAdmission(machineAdmission) && machineAdmission.role !== 'manage');
    const isAdmittedFirstStart = options.freshSessionCreation === true
        && options.spawnActionContext?.externalActionExecutionAuthorization?.binding.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1;
    if (reopenedByGuest && !isAdmittedFirstStart && (leavesPlacement || !(options.managedTargetPlacement ?? retainedPlacement))) {
        const refusal = await readDirectSessionPlacementRefusal({ readMachineMetadataSnapshot: params.request.readMachineMetadataSnapshot,
            awaitReadable: params.request.agentIsolation?.awaitReadable });
        const manages = refusal !== null && await options.scopedSessionReopen?.readMachineRole?.().catch(() => undefined) === 'manage';
        if (refusal === 'machine_isolation_policy_unreadable' && !manages) return projectSpawnValidationFailure(refusal);
        if (refusal === 'sandbox_required' && !manages) return projectSpawnValidationFailure('target_unavailable',
            'This computer runs Sessions in a sandbox, and this Session has none here. Start a new Session on it.');
    }
    try {
        persistedProviderResumeState = readPersistedProviderResumeState(persistedMetadata);
    } catch (error) {
        if (!(error instanceof PersistedProviderResumeBindingError)) throw error;
        return buildProviderSpawnErrorResult(error.providerError);
    }
    const effectiveSessionAttachPayload = sessionAttachPayload
        ? applyInitialTranscriptAfterSeqToAttachPayload(sessionAttachPayload, options.initialTranscriptAfterSeq)
        : sessionAttachPayload;
    // The catalog is read live, so an Agent installed when the backend target was
    // resolved can be gone by now. That is a request-level refusal, not an
    // exception that unwinds the daemon spawn path.
    const catalogEntry = catalogAgentId ? findCatalogEntry(catalogAgentId) : null;
    if (catalogAgentId && !catalogEntry) {
        return buildAgentNotInstalledSpawnErrorResult(catalogAgentId);
    }
    const daemonSpawnHooks = catalogEntry?.getDaemonSpawnHooks
        ? await catalogEntry.getDaemonSpawnHooks()
        : null;

    let runtimeSelection: ReturnType<typeof readCanonicalSpawnRuntimeSelection>;
    // A conversation recorded without a descriptor (0.2) stays in the mode it was made in, not in today's Account choice.
    const resumedDescriptor = ownerMetadata?.nativeSession?.runtimeDescriptorV1
        ?? (effectiveResume && catalogAgentId && !options.runtimeDescriptorV1
            ? readAgentSurfaceRuntimeDescriptorV1ForAgentFromSessionMetadata(catalogAgentId, persistedMetadata) : null);
    try {
        runtimeSelection = readCanonicalSpawnRuntimeSelection({
            ...options,
            ...(resumedDescriptor ? { runtimeDescriptorV1: resumedDescriptor } : {}),
            ...(catalogAgentId ? { agentId: catalogAgentId } : {}),
        });
        if (effectiveAgentTarget?.definitionId && catalogAgentId) {
            const existingDescriptor = runtimeSelection.runtimeDescriptorV1;
            if (existingDescriptor?.agent.definitionId !== undefined
                && existingDescriptor.agent.definitionId !== effectiveAgentTarget.definitionId) {
                throw new Error('Selected ACP definition does not match the runtime descriptor');
            }
            runtimeSelection = { runtimeDescriptorV1: {
                ...(existingDescriptor ?? { v: 1 as const, agentId: catalogAgentId }),
                agent: { ...existingDescriptor?.agent, definitionId: effectiveAgentTarget.definitionId },
            } };
        }
    } catch (error) {
        return {
            type: 'error',
            errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
            errorMessage: error instanceof Error ? error.message : 'Invalid runtime descriptor',
        };
    }

    const selectedAgent = catalogAgentId ? readAgentCatalogSnapshot().agentDefinitionsById.get(catalogAgentId) : undefined;
    const contributionIdentity = selectedAgent?.identity;
    const descriptorDefinitionId = runtimeSelection.runtimeDescriptorV1?.agent.definitionId;
    const configuredBackendId = effectiveAgentTarget?.definitionId
        ?? (contributionIdentity && isCustomAcpAgentContributionIdentityV1(contributionIdentity)
            && typeof descriptorDefinitionId === 'string' ? descriptorDefinitionId : null);
    if (contributionIdentity && isCustomAcpAgentContributionIdentityV1(contributionIdentity)
        && configuredBackendId === null) {
        return {
            type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
            errorMessage: 'Custom ACP Agent requires a configured definition selection.',
        };
    }
    let configuredBackend: ReturnType<typeof resolveConfiguredAcpBackendFromAccountSettings> = null;
    if (configuredBackendId !== null) {
        try {
            const catalog = params.request.readAcpCatalogSnapshot
                ? await params.request.readAcpCatalogSnapshot() : params.request.acpCatalogSnapshot;
            configuredBackend = resolveConfiguredAcpBackendFromAccountSettings(
                params.request.accountSettings ?? {}, configuredBackendId, catalog,
            );
            if (!configuredBackend) throw new AcpCatalogUnavailableError('definition-not-found');
        } catch (error) {
            if (!(error instanceof AcpCatalogUnavailableError)) throw error;
            return projectSpawnValidationFailure(error.code, 'The selected Custom ACP definition is unavailable.');
        }
    }
    // A crash respawn that adopts the held Agent re-enters its live Session: the adopt
    // contract answers the load from the held handshake, so the provider is never asked
    // to resume and its resume support is not a precondition.
    const requiresProviderResume = !options.adoptSessionHolder;
    if (effectiveResume) {
        if (requiresProviderResume && configuredBackendId !== null) {
            // The declared contribution's selected Account definition owns
            // load-session support, not a per-definition Agent identity.
            // The resume token is the provider Session id, and attach metadata
            // (when rejoining) has already established generation/materialization
            // correspondence. Unsupported or unavailable declarations fail closed.
            if (!await isSessionResumeSupported({ agentId: catalogAgentId, configuredBackend })) {
                return {
                    type: 'error',
                    errorCode: SPAWN_SESSION_ERROR_CODES.RESUME_NOT_SUPPORTED,
                    errorMessage: `Resume is not supported for configured ACP backend '${configuredBackendId}'.`,
                };
            }
        }
        if (!catalogAgentId) {
            return {
                type: 'error',
                errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
                errorMessage: 'Unknown backend target',
            };
        }
        if (requiresProviderResume && configuredBackendId === null) {
            const ok = await isSessionResumeSupported({
                agentId: catalogAgentId,
                ...(runtimeSelection.runtimeDescriptorV1
                    ? { runtimeDescriptorV1: runtimeSelection.runtimeDescriptorV1 }
                    : {}),
            });
            if (!ok) {
                const supportLevel = catalogEntry?.vendorResumeSupport ?? null;
                const qualifier = supportLevel === 'experimental' ? ' (experimental and not enabled)' : '';
                return {
                    type: 'error',
                    errorCode: SPAWN_SESSION_ERROR_CODES.RESUME_NOT_SUPPORTED,
                    errorMessage: `Resume is not supported for agent '${catalogAgentId}'${qualifier}.`,
                };
            }
        }
    }

    // Creating the requested workspace is the first irreversible step of
    // admission, so it belongs after every definitive refusal the daemon can
    // already establish — including the Provider decision, which the caller
    // reaches next. Only side-effect-free validation runs here.
    const darwinBackgroundServiceDirectoryFailure = resolveDarwinBackgroundServiceSpawnDirectoryFailure({
        directory,
        startupSource: resolveDaemonStartupSourceFromEnv(process.env),
        env: process.env,
    });
    if (darwinBackgroundServiceDirectoryFailure) {
        return projectSpawnValidationFailure('macos_background_service_directory_unavailable', darwinBackgroundServiceDirectoryFailure);
    }

    // Resume RPCs need not carry private launch identity. Read it from the
    // admitted Session owner, using the same selection rules as tracked resumes.
    const restored = normalizedExistingSessionId
        ? await resolveColdSessionRuntimeSnapshot({
            incomingOptions: options,
            persistedMetadata,
            acceptedTeamCredentialBinding: attachSnapshot?.acceptedTeamCredentialBinding,
            effectiveBackendTarget: effectiveBackendTargetV2,
            effectiveAgentTarget,
            readRetainedPreset: params.request.readRetainedPreset,
        })
        : undefined;
    if (restored?.ok === false) return restored.result;
    const runtimeOptions = restored?.options ?? options;
    const authoredModelChoice = readSessionSpawnModelChoice(runtimeOptions, effectiveBackendTargetV2);
    const admittedActionStart = runtimeOptions.spawnActionContext !== undefined;
    const accountDefaultModelSelection = !admittedActionStart && !admittedPreset && !normalizedExistingSessionId && !effectiveResume
        && authoredModelChoice === undefined
        ? readAgentDefaultModelSelectionV1(
            params.request.accountSettings?.providerDefaultModelSelectionsByAgentTargetKeyV1,
            effectiveBackendTargetV2,
        ) ?? undefined
        : undefined;
    // Omitted fresh-launch intent consumes the same Account default owner as
    // CLI/Workflow creators. An explicit native/empty object is still a choice;
    // resumed Sessions retain their admitted identity rather than today's default.
    let connectedServicesDefaultWarning: ConnectedServicesDefaultUnavailableDetailsV1 | undefined;
    let connectedServicesDefaults: Awaited<ReturnType<typeof resolveSessionSpawnConnectedServicesDefaultsPayload>> = null;
    if (!admittedActionStart && !admittedPreset && !normalizedExistingSessionId && !effectiveResume && catalogAgentId
        && !params.request.omitConnectedServiceDefaults && runtimeOptions.connectedServices === undefined) {
        try {
            connectedServicesDefaults = await resolveSessionSpawnConnectedServicesDefaultsPayload({
                agentId: catalogAgentId,
                sessionSource: runtimeOptions.runtimeDescriptorV1?.agent.source === 'cloud' ? 'cloud' : 'local',
                teamCredentialModel: readTeamCredentialProviderModelSelection({ modelSelection: authoredModelChoice }),
                onConnectedServicesDefaultWarning: warning => { connectedServicesDefaultWarning = warning; },
                credentials: params.request.credentials,
                ...(params.request.operationContext ? { operationContext: params.request.operationContext } : {}),
                resolveTeamCredentialResourceCatalog: async request =>
                    await createCredentialsSpawnConnectedServicesTeamResourceCatalogResolver(params.request.credentials)?.(request) ?? null,
            });
        } catch (error) {
            if (error instanceof CliAccountModeDowngradeUnverifiedError) {
                return { type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED, errorMessage: error.message,
                    errorDetail: projectAccountModeRefusalLaunchError(error) };
            }
            if (!(error instanceof ConnectedServicesDefaultUnavailableError)) throw error;
            if (error.code !== 'connected_services_default_unavailable') params.onTeamCredentialRefusal?.({ code: error.code, phase: error.phase });
            return { type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
                errorMessage: error.code === 'connected_services_default_unavailable' ? error.reason : error.code,
                errorDetail: { kind: 'launch_error', code: error.failureCause.code,
                    message: error.message, failureCause: error.failureCause } };
        }
    }
    const connectedServices = runtimeOptions.connectedServices ?? connectedServicesDefaults?.connectedServices;
    const connectedServicesUpdatedAt = runtimeOptions.connectedServicesUpdatedAt
        ?? connectedServicesDefaults?.connectedServicesUpdatedAt;
    const teamCredentialBindings = mergeSessionTeamCredentialBindingIntents({
        explicit: runtimeOptions.teamCredentialBindings,
        admitted: connectedServicesDefaults?.teamCredentialBindings ?? null,
    });
    const resources = params.request.readMachineResourcesPolicy?.();
    return {
        ...(connectedServicesDefaultWarning ? { connectedServicesDefaultWarning } : {}),
        memoryHighBytes: resolveSessionMemoryCeilingBytes(effectiveSessionAttachPayload?.snapshot?.metadata,
            resources?.status === 'ready' ? resources.policy.guard : undefined),
        directory,
        directoryKind: retainedWorkspace ? 'managed' : directoryKind,
        ...(retainedWorkspace ? { retainedInPlaceWorkspace: retainedWorkspace } : {}),
        ...(leavesPlacement ? { leavesPlacement: true as const } : retainedPlacement ? { managedTargetPlacement: retainedPlacement } : {}),
        ...(sessionCreationTag ? { sessionCreationTag } : {}),
        sessionId,
        existingSessionId,
        profileId: runtimeOptions.profileId,
        ...(restored?.retainedPresetLaunch ? { retainedPresetLaunch: restored.retainedPresetLaunch } : {}),
        ...(admittedPreset ? { admittedPreset } : {}),
        ...(runtimeOptions.sessionCreationCorrespondence ? { sessionCreationCorrespondence: runtimeOptions.sessionCreationCorrespondence } : {}),
        permissionMode: runtimeOptions.permissionMode,
        permissionModeUpdatedAt: runtimeOptions.permissionModeUpdatedAt,
        agentModeId: runtimeOptions.agentModeId,
        agentModeUpdatedAt: runtimeOptions.agentModeUpdatedAt,
        modelSelection: runtimeOptions.modelSelection ?? accountDefaultModelSelection,
        normalizedExistingSessionId,
        effectiveResume,
        effectiveBackendTargetV2,
        effectiveAgentTarget,
        sessionAttachPayload: effectiveSessionAttachPayload,
        ...(backendIdentityResolution.replacementContinuation
            ? { replacementContinuation: backendIdentityResolution.replacementContinuation } : {}),
        ...(normalizedExistingSessionId ? { readExistingSessionMetadata: () => persistedMetadata } : {}),
        candidatePersistedSessionFile: isAbsolute(effectiveResume)
            ? effectiveResume
            : catalogAgentId ? resolveNativeResumeFileHintFromSessionMetadata(catalogAgentId, persistedMetadata) : null,
        catalogAgentId,
        ...(selectedAgent ? { sessionModeDescriptor: selectedAgent.richDefinition?.definition.sessionModeDescriptor ?? null } : {}),
        daemonSpawnHooks,
        environmentVariablesValidation,
        persistedProviderResumeState,
        ...(connectedServices ? { connectedServices } : {}),
        ...(connectedServicesUpdatedAt !== undefined ? { connectedServicesUpdatedAt } : {}),
        ...(teamCredentialBindings ? { teamCredentialBindings } : {}),
        ...(runtimeOptions.connectedServiceMaterializationIdentityV1
            ? { connectedServiceMaterializationIdentityV1: runtimeOptions.connectedServiceMaterializationIdentityV1 } : {}),
        ...runtimeSelection,
    };
}
