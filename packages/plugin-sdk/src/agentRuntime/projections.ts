/** @moduleRealm daemon */
export { canPublishSessionResumeIdentity, readDistinctNativeForkChildSessionId } from './sessionIdentity.js';
export { agentSessionMcpStreamableHttp } from './session.js';
export { isWindowsSystemEnvKey } from '@happier-dev/protocol/env/windowsSystemEnvironment';
export { readNonBlankOpaqueIdentifier } from '@happier-dev/protocol/strings/opaqueIdentifier';
export { compareVersions, isNewerVersion } from '@happier-dev/protocol/updates/versionComparison';
export { sessionRuntimeScheduledWakesEqual } from '@happier-dev/protocol/sessions/runtime/activity/sessionRuntimeActivity';
import {
  createAcpToolNameInferencePreset as canonicalCreateAcpToolNameInferencePreset,
  normalizeAcpPermissionIntent as canonicalNormalizeAcpPermissionIntent,
  resolveAcpToolPermissionPolicy as canonicalResolveAcpToolPermissionPolicy,
} from '@happier-dev/agents/acpPresets';
import {
  parsePermissionIntentAlias as canonicalParsePermissionIntentAlias,
} from '@happier-dev/agents/permissions';
import {
  isSessionPermissionShellToolName as canonicalIsSessionPermissionShellToolName,
  matchSessionPermissionToolIdentifier as canonicalMatchSessionPermissionToolIdentifier,
  parseSessionPermissionToolIdentifier as canonicalParseSessionPermissionToolIdentifier,
} from '@happier-dev/protocol/runtime/permissionIntentV1';
import { AgentExecutionRunEventSchema as canonicalAgentExecutionRunEventSchema } from '@happier-dev/protocol/runtime/agentExecutionRunV1';
import { AgentRuntimeJsonValueSchema as canonicalAgentRuntimeJsonValueSchema, AgentSessionRuntimeEventSchema as canonicalAgentSessionRuntimeEventSchema, AgentSessionRuntimeRetryV1Schema } from '@happier-dev/protocol/runtime/agentSessionV1';
import { TERMINAL_BRACKETED_PASTE_START as canonicalTerminalBracketedPasteStart, TERMINAL_BRACKETED_PASTE_END as canonicalTerminalBracketedPasteEnd } from '@happier-dev/protocol/terminal';
import { AgentSessionProviderBindingV1Schema as canonicalAgentSessionProviderBindingV1Schema } from '@happier-dev/protocol/providers/sessions/agentSessionProviderBindingV1';
import type {
  AcpForkSessionRequestV1,
  AcpLoadSessionRequestV1,
  AgentSurfaceBaseFailureCodeV1,
  AgentSurfaceDiagnosticV1,
  AttachSessionMetadataV1,
  CheckpointAvailabilityOperationV1,
  CheckpointAvailabilityRequestV1,
  CheckpointDescriptorV1,
  CheckpointProviderTargetRefV1,
  CheckpointRestoreAnchorEvidenceV1,
  CheckpointRestoreAnchorV1,
  CheckpointRestoreScopeV1,
  CheckpointTimingV1,
  CreateCheckpointRequestV1,
  ForkSessionMetadataV1,
  ForkPointV1,
  HandoffExportSessionMetadataV1,
  HandoffExportResultV1,
  HandoffFailureCodeV1,
  HandoffImportRequestV1,
  ListCheckpointsRequestV1,
  ResolveCheckpointRestoreTargetRequestV1,
  RestoreCheckpointByAnchorRequestV1,
  RestoreCheckpointByTargetRequestV1,
  RestoreCheckpointFailureCodeV1,
  RestoreCheckpointRequestV1,
} from '@happier-dev/agents';
import type {
  AgentProviderBindingLaunchMaterializationV1,
  AgentSurfaceAvailabilityV1,
} from '@happier-dev/protocol';

import type {
  AgentPermissionIntent,
  AgentSessionProviderBinding,
  AgentSessionProviderBindingUpstream,
  AgentSessionRuntimeEvent,
} from './session.js';
import type { AgentExecutionRunEvent } from './executionRun.js';
import type { AgentAcpToolNameInference } from './acpTypes.js';
import type { JsonValue } from '../identity.js';

export type {
  AgentSessionCompactionCapability,
  AgentSessionCompactionIdleCapability,
  PluginAgentSessionCompactionCapabilityV2,
} from './session.js';

/** @realm any */
export { DEFAULT_AGENT_RUNTIME_QUOTA_FRESHNESS_MS, buildAgentAccountUsageRecordId, buildAgentSessionAccountUsageSnapshot } from './accountUsage.js';
/**
 * The canonical public name stays stable while the declaration itself is the
 * SDK-owned structural projection, so an external author's emitted closure
 * never reaches into the private Protocol package. `projections.test.ts` holds
 * this alias equal to `@happier-dev/protocol`'s settings-owned type.
 */
