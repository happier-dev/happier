import semver from 'semver';
import { makeHappierAuthoredPromptTextInert } from '@/agent/runtime/prompt/happierAuthoredPromptText';
import { sessionProcessEnvironment } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { createAcpProviderJournalFollower, createAcpProviderJournalReader } from '@/plugins/runtime/context/transcripts/acpProviderJournal';
import type { MemberTranscriptFilesystemWithNativeHome } from '@/plugins/runtime/context/transcripts/fileFollowGrants';
import { createPublicProviderTurns } from './providerTurns';
import { createAcpManagedSessionHooks } from './managedSessionHooks';
import { createManagedSessionHookFileOperations } from '@/session/actions/externalSessions/managedSessionHookFiles';
import { requestAcpProcessFork } from './processFork';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk';
import { redactBugReportSensitiveText } from '@happier-dev/protocol/bugs/reports/redaction';
import { PluginAgentAcpTransportSchema } from '@happier-dev/protocol/plugins/contributions/agentAcpTransport';
import { resolveCausalPermissionMode } from '@/agent/permissions/causalPermissionMode';
import { isGenericSubAgentToolName } from '@happier-dev/protocol/tools/v2/subAgentFamilies';
import type { PluginAgentAcpTransport } from '@happier-dev/protocol';
import { AgentLaunchEnvironmentV1Schema, AgentRuntimeDiagnosticDataV1Schema, AgentRuntimeJsonValueV1Schema, AgentSessionConfigurationSnapshotV1Schema, AgentSessionConfigurationUpdateV1Schema, AgentSessionProviderCheckpointV1Schema } from '@happier-dev/protocol/runtime/agentSessionV1';
import {
  isWorkflowInteractionCapacityError,
  WORKFLOW_INTERACTION_CAPACITY_EXCEEDED,
} from '@/agent/permissions/interactionPersistenceError';
import { AgentInputImageUnavailableError, type AgentAcpTerminalEvidence } from '@happier-dev/plugin-sdk/agents/runtime';
import type {
  AgentAcpCompletionEvidenceOutcome,
  AgentAcpHistorySession,
  AgentAcpModel,
  AgentAcpModelState,
  AgentAcpRuntimeDefinition,
  AgentAcpRuntimeOptions,
  AgentExecutionRunConversationEventV1,
  AgentExecutionRunConversationRuntimeV1,
  AgentExecutionRunConversationSendOptionsV1,
  AgentExecutionRunOpenRequest,
  AgentSessionCancelResult,
  AgentSessionConfigurationResult,
  AgentSessionConfigurationSnapshot,
  AgentSessionConfigurationUpdate,
  AgentSessionSendRequest,
  AgentSessionSendResult,
  AgentSessionOpenRequest,
  AgentSessionHostServices,
  AgentSessionInputFilesService,
  AgentSessionRuntime,
  AgentSessionRuntimeEvent,
} from '@happier-dev/plugin-sdk/agents/runtime';
import type { SessionMediaService } from '@happier-dev/plugin-sdk/sessions';
import type { JsonValue, PluginDiagnosticData } from '@happier-dev/plugin-sdk';
import type { ExecService } from '@happier-dev/plugin-sdk/exec';
import { RequestError, type ContentBlock, type PromptRequest } from '@agentclientprotocol/sdk/unstable';
import {
  publishAgentSessionInputCustody,
  type AgentSessionPreAdmissionBuffer,
  type AgentSessionPreAdmissionBufferResult,
} from '@happier-dev/agents/runtime/session/preAdmissionBuffer';
import type { HostCurrentSessionInteractionsService as PluginCurrentSessionInteractionsService } from '@/agent/runtime/state/currentSessionUiTypes';
import { createHash, randomUUID } from 'node:crypto';
import { extname, isAbsolute, join, relative, sep } from 'node:path';

import { createSessionTaskSnapshotPublisher, type WorkStatePublisher } from '@happier-dev/plugin-sdk/sessions/work-state';
import { getAgentSessionModeDescriptor, isSessionModeConfigOptionId, normalizeBundledAgentRoutingId, resolveRecoverableTurnFailureRetryDecision, resolveSessionAgentModeId, type AgentId } from '@happier-dev/agents';
import { clearAcpConfigOptionIntentSessionMetadata } from '@happier-dev/agents/session/state/metadataWriters';
import type { ApiSessionClient } from '@/api/session/sessionClient';
import { GENERIC_CONTINUATION_RESUME_PROMPT } from '@/daemon/connectedServices/continuation/continuationResumePrompt';
import { createAcpBackend, type CreateAcpBackendOptions } from '@/agent/acp/createAcpBackend';
import { findReasoningEffortOption, PROVIDER_REASONING_EFFORT_OPTION_ID } from '@happier-dev/protocol/providers/catalog/reasoningEffort';
import { AGENT_STARTUP_FAILURE_PREVIEWS, readAgentStartupFailureCode } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { AGENT_SESSION_RUNTIME_LIMITS_CANDIDATE_V1 } from '@happier-dev/protocol/runtime/agentSessionLimitsV1';
import { INPUT_STOPPED_BEFORE_READ, STEER_REQUIRES_OWN_TURN } from '@happier-dev/protocol/sessions/messages/pendingDeliveryBlockedReason';
import type { AcpBackend, AcpBackendOptions } from '@/agent/acp/AcpBackend';
import type { AcpFailedTurnContinuationDecider, AcpTurnOutcome } from '@/agent/acp/turn/outcome';
import type {
  AcpPromptSubmissionResult,
  AcpPromptSubmissionSettledResult,
} from '@/agent/acp/runtime/acpRuntimeBackendContract';
import type { SessionModel, SessionModelState } from '@/agent/acp/sessionSettings/sessionSettingsState';
import {
  defineAcpExtensionNotification,
  defineAcpExtensionRequest,
  type AcpExtensionHandlerContext,
  type AcpExtensionRegistration,
} from '@/agent/acp/connection/types';
import type { AgentMessage } from '@/agent/core/AgentMessage';
import { DefaultTransport } from '@/agent/transport';
import { DEFAULT_IDLE_TIMEOUT_MS } from '@/agent/acp/sessionUpdateHandlers';
import { carryHolderReplayRange, getHolderReplayRecord, setHolderReplayCommit, type HolderReplayCommit } from '@happier-dev/agent-session-host/sessionHolderReplayPosition';
import type { UnattributedApproval } from '@happier-dev/agent-session-host/nativeSessionOperationTypes';
import { createAgentSessionRuntimeEventStream } from '@happier-dev/agent-session-host/agentSessionRuntimeEventStream';
import type { AcpReplayHistorySessionClient, AcpReplaySidechainSessionClient } from '@/agent/acp/sessionClient';
import type { SendAgentSessionMediaCommittedRequest } from '@/api/session/client/transcript/sessionMediaBridge';
import { createAcpTransportHandlerFromDefinition } from '@/agent/acp/runtime/definition/transport';
import { appendAcpPermissionModeArgs } from '@/agent/acp/runtime/definition/launch';
import {
  resolveAcpTransportLaunch,
  type PublicAcpHostLaunch,
  type PublicAcpManagedDependencies,
  type PublicAcpResolvedTransport,
  type PublicAcpSystemTools,
  type PublicAcpTransportTimeouts,
} from '@/agent/acp/runtime/launch/acpTransportLaunch';
import {
  prepareNativeSessionConfig,
  type NativeSessionConfigDelivery,
} from '@/agent/acp/runtime/definition/nativeSessionConfig';
import { prepareAcpSessionSkills } from '@/agent/acp/runtime/definition/skillsSessionDelivery';
import { buildScopedProcessEnv, stripUnsetEnvironmentVariables } from '@/utils/processEnv/buildScopedProcessEnv';
import { authorizeResolvedAgentNativeExecLaunchForHost, readAgentNativeHolderLaunchForHost, spawnAgentNativeProcessForHost, type HostAuthorizedPluginExecLaunch } from '@/plugins/runtime/invocation/services/exec';
import { buildAcpToolNameResolverInput, createAcpToolIdentity } from '@/agent/acp/toolCalls';
import { canonicalizeToolNameV2 } from '@/agent/tools/normalization';
import { importAcpReplayHistoryV1 } from '@/agent/acp/history/importAcpReplayHistory';
import { createAcpRewindControl } from '@/agent/acp/history/createAcpRewindControl';
import { resolveAgentSessionRollbackControl } from '@happier-dev/agent-session-host/agentSessionRollbackControl';
import {
  isNamespacedAcpExtensionMethod,
  requestAcpHistoryExtension,
} from '@/agent/acp/history/acpHistoryExtensionMethods';
import { logger } from '@/ui/logger';
import {
  applyAcpRuntimeSessionConfigOption,
  applyAcpRuntimeSessionMode,
  applyAcpRuntimeSessionModel,
} from '@/agent/acp/runtime/sessionControls/applySessionControls';
import {
  isSessionModeConfigOption,
  readSessionModelStateFromSessionResponse,
  readSessionModelStateFromSessionResponseAwaitable,
  offersSessionConfigOptionValue,
  resolveAdvertisedSessionConfigOptionIds,
  resolveSessionModelConfigOption,
} from '@/agent/acp/sessionSettings/sessionSettingsState';

import { ACP_EMPTY_PROVIDER_RESPONSE, createPublicAcpDiagnostic as diagnostic } from './diagnostic';
import { readAcpTerminalPreview } from '@/agent/runtime/session/errors/sessionRuntimeIssuePreview';
import { createPublicAcpPermissionHandler } from './createPublicAcpPermissionHandler';
import { readApprovalLevelModeIds, resolvePermissionMode } from './permissionMode';
import { importToolSidechain } from './importToolSidechain';
import { buildAcpPromptContentBlocks } from './buildAcpPromptContentBlocks';
import { createAgentInputFilesService } from '@/session/attachments/createAgentInputFilesService';
import { resolveSessionAgentPath } from '@/subprocess/supervision/sessionTargetRelay';
import { createPublicAcpPreAcknowledgementBuffer } from './publicAcpPreAcknowledgementBuffer';
import { deliverAcpSteer, observeAcpSteerReceipt, prepareAcpSteer } from './deliverAcpSteer';
import { createAcpToolUpdatePolicy } from './acpToolUpdatePolicy';
import { projectAcpCompletedChildReplay, projectAcpOutputDiagnostic, projectAcpOutputFailureNotice, projectAcpSessionUpdate, projectAcpTerminalEvidence, projectAcpToolChildObservations, publishAcpSessionUpdateDiagnostic, readAcpSessionRetryEvidence, type AcpSessionDiagnosticPublisher } from './sessionUpdateProjection';
import { createAcpNativeChildActivity } from './nativeChildActivity';
import { readAcpRequestErrorCode } from '@/agent/acp/withRetry';
import { buildUsageObservedMeasurementFromTokenCountMessage } from '../tokenCountForwarding';
import { createPublicAcpSessionCatalogs } from './publicAcpSessionCatalogs';
import { createAcpSessionInfoTitleUpdater, type AcpSessionTitleTarget } from './sessionInfoTitle';

export type {
  PublicAcpHostLaunch,
  PublicAcpManagedDependencies,
  PublicAcpSystemTools,
} from '@/agent/acp/runtime/launch/acpTransportLaunch';

export type PublicAcpComposerDependencies = Readonly<{
  pluginId: string;
  agentId: string;
  signal: AbortSignal;
  isCurrent(): boolean;
  readOnlyPermissionModeConfigOptionId?: string;
  workflowTriggerAsk?: true;
  executionRunId?: string;
  attachedRunPermissionMode?: string;
  systemTools: PublicAcpSystemTools;
  managedDependencies?: PublicAcpManagedDependencies;
  /** The host invocation's Exec owner; never supplied by the Agent declaration. */
  exec?: ExecService;
  nativeLaunch?: NonNullable<Parameters<ExecService['spawn']>[1]>['nativeLaunch'];
  interactions: PluginCurrentSessionInteractionsService;
  enqueuePlanRevision?: import('@/agent/acp/permissions/acpPermissionHandler').AcpPermissionCallContext['admitPlanRevision'];
  media: SessionMediaService;
  /** The Run's own image reader. A Session reads its attachments from its directory. */
  inputFiles?: AgentSessionInputFilesService;
  models: AgentSessionHostServices['models'];
  modes: AgentSessionHostServices['modes'];
  publishWorkStatus?: AgentSessionHostServices['publishWorkStatus'];
  transcripts?: AcpSessionDiagnosticPublisher;
  resolveMemberTranscriptFilesystem?: () => Promise<MemberTranscriptFilesystemWithNativeHome | undefined>;
  planWorkState?: WorkStatePublisher;
  titleSession?: AcpSessionTitleTarget;
  configOptionMetadata?: Pick<ApiSessionClient, 'updateMetadataAsCurrentPublisher'>;
  resumeHistorySession?: AcpReplayHistorySessionClient;
  sidechainSession?: AcpReplaySidechainSessionClient;
  sendAgentSessionMediaCommitted?: AcpReplaySidechainSessionClient['sendAgentSessionMediaCommitted'];
  transformAgentChildLaunchEnvironment?: (
    environment: Readonly<Record<string, string>>,
  ) => Readonly<Record<string, string>>;
  transformAgentRequest?: (
    payload: Readonly<Record<string, unknown>>,
    options: Readonly<{ signal: AbortSignal }>,
  ) => Promise<Readonly<Record<string, unknown>>>;
  /** Host-only launch custody for Account-configured ACP backends. */
  resolveHostLaunch?: PublicAcpHostLaunchResolver;
}>;

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isAcpContentBlock(value: unknown): value is ContentBlock {
  if (!isRecord(value) || typeof value.type !== 'string') return false;
  if (value.type === 'text') return typeof value.text === 'string';
  if (value.type === 'image' || value.type === 'audio') {
    return typeof value.data === 'string' && typeof value.mimeType === 'string';
  }
  if (value.type === 'resource_link') {
    return typeof value.name === 'string' && typeof value.uri === 'string';
  }
  if (value.type !== 'resource' || !isRecord(value.resource)) return false;
  return typeof value.resource.uri === 'string'
    && (typeof value.resource.text === 'string' || typeof value.resource.blob === 'string');
}

function readAcpPromptRequest(value: unknown): PromptRequest | null {
  if (
    !isRecord(value)
    || typeof value.sessionId !== 'string'
    || value.sessionId.trim().length === 0
    || !Array.isArray(value.prompt)
    || !value.prompt.every(isAcpContentBlock)
  ) return null;
  const metadata = value._meta;
  if (metadata !== undefined && metadata !== null && !isRecord(metadata)) return null;
  return {
    sessionId: value.sessionId,
    prompt: [...value.prompt],
    ...(metadata === undefined ? {} : { _meta: metadata }),
  };
}

export type PublicAcpAwaitableAdapter = Readonly<{
  selectAuthMethod?: (
    context: Parameters<NonNullable<Extract<
      NonNullable<AgentAcpRuntimeDefinition['auth']>,
      { selectMethod: unknown }
    >['selectMethod']>>[0],
  ) => Promise<ReturnType<NonNullable<Extract<
    NonNullable<AgentAcpRuntimeDefinition['auth']>,
    { selectMethod: unknown }
  >['selectMethod']>>>;
  projectModel?: (
    rawModel: JsonValue,
    normalizedModel: AgentAcpModel,
  ) => Promise<AgentAcpModel>;
  projectUpdate?: (
    input: Parameters<NonNullable<
      NonNullable<AgentAcpRuntimeDefinition['models']>['projectUpdate']
    >>[0],
  ) => Promise<ReturnType<NonNullable<
    NonNullable<AgentAcpRuntimeDefinition['models']>['projectUpdate']
  >>>;
  projectSetModelResponse?: (
    input: Parameters<NonNullable<
      NonNullable<AgentAcpRuntimeDefinition['models']>['projectSetModelResponse']
    >>[0],
  ) => Promise<ReturnType<NonNullable<
    NonNullable<AgentAcpRuntimeDefinition['models']>['projectSetModelResponse']
  >>>;
  resolveToolName?: (
    input: Parameters<NonNullable<AgentAcpRuntimeDefinition['toolNameResolver']>>[0],
  ) => Promise<ReturnType<NonNullable<AgentAcpRuntimeDefinition['toolNameResolver']>>>;
  sanitizeToolUpdate?: (
    update: Readonly<Record<string, unknown>>,
  ) => Promise<Readonly<Record<string, unknown>>>;
  projectGeneratedMedia?: (
    input: Parameters<NonNullable<
      NonNullable<AgentAcpRuntimeDefinition['generatedMedia']>['projectTerminalOutput']
    >>[0],
  ) => Promise<ReturnType<NonNullable<
    NonNullable<AgentAcpRuntimeDefinition['generatedMedia']>['projectTerminalOutput']
  >>>;
  projectUserMessageProviderCheckpoint?: (input: JsonValue) => Promise<JsonValue | null>;
  buildForkParams?: (
    input: Parameters<Extract<
      NonNullable<AgentAcpRuntimeDefinition['history']>['fork'],
      { buildParams: unknown }
    >['buildParams']>[0],
  ) => Promise<JsonValue>;
  readForkProviderSessionId?: (response: JsonValue) => Promise<string | null>;
}>;

type AgentAcpGeneratedMediaDescriptor = NonNullable<
  ReturnType<
    NonNullable<AgentAcpRuntimeDefinition['generatedMedia']>['projectTerminalOutput']
  >
>[number];

type ProcessExit = Readonly<{ code: number | null; signal: NodeJS.Signals | null }>;
type AcpTransportTermination =
  | Readonly<{ kind: 'processExit'; exit: ProcessExit }>
  | Readonly<{ kind: 'connectionLost'; detail: string }>;
export type PublicAcpHostLaunchResolver = (
  request: Readonly<Pick<AgentSessionOpenRequest, 'cwd' | 'launchEnvironment'>>,
) => PublicAcpHostLaunch | Promise<PublicAcpHostLaunch>;
type ProjectedBackendMessage = AgentMessage & Readonly<{
  sessionUpdateProjection?: ReturnType<typeof projectAcpSessionUpdate>;
  outputInterrupted?: boolean;
}>;
type SteerPermissionInput = Readonly<Pick<AgentSessionSendRequest, 'causalPermissionAuthority' | 'verifiedPresentOwner'>>;
const ACP_EMPTY_ANSWER_PREVIEW = 'The agent finished without returning an answer.';

type ActiveTurn = {
  turnId: string;
  /** Absent for a turn adopted from a crashed runner: its input was admitted there. */
  inputIds?: AgentSessionSendRequest['inputIds'];
  delivery: 'newTurn' | 'followUp';
  /** Immutable authority from the exact input that opened this turn. */
  causalPermissionAuthority?: AgentSessionSendRequest['causalPermissionAuthority'];
  /** The input that opened the turn came from the present Session owner. */
  followsSessionPolicy?: true;
  steerPermissionInputs?: Set<SteerPermissionInput>;
  cancelCause: 'user' | 'hostShutdown' | 'sessionDispose' | 'runtimeRecovery' | null;
  submissionSettled: boolean;
  /** Settles once a host prompt's submission is settled, after its pre-acknowledgement output is admitted. */
  submissionSettlement?: Promise<void>;
  assistantSegment: { text: string; nativeMessageId?: string; interrupted?: true };
  assistantMessageId?: string;
  outputFailureNotice?: Readonly<{ message: ProjectedBackendMessage; text: string; diagnostic: PluginDiagnosticData }>;
  /** The whole turn's assistant output, across steers and tool calls, for the output-diagnostic projector. */
  assistantTurnText: string;
  hasVisibleOutput?: true;
  hasCompletedTool?: true;
  /** Tools whose result this turn already published; a later update of one still belongs to this turn. */
  settledToolCallIds: Set<string>;
  /** Continuations sent for a transient failure of this turn (`resolveRecoverableTurnFailureRetryDecision` budget). */
  failureContinuations: number;
  providerCheckpoint: JsonValue | null;
  providerCheckpointAmbiguous: boolean;
};
type ProviderTurnParent = Readonly<Omit<ActiveTurn, 'followsSessionPolicy' | 'steerPermissionInputs'>>;

/** Provider work inherits the authority effective when its tool was observed. */
function captureProviderTurnParent(turn: ActiveTurn): ProviderTurnParent {
  const { followsSessionPolicy: _follows, steerPermissionInputs: _steers, ...rest } = turn;
  return Object.freeze({ ...rest, causalPermissionAuthority: readTurnPermissionContext(turn).causalPermissionAuthority });
}

function readTurnPermissionContext(turn: ActiveTurn) {
  let { causalPermissionAuthority, followsSessionPolicy } = turn;
  for (const input of turn.steerPermissionInputs ?? []) {
    causalPermissionAuthority = input.causalPermissionAuthority;
    if (input.verifiedPresentOwner !== true) followsSessionPolicy = undefined;
  }
  return { causalPermissionAuthority, followsSessionPolicy };
}

/** A steer can cause a permission request before its reply. Only definitive rejection removes its authority. */
function trackSteerAuthority(turn: ActiveTurn, request: AgentSessionSendRequest): () => void {
  const inputs = turn.steerPermissionInputs ??= new Set<SteerPermissionInput>();
  const input = {
    causalPermissionAuthority: request.causalPermissionAuthority,
    verifiedPresentOwner: request.verifiedPresentOwner,
  };
  inputs.add(input);
  return () => { inputs.delete(input); };
}
type WithoutEventBase<T> = T extends unknown
  ? Omit<T, 'sequence' | 'sessionId' | 'emittedAtMs'>
  : never;
type UnsequencedAgentSessionRuntimeEvent = WithoutEventBase<AgentSessionRuntimeEvent>;
type PublicAcpOpenRequest = AgentSessionOpenRequest | AgentExecutionRunOpenRequest;
type PublicAcpConversationRuntime = Omit<PublicAcpSessionRuntime, 'watch'> & Readonly<{
  watch: AgentExecutionRunConversationRuntimeV1['watch'];
}>;
export type PublicAcpSessionRuntime = AgentSessionRuntime & Readonly<{
  getProviderSessionId(): string | null;
  listSessions(params?: Readonly<{ cwd?: string | null; cursor?: string }>): ReturnType<AcpBackend['listSessions']>;
  closeSession(sessionId: string): Promise<void>;
  deleteSession(sessionId: string): Promise<void>;
  drainPendingPublications(): Promise<void>;
  requestExtension(
    method: string,
    params: JsonValue,
    options?: Readonly<{ signal?: AbortSignal; timeoutMs?: number }>,
  ): Promise<JsonValue>;
}>;

const AUTH_METHOD_ID_MAX_CODE_UNITS = 256;
const MODEL_REQUEST_METADATA_MAX_CODE_UNITS = 16_384;
const COMPLETION_FAILURE_MESSAGE_MAX_CODE_UNITS = 1_024;
const GENERATED_MEDIA_PATH_MAX_CODE_UNITS = 4_096;
const GENERATED_MEDIA_IMAGE_EXTENSIONS = new Set(['.gif', '.jpeg', '.jpg', '.png', '.webp']);

function isGeneratedMediaPathInsideRoot(rootPath: string, mediaPath: string): boolean {
  const relativePath = relative(rootPath, mediaPath);
  return relativePath.length > 0
    && relativePath !== '..'
    && !relativePath.startsWith(`..${sep}`)
    && !isAbsolute(relativePath);
}

function validateGeneratedMediaDescriptors(
  value: readonly AgentAcpGeneratedMediaDescriptor[],
): readonly AgentAcpGeneratedMediaDescriptor[] | null {
  if (
    !Array.isArray(value)
    || value.length === 0
  ) {
    return null;
  }
  const descriptors: AgentAcpGeneratedMediaDescriptor[] = [];
  const fingerprints = new Set<string>();
  for (const descriptor of value) {
    if (typeof descriptor !== 'object' || descriptor === null || Array.isArray(descriptor)) return null;
    const keys = Object.keys(descriptor).sort();
    if (keys.length !== 2 || keys[0] !== 'path' || keys[1] !== 'rootPath') return null;
    if (
      typeof descriptor.rootPath !== 'string'
      || descriptor.rootPath.trim().length === 0
      || descriptor.rootPath !== descriptor.rootPath.trim()
      || descriptor.rootPath.length > GENERATED_MEDIA_PATH_MAX_CODE_UNITS
      || descriptor.rootPath.includes('\0')
      || !isAbsolute(descriptor.rootPath)
      || typeof descriptor.path !== 'string'
      || descriptor.path.trim().length === 0
      || descriptor.path !== descriptor.path.trim()
      || descriptor.path.length > GENERATED_MEDIA_PATH_MAX_CODE_UNITS
      || descriptor.path.includes('\0')
      || !isAbsolute(descriptor.path)
      || !GENERATED_MEDIA_IMAGE_EXTENSIONS.has(extname(descriptor.path).toLowerCase())
      || !isGeneratedMediaPathInsideRoot(descriptor.rootPath, descriptor.path)
    ) {
      return null;
    }
    const fingerprint = JSON.stringify([descriptor.rootPath, descriptor.path]);
    if (fingerprints.has(fingerprint)) return null;
    fingerprints.add(fingerprint);
    descriptors.push(Object.freeze({
      rootPath: descriptor.rootPath,
      path: descriptor.path,
    }));
  }
  return Object.freeze(descriptors);
}


function assertComposerCurrent(dependencies: PublicAcpComposerDependencies): void {
  dependencies.signal.throwIfAborted();
  if (!dependencies.isCurrent()) {
    throw new Error(`ACP composer generation for '${dependencies.agentId}' is no longer current`);
  }
}

class PublicAcpTransport extends DefaultTransport {
  constructor(
    agentName: string,
    private readonly timeouts: PublicAcpTransportTimeouts,
  ) {
    super(agentName);
  }

  override getInitTimeout(): number {
    return this.timeouts.initializeMs ?? super.getInitTimeout();
  }

  getIdleTimeout(): number {
    return this.timeouts.idleMs ?? DEFAULT_IDLE_TIMEOUT_MS;
  }

}

function parseExtensionJson(value: unknown) {
  return AgentRuntimeJsonValueV1Schema.parse(value);
}

function assertExtensionMethod(method: string): void {
  if (!isNamespacedAcpExtensionMethod(method)) {
    throw new Error(`Invalid namespaced ACP extension method '${method}'`);
  }
}

function readAuthMethodId(options: AgentAcpRuntimeOptions): string | undefined {
  const auth = options.definition?.auth;
  if (!auth || !('methodId' in auth)) return undefined;
  const methodId = auth.methodId;
  if (
    typeof methodId !== 'string'
    || methodId.trim().length === 0
    || methodId.length > AUTH_METHOD_ID_MAX_CODE_UNITS
  ) {
    throw new Error('Public ACP auth methodId must be a nonblank bounded string');
  }
  return methodId;
}

