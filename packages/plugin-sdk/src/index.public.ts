export type { PluginDatabaseEngineContributionV1, PluginDatabaseEngineDefinitionV1, PluginDatabaseEngineRuntimeV1, PluginDatabaseEngineOpenInputV1, DatabaseEngineConnectionV1, DatabaseEnginesServiceV1 } from './databaseEngines.js';
export type { PluginServiceLaunchEnvironmentContributionV1 } from './serviceLaunchEnvironments.js';
export type { PluginServiceLaunchEnvironmentInputV1, PluginServiceLaunchEnvironmentProjectionV1, PluginServiceLaunchEnvironmentResultV1, PluginServiceLaunchEnvironmentRuntimeV1, PluginServiceLaunchEnvironmentDefinitionV1 } from './serviceLaunchEnvironments.js';
export type { PluginWorktreeDatabaseMemberV1 } from './serviceLaunchEnvironments.js';
export type { ActionConfirmationWhen } from './definePlugin.js';
export type { StoreKindContributionV1, StoreKindLaunchInputV1, PluginStoreItemReferenceV1, PluginStoreItemV1 } from './storeKinds.js';
export { createPluginStoreItemHref, PluginStoreItemReferenceV1ProtocolSchema, PluginStoreItemV1ProtocolSchema } from './storeKinds.js';
export type { BackupDestinationContributionV1 } from './backupDestinations.js';
export type { BackupDestinationOpenV1, BackupDestinationOpenInputV1 } from './backupDestinations.js';
export { BackupDestinationOpenV1ProtocolSchema, BackupDestinationCredentialBindingV1ProtocolSchema,
  SFTP_BACKUP_DESTINATION_REF_V1 } from './backupDestinations.js';
export type {
    DeploymentTargetAuthorDefinitionV1, DeploymentTargetCommonV1, DeploymentTargetContributionV1,
    DeploymentTargetDatabaseRuntimeV1, DeploymentDatabaseConnectionV1, DeploymentDatabaseEndpointV1, DeploymentDatabaseResolutionV1,
    DeploymentTargetCredentialPrincipalV1,
    DeploymentTargetProviderIdentityV1, DeploymentTargetProviderEnvironmentV1,
    DeploymentTargetRepositoryAccessV1, DeploymentTargetRoleCommonInputV1,
    DeploymentTargetPreparationBaseV1, DeploymentTargetCreateInputV1, DeploymentTargetInspectInputV1,
    DeploymentTargetLinkRoleInputV1, DeploymentTargetLifecycleInputV1,
    DeploymentTargetDeployInputV1, DeploymentTargetUploadDeployInputV1,
    DeploymentTargetObserveInputV1, DeploymentTargetFindPreviewInputV1, DeploymentTargetFindPreviewMatchV1,
    DeploymentTargetFindPreviewPullRequestRefV1, DeploymentTargetFindPreviewResultV1, DeploymentTargetCancelInputV1,
    DeploymentTargetPriorDeploymentRefV1, DeploymentTargetRollbackInputV1,
    DeploymentTargetPromoteInputV1, DeploymentTargetTeardownInputV1,
    DeploymentTargetRuntimeRoleV1, DeploymentTargetRoleInputV1,
    DeploymentTargetRoleResultV1, DeploymentTargetRoleFailureV1,
    DeploymentTargetDomainAddInputV1, DeploymentTargetDomainInputV1, DeploymentTargetDomainResultV1,
    DeploymentDomainTunnelOwnershipV1, DeploymentDomainTunnelDispositionV1,
    DeploymentTargetVariablesReadInputV1, DeploymentTargetVariablesReadResultV1,
} from './deploymentTargets.js';
export { DeploymentDomainTunnelOwnershipV1ProtocolSchema, DeploymentDomainTunnelDispositionV1ProtocolSchema,
    DeploymentTargetGeneratedDomainAddInputV1ProtocolSchema, DeploymentTargetDomainResultV1ProtocolSchema, DeploymentTargetRoleInputProtocolSchemasV1, DeploymentTargetFindPreviewInputV1ProtocolSchema, DeploymentTargetFindPreviewResultV1ProtocolSchema, DeploymentTargetLogsResultV1ProtocolSchema,
    DeploymentTargetLinkProviderContentV1ProtocolSchema, DeploymentTargetDraftInspectResultV1ProtocolSchema,
    DeploymentTargetVariablesReadResultV1ProtocolSchema, DeploymentTargetVariablesSyncResultV1ProtocolSchema,
    DeploymentTargetRoleResultV1ProtocolSchema, DeploymentTargetPreparationBaseV1ProtocolSchema,
    DeploymentTargetDataRemovalResultV1ProtocolSchema, DeploymentTargetTeardownVolumePreviewV1ProtocolSchema,
    hasDeploymentTargetPreparationCoordinatesV1, validateHostedDeploymentRoleInput, projectDeploymentTargetHttpFailureV1, settleDeploymentTargetDomainRemovalV1,
    settleDeploymentTargetResourceRemovalV1, deploymentTargetRoleWithNativeSelectorV1 } from './deploymentTargets.js';
