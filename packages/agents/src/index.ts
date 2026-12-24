export const HAPPY_AGENTS_PACKAGE = '@happier-dev/agents';

export {
    AGENT_IDS,
    PERMISSION_INTENTS,
    PERMISSION_MODES,
    type AgentCore,
    type AgentCoreRuntimeControlSurface,
    type AgentHandoffConfig,
    type AgentId,
    type AgentLocalControlConfig,
    type AgentLocalControlAttachStrategy,
    type AgentLocalControlTopology,
    type AgentMediaCapabilityKey,
    type AgentMediaCapabilities,
    type AgentMediaCapabilitySupportLevel,
    type AgentRuntimeInputConfig,
    type AgentResumeConfig,
    type AgentSessionAuthSwitchTransition,
    type AgentSessionCapabilitySupportLevel,
    type AgentSessionCapabilities,
    type AgentSessionStorage,
    type AgentToolsConfig,
    type AgentToolsDelivery,
    type AgentToolsSupportLevel,
    type ConnectedServiceId,
    type ConnectedServiceKind,
    type ConnectedServicesProviderStateSharingCapability,
    type ConnectedServicesProviderStateSharingUnavailableReason,
    type CloudConnectTargetStatus,
    type CloudVendorKey,
    type PermissionIntent,
    type PermissionMode,
    type VendorHandoffSupportLevel,
    type VendorResumeIdField,
    type VendorResumeSupportLevel,
} from './types.js';
export { AGENTS_CORE, DEFAULT_AGENT_ID } from './manifest.js';
export {
  getAgentMediaCapabilities,
  getAgentMediaCapability,
  isAgentMediaCapabilitySupported,
} from './mediaCapabilities.js';
export {
  getAgentToolsCapability,
  isAgentToolsUnsupported,
  usesNativeMcpTools,
  usesShellBridgeTools,
  type AgentToolsCapability,
} from './tools.js';
export {
  getAgentLocalControlCapability,
  getAgentLocalControlCapabilityForSession,
  usesProviderAttachForLocalControl,
  type AgentLocalControlCapability,
} from './localControl.js';
export {
  getAgentRuntimeInputCapability,
  resolveAgentPromptSlashCommandsRunAnywhere,
  supportsAgentInFlightSteer,
  supportsAgentTerminalPromptInjection,
} from './runtimeInput.js';
export {
  isConnectedServiceAccountGroupConfigurationSupported,
  isConnectedServiceRuntimeFallbackSupported,
  resolveConnectedServiceRuntimeFallbackCapability,
  supportsAgentConnectedServiceSessionAuthSwitchTransition,
} from './connectedServices/runtimeFallbackCapability.js';
export {
  isConnectedServiceAccountUsageReadsEnabled,
  isConnectedServiceProviderAccountAccessAllowed,
  resolveAgentAccountUsageReadServices,
  resolveConnectedServiceAccountUsageReads,
  resolveConnectedServicePoolConsentPolicy,
  type ConnectedServiceAccountUsageReadSettings,
  type ConnectedServiceAccountUsageReadsDeclaration,
  type ConnectedServicePoolConsentPolicy,
} from './connectedServices/poolConsent.js';
export {
  listConnectedServiceQuotaModelFamilyIds,
  resolveConnectedServiceQuotaModelFamily,
} from './connectedServices/quotaModelFamilies.js';
export {
  buildConnectedServiceAccountGroupOptionsByServiceId,
  buildConnectedServiceProfileOptionsByServiceId,
  buildConnectedServicesBindingsPayload,
  connectedServiceProfileKey,
  connectedServiceProfileLegacyKey,
  filterConnectedServiceV2ProfilesForAgent,
  isConnectedServiceProfileOptionSelectable,
  isConnectedServiceProfileKindSupportedForAgent,
  isConnectedServiceProfileStatusSelectable,
  resolveAgentSupportedConnectedServiceIds,
  resolveConnectedServiceAccountGroupViableProfileId,
  resolveConnectedServiceDefaultProfileId,
  resolveConnectedServiceProfileLabel,
  type ConnectedServiceProfileProjectionInput,
  type ConnectedServiceSessionProjection,
  type ConnectedServicesAccountGroupOption,
  type ConnectedServicesAccountGroupOptionsByServiceId,
  type ConnectedServicesAccountGroupReadiness,
  type ConnectedServicesBindingOptionInput,
  type ConnectedServicesProfileOption,
  type ConnectedServicesProfileOptionsByServiceId,
  type ConnectedServicesSessionAgentConnectedServices,
  type ConnectedServicesSessionAgentCore,
} from './connectedServices/sessionOptions.js';
export {
  type TerminalHostKind,
  type TerminalInjectionDuplicateRisk,
  type TerminalInjectionFailurePhase,
  type TerminalInputInjectionResult,
  type TerminalInputInjectionV1,
  type TerminalPromptInput,
  type TerminalPromptWriteBoundaryV1,
} from './runtime/terminal/inputInjection.js';
export {
  TERMINAL_SHIFT_TAB_SEQUENCE,
  TERMINAL_SPECIAL_KEYS,
  type TerminalControlCapture,
  type TerminalControlCaptureResult,
  type TerminalControlPort,
  type TerminalControlSendFailureReason,
  type TerminalControlSendResult,
  type TerminalControlUnsupportedReason,
  type TerminalSpecialKey,
} from './runtime/terminal/control.js';
export { resolveAgentIdFromFlavor } from './resolveAgentIdFromFlavor.js';
export {
  inferAgentIdFromSessionMetadata,
  resolveAgentIdFromSessionMetadata,
  resolveSessionMetadataAgentIdentity,
  type SessionMetadataAgentIdentityBasis,
  type SessionMetadataAgentIdentityV1,
} from './resolveAgentIdFromSessionMetadata.js';
export {
  AGENT_MODEL_CONFIG,
  getAgentModelConfig,
  getAgentStaticModels,
  type AgentModelConfig,
  type AgentModelDescriptor,
  type AgentModelNonAcpApplyScope,
  buildClaudeUltracodeModelOption,
  type AgentModelOption,
  type AgentModelOptionValueId,
} from './models.js';
export {
  resolveAgentNativeSpawnDefinitiveRejection,
  type AgentNativeSpawnDefinitiveRejection,
  type AgentNativeSpawnSelectionInput,
} from './nativeLaunchSelection.js';
export {
  AGENT_LOCAL_CLI_CONFIG,
  getAgentLocalCliConfig,
  type AgentCliAuthSupport,
  type AgentCliLaunchCommand,
  type AgentLocalCliConfig,
} from './localCli.js';
export {
  AGENT_AUTH_PROBE_CONFIG,
  getAgentAuthProbeConfig,
  isAgentAuthProbeSafeForBackgroundChecks,
  type AgentAuthProbeConfig,
  type AgentAuthProbeBackgroundChecks,
  type AgentAuthProbeParser,
} from './auth.js';
export {
  BUILT_IN_ACP_CONFIG,
  getBuiltInAcpConfig,
  resolveAcpPermissionModeId,
  resolveAcpAgentModeId,
  resolveAcpSessionMode,
  hasBuiltInAcpConfig,
  isBuiltInAcpSessionListingDeclared,
  isAcpSessionListingDeclared,
  type AcpSessionModeResolution,
  type BuiltInAcpConfig,
  type BuiltInAcpTransportProfile,
  type BuiltInAcpYesNoAuto,
} from './acp.js';
export {
  buildBackendTargetKey,
  isBuiltInAgentTarget,
  isConfiguredAcpBackendTarget,
  type BackendTargetKey,
  type BackendTargetKind,
  type BackendTargetRefV1,
} from './backendTargets.js';