function readAuthSelector(options: AgentAcpRuntimeOptions) {
  const auth = options.definition?.auth;
  return auth && 'selectMethod' in auth ? auth.selectMethod : undefined;
}

function readParameterizedModelPicker(
  options: AgentAcpRuntimeOptions,
): boolean | undefined {
  const parameterizedModelPicker = options.definition?.parameterizedModelPicker;
  return typeof parameterizedModelPicker === 'boolean'
    ? parameterizedModelPicker
    : undefined;
}

function validateCompletionEvidenceOutcome(
  outcome: AgentAcpCompletionEvidenceOutcome,
): AgentAcpCompletionEvidenceOutcome | null {
  if (!outcome || typeof outcome !== 'object' || Array.isArray(outcome)) return null;
  const keys = Object.keys(outcome);
  if (outcome.kind === 'completed' || outcome.kind === 'cancelled') {
    return keys.length === 1 ? { kind: outcome.kind } : null;
  }
  if (outcome.kind !== 'failed') return null;
  if (keys.some((key) => key !== 'kind' && key !== 'message' && key !== 'diagnostic')) return null;
  if (outcome.message !== undefined
    && (typeof outcome.message !== 'string' || outcome.message.length > COMPLETION_FAILURE_MESSAGE_MAX_CODE_UNITS)) {
    return null;
  }
  const supplied = outcome.diagnostic === undefined ? null : AgentRuntimeDiagnosticDataV1Schema.safeParse(outcome.diagnostic);
  if (supplied && !supplied.success) return null;
  return { kind: 'failed',
    ...(outcome.message === undefined ? {} : { message: outcome.message }),
    ...(supplied?.success ? { diagnostic: {
      ...supplied.data,
      ...(supplied.data.message === undefined ? {} : {
        message: redactBugReportSensitiveText(supplied.data.message).slice(0, AGENT_SESSION_RUNTIME_LIMITS_CANDIDATE_V1.descriptionMaxCodeUnits),
      }),
    } } : {}),
  };
}

function validateProjectedModelUpdate(
  value: Readonly<{
    modelId: string;
    requestMeta?: Readonly<Record<string, JsonValue>>;
    configOptions?: Readonly<Record<string, string>>;
  }> | null | undefined,
): Readonly<{ modelId: string; requestMeta?: Readonly<Record<string, unknown>>; configOptions?: Readonly<Record<string, string>> }> | null {
  if (value === null || value === undefined) return null;
  const modelId = value.modelId.trim();
  if (!modelId) throw new Error('ACP model update projector returned an invalid model id');
  if (value.configOptions !== undefined) {
    const entries = Object.entries(value.configOptions);
    if (value.requestMeta !== undefined || entries.length === 0
      || entries.some(([configId, valueId]) => !configId.trim() || typeof valueId !== 'string' || !valueId.trim())) {
      throw new Error('ACP model update projector returned invalid config options');
    }
    return { modelId, configOptions: Object.freeze(Object.fromEntries(entries)) };
  }
  if (value.requestMeta === undefined) return { modelId };
  const parsed = AgentRuntimeJsonValueV1Schema.safeParse(value.requestMeta);
  if (
    !parsed.success
    || !parsed.data
    || typeof parsed.data !== 'object'
    || Array.isArray(parsed.data)
    || JSON.stringify(parsed.data).length > MODEL_REQUEST_METADATA_MAX_CODE_UNITS
  ) {
    throw new Error('ACP model update projector returned invalid request metadata');
  }
  return { modelId, requestMeta: Object.freeze({ ...parsed.data }) };
}

function validateProjectedModelState(value: AgentAcpModelState): SessionModelState {
  const normalized = readSessionModelStateFromSessionResponse({ models: value });
  if (!normalized) {
    throw new Error('ACP model-state projector returned an invalid model state');
  }
  return normalized;
}

type BackgroundReplyCompletion = NonNullable<ReturnType<NonNullable<
  NonNullable<AgentAcpRuntimeDefinition['sessionUpdates']>['backgroundReplyCompletion']
>['project']>>;

function createExtensionRegistrations(
  options: AgentAcpRuntimeOptions,
  dispatchNotification: (notification: () => void | Promise<void>) => void | Promise<void>,
  observeNativeChild: AcpBackend['observeNativeChild'],
  completeBackgroundReply: (evidence: BackgroundReplyCompletion, holderReplay?: HolderReplayCommit) => void,
): ReadonlyArray<AcpExtensionRegistration> {
  const registrations: AcpExtensionRegistration[] = [];
  for (const [method, handler] of Object.entries(options.extensions?.requests ?? {})) {
    assertExtensionMethod(method);
    registrations.push(defineAcpExtensionRequest({
      method,
      ...(options.extensions?.interactiveRequestMethods?.includes(method) ? { interactive: true } : {}),
      params: { parse: parseExtensionJson },
      handler: async (params, context) => parseExtensionJson(await handler(params, context)),
    }));
  }
  const notifications = options.extensions?.notifications ?? {};
  const childLifecycle = options.definition?.sessionUpdates?.childLifecycle;
  const childMethods = new Set(childLifecycle?.methods);
  const backgroundReply = options.definition?.sessionUpdates?.backgroundReplyCompletion;
  for (const method of new Set([...Object.keys(notifications), ...childMethods, ...(backgroundReply?.methods ?? [])])) {
    assertExtensionMethod(method);
    const completesBackgroundReply = backgroundReply?.methods.includes(method);
    registrations.push(defineAcpExtensionNotification({
      method,
      ...(completesBackgroundReply ? { holdsTranscript: true } : {}),
      params: { parse: parseExtensionJson },
      handler: (params, context) => {
        const completion = completesBackgroundReply ? backgroundReply?.project(params) : null;
        const replay = completion && params && typeof params === 'object' ? getHolderReplayRecord(params)?.beginEffect() : undefined;
        return dispatchNotification(() => {
          const evidence = childMethods.has(method) ? childLifecycle?.project(params) : null;
          if (evidence) observeNativeChild(evidence);
          if (completion) completeBackgroundReply(completion, replay);
          return notifications[method]?.(params, context);
        });
      },
    }));
  }
  return Object.freeze(registrations);
}

function readWorkspacePermissionIntent(
  configuration: Pick<AgentSessionConfigurationSnapshot, 'permissionIntent' | 'workspaceWrites'> | null | undefined,
  intent = configuration?.permissionIntent.value,
) {
  return configuration?.workspaceWrites === 'ask' && (intent === 'yolo' || intent === 'safe-yolo') ? 'default' : intent;
}

function readAcpAskingModeSelection(definition: AgentAcpRuntimeDefinition | undefined) {
  const mappedMode = definition?.workspaceAskModeId ?? definition?.planModeEntry?.restoreFallbackModeId
    ?? definition?.permissionModeMapping?.['read-only'] ?? definition?.permissionModeMapping?.default;
  return {
    sessionModeIds: typeof mappedMode === 'string' ? [mappedMode] : mappedMode,
    launchModeId: definition?.permissionModeArgv?.map['read-only'],
  };
}

async function unsupportedTriggerAsk(agentId: string): Promise<PluginError> {
  const { resolveAgentDisplayTitle } = await import('@/agent/catalog/agentDisplayTitle');
  const title = resolveAgentDisplayTitle(agentId) ?? agentId;
  const code = 'acp_permission_intent_unsupported';
  return new PluginError({ code, retryable: false, effectAttempted: false,
    message: `“${title}” · ${AGENT_STARTUP_FAILURE_PREVIEWS[code]}` });
}

function projectPermissionModeLaunchTransport(
  transport: PluginAgentAcpTransport,
  request: PublicAcpOpenRequest,
  definition: AgentAcpRuntimeDefinition | undefined,
  allowSessionModeFallback: boolean,
): PluginAgentAcpTransport {
  const permissionIntent = readWorkspacePermissionIntent(request.configuration);
  const argv = definition?.permissionModeArgv;
  if (!permissionIntent || !argv) return transport;
  const launchIntent = permissionIntent === 'default' && request.configuration?.workspaceWrites === 'ask'
    ? 'read-only' : permissionIntent;

  const baseArgs = transport.kind === 'stdio' ? transport.args ?? [] : [];
  const args = appendAcpPermissionModeArgs({
    args: baseArgs,
    spec: argv,
    permissionMode: launchIntent,
    requireMappedValue: permissionIntent !== 'default' && !allowSessionModeFallback,
  });
  if (args === baseArgs) return transport;
  if (transport.kind !== 'stdio') {
    throw new Error(
      `ACP permission intent '${permissionIntent}' requires a stdio launch transport.`,
    );
  }
  return Object.freeze({ ...transport, args: Object.freeze(args) });
}

async function resolveTransport(
  transport: PluginAgentAcpTransport,
  request: PublicAcpOpenRequest,
  dependencies: PublicAcpComposerDependencies,
): Promise<PublicAcpResolvedTransport> {
  return await resolveAcpTransportLaunch({
    transport,
    pluginId: dependencies.pluginId,
    purpose: `agent-acp:${dependencies.agentId}`,
    cwd: request.cwd,
    launchEnvironment: AgentLaunchEnvironmentV1Schema.parse(
      request.launchEnvironment ?? { values: {}, unset: [] },
    ),
    systemTools: dependencies.systemTools,
    ...(dependencies.managedDependencies
      ? { managedDependencies: dependencies.managedDependencies }
      : {}),
    signal: dependencies.signal,
    assertCurrent: () => assertComposerCurrent(dependencies),
    ...(dependencies.resolveHostLaunch
      ? {
          resolveHostLaunch: () => dependencies.resolveHostLaunch!({
            cwd: request.cwd,
            ...(request.launchEnvironment ? { launchEnvironment: request.launchEnvironment } : {}),
          }),
        }
      : {}),
  });
}

function processExitMessage(exit: ProcessExit): string {
  if (exit.signal) return `ACP process exited with signal ${exit.signal}`;
  return `ACP process exited with code ${exit.code ?? 'unknown'}`;
}

function transportTerminationMessage(termination: AcpTransportTermination): string {
  return termination.kind === 'processExit'
    ? processExitMessage(termination.exit)
    : termination.detail;
}

function configurationFieldChanged<T>(
  current: Readonly<{ value: T; updatedAtMs: number }> | undefined,
  next: Readonly<{ value: T; updatedAtMs: number }>,
): boolean {
  if (current === undefined && next.value === null) return false;
  return (current === undefined || next.updatedAtMs > current.updatedAtMs)
    && !Object.is(current?.value, next.value);
}

function mergeConfigurationSnapshot(
  current: AgentSessionConfigurationSnapshot | null,
  update: AgentSessionConfigurationSnapshot,
): AgentSessionConfigurationSnapshot {
  const selectNewer = <T>(
    previous: Readonly<{ value: T; updatedAtMs: number }> | undefined,
    candidate: Readonly<{ value: T; updatedAtMs: number }>,
  ): Readonly<{ value: T; updatedAtMs: number }> => (
    previous === undefined || candidate.updatedAtMs > previous.updatedAtMs
      ? candidate
      : previous
  );
  const mergedOptions = { ...(current?.options ?? {}) };
  for (const [id, candidate] of Object.entries(update.options)) {
    mergedOptions[id] = selectNewer(mergedOptions[id], candidate);
  }
  return Object.freeze({
    mode: selectNewer(current?.mode, update.mode),
    model: selectNewer(current?.model, update.model),
    permissionIntent: selectNewer(current?.permissionIntent, update.permissionIntent),
    options: Object.freeze(mergedOptions),
    // Each update carries the current workspace write limit.
    ...(update.workspaceWrites === undefined ? {} : { workspaceWrites: update.workspaceWrites }),
  });
}

// ACP has no message that limits an Agent's own tools. The host keeps a chosen list by its answers, so it holds only while
// the Agent asks: not in full access, nor in a mode the Agent maps to approving edits itself. A Session or Run without any
// tool, such as Happier's own text tasks and Workflow decisions, always arrives in Read only.
function readToolListRefusal(
  configuration: PublicAcpOpenRequest['configuration'],
  intent: AgentSessionConfigurationSnapshot['permissionIntent']['value'],
  permissionModeMapping: NonNullable<AgentAcpRuntimeOptions['definition']>['permissionModeMapping'],
): Readonly<{ code: string; message: string }> | null {
  if (configuration?.unlistedTools !== 'deny') return null;
  if (intent !== 'yolo' && !(intent === 'safe-yolo' && permissionModeMapping?.[intent])) return null;
  return { code: 'agent_tool_list_unsupported', message: AGENT_STARTUP_FAILURE_PREVIEWS.agent_tool_list_unsupported };
}