export type {
  AgentConnectedServicesProviderStateSharingPolicy as ConnectedServicesProviderStateSharingPolicyV1,
} from './session.js';
export type {
  AgentAcpAuthenticationContext,
  AgentAcpAuthenticationDefinition,
  AgentAcpAuthenticationSelection,
  AgentAcpCompletionEvidenceOutcome,
  AgentAcpExtensionContext,
  AgentAcpInFlightSteerDefinition,
  AgentAcpModel,
  AgentAcpModelControls,
  AgentAcpModelOption,
  AgentAcpModelState,
  AgentAcpNotificationExtension,
  AgentAcpPromptUsageDefinition,
  AgentAcpRequestExtension,
  AgentAcpRuntimeDefinition,
  AgentAcpRuntimeComposer,
  AgentAcpRuntimeExtensions,
  AgentAcpRuntimeOptions,
  AgentAcpToolUpdateContentSanitizer,
  AgentAcpToolUpdatePolicy,
  AgentAcpTerminalEvidence,
  AgentRuntimeProtocolComposers,
} from './acp.js';
export type {
  AgentAccountUsageRecordKey,
  AgentAccountUsageDiagnostic,
  AgentAccountUsageMeter,
  AgentAccountUsageQuotaConfidence,
  AgentAccountUsageQuotaSource,
  AgentAccountUsageRecoveryCredit,
  AgentAccountUsageRecoveryCredits,
  AgentAccountUsageSubscription,
  AgentAccountUsageSnapshot,
} from './accountUsage.js';
export type {
  AgentAccountUsageAdoptionProof,
  AgentAccountUsageAdoptProvisionalRecordInput,
  AgentAccountUsageAdoptProvisionalRecordResult,
  AgentAccountUsageRecordSnapshotInput,
  AgentAccountUsageRecordSnapshotResult,
  AgentAccountUsageService,
  AgentAccountUsageSourceContext,
  AgentAccountUsageSourceContextInput,
  AgentFeatureDecisionService,
  AgentRuntimeContext,
  AgentRuntimeFactoryContext,
  AgentSessionAuthRefreshClassification,
  AgentSessionAuthRefreshError,
  AgentSessionAuthRefreshPayload,
  AgentSessionAuthRefreshRecovery,
  AgentSessionAuthRefreshRequest,
  AgentSessionAuthRefreshResult,
  AgentSessionAuthRefreshSelection,
  AgentSessionHookForwarderAssets,
  AgentSessionHookPluginFile,
  AgentSessionHookServerHandle,
  AgentSessionHookServerStartRequest,
  AgentSessionHooksService,
  AgentSessionHostServices,
  AgentSessionInputFilesService,
  AgentSessionVerifiedImageInput,
  AgentSessionHappierToolsService,
  AgentSessionNativeHomeService,
  AgentSessionSubagentObservation,
  AgentSessionSubagentObservationPublisher,
  AgentSessionNativeToolBridgeConfig,
  AgentSessionNativeToolDescriptor,
  AgentTerminalHostCreateOrAttachRequest,
  AgentTerminalHostDisposeIntent,
  AgentTerminalHostLaunchInput,
  AgentTerminalHostResolutionReason,
  AgentTerminalHostResolveRequest,
  AgentTerminalHostResolveResult,
  AgentTerminalHostService,
  AgentSessionMcpServer,
  AgentSessionMcpService,
  AgentSessionMcpTransport,
  AgentSessionRuntimeContext,
  AgentToolExecutionBeforeRequest,
  AgentToolExecutionBeforeResult,
  AgentToolExecutionService,
  AgentTranscriptFileFollowHandle,
  AgentTranscriptFileFollowInput,
  AgentTranscriptFileFollowService,
  AgentExecutionRunHostServicesV1,
  AgentExecutionRunHooksServiceV1,
  AgentTranscriptSessionEventPublicationResult,
  AgentTranscriptSessionEventPublisher,
  AgentTranscriptIdentityCodec,
  AgentTranscriptSourceIdentityRequest,
  AgentTranscriptSourceIdentityResult,
  TerminalControlPort,
  TerminalHostHandle,
  TerminalHostKind,
  TerminalHostLiveness,
  TerminalHostPreference,
  TerminalInputInjectionResult,
  TerminalInputState,
  TerminalPromptInput,
} from './context.js';
export type {
  AgentRuntimeFactory,
  AgentSessionCatalogControl,
  AgentSessionCatalogRequest,
  AgentSessionCatalogResult,
  AgentSessionContinuationControl,
  AgentSessionContinuationProbeResult,
  AgentSessionControlContext,
  AgentSessionControlFailure,
  AgentSessionConversationRollbackControl,
  AgentSessionConversationRollbackReconciliationResult,
  AgentSessionConversationRollbackRequest,
  AgentSessionConversationRollbackResult,
  AgentSessionGoalCommittedResult,
  AgentSessionGoalControl,
  AgentSessionGoalControlContext,
  AgentSessionGoalMutation,
  AgentSessionGoalMutationResult,
  AgentSessionGoalRefreshResult,
  GoalControlFailure,
  AgentSessionRuntimeFactory,
  AgentSessionUsageLimitRecoveryControl,
  AgentSessionUsageLimitRecoveryRequest,
  AgentSessionUsageLimitRecoveryResult,
  AgentSessionVendorPluginCatalogItem,
} from './controls.js';
export type {
  AgentConversationOpener,
  AgentExecutionRunConversationAdapterOptionsV1,
  AgentExecutionRunConversationEventV1,
  AgentExecutionRunConversationRuntimeV1,
  AgentExecutionRunConversationSendOptionsV1,
  AgentExecutionRunEvent,
  AgentExecutionRunResultContractV1,
  AgentFiniteExecutionRunHostOptions,
  AgentFiniteExecutionRunProgressEvent,
  AgentFiniteExecutionRunResult,
  AgentExecutionRunOpenRequest,
  AgentExecutionRunRuntime,
  AgentExecutionRunRuntimeContextV1,
  AgentExecutionRunRuntimeFactory,
  AgentSessionExecutionRunRuntimeFactoryV1,
  AgentExecutionRunSendResult,
  AgentExecutionRunStopResult,
} from './executionRun.js';
export {
  createExecutionRunHostBackendFromConversationRuntime,
  createFiniteExecutionRunHostRuntime,
  readAgentExecutionRunConversationFactory,
} from './executionRun.js';
export type {
    AgentRuntime,
    AgentToolExecutionLifecycle,
} from './runtime.js';
export type {
  AgentProviderBindingAdapter,
  AgentProviderBindingCredential,
  AgentProviderBindingMaterialization,
  AgentProviderBindingMaterializeInput,
  AgentProviderBindingPrepareInput,
  AgentProviderBindingPrepared,
  AgentProviderBindingResolvedFacts,
  AgentProviderBindingSourceKey,
  AgentProviderCredentialTransport,
} from './providerBinding.js';
export type {
  AgentConnectedAccountCredentialRevisionV1,
  AgentConnectedAccountContinuityV1,
  AgentConnectedAccountNativeAuthCodecInspectInputV1,
  AgentConnectedAccountNativeAuthCodecMaterializeInputV1,
  AgentConnectedAccountNativeAuthCodecV1,
  AgentConnectedAccountSharedStateFileMergeV1,
  AgentConnectedAccountProviderOutcomeInputV1,
  AgentConnectedAccountProviderOutcomeSelectionV1,
  AgentConnectedAccountProviderOutcomeTargetV1,
  AgentConnectedAccountProviderOutcomeVerificationResultV1,
  AgentConnectedAccountResumeFileCandidateV1,
  AgentConnectedAccountResumeFileLookupV1,
  AgentConnectedAccountResumeReachabilityInputV1,
  AgentConnectedAccountResumeReachabilityResultV1,
  AgentConnectedAccountRuntimeAuthAdapterResultV1,
  AgentConnectedAccountRuntimeAuthAdapterV1,
  AgentConnectedAccountRuntimeAuthFailureKind,
  AgentConnectedAccountRuntimeLimitCategoryV1,
  AgentConnectedAccountRuntimeAuthSelectionV1,
  AgentConnectedAccountRuntimeAuthHotApplyInputV1,
  AgentConnectedAccountRuntimeAuthTargetV1,
  AgentConnectedAccountRuntimeAuthUsageInputV1,
  AgentConnectedAccountRuntimeAuthVerificationInputV1,
  AgentConnectedAccountRuntimeFailureInputV1,
  AgentConnectedAccountRuntimeFailureClassificationV1,
  AgentConnectedAccountTransitionVerificationResultV1,
} from './connectedAccountContinuity.js';
export { AGENT_CONNECTED_ACCOUNT_RUNTIME_AUTH_FAILURE_KINDS } from './connectedAccountContinuity.js';
export type {
  AgentDaemonResolvedToolV1,
  AgentDaemonRunToolResultV1,
  AgentDaemonSpawnConnectedServiceBindingV1,
  AgentDaemonSpawnConnectedServicesV1,
  AgentDaemonSpawnDiagnosticV1,
  AgentDaemonSpawnHooks,
  AgentDaemonSpawnRuntimeSelectionV1,
  AgentDaemonSpawnToolResolutionContextV1,
  AgentDaemonSpawnValidationResult,
  AgentCliAuthCommandResultV1,
  AgentCliAuthContributionV1,
  AgentCliAuthStatusV1,
  AgentConnectedAccountLaunchContributionV1,
  AgentConnectedAccountSwitchContinuityV1,
  AgentConnectedAccountSwitchTransitionV1,
  AgentConnectedAccountEnvironmentUseV1,
  AgentConnectedAccountFileEnvironmentUseV1,
  AgentConnectedAccountNativeHomeV1,
  AgentConnectedAccountRequestAuthUseV1,
  AgentConnectedAccountStateSharingDescriptorEntryV1,
  AgentConnectedAccountStateSharingDescriptorTransformV1,
  AgentConnectedAccountStateSharingDynamicEntryPatternV1,
  AgentConnectedAccountStateSharingDescriptorV1,
  AgentPreflightExecutableSelectorV1,
  AgentPreflightJsonRpcRequestClientV1,
  AgentPreflightSessionControlsCommandResultV1,
  AgentPreflightSessionControlsCommandV1,
  AgentPreflightSessionControlsContributionV1,
  AgentPreflightSessionControlsModelsV1,
  AgentPreflightSessionControlsProbeContextV1,
  AgentPreflightSessionControlsProbeInputV1,
  AgentTerminalPromptSubmitVerificationPolicyV1,
  AgentDeferredStartupEligibilityInputV1,
  AgentExperimentalVendorResumeSupportContributionV1,
  AgentExperimentalVendorResumeSupportInputV1,
  AgentCliSessionCommandBuildInputV1,
  AgentCliSessionCommandPluginSettingsV1,
  AgentAccountSettingsContributionV1,
  AgentCliSessionCommandBuildOptionsResultV1,
  AgentCliSessionCommandDeclarationV1,
  AgentCliSessionCommandOptionsV1,
  AgentCliSessionCommandParsedArgsV1,
  AgentProviderCliAttachDeclarationV1,
  AgentProviderCliAttachHostFactsV1,
  AgentSettingsSelectedSystemToolInputV1,
  AgentSettingsSelectedSystemToolV1,
  AgentProviderCliAttachReachabilityV1,
  AgentProviderCliAttachTargetResolutionV1,
  AgentProviderCliAttachTargetV1,
  AgentRuntimeRegistrationOptions,
  AgentSessionStartupContributionV1,
  AgentSessionRunnerFactoryLocatorV1,
} from './registration.js';
export type {
  AgentConfigurationScalar,
  AgentHistoricalSourceTranscriptEvent,
  AgentLaunchEnvironment,
  AgentPermissionIntent,
  AgentSessionCancelResult,
  AgentSessionCompactRequest,
  AgentSessionCompactResult,
  AgentSessionConfigurationResult,
  AgentSessionConfigurationSnapshot,
  AgentSessionConfigurationUpdate,
  AgentSessionConnectedAccountSelection,
  AgentSessionInput,
  AgentSessionMcpLaunchConfig,
  AgentSessionMcpToolPolicy,
  AgentSessionSkillDelivery,
  AgentSessionOpenRequest,
  RuntimeDescriptorV1,
  AgentSessionProviderBinding,
  AgentSessionProviderBindingUpstream,
  AgentSessionRuntime,
  AgentSessionRuntimeCapabilitySupportLevel,
  AgentSessionRuntimeAuthApplyRequest,
  AgentSessionRuntimeAuthApplyResult,
  AgentSessionRuntimeAuthControl,
  AgentSessionRuntimeAuthIdentityRequest,
  AgentSessionRuntimeAuthIdentityResult,
  AgentSessionRuntimeEvent,
  AgentSessionSendRequest,
  AgentSessionSendResult,
  AgentSessionStartupInstructions,
  AgentSourceTranscriptObservation,
  TimestampedAgentValue,
} from './session.js';
export type {
  AgentSessionRuntimeCapabilities as AgentAuthoredSessionRuntimeCapabilities,
} from './session.js';
export type {
  AgentRuntimeSurfaces,
  AgentRuntimeForkSurface,
  AgentRuntimeHandoffSurface,
  AgentTerminalControlPresentation,
  AgentTerminalLaunchMetadata,
  AgentTerminalLaunchPlan,
  AgentTerminalLaunchRequest,
  AgentTerminalSurface,
} from './surfaces.js';