export { deploymentCreateBuildCommandPath, deploymentCreateOutputDirectoryPath } from './deploymentTargets.js';
export type { HealthChecksService, HealthCheckKindContributionV1, HealthCheckKindV1, HealthCheckStatusV1, HealthCheckSubjectV1, HealthCheckResultV1, HealthCheckSourceConfigV1, SavedHealthCheckSelectorV1 } from './healthCheckKinds.js';
export type { HealthCheckKindCatalogV1, ReadEnvironmentHealthLastCheckedAt } from './healthCheckKinds.js';
export { HealthCheckKindCatalogV1ProtocolSchema } from './healthCheckKinds.js';
export type { HealthCheckSourceSelectorV1 } from './healthCheckKinds.js';
export { HealthCheckSourceSelectorV1ProtocolSchema } from './healthCheckKinds.js';
export type { SavedHealthTransitionSourceV1 } from './healthCheckKinds.js';
export { SavedHealthTransitionSourceV1ProtocolSchema, createSavedHealthTransitionSourceInstanceIdV1 } from './healthCheckKinds.js';
export type { HealthCheckDomainSetupIntentV1 } from './healthCheckKinds.js';
export { HealthCheckContributedSetupIntentV1ProtocolSchema, HealthCheckDomainSetupIntentV1ProtocolSchema } from './healthCheckKinds.js';
export type { HealthCheckSetupPreviewInputV1, HealthCheckSetupPreviewResultV1 } from './healthCheckKinds.js';
export { HealthCheckSetupPreviewInputV1ProtocolSchema, HealthCheckSetupPreviewResultV1ProtocolSchema } from './healthCheckKinds.js';
export { createHealthCheckSourceInstanceIdV1, HEALTH_CHECK_KINDS_V1, readHealthCheckTransitionV1, HealthCheckSubjectV1ProtocolSchema, HealthCheckResultV1ProtocolSchema, HealthCheckSourceConfigV1ProtocolSchema, HealthCheckTransitionV1ProtocolSchema, SavedHealthCheckSelectorV1ProtocolSchema } from './healthCheckKinds.js';
export { projectHealthCheckFailureFactV1 } from './healthCheckKinds.js';
export { HealthCheckTcpConfigV1ProtocolSchema, HealthCheckDnsConfigV1ProtocolSchema, HealthCheckHeartbeatConfigV1ProtocolSchema } from './healthCheckKinds.js';
export { SAVED_HEALTH_CHECKS_OBSERVE_ACTION_REF_V1, ENVIRONMENT_SAVED_HEALTH_READ_ACTION_REF_V1, EnvironmentSavedHealthReadActionMetadataV1, EnvironmentHealthSampleV1ProtocolSchema,
    EnvironmentSavedHealthReadInputV1ProtocolSchema } from './healthCheckKinds.js';
export { HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1 } from './managed-services/builtinPluginId.js';
export { HEALTH_CHECK_EVENT_REFS_V1, HEALTH_CHECK_SETUP_OPEN_ACTION_REF_V1, HealthCheckSetupInputV1ProtocolSchema, HealthCheckSetupDraftV1ProtocolSchema,
    HealthCheckHttpConfigV1ProtocolSchema, isHealthCheckLoopbackRefusedV1 } from './healthCheckKinds.js';