async function createPublicAcpConversationFromAwaitableAdapter(
  request: PublicAcpOpenRequest,
  options: AgentAcpRuntimeOptions,
  dependencies: PublicAcpComposerDependencies,
  awaitableAdapter: PublicAcpAwaitableAdapter,
): Promise<PublicAcpSessionRuntime | PublicAcpConversationRuntime> {
  const executionRunRequest = 'runId' in request ? request : null;
  const isRunInteraction = Boolean(executionRunRequest || dependencies.executionRunId);
  const showEmptyAnswerNotice = !isRunInteraction;
  const askingMode = readAcpAskingModeSelection(options.definition);
  const launchIntent = readWorkspacePermissionIntent(request.configuration);
  const readOnly = launchIntent === 'read-only';
  const requiresOpeningMode = dependencies.workflowTriggerAsk === true && request.kind === 'create'
    && (launchIntent == null || launchIntent === 'default' || readOnly);
  const launchAskingMode = readOnly || (launchIntent === 'default' && request.configuration?.workspaceWrites === 'ask')
    ? askingMode.launchModeId : undefined;
  const launchModeIds = launchAskingMode ? [launchAskingMode] : [];
  const readOnlyMode = options.definition?.permissionModeMapping?.['read-only'];
  const openingModeIds = readOnly
    ? [...(typeof readOnlyMode === 'string' ? [readOnlyMode] : readOnlyMode ?? []),
      ...launchModeIds, ...(askingMode.sessionModeIds ?? [])]
    : launchAskingMode ? launchModeIds : askingMode.sessionModeIds;
  if (request.configuration?.workspaceWrites === 'deny') {
    throw Object.assign(new Error(AGENT_STARTUP_FAILURE_PREVIEWS.role_policy_unenforceable), { code: 'role_policy_unenforceable' });
  }
  if (requiresOpeningMode && (!request.configuration || !openingModeIds?.length)) {
    throw await unsupportedTriggerAsk(dependencies.agentId);
  }
  const toolListRefusal = readToolListRefusal(request.configuration, request.configuration?.permissionIntent.value ?? null,
    options.definition?.permissionModeMapping);
  if (toolListRefusal) throw new PluginError({ ...toolListRefusal, retryable: false });
  assertComposerCurrent(dependencies);
  const transport = projectPermissionModeLaunchTransport(
    PluginAgentAcpTransportSchema.parse(options.transport),
    request,
    options.definition,
    requiresOpeningMode,
  );
  const resolvedLaunch = await resolveTransport(transport, request, dependencies);
  let nativeMcpDelivery: NativeSessionConfigDelivery | null = null;
  let skillsDelivery: NativeSessionConfigDelivery | null = null;
  let skillsDelivered = false;
  let launchReleased = false;
  let transportReleased = false;
  let finalizedRelease: HostAuthorizedPluginExecLaunch['release'] | undefined;
  const releaseResolvedTransport = (): void => {
    if (transportReleased) return;
    transportReleased = true;
    if (resolvedLaunch.kind === 'stdio') resolvedLaunch.release?.();
  };
  const releaseLaunch = async (): Promise<void> => {
    if (launchReleased) return;
    launchReleased = true;
    nativeMcpDelivery?.cleanup();
    skillsDelivery?.cleanup();
    if (finalizedRelease) await finalizedRelease();
    else releaseResolvedTransport();
  };
  const cleanUpFailedStartup = async (stage: 'launch' | 'session' | 'stream', dispose: () => void | Promise<unknown>): Promise<void> => {
    try {
      await dispose();
    } catch {
      logger.warn('[ACP] Session startup cleanup failed', { stage });
    }
  };
  let describeExternalTranscriptSource: ReturnType<NonNullable<AgentAcpRuntimeOptions['prepareExternalTranscriptSource']>>;
  let readOpenedLaunchModel: Awaited<ReturnType<NonNullable<AgentAcpRuntimeOptions['launchModel']>['prepareReadback']>> | undefined;
  const historyFork = options.definition?.history?.fork;
  const forkCommand = options.definition?.history?.forkCommand;
  const commandForkTarget = forkCommand?.kind === 'contentLengthJsonRpc' ? forkCommand.selectedTarget : undefined;
  let selectedForkEnvironment: Readonly<Record<string, string>> | undefined;
  let launch: PublicAcpResolvedTransport & Readonly<{ cwd?: string; launcherCwd?: string; hostFinalizedLaunch?: true;
    windowsVerbatimArguments?: boolean; stdinPreamble?: HostAuthorizedPluginExecLaunch['stdinPreamble'] }> = resolvedLaunch;
  try {
    const nativeSessionConfig = options.definition?.mcp.nativeSessionConfig;
    const skillsDeclaration = request.skills ? options.definition?.skills?.sessionDelivery : undefined;
    const processEnv = sessionProcessEnvironment();
    const effectiveEnv = resolvedLaunch.kind === 'stdio' ? buildScopedProcessEnv({
      baseEnv: processEnv, explicitEnv: resolvedLaunch.env, unsetEnvKeys: resolvedLaunch.unsetEnv,
    }) : {};
    if (nativeSessionConfig && resolvedLaunch.kind === 'stdio') {
      const params = {
        declaration: nativeSessionConfig,
        cwd: request.cwd,
        // The Agent resolves its config root from the environment it will
        // actually run with: this Session's process environment, the resolved launch
        // overrides, then this Session's unset keys.
        env: effectiveEnv,
        mcpServers: request.mcpServers,
      };
      const nativeSkills = skillsDeclaration?.kind === 'native_config_skills_dir' && request.skills
        ? { subdirectory: skillsDeclaration.subdirectory, delivery: request.skills } : undefined;
      try {
        nativeMcpDelivery = await prepareNativeSessionConfig({ ...params, ...(nativeSkills ? { skills: nativeSkills } : {}) });
        skillsDelivered = nativeSkills !== undefined;
      } catch (error) {
        if (!nativeSkills) throw error;
        assertComposerCurrent(dependencies);
        // Skills are optional; the existing MCP launch still owns its normal failure semantics.
        nativeMcpDelivery = await prepareNativeSessionConfig(params);
        logger.debug('[skills] ACP native config delivery unavailable');
      }
      assertComposerCurrent(dependencies);
    }
    if (skillsDeclaration && skillsDeclaration.kind !== 'native_config_skills_dir' && request.skills && resolvedLaunch.kind === 'stdio') {
      try {
        skillsDelivery = await prepareAcpSessionSkills({ declaration: skillsDeclaration, skills: request.skills, cwd: request.cwd,
          env: effectiveEnv, platform: process.platform });
        skillsDelivered = true;
      } catch {
        assertComposerCurrent(dependencies);
        logger.debug('[skills] ACP native delivery unavailable');
      }
      assertComposerCurrent(dependencies);
    }
    if (resolvedLaunch.kind === 'stdio' && (nativeMcpDelivery || skillsDelivery)) {
      const env = { ...nativeMcpDelivery?.env, ...skillsDelivery?.env };
      launch = Object.freeze({ ...resolvedLaunch, env: Object.freeze({ ...resolvedLaunch.env, ...env }),
        unsetEnv: Object.freeze(resolvedLaunch.unsetEnv.filter(key => !Object.hasOwn(env, key))) });
    }
    if (launch.kind === 'stdio' && dependencies.exec) {
      const environment = stripUnsetEnvironmentVariables(buildScopedProcessEnv({
        baseEnv: processEnv, explicitEnv: launch.env, unsetEnvKeys: launch.unsetEnv,
      }), []);
      const materialization = request.providerBinding?.materialization;
      // Only files consumed by the native process are launch dependencies.
      // Runner-read Provider staging stays with its existing materializer.
      let requiredFiles = options.requiredFiles;
      if (materialization?.kind === 'configFile') {
        const consumedPaths = new Set([...launch.args, ...Object.values(environment)]);
        const selectedFiles = new Set(requiredFiles);
        for (const relativePath of materialization.relativePaths) {
          const file = join(materialization.rootPath, ...relativePath.split(/[\\/]/u));
          if (consumedPaths.has(file)) selectedFiles.add(file);
        }
        requiredFiles = [...selectedFiles];
      }
      // Cold Session/Run composition alone qualifies this effect. The shared
      // transport resolver also serves readonly session/list and stays passive.
      const finalized = await authorizeResolvedAgentNativeExecLaunchForHost(dependencies.exec, {
        command: launch.command, args: launch.args, cwd: request.cwd,
        systemToolExecutable: launch.systemToolExecutable,
        requiredFiles,
        env: environment,
        ...(options.hostPolicyEnvKeys?.length ? { hostPolicyEnvKeys: options.hostPolicyEnvKeys } : {}),
        release: releaseResolvedTransport,
      }, dependencies.signal, dependencies.nativeLaunch, 'acp');
      finalizedRelease = finalized.release;
      assertComposerCurrent(dependencies);
      launch = Object.freeze({ ...launch, command: finalized.command, args: finalized.args,
        // `session/new` and the Agent's own files use the workspace path the Agent sees.
        cwd: finalized.cwd === undefined ? undefined : resolveSessionAgentPath(finalized.cwd),
        launcherCwd: finalized.launcherCwd, env: finalized.env,
        stdinPreamble: finalized.stdinPreamble,
        unsetEnv: Object.freeze([]), hostFinalizedLaunch: true,
        windowsVerbatimArguments: finalized.windowsVerbatimArguments,
      });
    }
    const selectedForkKeys = launch.kind === 'stdio' && !launch.stdinPreamble
      ? (commandForkTarget ?? (historyFork?.kind === 'selectedOperation' ? historyFork : undefined))?.launchEnvironmentKeys
      : undefined;
    const prepareExternalTranscriptSource = executionRunRequest ? undefined : options.prepareExternalTranscriptSource;
    if (launch.kind === 'stdio' && (prepareExternalTranscriptSource || selectedForkKeys || options.launchModel)) {
      const environment = launch.hostFinalizedLaunch ? launch.env : buildScopedProcessEnv({
        baseEnv: processEnv, explicitEnv: launch.env, unsetEnvKeys: launch.unsetEnv,
      });
      describeExternalTranscriptSource = prepareExternalTranscriptSource?.({ cwd: launch.cwd ?? request.cwd, environment });
      readOpenedLaunchModel = await options.launchModel?.prepareReadback({
        environment,
        resumeProviderSessionId: request.kind === 'resume' && 'providerSessionId' in request ? request.providerSessionId : undefined,
        signal: dependencies.signal,
      });
      if (selectedForkKeys) {
        const permittedKeys = new Set(selectedForkKeys);
        const selected: Record<string, string> = {};
        for (const [key, value] of Object.entries(environment)) {
          const name = process.platform === 'win32' ? key.toUpperCase() : key;
          if (permittedKeys.has(name)) selected[name] = value;
        }
        selectedForkEnvironment = Object.freeze(selected);
      }
    }
    const skillsFlag = options.skillsPluginDirectoryFlag;
    const pluginRoot = request.skills?.pluginRoot;
    if (!skillsDelivered && resolvedLaunch.kind === 'stdio' && skillsFlag && pluginRoot) {
      skillsDelivered = resolvedLaunch.args.some((arg, index) => arg === skillsFlag && resolvedLaunch.args[index + 1] === pluginRoot);
    }
  } catch (error) {
    await cleanUpFailedStartup('launch', releaseLaunch);
    throw error;
  }
  try {
  type ExtensionNotificationGateState = 'pending' | 'committing' | 'committed' | 'discarded';
  let extensionNotificationGateState: ExtensionNotificationGateState = request.kind === 'resume'
    ? 'pending'
    : 'committed';
  const pendingExtensionNotifications: Array<() => void | Promise<void>> = [];
  const dispatchExtensionNotification = (
    notification: () => void | Promise<void>,
  ): void | Promise<void> => {
    if (extensionNotificationGateState === 'discarded') return;
    if (
      extensionNotificationGateState === 'pending'
      || extensionNotificationGateState === 'committing'
    ) {
      pendingExtensionNotifications.push(notification);
      return;
    }
    return notification();
  };
  const commitPendingExtensionNotifications = async (): Promise<void> => {
    if (extensionNotificationGateState !== 'pending') return;
    extensionNotificationGateState = 'committing';
    while (pendingExtensionNotifications.length > 0) {
      const notification = pendingExtensionNotifications.shift();
      if (notification) await notification();
    }
    extensionNotificationGateState = 'committed';
  };
  const discardPendingExtensionNotifications = (): void => {
    extensionNotificationGateState = 'discarded';
    pendingExtensionNotifications.length = 0;
  };
  const extensions = createExtensionRegistrations(options, dispatchExtensionNotification,
    observeNativeChild, publishBackgroundReplyCompletion);
  const transportHandler = options.definition
    ? createAcpTransportHandlerFromDefinition({
        backendId: dependencies.agentId,
        mcpServerKeys: new Set(Object.keys(request.mcpServers ?? {})),
        mcpToolPolicyServerKeys: new Set(Object.keys(request.mcpToolPolicy ?? {}).filter(key => request.mcpServers?.[key])),
        ...(options.definition.permissions ? { permissions: options.definition.permissions } : {}),
        timeouts: {
          ...(launch.timeouts.initializeMs ? { initMs: launch.timeouts.initializeMs } : {}),
          ...(launch.timeouts.idleMs ? { idleMs: launch.timeouts.idleMs } : {}),
          ...(options.definition.timeouts ?? {}),
        },
        ...(options.definition.toolNameInference
          ? { toolNameInference: options.definition.toolNameInference }
          : {}),
        ...(options.definition.stderrRules ? { stderrRules: options.definition.stderrRules } : {}),
        ...(options.definition.toolNameResolver && !awaitableAdapter.resolveToolName
          ? { callbacks: { toolNameResolver: options.definition.toolNameResolver } }
          : {}),
        ...(options.definition.sanitizeToolUpdateContent && !awaitableAdapter.sanitizeToolUpdate
          ? { sanitizeToolUpdateContent: options.definition.sanitizeToolUpdateContent }
          : {}),
      })
    : new PublicAcpTransport(dependencies.agentId, launch.timeouts);
  const toolUpdatePolicy = options.definition?.toolUpdates
    ? createAcpToolUpdatePolicy(options.definition.toolUpdates)
    : null;
  let sequence = 0;
  let disposed = false;
  let runtimeEnded = false;
  let activeTurn: ActiveTurn | null = null;
  const followsSessionPolicy = () => activeTurn !== null && readTurnPermissionContext(activeTurn).followsSessionPolicy === true;
  type SteerReceipt<Outcome = unknown> = Readonly<{
    publication: Promise<Outcome>;
    finish: () => void;
    observe?: (update: unknown) => void;
  }>;
  const steerReceipts = new WeakMap<ActiveTurn, Set<SteerReceipt>>();
  let bufferedMessages: AgentSessionPreAdmissionBuffer<ProjectedBackendMessage> | null = null;
  let bufferedMessageFailure: Exclude<AgentSessionPreAdmissionBufferResult, { status: 'accepted' }> | null = null;
  const readBufferedMessageFailure = () => bufferedMessageFailure;
  type EmittedToolCall = Readonly<{
    turnId: string;
    toolName: string;
    sidechainId: string | null;
    childContainer?: 'awaiting-result' | 'settled';
  }>;
  const emittedToolCalls = new Map<string, EmittedToolCall>();
  const attributeSubagentToolCall = options.definition?.subagentActivity?.createToolCallAttribution() ?? null;
  const nativeChildActivity = !executionRunRequest && options.definition?.nativeChildActivity
    ? createAcpNativeChildActivity(options.definition.nativeChildActivity)
    : null;
  const nativeChildStop = executionRunRequest ? undefined : options.definition?.sessionUpdates?.nativeChildStop;
  const canStopNativeChild = () => nativeChildStop
    ? semver.satisfies(backend.getNegotiatedAgentVersion() ?? '', `>=${nativeChildStop.minimumAgentVersion}`)
    : nativeChildActivity?.canStop(backend.getAgentCapabilities()) === true;
  // The transcript identity each generic subagent launch threads its child output under.
  const subagentLaunches = new Map<string, {
    sidechainId: string;
    turnId: string;
    stopToolId?: string;
    journalLaunchLocalId?: string;
    streamedAssistantText: boolean;
    approval?: Readonly<{
      permissionContext: NonNullable<ReturnType<NonNullable<PluginCurrentSessionInteractionsService['captureNativeChildPermissionContext']>>>;
      stop: AbortController;
    }>;
  }>();
  function observeNativeChild(evidence: Parameters<AcpBackend['observeNativeChild']>[0]): boolean {
    if (!backend.observeNativeChild(evidence)) return false;
    const id = evidence.childSessionId;
    if (evidence.status !== 'running') {
      subagentLaunches.get(id)?.approval?.stop.abort();
      return true;
    }
    const turn = activeTurn;
    if (!turn || turn.cancelCause !== null || evidence.parentPromptId !== turn.turnId) return true;
    const permissionContext = dependencies.interactions.captureNativeChildPermissionContext?.(turn.turnId);
    if (!permissionContext) return true;
    subagentLaunches.set(id, {
      sidechainId: resolveLaunchSidechainId(turn.turnId, id),
      turnId: turn.turnId,
      streamedAssistantText: false,
      approval: { permissionContext, stop: new AbortController() },
    });
    return true;
  }
  const withdrawChildApprovals = (turnId?: string): void => {
    for (const launch of subagentLaunches.values()) {
      if (turnId === undefined || launch.turnId === turnId) launch.approval?.stop.abort();
    }
  };
  const parentLaunchSidechainId = (turnId: string, toolCallId: string): string | null =>
    dependencies.sidechainSession && 'sessionId' in request
      ? createAcpToolIdentity({ sessionId: request.sessionId, turnId, sidechainId: null, toolCallId }).callLocalId
      : null;
  const resolveLaunchSidechainId = (turnId: string, launchToolCallId: string): string =>
    subagentLaunches.get(launchToolCallId)?.sidechainId ?? parentLaunchSidechainId(turnId, launchToolCallId)
    ?? (executionRunRequest ? createAcpToolIdentity({
      sessionId: executionRunRequest.runId, turnId, sidechainId: null, toolCallId: launchToolCallId,
    }).callLocalId : launchToolCallId);
  const resolveSubagentSidechainId = (
    turnId: string, toolCallId: string, toolName: string, input: JsonValue | undefined, launchToolCallId?: string,
  ): string | null => {
    if (launchToolCallId) return resolveLaunchSidechainId(turnId, launchToolCallId);
    if (!attributeSubagentToolCall) return null;
    let attribution: ReturnType<typeof attributeSubagentToolCall> = null;
    try {
      attribution = attributeSubagentToolCall({ toolCallId, toolName, input, providerSessionId });
    } catch (error) {
      logger.warn(`[${dependencies.agentId}] Subagent tool attribution failed; keeping the call in the parent thread`, error);
      return null;
    }
    if (!attribution) return null;
    const launch = attribution.launchToolCallId;
    return launch ? resolveLaunchSidechainId(turnId, launch) : attribution.subagentId;
  };
  let pendingTransportTermination: AcpTransportTermination | null = null;
  let publishPendingUnknownInput: ((termination?: AcpTransportTermination) => void) | undefined;
  let providerSessionId: string | null = null;
  const steering = options.definition?.delivery;
  const providerSteer = steering?.steer;
  let inFlightSteerSupported = false;
  type SelectedForkTarget = NonNullable<Extract<AgentSessionOpenRequest, { kind: 'fork' }>['source']['target']>;
  const prepareHistoryFork = (target?: SelectedForkTarget | true) => {
    const capabilities = backend.getNegotiatedSessionCapabilities();
    if (forkCommand) {
      const canAdopt = forkCommand.childSessionMethod === 'resume' ? capabilities.resumeSession : capabilities.loadSession;
      if (transport.kind !== 'stdio' || !dependencies.exec || !canAdopt) return false;
      if (!target) return true;
      if (!commandForkTarget || selectedForkEnvironment === undefined
        || !semver.satisfies(backend.getNegotiatedAgentVersion() ?? '', `>=${commandForkTarget.minimumAgentVersion}`)) {
        return false;
      }
      return target === true ? true : { commandTarget: commandForkTarget, target, environment: selectedForkEnvironment };
    }
    if (historyFork?.kind) {
      if (!capabilities.forkSession) return false;
      if (!target) return true;
      if (!capabilities.loadSession || !semver.satisfies(backend.getNegotiatedAgentVersion() ?? '', `>=${historyFork.minimumAgentVersion}`)) {
        return false;
      }
      if (historyFork.kind === 'standardMetadata') return true;
      if (selectedForkEnvironment === undefined) return false;
      return target === true ? true : { operation: historyFork, target, environment: selectedForkEnvironment };
    }
    if (!historyFork || (target && historyFork.fromMessage === false)) return false;
    if (historyFork.resumeSource && !capabilities.resumeSession) return false;
    if (target && historyFork.minimumTargetAgentVersion
      && (!capabilities.loadSession
        || !semver.satisfies(backend.getNegotiatedAgentVersion() ?? '', `>=${historyFork.minimumTargetAgentVersion}`))) {
      return false;
    }
    const supportsTarget = historyFork.supportsNegotiatedTarget;
    if (!supportsTarget) return true;
    return capabilities.forkSession && capabilities.loadSession
      && (!target || supportsTarget(backend.getAgentCapabilities()));
  };
  let publishTail: Promise<void> = Promise.resolve();
  let disposePromise: Promise<void> | null = null;
  let publicationFailureDiagnostic: PluginDiagnosticData | null = null;
  let publicationFailureDisposePromise: Promise<void> | null = null;
  let configurationUpdateTail: Promise<void> = Promise.resolve();
  let generatedMediaPublishTail: Promise<void> = Promise.resolve();
  let initialConfiguration: AgentSessionConfigurationSnapshot | null = request.configuration
    ? AgentSessionConfigurationSnapshotV1Schema.parse(request.configuration)
    : null;
  let currentConfiguration: AgentSessionConfigurationSnapshot | null = null;
  let unavailableSavedModel: AgentSessionRuntime['unavailableSavedModel'];
  /** The mode the Agent itself reported on opening: its own default, before any choice made here. */
  let openedModeId: string | null = null;
  // Taken before the Agent opens, so a choice made meanwhile is newer than what the opening finds.
  const saveModeOnOpening = executionRunRequest ? undefined : dependencies.modes.prepareObservation?.();
  let backend: AcpBackend;
  const replayBackends = new Set<AcpBackend>();
  const sidechainImports = new Set<Promise<void>>();
  const refreshSessionAccountUsage = executionRunRequest ? undefined : options.refreshSessionAccountUsage;
  const accountUsageLifetime = refreshSessionAccountUsage ? new AbortController() : null;
  const accountUsageSignal = accountUsageLifetime && AbortSignal.any([dependencies.signal, accountUsageLifetime.signal]);
  const refreshAccountUsageInBackground = (): void => {
    if (!refreshSessionAccountUsage || !accountUsageSignal || accountUsageSignal.aborted) return;
    void Promise.resolve().then(() => refreshSessionAccountUsage(accountUsageSignal)).catch(() => {
      logger.debug('[ACP] Session account usage refresh failed');
    });
  };
  const terminalizeForPublicationFailure = (
    failureDiagnostic: PluginDiagnosticData,
    recoverInvalidEvent = false,
  ): void => {
    if (publicationFailureDiagnostic !== null || disposed) return;
    publicationFailureDiagnostic = failureDiagnostic;
    runtimeEnded = true;
    withdrawChildApprovals();
    accountUsageLifetime?.abort();
    if (recoverInvalidEvent && 'sessionId' in request) {
      const emittedAtMs = Math.max(0, Math.trunc(Date.now()));
      const recoveryEvents: UnsequencedAgentSessionRuntimeEvent[] = [
        ...(activeTurn?.submissionSettled ? [{
          kind: 'turn-failed' as const,
          turnId: activeTurn.turnId,
          diagnostic: failureDiagnostic,
        }] : []),
        { kind: 'runtime-ended', cause: 'protocolError', retryable: true, diagnostic: failureDiagnostic },
      ];
      for (const event of recoveryEvents) {
        sessionStream!.admit({ ...event, sequence: ++sequence, sessionId: request.sessionId, emittedAtMs },
          { useRecoveryReserve: true });
      }
    }
    activeTurn = null;
    bufferedMessages?.dispose();
    bufferedMessages = null;
    bufferedMessageFailure = null;
    pendingTransportTermination = null;
    publicationFailureDisposePromise ??= backend.dispose().catch(() => {
      // The stream failure remains the canonical public terminal diagnostic.
    });
  };
  const sessionStream = executionRunRequest
    ? null
    : createAgentSessionRuntimeEventStream({
        onFailure(failure) {
          terminalizeForPublicationFailure(failure.diagnostic, failure.status === 'invalidEvent');
        },
      });
  let openingConversationEvents: AgentExecutionRunConversationEventV1[] | null = [];
  const conversationListeners = new Set<Parameters<AgentExecutionRunConversationRuntimeV1['watch']>[0]>();

  const publish = <Event extends UnsequencedAgentSessionRuntimeEvent>(
    event: Event & Readonly<{ emittedAtMs?: number }>,
    holderSource?: ProjectedBackendMessage,
    holderCommit?: HolderReplayCommit,
  ): void => {
    if (disposed || runtimeEnded && event.kind !== 'runtime-ended') return;
    if (event.kind === 'runtime-ended') {
      runtimeEnded = true;
      withdrawChildApprovals();
      accountUsageLifetime?.abort();
    }
    const emittedAtMs = event.emittedAtMs ?? Date.now();
    if (executionRunRequest) {
      // The host stamps the only field the scope-neutral SDK event leaves optional.
      const normalized = Object.freeze(Object.assign({}, event, { emittedAtMs })) as unknown as AgentExecutionRunConversationEventV1;
      openingConversationEvents?.push(normalized);
      for (const listener of Array.from(conversationListeners)) listener(normalized);
      return;
    }
    if (!('sessionId' in request)) {
      throw new Error('ACP Session publication requires a real Session identity');
    }
    const normalized = carryHolderReplayRange(holderSource, {
      ...event,
      sequence: ++sequence,
      sessionId: request.sessionId,
      emittedAtMs,
    } as AgentSessionRuntimeEvent);
    const replay = holderSource && getHolderReplayRecord(holderSource);
    if (holderCommit) setHolderReplayCommit(normalized, holderCommit);
    else if (replay) setHolderReplayCommit(normalized, replay.beginEffect());
    publishTail = publishTail.then(async () => {
      const result = await sessionStream!.publish(normalized);
      if (result.status !== 'accepted' && !disposed) {
        terminalizeForPublicationFailure(result.diagnostic);
      }
      if (result.status === 'accepted' && refreshSessionAccountUsage
        && (event.kind === 'turn-complete' || event.kind === 'turn-failed' || event.kind === 'turn-cancelled')) {
        refreshAccountUsageInBackground();
      }
    });
  };

  const sessionUpdates = options.definition?.sessionUpdates;
  const outputFailureCodec = sessionUpdates?.projectOutputFailureNotice ? sessionUpdates : undefined;
  const isInterruptedOutputNotice = sessionUpdates?.isInterruptedOutputNotice;
  const tracksTaggedAssistantMessages = Boolean(sessionUpdates?.isOutputNotice && isInterruptedOutputNotice);
  const publishAssistantDelta = (turn: ActiveTurn, text: string, message: ProjectedBackendMessage) => {
    const nativeMessageId = tracksTaggedAssistantMessages && message.type === 'model-output' ? message.messageId : undefined;
    const messageId = turn.assistantMessageId = nativeMessageId ?? turn.assistantMessageId ?? randomUUID();
    publish({ kind: 'message-delta', turnId: turn.turnId, channel: 'assistant', text, messageId }, message);
  };
  const markAssistantSegmentInterrupted = (turn: ActiveTurn) => {
    if (turn.assistantMessageId) turn.assistantSegment.interrupted = true;
  };
  const flushOutputFailureNotice = (turn: ActiveTurn) => {
    const notice = turn.outputFailureNotice;
    if (!notice) return;
    turn.outputFailureNotice = undefined;
    publishAssistantDelta(turn, notice.text, notice.message);
  };
  /** The Agent's verdict on a turn it answered (completed or refused): null when the turn succeeded. */
  const classifyAnsweredTurnFailure = (turn: ActiveTurn, outcome: AcpTurnOutcome | null) => {
    if (outcome?.kind === 'completed' && outcome.stopReason === 'end_turn' && turn.outputFailureNotice) {
      return outcome.diagnostic ?? turn.outputFailureNotice.diagnostic;
    }
    if (outcome && outcome.kind !== 'completed' && outcome.kind !== 'refused') return null;
    const failure = outcome?.diagnostic ?? projectAcpOutputDiagnostic(sessionUpdates, turn.assistantSegment.text, {
      providerSessionId, turnText: turn.assistantTurnText,
      ...turn.assistantSegment.nativeMessageId && { hasNativeMessageId: true },
      ...turn.hasCompletedTool && { hasCompletedTool: true },
      ...(isRunInteraction ? { isExecutionRun: true } : {}),
      ...(outcome?.stopReason ? { stopReason: outcome.stopReason } : {}),
    });
    if (failure) return failure;
    if (isRunInteraction && outcome?.stopReason === 'end_turn' && !turn.hasVisibleOutput) {
      const code = ACP_EMPTY_PROVIDER_RESPONSE;
      return { ...diagnostic(code, ACP_EMPTY_ANSWER_PREVIEW),
        details: { stopReason: outcome.stopReason, failureCause: {
          phase: 'turn', failureReason: 'unclassified_provider_error', providerErrorCode: code,
          providerErrorMessage: ACP_EMPTY_ANSWER_PREVIEW,
        } } };
    }
    return null;
  };
  /**
   * Continue, once, a turn the Agent answered with a failure it marks `turnFailureContinuation`
   * (transient after the model had answered); the backend keeps the turn open meanwhile. The turn
   * shows the host retry state. Any other answer settles normally, so a real failure, or a
   * continuation that fails too, still fails the turn.
   */
  /** The verdict a declined continuation reached; the backend settles the turn with that same outcome object. */
  let answeredVerdict: Readonly<{ turn: ActiveTurn; outcome: AcpTurnOutcome; failure: ReturnType<typeof classifyAnsweredTurnFailure> }> | null = null;
  const decideFailedTurnContinuation: AcpFailedTurnContinuationDecider = async ({ outcome }) => {
    const turn = activeTurn;
    if (!turn || turn.cancelCause || disposed || runtimeEnded) return null;
    // The answer's output, admitted with its submission, is projected and published in Agent order before it is judged.
    await turn.submissionSettlement;
    await drainPendingPublications();
    if (activeTurn !== turn || turn.cancelCause || disposed || runtimeEnded) return null;
    const failure = classifyAnsweredTurnFailure(turn, outcome);
    const details: unknown = failure?.details;
    if (!failure || !isRecord(details) || details.turnFailureContinuation !== true) {
      answeredVerdict = { turn, outcome, failure };
      return null;
    }
    const decision = resolveRecoverableTurnFailureRetryDecision({
      attemptCount: turn.failureContinuations,
      maxRetries: 1,
      providerWillRetry: false,
      failureRetryAfterMs: null,
      failedTurnHadMeaningfulActivity: true,
      promptMode: 'continue',
      originalPrompt: '',
      continuationPrompt: GENERIC_CONTINUATION_RESUME_PROMPT,
    });
    if (decision.action !== 'retry') {
      logger.warn(`[${dependencies.agentId}] Transient turn failure persisted after its continuation; failing the turn`, { code: failure.code });
      answeredVerdict = { turn, outcome, failure };
      return null;
    }
    turn.failureContinuations += 1;
    logger.warn(`[${dependencies.agentId}] Continuing the turn after a transient Agent failure`, { code: failure.code });
    publish({ kind: 'turn-progress', turnId: turn.turnId, retry: { attempt: turn.failureContinuations, reason: 'server_error' } });
    // The continued answer is judged on its own output.
    turn.assistantSegment = { text: '' };
    return decision.prompt;
  };
  let backendMessageProjectionTail: Promise<void> = Promise.resolve();
  const backgroundReplyText = sessionUpdates?.backgroundReplyCompletion ? new Map<string, string>() : null;
  function publishBackgroundReplyCompletion(evidence: BackgroundReplyCompletion, holderReplay?: HolderReplayCommit): void {
    if (evidence.providerSessionId !== providerSessionId) {
      holderReplay?.onCommitted();
      return;
    }
    backendMessageProjectionTail = backendMessageProjectionTail.then(() => {
      const { messageId } = evidence;
      const text = backgroundReplyText?.get(messageId);
      if (text === undefined && !holderReplay?.adopted) {
        holderReplay?.onCommitted();
        return;
      }
      backgroundReplyText?.delete(messageId);
      publish({ kind: 'transcript-message-committed', messageId, role: 'assistant', text: text ?? '' },
        undefined, holderReplay && { ...holderReplay, finishFromStream: true });
    });
  }
  const isSidechainImportCurrent = () => !disposed && !runtimeEnded && !dependencies.signal.aborted && dependencies.isCurrent();
  const trackSidechainImport = (work: Promise<void> | null, onSettled?: () => void): void => {
    if (!work) return;
    const observed = work.catch((error) => {
      logger.warn(`[${dependencies.agentId}] Child replay import failed`, error);
    });
    sidechainImports.add(observed);
    void observed.finally(() => {
      sidechainImports.delete(observed);
      onSettled?.();
    });
  };
  const publishChildObservations = (
    message: Extract<AgentMessage, { type: 'tool-call' }>,
    origin: EmittedToolCall,
  ): void => {
    if (!origin.childContainer || !message.localId || !message.childObservations || !('sessionId' in request)) return;
    for (const { child, label, status, output } of message.childObservations) {
      if (!child.id.trim()) continue;
      const sidechainId = createAcpToolIdentity({ sessionId: request.sessionId, turnId: origin.turnId,
        sidechainId: message.localId, toolCallId: child.id }).callLocalId;
      const observedTurnId = emittedToolCalls.get(sidechainId)?.turnId;
      const isOriginActive = activeTurn?.turnId === origin.turnId;
      const turnId = observedTurnId ?? (isOriginActive ? origin.turnId : undefined);
      if (!observedTurnId || isOriginActive) {
        publish({ kind: 'tool-call', ...(turnId ? { turnId } : {}), toolCallId: sidechainId, toolName: 'SubAgent', input: { sidechainId,
          ...(label ? { label } : {}), ...(child.providerSessionId ? { providerSessionId: child.providerSessionId } : {}),
        } }, message);
        if (turnId) emittedToolCalls.set(sidechainId, { turnId, toolName: 'SubAgent', sidechainId: null });
      }
      const terminal = status === 'completed' || status === 'failed' || status === 'aborted';
      const readReplay = terminal && dependencies.sidechainSession && child.providerSessionId
        ? backend.createRetainedChildReplayReader({ launchToolCallId: message.callId, childId: child.providerSessionId })
        : null;
      if (readReplay && dependencies.sidechainSession && child.providerSessionId) {
        trackSidechainImport(importToolSidechain({
          agentId: dependencies.agentId, sidechainId, remoteSessionId: child.providerSessionId,
          fallbackText: output?.text ?? '', session: dependencies.sidechainSession,
          isCurrent: isSidechainImportCurrent, readReplay,
        }));
      } else if (output?.id.trim() && output.text) {
        const { resultLocalId: messageId } = createAcpToolIdentity({ sessionId: request.sessionId, turnId: origin.turnId,
          sidechainId, toolCallId: output.id });
        publish({ kind: 'transcript-message-committed', messageId, role: 'assistant', text: output.text, sidechainId }, message);
      }
      if (terminal) {
        publish({ kind: 'tool-result', ...(turnId ? { turnId } : {}), toolCallId: sidechainId, output: { status },
          ...(status === 'failed' ? { isError: true } : {}),
        }, message);
      }
    }
  };
  const publishUsage = (message: Extract<AgentMessage, { type: 'token-count' }>, turnId?: string): void => {
    const observedAtMs = Date.now();
    const measurement = buildUsageObservedMeasurementFromTokenCountMessage({
      provider: dependencies.agentId,
      body: message,
      observedAtMs,
      defaultSource: 'acp-token-count',
    });
    if (measurement) {
      publish({
        kind: 'usage-observed',
        observationId: message.observationId ?? `acp-usage-${randomUUID()}`,
        ...(turnId ? { turnId } : {}),
        ...measurement,
      });
    }
  };
  const emitBackendToolResult = async (
    message: Extract<AgentMessage, { type: 'tool-result' }>,
    turn: ActiveTurn | null,
  ): Promise<void> => {
    const output = AgentRuntimeJsonValueV1Schema.safeParse(message.result);
    if (output.success) {
      const origin = message.callLocalId ? emittedToolCalls.get(message.callLocalId) : undefined;
      const turnId = origin?.turnId ?? (message.callLocalId ? undefined : turn?.turnId);
      if (!turnId) return;
      if (message.callLocalId) {
        if (origin?.childContainer === 'settled') return;
        if (origin?.childContainer) emittedToolCalls.set(message.callLocalId, { ...origin, childContainer: 'settled' });
        // A tool reported as done without output may still send it; that later result revises the row.
        else if (!isRecord(output.data) || Object.keys(output.data).some(key => key !== '_acp')) {
          emittedToolCalls.delete(message.callLocalId);
          if (turn && turn.turnId === origin?.turnId) turn.settledToolCallIds.add(message.callLocalId);
        }
      }
      if (turn?.turnId === turnId && message.isError === false) turn.hasCompletedTool = true;
      const launch = subagentLaunches.get(message.callId);
      if (launch?.journalLaunchLocalId === message.callLocalId && launch) delete launch.journalLaunchLocalId;
      const toolName = origin?.toolName ?? message.toolName ?? '';
      const subagentSidechainId = origin?.sidechainId ?? resolveSubagentSidechainId(turnId, message.callId, toolName, undefined);
      if (subagentSidechainId) {
        publish({
          kind: 'tool-result',
          turnId,
          toolCallId: message.callId,
          output: output.data,
          ...(message.isError === undefined ? {} : { isError: message.isError }),
          sidechainId: subagentSidechainId,
        }, message);
        return;
      }
      const sidechainId = !origin?.childContainer && isGenericSubAgentToolName(canonicalizeToolNameV2({ protocol: 'acp', toolName }))
        ? parentLaunchSidechainId(turnId, message.callId)
        : null;
      const childReplay = sidechainId && !message.isError
        ? projectAcpCompletedChildReplay(options.definition?.sessionUpdates, output.data)
        : null;
      publish({
        kind: 'tool-result',
        turnId,
        toolCallId: message.callId,
        output: sidechainId && isRecord(output.data)
          ? { ...output.data, sidechainId, ...(childReplay ? { output: childReplay.text, content: childReplay.text } : {}) }
          : output.data,
        ...(message.isError === undefined ? {} : { isError: message.isError }),
      }, message);
      if (dependencies.sidechainSession && sidechainId && childReplay?.providerSessionId) {
        let replayBackend: AcpBackend | null = null;
        const importPromise = importToolSidechain({
          agentId: dependencies.agentId,
          sidechainId,
          remoteSessionId: childReplay.providerSessionId,
          fallbackText: childReplay.text,
          session: dependencies.sidechainSession,
          isCurrent: isSidechainImportCurrent,
          createReplayBackend() {
            // Reuse this composer's resolved launch and transport. Replay has no
            // primary-turn callbacks, extensions, permissions or filesystem effects.
            replayBackend = createAcpBackend({
              ...backendOptions,
              sessionHolderRole: undefined,
              sessionHolderProviderEnvironmentKeys: undefined,
              extensions: [],
              providerTurnSource: undefined,
              providerTurnLifecycle: undefined,
              createExtensionContext: undefined,
              publishWorkStatus: undefined,
              onProcessExit: undefined,
              onConnectionLost: undefined,
              observePlan: undefined,
              onPublishedTerminalToolResult: undefined,
              projectToolChildObservations: undefined,
              fsEnabled: false,
              permissionHandler: undefined,
            });
            replayBackends.add(replayBackend);
            return replayBackend;
          },
        });
        trackSidechainImport(importPromise, () => { if (replayBackend) replayBackends.delete(replayBackend); });
      } else if (sidechainId && childReplay?.text && 'sessionId' in request) {
        const launch = subagentLaunches.get(message.callId);
        if (launch?.turnId === turnId && !launch.streamedAssistantText) {
          const { resultLocalId: messageId } = createAcpToolIdentity({
            sessionId: request.sessionId, turnId, sidechainId, toolCallId: message.callId,
          });
          publish({ kind: 'transcript-message-committed', messageId, role: 'assistant', text: childReplay.text, sidechainId }, message);
        }
      }
    }
  };
  // An Execution Run's input is written by Happier or another agent (run instructions, task prompts),
  // so slash commands quoted in it stay inert for an Agent that runs them anywhere in a prompt. A
  // Session's input already went through the Session dispatch owner, which never alters typed text.
  const readProviderInputText = (text: string): string => ('runId' in request
    ? makeHappierAuthoredPromptTextInert(text, dependencies.agentId as AgentId)
    : text);
  const inputFiles = dependencies.inputFiles ?? createAgentInputFilesService({
    directory: request.cwd,
    sessionId: 'sessionId' in request ? request.sessionId : undefined,
    signal: dependencies.signal,
  });
  const acceptsImageInput = () => backend.supportsImagePrompts()
    || options.definition?.acceptsVerifiedImageInput === true;
  async function preparePrompt(
    input: AgentSessionSendRequest['input'], signal?: AbortSignal,
  ): Promise<{ content: readonly ContentBlock[] } | { refusal: Exclude<AgentSessionSendResult, { status: 'admitted' }> }> {
    try {
      const boundModel = request.providerBinding?.model;
      const selectedModelId = currentConfiguration?.model.value ?? boundModel?.id;
      const content = await buildAcpPromptContentBlocks({
        inputFiles,
        text: readProviderInputText(input.text),
        structuredInput: input.structuredInput,
        acceptsImageInput: acceptsImageInput(),
        modelImageInput: boundModel?.id === selectedModelId ? boundModel?.capabilities?.imageInput : undefined,
        signal,
      });
      if (content.length > 0) return { content };
      return {
        refusal: {
          status: 'rejected',
          retryable: false,
          diagnostic: diagnostic('acp_prompt_empty', 'ACP prompt must contain text or an authorized image'),
        },
      };
    } catch (error) {
      if (!(error instanceof AgentInputImageUnavailableError)) throw error;
      return { refusal: error.toSendResult() };
    }
  }
  const publishNativeChildChunk = (
    message: Extract<ProjectedBackendMessage, { type: 'native-subagent-chunk' }>, fallbackTurnId?: string,
  ): void => {
    const launch = subagentLaunches.get(message.launchToolCallId);
    const turnId = launch?.turnId ?? (nativeChildActivity ? undefined : fallbackTurnId);
    if (!turnId || (launch && launch.turnId !== turnId)) return;
    if (!launch && options.definition?.sessionUpdates?.requireRegisteredMessageLaunch) return;
    if (launch && message.channel === 'assistant') launch.streamedAssistantText = true;
    publish({ kind: 'message-delta', turnId, channel: message.channel, text: message.text,
      sidechainId: launch?.sidechainId ?? resolveLaunchSidechainId(turnId, message.launchToolCallId) }, message);
  };
  const emitBackendToolCall = (
    message: Extract<ProjectedBackendMessage, { type: 'tool-call' }>, turnId: string, turn: ActiveTurn | null,
  ): void => {
    const input = AgentRuntimeJsonValueV1Schema.safeParse(message.args);
    const existingOrigin = message.localId ? emittedToolCalls.get(message.localId) : undefined;
    if (message.lateUpdate && existingOrigin?.childContainer) {
      publishChildObservations(message, existingOrigin);
      return;
    }
    const childContainer = existingOrigin?.childContainer ?? (message.childObservations !== undefined ? 'awaiting-result' : undefined);
    const subagent = message.nativeSubagent;
    if (nativeChildActivity && subagent?.kind === 'childTool' && !subagentLaunches.has(subagent.launchToolCallId)) return;
    const subagentSidechainId = childContainer ? null : resolveSubagentSidechainId(
      turnId, message.callId, message.toolName, input.success ? input.data : undefined,
      subagent?.kind === 'childTool' ? subagent.launchToolCallId : undefined,
    );
    if (!subagentSidechainId && turn) {
      turn.assistantSegment = { text: '' };
    }
    if (input.success) {
      const toolName = subagent?.kind === 'launch'
        && !isGenericSubAgentToolName(canonicalizeToolNameV2({ protocol: 'acp', toolName: message.toolName }))
        ? 'SubAgent' : message.toolName;
      const origin: EmittedToolCall = { turnId, toolName, sidechainId: subagentSidechainId,
        ...(childContainer ? { childContainer } : {}),
      };
      if (message.localId) {
        if (existingOrigin ? existingOrigin.turnId !== turnId
          : message.lateUpdate && !turn?.settledToolCallIds.has(message.localId)) return;
        emittedToolCalls.set(message.localId, origin);
      }
      if (subagentSidechainId) {
        publish({ kind: 'tool-call', turnId, toolCallId: message.callId, toolName, input: input.data, sidechainId: subagentSidechainId }, message);
        if (turn) providerTurns?.capture(message.callId, captureProviderTurnParent(turn));
        return;
      }
      const isSubagentLaunch = !childContainer && isGenericSubAgentToolName(canonicalizeToolNameV2({ protocol: 'acp', toolName }));
      const sidechainId = subagent?.kind === 'launch' ? resolveLaunchSidechainId(turnId, message.callId)
        : isSubagentLaunch ? parentLaunchSidechainId(turnId, message.callId) : null;
      let stopToolId: string | undefined;
      let publishJournalLaunch = false;
      if (isSubagentLaunch && (attributeSubagentToolCall || subagent?.kind === 'launch')) {
        const canStop = subagent?.kind === 'launch' && !message.lateUpdate
          && canStopNativeChild();
        if (canStop && 'sessionId' in request) {
          stopToolId = createAcpToolIdentity({
            sessionId: request.sessionId, turnId, sidechainId: null, toolCallId: message.callId,
          }).callLocalId;
        }
        const previousLaunch = subagentLaunches.get(message.callId);
        // The provider journal can settle this launch after the ACP prompt has answered.
        publishJournalLaunch = Boolean(providerTurns && subagent?.kind === 'launch' && message.localId
          && previousLaunch?.journalLaunchLocalId !== message.localId);
        subagentLaunches.set(message.callId, {
          sidechainId: sidechainId ?? message.callId,
          turnId,
          streamedAssistantText: previousLaunch?.turnId === turnId && previousLaunch.streamedAssistantText,
          ...(previousLaunch?.turnId === turnId && previousLaunch.approval ? { approval: previousLaunch.approval } : {}),
          ...(stopToolId ? { stopToolId } : {}),
          ...(publishJournalLaunch && message.localId ? { journalLaunchLocalId: message.localId }
            : previousLaunch?.journalLaunchLocalId ? { journalLaunchLocalId: previousLaunch.journalLaunchLocalId } : {}),
        });
      }
      if (turn && !message.lateUpdate) turn.assistantMessageId = undefined;
      publish({
        kind: 'tool-call',
        turnId,
        toolCallId: message.callId,
        toolName,
        input: childContainer && isRecord(input.data)
          ? { ...input.data, _acp: { ...(isRecord(input.data._acp) ? input.data._acp : {}), nativeChildContainer: true } }
          : isRecord(input.data) && (sidechainId || stopToolId) ? {
            ...input.data,
            ...(sidechainId ? { sidechainId } : {}),
            ...(stopToolId ? { nativeChildControl: { stop: true, toolId: stopToolId } } : {}),
          } : input.data,
      }, message);
      if (publishJournalLaunch && sidechainId) {
        publish({ kind: 'tool-result', turnId, toolCallId: message.callId,
          output: { status: 'async_launched', sidechainId } }, message);
      }
      publishChildObservations(message, origin);
      if (turn) providerTurns?.capture(message.callId, captureProviderTurnParent(turn));
    }
  };
  const emitBackendMessage = async (message: ProjectedBackendMessage, turn: ActiveTurn): Promise<void> => {
    const turnId = turn.turnId;
    if (turn.outputFailureNotice && (message.type === 'model-output' || message.type === 'tool-call'
      || message.type === 'tool-result' || message.type === 'fs-edit')) flushOutputFailureNotice(turn);
    switch (message.type) {
      case 'model-output': {
        const text = message.textDelta ?? message.fullText ?? '';
        if (!message.messageId && sessionUpdates?.isOutputNotice?.(text)) {
          if (isInterruptedOutputNotice?.(text)) markAssistantSegmentInterrupted(turn);
          if (!isRunInteraction) {
            await dependencies.transcripts?.publishSessionEvent({ type: 'message', message: redactBugReportSensitiveText(text.trim()) });
          }
          return;
        }
        if (text.trim()) turn.hasVisibleOutput = true;
        const notice = outputFailureCodec && text
          ? projectAcpOutputFailureNotice(outputFailureCodec, text, {
            providerSessionId, hasNativeMessageId: Boolean(message.messageId),
            startsAssistantSegment: !turn.assistantSegment.text,
          }) : null;
        const startsNativeMessage = tracksTaggedAssistantMessages && text && message.messageId
          && message.messageId !== turn.assistantSegment.nativeMessageId;
        if (text && !notice && turn.assistantSegment.interrupted && (!tracksTaggedAssistantMessages || startsNativeMessage)) {
          if (turn.assistantMessageId) {
            publish({ kind: 'transcript-message-retracted', turnId, messageIds: [turn.assistantMessageId] }, message);
            turn.assistantTurnText = turn.assistantTurnText.slice(0, turn.assistantTurnText.length - turn.assistantSegment.text.length);
          }
          turn.assistantMessageId = undefined;
          turn.assistantSegment = { text: '' };
        }
        if (startsNativeMessage) {
          turn.assistantSegment = { text: '', nativeMessageId: message.messageId };
        }
        if (isInterruptedOutputNotice || outputFailureCodec || sessionUpdates?.projectOutputDiagnostic) {
          turn.assistantSegment.text += text;
          if (message.messageId) turn.assistantSegment.nativeMessageId = message.messageId;
          turn.assistantTurnText += text;
        }
        // Only the native end_turn can confirm that this was a standalone failure notice.
        if (notice) turn.outputFailureNotice = { message, text, diagnostic: notice };
        else if (text) publishAssistantDelta(turn, text, message);
        return;
      }
      case 'native-subagent-chunk':
        publishNativeChildChunk(message, turnId);
        if (message.text.trim()) turn.hasVisibleOutput = true;
        return;
      case 'tool-call':
        turn.hasVisibleOutput = true;
        emitBackendToolCall(message, turnId, turn);
        return;
      case 'tool-progress': {
        const origin = message.callLocalId ? emittedToolCalls.get(message.callLocalId) : undefined;
        if (origin?.turnId !== turnId) return;
        const progress = AgentRuntimeJsonValueV1Schema.safeParse(message.progress);
        if (progress.success) {
          publish({ kind: 'tool-progress', turnId, toolCallId: message.callId, progress: progress.data,
            ...(origin.sidechainId ? { sidechainId: origin.sidechainId } : {}) });
        }
        return;
      }
      case 'tool-result':
        turn.hasVisibleOutput = true;
        await emitBackendToolResult(message, turn);
        return;
      case 'fs-edit':
        if (message.path) {
          turn.hasVisibleOutput = true;
          publish({
            kind: 'file-edit',
            turnId,
            editId: `acp-edit-${randomUUID()}`,
            path: message.path,
            description: message.description,
            ...(message.diff ? { diff: message.diff } : {}),
          }, message);
        }
        return;
      case 'event': {
        const retry = message.sessionUpdateProjection?.retry;
        if ((retry !== undefined || message.outputInterrupted) && activeTurn === turn && !disposed && !runtimeEnded
          && !dependencies.signal.aborted && dependencies.isCurrent()) {
          if (retry || message.outputInterrupted) markAssistantSegmentInterrupted(turn);
          if (retry !== undefined) publish({ kind: 'turn-progress', turnId, ...(retry === null ? {} : { retry }) });
        }
        if (message.name === 'thinking') {
          const payload = isRecord(message.payload) ? message.payload : null;
          const text = typeof payload?.text === 'string' ? payload.text : '';
          if (text.trim()) turn.hasVisibleOutput = true;
          if (text) publish({ kind: 'message-delta', turnId, channel: 'reasoning', text }, message);
          return;
        }
        if (turn.providerCheckpointAmbiguous) return;
        const history = options.definition?.history;
        const assistantHistory = message.name === 'agent_message_chunk_history';
        const projectCheckpoint = assistantHistory
          ? history?.projectAssistantMessageProviderCheckpoint
          : message.name === 'user_message_chunk'
          ? awaitableAdapter.projectUserMessageProviderCheckpoint ?? history?.projectUserMessageProviderCheckpoint
          : message.name === 'prompt_response_history'
            ? history?.projectPromptResponseProviderCheckpoint
            : message.name === 'session_info_update'
              ? history?.projectSessionInfoProviderCheckpoint
              : undefined;
        if (!projectCheckpoint) return;
        const payload = AgentRuntimeJsonValueV1Schema.safeParse(message.payload);
        if (!payload.success) return;
        let checkpoint: JsonValue | null;
        try {
          checkpoint = await projectCheckpoint(payload.data);
        } catch (error) {
          logger.debug(`[${dependencies.agentId}] Provider checkpoint projection failed closed`, error);
          return;
        }
        if (checkpoint === null) return;
        const parsedCheckpoint = AgentSessionProviderCheckpointV1Schema.safeParse(checkpoint);
        if (!parsedCheckpoint.success) {
          logger.debug(`[${dependencies.agentId}] Provider checkpoint projection returned invalid or oversized JSON`);
          return;
        }
        if (
          !assistantHistory
          && turn.providerCheckpoint !== null
          && JSON.stringify(turn.providerCheckpoint) !== JSON.stringify(parsedCheckpoint.data)
        ) {
          turn.providerCheckpoint = null;
          turn.providerCheckpointAmbiguous = true;
          return;
        }
        turn.providerCheckpoint = parsedCheckpoint.data;
        return;
      }
      case 'token-count': {
        publishUsage(message, message.turnId ?? turnId);
        return;
      }
      default:
        return;
    }
  };

  const settleJournalLaunches = (status: 'failed' | 'interrupted'): boolean => {
    let published = false;
    for (const [toolCallId, launch] of subagentLaunches) {
      if (!launch.journalLaunchLocalId) continue;
      delete launch.journalLaunchLocalId;
      published = true;
      publish({ kind: 'tool-result', turnId: launch.turnId, toolCallId,
        output: { status, sidechainId: launch.sidechainId },
        ...(status === 'failed' ? { isError: true } : {}) });
    }
    return published;
  };

  const publishRuntimeEndedForTransportTermination = (
    termination: AcpTransportTermination,
  ): void => {
    publishPendingUnknownInput?.(termination);
    const isProcessExit = termination.kind === 'processExit';
    if (isProcessExit) settleJournalLaunches('failed');
    publish({
      kind: 'runtime-ended',
      cause: isProcessExit ? 'processExited' : 'connectionLost',
      retryable: true,
      diagnostic: diagnostic(
        isProcessExit ? 'acp_process_exited' : 'acp_connection_lost',
        transportTerminationMessage(termination),
      ),
    });
  };
  const observeTransportTermination = (termination: AcpTransportTermination): void => {
    if (disposed || runtimeEnded) return;
    const diagnosticCode = termination.kind === 'processExit'
      ? 'acp_process_exited'
      : 'acp_connection_lost';
    const turn = activeTurn;
    if (turn?.submissionSettled && backend.getLastTurnOutcome() === null) {
      publish({
        kind: 'turn-failed',
        turnId: turn.turnId,
        diagnostic: diagnostic(diagnosticCode, transportTerminationMessage(termination)),
      });
      activeTurn = null;
      bufferedMessages?.dispose();
      bufferedMessages = null;
      bufferedMessageFailure = null;
      publishRuntimeEndedForTransportTermination(termination);
      return;
    }
    if (turn) {
      pendingTransportTermination = termination;
      return;
    }
    publishRuntimeEndedForTransportTermination(termination);
  };
  const observeProcessExit = (exit: ProcessExit): void => {
    if (!backend.hasHolderTranscriptCredit()) {
      observeTransportTermination({ kind: 'processExit', exit });
      return;
    }
    void drainPendingPublications().then(() => observeTransportTermination({ kind: 'processExit', exit }));
  };
  const observeConnectionLost: NonNullable<AcpBackendOptions['onConnectionLost']> = (loss) => {
    observeTransportTermination({ kind: 'connectionLost', detail: loss.detail });
  };

  async function drainPendingPublications(): Promise<void> {
      while (true) {
        const projection = backendMessageProjectionTail;
        await projection;
        await Promise.all(sidechainImports);
        const publication = publishTail;
        await publication;
        if (
          projection === backendMessageProjectionTail
          && publication === publishTail
        ) {
          break;
        }
      }
      if (publicationFailureDiagnostic) {
        const error = new Error(
          publicationFailureDiagnostic.message
            ?? publicationFailureDiagnostic.code,
        ) as Error & { code: string };
        error.code = publicationFailureDiagnostic.code;
        throw error;
      }
    }

  function trackSteerReceipt<Outcome>(turn: ActiveTurn, receipt: SteerReceipt<Outcome>): Promise<Outcome> {
    const receipts = steerReceipts.get(turn) ?? new Set<SteerReceipt>();
    steerReceipts.set(turn, receipts);
    receipts.add(receipt);
    return receipt.publication.finally(() => receipts.delete(receipt));
  }

  async function finishSteerReceipts(turn: ActiveTurn): Promise<void> {
    await Promise.all(Array.from(steerReceipts.get(turn) ?? [], ({ finish, publication }) => {
      finish();
      return publication;
    }));
  }

  function stoppedTurnDiagnostic(code: string, stopReason: string) {
    const providerErrorCode = `acp_stop_${stopReason}`;
    return {
      ...diagnostic(code, readAcpTerminalPreview(providerErrorCode)),
      details: { stopReason, failureCause: { phase: 'turn', failureReason: 'unclassified_provider_error', providerErrorCode } },
    };
  }

  /** Settle the captured turn only after its projected output and publications drain, preserving the barrier before successor admission. */
  function observeTurnCompletion(turn: ActiveTurn): void {
      void backend.waitForResponseComplete().then(async () => {
        await finishSteerReceipts(turn);
        await drainPendingPublications();
        const outcome = backend.getLastTurnOutcome();
        const current = activeTurn;
        if (!current || current.turnId !== turn.turnId || disposed || runtimeEnded) return;
        const verdict = answeredVerdict?.turn === current && answeredVerdict.outcome === outcome ? answeredVerdict : null;
        answeredVerdict = null;
        const failure = current.cancelCause ? null : verdict ? verdict.failure : classifyAnsweredTurnFailure(current, outcome);
        const stopReason = outcome?.kind === 'completed' ? outcome.stopReason : undefined;
        const lengthStop = stopReason && stopReason !== 'end_turn'
          ? stoppedTurnDiagnostic('acp_turn_failed', stopReason) : undefined;
        const notice = current.outputFailureNotice;
        const consumedNotice = failure === notice?.diagnostic ? notice : undefined;
        if (!consumedNotice) flushOutputFailureNotice(current);
        if (failure) {
          publish({ kind: 'turn-failed', turnId: turn.turnId, diagnostic: failure }, consumedNotice?.message);
        } else if (outcome?.kind === 'aborted') {
          publish({
            kind: 'turn-cancelled',
            turnId: turn.turnId,
            cause: current.cancelCause ?? 'providerCancelled',
          });
        } else if (outcome?.kind === 'unknown') {
          publish({ kind: 'turn-cancelled', turnId: turn.turnId, cause: current.cancelCause ?? 'unknown',
            diagnostic: { code: 'acp_unknown_stop_reason', severity: 'warning', details: { stopReason: outcome.stopReason } } });
        } else if (outcome?.kind === 'refused') {
          const refusal = outcome.error
            ? diagnostic('acp_turn_refused', outcome.error.message, outcome.error)
            : stoppedTurnDiagnostic('acp_turn_refused', 'refusal');
          publish({
            kind: 'turn-failed',
            turnId: turn.turnId,
            diagnostic: { ...refusal, details: {
              ...(isRecord(refusal.details) ? refusal.details : {}), stopReason: outcome.stopReason,
            } },
          });
        } else if (outcome?.kind === 'failed' || outcome?.kind === 'timed_out') {
          publish({
            kind: 'turn-failed',
            turnId: turn.turnId,
            diagnostic: diagnostic(
              outcome.kind === 'timed_out'
                ? 'acp_turn_timed_out'
                : isWorkflowInteractionCapacityError(outcome.error)
                  ? WORKFLOW_INTERACTION_CAPACITY_EXCEEDED
                  : 'acp_turn_failed',
              outcome.kind === 'failed' ? outcome.error.message : undefined,
              outcome.kind === 'failed' ? outcome.error : undefined,
            ),
          });
        } else {
          // A Run hands its last text on as the result, so a sentence of ours must not stand there.
          if (showEmptyAnswerNotice && stopReason === 'end_turn' && !current.hasVisibleOutput) {
            publish({ kind: 'transcript-message-committed', role: 'assistant', turnId: turn.turnId,
              messageId: `${turn.turnId}:acp-empty-answer`, text: ACP_EMPTY_ANSWER_PREVIEW });
          }
          if (current.providerCheckpoint !== null && !current.providerCheckpointAmbiguous) {
            publish({
              kind: 'turn-rollback-boundary',
              turnId: turn.turnId,
              providerCheckpoint: current.providerCheckpoint,
            });
          }
          publish({ kind: 'turn-complete', turnId: turn.turnId, ...(lengthStop ? { lengthStop } : {}) });
        }
        activeTurn = null;
        await backend.catchUpProviderTurns();
      }).catch(async (error) => {
        await finishSteerReceipts(turn);
        await drainPendingPublications();
        const current = activeTurn;
        if (!current || current.turnId !== turn.turnId || disposed || runtimeEnded) return;
        flushOutputFailureNotice(current);
        publish({
          kind: current.cancelCause || (error instanceof Error && error.name === 'AbortError') ? 'turn-cancelled' : 'turn-failed',
          turnId: turn.turnId,
          ...(current.cancelCause || (error instanceof Error && error.name === 'AbortError')
            ? { cause: current.cancelCause ?? 'providerCancelled' }
            : {
                diagnostic: diagnostic(
                  isWorkflowInteractionCapacityError(error)
                    ? WORKFLOW_INTERACTION_CAPACITY_EXCEEDED
                    : 'acp_turn_failed',
                  error instanceof Error ? error.message : undefined,
                  error,
                ),
              }),
        } as UnsequencedAgentSessionRuntimeEvent);
        activeTurn = null;
        await backend.catchUpProviderTurns();
      }).finally(() => {
        if (pendingTransportTermination) {
          const termination = pendingTransportTermination;
          pendingTransportTermination = null;
          observeTransportTermination(termination);
        }
      }).catch((error) => {
        // A source can retire while the already-published terminal drains its journal.
        if (!disposed && !runtimeEnded) {
          logger.debug(`[${dependencies.agentId}] ACP terminal follow-up failed`, error);
        }
      });
  }

  const providerTurns = options.providerTurnSource ? createPublicProviderTurns<ProviderTurnParent>({
    isCurrent: () => !disposed && !runtimeEnded && !dependencies.signal.aborted && dependencies.isCurrent(),
    canBegin: () => activeTurn === null,
    flush: drainPendingPublications,
    publish,
    readActiveAuthority: () => activeTurn ? readTurnPermissionContext(activeTurn).causalPermissionAuthority : undefined,
    begin: ({ cause, agentTurnId, inheritedAuthority }) => {
      // Provider work keeps the policy it was admitted under; only the user's own turn follows the Session mode.
      const parent = cause?.parent;
      const turn: ActiveTurn = {
        ...(inheritedAuthority ? { causalPermissionAuthority: inheritedAuthority } : {}),
        ...parent, delivery: cause?.parent.delivery ?? 'newTurn',
        turnId: randomUUID(), cancelCause: null, submissionSettled: true,
        assistantSegment: { text: '' }, assistantTurnText: '', settledToolCallIds: new Set(), failureContinuations: 0, providerCheckpoint: null,
        providerCheckpointAmbiguous: false,
      };
      activeTurn = turn;
      publish({ kind: 'turn-start', turnId: turn.turnId, agentTurnId, startedBy: 'provider',
        ...(cause ? { causedByTurnId: cause.parent.turnId, continuationId: cause.continuationId } : {}) });
      // The low-level source driver initializes its generation in this same call stack.
      queueMicrotask(() => observeTurnCompletion(turn));
    },
  }) : null;

  const authMethodId = readAuthMethodId(options);
  const authSelector = readAuthSelector(options);
  const parameterizedModelPicker = readParameterizedModelPicker(options);
  const permissionMapping = options.definition?.permissionModeMapping;
  const planModeEntry = options.definition?.planModeEntry;
  const readPermissionModeSelection = (intent: AgentSessionConfigurationSnapshot['permissionIntent']['value'], configuration: AgentSessionConfigurationSnapshot | null | undefined) => {
    if (intent === 'default' && configuration?.workspaceWrites === 'ask') {
      return askingMode.sessionModeIds;
    }
    return intent === null ? null : permissionMapping?.[intent];
  };
  const modeDescriptor = getAgentSessionModeDescriptor(normalizeBundledAgentRoutingId(dependencies.agentId));
  const approvalLevelModeIds = readApprovalLevelModeIds(modeDescriptor, permissionMapping);
  const hostPermissions = !isRunInteraction && !permissionMapping && resolvedLaunch.kind === 'stdio'
    && !options.definition?.permissionModeArgv && !options.definition?.workspaceAskModeId && !planModeEntry
    && !modeDescriptor?.planModeId ? resolvedLaunch.permissionIndependentLaunch : undefined;
  const readAgentModeId = (configuration: AgentSessionConfigurationSnapshot | null): string | null => {
    if (isRunPermissionModeLocked(configuration)) return null;
    const modeId = resolveSessionAgentModeId(modeDescriptor, configuration?.mode.value, configuration?.permissionIntent.value);
    // As the backend reads it: `default` names a mode only where the Agent offers one.
    if (modeId === 'default' && !backend.getReportedModeState()?.availableModes.some(mode => mode.id === modeId)) return null;
    return modeId !== null && approvalLevelModeIds.includes(modeId) ? null : modeId;
  };
  /** Where leaving a mode goes. An Agent that opened in Plan goes to its only other mode, or to the one it starts in. */
  const readReturnModeId = async (configuration: AgentSessionConfigurationSnapshot | null): Promise<string | null> => {
    const planModeId = modeDescriptor?.planModeId;
    if (openedModeId === null || openedModeId !== planModeId) return openedModeId;
    // Only leaving Plan as the latest choice goes where the Agent starts. Changed rights keep to the declared mode.
    if (planModeEntry && !(configuration && configuration.mode.updatedAtMs > configuration.permissionIntent.updatedAtMs)) {
      return planModeEntry.restoreFallbackModeId;
    }
    const others = backend.getReportedModeState()?.availableModes.filter(mode => mode.id !== planModeId) ?? [];
    if (others.length === 1) return others[0]!.id;
    const startModeId = await backend.readNewSessionStart().then(start => start.modeId, error => {
      logger.debug(`[${dependencies.agentId}] The Agent did not tell the mode it starts in`, error);
      return null;
    });
    // A launch in Plan starts every conversation there.
    return others.find(mode => mode.id === startModeId)?.id ?? planModeEntry?.restoreFallbackModeId ?? planModeId;
  };
  /** The person left Plan, but the Agent is still in it: Plan is the choice again unless a newer one was saved. */
  const recordKeptPlan = (planModeId: string, saveMode: typeof saveModeOnOpening): void => {
    if (!saveMode) return;
    backendMessageProjectionTail = backendMessageProjectionTail.then(() => saveMode({ modeId: planModeId, observedAt: Date.now() }))
      .catch(error => logger.warnLocalFile('[ACP] Failed to save that the Agent is still in Plan', error));
  };
  const workflowDefaultMode = options.resolveSessionModeIds
    ? options.initialSessionModeId
    : options.sessionModesWhenOmitted?.buildModeId;
  const permissionSessionModeIds = workflowDefaultMode && permissionMapping
    ? Object.values(permissionMapping).flatMap(mode => mode ?? [])
    : undefined;
  const resolveDelegatedBuildMode = (intent: AgentSessionConfigurationSnapshot['permissionIntent']['value']) =>
    resolvePermissionMode(permissionMapping?.[intent ?? 'default'], backend.getSessionModeState()) ?? workflowDefaultMode;
  const readExternalTranscriptSource: NonNullable<AgentSessionRuntime['describeExternalTranscriptSource']> = identity => {
    const journal = observedJournal;
    const recordedSource = journal && journal.providerSessionId === identity.providerSessionId ? journal.source : undefined;
    return recordedSource ?? describeExternalTranscriptSource?.(identity, backend.getNegotiatedAgentVersion());
  };
  const projectElicitationPlanReview = options.definition?.permissions?.projectElicitationPlanReview;
  const permissionHandler = createPublicAcpPermissionHandler({
    interactions: dependencies.interactions,
    enqueuePlanRevision: dependencies.enqueuePlanRevision,
    ...(projectElicitationPlanReview && modeDescriptor?.planModeId && !executionRunRequest && !dependencies.executionRunId ? {
      projectElicitationPlanReview: ({ message, requestedSchema }) => {
        if (backend.getSessionModeState()?.currentModeId !== modeDescriptor.planModeId) return null;
        const id = providerSessionId;
        return projectElicitationPlanReview({
          message,
          requestedSchema,
          get session() {
            if (!id) return;
            const source = readExternalTranscriptSource({ providerSessionId: id, nativeSessionLogPath: null });
            return source ? { providerSessionId: id, source } : undefined;
          },
        });
      },
    } : {}),
    signal: dependencies.signal,
    resolveRequestId: (toolCallId) => {
      if (!activeTurn) return null;
      activeTurn.assistantSegment = { text: '' };
      return `acp:${JSON.stringify([activeTurn.turnId, toolCallId])}`;
    },
    resolveTurnId: () => activeTurn?.turnId ?? null,
    resolveCausalPermissionAuthority: () => (activeTurn && readTurnPermissionContext(activeTurn).causalPermissionAuthority) ?? null,
    resolveFollowsSessionPolicy: followsSessionPolicy,
    hostPermissionIntent: hostPermissions !== undefined,
    preservesProviderApproval: () => {
      if (!permissionSessionModeIds) return false;
      const buildMode = resolveDelegatedBuildMode(currentConfiguration?.permissionIntent.value ?? null);
      return buildMode !== undefined && buildMode !== workflowDefaultMode;
    },
  });
  const observePublishedTerminalToolResult: NonNullable<
    AcpBackendOptions['onPublishedTerminalToolResult']
  > = (result) => {
    const generatedMedia = options.definition?.generatedMedia;
    let scopeCurrent = false;
    try {
      scopeCurrent = !disposed
        && !runtimeEnded
        && !dependencies.signal.aborted
        && dependencies.isCurrent();
    } catch {
      scopeCurrent = false;
    }
    if (
      !generatedMedia
      || !scopeCurrent
      || providerSessionId === null
      || result.status !== 'completed'
      || !Object.prototype.hasOwnProperty.call(result, 'rawOutput')
    ) {
      return;
    }
    const rawOutput = AgentRuntimeJsonValueV1Schema.safeParse(result.rawOutput);
    if (!rawOutput.success) return;
    generatedMediaPublishTail = generatedMediaPublishTail.then(async () => {
      let projected: readonly AgentAcpGeneratedMediaDescriptor[] | null;
      try {
        projected = awaitableAdapter.projectGeneratedMedia
          ? await awaitableAdapter.projectGeneratedMedia({
              rawOutput: rawOutput.data,
              toolCallId: result.toolCallId,
              toolName: result.toolName,
            })
          : generatedMedia.projectTerminalOutput({
              rawOutput: rawOutput.data,
              toolCallId: result.toolCallId,
              toolName: result.toolName,
            });
      } catch (error) {
        logger.debug(`[${dependencies.agentId}] Generated-media projection failed closed`, error);
        return;
      }
      if (projected === null) return;
      const descriptors = validateGeneratedMediaDescriptors(projected);
      if (descriptors === null) {
        logger.debug(`[${dependencies.agentId}] Generated-media projection returned invalid descriptors`);
        return;
      }
      for (const descriptor of descriptors) {
      const fingerprint = JSON.stringify([result.localId, descriptor.rootPath, descriptor.path]);
      const mediaLocalId = `acp-generated-${createHash('sha256')
        .update(fingerprint)
        .digest('hex')
        .slice(0, 32)}`;
        let publicationCurrent = false;
        try {
          publicationCurrent = !disposed
            && !runtimeEnded
            && !dependencies.signal.aborted
            && dependencies.isCurrent();
        } catch {
          publicationCurrent = false;
        }
        if (!publicationCurrent) return;
        const sourceRoot = await dependencies.media.registerSourceRoot({
          rootPath: descriptor.rootPath,
        });
        try {
          let sourceCurrent = false;
          try {
            sourceCurrent = !disposed
              && !runtimeEnded
              && !dependencies.signal.aborted
              && dependencies.isCurrent();
          } catch {
            sourceCurrent = false;
          }
          if (!sourceCurrent) return;
          await sourceRoot.publishGenerated({
            localId: mediaLocalId,
            path: descriptor.path,
            toolCallId: result.toolCallId,
            createdAtMs: result.observedAtMs,
          });
        } finally {
          sourceRoot.dispose();
        }
      }
    }).catch((error) => {
      logger.debug(`[${dependencies.agentId}] Generated-media publication failed closed`, error);
    });
  };
  const modelControls = options.definition?.models;
  const hasSessionModelAdapter = Boolean(
    modelControls?.projectModelState
    || modelControls?.projectModelId
    || modelControls?.resolveModelUpdate,
  );
  const authenticationSetupFailure = options.definition?.auth?.setupFailure;
  const pendingHolderMessageProjections = new WeakMap<ProjectedBackendMessage, HolderReplayCommit>();
  const projectBackendMedia = async (
    message: Extract<ProjectedBackendMessage, { type: 'event' }>, turn: ActiveTurn | null,
  ): Promise<void> => {
    // Both ACP media producers emit this internal request after extracting the content.
    const media = message.payload as SendAgentSessionMediaCommittedRequest;
    const commit = dependencies.sendAgentSessionMediaCommitted;
    if (!commit) {
      if (turn && media.messageText) {
        await emitBackendMessage({ type: 'model-output', textDelta: media.messageText }, turn);
      }
    } else {
      try {
        await commit(dependencies.agentId, media);
      } catch {
        logger.debug('[ACP] Could not commit Session media to the transcript');
        return;
      }
      if (turn) turn.hasVisibleOutput = true;
    }
    pendingHolderMessageProjections.get(message)?.onCommitted();
  };
  const projectBackendMessage = async (message: ProjectedBackendMessage, turn: ActiveTurn): Promise<void> => {
    if (message.type === 'event' && message.name === 'session_media') {
      await projectBackendMedia(message, turn);
      return;
    }
    await emitBackendMessage(message, turn);
    pendingHolderMessageProjections.get(message)?.onCommitted();
  };
  const dispatchBackendMessage = (message: ProjectedBackendMessage, liveRetrySource: boolean): void => {
    const replay = getHolderReplayRecord(message);
    const durable = message.type === 'model-output' || message.type === 'native-subagent-chunk' || message.type === 'tool-call'
      || message.type === 'tool-result' || message.type === 'fs-edit'
      || (message.type === 'event' && (message.name === 'thinking' || message.name === 'session_media'));
    if (durable && replay) pendingHolderMessageProjections.set(message, replay.beginEffect());
    if (disposed || runtimeEnded) return;
    if (message.type === 'tool-result' && !backend.isRunningNativeChild(message.callId)) {
      subagentLaunches.get(message.callId)?.approval?.stop.abort();
    }
    if (message.type === 'model-output' && message.sessionScoped) {
      backendMessageProjectionTail = backendMessageProjectionTail.then(() => {
        const { textDelta, messageId } = message;
        if (textDelta) {
          let holderCommit: HolderReplayCommit | undefined;
          if (backgroundReplyText && messageId) {
            backgroundReplyText.set(messageId, (backgroundReplyText.get(messageId) ?? '') + textDelta);
            if (replay) holderCommit = { ...replay.beginEffect(), finishFromStream: true };
          }
          publish({ kind: 'message-delta', channel: 'assistant', text: textDelta, messageId }, message, holderCommit);
        }
        pendingHolderMessageProjections.get(message)?.onCommitted();
      });
      return;
    }
    const turn = activeTurn;
    if (turn && liveRetrySource && message.sessionUpdateProjection?.retry) backend.submitPromptRetryEvidence();
    const launchId = message.type === 'native-subagent-chunk' ? message.launchToolCallId
      : message.type === 'tool-call' && message.nativeSubagent?.kind === 'childTool' ? message.nativeSubagent.launchToolCallId : null;
    const childTurnId = launchId ? subagentLaunches.get(launchId)?.turnId : undefined;
    if (message.type === 'native-subagent-chunk' && childTurnId && childTurnId !== turn?.turnId) {
      backendMessageProjectionTail = backendMessageProjectionTail.then(() => {
        publishNativeChildChunk(message);
        pendingHolderMessageProjections.get(message)?.onCommitted();
      });
    } else if (message.type === 'tool-call' && childTurnId && childTurnId !== turn?.turnId) {
      backendMessageProjectionTail = backendMessageProjectionTail.then(() => {
        emitBackendToolCall(message, childTurnId, null);
        pendingHolderMessageProjections.get(message)?.onCommitted();
      });
    } else if (!turn) {
      if (message.type === 'event' && message.name === 'session_media') {
        backendMessageProjectionTail = backendMessageProjectionTail.then(() => projectBackendMedia(message, null));
      } else if (message.type === 'token-count') {
        const turnId = message.turnId;
        backendMessageProjectionTail = backendMessageProjectionTail.then(() => publishUsage(message, turnId));
      } else if (message.type === 'tool-result') {
        backendMessageProjectionTail = backendMessageProjectionTail.then(async () => {
          await emitBackendToolResult(message, null);
          pendingHolderMessageProjections.get(message)?.onCommitted();
        });
      } else if (message.type === 'tool-call' && message.lateUpdate && message.childObservations && message.localId) {
        const localId = message.localId;
        backendMessageProjectionTail = backendMessageProjectionTail.then(() => {
          const origin = emittedToolCalls.get(localId);
          if (origin) publishChildObservations(message, origin);
          pendingHolderMessageProjections.get(message)?.onCommitted();
        });
      }
    } else if (turn.submissionSettled) {
      backendMessageProjectionTail = backendMessageProjectionTail.then(() => projectBackendMessage(message, turn));
    } else {
      const result = bufferedMessages?.admit(message) ?? { status: 'disposed' as const };
      if (result.status === 'accepted' || bufferedMessageFailure !== null) return;
      bufferedMessageFailure = result;
      bufferedMessages?.dispose();
    }
  };

  const publishPlan = !executionRunRequest && dependencies.planWorkState
    ? options.extensions?.publishPlan ?? createSessionTaskSnapshotPublisher(dependencies.planWorkState, {
      kind: 'todo', origin: 'vendor',
    }) : undefined;
  const holderLaunch = readAgentNativeHolderLaunchForHost(dependencies.nativeLaunch);
  const providerTurnSource = options.providerTurnSource;
  let observedJournal: Readonly<{
    providerSessionId: string;
    source: ReturnType<NonNullable<AgentSessionRuntime['describeExternalTranscriptSource']>>;
  }> | undefined;
  const providerJournalParams = providerTurnSource && providerTurns ? {
    pluginId: dependencies.pluginId,
    runtimeId: `acp-observer:${randomUUID()}`,
    scope: 'sessionId' in request ? { kind: 'session' as const, sessionId: request.sessionId }
      : { kind: 'execution_run' as const, executionRunId: request.runId },
  } : undefined;
  const prepareProviderJournal = async (params: NonNullable<typeof providerJournalParams>) => {
    const memberFilesystem = await dependencies.resolveMemberTranscriptFilesystem?.();
    return {
      follow: createAcpProviderJournalFollower({ ...params, memberFilesystem }),
      member: memberFilesystem ? {
        home: memberFilesystem.nativeHome,
        read: createAcpProviderJournalReader({ ...params, memberFilesystem }),
      } : undefined,
    };
  };
  let preparedProviderJournal: ReturnType<typeof prepareProviderJournal> | undefined;
  const readProviderJournal = (params: NonNullable<typeof providerJournalParams>) =>
    preparedProviderJournal ??= prepareProviderJournal(params);
  const childObservationCodec = executionRunRequest ? undefined : options.definition?.sessionUpdates?.projectToolChildObservations;
  const backendOptions: CreateAcpBackendOptions = {
    executionRun: executionRunRequest !== null,
    ...(dependencies.publishWorkStatus ? { publishWorkStatus: dependencies.publishWorkStatus } : {}),
    ...(options.definition?.history?.projectAssistantMessageProviderCheckpoint ? { observeAssistantHistory: true } : {}),
    ...(childObservationCodec ? {
      projectToolChildObservations: (update, tool) => projectAcpToolChildObservations(childObservationCodec, update, tool),
    } : {}),
    ...(providerTurnSource && providerTurns && providerJournalParams ? {
      providerTurnSource: async host => {
        // The Run's exact native target is available once the child is launched.
        const { member } = await readProviderJournal(providerJournalParams);
        const source = await providerTurnSource(member ? {
          ...host,
          memberJournal: {
            home: member.home,
            read: input => member.read({ providerSessionId: host.sessionId, signal: host.signal }, input),
          },
        } : host);
        observedJournal = { providerSessionId: host.sessionId, source: source.nativeExternalTranscriptSource };
        return source;
      },
      providerTurnLifecycle: providerTurns.lifecycle,
      providerJournalFollower: async (owner, input) =>
        (await readProviderJournal(providerJournalParams)).follow(owner, input),
    } : {}),
    initialSessionModeId: options.initialSessionModeId,
    disableSessionModeUpdates: options.disableSessionModeUpdates,
    preferSessionResume: options.preferSessionResume,
    resolveSessionModeIds: options.resolveSessionModeIds,
    sessionModesWhenOmitted: options.sessionModesWhenOmitted,
    configuredOmittedSessionModeId: initialConfiguration?.mode.value ?? undefined,
    permissionSessionModeIds,
    ...(permissionSessionModeIds ? {} : { approvalLevelModeIds }),
    agentName: dependencies.agentId,
    cwd: launch.kind === 'stdio' ? launch.cwd ?? request.cwd : request.cwd,
    ...(launch.kind === 'stdio'
      ? {
          command: launch.command,
          args: [...launch.args],
          env: { ...launch.env },
          unsetEnv: launch.unsetEnv,
          ...(launch.launcherCwd === undefined ? {} : { launcherCwd: launch.launcherCwd }),
          ...(launch.stdinPreamble === undefined ? {} : { stdinPreamble: launch.stdinPreamble }),
          ...(launch.hostFinalizedLaunch ? { hostFinalizedLaunch: true } : {}),
          ...(launch.hostFinalizedLaunch && dependencies.nativeLaunch ? {
            superviseProcess: spawn => spawnAgentNativeProcessForHost(dependencies.nativeLaunch, spawn),
          } : {}),
          ...(launch.hostFinalizedLaunch && holderLaunch.role === 'primary'
            ? { sessionHolderRole: 'primary' as const,
                ...(!executionRunRequest && dependencies.transcripts ? { sessionHolderTranscriptCredit: true as const } : {}),
                ...(holderLaunch.providerEnvironmentKeys ? { sessionHolderProviderEnvironmentKeys: holderLaunch.providerEnvironmentKeys } : {}) } : {}),
          ...(launch.windowsVerbatimArguments === undefined ? {} : { windowsVerbatimArguments: launch.windowsVerbatimArguments }),
          ...(dependencies.transformAgentChildLaunchEnvironment
            ? {
                transformAgentChildLaunchEnvironment:
                  dependencies.transformAgentChildLaunchEnvironment,
              }
            : {}),
        }
      : {
          networkTransport: launch.kind === 'webSocket'
            ? {
                kind: launch.kind,
                url: launch.url,
                ...(launch.headers ? { headers: launch.headers } : {}),
              }
            : { kind: launch.kind, host: launch.host, port: launch.port },
        }),
    ...(dependencies.transformAgentRequest
      ? {
          transformPromptRequest: async (rawRequest, transformOptions) => {
            const priorPayload = Object.freeze({
              ...('runId' in request
                ? { executionRunId: request.runId }
                : { sessionId: request.sessionId }),
              agentId: dependencies.agentId,
              runtimeFamily: executionRunRequest ? 'acpExecutionRun' as const : 'acpSession' as const,
              method: 'session/prompt',
              request: rawRequest,
              timestampMs: Date.now(),
            });
            const transformed = await dependencies.transformAgentRequest!(
              priorPayload,
              transformOptions,
            );
            return readAcpPromptRequest(transformed.request) ?? rawRequest;
          },
        }
      : {}),
    ...(options.definition?.mcp.policy === 'pass_through' && request.mcpServers
      ? { mcpServers: request.mcpServers }
      : {}),
    transportHandler,
    permissionHandler,
    ...(authMethodId ? { authMethodId } : {}),
    ...(authenticationSetupFailure ? {
      isAuthenticationSetupFailure: ({ code, data }) => code === authenticationSetupFailure.requestErrorCode
        && isRecord(data) && data.reason === authenticationSetupFailure.dataReason,
    } : {}),
    ...(authSelector || awaitableAdapter.selectAuthMethod
      ? {
          authSelector: async (context: Parameters<NonNullable<AcpBackendOptions['authSelector']>>[0]) => (
            awaitableAdapter.selectAuthMethod
              ? await awaitableAdapter.selectAuthMethod({
                  advertisedMethodIds: context.advertisedMethodIds,
                  initializeMetadata: context.initializeMetadata
                    ? AgentRuntimeJsonValueV1Schema.parse(context.initializeMetadata) as Readonly<Record<string, JsonValue>>
                    : null,
                  agentVersion: context.agentVersion ?? null,
                })
              : authSelector!({
            advertisedMethodIds: context.advertisedMethodIds,
            initializeMetadata: context.initializeMetadata
              ? AgentRuntimeJsonValueV1Schema.parse(context.initializeMetadata) as Readonly<Record<string, JsonValue>>
              : null,
            agentVersion: context.agentVersion ?? null,
                })
          ),
        }
      : {}),
    ...(typeof parameterizedModelPicker === 'boolean' ? { parameterizedModelPicker } : {}),
    ...(nativeChildActivity ? { nativeChildCapabilities: nativeChildActivity.clientCapabilities } : {}),
    ...(options.definition?.sessionUpdates?.childLifecycle ? {
      hasDistinctChildSessions: true as const,
      readNativeChildApproval(sessionId) {
        const launch = subagentLaunches.get(sessionId);
        return launch?.approval && {
          permissionContext: { ...launch.approval.permissionContext, sidechainId: launch.sidechainId },
          signal: launch.approval.stop.signal,
        };
      },
    } : {}),
    ...(!executionRunRequest && !dependencies.attachedRunPermissionMode
      && options.definition?.permissions?.unattributedLateApproval ? {
      readUnattributedLateApprovalSignal: () => {
        if (runtimeEnded || disposed) return undefined;
        const read = (admission?: UnattributedApproval) => admission && admission !== 'refuse' ? admission : undefined;
        const admission = dependencies.interactions.readUnattributedApproval?.('idle');
        return admission instanceof Promise ? admission.then(read) : read(admission);
      },
    } : {}),
    ...(options.definition?.modelConfigOptionId
      ? { modelConfigOptionId: options.definition.modelConfigOptionId }
      : {}),
    ...(options.definition?.models?.projectModel && !awaitableAdapter.projectModel
      ? {
          projectModel: (
            rawModel: Readonly<Record<string, unknown>>,
            normalizedModel: SessionModel,
          ): SessionModel => {
            const projected = options.definition!.models!.projectModel(
              AgentRuntimeJsonValueV1Schema.parse(rawModel),
              normalizedModel,
            );
            return {
              id: projected.id,
              name: projected.name,
              ...(projected.description === undefined ? {} : { description: projected.description }),
              ...(projected.contextWindowTokens === undefined
                ? {}
                : { contextWindowTokens: projected.contextWindowTokens }),
              ...(projected.modelOptions
                ? { modelOptions: projected.modelOptions.map((modelOption) => ({
                    ...modelOption,
                    ...(modelOption.options ? { options: [...modelOption.options] } : {}),
                  })) }
                : {}),
            };
          },
        }
      : {}),
    ...(hasSessionModelAdapter
      ? {
          sessionModelAdapter: {
            ...(modelControls?.projectModelState
              ? {
                  projectModelState: ({ normalizedModelState }: Readonly<{
                    normalizedModelState: Readonly<SessionModelState>;
                  }>): SessionModelState => validateProjectedModelState(
                    modelControls.projectModelState!({
                      normalizedModelState: normalizedModelState as AgentAcpModelState,
                    }),
                  ),
                }
              : {}),
            ...(modelControls?.projectModelId
              ? {
                  projectModelId: ({ modelId, modelState }: Readonly<{
                    modelId: string;
                    modelState: Readonly<SessionModelState> | null;
                  }>): string => {
                    const projectedId = modelControls.projectModelId!({
                      modelId,
                      modelState: modelState as AgentAcpModelState | null,
                    }).trim();
                    if (!projectedId) {
                      throw new Error('ACP model-id projector returned an invalid model id');
                    }
                    return projectedId;
                  },
                }
              : {}),
            ...(modelControls?.resolveModelUpdate
              ? {
                  resolveModelUpdate: ({ modelId, modelState }: Readonly<{
                    modelId: string;
                    modelState: Readonly<SessionModelState> | null;
                  }>) => validateProjectedModelUpdate(modelControls.resolveModelUpdate!({
                    modelId,
                    modelState: modelState as AgentAcpModelState | null,
                  })),
                }
              : {}),
          },
        }
      : {}),
    ...(options.definition?.usage?.projectPromptUsage
      ? {
          projectPromptUsage: ({ usage, promptResponse, providerSessionId, signal, env }: Readonly<{
            usage: unknown;
            promptResponse: unknown;
            providerSessionId: string;
            signal: AbortSignal;
            env: Readonly<NodeJS.ProcessEnv>;
          }>) => options.definition!.usage!.projectPromptUsage({
            usage: AgentRuntimeJsonValueV1Schema.parse(usage),
            promptResponse: AgentRuntimeJsonValueV1Schema.parse(promptResponse),
            completion: { providerSessionId, signal, env },
          }),
        }
      : {}),
    ...(options.definition?.sessionUpdates?.projectStopReason
      ? { projectPromptStopReason: options.definition.sessionUpdates.projectStopReason }
      : {}),
    ...(options.definition?.history?.projectPromptResponseProviderCheckpoint
      ? { emitPromptResponseHistory: true }
      : {}),
    ...(options.definition?.sessionUpdates?.projectTerminalEvidence
      ? { projectTerminalEvidence: (evidence: AgentAcpTerminalEvidence, turn?: Readonly<{ providerSessionId: string | null }>) =>
        projectAcpTerminalEvidence(options.definition?.sessionUpdates, evidence, turn) }
      : {}),
    ...(awaitableAdapter.projectModel
      ? {
          prepareSessionModels: async (response: unknown) => (
            await readSessionModelStateFromSessionResponseAwaitable(
              response,
              async (rawModel, normalizedModel) => {
                const projected = await awaitableAdapter.projectModel!(
                  AgentRuntimeJsonValueV1Schema.parse(rawModel),
                  normalizedModel as AgentAcpModel,
                );
                return projected as SessionModel;
              },
            )
          ),
        }
      : {}),
    ...(options.definition?.models?.projectSetModelResponse && !awaitableAdapter.projectSetModelResponse
      ? {
          projectSetModelResponse: ({ response, requestedModelId, requestMeta, targetModel }) => {
            const parsedResponse = AgentRuntimeJsonValueV1Schema.safeParse(response);
            const parsedRequestMeta = requestMeta === null
              ? { success: true as const, data: null }
              : AgentRuntimeJsonValueV1Schema.safeParse(requestMeta);
            if (!parsedResponse.success || !parsedRequestMeta.success) return null;
            const projected = options.definition!.models!.projectSetModelResponse!({
              response: parsedResponse.data,
              requestedModelId,
              requestMeta: parsedRequestMeta.data as Readonly<Record<string, JsonValue>> | null,
              targetModel: targetModel as AgentAcpModel,
            });
            return projected
              ? {
                  id: projected.id,
                  name: projected.name,
                  ...(projected.description === undefined ? {} : { description: projected.description }),
                  ...(projected.contextWindowTokens === undefined
                    ? {}
                    : { contextWindowTokens: projected.contextWindowTokens }),
                  ...(projected.modelOptions
                    ? { modelOptions: projected.modelOptions.map((option) => ({
                        ...option,
                        ...(option.options ? { options: [...option.options] } : {}),
                      })) }
                    : {}),
                }
              : null;
          },
        }
      : {}),
    ...(awaitableAdapter.projectSetModelResponse
      ? {
          projectSetModelResponseAwaitable: async ({
            response,
            requestedModelId,
            requestMeta,
            targetModel,
          }: Parameters<NonNullable<AcpBackendOptions['projectSetModelResponseAwaitable']>>[0]) => (
            await awaitableAdapter.projectSetModelResponse!({
              response: AgentRuntimeJsonValueV1Schema.parse(response),
              requestedModelId,
              requestMeta: requestMeta === null
                ? null
                : AgentRuntimeJsonValueV1Schema.parse(requestMeta) as Readonly<Record<string, JsonValue>>,
              targetModel: targetModel as AgentAcpModel,
            }) as SessionModel | null
          ),
        }
      : {}),
    ...(sessionUpdates?.readBackgroundReplyId ? { readBackgroundReplyId: sessionUpdates.readBackgroundReplyId } : {}),
    ...(sessionUpdates?.isInternalAssistantUpdate ? { isInternalAssistantUpdate: sessionUpdates.isInternalAssistantUpdate } : {}),
    ...(nativeChildActivity
      ? { readNativeChildLaunchToolCallId: nativeChildActivity.readContext }
      : options.definition?.sessionUpdates?.readMessageLaunchToolCallId
      ? { readMessageLaunchToolCallId: options.definition.sessionUpdates.readMessageLaunchToolCallId }
      : {}),
    resolvePermissionSidechainId(toolCall) {
      if (!activeTurn || !toolCall) return undefined;
      const nativeChildLaunchId = nativeChildActivity?.readContext(toolCall);
      const subagent = nativeChildLaunchId ? undefined
        : projectAcpSessionUpdate(sessionUpdates, { ...toolCall, sessionUpdate: 'tool_call' })?.toolMetadata?.nativeSubagent;
      const launchId = nativeChildLaunchId ?? (subagent?.kind === 'childTool' ? subagent.launchToolCallId : undefined);
      return launchId ? resolveLaunchSidechainId(activeTurn.turnId, launchId) : undefined;
    },
    ...(awaitableAdapter.resolveToolName ? { resolveToolNameAwaitable: awaitableAdapter.resolveToolName } : {}),
    ...(toolUpdatePolicy || awaitableAdapter.sanitizeToolUpdate || awaitableAdapter.resolveToolName || options.definition?.sessionUpdates || nativeChildActivity
      ? {
          prepareToolUpdate: async (
            update: Parameters<NonNullable<AcpBackendOptions['prepareToolUpdate']>>[0],
            context: Parameters<NonNullable<AcpBackendOptions['prepareToolUpdate']>>[1],
          ) => {
            const prepared = nativeChildActivity
              ? nativeChildActivity.prepareToolUpdate(update, context.nativeChild, id => backend.isRunningNativeChild(id)) : update;
            if (prepared === null) return null;
            const admitted = toolUpdatePolicy ? toolUpdatePolicy.prepare(prepared) : prepared;
            if (admitted === null) return null;
            const contentSanitized = awaitableAdapter.sanitizeToolUpdate
              ? await awaitableAdapter.sanitizeToolUpdate(
                  AgentRuntimeJsonValueV1Schema.parse(admitted) as Readonly<Record<string, unknown>>,
                )
              : admitted;
            const projection = projectAcpSessionUpdate(options.definition?.sessionUpdates, contentSanitized);
            const childLaunch = context.nativeChild?.distinctSession ? context.nativeChild.launchToolCallId : null;
            const toolMetadata = childLaunch
              ? { ...projection?.toolMetadata, nativeSubagent: { kind: 'childTool' as const, launchToolCallId: childLaunch } }
              : projection?.toolMetadata;
            const sanitized = toolMetadata
              ? { ...contentSanitized, toolMetadata }
              : contentSanitized;
            if (!awaitableAdapter.resolveToolName) return sanitized;
            const toolCallId = typeof sanitized.toolCallId === 'string'
              ? sanitized.toolCallId
              : null;
            if (!toolCallId) return sanitized;
            const toolName = typeof sanitized.kind === 'string' ? sanitized.kind : 'other';
            const input = buildAcpToolNameResolverInput(
              Object.prototype.hasOwnProperty.call(sanitized, 'rawInput')
                ? sanitized.rawInput
                : undefined,
              typeof sanitized.title === 'string' ? sanitized.title : undefined,
              sanitized.kind,
              sanitized._meta,
            );
            const resolved = await awaitableAdapter.resolveToolName({
              toolName,
              toolCallId,
              input,
              context,
            });
            return resolved ? { ...sanitized,
              kind: typeof resolved === 'string' ? resolved : resolved.toolName,
              ...(typeof resolved === 'string' ? {} : { rawInput: resolved.input }),
            } : sanitized;
          },
        }
      : {}),
    ...(extensions.length > 0 ? { extensions } : {}),
    ...(options.extensions?.requestResultsContainSecrets ? { disableRawIoCapture: true } : {}),
    createExtensionContext: (method, sdkSignal, requestId) => {
      const extensionProviderSessionId = providerSessionId
        ?? (request.kind === 'resume' && 'providerSessionId' in request
          ? request.providerSessionId
          : null);
      const turn = activeTurn;
      const isCurrentTurn = (nativeSessionId: string): boolean =>
        !disposed && !runtimeEnded && !dependencies.signal.aborted && dependencies.isCurrent()
        && turn !== null && activeTurn === turn && turn.cancelCause === null && nativeSessionId === providerSessionId;
      const currentTurn: AcpExtensionHandlerContext['currentTurn'] = providerSessionId && turn
        ? {
            turnId: turn.turnId,
            submitCompletionEvidence(evidence: Readonly<{
              providerSessionId: string;
              promptId: string;
              outcome: AgentAcpCompletionEvidenceOutcome;
            }>): boolean {
              if (!isCurrentTurn(evidence.providerSessionId) || evidence.promptId !== turn.turnId) return false;
              const outcome = validateCompletionEvidenceOutcome(evidence.outcome);
              return outcome ? backend.submitCompletionEvidence(outcome) : false;
            },
            submitRetryEvidence(evidence): boolean {
              if (!isCurrentTurn(evidence.providerSessionId)) return false;
              const retry = readAcpSessionRetryEvidence(evidence.retry);
              if (retry === undefined) return false;
              dispatchBackendMessage({ type: 'event', name: method, payload: null, sessionUpdateProjection: { retry } }, true);
              return true;
            },
          }
        : undefined;
      return Object.freeze({
        method,
        ...(requestId === undefined ? {} : { requestId: String(requestId) }),
        signal: AbortSignal.any([dependencies.signal, sdkSignal]),
        ...(extensionProviderSessionId ? { providerSessionId: extensionProviderSessionId } : {}),
        ...(currentTurn ? { currentTurn: Object.freeze(currentTurn) } : {}),
      });
    },
    onProcessExit: observeProcessExit,
    onConnectionLost: observeConnectionLost,
    ...(publishPlan ? { observePlan: async (items) => {
      try {
        await publishPlan(items, dependencies.signal);
      } catch {
        logger.debug('[ACP] Plan publication unavailable');
      }
    } } : {}),
    onPublishedTerminalToolResult: observePublishedTerminalToolResult,
  };
  backend = createAcpBackend(backendOptions);
  const hasMappedPermissionModes = Object.values(permissionMapping ?? {}).some(selection => selection != null);
  const isMappedPermissionModeOptionId = (id: string) => hasMappedPermissionModes && isSessionModeConfigOptionId(id);
  // Without a declared one, the option that mirrors the native mode is a second way to the same approval levels.
  const readPermissionModeConfigOptionId = () => dependencies.readOnlyPermissionModeConfigOptionId
    ?? backend.getSessionConfigOptionsState()?.find(option => isMappedPermissionModeOptionId(option.id)
      || (approvalLevelModeIds.length > 0 && !permissionSessionModeIds && isSessionModeConfigOption(option)))?.id;
  const isRunPermissionModeLocked = (configuration: AgentSessionConfigurationSnapshot | null) =>
    isRunInteraction && configuration?.permissionIntent.value === 'read-only' && Boolean(permissionMapping?.['read-only'])
      && !backend.getSessionModeState();
  const isPermissionModeOptionLocked = (id: string, configuration: AgentSessionConfigurationSnapshot | null) =>
    isMappedPermissionModeOptionId(id) || id === readPermissionModeConfigOptionId() || (isRunPermissionModeLocked(configuration)
      && backend.getSessionConfigOptionsState()?.some(option => option.id === id && isSessionModeConfigOption(option)));
  let permissionOnlyPlan = false;
  const catalogs = createPublicAcpSessionCatalogs({
    backend, models: dependencies.models, modes: dependencies.modes,
    modelConfigOptionId: options.definition?.modelConfigOptionId,
    readPermissionModeConfigOptionId,
    projectCurrentModeId: nativeModeId => {
      if (nativeModeId !== modeDescriptor?.planModeId) permissionOnlyPlan = false;
      return permissionOnlyPlan ? null : nativeModeId;
    },
    catalogConfidence: options.definition?.models?.catalogConfidence,
    publish,
  });
  const completeWorkflowMode = (modeId: string): void => {
    if (currentConfiguration?.mode.value !== modeId) return;
    const consumedUpdatedAtMs = currentConfiguration.mode.updatedAtMs;
    currentConfiguration = { ...currentConfiguration, mode: { value: null, updatedAtMs: consumedUpdatedAtMs } };
    if (!executionRunRequest && dependencies.modes.complete) {
      backendMessageProjectionTail = backendMessageProjectionTail.then(async () => {
        try {
          await dependencies.modes.complete?.({ modeId, consumedUpdatedAtMs });
        } catch (error) {
          logger.warnLocalFile('[ACP] Failed to clear a completed native mode selection', error);
        }
      });
    }
  };

  // Only an Agent that projects its own failures can mark one as continuable.
  if (options.definition?.sessionUpdates?.projectOutputDiagnostic || options.definition?.sessionUpdates?.projectTerminalEvidence) {
    backend.setFailedTurnContinuation(decideFailedTurnContinuation);
  }
  backend.onMessage((message, liveSessionInfo) => {
    catalogs.observe(message);
    let sessionUpdateProjection: ReturnType<typeof projectAcpSessionUpdate> = null;
    let outputInterrupted = false;
    if (message.type === 'event' && message.name === 'mcp_start_recovered' && isRecord(message.payload)
      && typeof message.payload.serverName === 'string') {
      const name = message.payload.serverName;
      backendMessageProjectionTail = backendMessageProjectionTail.then(async () => {
        await dependencies.transcripts?.publishSessionEvent({ type: 'message',
          message: `Continuing without MCP server '${name}' because it failed to start.`,
          capabilityNoticeV1: { v: 1, items: [{ kind: 'mcp_server', name, code: 'mcp_server_start_failed',
            detail: 'Session continued without this server.' }] },
        });
      });
    }
    if (message.type === 'event' && message.name === 'session_info_update' && !disposed && !runtimeEnded) {
      for (const receipt of activeTurn ? steerReceipts.get(activeTurn) ?? [] : []) {
        receipt.observe?.(message.payload);
      }
      const titleSession = dependencies.titleSession;
      const updateTitle = titleSession ? createAcpSessionInfoTitleUpdater(message.payload) : null;
      if (titleSession && updateTitle && !dependencies.signal.aborted && dependencies.isCurrent()) {
        void titleSession.updateMetadata(updateTitle).catch(error => {
          logger.debug('[ACP] Native Session title publication failed (ignored)', {
            errorName: error instanceof Error ? error.name : typeof error,
          });
        });
      }
      const projection = projectAcpSessionUpdate(options.definition?.sessionUpdates, message.payload);
      sessionUpdateProjection = projection;
      outputInterrupted = liveSessionInfo !== undefined && isInterruptedOutputNotice?.('', message.payload) === true;
      if (projection?.diagnostic) {
        backendMessageProjectionTail = backendMessageProjectionTail.then(async () => {
          if (!disposed && !runtimeEnded && !dependencies.signal.aborted && dependencies.isCurrent()) {
            await publishAcpSessionUpdateDiagnostic(projection, dependencies.transcripts);
          }
        });
      }
    }
    const projectedMessage: ProjectedBackendMessage = sessionUpdateProjection || outputInterrupted
      ? carryHolderReplayRange(message, { ...message, sessionUpdateProjection, outputInterrupted }) : message;
    dispatchBackendMessage(projectedMessage, liveSessionInfo !== undefined);
  });

  const disposeOnAbort = (): void => {
    // Observe the callback rejection without replacing the retained disposal
    // promise. Startup's catch (or explicit disposal) still joins that promise
    // and propagates incomplete cleanup.
    void Promise.resolve(session.dispose()).catch(() => undefined);
  };
  const extensionSession: AgentAcpHistorySession = {
    getProviderSessionId: () => providerSessionId,
    requestExtension: async (
      methods,
      params,
      { onMethodResolved, ...requestOptions }: Parameters<AgentAcpHistorySession['requestExtension']>[2] = {},
    ) => AgentRuntimeJsonValueV1Schema.parse(
      await requestAcpHistoryExtension({
        methods,
        params,
        options: requestOptions,
        ...(onMethodResolved ? { onMethodResolved } : {}),
        requestExtension: (method, extensionParams, extensionOptions) => (
          backend.requestExtension(method, extensionParams, extensionOptions)
        ),
      }),
    ),
  };
  const history = options.definition?.history;
  let conversationRollback: ReturnType<typeof resolveAgentSessionRollbackControl>;
  const hookDefinition = options.definition?.managedHooks;
  const hookFiles = options.definition?.managedHookFiles;
  let managedSessionHooks: AgentSessionRuntime['managedSessionHooks'];
  if (!executionRunRequest) {
    if (hookDefinition) {
      managedSessionHooks = createAcpManagedSessionHooks(hookDefinition, extensionSession);
    } else if (hookFiles && launch.kind === 'stdio') {
      const env = launch.hostFinalizedLaunch ? launch.env : buildScopedProcessEnv({
        baseEnv: sessionProcessEnvironment(), explicitEnv: launch.env, unsetEnvKeys: launch.unsetEnv,
      });
      managedSessionHooks = createManagedSessionHookFileOperations({
        definition: hookFiles,
        launchScope: { cwd: launch.cwd ?? request.cwd, env },
      });
    }
  }
  const synchronizeDelegatedMode = async (
    sessionId: string,
    configuration: AgentSessionConfigurationSnapshot,
    allowUnavailableWorkflow: boolean,
  ): Promise<void> => {
    const requestedMode = configuration.mode.value;
    if (requestedMode !== null && requestedMode !== workflowDefaultMode) {
      if (backend.getSessionWorkflowModeState()?.availableModes.some(mode => mode.id === requestedMode)) {
        await backend.setSessionMode(sessionId, requestedMode);
        return;
      }
      if (!allowUnavailableWorkflow) throw new Error('ACP session workflow mode is unavailable');
    }
    const modeId = resolveDelegatedBuildMode(readWorkspacePermissionIntent(configuration) ?? null);
    if (modeId) await backend.setSessionMode(sessionId, modeId);
  };
  const readOpenedModelOption = () => resolveSessionModelConfigOption(
    backend.getSessionConfigOptionsState() ?? [], options.definition?.modelConfigOptionId,
  );
  /** `default` leaves the model to the Agent; it is a model of its own only where the Agent offers one of that name. */
  const leaveDefaultModelToAgent = <T extends Pick<AgentSessionConfigurationSnapshot, 'model'>>(configuration: T): T => (
    configuration.model.value !== 'default' || request.providerBinding
      || (readOpenedModelOption()?.options?.some(option => option.value === 'default')
        ?? backend.getSessionModelState()?.availableModels.some(model => model.id === 'default'))
      ? configuration : { ...configuration, model: { ...configuration.model, value: null } }
  );
  const resolveDefaultOpeningMode = (modes: ReturnType<AcpBackend['getSessionModeState']>) => {
    // An elevated Run launch or resumed Session may report the elevated mode as its opening mode.
    const launchPermissionIntent = request.configuration?.permissionIntent.value ?? 'default';
    const launchWasElevated = launchPermissionIntent === 'safe-yolo' || launchPermissionIntent === 'yolo';
    const belongsToRun = executionRunRequest !== null || dependencies.attachedRunPermissionMode !== undefined;
    if (launchWasElevated && (belongsToRun || request.kind !== 'create') && openedModeId !== null
      && (openedModeId === resolvePermissionMode(permissionMapping?.['safe-yolo'], modes)
        || openedModeId === resolvePermissionMode(permissionMapping?.yolo, modes))) return undefined;
    return openedModeId;
  };
  const applyConfigurationControls = async (
    update: AgentSessionConfigurationSnapshot,
    previous: AgentSessionConfigurationSnapshot | null,
    applyOptions?: Readonly<{
      initial?: boolean;
      signal?: AbortSignal;
      admittedInputMode?: string;
      saveMode?: typeof saveModeOnOpening;
    }>,
  ): Promise<AgentSessionConfigurationResult> => {
    const changed: string[] = [];
    const modeChanged = configurationFieldChanged(previous?.mode, update.mode);
    const modelChanged = configurationFieldChanged(previous?.model, update.model);
    const modelSetAtLaunch = options.launchModel?.id === update.model.value
      && (applyOptions?.initial || previous?.model.value === update.model.value);
    const permissionChanged = configurationFieldChanged(previous?.permissionIntent, update.permissionIntent)
      || (previous?.workspaceWrites !== update.workspaceWrites
        && (previous?.workspaceWrites === 'ask' || update.workspaceWrites === 'ask'));
    const optionUpdates = Object.entries(update.options).filter(([id, value]) => {
      const prior = previous?.options[id];
      return prior ? value.updatedAtMs > prior.updatedAtMs : value.value !== null;
    });
    const changedOptions = optionUpdates.filter(([id, value]) => !Object.is(previous?.options[id]?.value, value.value));
    const nextConfiguration = mergeConfigurationSnapshot(previous, update);
    const discardOnOpen: typeof changedOptions = [];
    if (!applyOptions?.initial && optionUpdates.some(([id]) => isPermissionModeOptionLocked(id, nextConfiguration))) {
      return { status: 'rejected', diagnostic: diagnostic('acp_config_option_read_only') };
    }

    // Only a declared agent mode the permission mode allows overrides the permission mapping; any other id is Build.
    const agentModeId = readAgentModeId(nextConfiguration);
    if (!applyOptions?.initial && activeTurn && (
      (modeChanged && update.mode.value === null) || (permissionChanged && permissionMapping && agentModeId === null)
    )) {
      const context = readTurnPermissionContext(activeTurn);
      if (context.causalPermissionAuthority) {
        const savedIntent = nextConfiguration.permissionIntent.value ?? 'default';
        const effective = resolveCausalPermissionMode({ currentPermissionMode: savedIntent, context });
        if (!effective.ok || effective.effectiveMode !== savedIntent) {
          // Keep the native mode until the pending update is retried at the turn boundary.
          return { status: 'rejected', diagnostic: diagnostic('acp_turn_already_active') };
        }
      }
    }
    const toolListRefusal = permissionChanged
      ? readToolListRefusal(request.configuration, nextConfiguration.permissionIntent.value, permissionMapping) : null;
    if (toolListRefusal) return { status: 'rejected', diagnostic: diagnostic(toolListRefusal.code, toolListRefusal.message) };
    const previousAgentModeId = readAgentModeId(previous);
    if (!applyOptions?.initial && activeTurn && planModeEntry && previousAgentModeId === planModeEntry.modeId
      && modeChanged && update.mode.value === null && backend.getSessionModeState()?.currentModeId === planModeEntry.modeId) {
      // The Agent still owns the approval. A mode update ahead of its answer can invalidate the plan.
      return { status: 'rejected', diagnostic: diagnostic('acp_turn_already_active') };
    }
    if (permissionChanged && !applyOptions?.initial && !permissionMapping) {
      const mode = nextConfiguration.permissionIntent.value;
      // A process that got a lasting choice no longer asks, so these modes need a new one.
      const needsNewProcess = (mode === 'read-only' || mode === 'plan')
        && (backend.hasSentLastingPermission() || backend.hasAdoptedAgent());
      if (!hostPermissions || needsNewProcess) {
        return {
          status: 'unsupported',
          diagnostic: hostPermissions?.canReopen === false
            ? diagnostic('acp_default_mode_restore_unsupported', AGENT_STARTUP_FAILURE_PREVIEWS.acp_permission_intent_unsupported)
            : diagnostic(
              'acp_permission_intent_update_requires_provider_restart',
              'The ACP provider applies permission intent when its process is launched.',
            ),
        };
      }
    }
    if (!applyOptions?.initial && (
      (modeChanged && update.mode.value === null && !permissionMapping && !workflowDefaultMode && previousAgentModeId === null)
      || (modelChanged && update.model.value === null)
      || changedOptions.some(([, value]) => value.value === null)
    )) {
      return {
        status: 'unsupported',
        diagnostic: diagnostic('acp_configuration_clear_unsupported'),
      };
    }

    const controlContext = {
      provider: dependencies.agentId,
      getSessionId: () => providerSessionId,
      ensureBackend: async () => backend,
    };
    const hasActivePrompt = () => activeTurn !== null || backend.hasResumedHeldPrompt();
    const applyMode = async (modeId: string, fromPermission = false) => {
      let keepCurrentPlan = false;
      if (planModeEntry && modeId === planModeEntry.modeId) {
        const modes = backend.getSessionModeState();
        keepCurrentPlan = modes?.currentModeId === modeId && hasActivePrompt();
        if (!keepCurrentPlan) {
          const permission = nextConfiguration.permissionIntent.value ?? 'default';
          const selected = resolvePermissionMode(permissionMapping?.[permission], modes);
          const restoreModeId = selected === modeId ? planModeEntry.restoreFallbackModeId : selected;
          if (restoreModeId && restoreModeId !== modes?.currentModeId) {
            await applyAcpRuntimeSessionMode(controlContext, restoreModeId);
          }
        }
      }
      // A taken-over Agent reports the mode it opened with, which can be out of date.
      if (!keepCurrentPlan || applyOptions?.initial) {
        // The Agent can report Plan before it acknowledges our request.
        if (fromPermission) permissionOnlyPlan = true;
        try {
          await applyAcpRuntimeSessionMode(controlContext, modeId);
        } catch (error) {
          if (fromPermission && backend.getSessionModeState()?.currentModeId !== modeId) permissionOnlyPlan = false;
          throw error;
        }
      }
      if (!fromPermission && modeId === modeDescriptor?.planModeId && permissionOnlyPlan) {
        permissionOnlyPlan = false;
        catalogs.refreshModes();
      }
    };
    try {
      applyOptions?.signal?.throwIfAborted();
      if (applyOptions?.initial && requiresOpeningMode) {
        const modes = backend.getReportedModeState();
        const plan = !readOnly && agentModeId !== null && agentModeId === modeDescriptor?.planModeId ? agentModeId : undefined;
        const candidateModes = plan ? [plan] : openingModeIds;
        const offered = resolvePermissionMode(candidateModes, modes);
        if (!offered) {
          const refusal = await unsupportedTriggerAsk(dependencies.agentId);
          return { status: 'unsupported', diagnostic: diagnostic(refusal.code, refusal.message) };
        }
        if (offered !== modes?.currentModeId) await applyMode(offered);
      } else if (permissionSessionModeIds && providerSessionId) {
        if (modeChanged || permissionChanged) {
          await synchronizeDelegatedMode(providerSessionId, nextConfiguration, !modeChanged || applyOptions?.initial === true);
        }
      } else if (workflowDefaultMode && modeChanged && providerSessionId) {
        const modeId = nextConfiguration.mode.value ?? workflowDefaultMode;
        // A saved choice may come from a newer native CLI. The startup reset already applies Build.
        await backend.setSessionMode(providerSessionId, modeId, {
          ignoreUnavailable: applyOptions?.initial === true || modeId === workflowDefaultMode,
        });
      } else if (agentModeId !== null) {
        if (modeChanged || agentModeId !== previousAgentModeId
          || (permissionChanged && agentModeId === planModeEntry?.modeId && !hasActivePrompt())) {
          await applyMode(agentModeId);
        }
      } else if (modeChanged || permissionChanged) {
        // Native overrides own the ACP mode until cleared. A null mapping leaves the Agent its own
        // policy: the mode it opened with. An Agent that reported none keeps the mode it is in.
        const permissionIntent = readWorkspacePermissionIntent(nextConfiguration) ?? null;
        let selection = readPermissionModeSelection(permissionIntent, nextConfiguration);
        const advertisedModes = backend.getSessionModeState();
        const mappedMode = applyOptions?.admittedInputMode ?? resolvePermissionMode(selection, advertisedModes);
        const defaultCandidates = permissionIntent === 'default' && Array.isArray(selection);
        if (defaultCandidates && mappedMode === undefined) {
          selection = null;
        } else if (Array.isArray(selection) && mappedMode === undefined) {
          return {
            status: 'unsupported',
            diagnostic: diagnostic('acp_permission_intent_unsupported',
              AGENT_STARTUP_FAILURE_PREVIEWS.acp_permission_intent_unsupported),
          };
        }
        const leavesAgentMode = selection === undefined && previousAgentModeId !== null;
        // At an opening that is needed only where the Agent can still be in an earlier permission's Plan.
        const restoresOpenedMode = !applyOptions?.initial
          || (planModeEntry !== undefined && (permissionOnlyPlan || backend.hasAdoptedAgent()));
        const restoresOwnMode = (selection === null || leavesAgentMode) && restoresOpenedMode
          && (mappedMode === null || mappedMode === undefined);
        if (restoresOwnMode && (permissionIntent === null || permissionIntent === 'default')
          && resolveDefaultOpeningMode(advertisedModes) === undefined) {
          return {
            status: 'unsupported',
            diagnostic: diagnostic('acp_default_mode_restore_unsupported',
              AGENT_STARTUP_FAILURE_PREVIEWS.acp_permission_intent_unsupported),
          };
        }
        const nextMode = restoresOwnMode ? await readReturnModeId(nextConfiguration) : mappedMode;
        if (typeof nextMode === 'string' && nextMode.trim().length > 0
          && !(defaultCandidates && nextMode === advertisedModes?.currentModeId)) {
          await applyMode(nextMode, nextMode === mappedMode && nextMode === modeDescriptor?.planModeId);
          if (modeChanged && nextMode !== mappedMode && nextMode === modeDescriptor?.planModeId) recordKeptPlan(nextMode, applyOptions?.saveMode);
        }
      }
      if (modeChanged) changed.push('mode');
      if (permissionChanged && (permissionMapping || !applyOptions?.initial)) {
        changed.push('permissionIntent');
        // A permission change applied in the running session is a policy boundary, as a restart was.
        if (!applyOptions?.initial) providerTurns?.rebaseOnLiveWork();
      }
      const configOptionsState = backend.getSessionConfigOptionsState();
      const priorModelState = backend.getSessionModelState();
      // Old selections must never overwrite the native policy when opening a retained Session.
      const requestedOptions = changedOptions.filter(([id, value]) => {
        if (value.value === null) return false;
        const locksOpeningMode = applyOptions?.initial && requiresOpeningMode
          && configOptionsState?.some(option => option.id === id && isSessionModeConfigOption(option));
        if (!locksOpeningMode && !isPermissionModeOptionLocked(id, nextConfiguration)) return true;
        discardOnOpen.push([id, value]);
        return false;
      });
      const scopedOptionIds = new Set(priorModelState?.availableModels
        .find(model => model.id === priorModelState.currentModelId)?.modelOptions?.map(option => option.id));
      const standaloneOptionIds = new Set(configOptionsState
        ?.filter(option => !scopedOptionIds.has(option.id)).map(option => option.id));
      // A saved choice the Agent no longer offers must not block opening, as a saved mode doesn't.
      const isGoneChoice = (id: string, value: string | number | boolean | null) => applyOptions?.initial === true
        && !offersSessionConfigOptionValue(backend.getSessionConfigOptionsState(), backend.getSessionModelState(), id, value);
      // Standalone settings can scope the model catalog. Consume their accepted
      // snapshots before selecting the model and applying its advertised controls.
      // Remaining options always stay strictly sequential (agent-owned order/reset semantics).
      const sentOptionIds = new Set<string>();
      for (const [id, value] of requestedOptions) {
        if (!standaloneOptionIds.has(id)) continue;
        if (isGoneChoice(id, value.value)) continue;
        sentOptionIds.add(id);
        applyOptions?.signal?.throwIfAborted();
        await applyAcpRuntimeSessionConfigOption(controlContext, id, value.value);
      }
      if (modelChanged && update.model.value !== null && !modelSetAtLaunch) {
        try {
          if (applyOptions?.initial || backend.getSessionModelState()?.currentModelId !== update.model.value) {
            await applyAcpRuntimeSessionModel(controlContext, update.model.value, undefined, {
              allowUnlisted: update.model.selectionSource === 'explicit'
                && options.definition?.allowExplicitUnlistedModels === true,
            });
          }
          changed.push('model');
        } catch (error) {
          if (!applyOptions?.initial || !isPluginError(error) || error.code !== 'acp_model_not_available') throw error;
          const activeModelId = isRecord(error.details) ? error.details.activeModelId : undefined;
          if ('restoreSavedModel' in request && request.restoreSavedModel === true
            && !request.providerBinding && typeof activeModelId === 'string') {
            unavailableSavedModel = { requestedModelId: update.model.value, activeModelId };
          } else if (update.model.selectionSource === 'explicit') {
            throw error;
          }
          initialConfiguration = { ...update, model: { ...update.model, value: null } };
        }
      }

      const modelState = backend.getSessionModelState();
      // Selecting a model can advertise configuration options absent from the previous catalog.
      // Preserve legacy pass-through only when the Agent has not advertised a catalog.
      const nativeOptions = backend.getSessionConfigOptionsState();
      const advertisedOptionIds = resolveAdvertisedSessionConfigOptionIds(nativeOptions, modelState);
      // The Agent may name its effort option itself; a value it doesn't offer there counts as not offered.
      const ownEffortOption = findReasoningEffortOption(nativeOptions ?? []);
      const applicableOptions = requestedOptions.map(([id, value]): typeof requestedOptions[number] => (
        id === PROVIDER_REASONING_EFFORT_OPTION_ID && ownEffortOption?.options?.some(option => option.value === value.value)
          ? [ownEffortOption.id, value] : [id, value]
      )).filter(([id]) => (
        standaloneOptionIds.has(id) || advertisedOptionIds === null || advertisedOptionIds.has(id)
      ));
      if (!applyOptions?.initial && requestedOptions.some(([id]) => id === PROVIDER_REASONING_EFFORT_OPTION_ID)
        && !applicableOptions.some(([id]) => id === PROVIDER_REASONING_EFFORT_OPTION_ID || id === ownEffortOption?.id)) {
        return { status: 'unsupported', diagnostic: diagnostic('provider_model_config_option_unsupported',
          'The selected Provider model or Agent does not support the requested reasoning effort.') };
      }
      const targetModelId = modelState?.currentModelId
        ?? (modelChanged ? update.model.value : previous?.model.value)
        ?? null;
      const targetModel = targetModelId
        ? modelState?.availableModels.find((model) => model.id === targetModelId) ?? null
        : null;
      const projectedOptionUpdates = [];
      let projectionModel = targetModel;
      for (const [id, value] of applicableOptions) {
        if (isGoneChoice(id, value.value)) continue;
        // Native controls take precedence over a plugin's legacy model projection.
        if (standaloneOptionIds.has(id) || nativeOptions?.some((option) => option.id === id)) continue;
        if (
          (!options.definition?.models?.projectUpdate
            && !awaitableAdapter.projectUpdate)
          || !projectionModel
        ) {
          continue;
        }
        const projectionInput = {
          configId: id,
          value: value.value,
          currentModel: projectionModel as AgentAcpModel,
        };
        const projected = awaitableAdapter.projectUpdate
          ? await awaitableAdapter.projectUpdate(projectionInput)
          : options.definition!.models!.projectUpdate!(projectionInput);
        const validated = validateProjectedModelUpdate(projected);
        if (validated) {
          projectedOptionUpdates.push({ id, update: validated });
          const projectedValue = value.value;
          if (typeof projectedValue === 'string') {
            projectionModel = {
              ...projectionModel,
              modelOptions: projectionModel.modelOptions?.map((option) => option.id === id
                ? { ...option, currentValue: projectedValue }
                : option),
            };
          }
        }
      }
      if (
        projectedOptionUpdates.length > 1
        && projectedOptionUpdates.some((entry) => entry.update.requestMeta !== undefined)
      ) {
        throw new Error('ACP model option request metadata cannot be composed implicitly');
      }
      const projectedModelUpdate = projectedOptionUpdates.at(-1)?.update;
      if (projectedModelUpdate) {
        await applyAcpRuntimeSessionModel(
          controlContext,
          projectedModelUpdate.modelId,
          projectedModelUpdate.requestMeta,
        );
      }
      for (const [id, value] of applicableOptions) {
        if (isGoneChoice(id, value.value)) continue;
        applyOptions?.signal?.throwIfAborted();
        if (!sentOptionIds.has(id) && !projectedOptionUpdates.some((entry) => entry.id === id)) {
          await applyAcpRuntimeSessionConfigOption(controlContext, id, value.value);
        }
        changed.push(`options.${id}`);
      }
    } catch (error) {
      const restartRequired = !applyOptions?.signal?.aborted && isPluginError(error) && isRecord(error.details)
        && error.details.status === 'requires_restart';
      const failureDiagnostic = diagnostic(
        applyOptions?.signal?.aborted
          ? 'acp_configuration_update_aborted'
          : isPluginError(error) && error.code === 'acp_model_not_available'
            ? error.code : 'acp_configuration_update_failed',
        error instanceof Error ? error.message : undefined,
        error,
      );
      return {
        status: applyOptions?.signal?.aborted ? 'unavailable' : 'rejected',
        diagnostic: { ...failureDiagnostic, ...(restartRequired ? { details: {
          ...(isRecord(failureDiagnostic.details) ? failureDiagnostic.details : {}),
          status: 'requires_restart',
        } } : {}) },
      };
    }
    if (applyOptions?.initial && !isRunInteraction && discardOnOpen.length > 0) {
      // Compare with the decoded opening intent so publication preserves a newer edit.
      void dependencies.configOptionMetadata?.updateMetadataAsCurrentPublisher(metadata =>
        discardOnOpen.reduce((current, [configId, { value, updatedAtMs }]) => (
          clearAcpConfigOptionIntentSessionMetadata(current, { configId, value, updatedAt: updatedAtMs })
        ), metadata),
      ).catch(() => logger.infoFile('[ACP] Could not publish discarded permission-mode configuration'));
    }
    const unconfirmedLaunchModel = modelSetAtLaunch && !applyOptions?.initial
      && backend.getSessionModelState()?.currentModelId !== update.model.value;
    return { status: unconfirmedLaunchModel ? 'deferred' : 'applied', changed: Object.freeze(changed) };
  };
  const session: PublicAcpSessionRuntime = Object.freeze({
    get unavailableSavedModel() {
      return unavailableSavedModel;
    },
    ...(describeExternalTranscriptSource || providerTurnSource
      ? { describeExternalTranscriptSource: readExternalTranscriptSource } : {}),
    get inFlightSteerSupported() {
      return inFlightSteerSupported;
    },
    ...(refreshSessionAccountUsage && accountUsageSignal ? {
      usageLimitRecovery: {
        async execute(probe, caller, options) {
          if (probe.kind !== 'checkNow') return { status: 'unsupported', diagnostic: diagnostic('acp_usage_limit_reset_unsupported') };
          const signal = AbortSignal.any([accountUsageSignal, caller.signal, ...(options?.signal ? [options.signal] : [])]);
          return await refreshSessionAccountUsage(signal);
        },
      } satisfies NonNullable<AgentSessionRuntime['usageLimitRecovery']>,
    } : {}),
    ...(request.skills ? { skillsDelivered } : {}),
    ...(!executionRunRequest && request.skills ? {
      async refreshSkills(
        _update: Parameters<NonNullable<AgentSessionRuntime['refreshSkills']>>[0],
        options?: Parameters<NonNullable<AgentSessionRuntime['refreshSkills']>>[1],
      ) {
        assertComposerCurrent(dependencies);
        options?.signal?.throwIfAborted();
        return { kind: 'restart_required' as const, reason: 'launch_path_unsupported' as const };
      },
    } : {}),
    get conversationRollback() {
      return conversationRollback;
    },
    ...(managedSessionHooks ? { managedSessionHooks } : {}),
    ...(nativeChildActivity?.stop || nativeChildStop ? {
      async controlNativeSubagent(
        input: Parameters<NonNullable<AgentSessionRuntime['controlNativeSubagent']>>[0],
        options?: Parameters<NonNullable<AgentSessionRuntime['controlNativeSubagent']>>[1],
      ) {
        options?.signal?.throwIfAborted();
        if (input.command.kind !== 'stop' || !canStopNativeChild()) {
          return { status: 'unsupported' as const };
        }
        if (disposed || runtimeEnded || dependencies.signal.aborted || !dependencies.isCurrent() || !providerSessionId) {
          return { status: 'unavailable' as const };
        }
        for (const [childId, launch] of subagentLaunches) {
          if (launch.stopToolId !== input.toolId || !backend.isRunningNativeChild(childId)) continue;
          launch.approval?.stop.abort();
          try {
            if (nativeChildStop) {
              return await nativeChildStop.request({
                sessionId: providerSessionId,
                launchToolCallId: childId,
                requestExtension: extensionSession.requestExtension,
                ...(options?.signal ? { signal: options.signal } : {}),
              });
            }
            const stop = nativeChildActivity?.stop;
            if (!stop) return { status: 'unsupported' as const };
            await backend.requestExtension(stop.method, {
              [stop.sessionIdKey]: providerSessionId,
              [stop.childIdKey]: childId,
            }, options);
            return { status: 'requested' as const };
          } catch (error) {
            options?.signal?.throwIfAborted();
            const code = readAcpRequestErrorCode(error);
            return { status: code === -32601 ? 'unsupported' as const
              : code === null ? 'unavailable' as const : 'rejected' as const };
          }
        }
        return { status: 'not_running' as const };
      },
    } : {}),
    get runtimeCapabilities() {
      const capabilities = backend.getNegotiatedSessionCapabilities();
      const historyForkSupported = prepareHistoryFork();
      return {
        localControl: null,
        rollbackModes: conversationRollback?.supportedModes ?? [],
        backend: { session: { media: { acceptsImageInput: { supported: acceptsImageInput() } } } },
        ...(options.providerTurnSource ? { providerContinuations: { supported: true as const } } : {}),
        sessionCapabilities: {
          sessionListing: capabilities.listSessions ? 'supported' : 'unsupported',
          sessionFork: {
            conversation: (historyFork || forkCommand ? historyForkSupported : capabilities.forkSession)
              ? 'supported'
              : 'unsupported',
            fromMessage: prepareHistoryFork(true) ? 'supported' : 'unsupported',
            protocol: 'acp',
          },
          sessionRollback: {
            conversation: conversationRollback?.supportedModes.some(mode => mode !== 'workspace_only')
              ? 'supported' : 'unsupported',
          },
        },
      } as const;
    },
    getProviderSessionId(): string | null {
      return providerSessionId;
    },
    async listSessions(params = {}) {
      return await backend.listSessions(params);
    },
    async closeSession(sessionId: string): Promise<void> {
      await backend.closeSession(sessionId);
    },
    async deleteSession(sessionId: string): Promise<void> {
      await backend.deleteSession(sessionId);
    },
    drainPendingPublications,
    async requestExtension(
      method: string,
      params: JsonValue,
      extensionOptions?: Readonly<{ signal?: AbortSignal; timeoutMs?: number }>,
    ): Promise<JsonValue> {
      assertExtensionMethod(method);
      const parsedParams = AgentRuntimeJsonValueV1Schema.parse(params);
      const response = await backend.requestExtension(method, parsedParams, extensionOptions);
      return AgentRuntimeJsonValueV1Schema.parse(response);
    },
    async send(
      sendRequest: AgentSessionSendRequest,
      sendOptions?: AgentExecutionRunConversationSendOptionsV1,
    ): Promise<AgentSessionSendResult> {
      const readUnavailableDelivery = () => {
        if (backend.isDrainingExitedHolder() || publishPendingUnknownInput || disposed || runtimeEnded || dependencies.signal.aborted
          || !dependencies.isCurrent() || sendOptions?.signal?.aborted) {
          return {
            status: 'unavailable' as const,
            diagnostic: publicationFailureDiagnostic ?? diagnostic('acp_runtime_unavailable'),
            retryable: false,
          };
        }
        return null;
      };
      const unavailable = readUnavailableDelivery();
      if (unavailable) return unavailable;
      const permissionIntent = sendOptions?.permissionIntent;
      const admittedPermissionIntent = permissionIntent === undefined ? undefined
        : readWorkspacePermissionIntent(currentConfiguration, permissionIntent) ?? permissionIntent;
      if (admittedPermissionIntent !== undefined) {
        const apply = async (): Promise<AgentSessionConfigurationResult> => {
          const currentPermissionIntent = readWorkspacePermissionIntent(currentConfiguration) ?? 'default';
          const launchPermissionIntent = readWorkspacePermissionIntent(request.configuration) ?? 'default';
          // Keep the native launch mode when the admitted policy and selected mode have not changed.
          if (admittedPermissionIntent === launchPermissionIntent && admittedPermissionIntent === currentPermissionIntent
            && (currentConfiguration?.mode.value ?? null) === (request.configuration?.mode.value ?? null)) {
            return { status: 'applied', changed: [] };
          }
          const modes = backend.getSessionModeState();
          const mappedMode = resolvePermissionMode(readPermissionModeSelection(admittedPermissionIntent, currentConfiguration), modes);
          const nextMode = admittedPermissionIntent === 'default' && mappedMode === null
            ? resolveDefaultOpeningMode(modes) : mappedMode;
          if (typeof nextMode !== 'string' || nextMode.trim().length === 0) {
            return { status: 'unsupported', diagnostic: diagnostic('execution_run_permission_intent_unsupported',
              'ACP cannot apply the admitted input permission policy.') };
          }
          const previous = currentConfiguration ?? {
            mode: { value: null, updatedAtMs: 0 }, model: { value: null, updatedAtMs: 0 },
            permissionIntent: { value: null, updatedAtMs: 0 }, options: {},
          };
          const updatedAtMs = Math.max(Date.now(), previous.mode.updatedAtMs + 1,
            previous.permissionIntent.updatedAtMs + 1);
          const update = { ...previous, ...(!permissionSessionModeIds ? { mode: { value: null, updatedAtMs } } : {}),
            permissionIntent: { value: admittedPermissionIntent, updatedAtMs },
          };
          const result = await applyConfigurationControls(update, previous, { signal: sendOptions?.signal, admittedInputMode: nextMode });
          if (result.status === 'applied') currentConfiguration = mergeConfigurationSnapshot(previous, update);
          return result;
        };
        const pending = configurationUpdateTail.then(apply);
        configurationUpdateTail = pending.then(() => undefined, () => undefined);
        const result = await pending;
        if (result.status !== 'applied') {
          return { status: result.status === 'unsupported' ? 'unsupported' : 'rejected', retryable: false,
            diagnostic: ('diagnostic' in result ? result.diagnostic : undefined)
              ?? diagnostic('execution_run_permission_intent_rejected') };
        }
      }
      if (sendRequest.delivery.kind === 'steer') {
        const turn = activeTurn;
        if (!turn || turn.turnId !== sendRequest.delivery.turnId || !providerSessionId) {
          return {
            status: 'rejected' as const,
            diagnostic: diagnostic(STEER_REQUIRES_OWN_TURN),
            retryable: true,
          };
        }
        const steerProviderSessionId = providerSessionId;
        if (!inFlightSteerSupported) {
          return { status: 'unsupported' as const, diagnostic: diagnostic('acp_steer_unsupported'), retryable: false };
        }
        const requiresOwnTurn = {
          status: 'rejected' as const,
          diagnostic: diagnostic(STEER_REQUIRES_OWN_TURN),
          retryable: true,
        };
        const readSteerRefusal = () => {
          const unavailable = readUnavailableDelivery();
          if (unavailable) return unavailable;
          // A stopped turn or one unwinding from a denial cannot accept more input.
          if (activeTurn !== turn || turn.cancelCause !== null || providerSessionId !== steerProviderSessionId
            || (providerSteer && backend.getLastTurnOutcome() !== null)
            || !backend.isInFlightSteerWindowOpen(Boolean(providerSteer))) return requiresOwnTurn;
          return null;
        };
        const prompt = await preparePrompt(sendRequest.input, sendOptions?.signal);
        if ('refusal' in prompt) return prompt.refusal;
        const promptContent = prompt.content;
        const refusal = readSteerRefusal();
        if (refusal) return refusal;
        if (providerSteer) {
          let extensionParams: JsonValue;
          try {
            extensionParams = prepareAcpSteer(providerSteer, {
              providerSessionId: steerProviderSessionId,
              inputIds: sendRequest.inputIds,
              input: sendRequest.input,
              content: promptContent.map((block) => AgentRuntimeJsonValueV1Schema.parse(block)),
            });
          } catch (error) {
            return { status: 'rejected' as const, diagnostic: diagnostic('acp_steer_input_invalid', undefined, error), retryable: false };
          }
          if (extensionParams === null) return requiresOwnTurn;
          const observed = observeAcpSteerReceipt(providerSteer, extensionParams);
          const rejectSteerAuthority = trackSteerAuthority(turn, sendRequest);
          // Give each vendor dialect its own evidence while retaining one public terminal barrier.
          const publication = Promise.resolve().then(async () => {
            const refusal = readSteerRefusal();
            if (refusal) {
              rejectSteerAuthority();
              observed?.finish();
              return refusal;
            }
            try {
              const signal = sendOptions?.signal
                ? AbortSignal.any([dependencies.signal, sendOptions.signal])
                : dependencies.signal;
              const disposition = await deliverAcpSteer(backend, providerSteer, extensionParams, signal, observed);
              if (disposition === 'rejected') {
                rejectSteerAuthority();
                // The caller can still return this input to its queue. Publishing a rejection
                // event would also settle that input, before the caller can offer it a turn.
                return requiresOwnTurn;
              }
              publishAgentSessionInputCustody(sendRequest, { kind: 'accepted' }, publish);
            } catch (error) {
              publishAgentSessionInputCustody(sendRequest, {
                kind: 'unknown',
                diagnostic: diagnostic('acp_steer_custody_unknown',
                  error instanceof Error ? error.message : undefined, error),
              }, publish);
            }
            return { status: 'admitted' as const };
          });
          return await trackSteerReceipt(turn, { publication, finish: () => observed?.finish(), observe: observed?.observe });
        }
        const rejectSteerAuthority = trackSteerAuthority(turn, sendRequest);
        const submission = backend.sendSteerPrompt(steerProviderSessionId, promptContent);
        const turnClosed = Promise.withResolvers<AcpPromptSubmissionSettledResult>();
        const publication = submission.then(async (result) => {
          const outcome = result.kind === 'submitted_to_transport'
            ? await Promise.race([result.settlement, turnClosed.promise])
            : result;
          if (outcome.kind === 'rejected_before_effect') {
            rejectSteerAuthority();
            publishAgentSessionInputCustody(sendRequest, {
              kind: 'rejected', retryable: true,
              diagnostic: diagnostic(STEER_REQUIRES_OWN_TURN, outcome.error.message, outcome.error),
            }, publish);
          } else if (outcome.kind === 'effect_may_have_occurred') {
            publishAgentSessionInputCustody(sendRequest, {
              kind: 'unknown',
              diagnostic: diagnostic('acp_steer_custody_unknown', outcome.error.message, outcome.error),
            }, publish);
          } else {
            publishAgentSessionInputCustody(sendRequest, { kind: 'accepted' }, publish);
          }
        }, (error: unknown) => {
          publishAgentSessionInputCustody(sendRequest, {
            kind: 'unknown',
            diagnostic: diagnostic('acp_steer_custody_unknown', error instanceof Error ? error.message : undefined, error),
          }, publish);
        });
        void trackSteerReceipt(turn, {
          publication,
          finish: () => turnClosed.resolve({
            kind: 'effect_may_have_occurred', error: new Error('ACP turn ended without confirming steer delivery'),
          }),
        }).catch((error: unknown) => logger.warnLocalFile('[ACP] Failed to publish steer delivery outcome', error));
        await submission.catch(() => undefined);
        return { status: 'admitted' as const };
      }
      if (activeTurn) {
        return {
          status: 'rejected' as const,
          diagnostic: diagnostic('acp_turn_already_active'),
          retryable: true,
        };
      }
      const prompt = await preparePrompt(sendRequest.input, sendOptions?.signal);
      if ('refusal' in prompt) return prompt.refusal;
      const promptContent = prompt.content;
      if (permissionSessionModeIds && providerSessionId) {
        const syncSessionId = providerSessionId;
        const synchronizeMode = configurationUpdateTail.then(async () => {
          sendOptions?.signal?.throwIfAborted();
          assertComposerCurrent(dependencies);
          if (currentConfiguration) await synchronizeDelegatedMode(syncSessionId, currentConfiguration, true);
        });
        configurationUpdateTail = synchronizeMode.then(() => undefined, () => undefined);
        try {
          await synchronizeMode;
        } catch (error) {
          return {
            status: 'rejected' as const, retryable: false,
            diagnostic: diagnostic('acp_prompt_permission_mode_rejected',
              error instanceof Error ? error.message : undefined, error),
          };
        }
      }
      const unavailableBeforeDispatch = readUnavailableDelivery();
      if (unavailableBeforeDispatch) return unavailableBeforeDispatch;
      // Prompt preparation can yield while the native source admits a continuation.
      if (activeTurn) {
        return { status: 'rejected' as const, diagnostic: diagnostic('acp_turn_already_active'), retryable: true };
      }
      const turn: ActiveTurn = {
        turnId: sendRequest.delivery.turnId,
        inputIds: sendRequest.inputIds,
        delivery: sendRequest.delivery.kind,
        ...(sendRequest.causalPermissionAuthority
          ? { causalPermissionAuthority: sendRequest.causalPermissionAuthority }
          : {}),
        // Another Session's Agent, a Team member or a Workflow keeps the ceiling it was admitted under, and so does an
        // Execution Run: the parent Session's mode never flows into it.
        ...(sendRequest.verifiedPresentOwner !== true || executionRunRequest || dependencies.attachedRunPermissionMode !== undefined
          ? {} : { followsSessionPolicy: true as const }),
        cancelCause: null,
        submissionSettled: false,
        assistantSegment: { text: '' },
        assistantTurnText: '',
        settledToolCallIds: new Set(),
        failureContinuations: 0,
        providerCheckpoint: null,
        providerCheckpointAmbiguous: false,
      };
      let settleSubmission!: () => void;
      turn.submissionSettlement = new Promise<void>((resolve) => { settleSubmission = resolve; });
      activeTurn = turn;
      bufferedMessages?.dispose();
      bufferedMessages = createPublicAcpPreAcknowledgementBuffer<ProjectedBackendMessage>();
      bufferedMessageFailure = null;
      let submissionResult: AcpPromptSubmissionResult;
      try {
        submissionResult = await backend.sendPrompt(providerSessionId!, promptContent, {
          metadata: { promptId: turn.turnId },
        });
      } catch (error) {
        settleSubmission();
        if (activeTurn === turn) activeTurn = null;
        const admissionFailure = readBufferedMessageFailure();
        bufferedMessages?.dispose();
        bufferedMessages = null;
        bufferedMessageFailure = null;
        publishAgentSessionInputCustody(sendRequest, {
          kind: 'unknown',
          diagnostic: diagnostic(
            admissionFailure ? 'acp_pre_admission_buffer_failed' : 'acp_input_custody_unknown',
            admissionFailure
              ? `ACP pre-admission buffer rejected a provider message (${admissionFailure.status}${admissionFailure.status === 'overflow' ? `:${admissionFailure.reason}` : ''})`
              : error instanceof Error ? error.message : 'ACP prompt admission failed',
            error,
          ),
        }, publish);
        if (pendingTransportTermination) {
          const termination = pendingTransportTermination;
          pendingTransportTermination = null;
          observeTransportTermination(termination);
        }
        return { status: 'admitted' as const };
      }
      const finalizeSubmission = async (
        settledResult: AcpPromptSubmissionSettledResult,
      ): Promise<void> => {
      const admissionFailure = readBufferedMessageFailure();
      if (admissionFailure !== null) {
        if (activeTurn === turn) activeTurn = null;
        bufferedMessages?.dispose();
        bufferedMessages = null;
        bufferedMessageFailure = null;
        publishAgentSessionInputCustody(sendRequest, {
          kind: 'unknown',
          diagnostic: diagnostic(
            'acp_pre_admission_buffer_failed',
            `ACP pre-admission buffer rejected a provider message (${admissionFailure.status}${admissionFailure.status === 'overflow' ? `:${admissionFailure.reason}` : ''})`,
          ),
        }, publish);
        if (pendingTransportTermination) {
          const termination = pendingTransportTermination;
          pendingTransportTermination = null;
          observeTransportTermination(termination);
        }
        return;
      }
      if (activeTurn !== turn || disposed || runtimeEnded) return;
      if (settledResult.kind === 'rejected_before_effect') {
        activeTurn = null;
        bufferedMessages?.dispose();
        bufferedMessages = null;
        bufferedMessageFailure = null;
        const cancellation = settledResult.interruptedWhileWaiting ? turn.cancelCause : null;
        const stoppedWhileWaiting = cancellation === 'user';
        const terminatedWhileWaiting = settledResult.interruptedWhileWaiting ? pendingTransportTermination : null;
        const projected = isRecord(settledResult.error) ? settledResult.error.diagnostic : undefined;
        const refusal = stoppedWhileWaiting ? diagnostic(INPUT_STOPPED_BEFORE_READ)
          : cancellation !== null ? diagnostic('host_retired_before_dispatch')
          : terminatedWhileWaiting ? diagnostic(
            terminatedWhileWaiting.kind === 'processExit' ? 'acp_process_exited' : 'acp_connection_lost',
            transportTerminationMessage(terminatedWhileWaiting),
          ) : diagnostic(
            'acp_input_rejected_before_effect',
            settledResult.error.message,
            isRecord(projected) && projected.code === STEER_REQUIRES_OWN_TURN ? undefined : settledResult.error,
          );
        const details = refusal.details;
        const usageLimit = isRecord(details) && isRecord(details.usageLimit) ? details.usageLimit : null;
        publishAgentSessionInputCustody(sendRequest, {
          kind: 'rejected',
          diagnostic: refusal,
          retryable: !stoppedWhileWaiting && (usageLimit?.limitCategory !== 'usage_limit' || usageLimit.quotaScope !== 'account'),
        }, publish);
        if (pendingTransportTermination) {
          const termination = pendingTransportTermination;
          pendingTransportTermination = null;
          observeTransportTermination(termination);
        }
        return;
      }

      if (settledResult.kind === 'effect_may_have_occurred') {
        const termination = pendingTransportTermination;
        pendingTransportTermination = null;
        const closedTransport = termination?.kind === 'processExit' ? undefined : backend.finishClosedPromptTransport();
        const publishUnknown = (exit: ProcessExit | null) => {
          const code = 'acp_input_custody_unknown';
          const issue = diagnostic(code, exit ? processExitMessage(exit) : settledResult.error.message,
            exit ? undefined : settledResult.error);
          publishAgentSessionInputCustody(sendRequest, {
            kind: 'unknown',
            diagnostic: exit ? {
              ...issue,
              details: { source: 'agent_process_exit', failureCause: {
                code: 'acp_process_exited', phase: 'turn', failureReason: 'unknown',
                ...(exit.code === null ? {} : { providerErrorCode: exit.code }),
              } },
            } : issue,
          }, publish);
        };
        // Unknown input custody alone supplies no provider-turn evidence.
        activeTurn = null;
        bufferedMessages?.dispose();
        bufferedMessages = null;
        bufferedMessageFailure = null;
        if (closedTransport) {
          publishPendingUnknownInput = ended => {
            publishPendingUnknownInput = undefined;
            publishUnknown(ended?.kind === 'processExit' ? ended.exit : closedTransport.readExit());
          };
          void closedTransport.settled.then(() => {
            if (!publishPendingUnknownInput) return;
            const exit = closedTransport.readExit();
            observeTransportTermination(exit ? { kind: 'processExit', exit }
              : termination ?? { kind: 'connectionLost', detail: settledResult.error.message });
          });
        } else {
          publishUnknown(termination?.kind === 'processExit' ? termination.exit : null);
          if (termination) observeTransportTermination(termination);
        }
        return;
      } else {
        // Exact prompt-correlated provider effect proves consumption even when
        // session/prompt has not answered. Retire Pending through the existing
        // acceptance path before projecting output or a terminal turn failure.
        publishAgentSessionInputCustody(sendRequest, { kind: 'accepted' }, publish);
      }
      turn.submissionSettled = true;
      publish({
        kind: 'turn-start',
        turnId: turn.turnId,
        startedBy: 'host',
        ...(sendRequest.delivery.kind === 'followUp'
          ? { causedByTurnId: sendRequest.delivery.afterTurnId }
          : {}),
      });
      const admittedMessages = bufferedMessages?.drain() ?? [];
      bufferedMessages?.dispose();
      bufferedMessages = null;
      for (const message of admittedMessages) {
        backendMessageProjectionTail = backendMessageProjectionTail.then(
          () => projectBackendMessage(message, turn),
        );
      }
      observeTurnCompletion(turn);
      };
      if (submissionResult.kind === 'submitted_to_transport') {
        void submissionResult.settlement.then(finalizeSubmission).finally(settleSubmission);
      } else {
        try { await finalizeSubmission(submissionResult); } finally { settleSubmission(); }
      }
      return { status: 'admitted' as const };
    },
    async cancel(cancelRequest: Parameters<NonNullable<AgentSessionRuntime['cancel']>>[0]): Promise<AgentSessionCancelResult> {
      if (disposed || runtimeEnded || dependencies.signal.aborted || !dependencies.isCurrent()) {
        return {
          status: 'unavailable' as const,
          diagnostic: publicationFailureDiagnostic ?? diagnostic('acp_runtime_unavailable'),
        };
      }
      const turn = activeTurn;
      if (!turn || turn.turnId !== cancelRequest.turnId) {
        return { status: 'notRunning' as const };
      }
      turn.cancelCause = cancelRequest.reason;
      withdrawChildApprovals(turn.turnId);
      if (!providerSessionId) {
        return {
          status: 'unavailable' as const,
          diagnostic: diagnostic('acp_provider_session_unavailable'),
        };
      }
      const cancelledMode = currentConfiguration?.mode;
      const nativeMode = backend.getSessionModeState()?.currentModeId;
      await backend.cancel(providerSessionId);
      if (permissionSessionModeIds && cancelledMode?.value && cancelledMode.value === nativeMode
        && currentConfiguration?.mode === cancelledMode
        && backend.getSessionModeState()?.currentModeId === workflowDefaultMode) {
        completeWorkflowMode(cancelledMode.value);
      }
      return { status: 'requested' as const, turnId: cancelRequest.turnId };
    },
    async updateConfiguration(
      configurationRequest: AgentSessionConfigurationUpdate,
      updateOptions?: Readonly<{ signal?: AbortSignal }>,
    ): Promise<AgentSessionConfigurationResult> {
      // Taken before waiting for earlier updates or the Agent, so a choice made meanwhile is newer.
      const saveMode = executionRunRequest ? undefined : dependencies.modes.prepareObservation?.();
      const applyUpdate = async (): Promise<AgentSessionConfigurationResult> => {
        if (backend.isDrainingExitedHolder() || disposed || runtimeEnded || dependencies.signal.aborted || !dependencies.isCurrent()) {
          return {
            status: 'unavailable',
            diagnostic: publicationFailureDiagnostic ?? diagnostic('acp_runtime_unavailable'),
          };
        }
        if (updateOptions?.signal?.aborted) {
          return {
            status: 'unavailable',
            diagnostic: diagnostic('acp_configuration_update_aborted'),
          };
        }
        const parsed = AgentSessionConfigurationUpdateV1Schema.safeParse(configurationRequest);
        if (!parsed.success) {
          return {
            status: 'rejected',
            diagnostic: diagnostic('acp_configuration_update_invalid'),
          };
        }
        const update = leaveDefaultModelToAgent(parsed.data);
        if (update.mcpToolPolicy !== undefined) {
          return { status: 'rejected', diagnostic: diagnostic('acp_mcp_tool_policy_update_unsupported') };
        }
        if (update.providerBinding !== undefined) {
          return { status: 'rejected', diagnostic: diagnostic('acp_provider_binding_update_unsupported') };
        }
        if (update.workspaceWrites === 'deny') {
          return { status: 'rejected', diagnostic: diagnostic('role_policy_unenforceable') };
        }
        const result = await applyConfigurationControls(
          update,
          currentConfiguration,
          { signal: updateOptions?.signal, saveMode },
        );
        if (result.status !== 'applied') return result;
        currentConfiguration = mergeConfigurationSnapshot(currentConfiguration, update);
        return result;
      };
      const result = configurationUpdateTail.then(applyUpdate);
      configurationUpdateTail = result.then(
        () => undefined,
        () => undefined,
      );
      return await result;
    },
    watch(listener: Parameters<AgentSessionRuntime['watch']>[0]) {
      if (executionRunRequest) {
        const openingEvents = openingConversationEvents;
        openingConversationEvents = null;
        conversationListeners.add(listener as Parameters<AgentExecutionRunConversationRuntimeV1['watch']>[0]);
        for (const event of openingEvents ?? []) listener(event as AgentSessionRuntimeEvent);
        return Object.freeze({
          dispose() {
            conversationListeners.delete(listener as Parameters<AgentExecutionRunConversationRuntimeV1['watch']>[0]);
          },
        });
      }
      return sessionStream!.watch(listener);
    },
    dispose() {
      disposePromise ??= (async () => {
        if (settleJournalLaunches('interrupted')) await publishTail;
        const hadPendingUnknownInput = publishPendingUnknownInput !== undefined;
        publishPendingUnknownInput?.();
        disposed = true;
        withdrawChildApprovals();
        accountUsageLifetime?.abort();
        emittedToolCalls.clear();
        // Lifecycle listeners are downstream observers. Closing admission is
        // synchronous, but joining the listener drain here can deadlock when a
        // listener is itself waiting for this session retirement to complete.
        if (sessionStream && !hadPendingUnknownInput) void sessionStream.dispose();
        conversationListeners.clear();
        openingConversationEvents = null;
        activeTurn = null;
        bufferedMessages?.dispose();
        bufferedMessages = null;
        bufferedMessageFailure = null;
        pendingTransportTermination = null;
        try {
          await catalogs.dispose();
          dependencies.signal.removeEventListener('abort', disposeOnAbort);
          try {
            await Promise.all([...replayBackends].map(async (replayBackend) => await replayBackend.dispose({ preserveProviderSession: true })));
            await Promise.all(sidechainImports);
            await backend.dispose();
          } finally {
            await releaseLaunch();
          }
        } finally {
          // Give the queued custody publication the native cleanup window without joining a listener.
          if (sessionStream && hadPendingUnknownInput) void sessionStream.dispose();
        }
        await publicationFailureDisposePromise;
        await backendMessageProjectionTail;
        await generatedMediaPublishTail;
      })();
      return disposePromise;
    },
  });

  try {
    dependencies.signal.addEventListener('abort', disposeOnAbort, { once: true });
    assertComposerCurrent(dependencies);
    let replay: ReadonlyArray<unknown> | null = null;
    const openFork = async (): Promise<Readonly<{ sessionId: string }>> => {
      if (request.kind !== 'fork') {
        throw new Error('ACP fork opener requires a fork request');
      }
      if ('runId' in request) {
        throw new Error('ACP execution-run V1 cannot fork from a source Run id');
      }
      const fork = historyFork;
      if (!fork && !forkCommand) {
        if (request.source.target) {
          throw new Error('This ACP Agent cannot fork from an exact turn');
        }
        return await backend.forkSession({
          sessionId: request.source.providerSessionId,
          cwd: request.cwd,
        });
      }
      if (forkCommand || fork?.kind || fork?.supportsNegotiatedTarget || fork?.minimumTargetAgentVersion || fork?.resumeSource) {
        await backend.initializeForSessionOperation();
        assertComposerCurrent(dependencies);
      }
      const preparedFork = prepareHistoryFork(request.source.target);
      if (!preparedFork) {
        throw new PluginError({
          code: 'agent_session_fork_unavailable',
          message: 'The ACP peer did not negotiate support for the requested native fork.',
          retryable: false,
          effectAttempted: false,
        });
      }
      if (preparedFork !== true && preparedFork.operation) {
        const childSessionId = await preparedFork.operation.requestSelected({
          sourceProviderSessionId: request.source.providerSessionId,
          sourceCwd: request.source.cwd,
          newCwd: request.cwd,
          providerCheckpoint: preparedFork.target.providerCheckpoint,
          environment: preparedFork.environment,
          signal: dependencies.signal,
          nativeLaunch: dependencies.nativeLaunch,
        });
        assertComposerCurrent(dependencies);
        return await backend.loadExtensionForkSession({
          sourceSessionId: request.source.providerSessionId,
          childSessionId,
          forkResponse: null,
          childSessionMethod: 'load',
        });
      }
      if (fork?.kind === 'selectedOperation') {
        return await backend.forkSession({ sessionId: request.source.providerSessionId, cwd: request.cwd });
      }
      const readRejection = fork?.readRejection;
      const projectRefusal = (error: RequestError) => {
        const refusal = readRejection?.({ code: error.code, data: error.data });
        if (!refusal) return null;
        return new PluginError({
          code: 'agent_session_fork_unavailable',
          message: refusal === 'source_unavailable'
            ? 'The native source session is unavailable.'
            : 'The selected native turn is unavailable.',
          retryable: false,
          effectAttempted: false,
        });
      };
      if (fork?.kind === 'standardMetadata') {
        const target = request.source.target;
        const metadata = target ? fork.buildTargetMetadata(target.providerCheckpoint) : undefined;
        if (metadata === null) {
          throw new PluginError({
            code: 'agent_session_fork_unavailable',
            message: 'The selected turn has no usable provider checkpoint.',
            retryable: false,
            effectAttempted: false,
          });
        }
        return await backend.forkSession({
          sessionId: request.source.providerSessionId,
          cwd: request.cwd,
          metadata,
          ...(readRejection ? { projectRefusal } : {}),
        });
      }
      const forkInput = {
        sourceProviderSessionId: request.source.providerSessionId,
        sourceCwd: request.source.cwd,
        newCwd: request.cwd,
        ...(request.source.target
          ? { providerCheckpoint: request.source.target.providerCheckpoint ?? null }
          : {}),
      };
      let response: JsonValue;
      let forkedProviderSessionId: string | null;
      if (forkCommand && dependencies.exec && transport.kind === 'stdio' && resolvedLaunch.kind === 'stdio') {
        let selectedTarget: Parameters<typeof requestAcpProcessFork>[0]['selectedTarget'];
        if (preparedFork !== true) {
          const selected = await preparedFork.commandTarget.prepare({
            sourceProviderSessionId: forkInput.sourceProviderSessionId,
            providerCheckpoint: preparedFork.target.providerCheckpoint,
            environment: preparedFork.environment,
            signal: dependencies.signal,
          });
          assertComposerCurrent(dependencies);
          if (!selected) {
            throw new PluginError({
              code: 'agent_session_fork_unavailable',
              message: 'The selected turn has no usable provider checkpoint.',
              retryable: false,
              effectAttempted: false,
            });
          }
          selectedTarget = selected;
        }
        response = await requestAcpProcessFork({
          command: forkCommand,
          sourceProviderSessionId: forkInput.sourceProviderSessionId,
          selectedTarget,
          exec: dependencies.exec,
          launch: {
            executable: transport.executable,
            cwd: request.cwd,
            env: preparedFork === true ? resolvedLaunch.env : { ...resolvedLaunch.env, ...preparedFork.environment },
          },
          options: { signal: dependencies.signal, nativeLaunch: dependencies.nativeLaunch },
        });
        assertComposerCurrent(dependencies);
        forkedProviderSessionId = forkCommand.readProviderSessionId(response, forkInput.sourceProviderSessionId);
      } else if (fork) {
        const params = AgentRuntimeJsonValueV1Schema.parse(
          awaitableAdapter.buildForkParams
            ? await awaitableAdapter.buildForkParams(forkInput)
            : fork.buildParams(forkInput),
        );
        if (fork.resumeSource) {
          await backend.resumeExtensionForkSource({ sessionId: request.source.providerSessionId, cwd: request.source.cwd });
          assertComposerCurrent(dependencies);
        }
        try {
          response = AgentRuntimeJsonValueV1Schema.parse(
            await requestAcpHistoryExtension({
              methods: fork.methods,
              params,
              options: { signal: dependencies.signal },
              assertCurrent: () => assertComposerCurrent(dependencies),
              requestExtension: (method, extensionParams, extensionOptions) => (
                backend.requestExtension(method, extensionParams, extensionOptions)
              ),
            }),
          );
        } catch (error) {
          throw (error instanceof RequestError ? projectRefusal(error) : null) ?? error;
        }
        forkedProviderSessionId = awaitableAdapter.readForkProviderSessionId
          ? await awaitableAdapter.readForkProviderSessionId(response)
          : fork.readProviderSessionId(response);
      } else {
        throw new Error('The native fork command requires an admitted stdio launch');
      }
      return await backend.loadExtensionForkSession({
        sourceSessionId: request.source.providerSessionId,
        childSessionId: forkedProviderSessionId,
        forkResponse: response,
        childSessionMethod: forkCommand?.childSessionMethod,
      });
    };
    const opened = request.kind === 'create'
      ? await backend.startSession()
      : request.kind === 'resume'
        ? dependencies.resumeHistorySession
          ? await backend.loadSessionWithReplayCapture(
              'runId' in request ? request.checkpointId : request.providerSessionId,
            ).then((loaded) => {
              replay = loaded.replay;
              return loaded;
            })
          : await backend.loadSession(
              'runId' in request ? request.checkpointId : request.providerSessionId,
            )
        : await openFork();
    assertComposerCurrent(dependencies);
    providerSessionId = opened.sessionId;
    const observedLaunchModel = await readOpenedLaunchModel?.(providerSessionId);
    assertComposerCurrent(dependencies);
    if (observedLaunchModel) backend.observeOpenedModel(observedLaunchModel);
    const rewind = history?.rewind;
    const minimumVersion = rewind?.minimumAgentVersion;
    const compatibleRewind = !minimumVersion || semver.satisfies(backend.getNegotiatedAgentVersion() ?? '', `>=${minimumVersion}`);
    const providerRollback = rewind
      ? compatibleRewind ? createAcpRewindControl(rewind, extensionSession) : undefined
      : history?.createConversationRollback?.(extensionSession);
    conversationRollback = resolveAgentSessionRollbackControl(providerRollback, true);
    inFlightSteerSupported = providerSteer
      ? providerSteer.isSupported?.(backend.getAgentCapabilities(), backend.getAgentInitializationMetadata()) ?? true
      : steering?.steerByPrompt === true;
    await commitPendingExtensionNotifications();
    assertComposerCurrent(dependencies);
    if (request.kind === 'resume' && dependencies.resumeHistorySession && replay) {
      try {
        await importAcpReplayHistoryV1({
          session: dependencies.resumeHistorySession,
          provider: dependencies.agentId,
          remoteSessionId: 'runId' in request
            ? request.checkpointId
            : request.providerSessionId,
          replay,
          permissionHandler,
        });
      } catch (error) {
        logger.debug(`[${dependencies.agentId}] Failed to import replay history (non-fatal)`, error);
      }
    }
    // An exited Agent has no live controls to update before its held events drain.
    openedModeId = backend.getReportedModeState()?.currentModeId ?? null;
    // A reopened conversation reports the mode of its last message, also when the person has left Plan since.
    if (openedModeId !== null && openedModeId === modeDescriptor?.planModeId) {
      const chosenMode = initialConfiguration?.mode;
      if (planModeEntry) {
        // The native open response cannot distinguish an accepted permission mapping from a new workflow entry.
        // A Plan that was never recorded counts as a permission's, also when that permission has changed since.
        // Classify before the catalog opens, including when a held prompt already owns the native mode.
        if (readAgentModeId(initialConfiguration) === null) permissionOnlyPlan = true;
      } else if (chosenMode && chosenMode.updatedAtMs > 0 && readAgentModeId(initialConfiguration) === null && !backend.isDrainingExitedHolder()
        && !resolvePermissionMode(permissionMapping?.[initialConfiguration?.permissionIntent.value ?? 'default'], backend.getSessionModeState())) {
        // The person left Plan while the conversation was closed, and the permission names no mode of its own.
        const planModeId = openedModeId;
        const returnModeId = await readReturnModeId(initialConfiguration);
        if (returnModeId === null || returnModeId === planModeId) recordKeptPlan(planModeId, saveModeOnOpening);
        else await backend.setSessionMode(opened.sessionId, returnModeId);
      }
    }
    const openedModelId = readOpenedModelOption()?.currentValue ?? backend.getSessionModelState()?.currentModelId;
    if (initialConfiguration) initialConfiguration = leaveDefaultModelToAgent(initialConfiguration);
    if (request.kind !== 'create' && !request.providerBinding && !initialConfiguration?.model.value
      && openedModelId && options.definition?.isProviderBindingModel?.(openedModelId) && !backend.isDrainingExitedHolder()) {
      const ownModelId = options.definition.readNewConversationModelId?.(backend.getAgentInitializationMetadata())
        ?? (await backend.readNewSessionStart()).modelId;
      if (!ownModelId) {
        const code = 'agent_own_model_unavailable';
        throw new PluginError({ code, retryable: false, effectAttempted: false,
          message: 'The Agent has no model it can use without a sign-in or a Provider.',
          details: { failureCause: { code, phase: 'client_start', failureReason: 'model_selection_required', retryable: false } } });
      }
      await backend.setSessionModel(opened.sessionId, ownModelId);
    }
    if (initialConfiguration && !backend.isDrainingExitedHolder()) {
      const result = await applyConfigurationControls(
        initialConfiguration,
        null,
        { initial: true, signal: dependencies.signal, saveMode: saveModeOnOpening },
      );
      if (result.status !== 'applied') {
        const failure = 'diagnostic' in result
          ? result.diagnostic
          : diagnostic('acp_initial_configuration_not_applied');
        const code = failure.code === 'acp_model_not_available'
          ? 'agent_startup_model_reconciliation_failed' : failure.code;
        throw Object.assign(new Error(failure.message ?? failure.code), { code, diagnostic: failure });
      }
      // An adopted Agent that takes its permission only at its start still runs in whatever the previous
      // runner gave it. The next message then reopens it in its own permission, once.
      currentConfiguration = mergeConfigurationSnapshot(null, backend.hasAdoptedAgent() && !permissionMapping
        ? { ...initialConfiguration, permissionIntent: { ...initialConfiguration.permissionIntent, value: null } }
        : initialConfiguration);
    }
    catalogs.open();
    await backendMessageProjectionTail;
    publish({ kind: 'provider-session-id', providerSessionId: opened.sessionId });
    // A respawned runner adopted an Agent still answering the previous runner's
    // prompt. Like every backend, it surfaces as a provider-started turn; the
    // host's turn invariant maps it onto the Session turn that runner admitted.
    if (request.kind === 'resume' && backend.hasResumedHeldPrompt() && !activeTurn) {
      const turn: ActiveTurn = { turnId: randomUUID(), delivery: 'newTurn', cancelCause: null,
        submissionSettled: true, assistantSegment: { text: '' }, assistantTurnText: '', settledToolCallIds: new Set(), failureContinuations: 0,
        providerCheckpoint: null, providerCheckpointAmbiguous: false };
      activeTurn = turn;
      publish({ kind: 'turn-start', turnId: turn.turnId, startedBy: 'provider' });
      observeTurnCompletion(turn);
    }
    // Only now may the Agent output held while no runner was attached flow: it
    // lands in the turn above instead of being dropped for want of a turn.
    if (request.kind === 'resume' && backend.hasResumedHeldPrompt()) backend.releaseResumedHeldOutput();
    refreshAccountUsageInBackground();
    return session;
  } catch (error) {
    dependencies.signal.removeEventListener('abort', disposeOnAbort);
    discardPendingExtensionNotifications();
    await cleanUpFailedStartup('session', () => session.dispose());
    if (sessionStream) await cleanUpFailedStartup('stream', () => sessionStream.dispose());
    if (error instanceof Error) {
      // Host publication consumes the strict diagnostic rather than this Error.
      // Keep the backend's typed startup cause through that boundary.
      const code = readAgentStartupFailureCode('code' in error ? error.code : undefined)
        ?? 'acp_session_start_failed';
      Object.assign(error, { diagnostic: diagnostic(code, error.message, error) });
    }
    throw error;
  }
  } catch (error) {
    await cleanUpFailedStartup('launch', releaseLaunch);
    throw error;
  }
}