export {
  ACP_AGENT_CLI_TRANSPORT_TIMEOUTS,
  ACP_HAPPIER_MCP_BRIDGE_STATIC_APPROVAL_TOOL_NAMES,
  ACP_WRITE_LIKE_PERMISSION_KINDS,
} from '@happier-dev/agents/acpPresets';
export const createAcpToolNameInferencePreset: (
  options?: Readonly<{ shellBridgeHint?: boolean }>,
) => AgentAcpToolNameInference = canonicalCreateAcpToolNameInferencePreset;
export const normalizeAcpPermissionIntent: (
  permissionMode: string | null | undefined,
  fallback?: AgentPermissionIntent,
) => AgentPermissionIntent = canonicalNormalizeAcpPermissionIntent;
export const resolveAcpToolPermissionPolicy: (
  permissionMode: string | null | undefined,
) => Readonly<Record<string, 'allow' | 'ask' | 'deny'>> = canonicalResolveAcpToolPermissionPolicy;
export const AgentRuntimeJsonValueSchema: Readonly<{
  parse(value: unknown): JsonValue;
  safeParse(value: unknown):
    | Readonly<{ success: true; data: JsonValue }>
    | Readonly<{
        success: false;
        error: Readonly<{
          issues: readonly Readonly<{ message: string }>[];
        }>;
      }>;
}> =
  canonicalAgentRuntimeJsonValueSchema;