export {
  AGENT_SESSION_MODE_DESCRIPTORS,
  AGENT_SESSION_MODES,
  getAgentSessionModeDescriptor,
  getAgentSessionModesKind,
  type AgentAcpSessionModeSetMethod,
  type AgentSessionModeDescriptor,
  type AgentSessionModeSemantics,
  type AgentSessionModeSource,
  type AgentSessionModesKind,
} from './sessionModes.js';

export {
  CLAUDE_UNIFIED_TERMINAL_HOSTS,
  CLAUDE_UNIFIED_TERMINAL_RESUME_CHOICES,
  KIMI_PROVIDER_FIELDS,
  type ClaudeUnifiedTerminalHost,
  type ClaudeUnifiedTerminalResumeChoice,
  type ClaudeUnifiedTerminalWorkspaceTrust,
  type ClaudeUnifiedTerminalWorkspaceTrustPolicy,
  normalizeCodexBackendMode,
  type CodexBackendMode,
  getAllProviderSettingsDefinitions,
  getProviderSettingsDefinition,
  type ProviderSettingsDefinition,
} from './providerSettings/index.js';

export {
  getAgentAdvancedModeCapabilities,
  type AgentAdvancedModeCapabilities,
  type AgentRuntimeModeSwitchKind,
} from './advancedModes.js';

