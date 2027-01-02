import { randomUUID } from 'node:crypto';
import axios from 'axios';
import type { McpServerConfig } from '@/agent/core/AgentTypes';
import { createReplayedAcpToolIdentity } from '@happier-dev/agent-session-host/acpToolIdentity';
import { readStreamedTranscriptSourceMessageId } from '@happier-dev/agent-session-host/streamedTranscriptSourceMessageId';
import {
  getSessionCommittedTranscriptLocalIds,
  loadCommittedTranscriptLocalIdBaseline,
  readCommittedToolLaunch,
} from '@happier-dev/agent-session-host/committedTranscriptLocalIdBaseline';
import { projectNativePendingPresentWriter } from '@happier-dev/agent-session-host/runtimeTurnOperations';
import { ExternalActionExecutionAuthorizationV1Schema, accountSettingsParse, ingestPluginManifestV2, sealSavedSecretResourceStoredContentV1, type ExecutionRunListRequest, type ExecutionRunSendRequest, type SessionTurnMutationV1 } from '@happier-dev/protocol';
import {
  SessionConnectedServiceAuthApplyGenerationResponseV1Schema,
  type SessionConnectedServiceAuthApplyGenerationRequestV1,
} from '@happier-dev/protocol/sessions/work/state/sessionWorkStateRpc';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { NativeSubagentControlResultV1Schema } from '@happier-dev/protocol/sessions/subagents';
import { buildAgentRequestSemanticSummary } from '@happier-dev/protocol/activity/agentRequestSummary';
import { deriveSessionInputActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import type { StructuredQuestionAnswerDetailsV1, StructuredQuestionAnswersV1 } from '@happier-dev/protocol/tools/structuredQuestionAnswersV1';
import type { SessionInputCausalPermissionAuthorityV1 } from '@happier-dev/protocol/sessions/messages/sessionInputCausalPermissionAuthorityV1';
import { executionRunPermissionIntentV1 } from '@happier-dev/protocol/actions/executionRunActionPermissionMode';
import { findCurrentSessionModel } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import type { AcpConfigOptionOverridesV1 } from '@happier-dev/protocol/sessions/metadata/overrides';
import type { SessionInputAdmissionReceiptV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { normalizeRawMessage, type NormalizedMessage } from '@happier-dev/session-core/raw';
import { expect, vi } from 'vitest';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { createRequesterEncryptionResolver, requesterActionContext,
  type RequesterAccountActionTransportContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';

import { AgentStateRequestStore } from '@/agent/permissions/agentStateRequestStore';
import type { PermissionRespondRpcResult } from '@/agent/permissions/BasePermissionHandler';
import { ServerBoundPermissionRpcHandlerManager } from '@/agent/permissions/testkit/serverBoundPermissionRpcHandlerManager';
import { createProviderEnforcedPermissionHandler } from '@/agent/permissions/providerEnforced/createHandler';
import { readAgentCatalogSnapshot, readCurrentContributionRegistry } from '@/agent/catalog/snapshot';
import { getDaemonRuntimeContributionRegistry } from '@/plugins/projection/registry/builtIn/daemonRuntimeSnapshot';
import type { SessionPromptPlanResolver } from '@/agent/prompting/coding/sessionPromptPlan';
import { buildExecutionRunProfileCatalog } from '@/agent/executionRuns/profiles/intentRegistry';
import { resolveExecutionRunRoleV1 } from '@/agent/executionRuns/profiles/review/reviewRole';
import { resolveReviewScmScope } from '@/agent/reviews/scope/resolve';
import { createTestGitScmBackendRegistry } from '@/testkit/scm/gitScmBackendRegistry';
import type { ExecutionRunHostRuntimeMessageHandler } from '@/agent/runtime/bridges/executionRun/executionRunHostRuntime';
import { ExecutionRunHostBridge } from '@/agent/runtime/bridges/executionRun/ExecutionRunHostBridge';
import { readRetainedExecutionRunTranscript } from '@/daemon/executionRunRegistry';
import type { StoredCredentials } from '@/persistence';
import { createRpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { createSessionProviderInputConsumer } from '@/agent/runtime/session/input/sessionProviderInputConsumer';
import type { DrainPendingOptions, DrainPendingResult } from '@/agent/runtime/session/input/_types';
import { createSessionProviderInputConsumerSessionAdapter } from '@/agent/runtime/waitForNextPermissionModeMessage';
import { createSessionRunnerRestartAdmission, registerSessionProviderInputAdmissionRpc } from '@/agent/runtime/session/input/sessionProviderInputAdmissionRpc';
import { ApiSessionClient } from '@/api/session/sessionClient';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { projectExecutionRunGetResponse } from '@/agent/runtime/bridges/executionRun/publicState';
import { createExecutionRunRpcActionDeps, createExecutionRunRpcActionExecutor } from '@/rpc/handlers/executionRuns/dispatchExecutionRunRpcAction';
import { createEmptyBackendExecutionSurfaces, type EngineAdapterResolution, type ResolvedCliEngineRegistry } from '@/agent/runtime/registry/engineRegistryTypes';
import { projectEngineRuntimeContributionFromAgent } from '@/agent/runtime/registry/engineRegistry/contributions';
import { createExternalContributionFixtures, createLease, createNativeAgentRuntimeSessionPlanFixture,
  createSessionHostServiceOwners } from '@/agent/runtime/registry/engineRegistry/nativeAgentSession.composed.testkit';
import { resolveAccountConfiguredAcpLaunch } from '@/agent/runtime/registry/engineRegistry/accountConfiguredAcp';
import { resolveBackendRuntimeCore } from '@/agent/runtime/registry/engineRegistry/runtimeCore';
import { resolveBackendRuntimeOwner } from '@/agent/runtime/registry/engineRegistry/runtimeOwnerResolution';
import { createCurrentSessionTranscriptPort } from '@/api/session/createCurrentSessionTranscriptPort';
import { prepareAcpTranscriptDispatch, type TranscriptDispatchToolMaps } from '@/api/session/outbound/transcriptDispatch';
import { commitSessionMediaForTranscript } from '@/api/session/client/transcript/sessionMediaBridge';
import type { McpToolPolicyContext } from '@/mcp/runtime/resolveMcpToolIdentity';
import type { PluginServices } from '@happier-dev/plugin-sdk';
import type { AgentRuntime, AgentSessionRuntime, AgentSessionRuntimeEvent, AgentSessionSendRequest } from '@happier-dev/plugin-sdk/agents/runtime';
import type { AgentInvocationTurnAdmissionWitness } from '@/plugins/runtime/invocation/services/types';
import type { HostCurrentSessionUiServices } from '@/agent/runtime/state/currentSessionUiTypes';
import type { AgentState, Metadata, PermissionMode, UserMessage } from '@/api/types';
import { computeSessionConfigOptionControlsFromOverride, resolveSessionConfigOptionOverridesFromMetadata } from '@happier-dev/agents';
import { createSessionRuntimeModesPublisher } from '@/agent/runtime/controls/sessionRuntimeModesPublisher';
import { createSessionRuntimeModelsPublisher } from '@/agent/runtime/controls/sessionRuntimeModelsPublisher';
import { captureSessionLaunchControlMetadata, createSessionMetadata } from '@/agent/runtime/createSessionMetadata';
import { applySessionConfigOptionOverridesToMetadata } from '@happier-dev/agents/session/state/metadataWriters';
import type { HostSessionRuntimeHookRuntime } from '@/agent/runtime/session/loop/runHostSessionRuntime';
import { readReplaySeedV1FromMetadata } from '@/agent/runtime/replaySeed/replaySeedV1';
import { createSessionProviderInputOutcomeBinding, normalizeHostProviderInputOutcome, projectSessionProviderInputRuntimeIssue, type HostProviderInputOutcomeEvidence } from '@happier-dev/agent-session-host/providerInputOutcome';
import { createPermissionModeQueueState } from '@/agent/runtime/createPermissionModeQueueState';
import { normalizePermissionModeQueuedPromptLocalIds } from '@/agent/runtime/permissions/queuedPrompt';
import { resolveAgentNativeHomeLaunchEnvironment } from '@/agent/runtime/resolveAgentNativeHomeLaunchEnvironment';
import { cleanupBackendRunResources } from '@/agent/runtime/cleanupBackendRunResources';
import { registerRunnerTerminationHandlers } from '@/agent/runtime/lifecycle/runnerTerminationHandlers';
import { runSessionLoopLifecycle, type SessionLoopLifecycleParams } from '@/agent/runtime/session/loop/lifecycle';
import { AgentRuntimeDaemonServiceSessionOpenAttestationV1Schema } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import { projectAgentRuntimeDaemonSessionOpenAttestationRequestV1 } from '@/agent/runtime/session/process/agentRuntimeRunnerProtocol';
import type { RunnerTerminationEvent } from '@/agent/runtime/lifecycle/runnerTerminationOutcome';
import { registerKillSessionHandler } from '@/rpc/handlers/killSession';
import { CommittedUserMessageSeqTracker } from '@/api/session/committedUserMessageSeqTracker';
import { adaptAgentSessionRuntimeAuthControl } from '@/agent/runtime/session/loop/runtimeAuthControlAdapter';
import { registerSessionControlHandlers } from '@/rpc/handlers/sessionControls';
import { createLifecycleParams } from '@/agent/runtime/session/loop/lifecycle.testkit';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { snapshotActivatedPluginRuntimeAuthority } from '@/plugins/runtime/lifecycle/activation/runtimeAuthority';
import { resolveExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { installEmptyProjectAccountRowsHttpBoundary } from '@/testkit/http/projectAccountRows';
import { runPermissionModePromptLoop } from '@/agent/runtime/runPermissionModePromptLoop';
import { createSessionRecordFixture, createMutableApiSessionClientFixture, type MutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import { buildSessionAgentTransitionDividerPayload } from '@/session/agentTransition/sessionAgentTransitionCutoverPayload';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { createPluginInteractionsService } from '@/plugins/runtime/invocation/services/interactions';
import { projectAgentCliSessionCommandCatalogEntry, projectAgentConnectedAccountLaunchCatalogEntry } from '@/plugins/projection/registry/agentCatalogEntryHooks';
import { readAgentSessionCapabilities } from '@/plugins/projection/registry/agentContributionDefinition';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import type { ProviderBindingLaunchHandoffV1 } from '@/plugins/runtime/providerBindings/handoff';
import { buildPluginSessionBindingInput } from '@/plugins/runtime/runtimeCore/plugin/sessionLaunch';
import { createCliRuntimeSessionStateBridge } from '@/agent/runtime/state/bridge';
import { subscribeSessionRuntimePublicationToMetadata } from '@/agent/runtime/identity/metadata/subscription';
import { resolveSessionUserMessageRequestedAction } from '@/session/services/resolveSessionUserMessageRequestedAction';
import { readProviderSessionIdSessionState } from '@happier-dev/agents/session/state/bindings/providerSessionId';
import { resolvePendingPriorityInvocation } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import type { ExecutionRunSendDelivery } from '@/agent/executionRuns/controllers/types';
import { SESSION_PROVIDER_BINDING_METADATA_KEY_V1 } from '@happier-dev/protocol/providers/sessions/bindingMetadataV1';
import { configuration } from '@/configuration';
import type { SessionTeamCredentialBindingIntentV1 } from '@happier-dev/protocol/teams/credentials/sessionBindingIntentV1';
import { createModelIntentV2MetadataCasCandidate, readSessionMessageChoices } from '@happier-dev/agents/session/state/metadataWriters';
import type { SessionModelSelectionV2 } from '@happier-dev/protocol/providers/selection/v2';
import type { AgentSessionProviderBinding } from '@happier-dev/plugin-sdk/agents/runtime';
import { createSessionTurnLifecycle } from '@/agent/runtime/session/turn/lifecycle';
import { createRuntimeTranscriptProjector } from '@/agent/runtime/session/transcripts/projectRuntimeTranscriptEvent';
import { createKeyedStreamedTranscriptBridge } from '@/api/session/createKeyedStreamedTranscriptBridge';
import { ProviderEnforcedPermissionHandler } from '@/agent/permissions/providerEnforced/handler';
import { MessageBuffer } from '@/ui/ink/messageBuffer';
import { logger } from '@/ui/logger';
import { readSessionWorkspaceWritesV1 } from '@happier-dev/protocol/prompts/roles/resolveRoleSelectionV1';
import { createWorkspaceWritesPolicyPreparation } from '@/session/roles/workspaceWritesPolicyPreparation';
import type { createProtectedFirstInputHomeHarness } from '@/testkit/backends/protectedFirstInputHome.composed.testkit';
import type { CloudEngine, CloudVendor, SimulatedEngine } from './types';

const attestSessionOpen: NonNullable<Parameters<typeof createNativeAgentRuntimeSessionPlanFixture>[0]['attestSessionOpen']> =
  async ({ request, providerSessionId, failure }) => {
    // The projection parses the full runner request before producing the daemon's durable record.
    AgentRuntimeDaemonServiceSessionOpenAttestationV1Schema.parse({
      request: projectAgentRuntimeDaemonSessionOpenAttestationRequestV1(request),
      providerSessionId,
      ...(failure ? { failure } : {}),
    });
    // The offline daemon acknowledges the open without overriding model intent or goals.
  };

export type CloudHome = Awaited<ReturnType<typeof createProtectedFirstInputHomeHarness>>;
type CloudHomeSession = Awaited<ReturnType<CloudHome['createSession']>>;

/** Rebind the same Home Session and transcript publisher to the shipped Cloud runtime. */
export async function openCloudSession(engine: CloudEngine, vendor: CloudVendor, fixture: CloudHomeSession, resume?: string) {
  const registered = ingestPluginManifestV2(engine.manifest);
  if (!registered.ok) throw new Error('Expected the shipped Cloud declaration');
  const { id: pluginId, version: pluginVersion } = registered.manifest;
  const { agentId } = engine;
  const definition = registered.manifest.contributes.agents?.find(agent => agent.id === agentId);
  if (!definition) throw new Error('Expected the shipped Cloud contribution');
  const runtime = await engine.factory({ agent: { id: agentId }, plugin: { id: pluginId, version: pluginVersion },
    signal: new AbortController().signal });
  const client = fixture.client;
  const runtimeDescriptorV1 = (resume ? await runtime.sessions?.resolveCloudSourceDescriptor?.({ kind: 'resume', providerSessionId: resume }) : null)
    ?? await runtime.sessions?.resolveCloudSourceDescriptor?.({ kind: 'environment', selection: engine.environment });
  if (!runtimeDescriptorV1) throw new Error('Expected the Cloud Session descriptor');
  const directory = fixture.metadata.path;
  const credentials = { token: fixture.token, encryption: null };
  const permissionMode = 'yolo' as const;
  const binding = buildPluginSessionBindingInput({ credentials, directory, permissionMode, ...(resume ? { resume } : {}) });
  const { agent, backend } = createExternalContributionFixtures(agentId);
  const plan = await createNativeAgentRuntimeSessionPlanFixture({
    agent: { ...agent, provenance: 'first_party', source: { kind: 'bundled' }, pluginId,
      richDefinition: { provenance: 'first_party', definition } },
    backend: { ...backend, provenance: 'first_party', source: { kind: 'bundled' }, pluginId },
    lease: { ...createLease(agentId), pluginId, pluginVersion }, runtime, createSessionHostServiceOwners,
    attestSessionOpen,
    createInvocationServices: async () => ({
      ...vendor.services,
      logger: {
        debug: message => logger.debug(message),
        info: message => logger.infoFile(message),
        warn: message => logger.infoFile(message),
        error: message => logger.infoFile(message),
        diagnostic: issue => logger.infoFile(issue.message ?? issue.code),
      },
    }),
    sessionInput: { ...binding, bootstrap: { ...binding.bootstrap, runtimeDescriptorV1 } },
  });
  const opened = await plan.config.createSessionRuntime({
    directory, metadata: { ...client.getMetadataSnapshot(), runtimeDescriptorV1, sessionDirectoryV1: { v: 1, kind: 'managed' } },
    machineId: fixture.machineId, session: client, transcriptSession: client, messageBuffer: new MessageBuffer(), mcpServers: {},
    permissionHandler: new ProviderEnforcedPermissionHandler(client, { logPrefix: '[Cloud engine fixture]' }),
    getPermissionMode: () => permissionMode, setThinking() {}, memoryRecallGuidanceEnabled: false,
  } as never);
  const { operations, nativeRuntime } = opened;
  if (!nativeRuntime) throw new Error('Expected the Cloud Session outcome port');
  let progress: import('@happier-dev/protocol').SessionTurnProgressV1 | null = null;
  const lifecycle = createSessionTurnLifecycle({ session: client, agentId,
    ...(nativeRuntime.observeCloudTranscript ? { cloudTranscript: true } : {}),
    onTurnProgressChanged: (update) => { progress = update.progress; },
  });
  const projectTranscript = createRuntimeTranscriptProjector();
  const bridge = createKeyedStreamedTranscriptBridge({ provider: agentId, createSessionForStream: () => client });
  let projection = Promise.resolve();
  const unsubscribe = operations.subscribeRuntimeEvents(event => {
    lifecycle.observeRuntimeEvent(event);
    projection = projectTranscript({ session: client, provider: agentId, event, runtimeMessageDeltaBridge: bridge, priorProjection: projection })
      .then(() => undefined);
    void projection.catch(() => undefined);
  });
  let submitted: Promise<unknown> | undefined;
  let submitError: unknown;
  let refusal: Extract<HostProviderInputOutcomeEvidence, { type: 'input-rejected' }> | undefined;
  nativeRuntime.setOnPromptDeliveryOutcome(outcome => {
    if (outcome.type === 'input-rejected') refusal = outcome;
  });
  return {
    send(turnId: string, text: string) {
      submitError = undefined;
      refusal = undefined;
      submitted = operations.sendTurnPrompt(text, { turnId, localId: `input-${turnId}` });
      void submitted.catch(error => { submitError = error; });
    },
    async readTurn(turnId: string) {
      return (await client.readSessionTurnsProjection())?.turns.find(row => row.turnId === turnId);
    },
    waitForTurnPublication: (turnId: string) => client.awaitTurnPublication(turnId, AbortSignal.timeout(30_000)),
    readProgress: () => progress,
    readSubmitError: () => submitError,
    readRefusal: () => refusal?.diagnostic,
    readRefusalIssue() {
      const outcome = refusal && normalizeHostProviderInputOutcome(refusal);
      return outcome ? projectSessionProviderInputRuntimeIssue(outcome, Date.now()) : undefined;
    },
    readProviderId: () => operations.readSessionIdentity()?.sessionId ?? resume,
    async observe() {
      await nativeRuntime.observeCloudTranscript?.();
      await projection;
    },
    stop: () => operations.cancelTurn('user'),
    async dispose() {
      nativeRuntime.setOnPromptDeliveryOutcome(null);
      unsubscribe();
      lifecycle.dispose();
      try {
        await operations.resetOrDisposeRuntime('runtime_recovery');
        await submitted?.catch(() => undefined);
        await projection;
      } finally {
        bridge.clear();
      }
    },
  };
}

/** The Machine that runs the simulated engine. */
export const ENGINE_MACHINE_ID = 'engine-machine';

export type PersonAnswer = 'approved' | 'approved_for_session' | 'denied' | 'abort';

type PersonQuestionForm = Readonly<{
  answers: StructuredQuestionAnswersV1;
  answerDetails?: StructuredQuestionAnswerDetailsV1;
}>;

/** What the sender asks for while the Agent works; null is a message without a choice, as Agents, Workflows and the CLI send it. */
export type BusyChoice = 'add to turn' | 'wait for turn' | 'stop and send' | 'steer now' | null;
const SESSION_CHOICE = { 'add to turn': 'steer_if_active', 'wait for turn': 'enqueue', 'stop and send': 'send_now', 'steer now': 'steer_now' } as const;
const RUN_CHOICE = { 'add to turn': 'steer_if_supported', 'wait for turn': 'prompt', 'stop and send': 'interrupt', 'steer now': 'steer' } as const satisfies Record<string, ExecutionRunSendDelivery>;

/** Somebody with settings of their own, such as an access token. `textOnly` is a message without its details. */
export type WriterSettings = Readonly<{ permissionModes: readonly PermissionMode[]; textOnly: boolean }>;

/** What a person can do with one Agent conversation, whichever way the host runs it. */
export interface EngineConversation {
  /** Starts a turn; resolves once the host has handed the message over. */
  send(text: string): Promise<void>;
  /** Sends while the Agent works; rejects with the reason when the host refuses the message. */
  sendWhileBusy(text: string, choice: BusyChoice): Promise<void>;
  /** Answers the one request that is open now. */
  answer(answer: PersonAnswer, feedback?: string): Promise<void>;
  answerQuestions?(answer: readonly string[] | PersonQuestionForm | null): Promise<void>;
  /** Whether the App shows the Agent at work. */
  readonly working: boolean;
  /** How many requests wait for the person now. */
  readonly openAsks: number;
  readonly pendingAsks: NonNullable<AgentState['requests']>;
  /** How often a person was asked so far. */
  readonly asked: number;
  stop(): Promise<void>;
  /** Closes this conversation and opens it again, from nothing but what was stored, with a further message. */
  reopen(text: string | null): Promise<EngineConversation>;
  /** Everything this opening has written for the person to read: the Session's transcript, or the Run's own output. */
  shown(): string;
  /** The persisted transcript and permission state the App reduces into rows. */
  readAppTranscriptSources(): Readonly<{ rows: NormalizedMessage[]; agentState: AgentState; sidechainId?: string }>;
  /** The model and effort the App names for this conversation. */
  shownChoice(): Readonly<{ model: string | null; effort: string | null }>;
  /** Waits until the running turn has ended and says how, as a person would see it. */
  outcome(): Promise<Readonly<{ status: 'completed' | 'cancelled' | 'failed'; reason: string }>>;
  dispose(): Promise<void>;
}

function readAgent(engine: SimulatedEngine) {
  const active = readCurrentContributionRegistry();
  // Authored Home fixtures retire their catalog to an empty projection. The
  // simulated vendor still represents the bundled Agent in that case.
  const contributions = active.agentDefinitionsById.has(engine.agentId as never)
    ? active : getDaemonRuntimeContributionRegistry();
  const declared = contributions.agentDefinitionsById.get(engine.agentId as never);
  if (!declared?.pluginId) throw new Error(`Agent '${engine.agentId}' is not in the catalog`);
  const { pluginId } = declared;
  const agent = declared.catalogEntry && (engine.cliSessionCommand || engine.connectedAccountLaunch) ? {
    ...declared, catalogEntry: {
      ...declared.catalogEntry,
      ...(engine.cliSessionCommand ? projectAgentCliSessionCommandCatalogEntry({ agentId: declared.id, cliSessionCommand: engine.cliSessionCommand }) : {}),
      ...(engine.connectedAccountLaunch ? projectAgentConnectedAccountLaunchCatalogEntry({ pluginId, agentId: declared.id,
        connectedAccountLaunch: engine.connectedAccountLaunch, hostAccess: declared.hostAccess, isCurrent: () => true }) : {}),
    },
  } : declared;
  return { agent, pluginId, backend: projectEngineRuntimeContributionFromAgent(agent, agent.id), contributions };
}

/** A configured Agent starts from the definition that came with the start; no Account is signed in here. */
const readConfigured = async ({ configuredAcp }: SimulatedEngine) => configuredAcp
  ? await resolveAccountConfiguredAcpLaunch(configuredAcp.id, undefined, { definition: configuredAcp, accountId: 'engine-account' }) : null;

const services = (engine: SimulatedEngine) => async (input: Readonly<{ signal: AbortSignal; session?: Readonly<{ id: string; current: HostCurrentSessionUiServices }>;
  readActiveTurnAdmissionWitness?: () => AgentInvocationTurnAdmissionWitness | null }>) => ({ ...createUnavailablePluginServices(), ...engine.services,
  // The person's side of a Session reaches the plugin through the same interaction service as in the App.
  ...(input.session ? { interactions: createPluginInteractionsService({ currentSession: input.session.current, signal: input.signal,
    isOccurrenceCurrent: () => true, readActiveTurnAdmissionWitness: input.readActiveTurnAdmissionWitness,
    requester: { pluginId: readAgent(engine).pluginId, contributionId: engine.agentId, occurrenceId: 'engine-test', invocationId: 'engine-test' } }) } : {}) }) as PluginServices;

const options = ({ effort, effortOption, configOptions }: SimulatedEngine) => ({
  v: 1 as const,
  updatedAt: 1,
  overrides: {
    ...(effort === null ? {} : { [effortOption]: { value: effort, updatedAt: 1 } }),
    ...Object.fromEntries(Object.entries(configOptions ?? {}).map(([id, value]) => [id, { value, updatedAt: 1 }])),
  },
});

// The transcript consumer replaces live snapshots by durable rows with the same local id.
class EngineAppInputRow {
  constructor(readonly text: string, readonly localId: string) {}
}

class EngineTransitionDividerRow {
  constructor(readonly payload: ReturnType<typeof buildSessionAgentTransitionDividerPayload>) {}

  get localId() { return this.payload.localId; }
}

const readEngineRowLocalId = (row: unknown): string | null =>
  row instanceof EngineAppInputRow || row instanceof EngineTransitionDividerRow ? row.localId
    : Array.isArray(row) && typeof row[0] === 'string' && typeof (row[2] ?? row[1])?.localId === 'string'
      ? (row[2] ?? row[1]).localId : null;

function readEngineTranscriptRows(written: readonly unknown[], drafts: ReadonlyMap<string, unknown> = new Map()): NormalizedMessage[] {
  // Committed segment corrections keep the sequence of the existing row.
  const rows = new Map<string | number, { row: unknown; seq?: number }>();
  written.forEach((row, index) => {
    const key = readEngineRowLocalId(row) ?? index;
    rows.set(key, { row, seq: rows.get(key)?.seq ?? index + 1 });
  });
  for (const [localId, row] of drafts) {
    if (!rows.has(localId)) rows.set(localId, { row });
  }
  return [...rows.values()].flatMap(({ row, seq }, index) => normalizeEngineTranscriptRow(row, index, seq));
}

function serializeEngineTranscriptRow(row: unknown, index: number, seq = index + 1) {
  const localId = readEngineRowLocalId(row);
  const id = localId ?? `row-${index}`;
  if (row instanceof EngineTransitionDividerRow && row.payload.content.t === 'plain') {
    return { id, localId, seq, createdAt: seq, content: row.payload.content.v };
  }
  if (row instanceof EngineAppInputRow || (Array.isArray(row) && typeof row[0] === 'string' && row.length === 2)) {
    const text = row instanceof EngineAppInputRow ? row.text : row[0];
    const meta = Array.isArray(row) ? row[1]?.meta : undefined;
    return { id, localId, seq, createdAt: seq,
      content: { role: 'user' as const, content: { type: 'text' as const, text }, meta } };
  }
  if (!Array.isArray(row) || typeof row[0] !== 'string' || !row[1] || typeof row[1] !== 'object') return null;
  const body: Record<string, unknown> = row[1];
  const sidechainId = typeof body.sidechainId === 'string' ? body.sidechainId : undefined;
  const createdAt = typeof row[2]?.createdAt === 'number' ? row[2].createdAt : index + 1;
  return { id, localId, seq, createdAt, sidechainId,
    content: { role: 'agent' as const, content: { type: 'acp' as const, agentId: row[0], data: body }, meta: row[2]?.meta } };
}

export function createEngineCommittedTranscriptIdentitySnapshot(rows: readonly unknown[]) {
  return {
    complete: true as const,
    rows: rows.flatMap((row, index) => {
      const record = serializeEngineTranscriptRow(row, index);
      if (!record || record.sidechainId) return [];
      const content = record.content;
      if (!content || typeof content !== 'object' || Array.isArray(content)) return [];
      const role = Reflect.get(content, 'role');
      if (role !== 'user' && role !== 'agent') return [];
      const rawMeta = Reflect.get(content, 'meta');
      const meta = rawMeta && typeof rawMeta === 'object' && !Array.isArray(rawMeta)
        ? rawMeta as Record<string, unknown> : null;
      const inner = Reflect.get(content, 'content');
      const provider = role === 'agent' && inner && typeof inner === 'object' && !Array.isArray(inner)
        && typeof Reflect.get(inner, 'agentId') === 'string' ? Reflect.get(inner, 'agentId') as string : undefined;
      const localId = readStreamedTranscriptSourceMessageId(record.localId, meta)
        ?? (typeof record.localId === 'string' && record.localId.length > 0 ? record.localId : null);
      return [{ localId, role, ...(provider ? { provider } : {}), meta }];
    }),
  };
}

function normalizeEngineTranscriptRow(row: unknown, index: number, seq?: number): NormalizedMessage[] {
  const record = serializeEngineTranscriptRow(row, index, seq);
  if (!record) return [];
  const normalized = normalizeRawMessage(record.id, record.localId, record.createdAt, record.content,
    { seq, sidechainId: record.sidechainId });
  return normalized ? [normalized] : [];
}

export function createRunParentSession(engine: SimulatedEngine, flush?: () => Promise<void>, sessionId = 'engine-run-parent') {
  let store: AgentStateRequestStore | null = null;
  const transcript: unknown[] = [];
  const write: ApiSessionClient['enqueueAgentMessageCommitted'] = async (...row) => ({
    persisted: true, delivered: true, committedSequence: transcript.push(row),
  });
  const rpc = new ServerBoundPermissionRpcHandlerManager(sessionId);
  const session: MutableApiSessionClientFixture = createMutableApiSessionClientFixture({
    sessionId,
    metadata: createTestMetadata({ path: engine.cwd, machineId: ENGINE_MACHINE_ID, permissionMode: 'default' }),
    overrides: { bindAgentStateRequestStore: value => { store = value; }, getAgentStateRequestStore: () => store,
      rpcHandlerManager: rpc as never,
      enqueueAgentMessageCommitted: write,
      ...(engine.sessionPlan?.externalSessionHostOperations ? {
        fetchCommittedTranscriptLocalIdBaseline: async () => ({ complete: true,
          localIds: new Set(transcript.flatMap(row => {
            const localId = Array.isArray(row) ? row[2]?.localId : undefined;
            return typeof localId === 'string' ? [localId] : [];
          })) }),
      } : {}),
      sendAgentSessionMediaCommitted: (provider, request) => commitSessionMediaForTranscript({
        sessionId, workingDirectory: engine.cwd, provider, request,
        enqueueAgent: write, enqueueUser: session.enqueueUserTextMessageCommitted, clearAssistantSnapshot: () => {},
      }),
      ...(flush ? { flush } : {}) },
  });
  const permissionHandler = new ProviderEnforcedPermissionHandler(session, { logPrefix: '[engine Run test]', getWorkspaceWrites: () => undefined });
  return { session, permissionHandler, rpc, transcript, getStore: () => store };
}

function createAskStore() {
  let state: AgentState = {};
  const store = new AgentStateRequestStore({ logPrefix: '[engine test]', target: {
    scopeId: 'engine-test', readState: () => state, updateState: async update => { state = update(state); },
  } });
  return { store, read: () => state };
}

/** Picks the person's answer from the one open request, in the form the App sends for it. */
export const readAnswer = (read: () => AgentState, answer: PersonAnswer) => vi.waitFor(() => {
  const open = Object.entries(read().requests ?? {});
  if (open.length !== 1) throw new Error(`Expected one open request, found ${open.length}`);
  const [requestId, { nativeChoices }] = open[0]!;
  if (!nativeChoices) return { requestId };
  const choice = nativeChoices.choices.find(({ decision, scope }) => answer === 'approved_for_session'
    ? scope !== 'once' && (decision === 'approved' || decision === answer)
    : decision === answer && (scope === 'once' || answer === 'abort'))
    // Some Agents offer a single "Reject", which they call an abort.
    ?? (answer === 'denied' ? nativeChoices.choices.find(({ decision }) => decision === 'abort') : undefined);
  if (!choice) throw new Error(`The person is not offered '${answer}', only: ${nativeChoices.choices.map(offered => offered.label).join(', ')}`);
  return { requestId, nativeChoice: { requirementId: nativeChoices.requirementId, choiceId: choice.id } };
});

const countOpenAsks = (state: AgentState) => Object.keys(state.requests ?? {}).length;

/** The MCP server the person has connected; an Agent that asks only for such tools uses it. */
const MCP_TOOLS: McpToolPolicyContext = {
  catalog: { status: 'ready', authority: 'active', revision: 1, diagnostics: [], catalog: { v: 1, bindings: [],
    servers: [{ id: 'workspace-id', name: 'workspace', title: 'Workspace', tools: { default: 'ask', overrides: {} } }] } } as unknown as McpToolPolicyContext['catalog'],
  mcpServerIdentities: { workspace: { serverId: 'workspace-id', serverTitle: 'Workspace' } },
};

type EngineSessionConversation = EngineConversation & {
  /** `senderMetadata` is the Session as its sender sees it; the App puts the choices from it into the message. */
  send(text: string, requestedPermission?: PermissionMode, senderMetadata?: Metadata): Promise<void>;
  readMetadata(): Metadata | null;
  stopSession(): Promise<unknown>;
  applyConnectedServiceAuthGeneration(request: SessionConnectedServiceAuthApplyGenerationRequestV1):
    Promise<ReturnType<typeof SessionConnectedServiceAuthApplyGenerationResponseV1Schema.parse>>;
  stopNativeSubagent(toolId: string): Promise<ReturnType<typeof NativeSubagentControlResultV1Schema.parse>>;
  readSessionClient(): ApiSessionClient & import('@/mcp/startHappyServer').HappyMcpSessionClient;
  readMetadataWrites(): readonly (Metadata | null)[];
  endRuntime(): Promise<void>;
  readTranscriptSources: EngineConversation['readAppTranscriptSources'];
  readRefusals(): readonly string[];
  readInputRefusalIssue(): ReturnType<typeof projectSessionProviderInputRuntimeIssue>;
  readOutcomes(): readonly Awaited<ReturnType<EngineConversation['outcome']>>[];
  /** Responds to the open form using choice labels or the App’s structured answer. */
  answerQuestions(answer: readonly string[] | PersonQuestionForm | null): Promise<void>;
  chooseEffort(effort: string): Promise<void>;
  sendWhileBusy(text: string, choice: BusyChoice, requestedPermission?: PermissionMode, admittedLocalId?: string, writer?: WriterSettings): Promise<void>;
  /** Why messages went back before they reached the Agent. */
  refusedInputs(): readonly string[];
  chooseTeamModel(selection: SessionModelSelectionV2, model: AgentSessionProviderBinding['model']): Promise<void>;
  chooseMode(modeId: string, updatedAt?: number): Promise<void>;
  choosePermission(permissionMode: PermissionMode, updatedAt?: number): Promise<void>;
  answerNativeChoice(choiceId: string): Promise<void>;
  startPlan(choiceId?: string, responder?: 'owner' | 'sharedApprover'): Promise<void>;
  updateMetadata: ApiSessionClient['updateMetadata'];
  updateConfiguration: HostSessionRuntimeHookRuntime['updateSessionRuntimeConfig'];
  setGoal: (...args: Parameters<NonNullable<HostSessionRuntimeHookRuntime['setGoal']>>) => Promise<unknown>;
  openTerminal(): Promise<void>;
  reopen(text: string | null, launch?: Partial<Pick<SimulatedEngine, 'cwd' | 'env'>>): Promise<EngineSessionConversation>;
  readActiveTurnAdmissionWitness(): AgentInvocationTurnAdmissionWitness | null;
};

/** The start's own decision, such as the backend, which a reopened Session goes by. */
function withRuntimeDescriptor<Binding extends ReturnType<typeof buildPluginSessionBindingInput>>(engine: SimulatedEngine, binding: Binding) {
  return engine.runtimeDescriptorV1
    ? { ...binding, bootstrap: { ...binding.bootstrap, runtimeDescriptorV1: engine.runtimeDescriptorV1 } } : binding;
}

/** The ordinary Session path: authored declaration, real plugin runtime, the host's Session owner, message queue and turn loop. Without a text it only opens, as for a turn that goes on. */
export async function openSession(
  engine: SimulatedEngine & {
    launchConfigOverrides?: AcpConfigOptionOverridesV1;
    nativeSandbox?: Metadata['nativeSandbox'];
    onRunnerRestartAdmission?: (
      handler: ReturnType<typeof createSessionRunnerRestartAdmission>,
      drainPending: (options?: DrainPendingOptions) => Promise<DrainPendingResult>,
    ) => void;
    onPausedRunnerInput?: () => void;
    onRunnerInputQueue?(queue: ReturnType<typeof createPermissionModeQueueState>['messageQueue']): void;
    onAgentState?(state: AgentState): void;
    onTurnMutation?(mutation: SessionTurnMutationV1): void;
    beforeInputMetadataRefresh?(): Promise<void>;
    prepareWorkspaceWritesPolicy?: true;
    managedSession?: boolean;
    nativePendingPresentOwner?: true;
    callerInputConstraints?: UserMessage['callerInputConstraints'];
    afterAgentStateWrite?: (state: AgentState) => Promise<void>;
    hasSessionManager?(): boolean;
    fixtureSessionId?: string;
    onHostRuntimeEvent?: SessionLoopLifecycleParams['config']['publishHostRuntimeEvent'];
    retainedSessionHistory?: boolean;
    mcpServers?: Readonly<Record<string, McpServerConfig>>;
    notifyDaemonTurnLifecycle?: NonNullable<SessionLoopLifecycleParams['deps']['notifyDaemonConnectedServiceTurnLifecycleFn']>;
  },
  text: string | null,
  stored?: Metadata,
  authorizeNewTurn?: Parameters<typeof createNativeAgentRuntimeSessionPlanFixture>[0]['authorizeNewTurn'],
  homeSession?: CloudHomeSession & Pick<SessionLoopLifecycleParams, 'readConnectedServiceReplacement'>,
  permissionMode: PermissionMode = 'default',
  closedTranscript: readonly unknown[] = [],
  storedAgentState?: AgentState,
  providerHandoff?: ProviderBindingLaunchHandoffV1,
  teamBinding?: SessionTeamCredentialBindingIntentV1,
): Promise<EngineSessionConversation> {
  const { agent, pluginId, backend, contributions } = readAgent(engine);
  const resume = stored ? readProviderSessionIdSessionState(stored).value : null;
  // After a change of Agent there is no conversation with the new vendor yet; the hand-over is stored instead.
  if (stored && !resume && !readReplaySeedV1FromMetadata(stored)) throw new Error('The vendor conversation was not stored with the Session');
  const credentials = homeSession?.credentials ?? { token: `header.${Buffer.from(JSON.stringify({ sub: 'engine-account' })).toString('base64url')}.signature`, encryption: null };
  const fixtureSessionId = engine.fixtureSessionId ?? 'engine-session';
  const rpc = new ServerBoundPermissionRpcHandlerManager(fixtureSessionId);
  const written: unknown[] = [];
  const drafts = new Map<string, unknown>();
  const committedUserMessageSeqs = new CommittedUserMessageSeqTracker();
  let receive: ((message: UserMessage) => void) | undefined;
  let answered = 0;
  const outcomes: Awaited<ReturnType<EngineConversation['outcome']>>[] = [];
  let lastMessage = '';
  let turnOpen = false;
  const toolMaps: TranscriptDispatchToolMaps = {
    toolCallCanonicalNameByProviderAndId: new Map(),
    permissionToolCallRawInputByProviderAndId: new Map(),
    toolCallInputByProviderAndId: new Map(),
  };
  const writeAgentRow: ApiSessionClient['enqueueAgentMessageCommitted'] = async (provider, body, options) => {
    if (options?.localId) drafts.delete(options.localId);
    const { normalizedBody } = prepareAcpTranscriptDispatch({
      ...toolMaps, provider, body, source: options.toolNormalizationSource, meta: options.meta, localId: options.localId,
    });
    const receipt = await write(provider, normalizedBody, options);
    if (body.type === 'message') {
      lastMessage = String(body.message);
      const issue = options.meta?.runtimeIssueV1;
      if (issue && typeof issue === 'object' && 'inputRejected' in issue && issue.inputRejected === true) {
        outcomes.push({ status: 'failed', reason: lastMessage });
      }
    }
    return receipt;
  };
  const write = async (...row: unknown[]) => ({ persisted: true, delivered: true, committedSequence: written.push(row) });
  // Home's boundary: how a turn ended is read from the turn record and message the Session writes for the person.
  const writeTurn = async (mutation: SessionTurnMutationV1) => {
    written.push(mutation);
    engine.onTurnMutation?.(mutation);
    // Home keeps how a finished turn ended when a Stop arrives after it.
    if (mutation.action === 'cancel' && mutation.reason === 'explicit_stop' && !turnOpen) return;
    const status = mutation.action === 'complete' ? 'completed' : mutation.action === 'cancel' ? 'cancelled' : mutation.action === 'fail' ? 'failed' : null;
    if (mutation.action === 'begin') turnOpen = true;
    if (!status) return;
    turnOpen = false;
    outcomes.push({ status, reason: status === 'failed' ? lastMessage : '' });
  };
  const launchConfigOverrides = engine.launchConfigOverrides ?? options(engine);
  const sandboxMetadata = engine.nativeSandbox ? { nativeSandbox: engine.nativeSandbox } : {};
  const launchMetadata = engine.acpSessionModeId ? createSessionMetadata({
    flavor: agent.id, machineId: ENGINE_MACHINE_ID, directory: engine.cwd, startedBy: 'daemon',
    permissionMode, permissionModeUpdatedAt: 0, sessionModeId: engine.acpSessionModeId, sessionModeUpdatedAt: 1,
    launchControlMetadata: captureSessionLaunchControlMetadata({ processEnvironment: {} }),
  }).metadata : createTestMetadata({ flavor: agent.id, permissionMode, permissionModeUpdatedAt: 0,
    ...(engine.retainedSessionHistory ? { path: engine.cwd, machineId: ENGINE_MACHINE_ID } : {}) });
  const session = homeSession?.client ?? createMutableApiSessionClientFixture({ sessionId: fixtureSessionId,
    agentState: storedAgentState,
    metadata: stored ?? applySessionConfigOptionOverridesToMetadata({ ...launchMetadata, ...sandboxMetadata,
      ...(engine.providerBinding ? { machineId: ENGINE_MACHINE_ID, [SESSION_PROVIDER_BINDING_METADATA_KEY_V1]: engine.providerBinding } : {}) }, launchConfigOverrides), overrides: { ownAccountId: readAccountIdFromToken(credentials.token), rpcHandlerManager: rpc as never,
      sendAgentMessageEphemeral: (provider, body, opts) => {
        drafts.set(opts.localId, [provider, body, opts]);
        return { accepted: true, epoch: 0 };
      },
      settleExplicitStopTurn: async (turnId, observedAt) => {
        if (turnId) await writeTurn({
          v: 1, sessionId: fixtureSessionId, mutationId: randomUUID(), observedAt,
          action: 'cancel', turnId, reason: 'explicit_stop',
        });
      },
      ...(engine.retainedSessionHistory ? {
        getStoredContentEncryptionContext: () => ({ mode: 'plain' as const, ctx: null }),
        retainNativeRecoveryReplaySeed: ApiSessionClient.prototype.retainNativeRecoveryReplaySeed,
        commitRouteModelTransitionDivider: async (submittedLocalId, divider) => {
          const payload = buildSessionAgentTransitionDividerPayload({
            mode: 'plain', ctx: null, sessionId: fixtureSessionId, submittedLocalId,
            ...(divider.v === 1 ? { ...divider, returningAgentLastSeenSeqInclusive: null } : { routeModel: divider }),
          });
          const previous = [...closedTranscript, ...written].find(row =>
            row instanceof EngineTransitionDividerRow && row.localId === payload.localId);
          if (previous instanceof EngineTransitionDividerRow) {
            if (JSON.stringify(previous.payload) !== JSON.stringify(payload)) {
              throw Object.assign(new Error('Transition divider local-id conflict'), { status: 409 });
            }
            return;
          }
          written.push(new EngineTransitionDividerRow(payload));
        },
      } : {}),
      ...(engine.beforeInputMetadataRefresh ? { refreshScopedModelBindingBeforeInput: async () => {
        await engine.beforeInputMetadataRefresh!();
        return false;
      } } : {}),
      ...(engine.managedSession ? {
        hasSessionManager: engine.hasSessionManager ?? (() => true),
        getServerIdentityId: () => 'home',
        getAgentStateRequestStore: () => null,
        readQuestionWaitTurnId: () => null,
        isForegroundTurnWaitingForPerson: ApiSessionClient.prototype.isForegroundTurnWaitingForPerson,
      } : {}),
      getCommittedUserMessageSeq: localId => committedUserMessageSeqs.get(localId),
      subscribeCommittedUserMessageSeq: listener => committedUserMessageSeqs.subscribe(listener),
      // The offline Home fixture has no archived pending input.
      hasArchivedPendingProviderInput: () => false,
      // On resume, Home supplies the existing committed identities before native notifications arrive.
      fetchCommittedTranscriptLocalIdBaseline: (opts): ReturnType<typeof loadCommittedTranscriptLocalIdBaseline> => loadCommittedTranscriptLocalIdBaseline({
        signal: opts?.signal,
        localIds: getSessionCommittedTranscriptLocalIds(session),
        fetchPage: async () => ({
          messages: [...new Map([...closedTranscript, ...written].map(row => [readEngineRowLocalId(row), row])).values()].flatMap(row => {
            const localId = readEngineRowLocalId(row);
            if (!localId) return [];
            const body = Array.isArray(row) ? row[1] : undefined;
            const launch = Array.isArray(row) ? readCommittedToolLaunch(body, row[2]?.createdAt) : undefined;
            // Home also provides the replay identity of a stored native tool row.
            if ((body?.type === 'tool-call' || body?.type === 'tool-result') && typeof body.callId === 'string' && body.callId.trim()) {
              const ids = createReplayedAcpToolIdentity({
                sessionId: session.sessionId, toolCallId: body.callId, sidechainId: body.sidechainId || null,
              });
              return [{ localId, replayLocalId: body.type === 'tool-call' ? ids.callLocalId : ids.resultLocalId, ...(launch ? { launch } : {}) }];
            }
            return [{ localId }];
          }),
          hasMore: false,
          nextBeforeSeq: null,
        }),
      }),
      fetchCommittedTranscriptIdentitySnapshot: async () =>
        createEngineCommittedTranscriptIdentitySnapshot([...closedTranscript, ...written]),
      enqueueAgentMessageCommitted: writeAgentRow, enqueueUserTextMessageCommitted: write, enqueueSessionEventCommitted: write, enqueueSessionTurnMutation: writeTurn,
      // writeTurn commits synchronously at this simulated Home boundary.
      awaitTurnPublication: async () => {},
      sendAgentSessionMediaCommitted: (provider, request) => commitSessionMediaForTranscript({
        sessionId: fixtureSessionId, workingDirectory: engine.cwd, provider, request,
        enqueueAgent: write, enqueueUser: write, clearAssistantSnapshot: () => {},
      }),
      async enqueueSessionUserMessageWithDisposition({ localId, text, requestedAction }) {
        if (requestedAction?.kind !== 'enqueue') return { status: 'rejected', code: 'session_input_invalid' };
        void sendWhileBusy(text, 'wait for turn', undefined, localId).catch(() => undefined);
        return { status: 'accepted', localId };
      },
      reconcileSessionInputForProviderDispatch: async ({ localId }) =>
        [...closedTranscript, ...written].some(row => row instanceof EngineAppInputRow && row.localId === localId)
          ? 'admitted' : 'outcomeUnknown',
      onUserMessage: next => { receive = next; } } });
  if (engine.onAgentState) {
    const updateAgentState = session.updateAgentState.bind(session);
    vi.spyOn(session, 'updateAgentState').mockImplementation(updater => updateAgentState(state => {
      const updated = updater(state);
      engine.onAgentState?.(updated);
      return updated;
    }));
  }
  const afterAgentStateWrite = engine.afterAgentStateWrite;
  if (afterAgentStateWrite) {
    const writeAgentState = session.updateAgentState.bind(session);
    vi.spyOn(session, 'updateAgentState').mockImplementation(async (update, ownRequestPush) => {
      await writeAgentState(update, ownRequestPush);
      const state = session.getAgentStateSnapshot();
      if (state) await afterAgentStateWrite(state);
    });
  }
  const metadataWrites: (Metadata | null)[] = [];
  if (!homeSession) {
    const updateMetadata = session.updateMetadataAsCurrentPublisher.bind(session);
    vi.spyOn(session, 'updateMetadataAsCurrentPublisher').mockImplementation(updater => updateMetadata(current => {
      const updated = updater(current);
      if (updated !== current) metadataWrites.push(updated);
      return updated;
    }));
  }
  let stopTurn: (() => void | Promise<void>) | null = null;
  const permissionHandler = createProviderEnforcedPermissionHandler({ session, logPrefix: '[engine test]',
    getWorkspaceWrites: () => engine.workspaceWrites, getMcpToolContext: () => MCP_TOOLS, onAbortRequested: () => stopTurn?.() });
  permissionHandler.setPermissionMode(permissionMode);
  const readState = () => session.getAgentStateSnapshot() ?? {};
  // Happier's own instructions have their own owner and tests; without them the vendor gets just the person's text.
  if (homeSession && engine.beforeInputMetadataRefresh) {
    const refresh = session.refreshScopedModelBindingBeforeInput.bind(session);
    session.refreshScopedModelBindingBeforeInput = async () => {
      await engine.beforeInputMetadataRefresh!();
      return await refresh();
    };
  }
  const resolveFreshSessionSystemPrompt = (async () => '') as unknown as SessionPromptPlanResolver;
  const bound = providerHandoff?.sessionBindingMetadata;
  const configured = await readConfigured(engine);
  const nativeHome = await resolveAgentNativeHomeLaunchEnvironment({
    agent: agent.catalogEntry, settings: {}, environment: engine.env ?? {}, directory: engine.cwd,
  });
  const plan = await createNativeAgentRuntimeSessionPlanFixture({
    ...engine.sessionPlan,
    attestSessionOpen,
    ...(configured ? { sessionCapabilities: configured.sessionCapabilities, sessionProjection: configured.sessionProjection,
      resolveAcpHostLaunch: configured.resolveHostLaunch, acpRuntimeDefinition: configured.runtimeDefinition } : {}),
    runtime: engine.runtime, agent, backend, lease: { ...createLease(agent.id), pluginId },
    authorizeNewTurn,
    createInvocationServices: services(engine), createSessionHostServiceOwners: () => ({ ...createSessionHostServiceOwners(), ...engine.sessionOwners }),
    sessionInput: withRuntimeDescriptor(engine, buildPluginSessionBindingInput({
      credentials, directory: engine.cwd,
      backendTarget: configured?.agentTarget ?? { kind: 'backend', backendId: agent.id }, ...(configured ? { runtimeDescriptorV1: configured.runtimeDescriptorV1 } : {}), modelId: engine.model, permissionMode,
      ...(bound?.runtimeBindingBasis && bound.model ? { modelSelection: { v: 1, updatedAt: 1, ref: {
        agentTargetKey: bound.runtimeBindingBasis.agentTargetKey, providerConnectionId: bound.connectionId, modelId: bound.model.id,
      } } } : {}),
      sessionModeId: engine.acpSessionModeId,
      ...(stored ? {} : { sessionConfigOptionOverrides: launchConfigOverrides }),
      ...(resume ? { resume, ...(teamBinding ? { existingSessionId: session.sessionId } : {}) } : {}),
      ...(teamBinding ? { teamCredentialBindings: [teamBinding], allowAttachedTeamCredentialBinding: true } : {}),
      nativeArgs: engine.nativeArgs,
      environmentVariables: { ...nativeHome, ...engine.env, ...(engine.launchSecret ? { [engine.launchSecret.name]: engine.launchSecret.value } : {}) },
    })),
  });
  const previousGet = axios.get;
  const previousGetImplementation = vi.isMockFunction(previousGet) ? previousGet.getMockImplementation() : undefined;
  const restoreHistoryHome = engine.retainedSessionHistory && !homeSession
    ? vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
      const path = new URL(url).pathname;
      if (path === `/v2/sessions/${fixtureSessionId}`) {
        return { status: 200, data: { session: createSessionRecordFixture({
          id: fixtureSessionId, encryptionMode: 'plain', seq: closedTranscript.length, metadata: JSON.stringify(stored),
        }) } };
      }
      const byLocalId = `/v2/sessions/${fixtureSessionId}/messages/by-local-id/`;
      if (path.startsWith(byLocalId)) {
        const localId = decodeURIComponent(path.slice(byLocalId.length));
        const index = closedTranscript.findIndex(row => readEngineRowLocalId(row) === localId);
        const row = closedTranscript[index];
        const record = serializeEngineTranscriptRow(row, index);
        if (!record) {
          throw { isAxiosError: true, response: { status: 404, data: { error: 'Message not found' } } };
        }
        return { status: 200, data: { message: {
          ...record, updatedAt: record.createdAt, content: { t: 'plain', v: record.content },
        } } };
      }
      if (path === `/v1/sessions/${fixtureSessionId}/messages`) {
        const messages = closedTranscript.flatMap((row, index) => {
          const record = serializeEngineTranscriptRow(row, index);
          return record ? [{ ...record, content: { t: 'plain', v: record.content } }] : [];
        });
        return { status: 200, data: { messages, hasMore: false, nextBeforeSeq: null } };
      }
      return (previousGetImplementation ?? previousGet)(url, config);
    })
    : null;
  const opened = await plan.config.createSessionRuntime({
    directory: engine.cwd, metadata: stored ?? sandboxMetadata,
    machineId: homeSession?.machineId ?? (engine.retainedSessionHistory ? ENGINE_MACHINE_ID : 'machine'),
    session, transcriptSession: createCurrentSessionTranscriptPort(() => session as never), messageBuffer: {}, mcpServers: engine.mcpServers ?? {},
    ...(providerHandoff ? { providerBindingLaunchHandoff: providerHandoff } : {}),
    permissionHandler, getPermissionMode: () => permissionHandler.getPermissionMode(),
    ...(engine.prepareWorkspaceWritesPolicy
      ? { getWorkspaceWrites: () => readSessionWorkspaceWritesV1(session.getMetadataSnapshot()) }
      : engine.workspaceWrites ? { getWorkspaceWrites: () => engine.workspaceWrites } : {}),
    setThinking: () => undefined, readCredentials: async () => credentials, memoryRecallGuidanceEnabled: false, resolveFreshSessionSystemPrompt,
  } as never).finally(() => {
    if (previousGetImplementation) restoreHistoryHome?.mockImplementation(previousGetImplementation);
    else restoreHistoryHome?.mockRestore();
  });
  const operations = opened.operations as typeof opened.operations & HostSessionRuntimeHookRuntime;
  registerSessionControlHandlers(rpc, { sessionRuntimeControls: {
    controlNativeSubagent: operations.controlNativeSubagent,
    ...(operations.runtimeAuth ? adaptAgentSessionRuntimeAuthControl(operations.runtimeAuth) : {}),
  } });
  const isTurnInFlight = () => operations.isTurnInFlight?.() === true;
  const modes = operations.modes ? createSessionRuntimeModesPublisher({ agentId: agent.id, session, source: operations.modes }) : null;
  const models = operations.models ? createSessionRuntimeModelsPublisher({ agentId: agent.id, session, source: operations.models }) : null;
  // Home's boundary: what the Session keeps for its next opening goes into its stored metadata.
  const state = createCliRuntimeSessionStateBridge({ credentials: credentials as never, session, metadataPort: { update: async (_id, update) => {
    await session.updateMetadata(metadata => update(metadata as never) as never);
    return { ok: true, version: 1 };
  } } });
  if (opened.runtimeDescriptorV1) await state.engine.writeHappierField({ sessionId: session.sessionId, fieldId: 'identity.runtimeDescriptor',
    value: opened.runtimeDescriptorV1, reason: 'reconciliation', metadataReason: 'runtime-identity-publication' });
  const identity = subscribeSessionRuntimePublicationToMetadata({ session: session as never, sessionState: state.engine, runtime: operations,
    providerSessionMetadataKey: plan.config.providerSessionMetadataKey });
  const refused = new Map<string, string>();
  // Home's boundary: this Session keeps no waiting messages of its own, so an accepted one has only its effects to settle.
  const accepted = createSessionProviderInputOutcomeBinding({ getTarget: () => homeSession?.client ?? ({ sessionId: session.sessionId,
    hasPendingProviderInput: () => false, observeProviderInputSettlement: () => undefined }) });
  const queue = createPermissionModeQueueState({ session, agentTargetKey: agent.id, agentId: agent.id, initialPermissionMode: permissionMode, inFlightSteer: {
    readActivePermissionMode: () => permissionHandler.getPermissionMode(),
    readRunningPermissionMode: () => operations.readRunningPermissionMode?.() ?? null,
    isTurnInFlight, supportsInFlightSteer: () => operations.supportsInFlightSteer?.() === true,
    canSteerPrompt: () => operations.canSteerPrompt?.() ?? isTurnInFlight(),
    applyConfigDeltaInFlight: delta => operations.applyConfigDeltaInFlight?.(delta) ?? Promise.resolve({ status: 'unsupported' }),
    isProviderNativeCommand: prompt => operations.isProviderNativeCommand?.(prompt) === true,
    steerText: async (steered, meta) => {
      homeSession?.client.markPendingProviderInputDispatched([
        ...(meta?.localIds ?? []), ...(meta?.localId ? [meta.localId] : []),
      ]);
      await operations.steerInFlightTurn!(steered, meta);
    },
    registerProviderAcceptedEffect: accepted.registerProviderAcceptedEffect,
    rejectPromptBeforeProvider: info => {
      for (const id of info.localIds ?? []) refused.set(id, info.reason ?? 'refused');
      if (!homeSession) return;
      if (info.failure) {
        for (const localInputId of info.localIds ?? []) {
          accepted.observeProviderInputOutcome({
            type: 'input-rejected',
            localInputId,
            userMessageSeq: info.userMessageSeq,
            ...(info.userMessageSeqs ? { userMessageSeqs: info.userMessageSeqs } : {}),
            diagnostic: { code: info.failure.code, severity: 'error' },
            retryable: info.failure.retryable,
          });
        }
        return;
      }
      accepted.observeProviderInputOutcome({ type: 'rejected_before_write', ...info });
    },
    reportPromptEffectMayHaveOccurred: info => {
      for (const id of info.localIds ?? []) refused.set(id, 'delivery_outcome_uncertain');
      if (homeSession) accepted.observeProviderInputOutcome({
        type: 'possible_write', reason: 'provider_steer_outcome_unknown', ...info,
      });
    },
    interruptActiveTurn: async () => {
      if (operations.canInterruptForPendingInput?.() === false) return { status: 'deferred_until_turn_end' };
      await stopTurn!();
      return { status: 'interrupted' };
    },
    readStructuredInputDispatchServices: () => ({ sessionId: session.sessionId,
      reconcileSessionInputForProviderDispatch: input => session.reconcileSessionInputForProviderDispatch(input) }),
  } });
  operations.setSelfStartedTurnLimit?.(queue.turnRequester.limit, undefined, undefined, queue.turnRequester.onlyOwnerWorked);
  // A message of which nobody knows whether it arrived starts no turn; the person sees it on the message itself.
  let inputRefusal: Extract<HostProviderInputOutcomeEvidence, { type: 'input-rejected' }> | undefined;
  operations.setOnPromptDeliveryOutcome?.(outcome => {
    if (outcome.type === 'input-rejected') inputRefusal = outcome;
    accepted.observeProviderInputOutcome(outcome);
    if (outcome.type === 'input-custody-unknown') outcomes.push({ status: 'failed', reason: 'It is unknown whether the message arrived' });
  });
  engine.onRunnerInputQueue?.(queue.messageQueue);
  const inputConsumer = engine.onRunnerRestartAdmission ? createSessionProviderInputConsumer({
    messageQueue: queue.messageQueue,
    readInputLocalIds: normalizePermissionModeQueuedPromptLocalIds,
    session: createSessionProviderInputConsumerSessionAdapter(session),
    reconcileWhenEmpty: 'skip',
    refreshBeforeQueuedBatch: false,
  }) : undefined;
  if (engine.onRunnerRestartAdmission && inputConsumer) {
    const restartRpc = homeSession?.client.rpcHandlerManager ?? createRpcHandlerManager({
      scopePrefix: session.sessionId, encryptionMode: 'plain', encryptionVariant: 'dataKey',
      encryptionKey: new Uint8Array(32), logger: () => undefined,
    });
    const restartAdmission = createSessionRunnerRestartAdmission(() => restartRpc, {
      readHoldCurrent: async () => { engine.onPausedRunnerInput?.(); return true; },
      observeForegroundInputBoundary: inputConsumer?.observeForegroundInputBoundary,
    });
    if (inputConsumer && homeSession) registerSessionProviderInputAdmissionRpc({
      consumer: inputConsumer, rpcHandlerRegistrar: restartRpc, runnerRestartAdmission: restartAdmission,
    });
    engine.onRunnerRestartAdmission(restartAdmission, inputConsumer.drainPending);
  }
  const restoreHttp = homeSession ? () => undefined : installEmptyProjectAccountRowsHttpBoundary();
  const registry = await pluginReloadController.acquireRuntimeRegistry({
    resolveRuntimeRegistry: async () => resolveExecutablePluginRuntimeRegistry({ contributes: contributions, pluginIds: [] }),
  });
  const base = createLifecycleParams({
    policyAgentId: agent.id,
    checkpointToolSource: { protocol: 'native', agent: { pluginId, localId: agent.id } },
    runPermissionModePromptLoopFn: runPermissionModePromptLoop,
  });
  const prepareWorkspaceWrites = createWorkspaceWritesPolicyPreparation({
    update: workspaceWrites => operations.updateSessionRuntimeConfig({ workspaceWrites }),
  });
  let termination: ReturnType<typeof registerRunnerTerminationHandlers> | undefined;
  const running = runSessionLoopLifecycle({ ...base, opts: { ...base.opts, credentials,
    ...(engine.notifyDaemonTurnLifecycle ? { startedBy: 'daemon' } : {}),
    ...(configured ? { backendTarget: configured.agentTarget } : {}) }, session, runtime: operations, hookRuntime: operations, permissionHandler, permissionModeState: queue,
    registerProviderAcceptedEffect: accepted.registerProviderAcceptedEffect,
    inputConsumer,
    readConnectedServiceReplacement: homeSession?.readConnectedServiceReplacement,
    resolveFreshSessionSystemPrompt, runtimeDirectory: engine.cwd, initialResumeId: resume ?? '',
    ...(engine.prepareWorkspaceWritesPolicy ? {
      async prepareSessionRolePromptPolicy() {
        const prepared = await prepareWorkspaceWrites(readSessionWorkspaceWritesV1(session.getMetadataSnapshot()));
        if (!prepared.ok) throw new Error(prepared.errorCode);
      },
    } : {}),
    setAbortRequestedCallback: callback => { stopTurn = callback; },
    config: { ...base.config, publishHostRuntimeEvent: event => {
      identity.observeRuntimeEvent(event);
      engine.onHostRuntimeEvent?.(event);
    },
      formatPromptErrorMessage: error => error instanceof Error ? error.message : String(error) },
    deps: { ...base.deps,
      ...(engine.notifyDaemonTurnLifecycle ? { notifyDaemonConnectedServiceTurnLifecycleFn: engine.notifyDaemonTurnLifecycle } : {}),
      registerKillSessionHandlerFn: registerKillSessionHandler, cleanupBackendRunResourcesFn: cleanupBackendRunResources, registerRunnerTerminationHandlersFn: options =>
      termination = registerRunnerTerminationHandlers({ ...options, processLifecycleOwnership: 'caller', sessionExitReport: null, exit: () => undefined }) },
  });
  void running.catch(() => undefined);
  let inputs = closedTranscript.filter(row => row instanceof EngineAppInputRow).length;
  let read = 0;
  const deliver = (message: string, pending: object = {}, requestedPermission?: PermissionMode, senderMetadata?: Metadata, admittedLocalId?: string, writer?: WriterSettings) => {
    const callerInputConstraints = writer ? { models: null, permissionModes: [...writer.permissionModes] } : engine.callerInputConstraints;
    const seq = ++inputs;
    const localId = admittedLocalId ?? `input-${seq}`;
    const admittedPermission = session.getMetadataSnapshot()?.permissionMode ?? permissionMode;
    const receipt: SessionInputAdmissionReceiptV1 | undefined = teamBinding || senderMetadata || writer || engine.nativePendingPresentOwner ? {
      // Both the Home fixture and the synthetic engine token carry the fixture Account as their subject.
      v: 1, issuer: 'authenticatedAccount', actorAccountId: readAccountIdFromToken(credentials.token)!, sessionRelationship: 'owner',
      ...(engine.nativePendingPresentOwner && !writer ? { verifiedPresentUser: true } : {}),
      ...(callerInputConstraints ? { callerInputConstraints } : {}),
    } : undefined;
    // Match the native Pending port when the test supplies an authenticated, present sender.
    const attribution = engine.nativePendingPresentOwner ? deriveSessionInputActionRequestAttributionV1({
      requestRef: localId, persona: { serverId: configuration.activeServerId, sessionId: session.sessionId },
      messageRole: 'user', inputAdmissionReceipt: receipt, origin: null,
    }) : undefined;
    if (!homeSession) {
      // The offline Home has already committed the row it delivers to the Session.
      const committedSeq = closedTranscript.length + written.push(new EngineAppInputRow(message, localId));
      committedUserMessageSeqs.record(localId, committedSeq);
    }
    receive!({ role: 'user', content: { type: 'text', text: message }, localId, seq, ...pending,
      ...(receipt ? { inputAdmissionReceipt: receipt } : {}),
      ...(callerInputConstraints ? { callerInputConstraints } : {}),
      ...(attribution ? { actionRequestAttributionV1: attribution } : {}),
      ...projectNativePendingPresentWriter({ receipt, attribution }),
      meta: writer?.textOnly ? {} : {
      ...(teamBinding || senderMetadata ? readSessionMessageChoices(senderMetadata ?? stored) : {}),
      ...(requestedPermission ? { permissionMode: requestedPermission } : {}),
      happierInputAuthorityV1: { v: 1, producer: 'cli', caller: { kind: 'host' }, permission: { admittedPermissionCeiling: executionRunPermissionIntentV1(requestedPermission ?? admittedPermission) } } } } as UserMessage);
    return localId;
  };
  const send = async (message: string, requestedPermission?: PermissionMode, senderMetadata?: Metadata) => { deliver(message, {}, requestedPermission, senderMetadata); };
  // Home keeps a message until its own rule hands it over; the rule reads the Session's turn record.
  const sendWhileBusy = async (message: string, choice: BusyChoice, requestedPermission?: PermissionMode, admittedLocalId?: string, writer?: WriterSettings) => {
    const pendingRequestedAction = resolveSessionUserMessageRequestedAction(choice ? { requestedAction: { v: 1, kind: SESSION_CHOICE[choice] } } : {});
    const localId = await vi.waitFor(() => {
      const foreground = !turnOpen ? 'ready'
        : operations.supportsInFlightSteer?.() === true && operations.canSteerPrompt?.() !== false ? 'active_steerable' : 'active_unsteerable';
      const pendingProviderAction = resolvePendingPriorityInvocation(pendingRequestedAction.kind, foreground, true) ?? (foreground === 'ready' ? 'send' : null);
      if (!pendingProviderAction) throw new Error('The message still waits for the end of the turn');
      return deliver(message, { pendingRequestedAction, pendingProviderAction }, requestedPermission, undefined, admittedLocalId, writer);
    }, { timeout: 5_000 });
    await vi.waitFor(() => { if (!refused.has(localId) && queue.messageQueue.size()) throw new Error('The message is still in the queue'); }, { timeout: 5_000 });
    if (refused.has(localId)) throw new Error(`The Session refused the message: ${refused.get(localId)}`);
  };
  const close = async (event: RunnerTerminationEvent = { kind: 'signal', signal: 'SIGTERM' }) => {
    await vi.waitFor(() => { if (!termination) throw new Error('The Session has not started'); });
    termination!.requestTermination(event);
    await running.catch(() => undefined);
    identity();
    modes?.dispose();
    models?.dispose();
    await registry.release();
    restoreHttp();
  };
  if (text !== null) await send(text);
  const readTranscriptSources = () => ({ agentState: structuredClone(readState()), rows: readEngineTranscriptRows([...closedTranscript, ...written], drafts) });
  return {
    send, sendWhileBusy, refusedInputs: () => [...refused.values()],
    async answer(answer, feedback) {
      const { requestId: id, nativeChoice } = await readAnswer(readState, answer);
      const response = nativeChoice
        ? { id, nativeChoice: { ...nativeChoice, ...(feedback === undefined ? {} : { feedback }) } }
        : { id, approved: answer !== 'denied' && answer !== 'abort', decision: answer };
      const result = homeSession ? await homeSession.client.rpcHandlerManager.handleRequest({
        method: `${homeSession.client.sessionId}:permission`, callerAuthority: 'present_user', params: response,
        // Home stamps who answers.
        authorization: { kind: 'session.permission.respond', sessionId: homeSession.client.sessionId,
          actor: { kind: 'accountUser', accountId: homeSession.client.ownAccountId!, relationship: 'owner' } },
      })
        : await rpc.handlers.get('permission')!(response);
      if ((result as { ok?: boolean })?.ok === false) throw new Error(`The answer was refused: ${JSON.stringify(result)}`);
      answered++;
    },
    get working() { return turnOpen; },
    get openAsks() { return countOpenAsks(readState()); },
    get pendingAsks() { return readState().requests ?? {}; },
    get asked() { return answered + countOpenAsks(readState()); },
    stop: async () => { await stopTurn!(); },
    async stopSession() {
      return await rpc.handlers.get(RPC_METHODS.KILL_SESSION)!({});
    },
    async applyConnectedServiceAuthGeneration(request) {
      const result = await rpc.handlers.get(SESSION_RPC_METHODS.SESSION_CONNECTED_SERVICE_AUTH_APPLY_GENERATION)!(request);
      return SessionConnectedServiceAuthApplyGenerationResponseV1Schema.parse(result);
    },
    async stopNativeSubagent(toolId) {
      const result = await rpc.handlers.get(SESSION_RPC_METHODS.SESSION_NATIVE_SUBAGENT_CONTROL)!({
        toolId, command: { kind: 'stop' },
      });
      return NativeSubagentControlResultV1Schema.parse(result);
    },
    async reopen(message: string | null, launch?: Partial<Pick<SimulatedEngine, 'cwd' | 'env'>>) {
      await close();
      const metadata = session.getMetadataSnapshot() as Metadata;
      return await openSession({ ...engine, ...launch }, message, metadata, undefined, undefined, permissionMode, [...closedTranscript, ...written], structuredClone(readState()), providerHandoff, teamBinding);
    },
    shown: () => JSON.stringify(written.filter(row => !(row instanceof EngineAppInputRow))),
    readOutcomes: () => outcomes.slice(),
    readMetadata: () => session.getMetadataSnapshot(),
    readSessionClient: () => Object.assign(session, {
      getActiveTurnAdmissionWitness: () => {
        const witness = operations.readActiveTurnAdmissionWitness?.();
        return witness ? { ...witness, agentStartCaller: { kind: 'session' as const, sessionId: session.sessionId, starterDepth: 0, turnDepth: 0 } } : null;
      },
    }) as ApiSessionClient & import('@/mcp/startHappyServer').HappyMcpSessionClient,
    readMetadataWrites: () => metadataWrites.slice(),
    endRuntime: () => close({ kind: 'exit', code: 0 }),
    readRefusals: () => [...refused.values()],
    readInputRefusalIssue() {
      const outcome = inputRefusal && normalizeHostProviderInputOutcome(inputRefusal);
      return outcome ? projectSessionProviderInputRuntimeIssue(outcome, Date.now()) : undefined;
    },
    readTranscriptSources,
    readAppTranscriptSources: readTranscriptSources,
    async answerQuestions(answer) {
      const { requestId: id } = await readAnswer(readState, 'approved');
      const response = answer === null ? { approved: false }
        : { approved: true, ...readQuestionFormAnswer(readState().requests![id]!, answer) };
      const result = await rpc.handlers.get('session.user_action.answer')!({ id, ...response });
      if ((result as { ok?: boolean })?.ok === false) throw new Error(`The answer was refused: ${JSON.stringify(result)}`);
      answered++;
    },
    updateMetadata: (update, options) => session.updateMetadata(update, options),
    async startPlan(choiceId, responder = 'owner') {
      const [id, request] = await vi.waitFor(() => {
        const pending = Object.entries(readState().requests ?? {}).find(([, ask]) => ask.tool === 'ExitPlanMode');
        if (!pending) throw new Error('Claude has not asked to start the plan');
        return pending;
      });
      const result = await rpc.handlers.get('session.permission.respond')!(
        choiceId ? { id, nativeChoice: { requirementId: request.nativeChoices!.requirementId, choiceId } }
          : { id, approved: true },
        responder === 'owner' ? undefined : {
          authorization: { kind: 'session.permission.respond', sessionId: session.sessionId,
            actor: { kind: 'accountUser', accountId: 'account-other', relationship: responder } },
          signal: new AbortController().signal,
        },
      );
      expect(result).toBeUndefined();
      answered++;
    },
    async answerNativeChoice(choiceId) {
      const { id, requirementId } = await vi.waitFor(() => {
        for (const [id, { nativeChoices }] of Object.entries(readState().requests ?? {})) {
          if (nativeChoices?.choices.some(choice => choice.id === choiceId)) {
            return { id, requirementId: nativeChoices.requirementId };
          }
        }
        throw new Error(`The App does not offer ${choiceId}`);
      });
      const result = await rpc.handlers.get('permission')!({ id, nativeChoice: { requirementId, choiceId } });
      if ((result as { ok?: boolean })?.ok === false) throw new Error(`The answer was refused: ${JSON.stringify(result)}`);
      answered++;
    },
    updateConfiguration: update => operations.updateSessionRuntimeConfig(update),
    async setGoal(...args) {
      if (!operations.setGoal) throw new Error('The engine has no native Goal control');
      return operations.setGoal(...args);
    },
    async openTerminal() {
      if (!operations.prepareTerminalPresentation) throw new Error('The engine has no terminal presentation');
      await operations.prepareTerminalPresentation();
    },
    chooseMode: async (modeId, updatedAt = Date.now()) => {
      const result = await state.engine.writeHappierField({
        sessionId: session.sessionId,
        fieldId: 'intent.acpSessionMode',
        value: { v: 1, modeId: modeId || null, updatedAt },
        reason: 'user-mutation',
        metadataReason: 'ui-acp-session-mode',
      });
      if (!result.ok) throw new Error(`Session state metadata update failed: ${result.reason}`);
    },
    choosePermission: async (permissionMode, updatedAt = Date.now()) => {
      const result = await state.engine.writeHappierField({
        sessionId: session.sessionId,
        fieldId: 'intent.permissionMode',
        value: { v: 1, permissionMode, updatedAt },
        reason: 'user-mutation',
        metadataReason: 'ui-permission-mode',
      });
      if (!result.ok) throw new Error(`Session state metadata update failed: ${result.reason}`);
    },
    chooseTeamModel: async (selection, model) => {
      const modelChange = { selection, selectedModelOptions: model.modelOptions ?? null };
      await session.updateMetadata(createModelIntentV2MetadataCasCandidate(modelChange).update);
    },
    chooseEffort: async effort => {
      const updatedAt = Date.now();
      await session.updateMetadata(metadata => metadata && applySessionConfigOptionOverridesToMetadata(metadata,
        { v: 1, updatedAt, overrides: { [engine.effortOption]: { value: effort, updatedAt } } }));
    },
    shownChoice() {
      const metadata = session.getMetadataSnapshot() as Metadata;
      const model = metadata.sessionModelsV1?.currentModelId ?? null;
      const configOptions = findCurrentSessionModel(metadata.sessionModelsV1)?.modelOptions ?? null;
      const control = computeSessionConfigOptionControlsFromOverride({ agentId: agent.id, configOptions, modelScope: { modelId: model ?? '', activeMetadata: metadata },
        overrides: resolveSessionConfigOptionOverridesFromMetadata({ metadata, configOptions }) })?.find(({ option }) => option.id === engine.effortOption);
      return { model, effort: control?.option.currentValue ?? null };
    },
    outcome: () => vi.waitFor(() => {
      if (outcomes.length <= read || isTurnInFlight() || queue.messageQueue.size()) throw new Error('The turn is still running');
      read = outcomes.length;
      return outcomes.at(-1)!;
    }, { timeout: 5_000 }),
    readActiveTurnAdmissionWitness: () => operations.readActiveTurnAdmissionWitness?.() ?? null,
    dispose: close,
  };
}

/** What the host resolves for a Run of this Agent; plugin discovery on disk is the one step a simulated engine skips. */
export async function resolveRunEngine(engine: SimulatedEngine, observeRunMessage?: ExecutionRunHostRuntimeMessageHandler) {
  const { agent, pluginId, backend, contributions } = readAgent(engine);
  const runtimeAuthority = snapshotActivatedPluginRuntimeAuthority(pluginReloadController.getState().activeRegistry, pluginId)
    ?? engine.runtimeAuthority;
  const runtimeOwner = resolveBackendRuntimeOwner({ backend, agent, runnerAgentSessionRuntimeSource: true, manifestOnlyPluginRuntime: false });
  const executionSurfaces = createEmptyBackendExecutionSurfaces();
  const configured = await readConfigured(engine);
  const engineAdapter = await resolveBackendRuntimeCore({
    backend, agent, executionSurfaces, runtimeOwner, runtimeRegistry: null, nativeAgentRuntime: engine.runtime,
    ...(configured ? { startupRuntimeDescriptorV1: configured.runtimeDescriptorV1, nativeAgentSessionCapabilities: configured.sessionCapabilities,
      nativeAgentSessionProjection: configured.sessionProjection, nativeAgentAcpRuntimeDefinition: configured.runtimeDefinition,
      resolveNativeAgentAcpHostLaunch: configured.resolveHostLaunch } : {}),
    createNativeAgentInvocationServices: services(engine),
    ...(engine.sessionPlan?.externalSessionHostOperations
      ? { externalSessionHostOperations: engine.sessionPlan.externalSessionHostOperations } : {}),
    nativeAgentRuntimeIdentity: { pluginId, pluginVersion: '0.0.0', agentId: agent.id,
      localAgentId: agent.identity?.localId ?? agent.id, occurrenceId: 'engine-test', isCurrent: () => true,
      sourceCustody: { kind: 'bundled_first_party', packagedRuntime: { kind: 'source_declaration', packageName: pluginId } },
      ...(runtimeAuthority ? { runtimeAuthority } : {}) },
  });
  if (!engineAdapter) throw new Error(`The host cannot run Agent '${engine.agentId}'`);
  const observedAdapter = observeRunMessage ? {
    ...engineAdapter,
    runtimeCore: {
      ...engineAdapter.runtimeCore,
      createExecutionRunBackend(options: Parameters<typeof engineAdapter.runtimeCore.createExecutionRunBackend>[0]) {
        const run = engineAdapter.runtimeCore.createExecutionRunBackend(options);
        run?.subscribeMessages(observeRunMessage);
        return run;
      },
    },
  } : engineAdapter;
  const resolution: EngineAdapterResolution = { backendId: backend.id, agentId: agent.id, provenance: 'first_party', runtimeOwner,
    backend, agent, engineAdapter: observedAdapter, executionSurfaces, diagnostics: [] };
  const profileCatalog = buildExecutionRunProfileCatalog();
  const engineRegistry = { contributions, resolveExecutionRunProfileCatalog: async () => profileCatalog,
    resolveForBackendId: async () => resolution, resolveForAgentTarget: async () => resolution,
    resolveExecutionSurfaces: async () => executionSurfaces } as unknown as ResolvedCliEngineRegistry;
  return { agent, profileCatalog, engineRegistry };
}

function readQuestionFormAnswer(
  request: NonNullable<AgentState['requests']>[string],
  answer: readonly string[] | PersonQuestionForm,
): PersonQuestionForm {
  if ('answers' in answer) return answer;
  const labels = answer;
  const { questions } = buildAgentRequestSemanticSummary({
    kind: 'user_action', toolName: request.tool, toolInput: request.arguments, questionV1: request.questionV1,
  });
  if (questions.length !== labels.length) throw new Error(`Expected ${labels.length} questions, found ${questions.length}`);
  const answers = Object.fromEntries(questions.map((question, index) => {
    const choice = question.choices.find(({ label }) => label === labels[index]);
    if (!choice) throw new Error(`The person is not offered '${labels[index]}' for '${question.question}'`);
    return [question.answerKey, [choice.value]];
  }));
  return { answers };
}

/** The background Run path: the Run owner a person's or Workflow's start reaches, with the same declaration and plugin runtime. */
export async function startRun(
  engine: SimulatedEngine,
  text: string,
  runOptions?: Readonly<{ bounded?: true | 'resumable'; permissionMode?: Parameters<ExecutionRunHostBridge['start']>[0]['permissionMode']; observeMessage?: ExecutionRunHostRuntimeMessageHandler;
    allowedTools?: Parameters<ExecutionRunHostBridge['start']>[0]['allowedTools'];
    causalPermissionAuthority?: SessionInputCausalPermissionAuthorityV1;
    /** The Workflow whose step started the Run. */
    workflowRunId?: string;
    withoutApprovalTarget?: true;
    review?: true;
    /** The Home of the person who started it, which keeps their usage. */
    homeUrl?: string;
    provedStarter?: true;
    accountId?: string;
    requesterAccountId?: string;
    machineId?: string;
    sessionTitle?: true;
    voice?: true;
    resultContract?: Parameters<ExecutionRunHostBridge['start']>[0]['resultContract'];
    notifyParentOnCompletion?: boolean;
    delegatedByParent?: true;
    requestedBy?: Parameters<ExecutionRunHostBridge['start']>[0]['requestedBy'];
    tellLeadWhenQuietAfterMs?: number | null;
    attached?: ReturnType<typeof createRunParentSession>;
    exposeDrafts?: true;
    resolveComposerAttachmentForDispatch?: import('@/agent/runtime/turns/prepareSessionInputForProviderDispatch').ComposerAttachmentDispatchResolver;
    resolveSessionAttachment?: Parameters<typeof import('@/session/attachments/projectRawIngressSessionAttachmentsV1').projectRawIngressSessionAttachmentsV1>[0]['resolveSessionAttachment'];
    ioMode?: 'request_response' | 'streaming' }>,
) {
  const { agent, profileCatalog, engineRegistry } = await resolveRunEngine(engine, runOptions?.observeMessage);
  const asks = createAskStore();
  let answered = 0;
  const launchSecret = engine.launchSecret;
  const secretId = 'vendor-key';
  const displayName = 'Vendor key';
  const revision = 1;
  const accountId = runOptions?.accountId ?? 'fixture-account';
  const requesterAccountId = runOptions?.requesterAccountId ?? accountId;
  const machineId = runOptions?.machineId ?? ENGINE_MACHINE_ID;
  const homeUrl = runOptions?.homeUrl;
  const makeCredentials = (id: string): StoredCredentials => ({
    token: `e30.${Buffer.from(JSON.stringify({ sub: id })).toString('base64url')}.signature`, encryption: null,
  });
  const attribution = { serverId: configuration.activeServerId, accountId: requesterAccountId, machineId,
    installationId: 'engine-installation' };
  const authorization = homeUrl && requesterAccountId !== accountId ? (() => {
    // The test Home authenticates synthetic tokens. Carry the admission it issued across the real Run bridge.
    const admitted = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'fixture-admission', binding: {
      accountId: requesterAccountId, custodianAccountId: accountId, authentication: { kind: 'account', tokenEpoch: 0 },
      accountEncryptionMode: 'plain', serverIdentityId: 'fixture-home', machineId, installationId: attribution.installationId,
      actionId: 'execution.run.start', admittedMachineRole: 'use', requestId: 'fixture-request',
      requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId },
    } });
    const credentials = makeCredentials(requesterAccountId);
    const isCurrent = async () => true;
    const context: RequesterAccountActionTransportContext = { authorization: admitted, credentials, isCurrent,
      serverHttpBaseUrl: homeUrl, resolveEncryption: createRequesterEncryptionResolver(credentials, 'fixture-home', isCurrent) };
    const projection = { accountId: requesterAccountId, serverId: attribution.serverId, accountEncryptionMode: 'plain' as const, isCurrent };
    Object.defineProperty(projection, requesterActionContext, { value: context });
    Object.defineProperty(admitted, 'requesterAccountProjection', { value: projection });
    return admitted;
  })() : undefined;
  const accountSnapshot = { source: 'network' as const, settings: accountSettingsParse({}), settingsVersion: 1, loadedAtMs: 1,
    settingsSecretsReadKeys: [], savedSecretCatalogState: 'ready' as const, savedSecretResources: [],
    mcpServerCatalog: { status: 'ready' as const, authority: 'active' as const, revision: 1, diagnostics: [], catalog: { v: 1 as const, servers: [], bindings: [] } } };
  const signIn = homeUrl ? ((credentials: StoredCredentials) => {
    const snapshot = { ...accountSnapshot,
      scopeKey: resolveAccountSettingsScopeKey(credentials) };
    const operation = createInvocationSavedSecretOperationContextV1({ credentials, snapshot, serverHttpBaseUrl: homeUrl, isCurrent: async () => true });
    return { resolveAccountSettingsSnapshot: Object.assign(async () => snapshot, { readOperationContext: () => operation }) };
  })(makeCredentials(accountId)) : {};
  const drafts = new Map<string, unknown>();
  const toolMaps: TranscriptDispatchToolMaps = {
    toolCallCanonicalNameByProviderAndId: new Map(),
    permissionToolCallRawInputByProviderAndId: new Map(),
    toolCallInputByProviderAndId: new Map(),
  };
  const openHost = (written: unknown[], runtimeAccountId = accountId) => new ExecutionRunHostBridge({ ...signIn, parentProvider: agent.id as never, cwd: engine.cwd, runtimeAccountId,
    sendAcp: async (provider, body, options) => {
      const { normalizedBody } = prepareAcpTranscriptDispatch({
        ...toolMaps, provider, body, source: options?.toolNormalizationSource, meta: options?.meta, localId: options?.localId,
      });
      written.push([provider, normalizedBody, options]);
    },
    onDetachedRunTranscriptChanged: async changedRunId => {
      const retained = await readRetainedExecutionRunTranscript(changedRunId);
      for (const row of retained?.messages ?? []) {
        if (row.content.t !== 'plain' || !row.content.v || typeof row.content.v !== 'object') continue;
        const envelope = row.content.v as { role?: unknown; content?: unknown; meta?: Record<string, unknown> };
        if (envelope.role !== 'agent' || !envelope.content || typeof envelope.content !== 'object') continue;
        const content = envelope.content as { type?: unknown; agentId?: unknown; data?: unknown };
        if (content.type !== 'acp' || typeof content.agentId !== 'string' || !content.data || typeof content.data !== 'object') continue;
        const localId = row.localId ?? row.id;
        const body = content.data as Record<string, unknown>;
        const sidechainId = host.getPublic(changedRunId)?.sidechainId;
        const projectedBody = sidechainId && typeof body.sidechainId !== 'string'
          ? { ...body, sidechainId }
          : body;
        const projected: unknown[] = [content.agentId, projectedBody, { localId, ...(envelope.meta ? { meta: envelope.meta } : {}) }];
        const existing = written.findIndex(value => readEngineRowLocalId(value) === localId);
        if (existing === -1) written.push(projected);
        else written[existing] = projected;
      }
    },
    ...(runOptions?.exposeDrafts ? { streamedTranscriptSession: {
      sendAgentMessageEphemeral: async (provider, body, opts) => {
        drafts.set(opts.localId, [provider, body, opts]);
        return { accepted: true as const, epoch: 0 };
      },
      enqueueAgentMessageCommitted: async (provider, body, opts) => {
        if (opts?.localId) drafts.delete(opts.localId);
        return { persisted: true, delivered: true, committedSequence: written.push([provider, body, opts]) };
      },
    } } : {}),
    ...(session && permissionHandler ? { getPermissionRequestStore: readAskStore, sessionInteractionHost: {
      session, machineId, permissionHandler, readOwnerAccountCredentials: async () => makeCredentials(accountId),
      resolveComposerAttachmentForDispatch: runOptions?.resolveComposerAttachmentForDispatch,
      resolveSessionAttachment: runOptions?.resolveSessionAttachment,
      readAppliedChildSelection: async () => ({ status: 'applied' as const,
        backendTarget: { kind: 'builtInAgent' as const, agentId: agent.id }, modelId: engine.model, connectedServices: null }),
    } } : {}),
    resolveExecutionRunProfileCatalog: async () => ({ profileCatalog, engineRegistry }),
    resolveRunReportPolicy: async () => ({ preset: 'important' }),
    ...(launchSecret ? { resolveAccountSettingsSnapshot: async () => ({
      ...accountSnapshot,
      savedSecretResources: [{
        resourceId: secretId, ownerAccountId: accountId, displayName, kind: 'apiKey',
        encryptionMode: 'plain', revision, materialStatus: 'ready',
        storedContent: sealSavedSecretResourceStoredContentV1({
          resourceId: secretId, mode: 'plain', content: { v: 1, name: displayName, kind: 'apiKey', value: launchSecret.value },
        }),
      }],
    }) } : {}),
  });
  const session = runOptions?.attached?.session;
  const permissionHandler = runOptions?.attached?.permissionHandler;
  const readAskState = () => session ? session.getAgentStateSnapshot() ?? {} : asks.read();
  const readAskStore = () => runOptions?.attached?.getStore() ?? asks.store;
  let inputs = 0;
  const nextInput = () => `input-${++inputs}`;
  const written: unknown[] = [];
  const host = openHost(written);
  const startsWithPendingInput = session !== undefined && !runOptions?.bounded;
  const { runId } = await host.start({ localInputId: nextInput(), sessionId: session?.sessionId ?? null, admittedAccountId: requesterAccountId,
    ...(runOptions?.sessionTitle
      ? { intent: 'task', intentInput: { taskId: 'session_title', input: { userText: text, currentTitle: null } } } as const
      : runOptions?.review ? { intent: 'review',
        // The scripted vendor stands in for the selected Agent's native model catalog.
        readNativeOfferedModel: async () => ({ id: engine.model, name: engine.model }),
        preparedReviewScmScope: await resolveReviewScmScope({ cwd: engine.cwd, registry: createTestGitScmBackendRegistry() }),
        // Isolate the Run's read-only policy from the independently tested Role ceiling.
        resolvedRole: resolveExecutionRunRoleV1({ roleId: 'reviewer', accountRoleOverrides: {
          status: 'ready', overrides: { reviewer: { roleId: 'reviewer', workspaceWrites: 'allow' } },
        } }),
      } as const : runOptions?.voice ? { intent: 'voice_agent', chatModelId: engine.model, commitModelId: engine.model } as const
        : { intent: 'agent' } as const),
    modelSelection: null, modelId: engine.model,
    ...(engine.workspaceWrites ? { roleId: 'reviewer', resolvedRole: resolveExecutionRunRoleV1({
      roleId: 'reviewer', accountRoleOverrides: { status: 'ready', overrides: {} },
    }) } : {}),
    backendTarget: engine.configuredAcp ? { kind: 'configuredAcpBackend', backendId: engine.configuredAcp.id } : { kind: 'builtInAgent', agentId: agent.id as never }, instructions: text, permissionMode: runOptions?.permissionMode ?? 'default', sessionConfigOptionOverrides: options(engine),
    ...(runOptions?.bounded
      ? { retentionPolicy: runOptions.bounded === 'resumable' ? 'resumable' : 'ephemeral', runClass: 'bounded' } as const
      : { retentionPolicy: 'resumable', runClass: 'long_lived' } as const),
    ...(startsWithPendingInput ? { initialInput: { kind: 'deferred_session_pending' as const } } : {}),
    ...(runOptions?.causalPermissionAuthority ? { causalPermissionAuthority: runOptions.causalPermissionAuthority } : {}),
    ...(runOptions?.resultContract ? { resultContract: runOptions.resultContract } : {}),
    allowedTools: runOptions?.allowedTools,
    acpSessionModeId: engine.acpSessionModeId,
    notifyParentOnCompletion: runOptions?.notifyParentOnCompletion,
    requestedBy: runOptions?.requestedBy,
    ...(runOptions?.tellLeadWhenQuietAfterMs !== undefined ? { tellLeadWhenQuietAfterMs: runOptions.tellLeadWhenQuietAfterMs } : {}),
    ...(runOptions?.delegatedByParent && session ? { intent: 'delegate' as const, launchOrigin: { kind: 'session' as const, sessionId: session.sessionId } } : {}),
    ioMode: runOptions?.ioMode ?? 'request_response',
    ...(homeUrl || runOptions?.provedStarter ? { requesterWorkAttributionV1: attribution } : {}),
    // The guest explicitly starts with no Connected Account defaults.
    ...(authorization ? { requesterExecutionAuthorization: authorization, connectedServices: null } : {}),
    ...(runOptions?.workflowRunId ? { workflowRunId: runOptions.workflowRunId } : {}),
    ...(launchSecret ? { secretReferenceOverlay: { v: 1, bindings: {
      [launchSecret.name]: { ref: `happier:shared-secret:v1:${secretId}`, revision },
    } } } : {}),
    ...(!runOptions?.withoutApprovalTarget ? { getPermissionRequestStore: readAskStore } : {}) }).catch(async error => {
    await host.dispose();
    throw error;
  });
  if (startsWithPendingInput) {
    // This send comes from the person who started the Run and carries its admitted mode.
    const admittedMode = executionRunPermissionIntentV1(runOptions?.permissionMode ?? 'default');
    const result = await host.send(runId, { message: text, localInputId: nextInput(), permissionRequestStore: readAskStore(),
      causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: admittedMode },
      effectiveCallerPermissionMode: admittedMode,
    });
    if (!result.ok) {
      await host.dispose();
      throw new Error(`Attached Run could not start: ${JSON.stringify(result)}`);
    }
  }
  const conversation = converse(host, written);
  const appParams = (manager: ExecutionRunHostBridge): Parameters<typeof createExecutionRunRpcActionDeps>[0] => ({
    manager, context: { sessionId: session?.sessionId ?? null, cwd: engine.cwd },
    isExecutionRunsEnabled: () => true,
    policy: { boundedTimeoutMs: null, reviewBoundedTimeoutMs: null, maxTurns: null,
      allowIoModes: new Set(['streaming', 'request_response']) },
  });
  const createApp = (manager: ExecutionRunHostBridge) => createExecutionRunRpcActionDeps(appParams(manager));
  const appScope = session?.sessionId ?? null;
  const appOptions = { requesterWorkAttributionV1: attribution };
  const waitForAppRunAction = (request: Omit<Parameters<typeof app.executionRunWait>[1], 'runId'>) =>
    createExecutionRunRpcActionExecutor(appParams(host)).execute('execution.run.wait', { runId, ...request },
      { surface: 'rpc', authority: 'present_user', defaultSessionId: appScope ?? undefined, ...appOptions });
  const app = createApp(host);
  type TranscriptReaderOptions = { accountId?: string; beforeSeq?: number; omitRequester?: true };
  const readAppTranscript = (options?: TranscriptReaderOptions, action = app) => (
    action.executionRunGet(appScope, { runId, transcript: { beforeSeq: options?.beforeSeq } }, options?.omitRequester
      ? {} : { requesterWorkAttributionV1: { ...attribution, accountId: options?.accountId ?? requesterAccountId } })
  );
  return Object.assign(conversation, { readRun: () => host.getPublic(runId),
    sendAdmittedInput: (message: string, admittedPermissionCeiling: SessionInputCausalPermissionAuthorityV1['admittedPermissionCeiling']) =>
      host.send(runId, { message, localInputId: nextInput(), causalPermissionAuthority: {
        kind: 'admittedSessionInputV1', admittedPermissionCeiling,
      } }),
    readAppRunList: (request: ExecutionRunListRequest) => app.executionRunList!(appScope, request, appOptions),
    readAppRun: (waitForInputId?: string) => app.executionRunGet(appScope, { runId, waitForInputId }, appOptions),
    waitForAppRun: () => app.executionRunWait(appScope, { runId }, appOptions),
    waitForAppRunAction,
    readAppTranscript,
    readAppTranscriptAfterHostExit: async (options?: TranscriptReaderOptions, installedAccount?: string) => {
      await host.dispose();
      const next = openHost([], installedAccount);
      try {
        return await readAppTranscript(options, createApp(next));
      } finally {
        await next.dispose();
      }
    },
    deleteAppRun: () => host.deleteForRequest(runId, attribution, undefined),
    takeParentWorkerUpdate: () => session ? host.takeWorkerUpdate(session.sessionId, new AbortController().signal) : null,
    sendAppRun: (message: string, resume?: true, busy?: Pick<ExecutionRunSendRequest, 'delivery' | 'structuredInput' | 'localInputId'>,
      causalPermissionAuthority?: SessionInputCausalPermissionAuthorityV1) =>
      app.detachedExecutionRunSend!(appScope, { runId, message, ...(busy ?? { localInputId: nextInput() }), ...(resume ? { resume } : {}) },
        { ...appOptions, causalPermissionAuthority }),
    stopAppResponse: (input: { runId: string; occurrenceId: string; turnId: string }) =>
      app.executionRunCancelTurn!(appScope, input, appOptions),
    stopAppRun: () => app.executionRunStop!(appScope, { runId }, appOptions),
    readUsage: async () => (await projectExecutionRunGetResponse(host.get(runId)!, {}, host)).usage,
    readRunResponse: () => projectExecutionRunGetResponse(host.get(runId)!, {}, host),
    readRunAgentState: readAskState,
    readRunTranscriptSources: conversation.readAppTranscriptSources,
    stopRun: () => host.stop(runId),
    releaseCompletedWorkflowRuns: (workflowRunId: string, ownerAccountId: string) =>
      host.releaseCompletedWorkflowRuns(workflowRunId, ownerAccountId),
    waitForRunTerminal: () => host.waitForTerminal(runId),
    recoverAfterHostLoss: async () => {
      const rows: unknown[] = [];
      const next = openHost(rows);
      await next.recoverRetainedRuns();
      return Object.assign(converse(next, rows), {
        readRun: () => next.getPublic(runId),
        sendOrdinaryInput: async (message: string) => next.send(runId, { message, localInputId: nextInput() }),
      });
    },
    reopenAfterHostExit: async (message: string) => {
      await host.dispose();
      const rows: unknown[] = [];
      const next = openHost(rows);
      await next.recoverRetainedRuns();
      const reopened = converse(next, rows);
      try {
        await reopened.send(message);
        return Object.assign(reopened, {
          readRun: () => next.getPublic(runId),
          readAppTranscript: () => readAppTranscript(undefined, createApp(next)),
        });
      } catch (error) {
        await reopened.dispose();
        throw error;
      }
    },
  });

  function converse(host: ExecutionRunHostBridge, written: readonly unknown[], retainedRows: readonly unknown[] = []): EngineConversation {
    const send = async (message: string, options: Partial<Parameters<typeof host.send>[1]> = { localInputId: nextInput() }) => {
      const result = await host.send(runId, { message, ...options });
      if (!result.ok) throw new Error(`${result.errorCode}: ${result.error}`, { cause: result.failureCause });
    };
    const readTurn = () => {
      const run = host.getPublic(runId);
      return { run, turn: run?.inputTurns?.current ?? run?.inputTurns?.last };
    };
    // A resumed Run counts its turns from one again.
    const turnKey = (run: NonNullable<ReturnType<typeof readTurn>['run']>, turn: { turnId: string }) => `${run.inputTurns!.occurrenceId}:${turn.turnId}`;
    const reported = new Set<string>();
    const conversation: EngineConversation = {
      // A Run that ended, for example at a usage limit, is taken up again by its next message.
      send: text => send(text, { localInputId: nextInput(), ...(host.getPublic(runId)?.status === 'running' ? {} : { resume: true }) }),
      sendWhileBusy: (text, choice) => send(text, choice ? { delivery: RUN_CHOICE[choice] } : {}),
      async answerQuestions(answer) {
        const { requestId } = await readAnswer(readAskState, 'approved');
        const response = answer === null ? { approved: false }
          : readQuestionFormAnswer(readAskState().requests![requestId]!, answer);
        const result = await host.completePermissionRequest(runId, { requestId, ...response },
          { kind: 'accountUser', relationship: 'owner', accountId: 'engine-test-person' });
        if (!result.ok) throw new Error(`The answer was refused: ${result.errorCode}`);
        answered++;
      },
      async answer(answer, feedback) {
        const { requestId, nativeChoice } = await readAnswer(readAskState, answer);
        if (answer === 'approved_for_session' && !nativeChoice) {
          throw new Error('The background Run does not offer a session approval choice');
        }
        const response = nativeChoice
          ? { nativeChoice: { ...nativeChoice, ...(feedback === undefined ? {} : { feedback }) } }
          : { approved: answer === 'approved' };
        const result = runOptions?.attached
          ? await runOptions.attached.rpc.handlers.get('session.permission.respond')!({ id: requestId, ...response }) as PermissionRespondRpcResult
          : await host.completePermissionRequest(runId, { requestId, ...response },
            { kind: 'accountUser', relationship: 'owner', accountId: 'engine-test-person' });
        if (result?.ok === false) throw new Error(`The answer was refused: ${result.errorCode}`);
        answered++;
      },
      get working() { return host.getPublic(runId)?.turnInFlight === true; },
      get openAsks() { return countOpenAsks(readAskState()); },
      get pendingAsks() { return readAskState().requests ?? {}; },
      get asked() { return answered + countOpenAsks(readAskState()); },
      async stop() {
        const { run, turn } = readTurn();
        if (!run?.inputTurns || !turn) throw new Error('No turn is running');
        const result = await host.cancelCurrentTurn(runId, { occurrenceId: run.inputTurns.occurrenceId, turnId: turn.turnId });
        if (!result.ok) throw new Error(`Stop was refused: ${JSON.stringify(result)}`);
      },
      async reopen(text) {
        await host.stop(runId);
        await host.dispose();
        // Another process of the computer knows this Run only from what was stored.
        const rows: unknown[] = [];
        const next = openHost(rows);
        await next.recoverRetainedRuns();
        const reopened = converse(next, rows, [...retainedRows, ...written]);
        if (text !== null) await reopened.send(text);
        return reopened;
      },
      shown: () => JSON.stringify([written, host.getPublic(runId)]),
      readAppTranscriptSources: () => ({
        rows: readEngineTranscriptRows([...retainedRows, ...written, ...(runOptions?.attached?.transcript ?? [])], drafts),
        agentState: readAskState(), sidechainId: host.getPublic(runId)?.sidechainId,
      }),
      shownChoice() {
        // As the App names them: the model the Run was launched with before the one asked for, and the effort it was started with.
        const { resolvedSelection, requestedConfiguration } = host.getPublic(runId) ?? {};
        return { model: resolvedSelection?.modelSelection?.modelId ?? resolvedSelection?.modelId ?? requestedConfiguration?.modelId ?? null,
          effort: requestedConfiguration?.reasoningEffort ?? null };
      },
      outcome: () => vi.waitFor(() => {
        const { run, turn } = readTurn();
        if (!run) throw new Error('The Run is gone');
        if (run.lifecycle?.state === 'recovering') throw new Error('The Run is still being closed');
        if (run.status === 'running' && (!turn || turn.state === 'active' || reported.has(turnKey(run, turn)))) throw new Error('The turn is still running');
        if (turn) reported.add(turnKey(run, turn));
        const state = turn && turn.state !== 'active' ? turn.state : run.status === 'cancelled' ? 'cancelled' : 'failed';
        return { status: state, reason: turn?.error?.message ?? run.error?.message ?? '' };
      }, { timeout: 5_000 }),
      dispose: () => host.dispose(),
    };
    return conversation;
  }
}