/** @realm any */
export const AgentSessionProviderBindingV1Schema: Readonly<{
  parse(value: unknown): AgentSessionProviderBinding;
  safeParse(value: unknown):
    | Readonly<{ success: true; data: AgentSessionProviderBinding }>
    | Readonly<{
        success: false;
        error: Readonly<{
          issues: readonly Readonly<{ message: string }>[];
        }>;
      }>;
}> =
  canonicalAgentSessionProviderBindingV1Schema;
export const AgentExecutionRunEventSchema: Readonly<{
  parse(value: unknown): AgentExecutionRunEvent;
  safeParse(value: unknown):
    | Readonly<{ success: true; data: AgentExecutionRunEvent }>
    | Readonly<{
        success: false;
        error: Readonly<{
          issues: readonly Readonly<{ message: string }>[];
        }>;
      }>;
}> = canonicalAgentExecutionRunEventSchema;
export const AgentSessionRuntimeEventSchema: Readonly<{
  parse(value: unknown): AgentSessionRuntimeEvent;
  safeParse(value: unknown):
    | Readonly<{ success: true; data: AgentSessionRuntimeEvent }>
    | Readonly<{
        success: false;
        error: Readonly<{
          issues: readonly Readonly<{ message: string }>[];
        }>;
      }>;
}> =
  canonicalAgentSessionRuntimeEventSchema;

/** Read a native retry attempt using the same constraint as published progress. */
export function readAgentSessionRuntimeRetryAttempt(input: unknown): number | undefined {
  const attempt = AgentSessionRuntimeRetryV1Schema.shape.attempt.safeParse(input);
  return attempt.success ? attempt.data : undefined;
}
export const parsePermissionIntentAlias: (raw: string) => AgentPermissionIntent | null =
  canonicalParsePermissionIntentAlias;

/** Native adapters consume the host's identity grammar, without authorizing arguments. */
export const isSessionPermissionShellToolName: (name: string) => boolean = canonicalIsSessionPermissionShellToolName;
export const parseSessionPermissionToolIdentifier: (identifier: string) => Readonly<{ name: string; spec?: string }> = canonicalParseSessionPermissionToolIdentifier;
export const matchSessionPermissionToolIdentifier: (identifier: string, toolName: string) =>
  | Readonly<{ kind: 'tool' }>
  | Readonly<{ kind: 'readPath'; spec: string }>
  | Readonly<{ kind: 'shellCommand'; spec: string }>
  | null = canonicalMatchSessionPermissionToolIdentifier;