export {
    getAgentRuntimeKindsManifest,
    resolveAgentRuntimeControlSurface,
    resolveDefaultAgentRuntimeKind,
    type AgentRuntimeKind,
    type AgentRuntimeKindCapableAgentId,
    type AgentRuntimeKindDefinition,
    type AgentRuntimeKindFor,
    type AgentRuntimeKindOverrideSurface,
    type AgentRuntimeKindOverrides,
    type AgentRuntimeKindsManifest,
    type AnyAgentRuntimeKindsManifest,
    type PartialDeep,
} from './runtimeKinds.js';

export {
    isPermissionIntent,
    isPermissionMode,
    type PermissionModeGroupId,
    parsePermissionIntentAlias,
    parsePermissionModeAlias,
    resolvePermissionModeGroupForAgent,
    normalizePermissionModeForAgent,
    normalizePermissionModeForGroup,
    resolveProviderNativePermissionModeForAgent,
    type ProviderNativePermissionMode,
    resolveLatestPermissionIntent,
} from './permissions/index.js';
export {
    assertNonEscalatingPermissionMode,
    resolveNearestPermissionModeAtOrBelow,
    resolvePermissionPrivilegeFromSessionMetadata,
    resolvePermissionPrivilegeOrdinal,
    type PermissionEscalationDecision,
    type PermissionPrivilegeOrdinal,
    type ResolvedPermissionPrivilege,
} from './permissions/privilege.js';

export {
    CLAUDE_DIALOG_RESOLVED_IN_TERMINAL_REASON,
    CLAUDE_RESUME_DIALOG_RESOLVED_IN_TERMINAL_REASON,
    isClaudeDialogResolvedInTerminalReason,
    CLAUDE_LOCAL_PERMISSION_BRIDGE_REQUEST_SOURCE,
    CLAUDE_LOCAL_PERMISSION_BRIDGE_STOPPED_REASON,
    CLAUDE_UNIFIED_TERMINAL_DIALOG_CHOICE_REQUEST_SOURCE,
    isClaudeLocalPermissionBridgeAgentStateRequest,
    isClaudeUnifiedTerminalDialogChoiceAgentStateRequest,
} from './providers/claude/permissionRequestSource.js';
export {
    DEFAULT_AGENT_STATE_EQUIVALENT_REQUEST_COMPLETION_WINDOW_MS,
    isAgentStateRequestCoveredByCompletedRequests,
    readAgentStateRequestCompletedAt,
    type AgentStateRequestCoverageOptions,
    type AgentStateRequestCoverageRecord,
} from './runtime/agentStateRequestCoverage.js';
export {
  CLAUDE_CODE_RECOMMENDED_OAUTH_SCOPE,
  CLAUDE_CODE_RECOMMENDED_OAUTH_SCOPES,
  CLAUDE_CODE_REQUIRED_OAUTH_SCOPES,
  CLAUDE_CODE_SETUP_TOKEN_SCOPES,
} from './providers/claude/oauthScopes.js';
export {
  CLAUDE_OAUTH_AUTHORIZE_URL,
  CLAUDE_OAUTH_CALLBACK_URL,
  CLAUDE_OAUTH_CLIENT_ID,
  normalizeClaudeOauthProfileEntitlement,
  CLAUDE_OAUTH_PROFILE_BETA_HEADER,
  CLAUDE_OAUTH_PROFILE_URL,
  CLAUDE_OAUTH_TOKEN_URL,
  type ClaudeOauthEntitlementMetadata,
} from './providers/claude/oauthProfile.js';
export {
  OPENAI_CODEX_DEVICE_REDIRECT_URI,
  OPENAI_CODEX_DEVICE_TOKEN_URL,
  OPENAI_CODEX_DEVICE_USER_CODE_URL,
  OPENAI_CODEX_DEVICE_VERIFICATION_URL,
  OPENAI_CODEX_OAUTH_AUTHORIZE_URL,
  OPENAI_CODEX_OAUTH_BASE_URL,
  OPENAI_CODEX_OAUTH_CALLBACK_URL,
  OPENAI_CODEX_OAUTH_CLIENT_ID,
  OPENAI_CODEX_OAUTH_SCOPE,
  OPENAI_CODEX_OAUTH_SCOPES,
  OPENAI_CODEX_OAUTH_TOKEN_URL,
} from './providers/codex/oauth.js';
export {
  GEMINI_CLI_OAUTH_AUTHORIZE_URL,
  GEMINI_CLI_OAUTH_CALLBACK_URL,
  GEMINI_CLI_OAUTH_CLIENT_ID,
  GEMINI_CLI_OAUTH_CLIENT_SECRET,
  GEMINI_CLI_OAUTH_SCOPES,
  GEMINI_CLI_OAUTH_TOKEN_URL,
} from './providers/gemini/oauth.js';
export {
  AGY_OAUTH_AUTHORIZE_URL,
  AGY_OAUTH_CALLBACK_URL,
  AGY_OAUTH_CLIENT_ID,
  AGY_OAUTH_ALLOW_RAW_AUTHORIZATION_CODE,
  AGY_OAUTH_CLIENT_SECRET,
  AGY_OAUTH_SCOPES,
  AGY_OAUTH_TOKEN_URL,
  AGY_OAUTH_USERINFO_URL,
} from './providers/agy/oauth.js';