type NativeCall = (...input: unknown[]) => unknown;

/** Observe publications on the real runtime before a Session or Run host projects them. */
export const withRuntimeObserver = (
  engine: SimulatedEngine,
  observe: (event: AgentSessionRuntimeEvent, watch: AgentSessionRuntime['watch']) => void,
) =>
  withConversationCall(engine, 'watch', watch => listener => watch((event: Parameters<typeof observe>[0]) => {
    observe(event, watch as AgentSessionRuntime['watch']);
    (listener as Parameters<AgentSessionRuntime['watch']>[0])(event);
  }));

/** The same engine, whose conversations throw when the host closes them. */
export const withFailingClose = (engine: SimulatedEngine, onFailed: () => void) => withConversationCall(engine, 'dispose', close => async (...input) => {
  await close(...input);
  onFailed();
  throw new Error('The engine could not clean up');
});

/** The same engine, which takes nothing into its running turn for now and says so, as an Agent that waits for an answer can. */
export const withRefusedSteers = (engine: SimulatedEngine, onRefused: () => void) => withConversationCall(engine, 'send', send => async (...input) => {
  if ((input[0] as AgentSessionSendRequest).delivery.kind !== 'steer') return await send(...input);
  onRefused();
  return { status: 'rejected', retryable: true, diagnostic: { code: 'fixture_steer_refused', severity: 'warning' } };
});