export {
  isRuntimeConfigUpdateOutcomeApplied,
  isRuntimeConfigUpdateOutcomeDeferred,
} from '@happier-dev/agents/runtime/session/runtimeConfigUpdateOutcome';
export {
  resolveRecoverableTurnFailureRetryDecision,
  resolveRecoverableTurnFailureSecondFailure,
} from '@happier-dev/agents/runtime/session/recoverableTurnFailurePolicy';
export {
  buildShellCommand,
} from '@happier-dev/agents/process/shellCommand';
export {
  createAgentSessionPreAdmissionBuffer,
  createAgentSessionPreAdmissionOutput,
  describeCloudInputCustodyUnknown,
  publishAgentSessionInputCustody,
} from '@happier-dev/agents/runtime/session/preAdmissionBuffer';

/** @realm any */
export type { AgentSessionRealtimeStartRequestV1 } from '@happier-dev/protocol/runtime';
/** @realm any */
export { AgentProviderBindingMaterializationV1Schema } from '@happier-dev/protocol/providers/materialization/v1';
export { AgentSessionRealtimeStartRequestV1Schema, AgentSessionRealtimeStartResultV1Schema } from '@happier-dev/protocol/voice/realtime/agentSession';
export { SessionContextUsageSnapshotV1Schema } from '@happier-dev/protocol/usage/contextUsage';
export { projectAgentSessionModelsSnapshot } from './context.js';
export { UsageObservationContextSchema, UsageObservationCostSchema, UsageObservationScopeSchema, UsageObservationTokensSchema } from '@happier-dev/protocol/usage/usageAnalyticsContracts';

/** @realm any */
export {
  assertExperimentalAgentSessionRealtimeRuntime as assertAgentSessionRealtimeRuntime,
} from '../experimental/agentRuntime/realtime.js';
export { buildUsageObservationEffect } from '../usage.js';
export { estimateUsageModelCost } from '@happier-dev/protocol/usage/usageCost';
export type { UsageModelCostEstimate } from '@happier-dev/protocol/usage/usageCost';
export type {
  ResolvedUsageModelPrice,
  UsageModelPriceCatalog,
  UsageModelPriceOverridesV1,
  UsageModelPriceRates,
} from '@happier-dev/protocol/usage/usageModelPriceCatalog';
export { resolveUsageTokenCategories } from '@happier-dev/protocol/usage/usageTokenCategories';
export type { UsageAccountingMetadata } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
export { OPENAI_GPT56_PROMPT_CACHE_QUALIFICATION, PROMPT_CACHE_DURATIONS } from '@happier-dev/protocol/usage/coach/coachVendorFacts';
export {
  listHappierToolAutoApprovedNamesV1,
  listHappierToolAutoApprovedNameSpellingsV1,
} from '@happier-dev/protocol/tools/happierToolAutoApprovalV1';
export { formatMcpToolWireNameV1, parseMcpToolWireNameV1 } from '@happier-dev/protocol/mcp/servers/tools/mcpToolIdentityV1';
export type { McpToolIdentityV1 } from '@happier-dev/protocol/mcp/servers/tools/mcpToolIdentityV1';
export {
  AGENT_STARTUP_FAILURE_PREVIEWS,
  readAgentStartupFailureCode,
  type AgentStartupFailureCode,
} from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
export { SessionGoalControlFailureV1Schema } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateRpc';
export {
  SESSION_EVENT_ACTION_SIDECAR_KEY,
  SESSION_OPEN_URL_ACTION_LABEL_KEYS,
  type SessionOpenUrlActionV1,
} from '@happier-dev/protocol/sessions/messages/sessionEventActionV1';
export { isSessionModeSelectionUnavailable } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';

export type { AgentAcpHistorySession } from './acp.js';
export type {
  AgentAcpMcpInputPolicy,
  AgentAcpStderrMatchRule,
  AgentAcpStderrRules,
  AgentAcpStderrStatusErrorRule,
  AgentAcpTimeouts,
  AgentAcpToolNameInference,
  AgentAcpToolNamePattern,
  AgentAcpToolNameResolver,
  PluginAgentAcpNativeSessionMcpConfigV2,
  PluginAgentAcpMcpInputPolicyV2,
  PluginAgentAcpSkillsSessionDeliveryV2,
} from './acpTypes.js';
export type {
  AgentProviderBindingEnvironmentEntry,
  AgentProviderBindingModel,
} from './providerBinding.js';
export type {
  AgentSessionDisposeReason,
  AgentSessionProviderCheckpoint,
} from './session.js';
export type {
  AgentSessionActiveInputBinding,
  AgentSessionActiveInputService,
  AgentSessionActiveInputStatus,
  AgentSessionHookPluginDirCreateRequest,
  AgentSessionHookProviderPayload,
  AgentSessionInFlightConfigurationOutcome,
  AgentSessionModel,
  AgentSessionModelOption,
  AgentSessionModelOptionChoice,
  AgentSessionModelsService,
  AgentSessionModelsSnapshot,
  AgentSessionModelsSource,
  AgentSessionModesService,
  AgentSessionModesSnapshot,
  AgentSessionModesSource,
  AgentSessionProviderTranscriptPublishRequest,
  AgentSessionTerminalComposerClearOutcome,
  AgentSessionWorkflowActivityService,
  AgentTranscriptFileFollowLine,
} from './context.js';
/** @realm any */
export type {
  ExperimentalAgentSessionRealtimeRuntime as AgentSessionRealtimeRuntime,
  AgentSessionRealtimeAvailability,
  AgentSessionRealtimeConversation,
  AgentSessionRealtimeHandle,
  AgentSessionRealtimeLifecycleEvent,
  AgentSessionRealtimeStartInput,
  AgentSessionRealtimeStartResult,
  AgentSessionRealtimeStopResult,
} from '../experimental/agentRuntime/realtime.js';
/** @realm any */
export type { UsageObservationEffectV1 } from '../usage.js';