export { computeMonotonicUpdatedAt, type MonotonicUpdatedAtPolicy } from './sessionControls/monotonic.js';
export {
  UNSUPPORTED_AGENT_SESSION_CAPABILITIES,
  evaluateAgentSessionCapabilitySupport,
  getAgentSessionCapabilities,
  getAgentSessionCapability,
  isAgentSessionCapabilitySupported,
  type AgentSessionCapabilityKey,
} from './sessionControls/sessionCapabilities.js';
export {
  buildCodexSpawnRuntimeAffinityCompatFields,
  resolvePersistedCodexRuntimeIdentity,
  resolvePersistedCodexVendorSessionId,
  type CodexSpawnRuntimeAffinityCompatFields,
  type PersistedCodexRuntimeIdentity,
} from './sessionControls/codexRuntimeIdentity.js';
export {
  buildCodexRuntimeDescriptorProviderExtra,
  readCodexRuntimeDescriptorProviderExtra,
  type CodexRuntimeDescriptorProviderExtra,
} from './sessionControls/codexRuntimeDescriptorExtra.js';
export {
  buildCodexAgentRuntimeDescriptor,
  buildOpenCodeAgentRuntimeDescriptor,
  readSessionMetadataRuntimeDescriptor,
  type SessionMetadataConnectedServiceBinding,
} from './sessionControls/agentRuntimeDescriptor.js';
export { readSessionMetadataConnectedServiceBindings } from './providers/readSessionMetadataConnectedServiceBindings.js';
export {
  readOpenCodeSessionAffinityFromMetadata,
  readOpenCodeSessionRuntimeHandleFromMetadata,
  type OpenCodeSessionAffinity,
  type OpenCodeSessionRuntimeHandle,
} from './sessionControls/opencodeSessionRuntimeHandle.js';
export {
  buildOpenCodeRuntimeDescriptorProviderExtra,
  readOpenCodeRuntimeDescriptorProviderExtra,
  type OpenCodeRuntimeDescriptorProviderExtra,
  type OpenCodeRuntimeDescriptorProviderExtraRuntimeHandle,
} from './sessionControls/opencodeRuntimeDescriptorExtra.js';
export {
  applyAgentRuntimeKindOverrideToAccountSettings,
  normalizeAgentRuntimeKindOverride,
  resolveAgentConfiguredRuntimeKind,
  resolveAgentRuntimeControlSurfaceForSession,
  resolveAgentRuntimeKindForSession,
  resolveCodexSessionBackendMode,
  resolveOpenCodeSessionBackendMode,
} from './sessionControls/providerSessionBackends.js';
export {
  parseSessionAppliedModelMetadataStateV1,
  parseSessionConfigOptionOverridesMetadataStateV1,
  parseSessionModelsMetadataStateV1,
  readSessionAppliedModelMetadataStateV1,
  readNewestSessionConfigOptionOverridesMetadataStateV1,
  readNewestSessionModelsMetadataStateV1,
  resolveMetadataStringOverrideStateV1,
  resolveMetadataStringOverrideStateV1FromAliases,
  resolveMetadataStringOverrideV1,
  resolvePermissionIntentFromSessionMetadata,
  type MetadataStringOverrideStateV1,
  type SessionAppliedModelMetadataStateV1,
  type SessionConfigOptionOverridesMetadataStateV1,
  type SessionModelsMetadataStateV1,
} from './sessionControls/metadata.js';
export {
  LEGACY_ACP_CONFIG_OPTIONS_STATE_KEY,
  LEGACY_ACP_CONFIG_OPTION_OVERRIDES_KEY,
  LEGACY_ACP_SESSION_MODELS_STATE_KEY,
  LEGACY_ACP_SESSION_MODES_STATE_KEY,
  LEGACY_ACP_SESSION_MODE_OVERRIDE_KEY,
  getMetadataKeysForAlias,
  readMetadataAliasValue,
  readNewestMetadataAliasValue,
  SESSION_CONFIG_OPTIONS_STATE_KEY,
  SESSION_APPLIED_MODEL_STATE_KEY,
  SESSION_CONFIG_OPTION_OVERRIDES_KEY,
  SESSION_MODELS_STATE_KEY,
  SESSION_MODES_STATE_KEY,
  SESSION_MODE_OVERRIDE_KEY,
} from './sessionControls/metadataKeys.js';
export {
  computeNextMetadataStringOverrideV1,
  computeNextPermissionIntentMetadata,
  computeNextMetadataConfigOptionOverrideV1,
  computeNextModelOverrideMetadataV1,
} from './sessionControls/publish.js';
export {
  resolveProviderSessionIdForBackendTarget,
  resolveVendorResumeIdFromSessionMetadata,
  resolveAgentNativeTranscriptPathFromSessionMetadata,
  evaluateVendorResumeEligibility,
  type VendorResumeEligibility,
  type VendorResumeEligibilityReasonCode,
} from './sessionControls/vendorResumePolicy.js';
export {
  evaluateExistingSessionAutomationEligibility,
  resolveConfiguredAcpSessionResume,
  type ConfiguredAcpSessionResumeResolution,
  type ExistingSessionAutomationEligibility,
  type ExistingSessionAutomationEligibilityReasonCode,
} from './sessionControls/existingSessionAutomationPolicy.js';
export {
  resolveVendorHandoffIdFromSessionMetadata,
  supportsExistingSessionHandoffState,
  evaluateVendorHandoffEligibility,
  type VendorHandoffEligibility,
  type VendorHandoffEligibilityReasonCode,
  type VendorHandoffStorageMode,
} from './sessionControls/vendorHandoffPolicy.js';