/** The audit's scripted vendor loses its second send response before publishing any turn events, without exiting. */
export function withLostSecondSendResponse(engine: SimulatedEngine, received: (input: AgentSessionSendRequest) => void): SimulatedEngine {
  let sent = 0;
  return withConversationCall(engine, 'send', send => async (...args) => {
    received(args[0] as AgentSessionSendRequest);
    if (++sent === 2) throw new Error('socket hang up');
    return await send(...args);
  });
}

function withConversationCall(engine: SimulatedEngine, name: string, replace: (call: NativeCall) => NativeCall): SimulatedEngine {
  // The runtime objects are frozen, so the stand-in answers for them instead of wrapping them.
  const standIn = <T extends object>(target: T): T => new Proxy({} as T, { has: (_, key) => key in target, get(_, key) {
    const value: unknown = Reflect.get(target, key, target);
    if (typeof value !== 'function') return value;
    const call: NativeCall = value.bind(target);
    return key === name ? replace(call) : call;
  } });
  const sessions = engine.runtime.sessions!;
  return { ...engine, runtime: { ...engine.runtime, sessions: { ...sessions,
    open: new Proxy(sessions.open, {
      async apply(open, _receiver, input) {
        return standIn(await Reflect.apply(open, sessions, input));
      },
    }),
  } } as AgentRuntime };
}

/** Whether the Agent's own declaration says that a message can join its running turn. */
export const canSteer = async (engine: SimulatedEngine) => {
  const configured = await readConfigured(engine);
  const capabilities = configured?.sessionCapabilities ?? readAgentSessionCapabilities(readAgent(engine).agent.richDefinition?.definition);
  return capabilities?.delivery.includes('steer') === true;
};