export type {
  AgentSessionPreAdmissionBuffer,
  AgentSessionPreAdmissionBufferResult,
} from '@happier-dev/agents/runtime/session/preAdmissionBuffer';

/**
 * Author-safe metadata supplied to Agent attach callbacks.
 * @realm any
 */
export type AttachSessionMetadata = AttachSessionMetadataV1;

/**
 * Author-safe parent metadata supplied to Agent fork callbacks.
 * @realm any
 */
export type ForkSessionMetadata = ForkSessionMetadataV1;

/**
 * Author-safe Session metadata supplied to Agent handoff exports.
 * @realm any
 */
export type HandoffExportSessionMetadata = HandoffExportSessionMetadataV1;
export type {
  ClaudeHandoffExportDiagnosticV1,
  ClaudeHandoffTargetImportDiagnosticV1,
} from '@happier-dev/protocol/sessions/control/handoff/handoffStatus';
export {
  readCodexAppServerTransport,
  readLegacyCodexRuntimeHandle,
} from '@happier-dev/protocol/sessions/metadata/runtime-descriptor-compat';

export type AgentTerminalSessionIdentityFieldId =
  | 'identity.runtimeDescriptor'
  | 'identity.providerSessionId';

export type AgentTerminalSessionStateUpdate =
  | Readonly<{
      fieldId: 'identity.runtimeDescriptor';
      value: Readonly<{
        v: 1;
        agentId: string;
        agent: Readonly<Record<string, unknown>>;
      } & Record<string, unknown>>;
      updatedAt?: number;
    }>
  | Readonly<{
      fieldId: 'identity.providerSessionId';
      value: string;
      updatedAt?: number;
    }>;

/** Author-safe receipt emitted by Agent-owned Session surfaces. */
export type AgentSurfaceOperationReceiptV1 = Readonly<{
  operationId?: string;
  providerOperationId?: string;
  diagnostics?: readonly AgentSurfaceDiagnosticV1[];
  sessionStateUpdates?: readonly AgentTerminalSessionStateUpdate[];
}>;

export type AgentSurfaceResultV1<
  TValue,
  TCode extends string = AgentSurfaceBaseFailureCodeV1,
> =
  | Readonly<{
      ok: true;
      value: TValue;
      receipt?: AgentSurfaceOperationReceiptV1;
    }>
  | Readonly<{
      ok: false;
      code: TCode | AgentSurfaceBaseFailureCodeV1;
      message?: string;
      retryable?: boolean;
      receipt?: AgentSurfaceOperationReceiptV1;
      diagnostics?: readonly AgentSurfaceDiagnosticV1[];
    }>;

export type AttachAvailabilityRequest = Readonly<{
  operation: 'attach';
  sessionId: string;
  metadata: AttachSessionMetadata;
  currentMachineId?: string | null;
  sessionMachineId?: string | null;
  hasLocalAttachmentInfo?: boolean;
  depth?: 'metadata' | 'live';
}>;

export type AttachRequest = Readonly<{
  sessionId: string;
  metadata: AttachSessionMetadata;
  /** Cancels only the foreground attach client; the provider Session remains alive. */
  signal?: AbortSignal;
}>;

export type AttachFailureCode =
  | 'attach_target_unreachable'
  | 'local_attachment_required'
  | 'attach_failed';

export type AttachSurface = Readonly<{
  evaluateAvailability?: (
    request: AttachAvailabilityRequest,
  ) => AgentSurfaceAvailabilityV1 | Promise<AgentSurfaceAvailabilityV1>;
  attach: (
    request: AttachRequest,
  ) => AgentSurfaceResultV1<Readonly<{ exitCode: number | null }>, AttachFailureCode>
    | Promise<AgentSurfaceResultV1<Readonly<{ exitCode: number | null }>, AttachFailureCode>>;
}>;

export type AgentAuthorRestoreCheckpointResult =
  | Readonly<{
      ok: true;
      outcome: 'completed' | 'partial';
      restoredScopes: readonly CheckpointRestoreScopeV1[];
      failedScopes?: readonly Readonly<{
        scope: CheckpointRestoreScopeV1;
        code: RestoreCheckpointFailureCodeV1;
        message?: string;
      }>[];
      receipt?: AgentSurfaceOperationReceiptV1;
      diagnostics?: readonly AgentSurfaceDiagnosticV1[];
    }>
  | Readonly<{
      ok: false;
      code: RestoreCheckpointFailureCodeV1;
      message?: string;
      retryable?: boolean;
      receipt?: AgentSurfaceOperationReceiptV1;
      diagnostics?: readonly AgentSurfaceDiagnosticV1[];
    }>;