export async function createPublicAcpSession(
  request: AgentSessionOpenRequest,
  options: AgentAcpRuntimeOptions,
  dependencies: PublicAcpComposerDependencies,
): Promise<PublicAcpSessionRuntime> {
  return await createPublicAcpSessionFromAwaitableAdapter(
    request,
    options,
    dependencies,
    Object.freeze({}),
  ) as PublicAcpSessionRuntime;
}

export async function createPublicAcpSessionFromAwaitableAdapter(
  request: AgentSessionOpenRequest,
  options: AgentAcpRuntimeOptions,
  dependencies: PublicAcpComposerDependencies,
  awaitableAdapter: PublicAcpAwaitableAdapter,
): Promise<PublicAcpSessionRuntime> {
  return await createPublicAcpConversationFromAwaitableAdapter(
    request,
    options,
    dependencies,
    awaitableAdapter,
  ) as PublicAcpSessionRuntime;
}

/** Opens the canonical ACP conversation without submitting or terminalizing a turn. */
export async function createPublicAcpExecutionRunConversation(
  request: AgentExecutionRunOpenRequest,
  options: AgentAcpRuntimeOptions,
  dependencies: PublicAcpComposerDependencies,
): Promise<AgentExecutionRunConversationRuntimeV1> {
  if (request.kind === 'fork') {
    throw new Error('ACP execution-run V1 cannot derive a provider checkpoint from a source Run id');
  }
  return await createPublicAcpConversationFromAwaitableAdapter(
    request, options, dependencies, Object.freeze({}),
  ) as PublicAcpConversationRuntime;
}