export type { HealthCheckSetupInputV1, HealthCheckSetupDraftV1 } from './healthCheckKinds.js';
export type { PluginWebhookHeartbeatManageInputV1, PluginWebhookHeartbeatManageResultV1 } from './healthCheckKinds.js';
export { PluginWebhookHeartbeatManageInputV1ProtocolSchema, PluginWebhookHeartbeatManageResultV1ProtocolSchema } from './healthCheckKinds.js';
export type { MachineRecipeV1, MachineRecipeStepV1, MachineRecipeSelectionV1, MachineSetupV1, MachineSetupScriptV1, MachinePresetItemV1, MachineSetupPresetContributionV1, StoredAppPresetInputV1 } from './machineSetup.js';
export { createDockerMembershipStep } from './machineSetup.js';
export { DOCKER_ENGINE_RECIPE_REF_V1, RAILPACK_RECIPE_REF_V1, CLOUDFLARED_RECIPE_REF_V1, SSH_HARDENING_RECIPE_REF_V1 } from './machineSetup.js';
export { createCaddyContainerSetupDeclarations, nativeCaddyProfile } from './machineSetup.js';
export { getMachineFirewallExposureInputSchemaV1, getMachineFirewallOpenPortsInputSchemaV1 } from './machineSetup.js';
export { createDockerEngineSetupSteps, dockerEnginePresenceCheck, dockerEngineAccessModeInputSchema } from './machineSetup.js';
export { createTailscaleJoinSteps, tailscaleMembershipPrograms } from './machineSetup.js';
export { SharedSavedSecretReferenceSelectionV1Schema } from './accessProviders.js';
export { machineConnectorCredentialDirectory } from './machineSetup.js';
export type { PluginActionAuthorConfirmation } from './definePlugin.js';
export { summarizeUsageRunLengthObservations, resolveUsageCalendarInstant, PUBLIC_PROFILE_FACT_FIELDS_V1 } from './usage.js';
export type { UsageRunLengthObservation, UsageRunLengthObservationSummary, UsageRunLengthSummary, PublicProfileSnapshotV1, PublicUsageFactsV1,
    PublicProfileReadResultV1, PublicProfileViewV1, BuiltinUsagePublicPresentationV1 } from './usage.js';