export type CheckpointSurface = Readonly<{
  evaluateAvailability?: (
    request: CheckpointAvailabilityRequestV1,
  ) => AgentSurfaceAvailabilityV1 | Promise<AgentSurfaceAvailabilityV1>;
  list?: (
    request: ListCheckpointsRequestV1,
  ) => readonly CheckpointDescriptorV1[] | Promise<readonly CheckpointDescriptorV1[]>;
  resolveRestoreTarget?: (
    request: ResolveCheckpointRestoreTargetRequestV1,
  ) => CheckpointProviderTargetRefV1 | null | Promise<CheckpointProviderTargetRefV1 | null>;
  checkpoint?: (
    request: CreateCheckpointRequestV1,
  ) => CheckpointDescriptorV1 | Promise<CheckpointDescriptorV1>;
  restore?: (
    request: RestoreCheckpointRequestV1,
  ) => AgentAuthorRestoreCheckpointResult | Promise<AgentAuthorRestoreCheckpointResult>;
}>;

export type AgentSessionLaunchHintsV1 = Readonly<{
  directory?: string;
  environmentVariables?: Readonly<Record<string, string>>;
  sessionStateUpdates?: readonly AgentTerminalSessionStateUpdate[];
}>;

export type AcpLoadSessionResultV1 = AgentSurfaceResultV1<Readonly<{
  providerSessionId: string;
  sessionStateUpdates?: readonly AgentTerminalSessionStateUpdate[];
}>>;

export type AcpForkSessionResultV1 = AcpLoadSessionResultV1;

export type AcpSessionOperationsV1 = Readonly<{
  loadSession(
    request: AcpLoadSessionRequestV1,
  ): AcpLoadSessionResultV1 | Promise<AcpLoadSessionResultV1>;
  forkSession(
    request: AcpForkSessionRequestV1,
  ): AcpForkSessionResultV1 | Promise<AcpForkSessionResultV1>;
}>;

export type ForkResultV1 = Readonly<{
  providerSessionId: string;
  launch: AgentSessionLaunchHintsV1;
}>;

export type HandoffImportResultV1 = Readonly<{
  providerSessionId: string;
  source?: Readonly<{ kind: string }>;
  launch: AgentSessionLaunchHintsV1;
}>;

export type {
  AcpForkSessionRequestV1,
  AcpLoadSessionRequestV1,
  AgentSurfaceBaseFailureCodeV1,
  AgentSurfaceDiagnosticV1,
  CheckpointAvailabilityOperationV1,
  CheckpointAvailabilityRequestV1,
  CheckpointDescriptorV1,
  CheckpointProviderTargetRefV1,
  CheckpointRestoreAnchorEvidenceV1,
  CheckpointRestoreAnchorV1,
  CheckpointRestoreScopeV1,
  CheckpointTimingV1,
  CreateCheckpointRequestV1,
  ForkPointV1,
  HandoffExportResultV1,
  HandoffFailureCodeV1,
  HandoffImportRequestV1,
  ListCheckpointsRequestV1,
  RecoverableTurnFailurePromptMode,
  RecoverableTurnFailureRetryDecision,
  RecoverableTurnFailureSecondFailureDecision,
  ResolveCheckpointRestoreTargetRequestV1,
  RestoreCheckpointByAnchorRequestV1,
  RestoreCheckpointByTargetRequestV1,
  RestoreCheckpointFailureCodeV1,
  RestoreCheckpointRequestV1,
  RuntimeConfigUpdateOutcomeV1,
  RuntimeOutboundTranscriptUsageObservationV1,
  TerminalAttachmentId,
  TerminalControlCapture,
  TerminalControlCaptureResult,
  TerminalControlSendFailureReason,
  TerminalControlSendResult,
  TerminalControlUnsupportedReason,
  TerminalHostAttachMetadata,
  TerminalInjectionDuplicateRisk,
  TerminalInjectionFailurePhase,
  TerminalInputReadinessStatusV1,
  TerminalInputReadinessV1,
  TerminalSpecialKey,
} from '@happier-dev/agents';
export type { ShellCommandDialect } from '@happier-dev/agents/process/shellCommand';
/** @realm any */
export type {
    AgentProviderBindingLaunchMaterializationV1,
    AttachSurfaceStaticMetadataV1,
    ProviderBindingCanonicalJsonValue,
} from '@happier-dev/protocol';
export type {
    AgentSurfaceAvailabilityV1,
    PluginAgentAcpTransport as AgentAcpTransport,
    ProviderBoundModelRef,
    ProviderTranscriptDispatchRequestV1,
    RuntimeConfigOutcomeChangeKeyV1,
    RuntimeConfigOutcomeStatusV1,
    RuntimeConfigOutcomeTimingV1,
    SkillCatalogItemV1,
    SkillCatalogV1,
    TranscriptRawAgentEventV1,
    VendorPluginCatalogItemV1,
    VendorPluginCatalogV1,
} from '@happier-dev/protocol';
/** @realm any */
export type {
  SessionContextUsageSnapshotV1,
  UsageObservationContext,
  UsageObservationCost,
  UsageObservationScope,
  UsageObservationTokens,
} from '@happier-dev/protocol/runtime';

export type ForkAvailabilityRequestV1 = Readonly<{
  operation: 'fork' | 'resolveReplayChildLaunch';
  parentSessionId: string;
  parentMetadata: ForkSessionMetadata;
  directory: string;
  forkPoint: ForkPointV1;
}>;

export type ForkRequestV1 = Readonly<{
  parentSessionId: string;
  parentMetadata: ForkSessionMetadata;
  directory: string;
  forkPoint: ForkPointV1;
  acp?: AcpSessionOperationsV1;
}>;

export type ReplayForkChildLaunchRequestV1 = Readonly<{
  parentSessionId: string;
  parentMetadata: ForkSessionMetadata;
  directory: string;
  forkPoint: ForkPointV1;
}>;