export {
  buildHappierReplayPromptFromDialog,
  findPromptSlashCommandRunAnywhere,
  fitHappierReplaySeedWithinTotalBudget,
  makeHappierReplaySlashCommandsInert,
  measureHappierReplayDialogLineChars,
  planHappierReplayTranscriptCharBudget,
  HAPPIER_REPLAY_SEED_DISPATCH_RESERVED_CHARS,
  type HappierReplayContinuity,
  type HappierReplayDialogItem,
  type HappierReplayFrameParams,
  type HappierReplayInlinedTranscriptRangeV1,
  type HappierReplayRetrievalPointerV1,
  type HappierReplayStrategy,
} from './sessions/replay/happierReplayPrompt.js';
export {
  listVendorResumeIdMetadataKeys,
  projectCurrentAgentSessionView,
  type CurrentAgentSessionViewStatePolicyV1,
  type CurrentAgentSessionViewTargetV1,
} from './sessions/state/projectCurrentAgentSessionView.js';
export { normalizeVoiceAgentTurnTranscriptText } from './voice/normalizeVoiceAgentTurnTranscriptText.js';

// Provider CLI runtime surface (used by bundled products like apps/cli via @happier-dev/cli-common).
export {
  getProviderCliBinaryNames,
  PROVIDER_CLI_RUNTIME_SPECS,
  getProviderCliRuntimeSpec,
  resolveProviderCliLatestVersionSource,
  resolveProviderCliNpmPackageName,
  type ProviderCliInstallCommand,
  type ProviderCliInstallPlatform,
  type ProviderCliInstallSource,
  type ProviderCliLatestVersionSource,
  type ProviderCliNativeUpdateSpec,
  type ProviderCliManagedArchiveEntry,
  type ProviderCliManagedAssetNameByPlatform,
  type ProviderCliAlternativeBinaryIdentityProbe,
  type ProviderCliKnownCommandCandidate,
  type ProviderCliManagedInstallSpec,
  type ProviderCliManualInstallKind,
  type ProviderCliManualInstallRecipes,
  type ProviderCliRuntimeSpec,
  type ProviderCliSourcePreference,
} from './providers/providerCliRuntime.js';

// Namespaced provider-specific helpers/knobs.
export * as providers from './providers/index.js';

export {
  type ProviderCliInstallCommand as ProviderCliRuntimeInstallCommand,
  type ProviderCliInstallPlatform as ProviderCliRuntimeInstallPlatform,
} from './providers/providerCliRuntime.js';
export * from './providers/providerCliInstallGuidance.js';

export * from './providerSettings/index.js';

export * from './voice/index.js';

export { deriveLinkFromHostedMetadata, hasHostedTranscriptReader, type DerivedHostedSessionLink } from './sessionControls/deriveLinkFromHostedMetadata.js';