export type { PluginWorkItemsRuntime, PluginWorkItemV1, PluginWorkItemCategoryV1, PluginWorkItemsContributionV1, PluginWorkItemsResolveRequestV1, PluginWorkItemsResolveResultV1, PluginWorkItemsFindLinkedRequestV1, PluginWorkItemsFindLinkedResultV1, PluginWorkItemsWatchRequestV1, PluginWorkItemTransitionInputV1 } from './workItems.js';
export { PluginWorkItemTransitionInputV1Schema } from './workItems.js';
export { ComposerReferenceCandidateIdV1Schema } from './composerReferenceProviders.js';
export type { ComposerReferenceCandidatePageV1 } from './composerReferenceProviders.js';
export type {
    PluginProjectNativeAdapterDefinitionV1, PluginProjectNativeAdapterDeclarationV1, PluginProjectNativeAdapterRuntimeV1,
    PluginProjectNativeInspectionV1, PluginProjectNativeFileFactV1, PluginProjectNativeCommandV1,
    PluginProjectNativeCommandRequestV1, PluginProjectNativeCommandResultV1,
    PluginProjectNativeToolchainRequestV1, PluginProjectNativeToolchainResultV1, PluginProjectNativeFailureV1,
    ProjectDefinitionDetectionV1, ProjectNativeRefV1, ProjectToolchainSelectionV1, ProjectNativeAdapterRoleV1,
} from './projectNativeAdapters.js';
export type { ComposerReferenceRuntime } from './activation.js';
export type { PluginDragSourceRuntime, PluginDropTargetRuntime, EntityDragItemV1, EntityDragScopeV1, EntityDragKindV1, EntityDropAdmissionV1, EntityDropEffectV1, EntityDropPreviewV1, EntityDropReasonV1, EntityDropOutcomeV1 } from './entityDragDrop.js';
export type { PluginDragSourceContributionV1, PluginDropTargetContributionV1 } from './manifest.js';
export type { PluginProjectNativeAdapterContributionV1 } from './manifest.js';
export type { PluginInputTypeReferenceV1 } from './manifest.js';
export type { PluginLocalizedStringV2 } from './manifest.js';
export type { PluginAtmospherePictureContributionV1 } from './manifest.js';
export type { PluginThemeContributionV1 } from './manifest.js';
export type { PluginRegistrySourceContributionV1 } from './manifest.js';
export type { DeploymentTemplateV1, DeploymentTemplateDataV1, DeploymentTemplateSecretProfileV1 } from './manifest.js';
export type { PluginLanguageServerContributionV1 } from './manifest.js';
export type { PluginSkillContributionV1 } from './manifest.js';
export type { PluginBotTemplateContributionV1 } from './manifest.js';
export { MAX_PLUGIN_SEARCH_ITEM_COMMAND_UTF8_BYTES_V1 } from './searchProviders.js';
export { PluginSearchItemV1Schema } from './searchProviders.js';
export { PluginSearchQueryV1Schema } from './searchProviders.js';
export { PluginSearchResultV1Schema } from './searchProviders.js';
export type { PluginSearchItemV1 } from './searchProviders.js';
export type { PluginSearchProviderContributionV1 } from './searchProviders.js';
export type { PluginSearchQueryV1 } from './searchProviders.js';
export type { PluginSearchResultV1 } from './searchProviders.js';
export {
    PluginMediaSourceSearchInputV1Schema,
    PluginMediaSourceSearchResultV1Schema,
    PluginMediaSourceAcquireInputV1Schema,
    PluginMediaSourceAcquireResultV1Schema,
    type PluginMediaKindV1,
    type PluginMediaSourceContributionV1,
    type PluginMediaSourceSearchInputV1,
    type PluginMediaSourceSearchResultV1,
    type PluginMediaSourceAcquireInputV1,
    type PluginMediaSourceAcquireResultV1,
} from './mediaSource.js';
export type { ComposerReferencesRegistrationApi } from './activation.js';
export type { ComposerAttachmentRuntime } from './activation.js';
export type { ComposerAttachmentsRegistrationApi } from './activation.js';
export type {
    ComposerContentHandleV1,
    ComposerContentInspectRequestV1,
    ComposerContentInspectResultV1,
    ComposerValueSchema,
    ComposerContentMediaKindV1,
    ComposerContentMimeTypeV1,
    ComposerContentPickMediaRequestV1,
    ComposerMediaContentCapabilityV1,
    ComposerSessionMediaContentV1,
    ComposerStagedMediaContentV1,
} from './composer.js';
export { COMPOSER_MEDIA_CONTENT_CAPABILITY_V1 } from './composer.js';
/** Exact attachment runtime callback payloads/results. */
export type {
    ComposerAttachmentMessageAcceptedV1,
    ComposerAttachmentPrepareOutcomeV1,
    ComposerAttachmentPrepareRequestV1,
    ComposerAttachmentPrepareResultV1,
    ComposerAttachmentResolveRequestV1,
    ComposerAttachmentResolveRequestV2,
    ComposerAttachmentResolveResultV1,
} from './activation.js';
export type { PluginExecutionScopeV1, PluginScopedInvocationContextV1 } from './invocation.js';
export type { ComposerReferenceResolutionV1 } from './composerReferenceProviders.js';
export {
    defineComposerAttachment,
    defineComposerControl,
    defineComposerReference,
    defineComposerRegion,
} from './composer.js';
export { defineUiSurfaceDefinition } from './ui/surface.js';
export type {
    UiSurfaceAppPageDefinition,
    UiSurfaceAppPageDefinitionFor,
    UiSurfaceDeclarativeDefinition,
    UiSurfaceDeclarativeRendererDefinition,
    UiSurfaceDetailedDefinition,
    UiSurfaceDetailedDefinitionFor,
    UiSurfaceDefinition,
    UiSurfaceHostedWebDefinition,
    UiSurfaceHostedWebRendererDefinition,
    UiSurfaceHostedHtmlRendererDefinition,
    UiSurfacePlacement,
    UiSurfaceReactNativeDefinition,
    UiSurfaceReactNativeRendererDefinition,
    UiSurfaceRendererDefinition,
    UiSurfaceRendererOnlyDefinition,
    UiSurfaceSettingsPageDefinition,
} from './ui/surface.js';
export type {
    ActionOperationDeclarationV1,
    ComposerAttachmentAuthorDeclaration,
    ComposerAttachmentAuthorDisplay,
    ComposerAttachmentAuthorPreview,
    ComposerControlAuthorInteraction,
    ComposerRendererChainAuthorInput,
    PluginComposerAttachmentDefinition,
    PluginComposerControlDefinition,
    PluginComposerDefinition,
    PluginComposerReferenceDefinition,
    PluginComposerRegionDefinition,
} from './definePlugin.js';
export type { DefinePluginInput } from './definePlugin.js';
export type { PluginConnectedAccountDefinition } from './definePlugin.js';
export type { ReadonlyAuthorDeclaration } from './definePlugin.js';
export type {
    ProtocolActionSchemaInput,
    ProtocolActionSchemaOutput,
} from './definePlugin.js';
export type { UiSurface } from './ui/surface.js';
export type { DefinedPlugin } from './definePlugin.js';
export type { DefinedPluginActionContracts } from './definePlugin.js';
export type { DefinedPluginContributes } from './definePlugin.js';
export type { DefinedPluginManifest } from './definePlugin.js';
export type { Disposable } from './lifecycle.js';
export type {
    DeploymentSourceMaterializationPortV1,
    DeploymentDatabasesServiceV1,
    DeploymentSourceMaterializationRequestV1,
    DeploymentSourceMaterializationV1,
    DeploymentTelemetryAssignmentV1,
    DeploymentTelemetryServiceV1,
} from './services/deployments.js';
export type { JsonValue } from './identity.js';
export type {
    PluginEphemeralSharedScope,
    PluginEphemeralSharedValueLease,
} from './ephemeralSharedScope.js';
export type { LoggerService } from './services/core.js';
export type { MessageActionAvailableSnapshotV1 } from './invocation.js';
export type { PluginApi } from './activation.js';
export type { PluginAccountApi, PluginAccountActivationModule } from './activation.js';
export type { PluginCaptureSourceRuntime } from './captureSources.js';
export type { PluginSecretSourceAcquisitionV1, PluginSecretSourceRequestV1, PluginSecretSourceRuntimeV1, PluginSecretSourceDefinitionV1,
    PluginSecretSourceFailureV1, PluginSecretSourceOperationFailureV1, PluginSecretSourceFieldV1,
    PluginSecretSourceListRequestV1, PluginSecretSourceListResultV1,
    PluginSecretSourceStoreRequestV1, PluginSecretSourceStoreResultV1,
    PluginSecretSourceVerifyRequestV1, PluginSecretSourceVerifyResultV1 } from './secretSources.js';