export type ForkSurfaceV1 = Readonly<{
  evaluateAvailability?: (
    request: ForkAvailabilityRequestV1,
  ) => AgentSurfaceAvailabilityV1 | Promise<AgentSurfaceAvailabilityV1>;
  fork?: (request: ForkRequestV1) => ForkResultV1 | null | Promise<ForkResultV1 | null>;
  resolveReplayChildLaunch?: (
    request: ReplayForkChildLaunchRequestV1,
  ) => AgentSessionLaunchHintsV1 | null | Promise<AgentSessionLaunchHintsV1 | null>;
}>;

export type HandoffAvailabilityRequestV1 = Readonly<{
  operation: 'exportBundle' | 'importBundle';
  sessionId?: string;
  metadata?: HandoffExportSessionMetadata;
  /** Host-owned transcript custody supplied as an availability fact. */
  transcriptStorage?: 'direct' | 'persisted';
}>;

export type HandoffExportRequestV1 = Readonly<{
  sessionId: string;
  metadata: HandoffExportSessionMetadata;
  directory: string;
}>;

/** Read-only native-state lookup under the target's effective launch environment. */
export type HandoffExistingStateRequestV1 = Readonly<{
  sessionId: string;
  metadata: HandoffExportSessionMetadata;
  targetDirectory: string;
  /** Complete effective child environment when supplied; do not restore removed daemon variables. */
  environmentVariables?: Readonly<Record<string, string>>;
}>;

/** Declaration-neutral runtime identity for focused Agent handoff leaves. */
export type HandoffRuntimeDescriptorV1 = Readonly<{
  v: 1;
  agentId: string;
  agent: Readonly<Record<string, unknown>>;
} & Record<string, unknown>>;

export type HandoffMediaScannableRecordsRequestV1 = Readonly<{
  bundle: Readonly<Record<string, unknown>>;
}>;

export type HandoffRuntimeLocalMetadataIdentityV1 = Readonly<{
  machineId: string | null;
  workingDirectory: string | null;
  transcriptStorage: 'direct' | 'persisted' | null;
  vendorResumeId: string;
}>;

export type HandoffRuntimeLocalExternalSessionSourceV1 = Readonly<{
  kind: string;
} & Record<string, JsonValue>>;

/** Agent-owned source details; host owns the resulting persisted link. */
export type HandoffRuntimeLocalMetadataV1 = Readonly<Partial<{
  externalSessionSource: HandoffRuntimeLocalExternalSessionSourceV1;
}>>;

export type HandoffRuntimeLocalMetadataRequestV1 = Readonly<{
  identity: HandoffRuntimeLocalMetadataIdentityV1;
  runtimeDescriptorV1: HandoffRuntimeDescriptorV1;
}>;

export type HandoffNativeTranscriptPathCandidateV1 = Readonly<{
  path: string;
  containmentRoot: string;
}>;

export type HandoffNativeTranscriptPathCandidateRequestV1 = Readonly<{
  identity: Readonly<{
    v: 1;
    vendorResumeId: string;
  }>;
  runtimeDescriptorV1: HandoffRuntimeDescriptorV1;
}>;

export type HandoffSurfaceV1 = Readonly<{
  evaluateAvailability?: (
    request: HandoffAvailabilityRequestV1,
  ) => AgentSurfaceAvailabilityV1 | Promise<AgentSurfaceAvailabilityV1>;
  exportBundle: (
    request: HandoffExportRequestV1,
  ) => AgentSurfaceResultV1<HandoffExportResultV1, HandoffFailureCodeV1>
    | Promise<AgentSurfaceResultV1<HandoffExportResultV1, HandoffFailureCodeV1>>;
  importBundle: (
    request: HandoffImportRequestV1,
  ) => AgentSurfaceResultV1<HandoffImportResultV1, HandoffFailureCodeV1>
    | Promise<AgentSurfaceResultV1<HandoffImportResultV1, HandoffFailureCodeV1>>;
  resolveExistingState?: (
    request: HandoffExistingStateRequestV1,
  ) => AgentSurfaceResultV1<HandoffImportResultV1, HandoffFailureCodeV1>
    | Promise<AgentSurfaceResultV1<HandoffImportResultV1, HandoffFailureCodeV1>>;
  extractMediaScannableRecords?: (
    request: HandoffMediaScannableRecordsRequestV1,
  ) => readonly unknown[] | Promise<readonly unknown[]>;
  buildRuntimeLocalMetadata?: (
    request: HandoffRuntimeLocalMetadataRequestV1,
  ) => HandoffRuntimeLocalMetadataV1 | null | Promise<HandoffRuntimeLocalMetadataV1 | null>;
  resolveNativeTranscriptPathCandidate?: (
    request: HandoffNativeTranscriptPathCandidateRequestV1,
  ) => HandoffNativeTranscriptPathCandidateV1
    | null
    | Promise<HandoffNativeTranscriptPathCandidateV1 | null>;
}>;

export type { RuntimeOutboundTranscriptToolNormalizationV1 } from '@happier-dev/agents';
export type { ToolNormalizationSourceV3 } from '@happier-dev/protocol';

/** Canonical terminal paste framing; Agent runtimes must not copy escape sequences. */
export const TERMINAL_BRACKETED_PASTE_START: string = canonicalTerminalBracketedPasteStart;
export const TERMINAL_BRACKETED_PASTE_END: string = canonicalTerminalBracketedPasteEnd;

export { extractShellCommand } from '@happier-dev/protocol/activity/shellCommand';
export type { ResolvedMcpToolIdentityV1 } from '@happier-dev/protocol/mcp/servers/tools/mcpToolIdentityV1';