export type { PluginCaptureSourceDefinition } from './definePlugin.js';
export type { PluginClientActivationModule } from './activation.js';
export type { PluginClientApi } from './activation.js';
export type { PluginCancellationOptions } from './lifecycle.js';
export type { PluginCleanup } from './activation.js';
export type { PluginContributionLocalId } from './identity.js';
export type { PluginWorkflowContributionV1 } from './manifest.js';
export type { PluginContributionRef } from './identity.js';
export type { PluginDaemonDatabaseDeclaration } from './definePlugin.js';
export type { PluginDaemonDatabaseDefinition } from './definePlugin.js';
export type { PluginDaemonDatabaseRuntimeProjection } from './definePlugin.js';
export type { PluginAccountCollectionMigrationRuntimeProjection } from './definePlugin.js';
export type { PluginRequestInterceptorDefinition } from './definePlugin.js';
export type { PluginDiagnosticData } from './diagnostics.js';
export { isBaseCredentialDiagnosticKey, isUnsafeTelemetryDataKey } from './diagnostics.js';
export { isPluginError, PluginError, readPluginErrorRequestIdV1 } from './errors.js';
export type { PluginErrorData } from './errors.js';
export type { PluginIdentity } from './identity.js';
export type { PluginInvocationCaller } from './invocation.js';
export type { PluginSourceCustodyV1 } from './invocation.js';
export type { PluginAutomationRunCause } from './invocation.js';
export type {
    PluginActionOperationContextV1,
    PluginActionOperationProgressUpdateV1,
    PluginInvocationContext,
} from './invocation.js';
export type { PluginInvocationContributionIdentity } from './identity.js';
export type { PluginInvocationOriginSurface } from './invocation.js';
export type { PluginJsonValueV2 } from './identity.js';
export { computeCanonicalDomainSeparatedDigest } from './identity.js';
export { buildQualifiedPluginContributionKey, parseQualifiedPluginContributionKey } from './identity.js';
export { computeSha256HexDigest } from './identity.js';
export { isDelegatedActionRequesterV1 } from './actions/contracts.js';
export { createCanonicalJsonSigningInput } from './identity.js';
export type { PluginMachineMaterializationRefV1 } from './invocation.js';
export type { PluginOperationAvailability } from './availability.js';
export type { PluginPath } from './services/io.js';
export type { PluginReference } from './identity.js';
export type { DecideCanvasEditProposalService } from './services/index.js';
export type { GrowthPlacementService } from './services/index.js';
export type { HomeMediaService } from './services/index.js';
export type { ArtifactDesignBuildsService } from './services/artifactDesignBuilds.js';
export type { ReportAutomationReplyDeliveredService } from './services/index.js';
export type { PluginRemediationData } from './availability.js';
export type { PluginServiceId } from './services/index.js';
export type { PluginServices } from './services/index.js';
export type { LocalInferenceModel, LocalInferenceProgress, LocalInferenceRequest, LocalInferenceResult, LocalInferenceService, LocalInferenceStatus } from './services/localInference.js';
export type { WorktreeEnvironmentServiceV1 } from './services/index.js';
export type { MachineProvisionersService, MachineProvisionerBootstrapCredentialLeaseV1, MachineProvisionerNativeCredentialHeadersResultV1 } from './services/machineProvisioners.js';
export type {
    ComposerContentCapabilitiesV1,
    ComposerContentService,
    ComposerContentStageMediaRequestV1,
} from './services/composerContent.js';
export type {
    TargetedContributionAdmittedEntry,
    TargetedContributionObservation,
    TargetedContributionSelectionResult,
    TargetedContributionSelectionUnavailableReason,
    TargetedContributionSnapshot,
    TargetedContributionsService,
} from './services/targetedContributions.js';
export { selectCurrentTargetedContribution } from './services/targetedContributions.js';
export type { PluginSettingDescriptor } from './services/core.js';
export type { PluginSettingDescriptorBase } from './services/core.js';
export type { PluginSettingsChange } from './services/core.js';
export type { PluginSettingsMutationResult } from './services/core.js';
export type { PluginSettingsSnapshot } from './services/core.js';
export {
  arePluginMachineExecutionOriginsEqual,
  getPluginMachineExecutionOriginRef,
  arePluginMachineMaterializationRefsEqual,
} from './executionOrigin.js';
export { definePlugin } from './definePlugin.js';
export type {
    ContributionOperationContracts,
    ContributionSurfaceHandles,
    DefinedContributionPointRef,
    DefinedContributionPoints,
} from './targetedContributionAuthoring.js';
export { isRecord } from './sessions/fileStores/records.js';
export { parseJsonLine } from './sessions/fileStores/records.js';
export { parseTimestampMs } from './sessions/fileStores/records.js';
export { projectPluginFailureText } from './diagnostics.js';
export { readString } from './sessions/fileStores/records.js';
export { readTrimmedString } from './sessions/fileStores/records.js';
export { redactBugReportSensitiveText } from './diagnostics.js';
export { trimBugReportTextToMaxBytes } from './diagnostics.js';
export type { PluginCaptureFrameV1, PluginCaptureReceiptV1, PluginCaptureCodecIdV1, PluginCaptureSourceDeclaration } from './captureSources.js';

export { DeploymentDomainDnsRecordInputV1ProtocolSchema, DeploymentDomainDnsRecordResultV1ProtocolSchema,
    type DeploymentDomainDnsRecordInputV1, type DeploymentDomainDnsRecordResultV1 } from './deploymentTargets.js';

export { readCanonicalPaddedBase64DecodedLength } from './identity.js';

export { DeploymentDatabaseEndpointV1Schema } from './deploymentTargets.js';
