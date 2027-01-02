import { buildPlainArtifactRevisionFrameV1, encodeArtifactRevisionDetailsFrameV1 } from '@happier-dev/protocol/artifacts/artifactRevisionDetailsV1';
import type { ArtifactRevisionProvenanceV1 } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { configuration } from '@/configuration';
import {
  DEPLOYMENT_VERSION_START_ACTION_ID_V1,
  DEPLOYMENT_VERSION_STOP_ACTION_ID_V1,
} from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { REVIEW_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { serializeUsageCostUsd, usageMoneyFromNumber } from '@happier-dev/protocol/usage/usageMoney';
import { buildAutomationConversationOccurrenceEvidenceV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { ApprovalProfileV1Schema, EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID } from '@happier-dev/protocol/actions/approvalProfiles';
import { bindApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import { createTestWorkflowCoordinator as createWorkflowCoordinator } from './workflowCoordinator.testkit';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { runScmExecutable } from '@/testkit/scm/scmBackendContractFixtures';
import { createRunRepositoryAccounts, RUN_REPOSITORY, startRunRepositoryForge } from './runRepository.testkit';
import { installVitestRnShim } from '../../../../ui/sources/dev/vitestRnShim';

installVitestRnShim();

vi.mock('react-native-unistyles', async () => {
  const { createUnistylesRuntime } = await import('../../../../ui/sources/dev/testkit/runtime/unistylesRuntime');
  return createUnistylesRuntime();
});
vi.mock('@shopify/react-native-skia', async () => {
  const { createReactNativeSkiaMock } = await import('../../../../ui/sources/dev/testkit/mocks/reactNativeSkia');
  return createReactNativeSkiaMock();
});
vi.mock('expo-updates', async () => {
  const { createExpoUpdatesMock } = await import('../../../../ui/sources/dev/testkit/mocks/expoUpdates');
  return createExpoUpdatesMock();
});
// Load the real UI graph during collection, after its native boundaries are installed.
const { formatWorkflowRunOutcomeSentence, projectWorkflowInvocationRecovery } = await import('../../../../ui/sources/components/workflows/run/workflowRunDetailPresentation');
const { describeWorkflowRunProgress } = await import('../../../../ui/sources/components/workflows/presentation/workflowRunProgress');
const { resolveWorkflowRunProblemPresentation } = await import('../../../../ui/sources/components/workflows/presentation/workflowProblemPresentation');
const { t } = await import('../../../../ui/sources/text');
const resumeReasonRoute = vi.hoisted(() => ({
  runId: '', serverId: '', viewport: { width: 390, height: 844, scale: 1, fontScale: 1 },
}));
vi.mock('expo-router', async () => {
  const { createExpoRouterMock } = await import('../../../../ui/sources/dev/testkit/mocks/router');
  return createExpoRouterMock({
    params: () => ({ runId: resumeReasonRoute.runId, serverId: resumeReasonRoute.serverId }),
  }).module;
});
vi.mock('react-native', async () => {
  const { createReactNativeWebMock } = await import('../../../../ui/sources/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock({
    Dimensions: { get: () => resumeReasonRoute.viewport },
    useWindowDimensions: () => resumeReasonRoute.viewport,
  });
});
vi.mock('socket.io-client', async (importOriginal) => (await import(
  '../../../../ui/sources/dev/testkit/harness/serverAccountConnectionHarness'
)).createSocketIoClientBoundary(importOriginal));
const { configureConnectedServerSocketBoundary, restoreServerAccountForTest, setSocketInitialCurrentnessBoundary } =
  await import('../../../../ui/sources/dev/testkit/harness/serverAccountConnectionHarness');
const { createPlainAccountEncryptionCurrentnessFixture } =
  await import('../../../../ui/sources/dev/testkit/fixtures/accountEncryptionCurrentness');
const { createWorkflowActionHttpTransport } =
  await import('../../../../ui/sources/dev/testkit/fixtures/workflowActionHttpTransport');
const { AppPaneProvider } = await import('../../../../ui/sources/components/appShell/panes/AppPaneProvider');
const { ModalProvider } = await import('../../../../ui/sources/modal');
const { WorkflowRunScreen } = await import('../../../../ui/sources/components/workflows/screens/WorkflowRunScreen');
const { renderScreen } = await import('../../../../ui/sources/dev/testkit/render/renderScreen');
const { createElement, Fragment } = await import('react');
const { getStorage } = await import('../../../../ui/sources/sync/domains/state/storage');
const { workflowRunStoreKey } = await import('../../../../ui/sources/sync/store/domains/workflowRuns');

import { once } from 'node:events';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { createServer } from 'node:http';
import axios from 'axios';
import { x25519 } from '@noble/curves/ed25519';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sealAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { deriveAccountXWingDraft11PublicKey } from '@happier-dev/protocol/crypto/xWingDraft11';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { encryptWithDataKey, getRandomBytes } from '@/api/encryption';
import { createResourceDataKey } from '@/api/encryption/resourceDataKey';
import { createCliAccountScopedCryptoMaterialSnapshot } from '@/auth/accountScopedCryptoMaterial';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { logger } from '@/ui/logger';
import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import type { SessionInputWorkflowV2 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { deriveSessionMessageReplyReturnLocalIdV1, SessionMessageReplyAccountMutationV1Schema,
  SessionMessageReplyReadResultV1Schema, type SessionMessageReplyPublicationV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageReplyV1';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { MENTION_KIND_V1, buildMentionRefForKindV1 } from '@happier-dev/protocol/runtime/input/mentionRefV1';
import { formatInlineReferenceTokenV1 } from '@happier-dev/protocol/runtime/input/inlineReferenceTokenV1';
import { isTerminalWorkflowInvocationLifecycleV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { createSocketTransportAdapter, socketRpcCodec, type SocketRpcContent } from '@happier-dev/sync-client';
import { createApiSessionSocketStub, createAvailableSessionSpawnMachineSnapshot } from '@/testkit/backends/apiSessionSocketHarness';

const readinessMachineRpc = vi.hoisted(() => ({ callMachineRpc: vi.fn() }));
const readinessSockets = vi.hoisted(() => ({ connect: vi.fn() }));
const observationSockets = vi.hoisted(() => ({ connect: vi.fn() }));
vi.mock('@/api/session/sockets', async importOriginal => ({
  ...await importOriginal<typeof import('@/api/session/sockets')>(),
  createUserScopedSocketConnection: readinessSockets.connect,
  createSessionScopedSocketConnection: observationSockets.connect,
}));
import {
  ARTIFACT_PLAIN_DATA_KEY_MARKER,
  API_TOKEN_FULL_GRANT_V1,
  encodePlainArtifactStoredContent,
  AutomationStoredWorkflowDefinitionV2Schema,
  admitAgentStartV1,
  materializeWorkflowAcceptedSnapshotV1,
  formatWorkflowDefinitionRefV1,
  DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
  WORKFLOW_UNSETTLED_INVOCATION_LIFECYCLES_V1,
  openWorkflowProgressStoredEnvelopeV1,
  openWorkflowProgressSnapshotV1,
  openWorkflowAcceptedSnapshotStoredEnvelopeV1,
  parseWorkflowStoredContentEnvelopeV1,
  sealWorkflowAcceptedSnapshotStoredEnvelopeV1,
  sealWorkflowRunAcceptedEnvelopesV1,
  sealWorkflowCheckpointStoredEnvelopeV1,
  sealWorkflowProgressStoredEnvelopeV1,
  serializeWorkflowStoredContentEnvelopeV1,
  type JsonValue,
  type WorkflowExecutionCorrespondenceV1,
  type WorkflowProgressEnvelopeV1,
  type WorkflowDefinitionV1,
  type WorkflowMaterializedLeafV1,
  type WorkflowWorkspaceProgressV1,
  type WorkflowWorkspaceCreationIntentV1,
  type WorkflowRunEncryptionV1,
  type WorkflowActionLeafV1,
  deriveWorkflowSessionInputLocalIdV2,
  WorkflowRunHomeOriginInputV1Schema,
  accountSettingsParse,
  createActionExecutor,
  AutomationRunCauseSchema,
  AutomationSourceSelectorIdV1Schema,
  AutomationTriggerIdSchema,
  deriveAutomationOccurrenceKeyV1,
  deriveWorkflowDestinationsV1,
  ActionIdSchema,
  ActionDefinitionV1Schema,
  createWorkflowAccountRunActionOwner,
  createWorkflowActionExecutor,
  StrictJsonValueSchema,
  getActionSpec,
  FeaturesResponseSchema,
  zodSchemaToJsonSchemaObject,
  SessionInputAuthorityV2Schema,
  WorkflowDiscussionRoundProjectResultV1Schema,
  resolveBuiltinWorkflowDefinitionV1,
  buildBackendTargetKeyV2,
  type ActionExecutorDeps,
} from '@happier-dev/protocol';
import { buildAcpAgentMessageEnvelope } from '@/api/session/acpMessageEnvelope';
import type { DiscussionPromptContextEntryV1 } from '@happier-dev/protocol/sessions/messages/sessionInputPromptContextV1';
import type { WorkflowPromptContext } from './workflowPromptContext';
import { observeWorkflowSessionInputResult } from './stepExecution';
import { MAX_AUTOMATION_STORED_ENVELOPE_UTF8_BYTES } from '@happier-dev/protocol/automations/automationStoredContentEnvelopeV1';
import { WorkflowMachineCommandOutputV1Schema } from '@happier-dev/protocol/workflows/stepActionsV1';
import type { WorkflowRunDestinationWriteV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { bindAutomationWorkflowInputs, isWorkflowJsonObject, WorkflowInputResolutionError } from './input';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { createWorkflowDefinitionActions } from '@happier-dev/protocol/actions/executor/workflowDefinitions';
import { WorkflowActionOutputSchemasV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { createStablePluginNotificationsOwner } from '@/plugins/runtime/invocation/services/notifications';
import { resetActiveAccountSettingsSnapshotForTests,
  setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { notificationCatalogFixture } from '@/notifications/activity/activityNotification.testkit';
import { PromptLibraryCatalogKeyV1Schema, PromptLibraryRowsListResponseV1Schema } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { emptyPromptLibraryRecordV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';

import {
  createProductionWorkflowRunCoordinator,
  createWorkflowRunPushNotificationClient,
  DurableWorkflowCoordinatorStore,
  projectWorkflowTerminalCustodySettlement,
  projectWorkflowRootSettlementLifecycle,
  resolveWorkflowTriggerClaimSource,
  type WorkflowProductionExecutionDeps,
} from './production';
import { GITHUB_AUTOMATION_EVENT_LOCAL_IDS, normalizeGithubAutomationEvent } from '../../../../../packages/plugins/scm-github/src/githubAutomationEvents';
import { normalizeGithubRepositoryEventForAutomation } from '../../../../../packages/plugins/scm-github/src/observations/githubRepositoryEventNormalization';
import { normalizeGithubWebhookDelivery } from '../../../../../packages/plugins/scm-github/src/observations/githubWebhookNormalization';
import { normalizeBitbucketWebhookDelivery } from '../../../../../packages/plugins/scm-bitbucket/src/events';
import { normalizeGitlabWebhookDelivery } from '../../../../../packages/plugins/scm-gitlab/src/events';
import { capturedRepositoryPullRequestEvent } from '../../../../../packages/plugins/scm-github/src/observations/testkit/githubRepositoryPullRequestEvent.fixture';
import { createDeferred } from '@/testkit/async/deferred';
import { executeClaimedRun } from '@/daemon/automation/automationRunExecutor';
import { createAutomationClaimClient } from '@/daemon/automation/automationClaimClient';
import { AutomationV3WorkerClaimedRunSchema, AutomationV3WorkerFailRequestSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { AUTOMATION_CHECK_NOW_SUBJECT_KIND } from '@happier-dev/protocol/automations/automationSubjectV1';
import { createCredentialedWorkflowMaterializationHostV1 } from '@/session/actions/workflowMaterializationHost';
import { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { createRoleSourceReader } from '@/session/roles/roleSources';
import { resolveAutomationPollingConfig } from '@/daemon/automation/automationScheduler';
import { WORKFLOW_CANCEL_REQUESTED_ABORT_REASON, workflowInvocationKey } from './coordinator';
import { AgentStateRequestStore } from '@/agent/permissions/agentStateRequestStore';
import { publishServerHttpRuntimeOrigin } from '@/api/client/serverHttpBaseUrl';
import { createPlainWorkflowRunKeyCensusFixture, createWorkflowRunStorageTestkit } from './workflowRunStorage.testkit';
import { createCoordinatorWorkspaceResolver, prepareWorkflowAcceptedWorkspaceTarget } from './resolveWorkflowWorkspace';
import { buildWorkflowStepReportInstruction, createProductionWorkflowConversationOwner, createProductionWorkflowSessionStepExecutor, createWorkflowSessionStepExecutor } from './sessionStepExecutor';
import type { WorkflowRunStorageOperation } from './workflowRunStorageClient';
import { createWorkflowRunStorageClient } from './workflowRunStorageClient';
import { createWorkflowOriginContextInputPort } from '@/agent/runtime/session/contextOnly/workflowOriginInput';
import { DEFAULT_SESSION_AUTO_FOLLOW_PREFERENCES_V1, DEFAULT_SESSION_FOLLOW_CREATION_POLICIES_V1 } from '@happier-dev/protocol/sessions/follow/accountFollow';
import type { FollowPolicyV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowPolicyV1';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { ApprovalRequestV2Schema, type ApprovalRequestV2 } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { createHostApprovalOriginCurrentness } from '@/session/actions/approvals/hostOriginCurrentness';

import { buildWorkflowActionContext, resolveWorkflowSessionConversation, createWorkflowAcceptedAuthorizationCurrentness } from './daemonRuntime';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { toWorkflowClaimForCoordination } from './worker';
import { DiscussionAgentPostResponseV1Schema } from '@happier-dev/protocol/discussions/api';
import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';

const runId = '7be4d65c-d3b7-4868-a416-b18d9ee29c1c';
const accountId = 'account-1';
const machineId = 'machine-1';
// These custom HTTP boundaries never publish asynchronous changes. Control
// journeys use the shared storage testkit's notifying subscription instead.
const quietStorageChanges = () => ({ dispose: async () => {} });
const now = '2026-01-01T00:00:00.000Z';
function installReadinessSocket(content: SocketRpcContent) {
  readinessSockets.connect.mockImplementation(() => {
    const socket = createApiSessionSocketStub({ connected: true, emitWithAck: async (event, payload) => {
      expect(event).toBe(SOCKET_RPC_EVENTS.CALL);
      // The receiver is the Socket.IO boundary; exact target/currentness and
      // wire correlation remain owned by the real Machine RPC client.
      const call = payload as { method: string; params: unknown };
      const decoded = await socketRpcCodec.decodeRequestParams(content, call.params, call.method);
      const result = await readinessMachineRpc.callMachineRpc({
        method: call.method.slice(`${machineId}:`.length), request: decoded.params,
      });
      return { ok: true, result: await socketRpcCodec.encodeResponse(content, result, decoded.callId) };
    } });
    return { socket, transport: createSocketTransportAdapter(socket) };
  });
}

beforeEach(() => {
  // Only network and process launch are faked; the new existing-Session
  // readiness owner executes beneath these boundaries before input admission.
  let readySessionId = '';
  installReadinessSocket({ mode: 'plain' });
  vi.spyOn(axios, 'get').mockImplementation(async (url) => {
    if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
      mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
      recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' },
    } };
    if (url.endsWith(`/v1/machines/${machineId}`)) return { status: 200, data: {
      machine: { ...createAvailableSessionSpawnMachineSnapshot(machineId), storageMode: 'plain' },
    } };
    const id = /\/v2\/sessions\/([^/?]+)/.exec(url)?.[1];
    if (!id) throw new Error(`Unexpected readiness read: ${url}`);
    return { status: 200, data: { session: createSessionRecordFixture({ id, active: true,
      encryptionMode: 'plain', machineId, metadata: JSON.stringify({ machineId, path: '/repo',
        claudeSessionId: 'native-session', runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} },
      }) }) } };
  });
  vi.spyOn(axios, 'post').mockImplementation(async (url, body: unknown) => {
    if (!url.endsWith('/v2/sessions/lookup-by-tags')) throw new Error(`Unexpected readiness write: ${url}`);
    const request = body as { tags: string[] };
    const response = await axios.get(`/v2/sessions/${request.tags[0]}`);
    return { status: 200, data: { sessions: [response.data.session] } };
  });
  readinessMachineRpc.callMachineRpc.mockImplementation(async ({ method, request }: { method: string; request: { sessionId?: string } }) => {
    if (method === RPC_METHODS.SPAWN_HAPPY_SESSION) {
      readySessionId = request.sessionId!;
      return { type: 'success', sessionId: readySessionId };
    }
    return { status: 'success', sessionId: readySessionId };
  });
});
afterEach(() => { resetActiveAccountSettingsSnapshotForTests(); vi.unstubAllGlobals(); });
const availability = { pause: true, resumeBoundary: false,
    restoreWorkspace: false, cancel: true, inspectExecution: true, disabledReasons: [] };
/** The canonical definition requires at least one block, so fixtures cannot use an empty program. */
const onlyStep = {
  kind: 'step' as const, id: 'work', document: { text: 'work', references: [], attachments: [] },
  input: [], result: { kind: 'text' as const },
};

/**
 * A pull request trigger as its own writer leaves it after two saves: a person chooses `profile`, then a save that
 * names only another pull request. Home's persistence is the one boundary replaced; it stores a plain definition as
 * `automationCrudService` does.
 */
async function savePullRequestTriggerTwice(target: import('@happier-dev/protocol').TriggerTargetV1, profile: string | null | undefined,
  savedDefinition?: WorkflowDefinitionV1) {
  const { randomBytes } = await import('node:crypto');
  const { createAccountWorkflowTriggerActions } = await import('@happier-dev/protocol/actions/executor/workflowTriggerAccountHost');
  const { AutomationDefinitionDetailSchema, AutomationTriggerDetailSchema } = await import('@happier-dev/protocol/automations/automationApiV3');
  const { sealAutomationTriggerDefinitionStoredEnvelopeV1 } = await import('@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent');
  const { admitAccountWritePolicy } = await import('@happier-dev/protocol/crypto/accountScopedCipher');
  type Detail = ReturnType<typeof AutomationDefinitionDetailSchema.parse>;
  const automationId = 'automation-1';
  const triggerId = AutomationTriggerIdSchema.parse('trigger-private-pr');
  let row: Detail | null = null;
  const store = (trigger: object, revision: number) => {
    if (!('kind' in trigger) || trigger.kind !== 'prComment') throw new Error('Expected the pull request trigger');
    const { enabled: _enabled, deadline: _deadline, ...authored } = { enabled: true, deadline: undefined, ...trigger };
    return AutomationTriggerDetailSchema.parse({ id: triggerId, kind: 'prComment', revision, enabled: true,
      sourceSessionId: 'session-with-pr-link', createdAt: 1, updatedAt: 1,
      triggerDefinitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'plain',
        binding: { v: 1, automationId, triggerId, triggerRevision: revision, triggerKind: 'prComment' },
        definition: authored as never })) });
  };
  const unexpected = async (): Promise<never> => { throw new Error('Unexpected trigger storage operation'); };
  const triggers = createAccountWorkflowTriggerActions({ newId: kind => kind === 'trigger' ? triggerId : automationId, randomBytes,
    resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
      writePolicy: admitAccountWritePolicy({ mode: 'plain' }) }),
    resolveWorkflow: async () => savedDefinition ? { definition: savedDefinition, owner: { kind: 'account', accountId } } : unexpected(),
    resolveWorkflowTeamIds: async () => [],
    resolveSession: async () => ({ project: { machineId, directory: '/repo' }, nativeGoalOwner: false }),
    pullRequests: { listLinks: async () => [41, 42].map(number => ({ provider: 'github' as const, repository: 'owner/repo', number })),
      attach: async () => undefined, removeTrigger: async () => undefined },
    automations: { delete: unexpected, get: async () => row,
      list: async () => ({ automations: row ? [row] : [], nextCursor: null }),
      listDetails: async () => ({ automations: row ? [row] : [], nextCursor: null }),
      create: async request => row = AutomationDefinitionDetailSchema.parse({ id: automationId, name: request.name, description: null,
        enabled: true, templateVersion: 1, workflowDefinitionId: request.workflowDefinitionId ?? null, scopeSessionId: request.scopeSessionId ?? null,
        lastRunAt: null, targetType: null, existingSessionId: null, createdAt: 1, updatedAt: 1,
        assignments: [{ machineId, enabled: true, priority: 0, updatedAt: 1 }], executionRecipe: request.executionRecipe,
        triggers: [store(request.triggers[0]!.trigger, 0)] }),
      reconcile: async (_id, request) => {
        const [item] = request.triggers;
        if (!row || item?.kind !== 'existing' || item.trigger === undefined) throw new Error('Expected the edited trigger');
        return row = { ...row, templateVersion: row.templateVersion + 1, triggers: [store(item.trigger, 1)] };
      } },
  });
  const added = await triggers.sessionAdd({ sessionId: 'session-with-pr-link', target,
    trigger: { kind: 'prComment', enabled: true, pullRequest: { repository: 'owner/repo', number: 41 },
      ...(profile === undefined ? {} : { defaultApprovalProfileId: profile }) } });
  await triggers.update({ automationId: added.set.automationId, triggerId, expectedRevision: added.set.revision,
    patch: { trigger: { kind: 'prComment', pullRequest: { repository: 'owner/repo', number: 42 } } } });
  const saved = row as Detail | null;
  const [trigger] = saved?.triggers ?? [];
  if (saved?.executionRecipe?.v !== 2 || trigger?.kind !== 'prComment' || !trigger.triggerDefinitionEnvelope) throw new Error('Trigger writer saved no pull request trigger');
  return { definitionEnvelope: JSON.stringify(saved.executionRecipe.workflow), triggerDefinitionEnvelope: trigger.triggerDefinitionEnvelope };
}

it.each(['manual', 'schedule', 'event', 'channel'] as const)('retains the trigger requester through contained approval and Resume (%s)', async cause => {
  const directory = process.cwd();
  const { randomBytes } = await import('node:crypto');
  const { createAccountWorkflowTriggerActions } = await import('@happier-dev/protocol/actions/executor/workflowTriggerAccountHost');
  const { AutomationDefinitionDetailSchema } = await import('@happier-dev/protocol/automations/automationApiV3');
  const { admitAccountWritePolicy } = await import('@happier-dev/protocol/crypto/accountScopedCipher');
  const automationId = 'automation-1';
  const triggerId = AutomationTriggerIdSchema.parse('11111111-1111-4111-8111-111111111111');
  const accountCurrentness = { mode: 'plain' as const, version: 1, contentKeyFingerprint: null };
  const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {},
    blocks: [{ kind: 'action', id: 'list', actionId: 'machines.list', input: {} }] };
  let saved: ReturnType<typeof AutomationDefinitionDetailSchema.parse> | undefined;
  const unexpected = async (): Promise<never> => { throw new Error('Unexpected trigger storage operation'); };
  const triggers = createAccountWorkflowTriggerActions({ newId: kind => kind === 'trigger' ? triggerId : automationId,
    randomBytes, resolveEncryption: async () => ({ kind: 'available', witness: accountCurrentness,
      writePolicy: admitAccountWritePolicy({ mode: 'plain' }) }),
    resolveWorkflow: unexpected,
    automations: { list: unexpected, listDetails: unexpected, get: unexpected, reconcile: unexpected, delete: unexpected,
      create: async request => {
        const { automationId: id, ...created } = request;
        const [trigger] = request.triggers;
        if (trigger?.trigger.kind !== 'schedule') throw new Error('Expected the schedule used to save the Channel Automation');
        saved = AutomationDefinitionDetailSchema.parse({ ...created, id, description: created.description ?? null, templateVersion: 1,
          lastRunAt: null, targetType: null, existingSessionId: null, createdAt: 1, updatedAt: 1,
          assignments: request.assignments?.map(assignment => ({ ...assignment, updatedAt: 1, priority: 0 })) ?? [],
          triggers: [{ ...trigger.trigger, id: trigger.triggerId, revision: 0, createdAt: 1, updatedAt: 1,
            nextRunAt: null, triggerDefinitionEnvelope: null }],
        });
        return saved;
      },
    },
  });
  // The Channel binding runs an existing Automation. Save that Automation through the
  // same profile-choice writer as every other trigger set, before admitting its Run.
  await triggers.add({ target: { kind: 'inline', definition }, project: { machineId, directory },
    approvalProfileId: 'reviewed-machines', trigger: { kind: 'schedule', enabled: true,
      schedule: { kind: 'interval', scheduleExpr: null, everyMs: 60_000, timezone: null } },
  }, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } });
  if (saved?.executionRecipe?.v !== 2) throw new Error('Trigger writer did not save the Workflow recipe');
  let approval: ApprovalRequestV2 | undefined;
  let effects = 0;
  const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
    isApprovalExecutionOriginCurrent: createHostApprovalOriginCurrentness({
      credentials: { token: `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`, encryption: null },
      serverId: 'server-1', serverApiUrl: 'https://home.example.test',
      resolveServerFeaturesSnapshot: async () => ({ status: 'ready', provenance: 'authenticated',
        features: FeaturesResponseSchema.parse({ features: {}, capabilities: { serverIdentity: { serverIdentityId: 'srv_home' } } }) }),
    }),
    readApprovalProfile: id => bindApprovalProfileV1([{ id: 'reviewed-machines',
      profile: ApprovalProfileV1Schema.parse({ id: 'reviewed-machines', name: 'Reviewed Machine listing',
        actions: { 'machines.list': { approvalRequiredSurfaces: ['agent'] } } }),
      access: 'owner', revision: { headerVersion: 1, bodyVersion: 1 } }], id),
    machinesList: async () => { effects++; return { items: [] }; },
    approvalsCreate: async ({ request }) => { approval = ApprovalRequestV2Schema.parse(request); return { artifactId: 'contained-approval' }; },
    approvalsGet: async () => approval ?? null,
    approvalsUpdate: async ({ request }) => { approval = ApprovalRequestV2Schema.parse(request); return { ok: true }; },
  });
  const storage = createWorkflowRunStorageTestkit({ accountId, runId, machineId,
    origin: { kind: 'automation', automationId } });
  const coordinate = () => createProductionWorkflowRunCoordinator({ token: 'token', accountId, machineId,
    workspaceScm: { inspectLocation: async () => null, verifyRecordedWorkspace: async () => 'available' },
    resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation' }),
    resolveAccountEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
    isAcceptedAuthorizationCurrent: async () => true, onCommittedTransition: () => {}, storage,
    resolveMaterializationHost: async input => ({ ...await productionMaterializationHost(input), effects: {
      resolveTargetAvailability: async () => true,
      readActionContract: async id => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))),
    } }),
    prepareAcceptedWorkspaceTarget: async () => ({ ok: true, workspaceTarget: {
      project: { machineId, directory, checkoutRootPath: directory } } }),
    execution: { ...productionExecution(), serverIdentityId: 'srv_home', action: { executor,
      buildContext: async input => ({ ...buildWorkflowActionContext(input), serverId: 'server-1', serverIdentityId: 'srv_home',
        runtimeAccountId: accountId, sessionAgentSpawnPolicyV1: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1 }),
      observeRun: async () => { throw new Error('Listing has no execution Run'); } } },
  });
  const occurrenceKey = deriveAutomationOccurrenceKeyV1({ triggerId, evidence: { v: 1, kind: 'sessionLifecycle',
    event: 'parentTurnCompleted', sourceSessionId: 'source-session', sourceTurnId: 'turn-1', occurredAt: 1 } });
  const automationCause = AutomationRunCauseSchema.parse(cause === 'manual' ? { kind: 'manual', invokedAt: 1 }
    : cause === 'channel' ? { kind: 'conversation', occurrenceKey, occurredAt: 1 }
    : cause === 'schedule' ? { kind: 'trigger', triggerKind: 'schedule', triggerId: '11111111-1111-4111-8111-111111111111',
      triggerRevision: 1, occurredAt: 1, evidence: { scheduledFor: 1 }, occurrenceKey }
    : { kind: 'trigger', triggerKind: 'sessionLifecycle', triggerId: '11111111-1111-4111-8111-111111111111',
      triggerRevision: 1, occurrenceKey, occurredAt: 1, evidence: { sourceSessionId: 'source-session',
        sourceTurnId: 'turn-1', event: 'parentTurnCompleted', policy: { kind: 'currentTurn' } } });
  const claim = { runId, attempt: 0, expectedRevision: 0, automationId, automationCause,
    ...(cause === 'channel' ? { automationEvidenceEnvelope: JSON.stringify({ t: 'plain', v: {} }) } : {}),
    causeWorkDepth: 0, accountCurrentness,
    definitionEnvelope: JSON.stringify(saved.executionRecipe.workflow) };
  expect(await coordinate()(claim)).toMatchObject({ state: 'paused', reason: 'approval_required' });
  expect(storage.rows().some(row => row.index.lifecycle === 'waiting_for_approval')).toBe(true);
  expect(approval).toMatchObject({ status: 'open', executionOriginV1: { caller: { kind: 'workflowRun', authenticatedStarterV1: {
    requestRef: runId, requester: { serverId: 'srv_home', accountId } } } } });
  expect(effects).toBe(0);
  const decision = await executor.execute('approval.request.decide', { artifactId: 'contained-approval', decision: 'approve' }, {
    surface: 'ui', authority: 'present_user', runtimeAccountId: accountId, serverId: 'server-1', serverIdentityId: 'srv_home',
  });
  expect(decision.ok, JSON.stringify(decision)).toBe(true);
  expect(approval?.status).toBe('executed');
  expect(await coordinate()({ runId, attempt: 0, expectedRevision: storage.run().revision,
    accountCurrentness: claim.accountCurrentness, acceptedEnvelope: storage.acceptedEnvelope()! })).toMatchObject({ state: 'succeeded' });
  expect(effects).toBe(1);
});

it.each(['approve', 'reject', 'restart_during_resume', 'pause_during_resume'] as const)('applies trigger Ask when writing into an existing Session across restart or Pause (%s)', async decision => {
  const interruptsResume = decision === 'restart_during_resume' || decision === 'pause_during_resume';
  const resumeController = new AbortController();
  let approval: ApprovalRequestV2 | undefined;
  let questions = 0;
  const sentByAction = vi.fn();
  const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
    isApprovalExecutionOriginCurrent: async () => true, sessionSendMessage: sentByAction,
    approvalsCreate: async ({ request }) => { questions++; approval = ApprovalRequestV2Schema.parse(request); return { artifactId: 'message-question' }; },
    approvalsGet: async () => approval ?? null,
    approvalsUpdate: async ({ request }) => { approval = ApprovalRequestV2Schema.parse(request); return { ok: true }; },
  });
  // The Agent also reads how to return files from this Session; the person was asked about the message alone.
  const work = `work\n\n${buildWorkflowStepReportInstruction('session-1')}`;
  const sent: unknown[] = [];
  const execution = productionExecution({ enqueue: async request => { sent.push(request.text);
    return { status: 'accepted', localId: deriveWorkflowSessionInputLocalIdV2(request.workflow) }; },
  observe: async ({ sessionId, localId }) => ({ ok: true, sessionId, localId, result: { kind: 'final_text', text: 'done' } }) });
  const triggerId = AutomationTriggerIdSchema.parse('trigger-private-pr');
  const evidence = buildAutomationConversationOccurrenceEvidenceV1({ accountMode: 'plain', bindingId: 'github-pr-notices',
    occurrenceId: 'review-comment-1', occurredAt: 1, caller: { pluginId: 'happier.github', contributionLocalId: 'conversation/run', machineId },
    sender: { principalId: 'github:user:7' }, text: 'Please fix this', resultDelivery: { kind: 'none' },
    hostEvidence: { bindingId: 'github-pr-notices', triggerId, triggerRevision: 0, triggerKind: 'prComment', sessionId: 'session-1',
      pullRequest: { repository: 'owner/repo', number: 42 }, observationActorPrincipalId: 'github:user:7',
      actor: { principalId: 'github:user:7', repositoryWriteAccess: true } } });
  const automationCause = AutomationRunCauseSchema.parse({ kind: 'conversation', triggerId,
    occurrenceKey: deriveAutomationOccurrenceKeyV1(evidence), occurredAt: 1 });
  // The Server records what started the Run and answers it with every later read.
  const storage = createWorkflowRunStorageTestkit({ accountId, runId, machineId,
    origin: { kind: 'automation', automationId: 'automation-1', cause: automationCause } });
  const witness = { mode: 'plain' as const, version: 1, contentKeyFingerprint: null };
  // Each call is a new daemon process: only the sealed Run survives.
  const coordinate = () => createProductionWorkflowRunCoordinator({ token: 'token', accountId, machineId, storage,
    workspaceScm: { inspectLocation: async () => null, verifyRecordedWorkspace: async () => 'available' },
    resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' }),
    resolveAccountEncryption: async () => ({ kind: 'available', witness }),
    isAcceptedAuthorizationCurrent: async () => true, resolveMaterializationHost: productionMaterializationHost,
    prepareAcceptedWorkspaceTarget: async () => ({ ok: true, workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } } }),
    execution: { ...execution, serverIdentityId: 'srv_home',
      resolveExistingSessionConversation: async ({ sessionId }) => ({ sessionId, machineId, directory: '/repo',
        runtimeSnapshot: { permissionMode: { value: interruptsResume ? 'default' : 'yolo', updatedAt: 1 } } }),
      action: { executor, buildContext: async input => ({ ...buildWorkflowActionContext(input), serverId: 'server-1',
        serverIdentityId: 'srv_home', runtimeAccountId: accountId }),
      observeRun: async () => { throw new Error('No execution Run'); } } },
  });
  if (interruptsResume) {
    const resumeMachine = readinessMachineRpc.callMachineRpc.getMockImplementation()!;
    readinessMachineRpc.callMachineRpc.mockImplementationOnce(async call => {
      expect(call.method).toBe(RPC_METHODS.SPAWN_HAPPY_SESSION);
      if (decision === 'restart_during_resume') {
        resumeController.abort(new Error('automation_claim_lease_expired'));
        throw resumeController.signal.reason;
      }
      storage.requestControl('pause_requested');
      return await resumeMachine(call);
    });
  }
  const firstClaim = { runId, attempt: 0, expectedRevision: 0, automationId: 'automation-1', scopeSessionId: 'session-1',
    accountCurrentness: witness, causeWorkDepth: 0, automationCause,
    automationEvidenceEnvelope: JSON.stringify({ t: 'plain', v: evidence }),
    triggerDefinitionEnvelope: JSON.stringify({ t: 'plain', v: { v: 1,
      binding: { v: 1, automationId: 'automation-1', triggerId, triggerRevision: 0, triggerKind: 'prComment' },
      definition: { kind: 'prComment', pullRequest: { repository: 'owner/repo', number: 42 },
        defaultApprovalProfileId: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID } } }),
    definitionEnvelope: JSON.stringify({ t: 'plain', v: { workspace: { directory: '/repo' }, executionTarget: { kind: 'session' },
      inlineDefinition: { version: 1, inputs: [], defaults: {}, blocks: [{ ...onlyStep,
        execution: { conversation: { kind: 'existing_session', sessionId: 'session-1', machineId } } }] } } }),
    signal: resumeController.signal,
  };
  if (interruptsResume) {
    if (decision === 'restart_during_resume') {
      await expect(coordinate()(firstClaim)).rejects.toThrow('runtime_interrupted');
    } else {
      await expect(coordinate()(firstClaim)).resolves.toMatchObject({ state: 'paused' });
      await storage.execute({ operation: 'resume', runId, expectedRevision: storage.run().revision });
    }
    expect(sent).toEqual([]);
    await expect(coordinate()({ runId, attempt: 1, expectedRevision: storage.run().revision, accountCurrentness: witness,
      acceptedEnvelope: storage.acceptedEnvelope()! })).resolves.toMatchObject({ state: 'succeeded' });
    expect(sent).toEqual([work]);
    expect(questions).toBe(0);
    return;
  }
  expect(await coordinate()(firstClaim)).toMatchObject({ state: 'paused', reason: 'approval_required' });
  expect(sent).toEqual([]);
  expect(approval).toMatchObject({ status: 'open', actionId: 'session.message.send', actionArgs: { sessionId: 'session-1', message: 'work' } });
  await executor.execute('approval.request.decide', { artifactId: 'message-question', decision },
    { surface: 'ui', authority: 'present_user', runtimeAccountId: accountId, serverId: 'server-1', serverIdentityId: 'srv_home' });
  await storage.execute({ operation: 'resume', runId, expectedRevision: storage.run().revision });
  const settled = await coordinate()({ runId, attempt: 0, expectedRevision: storage.run().revision, accountCurrentness: witness,
    acceptedEnvelope: storage.acceptedEnvelope()! });
  expect(settled).toMatchObject(decision === 'approve' ? { state: 'succeeded' } : { state: 'failed', reason: 'approval_rejected' });
  expect(sent).toEqual(decision === 'approve' ? [work] : []);
  expect(questions).toBe(1);
  expect(sentByAction).not.toHaveBeenCalled();
});

it.each([
  { name: 'unlimited', mode: { mode: 'unlimited' }, billed: [undefined] },
  { name: 'manual-only schedule', mode: { mode: 'manual' }, billed: [] },
  { name: 'never automatically refuses a result-bound wrapper before the paid effect',
    mode: { mode: 'manual' }, wrapper: 'deferred', billed: [] },
  { name: 'unlimited dispatches a result-bound wrapper and settles its actual effect',
    mode: { mode: 'unlimited' }, wrapper: 'deferred', billed: [undefined] },
  { name: 'never automatically keeps a known free wrapper available',
    mode: { mode: 'manual' }, wrapper: 'fixed', clickhouse: true, billed: [undefined] },
  { name: 'manual-only interactive', mode: { mode: 'manual' }, interactive: true, billed: [undefined] },
  { name: 'per-run bound', mode: { mode: 'bounded', perRunUsd: 0.18310546875 }, billed: ['32212254720'] },
  { name: 'one-shot grouped query within its per-run bound', mode: { mode: 'bounded', perRunUsd: 0.18310546875 },
    grouped: true, billed: ['32212254720'] },
  { name: 'two statements share one per-run cap', mode: { mode: 'bounded', perRunUsd: 0.25 },
    queries: 2, sharedCapBytes: 43_980_465_111n, billed: ['bounded', 'bounded'] },
  { name: 'the combined estimate exceeds the per-run cap', mode: { mode: 'bounded', perRunUsd: 0.15 },
    queries: 2, billed: [] },
  { name: 'too little per run', mode: { mode: 'bounded', perRunUsd: 0.05 }, billed: [] },
  { name: 'monthly remaining shrinks the provider cap', mode: { mode: 'bounded', perRunUsd: 1, perMonthUsd: 0.5 }, settled: 0.375, billed: ['21990232555'] },
  { name: 'monthly settled spend refuses the run', mode: { mode: 'bounded', perRunUsd: 1, perMonthUsd: 0.5 }, settled: 0.45, billed: [] },
  { name: 'retains a signed exact monthly amount whose display rounds to the limit',
    mode: { mode: 'bounded', perRunUsd: 1, perMonthUsd: 0.3 }, exactSettled: { units: '29999999999999998', scale: 17 }, billed: [] },
  { name: 'unavailable monthly spend', mode: { mode: 'bounded', perRunUsd: 1, perMonthUsd: 0.5 }, settled: null, billed: [] },
  { name: 'unavailable monthly spend still permits a free ClickHouse read', mode: { mode: 'bounded', perRunUsd: 1, perMonthUsd: 0.5 },
    settled: null, clickhouse: true, billed: [undefined] },
  { name: 'a grouped free Query retains the admitted operand', mode: { mode: 'manual' },
    grouped: true, clickhouse: true, billed: [undefined] },
  { name: 'capacity billing has no bounded estimate', mode: { mode: 'bounded', perRunUsd: 1 }, capacity: true, billed: [] },
  { name: 'manual-only also refuses nested paid Data View reads', mode: { mode: 'manual' }, dataView: true, billed: [] },
  { name: 'bounded Data View uses its admitted cap and settles the child provider job',
    mode: { mode: 'bounded', perRunUsd: 0.18310546875 }, dataView: true, billed: ['32212254720'] },
  { name: 'retains the original bill when the first BigQuery result request fails',
    mode: { mode: 'bounded', perRunUsd: 0.18310546875 }, firstResultsFail: true, billed: ['32212254720'] },
  { name: 'retains the original bill when BigQuery returns malformed rows',
    mode: { mode: 'bounded', perRunUsd: 0.18310546875 }, malformedRows: true, billed: ['32212254720'] },
  { name: 'retains the original bill when the first Data View source result request fails',
    mode: { mode: 'bounded', perRunUsd: 0.18310546875 }, firstResultsFail: true, dataView: true,
    metadataUnavailable: true, billed: ['32212254720'] },
  { name: 'settles a BigQuery job after its insert reply is lost',
    mode: { mode: 'bounded', perRunUsd: 0.18310546875 }, lostInsert: true, billed: ['32212254720'] },
  { name: 'settles a BigQuery job after its lost insert reply and an early job 404',
    mode: { mode: 'bounded', perRunUsd: 0.18310546875 }, lostInsert: true, earlyJob404: true, billed: ['32212254720'] },
  { name: 'fails the step with the original reason after insert 403',
    mode: { mode: 'bounded', perRunUsd: 0.18310546875 }, insertDenied: true, billed: ['32212254720'] },
  { name: 'ends the Run when a BigQuery job with a lost insert reply is missing',
    mode: { mode: 'bounded', perRunUsd: 0.18310546875 }, lostInsert: true, missingJob: true, billed: ['32212254720'] },
  { name: 'ends the Run after insert 503 when the exact job is missing',
    mode: { mode: 'bounded', perRunUsd: 0.18310546875 }, insertUnavailable: true, missingJob: true, billed: ['32212254720'] },
  { name: 'ends the Run when the BigQuery insert connection is refused',
    mode: { mode: 'bounded', perRunUsd: 0.18310546875 }, refusedInsert: true, billed: [] },
  { name: 'stopping a Statement with an accepted BigQuery job interrupts its first results and retains its bill',
    mode: { mode: 'bounded', perRunUsd: 0.18310546875 }, stopDuringResults: true, billed: ['32212254720'] },
  { name: 'stopping an ordinary Data View interrupts its first results and retains the source bill',
    mode: { mode: 'bounded', perRunUsd: 0.18310546875 }, stopDuringResults: true, dataView: 'ordinary', billed: ['32212254720'] },
  { name: 'stopping a series Data View interrupts its first results and retains the source bill',
    mode: { mode: 'bounded', perRunUsd: 0.18310546875 }, stopDuringResults: true, dataView: true, billed: ['32212254720'] },
  { name: 'stopping a Statement settles the late provider result once',
    mode: { mode: 'bounded', perRunUsd: 0.18310546875 }, stopAfterProvider: true, billed: ['32212254720'] },
  { name: 'stopping a Data View settles its late provider result once',
    mode: { mode: 'bounded', perRunUsd: 0.18310546875 }, stopAfterProvider: true, dataView: true, billed: ['32212254720'] },
  { name: 'stopping a Data View reads only the original job when billing metadata arrives late',
    mode: { mode: 'bounded', perRunUsd: 0.18310546875 }, stopAfterProvider: true, dataView: true,
    metadataPendingAtStop: true, billed: ['32212254720'] },
  { name: 'indexed Stop settles a retained Statement after Usage delivery failed',
    mode: { mode: 'bounded', perRunUsd: 0.18310546875 }, stopAfterProvider: true, indexedStop: true, billed: ['32212254720'] },
  { name: 'indexed Stop reads the original Data View bill before retiring custody',
    mode: { mode: 'bounded', perRunUsd: 0.18310546875 }, stopAfterProvider: true, indexedStop: true, dataView: true,
    metadataPendingAtStop: true, billed: ['32212254720'] },
  { name: 'a reclaimed Run reads the original Statement billing when BigQuery metadata resumes',
    mode: { mode: 'bounded', perRunUsd: 0.18310546875 }, metadataUnavailable: true, billed: ['32212254720'] },
  { name: 'a reclaimed Run reads the original bill behind an ordinary View with private metadata',
    mode: { mode: 'bounded', perRunUsd: 0.18310546875 }, metadataUnavailable: true, dataView: 'ordinary', billed: ['32212254720'] },
  { name: 'a reclaimed Run reads the original statement bill after the View is repinned',
    mode: { mode: 'bounded', perRunUsd: 0.18310546875 }, metadataUnavailable: true, dataView: true, billed: ['32212254720'] },
  { name: 'a reclaimed Run settles the original paid Action when Usage delivery resumes', mode: { mode: 'unlimited' },
    settlementUnavailable: true, billed: [undefined] },
] as const)('uses the enrolled requester’s automatic SQL setting at scheduled first start: $name', async scenario => {
  const { withReopenedWorkbenchEngineQuery } = await import('@/plugins/runtime/lifecycle/contributions/installedWorkbenchEngine.test-support');
  const engine = 'clickhouse' in scenario
    ? await import('../../../../../packages/plugins/database-clickhouse/src/index')
    : await import('../../../../../packages/plugins/database-bigquery/src/index');
  const { plugin } = await import('../../../../../packages/plugins/database-workbench/src/manifest');
  const { DATABASE_STATEMENT_RUN_ACTION_ID_V1, DatabaseStatementReadSavedQueryInputV1Schema, SAVED_DATABASE_QUERY_READ_ACTION_V1 } =
    await import('@happier-dev/database-protocol/v1');
  const { databaseActionLocalIdV1 } = await import('@happier-dev/plugin-sdk/actions');
  const { formatQualifiedPluginActionId } = await import('@happier-dev/protocol/plugins/actions/qualifiedActionId');
  const { PluginPortableReleaseManifestV1Schema } = await import('@happier-dev/protocol/plugins/availability/v1');
  const { createCommittedContributedActionSchemaReader, projectDaemonContributedActionDefinition } =
    await import('@/plugins/runtime/invocation/actions/createCommittedContributedActionDeps');
  const manifest = PluginPortableReleaseManifestV1Schema.parse(plugin.manifest);
  const localId = databaseActionLocalIdV1(DATABASE_STATEMENT_RUN_ACTION_ID_V1);
  const statementId = formatQualifiedPluginActionId({ pluginId: manifest.id, localId });
  const declared = manifest.contributes.actions.find(action => action.id === localId);
  if (!declared) throw new Error('Expected the registered database statement Action');
  const action = projectDaemonContributedActionDefinition(manifest, declared);
  const { ACTION_INVOKE_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/actionIds');
  const chooseStatement = { pluginId: manifest.id, localId: 'fixture/choose-statement' };
  const chooser = 'wrapper' in scenario && scenario.wrapper === 'deferred' ? {
    ...action, id: formatQualifiedPluginActionId(chooseStatement), contributionIdentity: chooseStatement,
    inputSchema: { type: 'object', additionalProperties: false }, outputSchema: { type: 'object' },
  } : undefined;
  let chooserCalls = 0;
  const dataView = 'dataView' in scenario ? await (async () => {
    const { plugin: views } = await import('../../../../../packages/plugins/analytics-views/src/manifest');
    const { WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1 } = await import('@happier-dev/protocol/actions/actionIds');
    const { ANALYTICS_VIEW_ACTION_IDS } = await import('@happier-dev/plugin-sdk/resources');
    const viewManifest = PluginPortableReleaseManifestV1Schema.parse(views.manifest);
    const ref = scenario.dataView === 'ordinary' ? { pluginId: viewManifest.id, localId: ANALYTICS_VIEW_ACTION_IDS.read }
      : WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1;
    const declared = viewManifest.contributes.actions.find(entry => entry.id === ref.localId);
    if (!declared) throw new Error('Expected the registered Data View series Action');
    const { encodeAnalyticsViewArtifact } = await import('../../../../../packages/plugins/analytics-views/src/viewArtifact');
    const { createPluginTestkit } = await import('@happier-dev/plugin-sdk/testing');
    return { views, ref, id: formatQualifiedPluginActionId(ref), encodeAnalyticsViewArtifact, createPluginTestkit,
      action: projectDaemonContributedActionDefinition(viewManifest, declared) };
  })() : undefined;
  const viewRef = { artifactId: 'paid-orders', revision: { headerVersion: 1, bodyVersion: 1 } };
  const range = { from: Date.UTC(2026, 9, 5), to: Date.UTC(2026, 9, 12) };
  const billed: (string | undefined)[] = [];
  let providerJob: string | undefined;
  let metadataUnavailable = 'metadataUnavailable' in scenario;
  let providerMetadataReads = 0;
  let providerResultReads = 0;
  let providerCancels = 0;
  let refusedInserts = 0;
  let stopDuringResults: (() => Promise<void>) | undefined;
  const vendorResponse = async (url: URL, init: RequestInit) => {
    if ('clickhouse' in scenario) {
      expect(url.hostname).toBe('fixture-clickhouse');
      const sql = String(init.body);
      if (sql === 'SELECT 1') return new Response('["1"]\n["UInt8"]\n["1"]\n');
      expect(sql).toBe('SELECT 42 AS value');
      billed.push(undefined);
      return new Response('["value"]\n["UInt64"]\n["42"]\n');
    }
    if (url.hostname === 'bigqueryreservation.googleapis.com') {
      return Response.json({ assignments: 'capacity' in scenario ? [{ jobType: 'QUERY', state: 'ACTIVE',
        name: 'projects/reservation-owner/locations/EU/reservations/test/assignments/active' }] : [] });
    }
    expect(url.hostname).toBe('bigquery.googleapis.com');
    if (url.pathname.endsWith('/jobs') && init.method === 'POST') {
      const job: { configuration: { dryRun?: boolean; query: { maximumBytesBilled?: string } };
        jobReference: { jobId: string; location: string } } = JSON.parse(String(init.body));
      if (job.configuration.dryRun) return Response.json({ statistics: { query: {
        statementType: 'SELECT', totalBytesProcessed: '17179869184', totalBytesProcessedAccuracy: 'PRECISE',
      } } });
      billed.push(job.configuration.query.maximumBytesBilled);
      providerJob = job.jobReference.jobId;
      if ('lostInsert' in scenario) return undefined;
      if ('insertUnavailable' in scenario) return Response.json({ error: { errors: [{ reason: 'backendError' }] } }, { status: 503 });
      if ('insertDenied' in scenario) return Response.json({ error: { errors: [{ reason: 'accessDenied' }] } }, { status: 403 });
      return Response.json({ jobReference: job.jobReference });
    }
    if (url.pathname.endsWith('/queries/' + providerJob)) {
      providerResultReads++;
      if (stopDuringResults) {
        expect(init.signal).toBeDefined();
        await stopDuringResults();
        init.signal?.throwIfAborted();
        throw new Error('Expected Stop to interrupt BigQuery results');
      }
      if ('firstResultsFail' in scenario) return Response.json({}, { status: 503 });
      if ('malformedRows' in scenario) return Response.json({ jobComplete: true,
        schema: { fields: [{ name: 'value', type: 'INT64' }] }, rows: [{ f: [] }] });
      return dataView ? Response.json({ jobComplete: true,
        schema: { fields: [{ name: 'week_start', type: 'DATE' }, { name: 'value', type: 'INT64' }] },
        rows: [{ f: [{ v: '2026-10-05' }, { v: '42' }] }] })
        : Response.json({ jobComplete: true, schema: { fields: [{ name: 'value', type: 'INT64' }] },
          rows: [{ f: [{ v: '42' }] }] });
    }
    if (url.pathname.endsWith('/jobs/' + providerJob + '/cancel')) {
      providerCancels++;
      return Response.json({ job: { jobReference: { jobId: providerJob }, status: { state: 'RUNNING' } } });
    }
    providerMetadataReads++;
    expect(url.pathname.endsWith('/jobs/' + providerJob)).toBe(true);
    if ('lostInsert' in scenario || 'missingJob' in scenario) {
      expect(url.pathname).toBe('/bigquery/v2/projects/fixture-project/jobs/' + providerJob);
      expect(url.searchParams.get('location')).toBe('EU');
    }
    if ('insertUnavailable' in scenario && providerMetadataReads === 1) return Response.json({}, { status: 503 });
    if ('missingJob' in scenario || ('earlyJob404' in scenario && providerMetadataReads === 1)) return Response.json({ error: { errors: [{
      reason: 'notFound', message: 'Not found: Job fixture-project:EU.' + providerJob,
    }] } }, { status: 404 });
    if (metadataUnavailable || ('metadataPendingAtStop' in scenario && providerMetadataReads === 1)) {
      return Response.json({ error: { errors: [{ reason: 'backendError' }] } }, { status: 503 });
    }
    return Response.json({
      ...('stopDuringResults' in scenario ? { status: { state: 'DONE', errorResult: { reason: 'stopped' } } } : {}),
      statistics: { query: { totalBytesBilled: '17179869184' } },
    });
  };
  const standIn = 'lostInsert' in scenario || 'missingJob' in scenario || 'refusedInsert' in scenario || 'insertDenied' in scenario ? createServer(async (request, response) => {
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk);
      const url = new URL('https:/' + request.url);
      const reply = await vendorResponse(url, { method: request.method, body: Buffer.concat(chunks).toString() });
      if (!reply) {
        request.socket.destroy();
        return;
      }
      response.writeHead(reply.status, Object.fromEntries(reply.headers));
      response.end(await reply.text());
    } catch (error) {
      response.writeHead(500).end(String(error));
    }
  }) : undefined;
  const ownerId = 'owner';
  try {
    if (standIn) {
      standIn.listen(0, '127.0.0.1');
      await once(standIn, 'listening');
      const address = standIn.address();
      if (!address || typeof address === 'string') throw new Error('Expected the stand-in TCP address');
      let refusedPort: number | undefined;
      if ('refusedInsert' in scenario) {
        const refusing = createServer().listen(0, '127.0.0.1');
        await once(refusing, 'listening');
        const bound = refusing.address();
        await new Promise<void>(resolve => refusing.close(() => resolve()));
        if (!bound || typeof bound === 'string') throw new Error('Expected the refused TCP address');
        refusedPort = bound.port;
      }
      const fetchOverHttp = globalThis.fetch;
      vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
        const refuse = refusedPort !== undefined && url.pathname.endsWith('/jobs') && init.method === 'POST'
          && !JSON.parse(String(init.body)).configuration.dryRun;
        const port = refuse ? refusedPort : address.port;
        const endpoint = new URL('/' + url.hostname + url.pathname + url.search, 'http://127.0.0.1:' + port);
        if (!refuse) return await fetchOverHttp(endpoint, init);
        try {
          return await fetchOverHttp(endpoint, init);
        } catch (error) {
          expect(error).toMatchObject({ cause: { code: 'ECONNREFUSED' } });
          refusedInserts++;
          throw error;
        }
      });
    } else {
      vi.stubGlobal('fetch', vendorResponse);
    }
    await withReopenedWorkbenchEngineQuery(engine, {
      connectionString: 'clickhouse' in scenario
        ? 'clickhouse://fixture@fixture-clickhouse:8123/default?transport=http'
        : 'bigquery://fixture@fixture-project?location=EU',
      sql: dataView ? 'SELECT DATE(\'2026-10-05\') AS week_start, ? + ? AS value' : 'SELECT 42 AS value',
      ...(dataView ? { definition: { parameters: [{ name: 'from', defaultValue: { type: 'integer', value: '1' } },
        { name: 'to', defaultValue: { type: 'integer', value: '2' } }] } } : {}),
    }, async query => {
      const list = () => [action, ...(dataView ? [dataView.action] : []), ...(chooser ? [chooser] : [])];
      let viewArtifact = dataView?.encodeAnalyticsViewArtifact({ title: 'Paid orders',
        source: { kind: 'database-query', savedQuery: query.ref },
        presentation: { kind: 'table', series: { periodColumn: 'week_start', measureColumn: 'value', granularity: 'week' } } });
      const viewKit = dataView && await dataView.createPluginTestkit({ manifest: dataView.views.manifest, module: dataView.views });
      const stop = 'stopAfterProvider' in scenario || 'stopDuringResults' in scenario ? new AbortController() : undefined;
      if ('stopDuringResults' in scenario && stop) stopDuringResults = async () => {
        const cancellation = await runStorage.execute({ operation: 'cancel', runId, expectedRevision: runStorage.run().revision });
        expect(cancellation).toMatchObject({ intent: 'cancel_requested' });
        stop.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);
      };
      const returnActionResult = async <T>(result: T) => {
        if (stop && billed.length === 1 && !stop.signal.aborted) {
          const cancellation = await runStorage.execute({ operation: 'cancel',
            runId, expectedRevision: runStorage.run().revision });
          expect(cancellation).toMatchObject({ intent: 'cancel_requested' });
          stop.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);
        }
        return { ok: true as const, result };
      };
      const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
        listContributedActionDefinitions: list,
        readContributedActionSchemas: createCommittedContributedActionSchemaReader(list),
        invokeContributedAction: async request => {
          if (chooser && request.action.localId === chooseStatement.localId) {
            chooserCalls++;
            return { ok: true, result: { pluginId: manifest.id, localId } };
          }
          const caller = request.context.actionCaller;
          const automation = caller?.kind === 'workflowRun' && caller.automation
            ? { kind: 'automationRun' as const, runId: caller.runId, ...caller.automation } : undefined;
          const actionOptions = (signal = request.context.signal) => ({
            ...(automation === undefined ? {} : { caller: automation }),
            ...(signal === undefined ? {} : { signal }),
            ...('stopDuringResults' in scenario ? { retainResultAfterCallerCancellation: true as const } : {}),
          });
          if (dataView && viewKit && request.action.pluginId === dataView.ref.pluginId) {
            expect(request.action).toEqual(dataView.ref);
            expect(request.context.runtimeAccountId).toBe(ownerId);
            type ActionsService = import('@happier-dev/plugin-sdk/actions').ActionsService;
            const unused = (): never => { throw new Error('Unexpected Data View fixture Action'); };
            return await returnActionResult(await viewKit.invokeAction(dataView.ref.localId, request.input, {
              ...actionOptions(),
              requesterAccount: { accountId: ownerId }, surface: 'cli', agentCaller: false,
              services: { actions: {
                execute: (async (ref: string | import('@happier-dev/plugin-sdk').PluginContributionRef,
                  input: import('@happier-dev/plugin-sdk').JsonValue, options?: { signal?: AbortSignal }) => {
                  if (ref === 'artifact.get') return { artifact: { ...viewArtifact, ...viewRef,
                    ownerAccountId: ownerId, access: 'owner', publicAudience: 'none', seq: 1, createdAt: 1, updatedAt: 1 } };
                  if (typeof ref === 'object' && ref.localId === SAVED_DATABASE_QUERY_READ_ACTION_V1.localId) {
                    expect(ref).toEqual(SAVED_DATABASE_QUERY_READ_ACTION_V1);
                    expect(input).toEqual(query.ref);
                    return await query.readDefinition();
                  }
                  expect(ref).toEqual({ pluginId: manifest.id, localId });
                  const operand = DatabaseStatementReadSavedQueryInputV1Schema.parse(input);
                  expect(operand.savedQuery).toEqual(query.ref);
                  return await query.invokeStatement({ range: operand.range,
                    ...(operand.pricing === undefined ? {} : { pricing: operand.pricing }) }, ownerId,
                    actionOptions(options?.signal));
                }) as ActionsService['execute'], observe: unused, executeAdmittedTargetedOperation: unused,
                observeAdmittedTargetedOperation: unused, executeWithExecutionOrigin: unused,
                executeAdmittedTargetedOperationWithExecutionOrigin: unused,
              } satisfies ActionsService },
            }));
          }
          expect(request.action).toEqual({ pluginId: manifest.id, localId });
          const operand = DatabaseStatementReadSavedQueryInputV1Schema.parse(request.input);
          expect(operand.savedQuery).toEqual(query.ref);
          expect(request.context.runtimeAccountId).toBe(ownerId);
          if ('exactSettled' in scenario) expect(operand.pricing).toMatchObject({ kind: 'estimate', maximumUsd: 2e-17 });
          return await returnActionResult(await query.invokeStatement({
            ...(operand.range === undefined ? {} : { range: operand.range }),
            ...(operand.pricing === undefined ? {} : { pricing: operand.pricing }),
          }, ownerId, actionOptions()));
        },
      });
      const automationId = 'automatic-sql';
      const triggerId = AutomationTriggerIdSchema.parse('11111111-1111-4111-8111-111111111111');
      const evidence = { v: 1, kind: 'schedule', scheduledFor: 1 } as const;
      const automationCause = AutomationRunCauseSchema.parse('interactive' in scenario ? { kind: 'manual', invokedAt: 1 } : {
        kind: 'trigger', triggerKind: 'schedule', triggerId, triggerRevision: 1, occurredAt: 1, evidence: { scheduledFor: 1 },
        occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence }),
      });
      const accountCurrentness = { mode: 'plain', version: 1, contentKeyFingerprint: null } as const;
      const runStorage = createWorkflowRunStorageTestkit({ accountId: ownerId, runId, machineId,
        origin: { kind: 'automation', automationId, cause: automationCause } });
      const settledJobs = new Map<string, number>();
      const deliveredObservationIds: string[] = [];
      let usageOffline = 'settlementUnavailable' in scenario;
      let indexedUsageUnavailable = 'indexedStop' in scenario;
      const storageBoundary: Pick<typeof runStorage, 'execute' | 'observeChanges'> = {
        ...runStorage,
        async execute(operation, options) {
          if (operation.operation === 'usage.month') {
            if ('exactSettled' in scenario) return { settledUsd: scenario.exactSettled };
            const settledUsd = 'settled' in scenario ? scenario.settled : 0;
            if (settledUsd === null) throw new Error('Requester Usage unavailable');
            return { settledUsd: serializeUsageCostUsd(usageMoneyFromNumber(settledUsd)) };
          }
          if (operation.operation === 'recovery.list') {
            expect(operation.runId).toBe(runId);
            const run = runStorage.run();
            return { candidates: run.workflowCustodyState === 'pending' ? [{ run, parentAttempt: 0 }] : [] };
          }
          if (operation.operation === 'usage.settle') {
            expect(operation.runId).toBe(runId);
            expect(operation.observation.id).toBe('bigquery:' + providerJob);
            deliveredObservationIds.push(operation.observation.id);
            if (indexedUsageUnavailable) {
              throw Object.assign(new Error('Requester Usage unavailable before commit'), { response: { status: 503 } });
            }
            settledJobs.set(operation.observation.id, operation.observation.reportedCostUsd);
            if (usageOffline) {
              throw Object.assign(new Error('Requester Usage response lost after commit'), { code: 'ECONNRESET' });
            }
            return { eventId: operation.observation.id };
          }
          return await runStorage.execute(operation, options);
        },
      };
      // Only the HTTP transport loses replies. The real signed-storage client
      // retries the same operation before the production claim relinquishes it.
      const usesSignedStorage = stop !== undefined || 'settlementUnavailable' in scenario || 'exactSettled' in scenario
        || 'firstResultsFail' in scenario || 'malformedRows' in scenario;
      const post = usesSignedStorage ? vi.mocked(axios.post).getMockImplementation()! : undefined;
      if (post) vi.spyOn(axios, 'post').mockImplementation(async (url, body: unknown, config) => {
        if (!url.endsWith('/v3/automations/runs/workflow-storage')) return await post(url, body, config);
        const operation = body as WorkflowRunStorageOperation;
        if (operation.operation === 'usage.settle' || operation.operation === 'usage.month' || operation.operation === 'recovery.list') {
          expect(Object.values(config?.headers ?? {})).toContain('signed-workflow-publisher');
        }
        return { status: 200, data: await storageBoundary.execute(operation) };
      });
      const storage = usesSignedStorage ? { ...createWorkflowRunStorageClient({ token: 'token', machineId,
        serverHttpBaseUrl: 'https://home.test', createPublisherHeader: async () => 'signed-workflow-publisher',
      }), observeChanges: storageBoundary.observeChanges } : storageBoundary;
      const inputs = 'dataView' in scenario ? scenario.dataView === 'ordinary' ? { artifactId: viewRef.artifactId, range } : { viewRef, range }
        : { operation: 'statement.run', mode: 'read', savedQuery: query.ref, parameters: [] } as const;
      const queries: WorkflowDefinitionV1['blocks'] = Array.from({
        length: 'queries' in scenario ? scenario.queries : 1,
      }, (_, index) => ({
        kind: 'action', id: `query-${index + 1}`,
        actionId: 'wrapper' in scenario ? ACTION_INVOKE_ACTION_ID_V1 : dataView?.id ?? statementId,
        input: 'wrapper' in scenario ? {
          action: chooser
            ? { kind: 'result', producer: { blockId: 'choose', scope: { kind: 'current' } }, path: [] }
            : { kind: 'literal', value: { pluginId: manifest.id, localId } },
          input: { kind: 'literal', value: inputs },
        } : Object.fromEntries(Object.entries(inputs).map(([field, value]) => [field, { kind: 'literal' as const, value }])),
      }));
      const workflow: WorkflowDefinitionV1 = { version: 1, defaults: {}, inputs: [],
        blocks: 'grouped' in scenario ? [{ kind: 'group', id: 'group-1', body: queries }]
          : chooser ? [{ kind: 'action', id: 'choose', actionId: chooser.id, input: {} }, ...queries] : queries,
      };
      const policy = accountSettingsParse({ paidAutomaticWorkV1: scenario.mode }).paidAutomaticWorkV1;
      const resolveCaller = async () => ({ surface: 'cli' as const, authority: 'account_automation' as const,
        runtimeAccountId: ownerId, serverId: 'server-1', serverIdentityId: 'srv_home',
        paidAutomaticWorkV1: policy });
      const coordinate = createProductionWorkflowRunCoordinator({ token: 'token', accountId: ownerId, machineId, storage,
        resolveControllerContext: resolveCaller,
        resolveAccountEncryption: async () => ({ kind: 'available', witness: accountCurrentness }),
        isAcceptedAuthorizationCurrent: async () => true, onCommittedTransition: () => {},
        workspaceScm: { inspectLocation: async () => null, verifyRecordedWorkspace: async () => 'available' },
        prepareAcceptedWorkspaceTarget: async () => ({ ok: true, workspaceTarget: {
          project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } } }),
        resolveMaterializationHost: async input => {
          const host = await productionMaterializationHost(input);
          return { ...host, effects: { ...host.effects, readActionContract: async actionId => {
            if (actionId === statementId) return freezeWorkflowActionContractV1(action);
            if (dataView && actionId === dataView.id) return freezeWorkflowActionContractV1(dataView.action);
            if (chooser && actionId === chooser.id) return freezeWorkflowActionContractV1(chooser);
            if (actionId === ACTION_INVOKE_ACTION_ID_V1) {
              return freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(actionId)));
            }
            return null;
          } } };
        },
        execution: { ...productionExecution(), serverIdentityId: 'srv_home',
          action: { executor, buildContext: async input => ({ ...buildWorkflowActionContext(input), ...await resolveCaller() }),
            observeRun: async () => { throw new Error('SQL has no child execution Run'); } },
          detachedRun: { ...productionExecution().detachedRun, actionExecutor: executor } },
      });
      const launch = () => coordinate({ runId, attempt: 0, expectedRevision: 0, automationId, accountCurrentness, automationCause,
        ...(stop ? { signal: stop.signal } : {}), causeWorkDepth: 0, definitionEnvelope: JSON.stringify({ t: 'plain', v: {
          inlineDefinition: workflow, workspace: { directory: '/repo' }, executionTarget: { kind: 'session' },
        } }),
      });
      const result = await (async () => {
        if ('indexedStop' in scenario) {
          await expect(launch()).rejects.toThrow('workflow_usage_settlement_pending');
          expect(runStorage.run().workflowCustodyState).toBe('pending');
          expect(runStorage.rows()).toContainEqual(expect.objectContaining({
            index: expect.objectContaining({ parentRecordId: expect.any(String), lifecycle: 'cancelled' }),
          }));
          expect(settledJobs.size).toBe(0);
          const { createWorkflowRunRecoveryReader } = await import('./recovery');
          const recover = createWorkflowRunRecoveryReader({ accountId: ownerId, machineId, serverIdentityId: 'srv_home',
            storage, paidWorkActionExecutor: executor, resolveAccountEncryption: async () => ({ kind: 'available', witness: accountCurrentness }),
            resolveReviewServices: async () => ({}), onReviewEntered: async () => {},
            reconcileInvocation: async () => { throw new Error('Already returned Action must not run again'); },
          });
          if (dataView) {
            await expect(recover('control', undefined, runId)).rejects.toThrow('Requester Usage unavailable before commit');
            expect(runStorage.run().workflowCustodyState).toBe('pending');
            expect(settledJobs.size).toBe(0);
          }
          indexedUsageUnavailable = false;
          await recover('control', undefined, runId);
          return runStorage.run();
        }
        if ('earlyJob404' in scenario) {
          await expect(launch()).rejects.toThrow('workflow_usage_settlement_pending');
          expect(runStorage.run()).toMatchObject({ state: 'running', workflowCustodyState: 'pending' });
          expect(providerMetadataReads).toBe(1);
          expect(deliveredObservationIds).toEqual([]);
          const acceptedEnvelope = runStorage.acceptedEnvelope();
          if (!acceptedEnvelope) throw new Error('Expected the retained Workflow Run');
          return await coordinate({ runId, attempt: 0, expectedRevision: runStorage.run().revision, accountCurrentness,
            acceptedEnvelope, automationId, automationCause });
        }
        if ('missingJob' in scenario || 'refusedInsert' in scenario) {
          const terminal = { state: 'interrupted', reason: 'insertUnavailable' in scenario ? 'database_engine_error' : 'database_target_unavailable' };
          const launched = await (async () => {
            if (!('missingJob' in scenario)) return await launch();
            const now = Date.now();
            const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
            try {
              await expect(launch()).rejects.toThrow('workflow_usage_settlement_pending');
              expect(runStorage.run()).toMatchObject({ state: 'running', workflowCustodyState: 'pending' });
              expect(providerMetadataReads).toBe(1);
              clock.mockReturnValue(now + 60_000);
              const acceptedEnvelope = runStorage.acceptedEnvelope();
              if (!acceptedEnvelope) throw new Error('Expected the retained Workflow Run');
              return await coordinate({ runId, attempt: 0, expectedRevision: runStorage.run().revision, accountCurrentness,
                acceptedEnvelope, automationId, automationCause });
            } finally {
              clock.mockRestore();
            }
          })();
          expect(launched).toMatchObject(terminal);
          expect(runStorage.run()).toMatchObject({ state: terminal.state, errorCode: terminal.reason });
          expect(deliveredObservationIds).toEqual([]);
          const expectedLookups = 'missingJob' in scenario ? 2 : 0;
          expect(providerMetadataReads).toBe(expectedLookups);
          expect(refusedInserts).toBe('refusedInsert' in scenario ? 1 : 0);
          const { createWorkflowRunRecoveryReader } = await import('./recovery');
          const recover = createWorkflowRunRecoveryReader({ accountId: ownerId, machineId, serverIdentityId: 'srv_home',
            storage, paidWorkActionExecutor: executor, resolveAccountEncryption: async () => ({ kind: 'available', witness: accountCurrentness }),
            resolveReviewServices: async () => ({}), onReviewEntered: async () => {},
            reconcileInvocation: async () => { throw new Error('Already returned Action must not run again'); },
          });
          await recover('control', undefined, runId);
          expect(runStorage.run()).toMatchObject({ state: terminal.state, errorCode: terminal.reason });
          expect(providerMetadataReads).toBe(expectedLookups);
          expect(deliveredObservationIds).toEqual([]);
          return launched;
        }
        if (!('settlementUnavailable' in scenario) && !('metadataUnavailable' in scenario)) return await launch();
        await expect(launch()).rejects.toThrow('workflow_usage_settlement_pending');
        expect(runStorage.run()).toMatchObject({ state: 'running', workflowCustodyState: 'pending' });
        const retainedLifecycle = 'firstResultsFail' in scenario ? 'failed' : 'completed';
        expect(runStorage.rows()).toContainEqual(expect.objectContaining({ index: expect.objectContaining({ lifecycle: retainedLifecycle }) }));
        expect(billed).toHaveLength(1);
        if ('metadataUnavailable' in scenario) {
          const row = runStorage.rows().find(row => row.index.lifecycle === retainedLifecycle);
          if (!row) throw new Error('Expected the retained paid Action fact');
          const progress = openWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
            binding: { v: 1, purpose: 'invocation_progress', accountId: ownerId, runId,
              recordId: row.index.id, sequence: row.index.sequence, parentRecordId: row.index.parentRecordId,
              memberOrdinal: row.index.memberOrdinal, attempt: row.index.attempt },
            envelope: parseWorkflowStoredContentEnvelopeV1(row.contentEnvelope),
          });
          expect(progress).toMatchObject({ kind: 'available', content: { execution: {
            output: { paidWorkSourceUsage: [{ id: 'bigquery:' + providerJob, cursor: expect.any(String),
              statementInput: { savedQuery: query.ref, ...(dataView ? { range } : {}) } }] },
          } } });
          if (progress.kind !== 'available') throw new Error('Expected the opened paid Action fact');
          expect(progress.content.result).not.toHaveProperty('sourceBillingOperand');
          expect(progress.content.result).not.toHaveProperty('cost.billingPending');
          expect(progress.content.result).not.toHaveProperty('result.cost.billingPending');
          expect(progress.content.result).not.toHaveProperty('sourceCost.billingPending');
          if (retainedLifecycle === 'completed') {
            if (!dataView) expect(progress.content.result).toMatchObject({ ok: true, results: [{ rows: [{ cells: [{ value: '42' }] }] }] });
            else if ('dataView' in scenario && scenario.dataView === 'ordinary') {
              expect(progress.content.result).toMatchObject({ result: { results: [{ rows: [{ cells: expect.arrayContaining([{ type: 'integer', value: '42' }]) }] }] } });
            } else expect(progress.content.result).toMatchObject({ periods: [{ value: 42 }] });
          }
        }
        expect(deliveredObservationIds).toEqual('metadataUnavailable' in scenario
          ? [] : ['bigquery:' + providerJob, 'bigquery:' + providerJob]);
        const acceptedEnvelope = runStorage.acceptedEnvelope();
        if (!acceptedEnvelope) throw new Error('Expected the retained Workflow Run');
        usageOffline = false;
        metadataUnavailable = false;
        if (dataView) {
          viewArtifact = dataView.encodeAnalyticsViewArtifact({ title: 'Edited View',
            source: { kind: 'database-query', savedQuery: { ...query.ref, rowId: 'repinned-query', revision: query.ref.revision + 1 } },
            presentation: { kind: 'table', series: { periodColumn: 'week_start', measureColumn: 'value', granularity: 'week' } } });
        }
        const recovered = await coordinate({ runId, attempt: 0, expectedRevision: runStorage.run().revision, accountCurrentness,
          acceptedEnvelope, automationId, automationCause });
        expect(runStorage.run()).toMatchObject({
          state: 'firstResultsFail' in scenario ? 'interrupted' : 'succeeded',
          workflowCustodyState: 'firstResultsFail' in scenario ? 'pending' : 'settled',
        });
        const originalId = 'bigquery:' + providerJob;
        expect(deliveredObservationIds).toEqual('metadataUnavailable' in scenario ? [originalId] : [originalId, originalId, originalId]);
        expect(providerResultReads).toBe(1);
        return recovered;
      })().finally(() => {
        if (post) vi.mocked(axios.post).mockImplementation(post);
        viewKit?.dispose();
      });
      if (stop) {
        expect(result).toMatchObject({ state: 'cancelled' });
        expect(runStorage.run()).toMatchObject({ state: 'cancelled', workflowCustodyState: 'settled' });
        const attempts = 'indexedStop' in scenario ? (dataView ? 3 : 2) : 1;
        expect(deliveredObservationIds).toEqual(Array<string>(attempts).fill('bigquery:' + providerJob));
        expect(providerResultReads).toBe(1);
        expect(providerCancels).toBe('stopDuringResults' in scenario ? 1 : 0);
        expect(providerMetadataReads).toBe('metadataPendingAtStop' in scenario ? ('indexedStop' in scenario ? 4 : 2) : 1);
      } else if ('insertDenied' in scenario) {
        expect(result).toMatchObject({ state: 'interrupted', reason: 'database_engine_error' });
        const row = runStorage.rows().find(row => row.index.parentRecordId !== null && row.index.lifecycle === 'failed');
        if (!row) throw new Error('Expected the refused step to be failed');
        const progress = openWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
          binding: { v: 1, purpose: 'invocation_progress', accountId: ownerId, runId,
            recordId: row.index.id, sequence: row.index.sequence, parentRecordId: row.index.parentRecordId,
            memberOrdinal: row.index.memberOrdinal, attempt: row.index.attempt },
          envelope: parseWorkflowStoredContentEnvelopeV1(row.contentEnvelope),
        });
        expect(progress).toMatchObject({ kind: 'available', content: { reason: { code: 'database_engine_error' },
          result: { ok: false, code: 'database_engine_error', cause: { code: 'accessDenied' } } } });
        expect(deliveredObservationIds).toEqual([]);
        expect(providerMetadataReads).toBe(0);
      } else if ('missingJob' in scenario || 'refusedInsert' in scenario) {
        expect(providerResultReads).toBe(0);
      } else if ('lostInsert' in scenario) {
        expect(billed).toEqual(scenario.billed);
        expect(providerResultReads).toBe(0);
        expect(deliveredObservationIds).toEqual(['bigquery:' + providerJob]);
        expect(providerMetadataReads).toBe('earlyJob404' in scenario ? 2 : 1);
        expect(result).toMatchObject({ state: 'interrupted', reason: 'database_target_unavailable' });
      } else if ('firstResultsFail' in scenario || 'malformedRows' in scenario) {
        expect(result).toMatchObject({ state: 'interrupted', reason: 'database_engine_error' });
        expect(deliveredObservationIds).toEqual(['bigquery:' + providerJob]);
        expect(providerResultReads).toBe(1);
        if ('metadataUnavailable' in scenario) expect(providerMetadataReads).toBeGreaterThan(1);
        else expect(providerMetadataReads).toBe(1);
      } else if (scenario.billed.length) {
        expect(result, JSON.stringify({ result, billed })).toMatchObject({ state: 'succeeded' });
      } else {
        expect(result).toMatchObject({ reason: 'paid_automatic_work_requires_person' });
      }
      if ('sharedCapBytes' in scenario) {
        expect(billed).toHaveLength(2);
        expect(billed.every(cap => cap !== undefined && BigInt(cap) >= 17_179_869_184n)).toBe(true);
        const total = billed.reduce((sum, cap) => sum + BigInt(cap ?? '0'), 0n);
        expect(total).toBeLessThanOrEqual(scenario.sharedCapBytes);
      } else {
        expect(billed).toEqual(scenario.billed);
      }
      if (chooser) {
        expect(chooserCalls).toBe(scenario.mode.mode === 'unlimited' ? 1 : 0);
        if (scenario.mode.mode === 'unlimited') expect(deliveredObservationIds).toEqual(['bigquery:' + providerJob]);
      }
      if ('grouped' in scenario && 'clickhouse' in scenario) {
        const accepted = openWorkflowAcceptedSnapshotStoredEnvelopeV1({
          mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId: ownerId, runId },
          envelope: parseWorkflowStoredContentEnvelopeV1(runStorage.acceptedEnvelope()),
        });
        expect(accepted.kind).toBe('available');
        if (accepted.kind !== 'available') throw new Error('Stored grouped Workflow snapshot unavailable');
        expect(accepted.content.definition.blocks[0]).toMatchObject({
          kind: 'group', body: [{ id: 'query-1', input: { pricing: { kind: 'literal', value: { kind: 'free' } } } }],
        });
      }
      if (scenario.name === 'per-run bound') {
        const accepted = openWorkflowAcceptedSnapshotStoredEnvelopeV1({
          mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId: ownerId, runId },
          envelope: parseWorkflowStoredContentEnvelopeV1(runStorage.acceptedEnvelope()),
        });
        expect(accepted.kind).toBe('available');
        if (accepted.kind !== 'available') throw new Error('Stored paid Workflow snapshot unavailable');
        const pricing = { kind: 'execute', maximumBytesBilled: scenario.billed[0] };
        expect(accepted.content.materializedLeaves).toContainEqual(expect.objectContaining({
          sourceKey: '$root', blockId: 'query-1', actionInput: expect.objectContaining({ pricing: expect.objectContaining(pricing) }),
        }));
        expect(accepted.content.definition.blocks).toContainEqual(expect.objectContaining({
          kind: 'action', id: 'query-1', input: expect.objectContaining({
            pricing: { kind: 'literal', value: expect.objectContaining(pricing) },
          }),
        }));
        expect(accepted.content.authoredDefinition.blocks).toContainEqual(expect.objectContaining({
          id: 'query-1', input: expect.not.objectContaining({ pricing: expect.anything() }),
        }));
      }
      const expectedSettlements = 'interactive' in scenario || 'clickhouse' in scenario || 'missingJob' in scenario
        || 'insertDenied' in scenario ? 0 : billed.length;
      expect([...settledJobs.values()]).toEqual(Array<number>(expectedSettlements).fill(0.09765625));
    });
  } finally {
    vi.unstubAllGlobals();
    if (standIn?.listening) await new Promise<void>(resolve => standIn.close(() => resolve()));
  }
});

it.each([
  { location: 'loop', policy: { mode: 'manual' } },
  { location: 'child', policy: { mode: 'manual' } },
  { location: 'loop', policy: { mode: 'bounded', perRunUsd: 1, perMonthUsd: 1 } },
  { location: 'child', policy: { mode: 'bounded', perRunUsd: 1, perMonthUsd: 1 } },
] as const)('runs a free Board in a $location under $policy.mode and refuses its paid replacement', async ({ location, policy }) => {
  const { randomUUID } = await import('node:crypto');
  const { REPORTS_BOARD_DIGEST_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/actionIds');
  const { ANALYTICS_VIEW_DOCUMENT_ID, ANALYTICS_VIEW_WIDGET_ID, ANALYTICS_VIEWS_PLUGIN_ID } = await import('@happier-dev/plugin-sdk/resources');
  const { WorkBoardV1Schema } = await import('@happier-dev/protocol/boards/workBoardV1');
  const { BoardReportSnapshotV1Schema } = await import('@happier-dev/protocol/reports/reportSnapshotV1');
  const { createCliReportBoardDigestAction } = await import('./createReportBoardDigestAction');
  const boardId = 'operations';
  const board = WorkBoardV1Schema.parse({
    id: boardId, name: 'Operations', source: { picked: [] }, positionsByItemRef: {}, pinnedInSessions: false,
    widgets: [{ kind: 'widget', size: 'medium',
      ref: { surface: { serverId: 'server-1', accountId, owner: { kind: 'workBoard', boardId } }, instanceId: 'view' },
      instance: { v: 1, id: 'view', definition: { kind: 'installed', surface: {
        pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: ANALYTICS_VIEW_WIDGET_ID,
      } }, bindings: { artifactId: { kind: 'value', value: 'saved-view' } } } }],
  });
  const automationId = 'board-reports';
  const triggerId = AutomationTriggerIdSchema.parse('11111111-1111-4111-8111-111111111111');
  const childId = randomUUID();
  const digest: WorkflowDefinitionV1['blocks'][number] = {
    kind: 'action', id: 'digest', actionId: REPORTS_BOARD_DIGEST_ACTION_ID_V1,
    input: { boardId: { kind: 'literal', value: boardId } },
  };
  const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {}, blocks: location === 'loop'
    ? [{ kind: 'loop', id: 'repeat', repetition: { kind: 'count', count: { kind: 'literal', value: 2 } }, body: [digest] }]
    : [{ kind: 'workflow', id: 'report', workflowRef: childId, input: {} }] };
  const accountCurrentness = { mode: 'plain', version: 1, contentKeyFingerprint: null } as const;
  const create = vi.fn(async ({ body }: { body: string }) => {
    const snapshot = BoardReportSnapshotV1Schema.parse(JSON.parse(body));
    expect(snapshot.widgets).toEqual([expect.objectContaining({ kind: 'snapshot' })]);
    return { artifactId: randomUUID() };
  });
  const deliver = vi.fn(async () => ({ attemptedChannels: 1, deliveredChannels: 1 }));
  let priced = false;
  const resource = vi.fn(async ({ context }: { context: { launchInput: { pricing?: { kind: string } } } }) => {
    const { pricing } = context.launchInput;
    if (pricing?.kind !== 'estimate') expect(pricing).toEqual({ kind: 'free' });
    const data = pricing?.kind === 'estimate' ? {
      kind: 'source-estimate', ...(priced ? { cost: { estimatedBytes: '1024', estimatedUsd: 0.01 } } : {}),
    } : { version: 1, root: { kind: 'text', text: 'Ready' } };
    return { kind: 'json', contentType: 'application/json', digest: 'view', bytes: new TextEncoder().encode(JSON.stringify(data)) };
  });
  const reportsBoardDigest = createCliReportBoardDigestAction({
    accountId, serverHttpBaseUrl: 'https://board-home.example',
    boardArtifacts: { readBoardAccess: async () => ({ board, revision: { headerVersion: 1, bodyVersion: 1 },
      canEdit: true, isShared: false, othersCanWrite: false }) },
    widgetDefinitionArtifacts: { get: async () => null },
    readInstalledWidget: async () => ({ title: 'Saved View', availability: 'available',
      inputs: { fields: [{ path: 'artifactId', title: 'Saved View', widget: 'text', required: true }] },
      inputSchema: { type: 'object', properties: { artifactId: { type: 'string' } }, required: ['artifactId'], additionalProperties: false },
      documentSource: { kind: 'resource', resourceId: ANALYTICS_VIEW_DOCUMENT_ID } }),
    artifactStore: { readCreateMode: async () => 'plain', create },
    resolveAuthorizationHeaders: async () => ({}),
    acquirePluginRuntimeRegistryLease: (async () => ({ registry: { readPluginOccurrenceId: () => 'view-runtime',
      readUiResource: resource }, release: async () => {} })) as never,
  });
  const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), reportsBoardDigest, notificationsNotifyMe: deliver });
  const post = vi.mocked(axios.post).getMockImplementation()!;
  vi.mocked(axios.post).mockImplementation((url, body, config) => url === 'https://board-home.example/v1/reports/board-digest/render'
    ? Promise.resolve({ status: 200, data: { html: '<p>Ready</p>', attachments: [] } }) : post(url, body, config));
  const runAt = async (scheduledFor: number) => {
    const runId = randomUUID();
    const evidence = { v: 1, kind: 'schedule', scheduledFor } as const;
    const automationCause = AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'schedule', triggerId, triggerRevision: 1,
      occurredAt: scheduledFor, evidence: { scheduledFor }, occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence }) });
    const stored = createWorkflowRunStorageTestkit({ accountId, runId, machineId,
      origin: { kind: 'automation', automationId, cause: automationCause } });
    const storage: Pick<typeof stored, 'execute' | 'observeChanges'> = { ...stored, async execute(operation, options) {
      if (operation.operation === 'usage.month') return { settledUsd: serializeUsageCostUsd(usageMoneyFromNumber(1)) };
      return stored.execute(operation, options);
    } };
    const resolveCaller = async () => ({ surface: 'cli' as const, authority: 'account_automation' as const,
      runtimeAccountId: accountId, serverId: 'server-1', serverIdentityId: 'srv_home',
      paidAutomaticWorkV1: accountSettingsParse({ paidAutomaticWorkV1: policy }).paidAutomaticWorkV1 });
    const execution = productionExecution();
    const coordinate = createProductionWorkflowRunCoordinator({ token: 'token', accountId, machineId, storage,
      resolveControllerContext: resolveCaller, resolveAccountEncryption: async () => ({ kind: 'available', witness: accountCurrentness }),
      isAcceptedAuthorizationCurrent: async () => true,
      workspaceScm: { inspectLocation: async () => null, verifyRecordedWorkspace: async () => 'available' },
      prepareAcceptedWorkspaceTarget: async () => ({ ok: true, workspaceTarget: {
        project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } } }),
      resolveMaterializationHost: async input => {
        const host = await productionMaterializationHost(input);
        return { ...host, effects: { ...host.effects,
          readWorkflowDefinition: async ref => formatWorkflowDefinitionRefV1(ref) === childId
            ? { sourceKey: childId, definition: { version: 1, blocks: [digest] } } : null,
          readActionContract: async actionId => freezeWorkflowActionContractV1(
            actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(actionId)))),
        } };
      },
      execution: { ...execution, serverIdentityId: 'srv_home',
        action: { executor, buildContext: async source => ({ ...buildWorkflowActionContext(source), ...await resolveCaller() }),
          observeRun: async () => { throw new Error('No detached Run expected'); } },
        detachedRun: { ...execution.detachedRun, actionExecutor: { ...executor, quoteBoardDigest: reportsBoardDigest.quote } },
      },
    });
    return coordinate({ runId, attempt: 0, expectedRevision: 0, automationId, accountCurrentness, automationCause,
      causeWorkDepth: 0, definitionEnvelope: JSON.stringify({ t: 'plain', v: {
        inlineDefinition: definition, workspace: { directory: '/repo' }, executionTarget: { kind: 'session' },
      } }) });
  };
  try {
    const freeRun = await runAt(1);
    expect(freeRun, JSON.stringify(freeRun)).toMatchObject({ state: 'succeeded' });
    const deliveries = location === 'loop' ? 2 : 1;
    expect(create).toHaveBeenCalledTimes(deliveries);
    expect(deliver).toHaveBeenCalledTimes(deliveries);
    priced = true;
    expect(await runAt(2)).toMatchObject({ admission: 'refused', reason: 'paid_automatic_work_requires_person' });
    expect(resource.mock.calls.map(([request]) => request.context.launchInput.pricing?.kind))
      .toEqual(['estimate', ...Array<string>(deliveries).fill('free'), 'estimate']);
    expect(create).toHaveBeenCalledTimes(deliveries);
    expect(deliver).toHaveBeenCalledTimes(deliveries);
  } finally { vi.mocked(axios.post).mockImplementation(post); }
});

it('settles an available Board bill while another source still needs provider metadata', async () => {
  const { createWorkflowPaidWorkSettlement } = await import('./paidWorkAction');
  const { REPORTS_BOARD_DIGEST_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/actionIds');
  const { DATABASE_STATEMENT_RUN_ACTION_ID_V1 } = await import('@happier-dev/database-protocol/v1');
  const { plugin } = await import('../../../../../packages/plugins/database-workbench/src/manifest');
  const { PluginPortableReleaseManifestV1Schema } = await import('@happier-dev/protocol/plugins/availability/v1');
  const { databaseActionLocalIdV1 } = await import('@happier-dev/plugin-sdk/actions');
  const { createCommittedContributedActionSchemaReader, projectDaemonContributedActionDefinition } =
    await import('@/plugins/runtime/invocation/actions/createCommittedContributedActionDeps');
  const manifest = PluginPortableReleaseManifestV1Schema.parse(plugin.manifest);
  const declared = manifest.contributes.actions.find(action => action.id === databaseActionLocalIdV1(DATABASE_STATEMENT_RUN_ACTION_ID_V1));
  if (!declared) throw new Error('Statement Action absent from the installed manifest');
  const list = () => [projectDaemonContributedActionDefinition(manifest, declared)];
  const runId = 'board-run';
  const machineId = 'board-machine';
  const accountId = 'board-requester';
  const statementInput = { operation: 'statement.run', mode: 'read',
    savedQuery: { ownerAccountId: 'data-owner', rowId: 'original-query', revision: 1 }, parameters: [] };
  const pending = { id: 'bigquery:first', observedAt: 17, cursor: 'original-cursor' };
  const ready = { id: 'bigquery:second', observedAt: 18, reportedCostUsd: 0.09765625 };
  const billed = new Map<string, number>();
  let providerReady = false;
  const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
    listContributedActionDefinitions: list, readContributedActionSchemas: createCommittedContributedActionSchemaReader(list),
    async invokeContributedAction({ input, context }) {
      expect(context.runtimeAccountId).toBe(accountId);
      expect(input).toMatchObject({ ...statementInput, pricing: { kind: 'billing', cursor: pending.cursor } });
      if (!providerReady) return { ok: false, errorCode: 'database_target_unavailable', error: 'database_target_unavailable' };
      return { ok: true, result: { ok: true, operation: 'statement.run', results: [], cost: {
        billedUsd: 0.09765625, billingObservation: { id: pending.id, observedAt: pending.observedAt },
      } } };
    },
  });
  const storage = createWorkflowRunStorageClient({ token: 'token', machineId, serverHttpBaseUrl: 'https://home.test',
    createPublisherHeader: async () => 'signed-board-requester',
  });
  const post = vi.mocked(axios.post).getMockImplementation()!;
  vi.mocked(axios.post).mockImplementation(async (url, body: unknown, config) => {
    expect(url).toMatch(/\/v3\/automations\/runs\/workflow-storage$/u);
    expect(Object.values(config?.headers ?? {})).toContain('signed-board-requester');
    const operation = body as WorkflowRunStorageOperation;
    if (operation.operation !== 'usage.settle' || operation.runId !== runId) throw new Error('Unexpected Usage request');
    const { id, reportedCostUsd } = operation.observation;
    const previous = billed.get(id);
    if (previous !== undefined) expect(reportedCostUsd).toBe(previous);
    billed.set(id, reportedCostUsd);
    return { status: 200, data: { eventId: id } };
  });
  try {
    const settle = createWorkflowPaidWorkSettlement({ runId, parentAttempt: 0, machineId, storage, actionExecutor: executor,
      resolveActionContext: () => ({ surface: 'cli', authority: 'account_automation', runtimeAccountId: accountId }),
    });
    const execution = { kind: 'action' as const, actionId: REPORTS_BOARD_DIGEST_ACTION_ID_V1, input: { boardId: 'paid-board' },
      output: { paidWorkSourceUsage: [{ ...pending, statementInput }, ready] },
    };
    await expect(settle(execution, null)).rejects.toThrow('database_target_unavailable');
    expect([...billed]).toEqual([[ready.id, 0.09765625]]);
    providerReady = true;
    await settle(execution, null);
    expect([...billed]).toEqual([[ready.id, 0.09765625], [pending.id, 0.09765625]]);
  } finally { vi.mocked(axios.post).mockImplementation(post); }
});

it('preserves both View failure causes and keeps the accepted BigQuery bill only for scheduled Workflow', async () => {
  const { withReopenedWorkbenchEngineQuery } = await import('@/plugins/runtime/lifecycle/contributions/installedWorkbenchEngine.test-support');
  const engine = await import('../../../../../packages/plugins/database-bigquery/src/index');
  const { plugin: views } = await import('../../../../../packages/plugins/analytics-views/src/manifest');
  const { encodeAnalyticsViewArtifact, DatabaseStatementReadSavedQueryInputV1Schema, SAVED_DATABASE_QUERY_READ_ACTION_V1 } = await import('@happier-dev/database-protocol/v1');
  const { ANALYTICS_VIEW_ACTION_IDS, ARTIFACT_GET_ACTION_ID_V1 } = await import('@happier-dev/protocol/artifacts/artifactActionIdsV1');
  const { WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1 } = await import('@happier-dev/protocol/actions/actionIds');
  const { DATABASE_PLUGIN_ID_V1, DATABASE_STATEMENT_RUN_ACTION_ID_V1 } = await import('@happier-dev/plugin-sdk/database');
  const { databaseActionLocalIdV1 } = await import('@happier-dev/plugin-sdk/actions');
  const { createPluginTestkit } = await import('@happier-dev/plugin-sdk/testing');
  const { isPluginError } = await import('@happier-dev/plugin-sdk/errors');
  const { formatQualifiedPluginActionId } = await import('@happier-dev/protocol/plugins/actions/qualifiedActionId');
  type ActionsService = import('@happier-dev/plugin-sdk/actions').ActionsService;
  type InvocationCaller = import('@happier-dev/plugin-sdk').PluginInvocationCaller;
  type DatabaseCost = import('@happier-dev/plugin-sdk/database').DatabaseStatementCostV1;

  const cause = { source: 'engine', code: 'backendError', message: 'BigQuery refused the request.' };
  const providerFailure = { ok: false, status: 'failed', code: 'database_engine_error', cause };
  const parameters = [{ type: 'integer', value: '7' }] as const;
  const range = { from: Date.UTC(2026, 9, 5), to: Date.UTC(2026, 9, 12) };
  const viewRef = { artifactId: 'paid-orders', revision: { headerVersion: 1, bodyVersion: 1 } };
  const requesterAccount = { accountId: 'owner' };
  const triggerId = AutomationTriggerIdSchema.parse('11111111-1111-4111-8111-111111111111');
  const automation: InvocationCaller = { kind: 'automationRun', runId, automationId: 'paid-view', cause: AutomationRunCauseSchema.parse({
    kind: 'trigger', triggerKind: 'schedule', triggerId, triggerRevision: 1, occurredAt: 1, evidence: { scheduledFor: 1 },
    occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: { v: 1, kind: 'schedule', scheduledFor: 1 } }),
  }) };

  let providerJob: string | undefined;
  let admittedCap: string | undefined;
  vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
    if (url.hostname === 'bigqueryreservation.googleapis.com') return Response.json({ assignments: [] });
    expect(url.hostname).toBe('bigquery.googleapis.com');
    if (url.pathname.endsWith('/jobs') && init.method === 'POST') {
      const { configuration, jobReference } = JSON.parse(String(init.body));
      if (configuration.dryRun && configuration.query.query === 'SELECT 1') {
        expect(configuration.query.queryParameters).toBeUndefined();
        return Response.json({ statistics: { query: { statementType: 'SELECT', totalBytesProcessed: '0',
          totalBytesProcessedAccuracy: 'PRECISE' } } });
      }
      expect(configuration.query.queryParameters).toMatchObject([
        { parameterValue: { value: '7' } }, { parameterValue: { value: String(range.from) } }, { parameterValue: { value: String(range.to) } },
      ]);
      if (configuration.dryRun) return Response.json({ statistics: { query: {
        statementType: 'SELECT', totalBytesProcessed: '17179869184', totalBytesProcessedAccuracy: 'PRECISE',
      } } });
      expect(configuration.query.maximumBytesBilled).toBe(admittedCap);
      providerJob = jobReference.jobId;
      return Response.json({ jobReference });
    }
    expect(url.pathname.endsWith('/queries/' + providerJob)).toBe(true);
    return Response.json({ error: { errors: [{ reason: cause.code }] } }, { status: 503 });
  });
  try {
    await withReopenedWorkbenchEngineQuery(engine, {
      connectionString: 'bigquery://fixture@fixture-project?location=EU',
      sql: "SELECT DATE('2026-10-05') AS week_start, ? + ? + ? AS value",
      definition: { parameters: ['value', 'from', 'to'].map(name => ({ name, defaultValue: { type: 'integer', value: '1' } })) },
    }, async query => {
      const estimate = await query.invokeStatement({ parameters, range, pricing: { kind: 'estimate', maximumUsd: 0.18310546875 } });
      if (!estimate.ok || estimate.operation !== 'statement.run' || !estimate.cost?.preview || !estimate.cost.maximumBytesBilled) {
        throw new Error('Expected the provider dry-run proof and spend cap');
      }
      const { preview, maximumBytesBilled } = estimate.cost;
      const artifact = encodeAnalyticsViewArtifact({ title: 'Paid orders', parameters,
        source: { kind: 'database-query', savedQuery: query.ref },
        presentation: { kind: 'table', series: { periodColumn: 'week_start', measureColumn: 'value', granularity: 'week' } } });
      const kit = await createPluginTestkit({ manifest: views.manifest, module: views });
      const unused = (): never => { throw new Error('Unexpected Data View fixture Action'); };
      try {
        for (const localId of [ANALYTICS_VIEW_ACTION_IDS.read, WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1.localId]) {
          const viewCaller: InvocationCaller = {
            kind: 'plugin', pluginId: views.manifest.id, occurrenceId: 'view-occurrence',
            sourceCustody: { kind: 'development', registeredRootId: 'analytics-views' },
            contribution: { id: localId, qualifiedId: formatQualifiedPluginActionId({ pluginId: views.manifest.id, localId }) },
          };
          for (const scheduled of [true, false]) {
            let pending: DatabaseCost['billingPending'];
            const execute = (async (target: string | import('@happier-dev/plugin-sdk').PluginContributionRef, input: JsonValue) => {
              if (target === ARTIFACT_GET_ACTION_ID_V1) return { artifact: { ...artifact, ...viewRef,
                ownerAccountId: requesterAccount.accountId, access: 'owner', publicAudience: 'none', seq: 1, createdAt: 1, updatedAt: 1 } };
              if (typeof target === 'object' && target.localId === SAVED_DATABASE_QUERY_READ_ACTION_V1.localId) {
                return { ...query.ref, parameters: [{ name: 'value' }, { name: 'from' }, { name: 'to' }] };
              }
              expect(target).toEqual({ pluginId: DATABASE_PLUGIN_ID_V1, localId: databaseActionLocalIdV1(DATABASE_STATEMENT_RUN_ACTION_ID_V1) });
              const operand = DatabaseStatementReadSavedQueryInputV1Schema.parse(input);
              const result = await query.invokeStatement(operand, requesterAccount.accountId, { caller: viewCaller });
              expect(result).toMatchObject(providerFailure);
              if (result.ok || !('cost' in result) || !result.cost?.billingPending) throw new Error('Missing original Workbench bill');
              pending = result.cost.billingPending;
              return result;
            }) as ActionsService['execute'];
            const pricing = scheduled ? { kind: 'execute' as const, preview, maximumBytesBilled } : undefined;
            admittedCap = pricing?.maximumBytesBilled;
            const input: JsonValue = localId === ANALYTICS_VIEW_ACTION_IDS.read
              ? { artifactId: viewRef.artifactId, range, ...(pricing ? { pricing } : {}) }
              : { viewRef, range, ...(pricing ? { pricing } : {}) };
            const invocation = kit.invokeAction(localId, input, {
              requesterAccount, surface: scheduled ? 'cli' : 'ui', ...(scheduled ? { caller: automation } : {}),
              services: { actions: { execute, observe: unused, executeAdmittedTargetedOperation: unused,
                observeAdmittedTargetedOperation: unused, executeWithExecutionOrigin: unused,
                executeAdmittedTargetedOperationWithExecutionOrigin: unused } satisfies ActionsService } });
            const failure = localId === ANALYTICS_VIEW_ACTION_IDS.read ? await invocation : await invocation.catch((error: unknown) => {
              if (!isPluginError(error)) throw error;
              expect(error.code).toBe(providerFailure.code);
              return error.details;
            });
            expect(failure).toMatchObject(providerFailure);
            if (scheduled) {
              expect(pending).toMatchObject({ id: 'bigquery:' + providerJob, cursor: expect.any(String) });
              expect(failure).toMatchObject({ cost: { billingPending: pending } });
              expect(failure).toHaveProperty('sourceBillingOperand', {
                operation: 'statement.run', mode: 'read', savedQuery: query.ref, parameters,
                // Only the series read lets the query decide whether it takes a period.
                range: localId === ANALYTICS_VIEW_ACTION_IDS.read ? range : { ...range, binding: 'if-declared' },
              });
            } else {
              expect(failure).not.toHaveProperty('cost');
              expect(failure).not.toHaveProperty('sourceBillingOperand');
            }
          }
        }
      } finally { await kit.dispose(); }
    });
  } finally { vi.unstubAllGlobals(); }
});

it.each(['workflow.run.list', 'workflow.run.invocations.list'] as const)(
  'resumes a reviewed private Discussion notice while preceding history is unavailable through %s', async unavailableAction => {
  const { randomUUID } = await import('node:crypto');
  const { DISCUSSION_READ_ACTION_ID_V1 } = await import('@happier-dev/protocol/discussions/actionIds');
  const { NOTIFICATION_NOTIFY_ME_ACTION_ID } = await import('@happier-dev/protocol/actions/notificationConfigurationActionIds');
  const { readWorkflowPrivateNotice } = await import('./workflowActionAdmission');
  const automationId = 'inbox-watch';
  const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
  const discussionId = '018f768d-7a8a-7aa0-8d11-111111111111';
  const serverId = 'server-1';
  const accountCurrentness = { mode: 'plain', version: 1, contentKeyFingerprint: null } as const;
  const firstItem = { id: 'existing', fields: { question: 'Existing question' }, answered: false };
  const newItem = { id: 'new', fields: { question: 'Private question' }, answered: false };
  let items = [firstItem];
  let historyUnavailable = false;
  let prior: ReturnType<typeof createWorkflowRunStorageTestkit> | undefined;
  const deliver = vi.fn<NonNullable<ActionExecutorDeps['notificationsNotifyMe']>>(async () => ({
    attemptedChannels: 1, deliveredChannels: 1,
  }));
  const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
    discussionAction: async () => ({ v: 1, discussionId, serverId, messages: [], incomplete: false, messageSeq: items.length,
      hasMoreOlder: false, askedRequests: { kind: 'list', complete: true, subject: 'selected-list', rows: items } }),
    notificationsNotifyMe: deliver,
  });
  const runOwner = (storage: Parameters<typeof createWorkflowAccountRunActionOwner>[0]['storage']) =>
    createWorkflowAccountRunActionOwner({ resolveAccountId: async () => accountId,
      resolveEncryption: async () => ({ kind: 'available', witness: accountCurrentness }),
      definitions: { get: async () => { throw new Error('Review and history use retained Runs'); } },
      isAcceptedAuthorizationCurrent: async () => true, normalizeAbsolutePath: path => path, randomBytes: () => { throw new Error('Plain Account requires no key'); }, storage,
    });
  const historyOwner = runOwner({ observeChanges: quietStorageChanges, async execute(operation, options) {
    if (operation.operation === 'list') return { projection: 'membership', runs: prior ? [prior.run()] : [] };
    if (operation.operation === 'invocations.list' && prior) return await prior.execute(operation, options);
    throw new Error(`Unexpected history operation: ${operation.operation}`);
  } });
  const readHistory: WorkflowProductionExecutionDeps['detachedRun']['actionExecutor']['execute'] = async (actionId, input) => {
    if (actionId !== 'workflow.run.list' && actionId !== 'workflow.run.invocations.list') {
      throw new Error(`Unexpected history Action: ${actionId}`);
    }
    if (historyUnavailable && actionId === unavailableAction) return { ok: false, errorCode: 'content_unavailable', error: 'content_unavailable' };
    return { ok: true, result: await historyOwner.execute({ actionId, input: getActionSpec(actionId).inputSchema.parse(input), context: {} }) };
  };
  const definition: WorkflowDefinitionV1 = { version: 1, blocks: [
    { kind: 'action', id: 'requests', actionId: DISCUSSION_READ_ACTION_ID_V1, input: {
      discussionId: { kind: 'literal', value: discussionId },
      askedRequestFields: { kind: 'literal', value: ['question'] },
    } },
    { kind: 'action', id: 'notice', actionId: NOTIFICATION_NOTIFY_ME_ACTION_ID, pauseForReview: true,
      input: { message: { kind: 'literal', value: 'Inbox update' } },
      onlyWhen: { kind: 'list_changed', producer: { blockId: 'requests', scope: { kind: 'current' } }, change: 'new_unanswered' } },
  ] };
  const start = (scheduledFor: number) => {
    const runId = randomUUID();
    const automationCause = AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'schedule', triggerId, triggerRevision: 1,
      occurredAt: scheduledFor, evidence: { scheduledFor },
      occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: { v: 1, kind: 'schedule', scheduledFor } }) });
    const storage = createWorkflowRunStorageTestkit({ accountId, runId, machineId,
      origin: { kind: 'automation', automationId, cause: automationCause } });
    const execution = productionExecution();
    const coordinate = () => createProductionWorkflowRunCoordinator({ token: execution.credentials.token, accountId, machineId, storage,
      workspaceScm: { inspectLocation: async () => null, verifyRecordedWorkspace: async () => 'available' },
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation' }),
      resolveAccountEncryption: async () => ({ kind: 'available', witness: accountCurrentness }),
      isAcceptedAuthorizationCurrent: async () => true,
      prepareAcceptedWorkspaceTarget: async () => ({ ok: true, workspaceTarget: {
        project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } } }),
      resolveMaterializationHost: async input => {
        const host = await productionMaterializationHost(input);
        return { ...host, effects: { ...host.effects, readActionContract: async id =>
          freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))) } };
      },
      execution: { ...execution, detachedRun: { ...execution.detachedRun, actionExecutor: { execute: readHistory } },
        action: { executor, buildContext: async source => ({ ...buildWorkflowActionContext(source), runtimeAccountId: accountId, serverId }),
          observeRun: async () => { throw new Error('No detached Run expected'); } } },
    });
    const claim = { runId, attempt: 0, expectedRevision: 0, automationId, automationCause, accountCurrentness,
      causeWorkDepth: 0, definitionEnvelope: JSON.stringify({ t: 'plain', v: {
        inlineDefinition: definition, workspace: { directory: '/repo' }, executionTarget: { kind: 'session' },
      } }) };
    return { storage, claim, coordinate };
  };
  const first = start(1);
  await expect(first.coordinate()(first.claim)).resolves.toMatchObject({ state: 'succeeded' });
  expect(deliver).not.toHaveBeenCalled();
  prior = first.storage;
  items = [newItem, firstItem];
  const second = start(2);
  await expect(second.coordinate()(second.claim)).resolves.toMatchObject({ state: 'waiting_for_review' });
  expect(deliver).toHaveBeenCalledTimes(1);
  const [delivery, deliveryContext] = deliver.mock.calls[0]!;
  expect(delivery).toMatchObject({ message: 'Inbox update' });
  expect(readWorkflowPrivateNotice(deliveryContext)).toEqual({ kind: 'list', items: [{ ...newItem,
    open: { kind: 'discussion', discussion: { serverId, discussionId }, messageId: newItem.id } }] });
  const hold = second.storage.rows().find(row => row.index.lifecycle === 'waiting_for_review');
  if (!hold) throw new Error('Expected the retained notice review');
  await runOwner(second.storage).execute({ actionId: 'workflow.run.invocations.complete_review', input: { runId: second.claim.runId,
    invocation: { recordId: hold.index.id }, expectedContentRevision: hold.index.contentRevision, mode: 'use_result' },
    context: { surface: 'ui', authority: 'present_user', callerPermissionMode: 'yolo' } });
  historyUnavailable = true;
  await expect(second.coordinate()({ ...second.claim, attempt: 1, expectedRevision: second.storage.run().revision,
    acceptedEnvelope: second.storage.acceptedEnvelope()! })).resolves.toMatchObject({ state: 'succeeded' });
  expect(deliver).toHaveBeenCalledTimes(1);
});

function readPromptContext(text: string): WorkflowPromptContext[] {
  const entries: DiscussionPromptContextEntryV1[] = text.split('\n')
    .filter(line => line.startsWith('{"author":') || line.startsWith('{"kind":"host_reference_metadata"'))
    .map(line => JSON.parse(line.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&')));
  return entries.flatMap((entry, index) => {
    if (!('author' in entry)) return [];
    const metadata = entries[index - 1];
    expect(metadata).toMatchObject({ kind: 'host_reference_metadata' });
    return [{ ...JSON.parse(metadata!.text), author: entry.author, value: JSON.parse(entry.text) }];
  });
}

function productionExecution(
  sessionInput?: NonNullable<WorkflowProductionExecutionDeps['sessionInput']>,
): WorkflowProductionExecutionDeps {
  const actionExecutor = { execute: vi.fn(async () => ({ ok: false as const, errorCode: 'unused' })) };
  return {
    credentials: { token: 'token', encryption: null },
    serverId: 'server-1',

    machineAdmissionTransport: vi.fn(async () => ({ status: 'accepted' as const, localId: 'local-1' })),
    resolveExistingSessionConversation: async ({ sessionId }) => ({ sessionId, machineId, directory: '/repo' }),
    ...(sessionInput ? { sessionInput } : {}),
    detachedRun: {
      actionExecutor: actionExecutor as never,
      buildActionContext: () => ({ surface: 'agent' as const, authority: 'account_automation' as const }),
    },
  };
}

// Opened Account policy and exact-Machine availability are external boundaries;
// both admission owners and ORC policy remain real underneath this fixture.
const productionMaterializationHost: NonNullable<Parameters<typeof createProductionWorkflowRunCoordinator>[0]['resolveMaterializationHost']> = async ({ runId, workDepth, directory }) => ({
  effects: { resolveTargetAvailability: async () => true },
  admitLeaf: async (leaf, facts) => admitAgentStartV1(DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, { kind: 'workflow_run_leaf', leaf }, {
    caller: { kind: 'originless', runId, runDepth: workDepth }, baseline: { machineId, directory },
    ledSubtreeSessionIds: [], roles: facts.role ? { [facts.role.roleId]: facts.role } : {},
    workDepthLimit: 4, callerPermissionCeiling: facts.permissionCeiling,
  }),
});

async function sealHomeCheckFixture(
  crossing: import('@happier-dev/protocol/workflows/workflowMetricAnomalyV1').WorkflowMetricCrossingV1,
  scope: { automationId: string; triggerId: string; viewId: string; viewRevision: number; homeId: string },
  material: Parameters<typeof sealAccountScopedBlobCiphertext>[0]['material'],
  tampered = false,
) {
  const { HOSTED_DATA_VIEW_BROKER_REVIEW_CONTENT_KIND, sealHomeViewCheckInvestigationV1 } =
    await import('@happier-dev/protocol/dataViews/homeViewCheckV1');
  const permissionId = randomUUID();
  const key = getRandomBytes(32);
  const reviewCiphertext = sealAccountScopedBlobCiphertext({
    writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
    kind: HOSTED_DATA_VIEW_BROKER_REVIEW_CONTENT_KIND, material, randomBytes: getRandomBytes,
    payload: { automationId: scope.automationId, triggerId: scope.triggerId, artifactId: scope.viewId,
      readingGrants: { [permissionId]: { answerKey: encodeBase64(key, 'base64url'), brokerId: 'srv_broker',
        homeId: scope.homeId, triggerRevision: 7 } } },
  });
  const answer = sealHomeViewCheckInvestigationV1(crossing, permissionId, scope.viewRevision + Number(tampered), key, getRandomBytes);
  return { at: answer.at, evidence: { ...answer.evidence, key: { kind: 'broker_review' as const, permissionId, reviewCiphertext } } };
}

it.each([
  { name: 'immediate start', mode: 'plain', granularity: 'day', delay: 0, unavailable: false },
  { name: 'delayed start', mode: 'plain', granularity: 'day', delay: 1, unavailable: false },
  { name: 'encrypted delayed start', mode: 'e2ee', granularity: 'day', delay: 1, unavailable: false },
  { name: 'encrypted late Start after editing the Chart, duration and prompt', mode: 'e2ee', granularity: 'day', delay: 1, unavailable: false, edited: true },
  { name: 'encrypted late Start after editing the Chart, duration and Workflow limit', mode: 'e2ee', granularity: 'day', delay: 1, unavailable: false, edited: true, own: true },
  { name: 'encrypted crossing moved to another Chart revision', mode: 'e2ee', granularity: 'day', delay: 1, unavailable: false, tampered: true },
  { name: 'delayed hourly start', mode: 'plain', granularity: 'hour', delay: 1, unavailable: false },
  { name: 'delayed Slack delivery', mode: 'plain', granularity: 'day', delay: 1, unavailable: false, reply: 'notify' },
  { name: 'encrypted delayed Slack delivery', mode: 'e2ee', granularity: 'day', delay: 1, unavailable: false, reply: 'notify' },
  { name: 'delayed weekly start', mode: 'plain', granularity: 'week', delay: 1, unavailable: false },
  { name: 'delayed custom-duration start', mode: 'plain', granularity: 900_000, delay: 1, unavailable: false },
  { name: 'plain saved Workflow', mode: 'plain', granularity: 'day', delay: 1, unavailable: false, own: true },
  { name: 'encrypted saved Workflow', mode: 'e2ee', granularity: 'day', delay: 1, unavailable: false, own: true },
  { name: 'deleted saved prompt', mode: 'plain', granularity: 'day', delay: 1, unavailable: false, prompt: true, promptReadStatus: 404 },
  { name: 'Restricted guest saved prompt', mode: 'plain', granularity: 'day', delay: 1, unavailable: false, prompt: true, promptReadStatus: 403 },
  { name: 'encrypted saved prompt', mode: 'e2ee', granularity: 'day', delay: 1, unavailable: false, prompt: true },
  { name: 'plain saved script', mode: 'plain', granularity: 'day', delay: 1, unavailable: false, reply: 'script' },
  { name: 'plain saved Automation', mode: 'plain', granularity: 'day', delay: 1, unavailable: false, reply: 'automation' },
  { name: 'plain mapped saved Automation', mode: 'plain', granularity: 'day', delay: 1, unavailable: false, reply: 'automation', mapped: true },
  { name: 'encrypted mapped saved Automation', mode: 'e2ee', granularity: 'day', delay: 1, unavailable: false, reply: 'automation', mapped: true },
  { name: 'plain mapped saved Automation after interruption before dispatch', mode: 'plain', granularity: 'day', delay: 1, unavailable: false, reply: 'automation', mapped: true, interrupt: 'before' },
  { name: 'encrypted mapped saved Automation after a lost dispatch answer', mode: 'e2ee', granularity: 'day', delay: 1, unavailable: false, reply: 'automation', mapped: true, interrupt: 'after' },
  { name: 'saved Automation after interruption before dispatch', mode: 'plain', granularity: 'day', delay: 1, unavailable: false, reply: 'automation', interrupt: 'before' },
  { name: 'saved Automation after a lost dispatch answer', mode: 'plain', granularity: 'day', delay: 1, unavailable: false, reply: 'automation', interrupt: 'after' },
  { name: 'saved script after a lost dispatch answer', mode: 'plain', granularity: 'day', delay: 1, unavailable: false, reply: 'script', interrupt: 'after' },
] as const)('uses the admitted Home check period on $name', async ({ mode, granularity, delay, unavailable, ...variant }) => {
  const own = 'own' in variant;
  const mapped = 'mapped' in variant;
  const prompt = 'prompt' in variant;
  const promptReadStatus = 'promptReadStatus' in variant ? variant.promptReadStatus : undefined;
  const restricted = promptReadStatus === 403;
  const reply = 'reply' in variant ? variant.reply : undefined;
  const { readPromptDocInLibrary } = await import('@happier-dev/protocol/prompts/library/promptLibraryActionOperations');
  const { ActionOperationSnapshotV1Schema } = await import('@happier-dev/protocol/actions/operations/v1');
  const { PROJECT_SCRIPT_RUN_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/projectActionIdsV1');
  const { ProjectScriptRunInputV1Schema } = await import('@happier-dev/protocol/actions/projectScriptRunInputV1');
  const { WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID } = await import('@happier-dev/protocol/actions/workflowTriggerActionIds');
  const { ActionsSettingsV1Schema } = await import('@happier-dev/protocol/actions/actionSettings');
  const { readProjectManifestDocument } = await import('@happier-dev/protocol/workspaces/projectSetup/projectManifestDocument');
  const { buildWorkflowActionContext } = await import('./workflowActionContext');
  const { HOME_VIEW_CHECK_REACHED_EVENT_REF_V1: eventRef } = await import('@happier-dev/protocol/dataViews/homeViewCheckV1');
  const { ACTION_INVOKE_ACTION_ID_V1, WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1 } = await import('@happier-dev/protocol/actions/actionIds');
  const viewRef = { artifactId: 'owner-view', revision: { headerVersion: 3, bodyVersion: 7 } };
  const homeViewCheck = { automationId: 'home-check', triggerId: 'view-check-trigger', viewRef, granularity };
  const automationId = 'investigation-workflow';
  const triggerId = AutomationTriggerIdSchema.parse('home-crossing-trigger');
  const { z } = await import('zod');
  const { foldWorkflowMetricAlertObservations, readWorkflowMetricAlertSeries, retainWorkflowMetricCrossingV1 } =
    await import('@happier-dev/protocol/workflows/workflowMetricAnomalyV1');
  const fixtures = {
    day: { end: Date.UTC(2026, 11, 24), duration: 86_400_000, label: 'period 2026-12-23' },
    hour: { end: Date.UTC(2026, 11, 23, 14), duration: 3_600_000, label: 'period ending 2026-12-23 14:00 UTC' },
    week: { end: Date.UTC(2026, 11, 28), duration: 604_800_000, label: 'period ending 2026-12-28 00:00 UTC' },
    900_000: { end: Date.UTC(2026, 11, 23, 14, 15), duration: 900_000, label: 'period ending 2026-12-23 14:15 UTC' },
  };
  const { end, duration, label } = fixtures[granularity];
  const range = { from: end - duration, to: end };
  const periods = [8, 3, 9, 4, 10].map((value, i) => ({
    period: { from: end + (i - 4) * duration, to: end + (i - 3) * duration }, value,
  }));
  const provenance = { queryRef: viewRef.artifactId, completeness: { complete: true } };
  const condition = { kind: 'threshold', seasonality: 'none', direction: 'below', threshold: 5, severeThreshold: 4.5, cooldownMs: duration } as const;
  const previous = {
    condition, now: end - 3 * duration + 60_000, prior: null,
    series: { periods: periods.slice(0, 1), provenance },
  };
  const prior = foldWorkflowMetricAlertObservations(readWorkflowMetricAlertSeries(previous), previous).state ?? null;
  const input = { condition, now: end + 60_000, prior, includeLimit: true,
    series: { periods: periods.slice(1, 4), provenance } };
  const look = foldWorkflowMetricAlertObservations(readWorkflowMetricAlertSeries(input), input);
  const selected = look.investigation.crossing;
  const crossing = selected && retainWorkflowMetricCrossingV1(selected, input.series.periods, { value: 5, side: 'below' });
  if (!crossing) throw new Error('Expected the Home check to select a period');
  const occurredAt = crossing.period.to;
  expect(occurredAt).toBe(end);
  const clock = vi.spyOn(Date, 'now').mockReturnValue(end + delay * duration + 60_000);
  onTestFinished(() => { clock.mockRestore(); });
  const occurrence = { v: 1 as const, kind: 'pluginEvent' as const, eventRef,
    sourceSelectorId: '9d5af559-2c82-4c22-b6a0-ecabce38a631', occurredAt, occurrenceId: 'home-crossing',
    payload: { automationId: homeViewCheck.automationId, triggerId: homeViewCheck.triggerId,
      viewId: viewRef.artifactId, viewRevision: viewRef.revision.bodyVersion, at: occurredAt, reached: true } };
  const automationCause = AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'pluginEvent', triggerId, triggerRevision: 1,
    occurredAt, occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: occurrence }),
    evidence: { eventRef, sourceSelectorId: occurrence.sourceSelectorId } });
  const machineKey = new Uint8Array(32).fill(7);
  const contentRoot = new Uint8Array(32).fill(9);
  const token = restricted ? `e30.${Buffer.from(JSON.stringify({
    sub: accountId, sid: 'restricted-sign-in',
    provenance: { v: 1, kind: 'restricted_machine', authority: 'account_automation' },
    restrictedMachine: { v: 1, homeId: 'srv_home', machineId, installationId: 'guest-installation' },
  })).toString('base64url')}.fixture` : 'token';
  const credentials = { token, encryption: mode === 'e2ee' ? {
    type: 'dataKey' as const, publicKey: x25519.getPublicKey(machineKey), machineKey, contentRoot,
  } : null };
  const material = mode === 'e2ee' ? createCliAccountScopedCryptoMaterialSnapshot(credentials) : null;
  const resolveAccountEncryption = async () => material?.contentPublicKeyFingerprint
    ? { kind: 'available' as const, material,
      witness: { mode: 'e2ee' as const, version: 1, contentKeyFingerprint: material.contentPublicKeyFingerprint } }
    : { kind: 'available' as const, witness: { mode: 'plain' as const, version: 1, contentKeyFingerprint: null } };
  const { witness } = await resolveAccountEncryption();
  expect(witness.mode).toBe(mode);
  const scope = { ...occurrence.payload, homeId: 'srv_home' };
  const investigation = material ? await sealHomeCheckFixture(crossing, scope, material.material, 'tampered' in variant)
    : { at: occurredAt, evidence: { t: 'plain' as const, v: crossing } };
  if (mode === 'e2ee') {
    const { sealEncryptedDataKeyEnvelopeV1 } = await import('@happier-dev/protocol');
    const { createMachineContentCodec } = await import('@/api/machine/machineStoredContent');
    const machineDataKey = new Uint8Array(32).fill(11);
    const encryptedDataKey = encodeBase64(sealEncryptedDataKeyEnvelopeV1({
      purpose: 'machine', suite: 'legacy', dataKey: machineDataKey,
      recipientPublicKey: x25519.getPublicKey(machineKey), randomBytes: getRandomBytes,
    }));
    const machineContent = createMachineContentCodec({ encryptionKey: machineDataKey, encryptionVariant: 'dataKey' });
    installReadinessSocket({ mode: 'e2ee', cipher: {
      encryptRaw: async value => machineContent.encodeStored(value),
      decryptRaw: async value => machineContent.decodeStored(value),
    } });
    const readinessGet = vi.mocked(axios.get).getMockImplementation()!;
    vi.mocked(axios.get).mockImplementation(async (url, config) =>
      url.endsWith('/v1/account/encryption/currentness')
        ? { status: 200, data: { ...witness, signingKeyFingerprint: null, updatedAt: 1 } }
        : url.endsWith(`/v1/machines/${machineId}`)
          ? { status: 200, data: { machine: {
              ...createAvailableSessionSpawnMachineSnapshot(machineId, { dataEncryptionKey: encryptedDataKey }), storageMode: 'e2ee',
            } } }
          : readinessGet(url, config));
  }
  const recipientPublicKey = material ? await deriveAccountXWingDraft11PublicKey(contentRoot) : null;
  const stored = createWorkflowRunStorageTestkit({ accountId, runId, machineId,
    origin: { kind: 'automation', automationId, cause: automationCause },
    ...(recipientPublicKey ? { keyCensus: { runId, ownerAccountId: accountId, access: 'owner' as const, visibleTeamId: null,
      ownerAccountCurrentness: witness, encryptionMode: witness.mode, dataEncryptionKey: null, callerDataEncryptionKey: null,
      recipients: [], ownerWriteRecipient: { kind: 'other' as const, publicKey: encodeBase64(recipientPublicKey),
        bindingFingerprint: computeContentPublicKeyFingerprint(recipientPublicKey) },
    } } : {}),
  });
  const interrupt = 'interrupt' in variant ? variant.interrupt : undefined;
  const interruption = interrupt ? new AbortController() : null;
  const dispatchKeys: unknown[] = [];
  const dispatchWorkflowInputs: unknown[] = [];
  const lostSnapshotAcknowledgement = new Error('lost_snapshot_acknowledgement');
  const storage: Pick<typeof stored, 'execute' | 'observeChanges'> = { ...stored, async execute(operation, options) {
    const response = await stored.execute(operation, options);
    if (operation.operation === 'accepted-snapshot.resolve') throw lostSnapshotAcknowledgement;
    if (interrupt === 'before' && !interruption?.signal.aborted
      && ((operation.operation === 'invocations.fact' && operation.lifecycle === 'admitting')
        || (operation.operation === 'invocations.admit' && operation.invocations.some(row => row.lifecycle === 'admitting')))) {
      interruption?.abort(new Error('automation_claim_lease_expired'));
    }
    return response;
  } };
  const sessionId = 'session-1';
  const sent: string[] = [];
  const execution = productionExecution({
    enqueue: async request => {
      sent.push(request.text);
      return { status: 'accepted', localId: deriveWorkflowSessionInputLocalIdV2(request.workflow) };
    },
    observe: async ({ sessionId: observedSession, localId }) => ({
      ok: true, sessionId: observedSession, localId, result: { kind: 'final_text', text: 'investigated' },
    }),
  });
  const resolveControllerContext = vi.fn<Parameters<typeof createProductionWorkflowRunCoordinator>[0]['resolveControllerContext']>(
    async () => ({ surface: 'agent', authority: 'account_automation', runtimeAccountId: accountId, callerPermissionMode: 'yolo' }),
  );
  const readView = vi.fn<WorkflowProductionExecutionDeps['detachedRun']['actionExecutor']['execute']>(
    async (actionId, input, context) => {
      expect(actionId).toBe(ACTION_INVOKE_ACTION_ID_V1);
      expect(input).toMatchObject({ action: WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1, requiredReadOnly: true, input: { viewRef } });
      expect(context).toMatchObject({ runtimeAccountId: accountId });
      if (unavailable) return { ok: true, result: { unavailable: 'range_out_of_bounds', provenance } };
      const { range } = z.object({ input: z.object({ range: z.object({ from: z.number(), to: z.number() }) }) })
        .parse(input).input;
      return { ok: true, result: { periods: periods.filter(({ period }) => period.from >= range.from && period.to <= range.to)
        .map(reading => ({ ...reading, value: 90 })), provenance } };
    },
  );
  const crossingInputs = { observed: 'value', allowed: 'limit', when: 'period', chart: 'view' } as const;
  const workflowRef = '21fbf575-4124-4dcf-9abf-547ca93bf280';
  const edited = 'edited' in variant;
  const editedPrompt = 'Use the current response instructions.';
  const step = { ...onlyStep, ...(edited ? { document: { ...onlyStep.document, text: editedPrompt } } : {}),
    execution: { conversation: { kind: 'existing_session' as const, sessionId, machineId } } };
  const chosen: WorkflowDefinitionV1 = { version: 1,
    inputs: [
      { name: 'observed', valueType: 'number', required: true },
      { name: 'allowed', valueType: 'number', required: true },
      { name: 'when', valueType: 'json', required: true },
      { name: 'chart', valueType: 'json', required: true },
    ],
    defaults: {}, blocks: [{ ...step, input: Object.keys(crossingInputs).map(name => ({ kind: 'input', name })) }],
    finalOutput: { kind: 'result', producer: { blockId: step.id, scope: { kind: 'current' } }, path: [] },
  };
  const promptArtifactId = '4bf00e99-d323-4d02-8701-b05929130b94';
  const chosenAutomationId = '874dde09-d23f-402f-a586-531092a4f563';
  const promptReadHeaders: unknown[] = [];
  if (promptReadStatus !== undefined) {
    const readinessGet = vi.mocked(axios.get).getMockImplementation()!;
    vi.mocked(axios.get).mockImplementation(async (url, config) => {
      if (!url.endsWith(`/v1/artifacts/${promptArtifactId}`)) return readinessGet(url, config);
      promptReadHeaders.push(config?.headers);
      return { status: promptReadStatus, data: { error: restricted ? 'access_denied' : 'not_found' }, headers: {} };
    });
  }
  const starts: unknown[] = [];
  const scriptOperation = ActionOperationSnapshotV1Schema.parse({ version: 1, revision: 1, operationId: 'orders-script',
    actionId: PROJECT_SCRIPT_RUN_ACTION_ID_V1, state: 'accepted', scope: { accountId, machineId }, title: 'Run orders script',
    createdAt: 1, cancellation: 'supported', domainRef: { kind: 'projectCommand', purpose: 'script',
      serverId: 'server-1', machineId, workspaceRefId: 'orders-workspace', cwd: '/repo' } });
  const approvalArtifactId = 'home-check-script-approval';
  let scriptApproval: ApprovalRequestV2 | null = null;
  const replyExecutor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
    ...(reply === 'script' ? {
      projectDefinitionAction: async () => ({
        definition: { basis: { kind: 'present', hash: '0'.repeat(64) }, document: readProjectManifestDocument(
          JSON.stringify({ version: 1, scripts: { orders: { source: { kind: 'command', command: 'print-orders' } } } })) },
        detection: { entries: [], toolchains: [], devcontainers: [], coverage: 'complete', diagnostics: [] },
        importCandidates: [],
      }),
      projectWorkerAction: async () => ({ status: 'ready', revision: 'absent', provenance: 'default',
        preference: { enabled: false, unavailable: 'fail', allowAdHoc: false, scriptOverrides: {} } }),
      approvalsCreate: async ({ request }) => {
        scriptApproval = ApprovalRequestV2Schema.parse(request);
        return { artifactId: approvalArtifactId };
      },
      approvalsGet: async () => scriptApproval,
      approvalsUpdate: async ({ request }) => {
        scriptApproval = ApprovalRequestV2Schema.parse(request);
        return { ok: true as const };
      },
      isApprovalExecutionOriginCurrent: async () => true,
    } : {}),
    promptDocGet: ({ artifactId, signal }) => readPromptDocInLibrary({ artifactId, signal,
      store: { read: async id => id === promptArtifactId ? { id, revision: { headerVersion: 1, bodyVersion: 2 },
        header: { v: 1, kind: 'prompt_doc.v2', title: 'Saved orders' },
        body: JSON.stringify({ v: 1, markdown: 'Read the saved orders prompt', createdAtMs: 1, updatedAtMs: 2 }) } : null } }),
    projectAction: async ({ input }) => {
      starts.push(ProjectScriptRunInputV1Schema.parse(input).scriptInput);
      if (interrupt === 'after' && !interruption?.signal.aborted) {
        interruption?.abort(new Error('automation_claim_lease_expired'));
        throw new Error('lost_dispatch_acknowledgement');
      }
      return { operation: scriptOperation };
    },
    workflowAction: async request => {
      if (request.actionId !== WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID) throw new Error('Unexpected Workflow action');
      const key = request.input.idempotencyKey;
      if (!dispatchKeys.includes(key)) starts.push(request.input);
      dispatchKeys.push(key);
      dispatchWorkflowInputs.push(request.context.workflowRunNowInputs);
      if (interrupt === 'after' && !interruption?.signal.aborted) {
        interruption?.abort(new Error('automation_claim_lease_expired'));
      }
      return { run: { id: 'run-manual', automationId: request.input.automationId, revision: 1, triggerId: null,
        triggerRetired: false, state: 'queued', cause: { kind: 'manual', invokedAt: 1 }, dueAt: 1, claimedAt: null,
        startedAt: null, finishedAt: null, claimedByMachineId: null, leaseExpiresAt: null, attempt: 0, errorCode: null,
        producedSessionId: null, executionDispatchState: null, executionAttempt: 0, replyHandoffState: 'none',
        replyHandoffAttempt: 0, replyHandoffDueAt: null, createdAt: 1, updatedAt: 1 } };
    },
  });
  const slack = { channelId: 'fixture.alerts/slack', destination: { roomId: 'orders' } };
  const deliveries = vi.fn(async ({ deliveryId, channelId }: { deliveryId: string; channelId: string }) =>
    ({ deliveryId, channelId, status: 'accepted' as const, evidence: 'provider' as const }));
  const { NOTIFICATION_NOTIFY_ME_ACTION_ID } = await import('@happier-dev/protocol/actions/notificationConfigurationActionIds');
  const notificationReceipts: unknown[] = [];
  let notifyExecutor = replyExecutor;
  if (reply === 'notify') {
    const { createCliNotificationActionDeps } = await import('@/session/actions/cliActionDeps/notifications');
    const { notificationSettingsFixture } = await import('@/notifications/activity/activityNotification.testkit');
    const settings = notificationSettingsFixture({});
    const serverHttpBaseUrl = 'https://home.example.test';
    const { runWithServerHttpBaseUrl } = await import('@/api/client/serverHttpBaseUrl');
    setActiveAccountSettingsSnapshot({ source: 'network', settings, settingsVersion: 1, loadedAtMs: 1,
      settingsSecretsReadKeys: [], scopeKey: runWithServerHttpBaseUrl(serverHttpBaseUrl, () => resolveAccountSettingsScopeKey(credentials)),
      notificationChannelCatalog: notificationCatalogFixture(settings).notificationChannelCatalog });
    const pluginNotifications = createStablePluginNotificationsOwner({ categories: [],
      channels: [{ provenance: 'external', source: { kind: 'path' }, pluginId: 'fixture.alerts',
        definition: { id: 'slack', kind: 'plugin', title: 'Slack', defaultEnabled: true } }],
      activateChannel: async () => {},
      readChannel: () => ({ occurrenceId: 'current', isCurrent: () => true, send: deliveries }),
    });
    const deps = createCliNotificationActionDeps({ credentials, serverHttpBaseUrl, resolvePluginNotifications: () => pluginNotifications });
    notifyExecutor = createActionExecutor({ ...createUnavailableActionTransportDeps(), ...deps,
      notificationsNotifyMe: async (...args) => {
        const receipt = await deps.notificationsNotifyMe(...args);
        notificationReceipts.push(receipt);
        return receipt;
      },
    });
  }
  const promptExecutor = promptReadStatus !== undefined ? createActionExecutor(createCliActionDeps({
    token, credentials, sessionId: '', mode: 'plain', ctx: null,
    serverId: 'server-1', serverHttpBaseUrl: 'https://home.example.test',
  })) : replyExecutor;
  const coordinate = (activeStorage = storage) => createProductionWorkflowRunCoordinator({ token, accountId, machineId, storage: activeStorage,
    workspaceScm: { inspectLocation: async () => null, verifyRecordedWorkspace: async () => 'available' },
    resolveControllerContext, resolveAccountEncryption,
    isAcceptedAuthorizationCurrent: async () => true, resolveMaterializationHost: async input => {
      const host = await productionMaterializationHost(input);
      return { ...host, effects: { ...host.effects, readActionContract: async id =>
        freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))),
        readWorkflowDefinition: async ref =>
        formatWorkflowDefinitionRefV1(ref) === workflowRef ? { sourceKey: workflowRef, definition: chosen } : null } };
    },
    prepareAcceptedWorkspaceTarget: async () => ({ ok: true, workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } } }),
    execution: { ...execution, credentials,
      ...(reply ? { action: { executor: notifyExecutor,
        buildContext: async (source: Parameters<typeof buildWorkflowActionContext>[0]) => ({
          ...buildWorkflowActionContext(source), runtimeAccountId: accountId, serverId: 'server-1', serverIdentityId: 'srv_home',
          ...(reply === 'script' && !interruption ? {
            actionsSettings: ActionsSettingsV1Schema.parse({
              v: 1, actions: { [PROJECT_SCRIPT_RUN_ACTION_ID_V1]: { approvalRequiredSurfaces: ['agent'] } },
            }),
          } : { bypassApprovals: true }),
          externalActionTarget: { kind: 'machine' as const, machineId, project: { machineId, directory: source.workspace.directory } },
          sessionAgentSpawnPolicyV1: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
          agentStartContext: { caller: { kind: 'originless' as const, runId: source.runId, runDepth: source.workDepth },
            baseline: { machineId, directory: source.workspace.directory }, ledSubtreeSessionIds: [], roles: {},
            workDepthLimit: 4, callerPermissionCeiling: source.authorization.admittedPermissionCeiling },
        }),
        observeOperation: async () => ActionOperationSnapshotV1Schema.parse({
          ...scriptOperation, state: 'succeeded', startedAt: 2, settledAt: 3, result: { checked: 'orders' },
        }),
        observeRun: async () => { throw new Error('Unexpected awaited Run'); },
      } } : {}),
      serverIdentityId: 'srv_home',
      detachedRun: { ...execution.detachedRun, actionExecutor: { execute: (id, input, context) =>
        id === 'prompt_doc.get' ? promptExecutor.execute(id, input, context) : readView(id, input, context) } },
    },
  });
  const reaction = { name: 'Owner only', crossingInputs, homeThreshold: {
    direction: condition.direction, threshold: 2, severeThreshold: 1,
  } };
  const followup: WorkflowDefinitionV1['blocks'][number] = own
    ? { kind: 'workflow', id: 'investigate', workflowRef, input: {}, metricReaction: reaction }
    : prompt ? { ...step, document: { text: '', references: [], attachments: [] }, promptArtifactId, metricReaction: reaction }
    : reply === 'script' ? { kind: 'action', id: 'investigate', metricReaction: reaction,
      actionId: PROJECT_SCRIPT_RUN_ACTION_ID_V1, input: {
        workspace: { kind: 'literal', value: { serverId: 'server-1', workspaceId: 'orders-workspace', machineId, rootPath: '/repo' } },
        selection: { kind: 'literal', value: { kind: 'named', name: 'orders' } },
      } }
    : reply === 'notify' ? { kind: 'action', id: 'notify',
      metricReaction: { name: 'Orders', homeThreshold: reaction.homeThreshold },
      actionId: NOTIFICATION_NOTIFY_ME_ACTION_ID, input: { title: { kind: 'literal', value: 'Orders' },
        message: { kind: 'literal', value: 'Orders' }, channelDestinations: { kind: 'literal', value: [slack] } } }
    : reply === 'automation' ? { kind: 'action', id: 'investigate',
      metricReaction: mapped ? reaction : { name: reaction.name, homeThreshold: reaction.homeThreshold },
      actionId: WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID, input: { automationId: { kind: 'literal', value: chosenAutomationId } } }
    : step;
  const currentBinding = edited ? { ...homeViewCheck, granularity: 'hour' as const,
    viewRef: { artifactId: 'updated-view', revision: { headerVersion: 4, bodyVersion: 8 } } } : homeViewCheck;
  const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], homeViewCheck: currentBinding, defaults: {}, blocks: [followup] };
  const payload = { inlineDefinition: definition, workspace: { directory: '/repo' }, executionTarget: { kind: 'session' } };
  const claim = { runId, attempt: 0, expectedRevision: 0, accountCurrentness: witness, automationId,
    automationCause, causeWorkDepth: 0, automationEvidenceEnvelope: JSON.stringify({ t: 'plain', v: {
      ...occurrence, sourceInstanceId: scope.triggerId, sourceContractVersion: 1,
      observationReceivedAt: occurredAt, filter: { version: null, result: 'matched' }, homeViewCheck: investigation,
    } }),
    definitionEnvelope: JSON.stringify(material
      ? { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
        kind: 'automation_template_payload', material: material.material, payload, randomBytes: getRandomBytes,
      }) }
      : { t: 'plain', v: payload }),
  };
  if ('tampered' in variant) {
    await expect(coordinate()(claim)).resolves.toMatchObject({
      state: 'failed', admission: 'refused', reason: 'content_unavailable',
    });
    expect(sent).toEqual([]);
    expect(readView.mock.calls).toEqual([]);
    expect(stored.acceptedEnvelope()).toBeNull();
    return;
  }
  await expect(coordinate()(claim)).rejects.toBe(lostSnapshotAcknowledgement);
  expect(sent).toEqual([]);
  expect(deliveries).not.toHaveBeenCalled();
  const acceptedEnvelope = stored.acceptedEnvelope();
  if (!acceptedEnvelope) throw new Error('Expected the Home Workflow admission to survive');
  if (mode === 'e2ee') expect(acceptedEnvelope).not.toContain('homeViewCheckCrossing');
  // Move the wall clock again before resuming the admitted Run.
  clock.mockReturnValue(end + 2 * duration + 60_000);
  const resume = (signal?: AbortSignal) => coordinate()({ runId, attempt: 0, expectedRevision: stored.run().revision,
    accountCurrentness: witness, acceptedEnvelope, signal });
  if (interruption && reply === 'automation' && !mapped) {
    await expect(resume(interruption.signal)).rejects.toThrow('runtime_interrupted');
    expect(starts).toHaveLength(interrupt === 'before' ? 0 : 1);
    const admitted = stored.rows().filter(({ index }) => index.lifecycle === 'admitting').map(({ index, contentEnvelope }) => {
      const { id, sequence, parentRecordId, memberOrdinal, attempt } = index;
      const progress = openWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
        envelope: parseWorkflowStoredContentEnvelopeV1(contentEnvelope),
        binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: id,
          sequence, parentRecordId, memberOrdinal, attempt } });
      return progress.kind === 'available' ? progress.content.execution : undefined;
    }).find(execution => execution?.kind === 'action' && execution.actionId === WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID);
    if (admitted?.kind !== 'action') throw new Error('Expected the durable Automation Action input');
    const { idempotencyKey } = admitted.input;
    expect(idempotencyKey).toEqual(expect.any(String));
    const resumed = await resume();
    expect(resumed).toMatchObject({ state: 'succeeded' });
    expect(starts).toEqual([{ automationId: chosenAutomationId, idempotencyKey }]);
    expect(dispatchKeys).toEqual(interrupt === 'before' ? [idempotencyKey] : [idempotencyKey, idempotencyKey]);
    return;
  }
  if (interruption && reply === 'script') {
    await expect(resume(interruption.signal)).rejects.toThrow('runtime_interrupted');
    const recovered = await resume();
    expect(recovered).toMatchObject({ state: 'outcome_uncertain', reason: 'outcome_uncertain' });
    expect(starts).toHaveLength(1);
    return;
  }
  if (interruption && mapped) {
    await expect(resume(interruption.signal)).rejects.toThrow('runtime_interrupted');
    expect(starts).toHaveLength(interrupt === 'before' ? 0 : 1);
  }
  let completion = await resume();
  if (reply === 'script') {
    expect(completion).toMatchObject({ state: 'paused', reason: 'approval_required' });
    expect(scriptApproval).toMatchObject({
      actionId: PROJECT_SCRIPT_RUN_ACTION_ID_V1, status: 'open',
      actionArgs: { scriptInput: { observed: 4, when: range } },
      executionOriginV1: { caller: { kind: 'workflowRun', runId } },
    });
    expect(starts).toEqual([]);
    const decision = await replyExecutor.execute('approval.request.decide', { artifactId: approvalArtifactId, decision: 'approve' }, {
      surface: 'ui', authority: 'present_user', serverId: 'server-1', serverIdentityId: 'srv_home', runtimeAccountId: accountId,
    });
    expect(decision.ok, JSON.stringify(decision)).toBe(true);
    completion = await resume();
  }
  expect(readView.mock.calls).toEqual([]);
  if (promptReadStatus !== undefined) {
    expect(promptReadHeaders).toEqual([expect.objectContaining({ Authorization: `Bearer ${token}` })]);
    expect(stored.run()).toMatchObject({ state: restricted ? 'failed' : 'interrupted', errorCode: 'prompt_doc_not_found' });
    expect(sent).toEqual([]);
    return;
  }
  expect(completion.state, JSON.stringify(completion)).toBe('succeeded');
  const chart = { kind: 'data_view', artifactId: viewRef.artifactId, revision: viewRef.revision.bodyVersion, chart: crossing.chart };
  const reading = { observed: 4, allowed: 4.5, when: range, chart };
  if (reply === 'notify') {
    expect(deliveries.mock.calls.map(([delivery]) => delivery)).toEqual([expect.objectContaining({ ...slack, body: '4 on Wednesday. You wanted to know below 4.5.' })]);
    expect(notificationReceipts).toEqual([{ attemptedChannels: 1, deliveredChannels: 1, reached: [slack] }]);
    return;
  }
  if (reply) {
    expect(starts).toEqual([reply === 'script' ? reading
      : { automationId: chosenAutomationId, idempotencyKey: expect.any(String) }]);
    expect(sent).toEqual([]);
    if (mapped) {
      const manualCause = { kind: 'manual' as const, invokedAt: Date.now() };
      const childRunId = randomUUID();
      const childStorage = createWorkflowRunStorageTestkit({ accountId, runId: childRunId, machineId,
        origin: { kind: 'automation', automationId: chosenAutomationId, cause: manualCause },
        ...(recipientPublicKey ? { keyCensus: { runId: childRunId, ownerAccountId: accountId, access: 'owner' as const,
          visibleTeamId: null, ownerAccountCurrentness: witness, encryptionMode: witness.mode, dataEncryptionKey: null,
          callerDataEncryptionKey: null, recipients: [], ownerWriteRecipient: { kind: 'other' as const,
            publicKey: encodeBase64(recipientPublicKey), bindingFingerprint: computeContentPublicKeyFingerprint(recipientPublicKey) },
        } } : {}),
      });
      const writePolicy = admitAccountWritePolicy({ mode, accountScopedWriteV2At: null });
      const seal = (payload: unknown) =>
        JSON.stringify(material
          ? { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
            kind: 'automation_template_payload', material: material.material, writePolicy, payload, randomBytes: getRandomBytes,
          }) }
          : { t: 'plain', v: payload });
      expect(dispatchWorkflowInputs).toEqual(interrupt === 'after' ? [reading, reading] : [reading]);
      expect(dispatchKeys).toEqual(dispatchWorkflowInputs.map(() => dispatchKeys[0]));
      const inputs = z.record(z.string(), z.unknown()).parse(dispatchWorkflowInputs[0]);
      await expect(coordinate(childStorage)({
        runId: childRunId, attempt: 0, expectedRevision: 0, accountCurrentness: witness,
        automationId: chosenAutomationId, automationCause: manualCause, causeWorkDepth: 0,
        definitionEnvelope: seal({ ...payload, inlineDefinition: chosen, inputs }),
      })).resolves.toMatchObject({ state: 'succeeded' });
      expect(sent).toHaveLength(1);
      const fragments = sent[0]!.split('\n').filter(line => line.startsWith('{"author":'))
        .map(line => z.object({ text: z.string() }).parse(JSON.parse(line)).text);
      expect(fragments.slice(0, 3)).toEqual(['4', '4.5', JSON.stringify(range)]);
      expect(JSON.parse(fragments[3]!)).toEqual(chart);
    }
    return;
  }
  expect(sent).toHaveLength(1);
  if (prompt) {
    expect(sent[0]).toContain('Read the saved orders prompt');
    const fragments = sent[0]!.split('\n').filter(line => line.startsWith('{"author":'))
      .map(line => z.object({ text: z.string() }).parse(JSON.parse(line)).text);
    expect(fragments.filter(fragment => fragment.startsWith('{')).map(fragment => JSON.parse(fragment))).toContainEqual(reading);
    expect(claim.definitionEnvelope).not.toContain('Owner only');
    expect(claim.automationEvidenceEnvelope).not.toContain('threshold');
    return;
  }
  if (own) {
    expect(look.investigation.crossing).toMatchObject({ value: 4, limit: 4.5 });
    const fragments = sent[0]!.split('\n').filter(line => line.startsWith('{"author":'))
      .map(line => z.object({ text: z.string() }).parse(JSON.parse(line)).text);
    expect(fragments.slice(0, 3)).toEqual(['4', '4.5', JSON.stringify(range)]);
    expect(JSON.parse(fragments[3]!)).toEqual(chart);
    const { resolveWorkflowRunDataKeyV1, WorkflowRunRecipientCensusResponseV1Schema } = await import('@happier-dev/protocol');
    const key = await resolveWorkflowRunDataKeyV1({ encryption: await resolveAccountEncryption(),
      census: WorkflowRunRecipientCensusResponseV1Schema.parse(await stored.execute({ operation: 'run-key.census', runId })) });
    if (key.kind !== 'available') throw new Error(key.reason);
    const completed = stored.rows().filter(row => row.index.lifecycle === 'completed').map(row => {
      const { id, sequence, parentRecordId, memberOrdinal, attempt } = row.index;
      return openWorkflowProgressStoredEnvelopeV1({ ...key.encryption.runCrypto, envelope: parseWorkflowStoredContentEnvelopeV1(row.contentEnvelope),
        binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: id, sequence, parentRecordId, memberOrdinal, attempt } });
    });
    expect(completed).toContainEqual(expect.objectContaining({ kind: 'available', content: expect.objectContaining({
      invocationPath: { blockId: 'investigate', scope: [] }, result: 'investigated',
    }) }));
    if (mode === 'e2ee') {
      expect(claim.definitionEnvelope).not.toContain('Owner only');
      expect(claim.automationEvidenceEnvelope).not.toContain('threshold');
    }
    return;
  }
  const instructions = sent[0]!.split('\n\n').find(part => part.startsWith(`For ${label} the number was 4.`));
  const { formatWorkflowMetricAlertPeriodLabel } = await import('@happier-dev/protocol/workflows/workflowMetricAnomalyV1');
  const earlierLabel = (index: number) => formatWorkflowMetricAlertPeriodLabel(periods[index]!.period.to, periods[index]!.period.from);
  expect(instructions?.split('\n')).toEqual([
    `For ${label} the number was 4.`,
    'You wanted to know below 4.5.',
    `For ${earlierLabel(1)} the number was 3.`,
    `For ${earlierLabel(2)} the number was 9.`,
  ]);
  expect(instructions).not.toContain('{');
  expect(sent[0]).not.toContain('The number is now');
  if (edited) expect(sent[0]).toContain(editedPrompt);
});

it.each([
  { mode: 'plain', outage: null },
  { mode: 'e2ee', outage: null },
  { mode: 'plain', outage: 'measurement' },
  { mode: 'plain', outage: 'completed-http-reset' },
  { mode: 'plain', outage: 'read-admission-request' },
  { mode: 'plain', outage: 'read-admission-answer' },
  { mode: 'plain', outage: 'read-admission-gateway' },
  { mode: 'plain', outage: 'read-admission-gateway-stop' },
  { mode: 'plain', outage: 'read-admission-pause' },
  { mode: 'plain', outage: 'read-admission-stop' },
  { mode: 'plain', outage: 'read-admission-shutdown' },
  { mode: 'plain', outage: 'failed-measurement' },
  { mode: 'plain', outage: 'failed-measurement-named-restart' },
] as const)('runs the reviewed experiment recipe on the Home crossing ($mode, $outage)', async ({ mode, outage }) => {
  const { HOME_VIEW_CHECK_REACHED_EVENT_REF_V1: eventRef } = await import('@happier-dev/protocol/dataViews/homeViewCheckV1');
  const { AutomationRunPluginEventTriggerEvidenceV1Schema } = await import('@happier-dev/protocol/automations/automationRunExecutionRecipeV1');
  const viewRef = { artifactId: 'owner-view', revision: { headerVersion: 3, bodyVersion: 7 } };
  const homeViewCheck = { automationId: 'home-check', triggerId: 'view-check-trigger', viewRef, granularity: 'day' as const };
  const automationId = 'investigation-workflow';
  const triggerId = AutomationTriggerIdSchema.parse('home-crossing-trigger');
  const occurredAt = Date.UTC(2026, 11, 24);
  const updatedAt = Date.UTC(2026, 11, 26, 12);
  vi.spyOn(Date, 'now').mockReturnValue(updatedAt);
  const occurrence = { v: 1 as const, kind: 'pluginEvent' as const, eventRef,
    sourceSelectorId: '9d5af559-2c82-4c22-b6a0-ecabce38a631', occurredAt, occurrenceId: 'home-crossing',
    payload: { automationId: homeViewCheck.automationId, triggerId: homeViewCheck.triggerId,
      viewId: viewRef.artifactId, viewRevision: viewRef.revision.bodyVersion, at: occurredAt, reached: true } };
  const automationCause = AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'pluginEvent', triggerId, triggerRevision: 1,
    occurredAt, occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: occurrence }),
    evidence: { eventRef, sourceSelectorId: occurrence.sourceSelectorId } });
  const machineKey = new Uint8Array(32).fill(7);
  const contentRoot = new Uint8Array(32).fill(9);
  const ownToken = `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.sig`;
  const credentials = { token: ownToken, encryption: mode === 'e2ee' ? {
    type: 'dataKey' as const, publicKey: x25519.getPublicKey(machineKey), machineKey, contentRoot,
  } : null };
  const material = mode === 'e2ee' ? createCliAccountScopedCryptoMaterialSnapshot(credentials) : null;
  if (mode === 'e2ee' && !material?.contentPublicKeyFingerprint) throw new Error('Expected the Account key snapshot');
  const witness = material?.contentPublicKeyFingerprint
    ? { mode: 'e2ee' as const, version: 1, contentKeyFingerprint: material.contentPublicKeyFingerprint }
    : { mode: 'plain' as const, version: 1, contentKeyFingerprint: null };
  const resolveEncryption = async () => ({ kind: 'available' as const, witness, ...(material ? { material } : {}) });
  const start = occurredAt - 86_400_000;
  const crossing = { period: { from: start, to: occurredAt }, value: 3, limit: 5,
    chart: { points: [{ value: 3, periodStart: start, periodEnd: occurredAt }], pointIndex: 0 } };
  const automationEvidence = AutomationRunPluginEventTriggerEvidenceV1Schema.parse({
    ...occurrence, sourceInstanceId: homeViewCheck.triggerId, sourceContractVersion: 1,
    observationReceivedAt: occurredAt, filter: { version: null, result: 'matched' },
    homeViewCheck: material ? await sealHomeCheckFixture(crossing, { ...occurrence.payload, homeId: 'srv_home' }, material.material)
      : { at: occurredAt, evidence: { t: 'plain', v: crossing } },
  });
  const recipientPublicKey = material ? await deriveAccountXWingDraft11PublicKey(contentRoot) : null;
  const seal = (kind: 'automation_template_payload' | 'automation_trigger_evidence', payload: unknown) => JSON.stringify(material
    ? { t: 'encrypted', c: sealAccountScopedBlobCiphertext({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      kind, material: material.material, payload, randomBytes: getRandomBytes }) }
    : { t: 'plain', v: payload });
  const stored = createWorkflowRunStorageTestkit({ accountId, runId, machineId,
    origin: { kind: 'automation', automationId, cause: automationCause }, now: new Date(updatedAt).toISOString(),
    ...(recipientPublicKey ? { keyCensus: { runId, ownerAccountId: accountId, access: 'owner' as const, visibleTeamId: null,
      ownerAccountCurrentness: witness, encryptionMode: 'e2ee' as const, dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [],
      ownerWriteRecipient: { kind: 'other' as const, publicKey: encodeBase64(recipientPublicKey),
        bindingFingerprint: computeContentPublicKeyFingerprint(recipientPublicKey) } } } : {}) });
  let connection = { phase: 'online' as 'online' | 'offline', failure: null, lastConnectedAt: 1 };
  const connectionListeners = new Set<(state: typeof connection) => void>();
  const homeReadConnection = {
    read: () => connection,
    subscribe(listener: (state: typeof connection) => void) {
      connectionListeners.add(listener);
      listener(connection);
      return () => { connectionListeners.delete(listener); };
    },
  };
  let disconnected = false;
  let offlineRequests = 0;
  let reconnectScheduled = false;
  let admissionAttempts = 0;
  let admissionKept = false;
  const admissionTimes: number[] = [];
  const admissionWrites: string[] = [];
  const controller = new AbortController();
  const disconnect = () => {
    disconnected = true;
    connection = { ...connection, phase: 'offline' };
    connectionListeners.forEach(listener => listener(connection));
  };
  const httpReset = Promise.withResolvers<void>();
  let completedFactAttempts = 0;
  const failedMeasurement = outage === 'failed-measurement' || outage === 'failed-measurement-named-restart';
  const { createHttpStatusError } = await import('@/api/client/httpStatusError');
  let failedMeasurementId: string | undefined;
  const failedMeasurementSaved = Promise.withResolvers<string>();
  const storage: typeof stored = { ...stored, async execute(operation, options) {
    if (outage === 'completed-http-reset' && operation.operation === 'invocations.fact'
      && operation.lifecycle === 'completed' && commands.length === 2) {
      if (++completedFactAttempts === 1) {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        httpReset.resolve();
        throw Object.assign(new Error('HTTP connection reset'), { code: 'ECONNRESET' });
      }
    }
    // The Home goes away while the step that only reads saved readings is being admitted.
    const admitsRead = outage?.startsWith('read-admission') === true
      && (operation.operation === 'invocations.admit' || operation.operation === 'invocations.fact')
      && JSON.stringify(operation).includes('"lifecycle":"admitting"')
      && JSON.stringify(operation).includes('workflow.experiment.evaluate');
    if (admitsRead && !admissionKept) {
      admissionAttempts++;
      admissionTimes.push(performance.now());
      admissionWrites.push(operation.operation);
    }
    // The Home stays connected and answers reads; only this one write is refused at the gateway.
    if (admitsRead && outage.startsWith('read-admission-gateway')
      && (admissionAttempts <= 3 || outage === 'read-admission-gateway-stop')) {
      if (outage === 'read-admission-gateway-stop') setTimeout(() => stored.requestControl('cancel_requested'), 100);
      throw createHttpStatusError(503, 'Home restarting', undefined, 'server_restarting');
    }
    if (connection.phase === 'offline') {
      if (failedMeasurement && operation.operation === 'invocations.fact' && operation.lifecycle === 'failed'
        && typeof operation.invocationId === 'string') {
        failedMeasurementId = operation.invocationId;
      }
      offlineRequests++;
      if (!reconnectScheduled) {
        reconnectScheduled = true;
        const reconnect = () => {
          reconnectScheduled = false;
          connection = { ...connection, phase: 'online', lastConnectedAt: connection.lastConnectedAt + 1 };
          connectionListeners.forEach(listener => listener(connection));
        };
        if (outage === 'read-admission-shutdown') controller.abort();
        else if (outage?.startsWith('read-admission')) {
          if (outage === 'read-admission-pause') stored.requestControl('pause_requested');
          if (outage === 'read-admission-stop') stored.requestControl('cancel_requested');
          // A longer outage: nothing may be sent again before the Home is back.
          setTimeout(reconnect, 300);
        } else setImmediate(reconnect);
      }
      if (outage === 'failed-measurement-named-restart') {
        throw createHttpStatusError(503, 'Home restarting', undefined, 'server_restarting');
      }
      throw Object.assign(new Error('Home stopped'), { code: 'ECONNREFUSED' });
    }
    // The second lost answer belongs to the row the first one already stored.
    const losesAdmission = admitsRead && !outage.startsWith('read-admission-gateway')
      && (!disconnected || (outage === 'read-admission-answer' && admissionAttempts === 2));
    if (losesAdmission && outage === 'read-admission-request') {
      disconnect();
      throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    }
    const result = await stored.execute(operation, options);
    if (losesAdmission) {
      disconnect();
      throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    }
    admissionKept ||= admitsRead;
    if (failedMeasurementId !== undefined && operation.operation === 'invocations.fact'
      && operation.invocationId === failedMeasurementId && operation.lifecycle === 'failed') {
      failedMeasurementSaved.resolve(failedMeasurementId);
    }
    return result;
  } };
  const { IMPROVE_THROUGH_EXPERIMENTS_WORKFLOW_V1, bindReviewedExperimentCommandsV1, readSavedExperimentCommandsV1 } =
    await import('@happier-dev/protocol/workflows/builtins/improveThroughExperiments');
  const { execSync } = await import('node:child_process');
  const measurementScript = 'if(process.env.FIXTURE_FAIL) process.exit(7); console.log(JSON.stringify({revision:process.env.FIXTURE_COMMIT,environment:"browser",runner:"fixture",reading:{kind:"value",measure:"p95",subject:"price",unit:"ms",period:{from:0,to:1},value:Number(process.env.FIXTURE_VALUE),coverage:"complete"}}))';
  const fixtureCommand = JSON.stringify(process.execPath) + " -e '" + measurementScript + "'";
  const { definition: recipe, inputs } = bindReviewedExperimentCommandsV1(IMPROVE_THROUGH_EXPERIMENTS_WORKFLOW_V1, {
    objective: 'Reduce latency', conditions: [{ kind: 'measure', id: 'speed', name: 'Latency', measure: 'p95', unit: 'ms',
      subject: 'price', comparator: 'lt', target: '1', precision: 2, mustStay: false, proof: 'self' }], measurement: fixtureCommand,
    measurementFiles: ['fixture'], mode: 'keep_trying', afterRound: 'ask_me', boldness: 'careful', maxTries: 3, maxElapsedMs: 60_000,
  });
  const definition: WorkflowDefinitionV1 = { ...recipe, homeViewCheck };
  const artifacts: Parameters<Parameters<typeof createWorkflowDefinitionActions>[0]['artifactStore']['create']>[0][] = [];
  const unavailable = async (): Promise<never> => { throw new Error('Unexpected Artifact operation'); };
  const definitions = createWorkflowDefinitionActions({ encodeListCursor: () => '',
    artifactStore: { read: unavailable, list: unavailable, update: unavailable, delete: unavailable,
      create: async input => { artifacts.push(input); return { acknowledged: { artifactId: input.artifactId, header: input.header,
        body: input.body, revision: { headerVersion: 1, bodyVersion: 1 }, access: 'owner' as const, ownerAccountId: accountId } }; } } });
  await definitions.create({ definitionId: runId, metadata: { title: 'Reduce latency' }, definition }, undefined,
    { surface: 'ui', authority: 'present_user', runtimeAccountId: accountId, actionCaller: { kind: 'host' } });
  const [artifact] = artifacts;
  if (!artifact) throw new Error('Expected the saved experiment Workflow');
  const release = publishServerHttpRuntimeOrigin('https://claim-home.example.test/', 'https');
  onTestFinished(release);
  const key = material ? await createResourceDataKey({ mode: 'e2ee', suite: 'self', purpose: 'artifact', credentials }) : null;
  const encode = (value: unknown) => key?.mode === 'e2ee' ? encodeBase64(encryptWithDataKey(value, key.dataKey))
    : encodePlainArtifactStoredContent(value);
  const get = vi.mocked(axios.get).getMockImplementation();
  vi.mocked(axios.get).mockImplementation(async (url, config) => url.endsWith(`/v1/artifacts/${runId}`) ? ({ status: 200, data: {
    id: runId, dataEncryptionKey: key?.mode === 'e2ee' ? key.dataEncryptionKey : ARTIFACT_PLAIN_DATA_KEY_MARKER, ownerAccountId: accountId, access: 'owner', encryptionMode: mode,
    headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1, bodyWrittenBy: accountId,
    ...(!material ? { provenance: plainDetails(1, { savedBy: artifact.savedBy }) } : {}),
    header: encode(artifact.header), body: encode({ body: artifact.body }),
  } }) : get!(url, config));
  const debug = vi.spyOn(logger, 'debug');
  const enqueue = vi.fn<NonNullable<WorkflowProductionExecutionDeps['sessionInput']>['enqueue']>(
    async request => ({ status: 'accepted', localId: deriveWorkflowSessionInputLocalIdV2(request.workflow) }));
  const baseExecution = productionExecution({
    enqueue,
    observe: async ({ sessionId, localId }) => ({ ok: true, sessionId, localId,
      result: { kind: 'final_text', text: JSON.stringify({ idea: 'Cache prices', change: 'Added caching', lesson: 'Cache per currency' }) } }),
  });
  const commands: number[] = [];
  const owner = createWorkflowAccountRunActionOwner({ resolveAccountId: async () => accountId, storage,
    definitions: { get: async () => { throw new Error('Review needs no definition'); } }, resolveEncryption,
    normalizeAbsolutePath: path => path, randomBytes: () => { throw new Error('Plain Account needs no keys'); },
  });
  const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
    scmActionExecute: async ({ actionId }) => {
      if (actionId !== 'scm.diffSummary.capture') throw new Error('Unexpected SCM action');
      return { success: true, changedPaths: [] };
    },
    machineCommandRun: async ({ command }) => {
      expect(command).toBe(fixtureCommand);
      const isCandidate = commands.length > 0;
      const value = isCandidate ? 3 : 9;
      const failsDuringRestart = failedMeasurement && commands.length === 1;
      const env = { ...process.env, FIXTURE_COMMIT: (isCandidate ? 'b' : 'a').repeat(40), FIXTURE_VALUE: String(value) };
      commands.push(value);
      if (failsDuringRestart) {
        disconnect();
        try {
          execSync(command, { encoding: 'utf8', env: { ...env, FIXTURE_FAIL: '1' } });
        } catch (error) {
          expect(error).toMatchObject({ status: 7 });
          // The machine transport returns the shell's definitive failure to the Action executor.
          return { ok: false, errorCode: 'command_failed', error: 'command_failed', details: { exitCode: 7, stdout: '', stderr: '' } };
        }
        throw new Error('Expected the command to exit 7');
      }
      const stdout = execSync(command, { encoding: 'utf8', env });
      if (outage === 'measurement' && commands.length === 2) disconnect();
      return { exitCode: 0, stdout, stderr: '', report: JSON.parse(stdout) };
    },
  });
  const context = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'yolo' } as const;
  const { buildWorkflowActionContext } = await import('./workflowActionContext');
  const execution: WorkflowProductionExecutionDeps = { ...baseExecution, credentials,
    sessionStartup: async () => ({ sessionId: 'session-1' }),
    action: { executor, buildContext: async params => ({
      ...buildWorkflowActionContext(params), runtimeAccountId: accountId, serverId: 'server-1', authority: 'account_automation', bypassApprovals: true,
      externalActionTarget: { kind: 'machine', machineId,
        project: { machineId, directory: params.workspace?.directory ?? '/repo' } },
    }),
      observeRun: async () => { throw new Error('Unexpected awaited Run'); } },
    detachedRun: { ...baseExecution.detachedRun, actionExecutor: { execute: async (id, input) => {
      if (id !== 'action.invoke') throw new Error(`Unexpected detached Action: ${id}`);
      const range = (input as { input: { range: { from: number; to: number } } }).input.range;
      return { ok: true, result: { periods: [{ period: range, value: 91.25 }],
        provenance: { queryRef: viewRef.artifactId, completeness: { complete: true } } } };
    } } } };
  const coordinate = createProductionWorkflowRunCoordinator({ token: 'token', accountId, machineId, storage,
    ...{ homeReadConnection },
    workspaceScm: { inspectLocation: async () => null, verifyRecordedWorkspace: async () => 'available',
      realizeWorktree: async () => ({ directory: '/repo/candidate', checkoutRootPath: '/repo/candidate', branchName: 'candidate' }) },
    resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation', runtimeAccountId: accountId, callerPermissionMode: 'yolo' }),
    resolveAccountEncryption: resolveEncryption, isAcceptedAuthorizationCurrent: async () => true,
    resolveMaterializationHost: async input => {
      const host = await productionMaterializationHost(input);
      return { ...host, roleSelection: { defaultEngine: { agentTargetKey: 'agent:happier.agent.codex/codex' } },
        effects: { ...host.effects, readActionContract: async id =>
          freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))) } };
    },
    prepareAcceptedWorkspaceTarget: async () => ({ ok: true,
      workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' }, originalCommittedRevision: 'a'.repeat(40) } }),
    execution: { ...execution, serverIdentityId: 'srv_home' },
  });
  const claim = { runId, attempt: 0, expectedRevision: 0, accountCurrentness: witness, automationId,
    automationCause, causeWorkDepth: 0, automationEvidenceEnvelope: seal('automation_trigger_evidence', automationEvidence),
    workflowDefinitionId: runId,
    ...(material ? { triggerDefinitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
      mode: 'e2ee', material: material.material, randomBytes: getRandomBytes,
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      binding: { v: 1, automationId, triggerId, triggerRevision: 1, triggerKind: 'pluginEvent',
        eventRef, sourceSelectorId: occurrence.sourceSelectorId },
      definition: { v: 1, sourceInstanceId: automationEvidence.sourceInstanceId, displayLabel: 'Home crossing',
        filter: null, maximumObservationAgeMs: null, sourceConfig: {} },
    })) } : {}),
    definitionEnvelope: seal('automation_template_payload', { inputs,
      workflowTarget: { workflowDefinitionId: runId, owner: { kind: 'account', accountId } },
      workspace: { directory: '/repo' }, executionTarget: { kind: 'session' } }),
  };
  const coordination = coordinate({ ...claim, signal: controller.signal, storageSignal: controller.signal });
  if (outage === 'read-admission-pause' || outage === 'read-admission-stop' || outage === 'read-admission-shutdown') {
    await coordination.catch(() => {});
    expect(admissionAttempts).toBe(1);
    expect(stored.rows().filter(row => row.index.lifecycle === 'outcome_uncertain')).toEqual([]);
    return;
  }
  if (outage === 'read-admission-gateway-stop') {
    await coordination.catch(() => {});
    expect(admissionAttempts).toBe(2);
    expect(stored.rows().filter(row => row.index.lifecycle === 'outcome_uncertain')).toEqual([]);
    return;
  }
  if (failedMeasurement) {
    try {
      const id = await Promise.race([failedMeasurementSaved.promise, coordination.then(result => {
        throw new Error(`The Run ended without publishing the failed command: ${JSON.stringify(result)}`);
      })]);
      expect(offlineRequests).toBeGreaterThan(0);
      expect(commands).toEqual([9, 3]);
      expect(stored.rows().filter(row => row.index.lifecycle === 'outcome_uncertain')).toEqual([]);
      const failed = stored.rowById(id);
      expect(failed?.index.lifecycle).toBe('failed');
      expect(failed?.contentEnvelope).toContain('command_failed');
    } finally {
      controller.abort();
      await coordination.catch(() => {});
    }
    return;
  }
  if (outage === 'completed-http-reset') {
    const { DEFAULT_MANAGED_CONNECTION_POLICY } = await import('@happier-dev/connection-supervisor');
    try {
      await Promise.race([coordination, httpReset.promise]);
      await vi.advanceTimersByTimeAsync(DEFAULT_MANAGED_CONNECTION_POLICY.backoffMinMs);
      expect(completedFactAttempts).toBeGreaterThan(1);
      expect(connection).toMatchObject({ phase: 'online', lastConnectedAt: 1 });
    } finally {
      vi.useRealTimers();
      if (completedFactAttempts < 2) controller.abort();
      await coordination.catch(() => {});
    }
  }
  const result = await coordination;
  if (outage === 'measurement' || outage === 'read-admission-request' || outage === 'read-admission-answer') {
    expect(offlineRequests).toBeGreaterThan(0);
    expect(stored.rows().filter(row => row.index.lifecycle === 'outcome_uncertain')).toEqual([]);
  }
  if (outage === 'read-admission-request') {
    // One lost and one repeated admission, and one waiting read, however long the Home stays away.
    expect({ admissionAttempts, offlineRequests }).toEqual({ admissionAttempts: 2, offlineRequests: 1 });
  }
  if (outage === 'read-admission-answer') {
    // The row is already stored when its second answer is lost too; it is read again and its write repeated.
    expect({ admissionWrites, offlineRequests }).toEqual({
      admissionWrites: ['invocations.admit', 'invocations.fact', 'invocations.fact'], offlineRequests: 2 });
  }
  if (outage === 'read-admission-gateway') {
    expect({ admissionAttempts, offlineRequests }).toEqual({ admissionAttempts: 4, offlineRequests: 0 });
    for (const [index, at] of admissionTimes.slice(1).entries()) expect(at - admissionTimes[index]!).toBeGreaterThanOrEqual(900);
    expect(stored.rows().filter(row => row.index.lifecycle === 'outcome_uncertain')).toEqual([]);
  }
  const acceptedEnvelope = stored.acceptedEnvelope();
  if (!acceptedEnvelope) throw new Error(JSON.stringify({
    result, refused: debug.mock.calls.filter(([message]) => String(message).includes('Trigger admission refused')),
  }));
  if (mode === 'e2ee') {
    expect(parseWorkflowStoredContentEnvelopeV1(acceptedEnvelope)).toMatchObject({ t: 'encrypted' });
    expect(acceptedEnvelope).not.toContain(fixtureCommand);
    return;
  }
  expect(result).toMatchObject({ state: 'waiting_for_review' });
  expect(commands).toEqual([9, 3]);
  expect(enqueue).toHaveBeenCalledOnce();
  const hold = stored.rows().find(row => row.index.lifecycle === 'waiting_for_review');
  if (!hold) throw new Error('Expected the experiment to ask the person');
  expect(hold.contentEnvelope).toContain('ask-me');
  await owner.execute({ actionId: 'workflow.run.invocations.complete_review',
    input: { runId, invocation: { recordId: hold.index.id }, expectedContentRevision: hold.index.contentRevision,
      mode: 'use_result', value: 'finish' }, context });
  await expect(coordinate({ runId, attempt: 0, expectedRevision: stored.run().revision,
    accountCurrentness: witness, acceptedEnvelope })).resolves.toMatchObject({ state: 'succeeded' });
  const completedRows = stored.rows().map(row => row.index.id);
  const completedCommands = [...commands];
  await expect(coordinate({ ...claim, expectedRevision: stored.run().revision })).rejects.toThrow('currentness_conflict');
  expect(stored.run().state).toBe('succeeded');
  expect(stored.rows().map(row => row.index.id)).toEqual(completedRows);
  expect(enqueue).toHaveBeenCalledOnce();
  expect(commands).toEqual(completedCommands);
  const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
    binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, envelope: parseWorkflowStoredContentEnvelopeV1(acceptedEnvelope) });
  if (opened.kind !== 'available') throw new Error('Stored experiment snapshot unavailable');
  const { resolveWorkflowRunStartInputsV1 } = await import('@happier-dev/protocol/workflows/workflowStartPreparationV1');
  expect(opened.content.definition.starterOrigin).toBe(recipe.starterOrigin);
  expect(opened.content.inputs).toEqual(resolveWorkflowRunStartInputsV1(definition, inputs, 'trigger'));
  expect(opened.content.inputs).not.toHaveProperty('measurement');
  expect(readSavedExperimentCommandsV1(opened.content.authoredDefinition)).toMatchObject({ measurement: fixtureCommand });
});

it.each(['plain', 'e2ee'] as const)('reserves the same Event reading separately for each admitted subject (%s)', async mode => {
  const automationId = 'event-observation';
  const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
  const machineKey = new Uint8Array(32).fill(7);
  const contentRoot = new Uint8Array(32).fill(9);
  const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.sig`;
  const credentials = { token, encryption: mode === 'e2ee' ? {
    type: 'dataKey' as const, publicKey: x25519.getPublicKey(machineKey), machineKey, contentRoot,
  } : null };
  const material = mode === 'e2ee' ? createCliAccountScopedCryptoMaterialSnapshot(credentials) : null;
  if (mode === 'e2ee' && !material?.contentPublicKeyFingerprint) throw new Error('Missing Account key');
  const encryption = material?.contentPublicKeyFingerprint
    ? { kind: 'available' as const, material, witness: {
      mode: 'e2ee' as const, version: 1, contentKeyFingerprint: material.contentPublicKeyFingerprint,
    } }
    : { kind: 'available' as const, witness: { mode: 'plain' as const, version: 1, contentKeyFingerprint: null } };
  const accountCurrentness = encryption.witness;
  const publicKey = material ? await deriveAccountXWingDraft11PublicKey(contentRoot) : null;
  const seal = (kind: 'automation_template_payload' | 'automation_trigger_evidence', payload: unknown) =>
    JSON.stringify(material
      ? { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
        kind, material: material.material, payload, randomBytes: getRandomBytes,
      }) }
      : { t: 'plain', v: payload });
  const definition: WorkflowDefinitionV1 = {
    version: 1, defaults: {},
    inputs: [{ name: 'reading', valueType: 'string', required: true }],
    observationFingerprint: { kind: 'input', name: 'reading' },
    blocks: [{ kind: 'if', id: 'check', when: { kind: 'compare', operator: 'eq',
      left: { kind: 'literal', value: true }, right: { kind: 'literal', value: false } },
    then: [{ kind: 'finish', id: 'empty', outcome: 'no_work' }], otherwise: [] }],
  };
  const reservations = new Map<string, string>();
  const eventRef = { pluginId: 'fixture.events', localId: 'changed' };
  const sourceSelectorId = AutomationSourceSelectorIdV1Schema.parse(randomUUID());
  const sourceInstanceId = randomUUID();
  const run = async (subjectKey?: string) => {
    const id = randomUUID();
    const occurrence = { v: 1 as const, kind: 'pluginEvent' as const, occurredAt: 1, occurrenceId: id,
      eventRef, sourceSelectorId, payload: {} };
    const evidence = { ...occurrence, sourceInstanceId, sourceContractVersion: 1,
      observationReceivedAt: 1, filter: { version: null, result: 'matched' } };
    const automationCause = AutomationRunCauseSchema.parse({
      kind: 'trigger', triggerKind: 'pluginEvent', triggerId, triggerRevision: 1, occurredAt: 1,
      evidence: { eventRef, sourceSelectorId },
      occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: occurrence }),
    });
    const home = createWorkflowRunStorageTestkit({ accountId, runId: id, machineId,
      origin: { kind: 'automation', automationId, cause: automationCause },
      ...(publicKey ? { keyCensus: { runId: id, ownerAccountId: accountId, access: 'owner', visibleTeamId: null,
        ownerAccountCurrentness: accountCurrentness, encryptionMode: accountCurrentness.mode, dataEncryptionKey: null,
        callerDataEncryptionKey: null, recipients: [], ownerWriteRecipient: { kind: 'other', publicKey: encodeBase64(publicKey),
          bindingFingerprint: computeContentPublicKeyFingerprint(publicKey) } } } : {}),
    });
    const result = await createProductionWorkflowRunCoordinator({
      token: credentials.token, accountId, machineId,
      storage: { ...home, async execute(operation, options) {
        if (operation.operation !== 'observation.reserve') return home.execute(operation, options);
        if (typeof operation.key !== 'string' || typeof operation.runId !== 'string') {
          throw new Error('Invalid observation reservation fixture input');
        }
        const incumbent = reservations.get(operation.key);
        if (incumbent) return { reserved: false, runId: incumbent };
        reservations.set(operation.key, operation.runId);
        return { reserved: true, runId: operation.runId };
      } },
      execution: { ...productionExecution(), credentials },
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation' }),
      resolveAccountEncryption: async () => encryption,
      isAcceptedAuthorizationCurrent: async () => true,
      prepareAcceptedWorkspaceTarget: async () => ({ ok: true, workspaceTarget: {
        project: { machineId, directory: '/repo', checkoutRootPath: '/repo' },
      } }),
      resolveMaterializationHost: productionMaterializationHost,
      workspaceScm: { inspectLocation: async () => null, verifyRecordedWorkspace: async () => 'available' },
    })({
      runId: id, attempt: 0, expectedRevision: 0, automationId, automationCause, accountCurrentness, causeWorkDepth: 0,
      ...(subjectKey === undefined ? {} : { eventSubject: { subjectKind: 'plugin' as const, subjectKey } }),
      automationEvidenceEnvelope: seal('automation_trigger_evidence', evidence),
      triggerDefinitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
        ...(material ? { mode: 'e2ee' as const, material: material.material, randomBytes: getRandomBytes,
          writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }) } : { mode: 'plain' as const }),
        binding: { v: 1, automationId, triggerId, triggerRevision: 1, triggerKind: 'pluginEvent', eventRef, sourceSelectorId },
        definition: { v: 1, sourceInstanceId: evidence.sourceInstanceId, displayLabel: 'Changed', filter: null,
          maximumObservationAgeMs: null, sourceConfig: {} },
      })),
      definitionEnvelope: seal('automation_template_payload', {
        inlineDefinition: definition, workspace: { directory: '/repo' }, executionTarget: { kind: 'session' },
        inputs: { reading: 'same reading' },
      }),
    });
    return result;
  };

  const a = Buffer.alloc(32, 1).toString('base64url');
  const b = Buffer.alloc(32, 2).toString('base64url');
  const first = await run(a);
  expect(first, JSON.stringify(first)).toMatchObject({ state: 'succeeded' });
  expect.soft(await run(b)).toMatchObject({ state: 'succeeded' });
  expect.soft(await run(a)).toMatchObject({ state: 'skipped', reason: 'unchanged' });
  expect.soft(await run()).toMatchObject({ state: 'succeeded' });
  expect(await run()).toMatchObject({ state: 'skipped', reason: 'unchanged' });
  expect(reservations.size).toBe(3);
});

it.each([
  ['plain', 'first', 1], ['plain', 'unreadable', 1], ['plain', 'older', 1],
  ['e2ee', 'first', 1], ['e2ee', 'unreadable', 1], ['e2ee', 'older', 1],
  ['plain', 'first', 2], ['plain', 'unreadable', 2],
  ['e2ee', 'first', 2], ['e2ee', 'unreadable', 2],
] as const)('keeps scheduled check continuity distinct in %s with %s history and %i consecutive readings', async (mode, predecessor, consecutiveReadings) => {
  const { plugin } = await import('../../../../../packages/plugins/analytics-views/src/manifest');
  const { WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1: ref } = await import('@happier-dev/protocol/actions/actionIds');
  const { WorkflowInvocationListResultV1Reader, WorkflowRunListRequestV1Schema } =
    await import('@happier-dev/protocol/workflows/actionsV1');
  const { NOTIFICATION_NOTIFY_ME_ACTION_ID: notify } = await import('@happier-dev/protocol/actions/notificationConfigurationActionIds');
  const { PluginPortableReleaseManifestV1Schema } = await import('@happier-dev/protocol/plugins/availability/v1');
  const { createCommittedContributedActionSchemaReader, projectDaemonContributedActionDefinition } =
    await import('@/plugins/runtime/invocation/actions/createCommittedContributedActionDeps');
  const manifest = PluginPortableReleaseManifestV1Schema.parse(plugin.manifest);
  const declared = manifest.contributes.actions.find(action => action.id === ref.localId);
  if (!declared) throw new Error('Expected the Data View series Action');
  const readSeries = projectDaemonContributedActionDefinition(manifest, declared);
  const listActions = () => [readSeries];
  const viewRef = { artifactId: 'orders-view', revision: { headerVersion: 1, bodyVersion: 1 } };
  const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } },
      conversation: { kind: 'existing_session', sessionId: 'session-1', machineId },
    }, blocks: [
    { kind: 'action', id: 'reading', actionId: readSeries.id,
      input: { viewRef: { kind: 'literal', value: viewRef },
        range: { kind: 'metric_series_range', granularity: 'day', seasonality: 'none', previewDays: 30 } } },
    { kind: 'action', id: 'notice', actionId: notify, input: {
      title: { kind: 'literal', value: 'Orders' }, message: { kind: 'literal', value: 'The limit is 50.' },
      open: { kind: 'literal', value: { kind: 'data_view', artifactId: viewRef.artifactId, revision: 1 } },
    }, onlyWhen: { kind: 'threshold', seasonality: 'none', direction: 'above', threshold: 50, cooldownMs: 0,
      consecutiveReadings, series: { kind: 'result', producer: { blockId: 'reading', scope: { kind: 'current' } }, path: [] } } },
    { ...onlyStep, id: 'answer', runWhen: 'always', metricReaction: { name: 'Orders', notifyBlockId: 'notice' } },
  ] };
  const machineKey = new Uint8Array(32).fill(7);
  const contentRoot = new Uint8Array(32).fill(9);
  const credentials = { token: 'token', encryption: mode === 'e2ee' ? {
    type: 'dataKey' as const, publicKey: x25519.getPublicKey(machineKey), machineKey, contentRoot,
  } : null };
  const material = mode === 'e2ee' ? createCliAccountScopedCryptoMaterialSnapshot(credentials) : null;
  const recipientPublicKey = material ? await deriveAccountXWingDraft11PublicKey(contentRoot) : null;
  const resolveAccountEncryption: Parameters<typeof createProductionWorkflowRunCoordinator>[0]['resolveAccountEncryption'] = async () =>
    material?.contentPublicKeyFingerprint ? { kind: 'available', material,
      witness: { mode: 'e2ee', version: 1, contentKeyFingerprint: material.contentPublicKeyFingerprint } }
      : { kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } };
  const encryption = await resolveAccountEncryption();
  if (encryption.kind !== 'available') throw new Error('Expected Account encryption');
  const accountCurrentness = encryption.witness;
  expect(accountCurrentness.mode).toBe(mode);
  if (mode === 'e2ee') {
    const { sealEncryptedDataKeyEnvelopeV1 } = await import('@happier-dev/protocol');
    const { createMachineContentCodec } = await import('@/api/machine/machineStoredContent');
    const { createEncryptedSessionContentFixture } = await import('@/testkit/backends/sessionFixtures');
    const machineDataKey = new Uint8Array(32).fill(11);
    const dataEncryptionKey = encodeBase64(sealEncryptedDataKeyEnvelopeV1({
      purpose: 'machine', suite: 'legacy', dataKey: machineDataKey,
      recipientPublicKey: x25519.getPublicKey(machineKey), randomBytes: getRandomBytes,
    }));
    const sessionId = 'session-1';
    const session = createSessionRecordFixture({ id: sessionId, active: true, machineId,
      ...createEncryptedSessionContentFixture({ sessionId, machineKey, contentRoot, keyMadeByAccount: false,
        metadata: { machineId, path: '/repo', claudeSessionId: 'native-session',
          runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} } } }),
    });
    const machine = createMachineContentCodec({ encryptionKey: machineDataKey, encryptionVariant: 'dataKey' });
    installReadinessSocket({ mode: 'e2ee', cipher: {
      encryptRaw: async value => machine.encodeStored(value), decryptRaw: async value => machine.decodeStored(value),
    } });
    const readinessGet = vi.mocked(axios.get).getMockImplementation()!;
    vi.mocked(axios.get).mockImplementation(async (url, config) => {
      if (url.endsWith('/v1/account/encryption/currentness')) {
        return { status: 200, data: { ...accountCurrentness, signingKeyFingerprint: null, updatedAt: 1,
          recipientEnvelopeReadiness: { status: 'available' } } };
      }
      if (url.endsWith(`/v1/machines/${machineId}`)) return { status: 200, data: { machine: {
        ...createAvailableSessionSpawnMachineSnapshot(machineId, { dataEncryptionKey }), storageMode: 'e2ee',
      } } };
      if (url.endsWith(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session } };
      return readinessGet(url, config);
    });
  }
  const payload = { inlineDefinition: definition, workspace: { directory: '/repo' }, executionTarget: { kind: 'session' } };
  const definitionEnvelope = JSON.stringify(material
    ? { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
      kind: 'automation_template_payload', material: material.material,
      writePolicy: admitAccountWritePolicy({ mode, accountScopedWriteV2At: null }), payload, randomBytes: getRandomBytes,
    }) } : { t: 'plain', v: payload });
  const automationId = 'orders-check';
  const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
  const day = 86_400_000;
  const epoch = Date.UTC(2026, 11, 1);
  const retained = new Map<string, ReturnType<typeof createWorkflowRunStorageTestkit>>();
  const unreadable = new Set<string>();
  const rootReads: string[] = [];
  const fallback = createUnavailableActionTransportDeps();
  const notifyPerson = vi.fn(async () => ({ attemptedChannels: 1, deliveredChannels: 1 }));
  const startAnswer = vi.fn<NonNullable<WorkflowProductionExecutionDeps['sessionInput']>['enqueue']>(
    async request => ({ status: 'accepted', localId: deriveWorkflowSessionInputLocalIdV2(request.workflow) }),
  );
  const admissionLog = vi.spyOn(logger, 'debug');
  onTestFinished(() => admissionLog.mockRestore());
  const historyOwner = createWorkflowAccountRunActionOwner({
    resolveAccountId: async () => accountId, resolveEncryption: resolveAccountEncryption,
    definitions: { get: async () => { throw new Error('Expected retained Runs'); } },
    normalizeAbsolutePath: path => path, randomBytes: getRandomBytes,
    storage: { observeChanges: quietStorageChanges, async execute(operation, options) {
      if (operation.operation === 'list') {
        const { states } = WorkflowRunListRequestV1Schema.parse(operation.request);
        return { projection: 'membership', runs: [...retained.values()].reverse()
          .map(storage => storage.run()).filter(run => states?.includes(run.state)) };
      }
      const runId = typeof operation.runId === 'string' ? operation.runId : '';
      const prior = retained.get(runId);
      if (!prior) throw new Error('Expected retained Run');
      if (operation.operation !== 'invocations.list') return prior.execute(operation, options);
      rootReads.push(runId);
      const page = await prior.execute(operation, options);
      // Keep the real stored root and its index. The content store can no longer return its bytes.
      return unreadable.has(runId) && page && typeof page === 'object' ? { ...page, progressEnvelopesByInvocationId: {} } : page;
    } },
  });
  const noArtifact = async () => { throw new Error('Expected retained Runs'); };
  const historyContext = { runtimeAccountId: accountId, serverId: 'srv_home',
    actionCaller: { kind: 'host' as const }, bypassApprovals: true };
  const historyExecutor = createActionExecutor({ ...fallback, workflowAction: createWorkflowActionExecutor({
    isWorkflowFeatureEnabled: () => true, runs: historyOwner,
    definitions: createWorkflowDefinitionActions({
      artifactStore: { read: noArtifact, list: noArtifact, create: noArtifact, update: noArtifact, delete: noArtifact },
      encodeListCursor: row => row.artifactId, assertDefinitionWriteAllowed: noArtifact,
    }),
  }) });
  const runAt = async (id: string, offset: number, value: number) => {
    const due = epoch + offset * day;
    const cause = AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'schedule', triggerId,
      triggerRevision: 1, occurredAt: due, evidence: { scheduledFor: due },
      occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: { v: 1, kind: 'schedule', scheduledFor: due } }) });
    const storage = createWorkflowRunStorageTestkit({ accountId, runId: id, machineId,
      origin: { kind: 'automation', automationId, cause },
      ...(recipientPublicKey ? { keyCensus: { ...createPlainWorkflowRunKeyCensusFixture({ runId: id, accountId }),
        ownerAccountCurrentness: accountCurrentness, encryptionMode: mode,
        ownerWriteRecipient: { kind: 'other' as const, publicKey: encodeBase64(recipientPublicKey),
          bindingFingerprint: computeContentPublicKeyFingerprint(recipientPublicKey) } } } : {}),
    });
    const executor = createActionExecutor({ ...fallback, listContributedActionDefinitions: listActions,
      readContributedActionSchemas: createCommittedContributedActionSchemaReader(listActions),
      invokeContributedAction: async () => ({ ok: true, result: { periods: [{ period: { from: due - day, to: due }, value }],
        provenance: { viewId: viewRef.artifactId, queryRef: { rowId: 'orders-query' }, completeness: { complete: true } } } }),
      notificationsNotifyMe: notifyPerson,
    });
    const execution = productionExecution({ enqueue: startAnswer,
      observe: async ({ sessionId, localId }) => ({
        ok: true, sessionId, localId, result: { kind: 'final_text', text: 'Read the orders.' },
      }),
    });
    const coordinate = createProductionWorkflowRunCoordinator({ token: credentials.token, accountId, machineId, storage,
      workspaceScm: { inspectLocation: async () => null, verifyRecordedWorkspace: async () => 'available' },
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation' }),
      resolveAccountEncryption, isAcceptedAuthorizationCurrent: async () => true,
      prepareAcceptedWorkspaceTarget: async () => ({ ok: true, workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } } }),
      resolveMaterializationHost: async input => {
        const host = await productionMaterializationHost(input);
        return { ...host, effects: { ...host.effects,
          readActionContract: async id => freezeWorkflowActionContractV1(id === readSeries.id
            ? readSeries : actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))) } };
      },
      execution: { ...execution, credentials, serverIdentityId: 'srv_home',
        detachedRun: { ...execution.detachedRun, actionExecutor: {
          execute: (actionId, input, context) => historyExecutor.execute(actionId, input, { ...context, ...historyContext }),
        } },
        action: { executor, buildContext: async source => ({ ...buildWorkflowActionContext(source), runtimeAccountId: accountId,
          serverId: 'server-1', bypassApprovals: true }), observeRun: async () => { throw new Error('No detached Run expected'); } } },
    });
    const wireRun = AutomationV3WorkerClaimedRunSchema.parse({ id, automationId, attempt: 1, revision: 0,
      leaseExpiresAt: due + day, recipeKind: 'workflow-v2', executionInputEnvelope: definitionEnvelope,
      automationEvidenceEnvelope: null, triggerId, triggerRetired: false, cause, causeWorkDepth: 0 });
    if (wireRun.automationId === null) throw new Error('Expected an Automation Run');
    const claim = toWorkflowClaimForCoordination({ protocol: 'v3', accountCurrentness,
      automation: { id: automationId, name: 'Orders', enabled: true },
      run: { ...wireRun, resultDelivery: wireRun.resultDelivery ?? { kind: 'none' } },
    });
    const result = await coordinate(claim);
    const refusal = admissionLog.mock.calls.findLast(([message]) => message === '[WORKFLOW] Trigger admission refused before initialization');
    expect(result, JSON.stringify({ result, refusal })).toMatchObject({ state: 'succeeded' });
    retained.set(id, storage);
    const page = WorkflowInvocationListResultV1Reader.parse(await historyOwner.execute({ actionId: 'workflow.run.invocations.list',
      input: { runId: id, parentRecordId: null, memberOrdinal: '0', includeContent: true }, context: {} }));
    const root = page.invocationDetails?.find(detail => detail.progress.blockKind === 'root');
    if (!root) throw new Error('Expected the persisted check root');
    return root.progress;
  };
  if (predecessor === 'older') await runAt('older', 1, 80);
  if (predecessor !== 'first') {
    await runAt('unreadable', 2, 70);
    unreadable.add('unreadable');
  }
  rootReads.length = 0;
  notifyPerson.mockClear();
  startAnswer.mockClear();
  const current = await runAt('current', 3, 60);
  if (consecutiveReadings === 2) {
    expect(rootReads).toEqual(predecessor === 'first' ? ['current'] : ['unreadable', 'current']);
    expect(notifyPerson).not.toHaveBeenCalled();
    expect(startAnswer).not.toHaveBeenCalled();

    rootReads.length = 0;
    const confirming = await runAt('confirming', 4, 65);
    expect(rootReads).toEqual(['current', 'confirming']);
    expect(confirming.checkReading).toMatchObject({ value: 65, outcome: 'crossed' });
    expect(notifyPerson).toHaveBeenCalledOnce();
    expect(startAnswer).toHaveBeenCalledTimes(predecessor === 'first' ? 1 : 0);
    return;
  }
  expect(current.checkReading).toMatchObject({ value: 60, outcome: 'crossed' });
  if (predecessor === 'unreadable') expect.soft(current).toHaveProperty('alertHistoryUnknown', true);
  else expect(current).not.toHaveProperty('alertHistoryUnknown');
  expect(rootReads).toEqual(predecessor === 'first' ? ['current']
    : predecessor === 'older' ? ['unreadable', 'older', 'current'] : ['unreadable', 'current']);
  expect(notifyPerson).toHaveBeenCalledTimes(predecessor === 'older' ? 0 : 1);
  expect(startAnswer).not.toHaveBeenCalled();
  rootReads.length = 0;
  if (predecessor === 'unreadable') retained.delete('unreadable');
  const after = await runAt('after', 4, 45);
  expect(after.checkReading).toMatchObject({ value: 45, outcome: 'good' });
  expect(after).not.toHaveProperty('alertHistoryUnknown');
  expect(rootReads).toEqual(['current', 'after']);
  expect(startAnswer).not.toHaveBeenCalled();
  await runAt('new-crossing', 5, 65);
  expect(startAnswer).toHaveBeenCalledOnce();
});

it('continues a chosen counter reading only from the same trigger and operands', async () => {
  const { randomUUID } = await import('node:crypto');
  const { ACTION_INVOKE_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/invokeActionIdV1');
  const { NOTIFICATION_NOTIFY_ME_ACTION_ID } = await import('@happier-dev/protocol/actions/notificationConfigurationActionIds');
  const { StatementMeanTimeInput } = await import('../../../../../packages/plugins/database-workbench/src/insights/statementCheck');
  const { createDatabaseActions } = await import('../../../../../packages/plugins/database-workbench/src/actions');
  const { databaseInputTypes, databaseOptionResources } = await import('../../../../../packages/plugins/database-workbench/src/savedCatalogue');
  const { definePlugin } = await import('@happier-dev/plugin-sdk');
  const { createPluginTestkit } = await import('@happier-dev/plugin-sdk/testing');
  const { DATABASE_PLUGIN_ID_V1, DATABASE_STATS_READ_ACTION_ID_V1, databaseActionLocalIdV1 } = await import('@happier-dev/database-protocol');
  const { PluginPortableReleaseManifestV1Schema } = await import('@happier-dev/protocol/plugins/availability/v1');
  const { createCommittedContributedActionSchemaReader, projectDaemonContributedActionDefinition } =
    await import('@/plugins/runtime/invocation/actions/createCommittedContributedActionDeps');
  const target = { kind: 'connection', ownerAccountId: accountId, connectionId: 'warehouse' } as const;
  const intervalBasis = { bindingKey: 'warehouse', databaseIdentity: '16483', selectionKey: 'statements:chosen' } as const;
  type Prior = { observedAtMs: number; calls: number; totalTimeMs: number };
  let look: { at: number; calls: number; totalTime: number; statementKey: string; expectedPrior?: Prior } | undefined;
  const plugin = definePlugin({ id: DATABASE_PLUGIN_ID_V1, version: '0.0.0', inputTypes: databaseInputTypes,
    resources: databaseOptionResources, actions: createDatabaseActions({ async executeOperation(operation) {
      if (!look) throw new Error('No current database look');
      const { at, calls, totalTime, statementKey } = look;
      expect(operation).toMatchObject({ operation: 'stats.read', target, request: { selection: { statementKey } } });
      return { ok: true, operation: 'stats.read', observation: {
        v: 1, status: 'available', group: 'statements', engineId: 'postgresql', observedAtMs: at,
        scope: { database: 'example' }, coverage: { status: 'complete' }, completeness: { complete: true },
        intervalBasis, data: [{ key: statementKey, database: 'example', shape: 'select id from example',
          calls: String(calls), totalTimeMs: totalTime, rows: String(calls), nativeTimeUnit: 'milliseconds' }],
      } };
    } }) });
  const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin });
  const manifest = PluginPortableReleaseManifestV1Schema.parse(plugin.manifest);
  const localId = databaseActionLocalIdV1(DATABASE_STATS_READ_ACTION_ID_V1);
  const selected = manifest.contributes.actions.find(action => action.id === localId);
  if (!selected) throw new Error('Expected the Workbench statement Action');
  const listActions = () => [projectDaemonContributedActionDefinition(manifest, selected)];
  const firstTrigger = AutomationTriggerIdSchema.parse(randomUUID());
  const secondTrigger = AutomationTriggerIdSchema.parse(randomUUID());
  const automationId = 'statement-automation';
  const accountCurrentness = { mode: 'plain', version: 1, contentKeyFingerprint: null } as const;
  const history: { trigger: string; storage: ReturnType<typeof createWorkflowRunStorageTestkit> }[] = [];
  const notifications = vi.fn(async () => ({ attemptedChannels: 1, deliveredChannels: 1 }));
  const executor = createActionExecutor({
    ...createUnavailableActionTransportDeps(),
    listContributedActionDefinitions: listActions,
    readContributedActionSchemas: createCommittedContributedActionSchemaReader(listActions),
    notificationsNotifyMe: notifications,
    invokeContributedAction: async request => {
      const current = look;
      if (!current) throw new Error('No current database look');
      const { statementKey, expectedPrior } = current;
      const input = StatementMeanTimeInput.parse(request.input);
      expect(input).toMatchObject({ operation: 'statement.mean_time', target, statementKey });
      if (expectedPrior) {
        expect(input.previousSample).toMatchObject({ observedAtMs: expectedPrior.observedAtMs,
          rows: [{ key: statementKey, calls: String(expectedPrior.calls), totalTimeMs: expectedPrior.totalTimeMs }] });
      } else {
        expect(input.previousSample).toBeUndefined();
      }
      return { ok: true, result: StrictJsonValueSchema.parse(await kit.invokeAction(localId, input)) };
    },
  });
  const runAt = async (trigger: typeof firstTrigger, due: number, statementKey: string, counters: [number, number], expectedPrior?: Prior) => {
    const runId = randomUUID();
    const [calls, totalTime] = counters;
    look = { at: due, calls, totalTime, statementKey, expectedPrior };
    const automationCause = AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'schedule', triggerId: trigger,
      triggerRevision: 1, occurredAt: due, evidence: { scheduledFor: due },
      occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId: trigger, evidence: { v: 1, kind: 'schedule', scheduledFor: due } }) });
    const runStorage = createWorkflowRunStorageTestkit({ accountId, runId, machineId,
      origin: { kind: 'automation', automationId, cause: automationCause } });
    const historyOwner = createWorkflowAccountRunActionOwner({
      resolveAccountId: async () => accountId, resolveEncryption: async () => ({ kind: 'available', witness: accountCurrentness }),
      definitions: { get: async () => { throw new Error('History must use retained Runs'); } },
      normalizeAbsolutePath: path => path, randomBytes: () => { throw new Error('Plain Account requires no key'); },
      storage: {
        observeChanges: quietStorageChanges,
        async execute(operation, options) {
          if (operation.operation === 'list') return { projection: 'membership', runs: history
            .filter(item => item.trigger === operation.request.triggerId)
            .map(item => item.storage.run()).filter(run => operation.request.states?.includes(run.state)) };
          if (operation.operation !== 'invocations.list') throw new Error(`Unexpected history operation: ${operation.operation}`);
          const prior = history.find(item => item.storage.run().id === operation.runId);
          if (!prior) throw new Error('Requested Run was not retained');
          return prior.storage.execute(operation, options);
        },
      },
    });
    const readHistory: WorkflowProductionExecutionDeps['detachedRun']['actionExecutor']['execute'] = async (actionId, input) => {
      if (actionId === 'workflow.run.list' || actionId === 'workflow.run.invocations.list') {
        return { ok: true, result: await historyOwner.execute({ actionId, input: getActionSpec(actionId).inputSchema.parse(input), context: {} }) };
      }
      throw new Error(`Unexpected history Action: ${actionId}`);
    };
    const definition: WorkflowDefinitionV1 = { version: 1, blocks: [
      { kind: 'action', id: 'look', actionId: ACTION_INVOKE_ACTION_ID_V1, report: { kind: 'reading', previousSampleInput: 'previousSample' },
        input: { action: { kind: 'literal', value: { pluginId: manifest.id, localId } },
          requiredReadOnly: { kind: 'literal', value: true },
          input: { kind: 'literal', value: { operation: 'statement.mean_time', target, statementKey,
            previousSample: { fabricated: true } } } } },
      { kind: 'action', id: 'notice', actionId: NOTIFICATION_NOTIFY_ME_ACTION_ID,
        input: { title: { kind: 'literal', value: 'Slow statement' }, message: { kind: 'literal', value: 'Duration crossed' } },
        onlyWhen: { kind: 'threshold', direction: 'above', threshold: 35, seasonality: 'none', cooldownMs: 0,
          series: { kind: 'result', producer: { blockId: 'look', scope: { kind: 'current' } }, path: ['reading'] } } },
    ] };
    const execution = productionExecution();
    await createProductionWorkflowRunCoordinator({
      token: execution.credentials.token, accountId, machineId, storage: runStorage,
      workspaceScm: { inspectLocation: async () => null, verifyRecordedWorkspace: async () => 'available' },
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation' }),
      resolveAccountEncryption: async () => ({ kind: 'available', witness: accountCurrentness }),
      isAcceptedAuthorizationCurrent: async () => true,
      prepareAcceptedWorkspaceTarget: async () => ({ ok: true, workspaceTarget: {
        project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } } }),
      resolveMaterializationHost: async input => {
        const host = await productionMaterializationHost(input);
        return { ...host, effects: { ...host.effects, readActionContract: async id =>
          freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))) } };
      },
      execution: { ...execution, detachedRun: { ...execution.detachedRun, actionExecutor: { execute: readHistory } },
        action: { executor, buildContext: async source => ({ ...buildWorkflowActionContext(source), runtimeAccountId: accountId, serverId: 'server-1' }),
          observeRun: async () => { throw new Error('No detached Run expected'); } } },
    })({ runId, attempt: 0, expectedRevision: 0, automationId, automationCause, accountCurrentness,
      causeWorkDepth: 0, definitionEnvelope: JSON.stringify({ t: 'plain', v: {
        inlineDefinition: definition, workspace: { directory: '/repo' }, executionTarget: { kind: 'session' },
      } }) });
    history.unshift({ trigger, storage: runStorage });
    const root = runStorage.rows().find(row => row.index.parentRecordId === null);
    if (!root) throw new Error('Workflow did not retain the root');
    const { index, contentEnvelope } = root;
    return openWorkflowProgressStoredEnvelopeV1({ mode: 'plain', envelope: parseWorkflowStoredContentEnvelopeV1(contentEnvelope),
      binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: index.id, sequence: index.sequence,
        parentRecordId: null, memberOrdinal: index.memberOrdinal, attempt: index.attempt } });
  };
  const first = Date.UTC(2026, 11, 1);
  const hour = 3_600_000;
  try {
    await expect(runAt(firstTrigger, first, 'chosen', [10, 100])).resolves.toMatchObject({ kind: 'available', content: {
      checkReading: { outcome: 'failed', reason: 'previous_sample_required' },
    } });
    await expect(runAt(secondTrigger, first + hour, 'chosen', [90, 900])).resolves.toMatchObject({ kind: 'available', content: {
      checkReading: { outcome: 'failed', reason: 'previous_sample_required' },
    } });
    // A later occurrence can complete before this delayed Run of the same trigger.
    await expect(runAt(firstTrigger, first + 5 * hour, 'chosen', [11, 110], { observedAtMs: first, calls: 10, totalTimeMs: 100 }))
      .resolves.toMatchObject({ kind: 'available', content: { checkReading: { outcome: 'good', value: 10 } } });
    await expect(runAt(firstTrigger, first + 2 * hour, 'chosen', [12, 180], { observedAtMs: first, calls: 10, totalTimeMs: 100 }))
      .resolves.toMatchObject({ kind: 'available', content: { checkReading: { outcome: 'crossed', value: 40 } } });
    await expect(runAt(firstTrigger, first + 3 * hour, 'chosen', [1, 5], { observedAtMs: first + 2 * hour, calls: 12, totalTimeMs: 180 }))
      .resolves.toMatchObject({ kind: 'available', content: { checkReading: { outcome: 'failed', reason: 'counter_reset' } } });
    await expect(runAt(firstTrigger, first + 4 * hour, 'other', [14, 75])).resolves.toMatchObject({ kind: 'available', content: {
      checkReading: { outcome: 'failed', reason: 'previous_sample_required' },
    } });
    expect(notifications).toHaveBeenCalledTimes(1);
  } finally { await kit.dispose(); }
});

it.each(['cooldown', 'recovery', 'retargeting', 'recovery from cooldown', 'failed recovery', 'never alarmed',
  'partial delivery', 'partial delivery with removed recipient', 'partial delivery with added recipient', 'partial delivery after cooldown', 'recovery after quiet hours',
  'threshold above', 'threshold below', 'check now', 'skipped anomaly', 'skipped percentage change', 'skipped threshold',
  'partial recovery with selected destinations', 'partial recovery with default destinations', 'called alert', 'sibling called alerts', 'restart during reviewed recovery',
] as const)('carries alert observations through a later interruption (%s)', async scenario => {
  const finishesWithNoWork = scenario.startsWith('skipped');
  const defaultRecovery = scenario === 'partial recovery with default destinations';
  const selectedRecovery = scenario === 'partial recovery with selected destinations';
  const restartDuringRecovery = scenario === 'restart during reviewed recovery';
  const calledAlerts = scenario === 'called alert' || scenario === 'sibling called alerts' || restartDuringRecovery;
  const checkNow = scenario === 'check now';
  const thresholdDirection = checkNow || scenario === 'threshold above' || scenario === 'skipped threshold' || calledAlerts ? 'above'
    : scenario === 'threshold below' ? 'below' : undefined;
  const seriesAction = thresholdDirection === undefined && !finishesWithNoWork && !defaultRecovery && !selectedRecovery
    ? undefined : await (async () => {
    const { plugin } = await import('../../../../../packages/plugins/analytics-views/src/manifest');
    const { WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1: ref } = await import('@happier-dev/protocol/actions/actionIds');
    const { PluginPortableReleaseManifestV1Schema } = await import('@happier-dev/protocol/plugins/availability/v1');
    const { createCommittedContributedActionSchemaReader, projectDaemonContributedActionDefinition } =
      await import('@/plugins/runtime/invocation/actions/createCommittedContributedActionDeps');
    const manifest = PluginPortableReleaseManifestV1Schema.parse(plugin.manifest);
    const declared = manifest.contributes.actions.find(action => action.id === ref.localId);
    if (!declared) throw new Error('Expected the Data View series Action');
    const action = projectDaemonContributedActionDefinition(manifest, declared);
    const list = () => [action];
    return { ref, action, list, schemas: createCommittedContributedActionSchemaReader(list) };
  })();
  const viewRef = { artifactId: 'view-a', revision: { headerVersion: 1, bodyVersion: 1 } };
  const { randomUUID } = await import('node:crypto');
  const { NOTIFICATION_NOTIFY_ME_ACTION_ID } = await import('@happier-dev/protocol/actions/notificationConfigurationActionIds');
  const { createCliNotificationActionDeps } = await import('@/session/actions/cliActionDeps/notifications');
  const { createStablePluginNotificationsOwner } = await import('@/plugins/runtime/invocation/services/notifications');
  const { notificationCatalogFixture, notificationSettingsFixture } = await import('@/notifications/activity/activityNotification.testkit');
  const { runWithServerHttpBaseUrl } = await import('@/api/client/serverHttpBaseUrl');
  const day = 86_400_000;
  const automationId = 'alert-automation';
  const triggerId = AutomationTriggerIdSchema.parse('11111111-1111-4111-8111-111111111111');
  const accountCurrentness = { mode: 'plain', version: 1, contentKeyFingerprint: null } as const;
  const credentials = { token: 'alert-account-token', encryption: null };
  const serverHttpBaseUrl = 'https://alert-home.example';
  let settingsVersion = 0;
  const setNotificationPolicy = (quiet: boolean) => {
    const settings = notificationSettingsFixture(quiet ? { attentionDeliveryPolicyV1: { v: 1,
      quietHours: { enabled: true, timezone: 'UTC', windows: [{ startLocalTime: '00:00', endLocalTime: '23:59' }] },
      events: { notify_me: { quietHoursBehavior: 'suppress' } },
    } } : defaultRecovery ? { attentionDeliveryPolicyV1: { v: 1, channels: { expo_push: { enabled: false } } } } : {});
    setActiveAccountSettingsSnapshot({ source: 'network', settings, settingsVersion: ++settingsVersion, loadedAtMs: 1,
      settingsSecretsReadKeys: [], scopeKey: runWithServerHttpBaseUrl(serverHttpBaseUrl, () => resolveAccountSettingsScopeKey(credentials)),
      notificationChannelCatalog: notificationCatalogFixture(settings).notificationChannelCatalog });
  };
  setNotificationPolicy(false);
  const repeatAfterCooldown = scenario === 'partial delivery after cooldown';
  const rooms = repeatAfterCooldown ? ['room-a', 'room-b', 'room-c'] : ['room-a', 'room-b'];
  const routedDestinations = rooms.map(roomId => ({
    channelId: 'fixture.alerts/mail', destination: { roomId },
  }));
  let selectedDestinations = routedDestinations;
  let unavailableRoutes: string[] = [];
  let rejectNextDelivery = false;
  const send = vi.fn(async ({ deliveryId, channelId, destination }: {
    deliveryId: string; channelId: string; title: string; body: string; destination?: unknown;
  }) => {
    const roomId = (destination as { roomId?: string } | undefined)?.roomId;
    if (unavailableRoutes.includes(roomId ?? channelId)) {
      throw new Error('Test provider cannot reach this room');
    }
    if (rejectNextDelivery) {
      rejectNextDelivery = false;
      throw new Error('Test provider refused delivery');
    }
    return { deliveryId, channelId, status: 'accepted' as const, evidence: 'provider' as const };
  });
  const pluginNotifications = createStablePluginNotificationsOwner({ categories: [],
    channels: [{ provenance: 'external', source: { kind: 'path' }, pluginId: 'fixture.alerts',
      definition: { id: 'mail', kind: 'plugin', title: 'Mail', defaultEnabled: true } },
    ...(defaultRecovery ? [{ provenance: 'external' as const, source: { kind: 'path' as const }, pluginId: 'fixture.alerts',
      definition: { id: 'backup', kind: 'plugin' as const, title: 'Backup', defaultEnabled: true } }] : [])],
    activateChannel: async () => {},
    readChannel: () => ({ occurrenceId: 'current', isCurrent: () => true, send }),
  });
  const notificationDeps = createCliNotificationActionDeps({ credentials, serverHttpBaseUrl,
    resolvePluginNotifications: () => pluginNotifications }, async ({ actionId }) => {
    if (actionId !== 'workflow.run.get') throw new Error(`Unexpected Home Action: ${actionId}`);
    return {};
  });
  const notify = vi.spyOn(notificationDeps, 'notificationsNotifyMe');
  let pauseAlertForReview = false;
  const definition = (destination = routedDestinations[0]!): WorkflowDefinitionV1 => ({ version: 1, inputs: [], defaults: {
    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } },
    conversation: { kind: 'existing_session', sessionId: 'session-1', machineId },
  }, blocks: [
    seriesAction ? { kind: 'action', id: 'metric', actionId: seriesAction.action.id,
      input: { viewRef: { kind: 'literal', value: viewRef },
        range: { kind: 'metric_series_range', granularity: 'day', seasonality: 'none', previewDays: 30 } } }
      : { ...onlyStep, id: 'metric', result: { kind: 'json', schema: { type: 'object' } } },
    { ...onlyStep, id: 'alarm-text' },
    { kind: 'action', id: 'alert', actionId: NOTIFICATION_NOTIFY_ME_ACTION_ID,
      ...(pauseAlertForReview ? { pauseForReview: true } : {}),
      input: { title: { kind: 'literal', value: 'Metric changed' },
        ...(thresholdDirection
          ? { channelDestinations: { kind: 'literal', value: [destination] } }
          : scenario.startsWith('partial delivery') || selectedRecovery
          ? { channelDestinations: { kind: 'literal', value: selectedDestinations } }
          : defaultRecovery ? {}
          : { channels: { kind: 'literal', value: ['fixture.alerts/mail'] } }),
        message: { kind: 'result', producer: { blockId: 'alarm-text', scope: { kind: 'current' } }, path: [] } },
      onlyWhen: {
        ...(thresholdDirection
          ? { kind: 'threshold' as const, direction: thresholdDirection, threshold: 50 }
          : scenario === 'skipped percentage change'
          ? { kind: 'percent_change' as const, direction: 'increase' as const, percentThreshold: 50, minAbsoluteChange: 5, minPercentChange: 10 }
          : { kind: 'anomaly' as const, robustScoreThreshold: 3, minAbsoluteChange: 5, minPercentChange: 10 }),
        series: { kind: 'result', producer: { blockId: 'metric', scope: { kind: 'current' } }, path: [] },
        seasonality: 'none', cooldownMs: repeatAfterCooldown ? 0 : 7 * day } },
    finishesWithNoWork ? { kind: 'finish', id: 'quiet', outcome: 'no_work' } : { ...onlyStep, id: 'follow-up' },
  ] });
  const children = new Map((calledAlerts ? routedDestinations.slice(0, scenario === 'sibling called alerts' ? 2 : 1) : [])
    .map(destination => [randomUUID(), definition(destination)] as const));
  const history: ReturnType<typeof createWorkflowRunStorageTestkit>[] = [];
  const runAt = async (period: number, metric: number | null, interrupt: boolean, viewId = 'view-a', scheduleOffset = 0,
    expectDeliveryFailure = false, manual = false) => {
    const runId = randomUUID();
    const epoch = seriesAction === undefined ? 0 : Date.UTC(2026, 11, 1);
    const scheduledFor = epoch + (period + 1) * day + scheduleOffset;
    const automationCause = AutomationRunCauseSchema.parse(manual ? { kind: 'manual', invokedAt: scheduledFor }
      : { kind: 'trigger', triggerKind: 'schedule', triggerId,
      triggerRevision: 1, occurredAt: scheduledFor, evidence: { scheduledFor },
      occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: { v: 1, kind: 'schedule', scheduledFor } }) });
    const storage = createWorkflowRunStorageTestkit({ accountId, runId, machineId,
      origin: { kind: 'automation', automationId, cause: automationCause } });
    const historyOwner = createWorkflowAccountRunActionOwner({
      resolveAccountId: async () => accountId,
      resolveEncryption: async () => ({ kind: 'available', witness: accountCurrentness }),
      definitions: { get: async () => { throw new Error('History must use retained Runs'); } },
      normalizeAbsolutePath: path => path,
      randomBytes: () => { throw new Error('Plain Account requires no key'); },
      storage: {
        observeChanges: quietStorageChanges,
        async execute(operation, options) {
          if (operation.operation === 'list') {
            return { projection: 'membership', runs: history.map(prior => prior.run()).filter(run => operation.request.states?.includes(run.state)) };
          }
          if (operation.operation !== 'invocations.list') throw new Error(`Unexpected history operation: ${operation.operation}`);
          const prior = history.find(candidate => candidate.run().id === operation.runId);
          if (!prior) throw new Error('Requested Run was not retained');
          return prior.execute(operation, options);
        },
      },
    });
    // The Home filters summaries and opens the stored root at its Action boundary.
    const readHistory: WorkflowProductionExecutionDeps['detachedRun']['actionExecutor']['execute'] = async (actionId, input) => {
      if (calledAlerts) {
        if (actionId === 'workflow.run.list') return { ok: true, result: await historyOwner.execute({
          actionId, input: getActionSpec(actionId).inputSchema.parse(input), context: {},
        }) };
        if (actionId === 'workflow.run.invocations.list') return { ok: true, result: await historyOwner.execute({
          actionId, input: getActionSpec(actionId).inputSchema.parse(input), context: {},
        }) };
        throw new Error(`Unexpected Home Action: ${actionId}`);
      }
      if (actionId === 'workflow.run.list') {
        const { states } = getActionSpec(actionId).inputSchema.parse(input);
        return { ok: true, result: { projection: 'membership', metadataByRunId: {},
          runs: history.map(prior => prior.run()).filter(run => states?.includes(run.state)) } };
      }
      if (actionId !== 'workflow.run.invocations.list') throw new Error(`Unexpected Home Action: ${actionId}`);
      const { runId: priorRunId } = getActionSpec(actionId).inputSchema.parse(input);
      const prior = history.find(candidate => candidate.run().id === priorRunId)!;
      const { index, contentEnvelope } = prior.rows().find(row => row.index.parentRecordId === null)!;
      const opened = openWorkflowProgressStoredEnvelopeV1({ mode: 'plain', envelope: parseWorkflowStoredContentEnvelopeV1(contentEnvelope),
        binding: { v: 1, purpose: 'invocation_progress', accountId, runId: prior.run().id, recordId: index.id,
          sequence: index.sequence, parentRecordId: null, memberOrdinal: index.memberOrdinal, attempt: index.attempt } });
      if (opened.kind !== 'available') throw new Error('Stored root unavailable');
      return { ok: true as const, result: { invocations: [index], parentRevision: prior.run().revision,
        invocationDetails: [{ index, progress: opened.content, parentRevision: prior.run().revision }] } };
    };
    const series = {
      periods: Array.from({ length: 7 }, (_, index) => {
        const start = index === 6 ? period : index;
        return { period: { from: epoch + start * day, to: epoch + (start + 1) * day }, value: index === 6 ? (metric ?? 10) : 10 };
      }),
      provenance: { viewId, queryRef: { rowId: 'query-1' }, completeness: { complete: true } },
    };
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), ...notificationDeps,
      ...(seriesAction === undefined ? {} : {
        listContributedActionDefinitions: seriesAction.list,
        readContributedActionSchemas: seriesAction.schemas,
        invokeContributedAction: async request => {
          expect(request.action).toEqual(seriesAction.ref);
          expect(request.input).toMatchObject(manual ? { viewRef } : { viewRef, range: { to: scheduledFor } });
          return { ok: true, result: metric === null ? { unavailable: 'series_unavailable', provenance: series.provenance } : series };
        },
      }),
    });
    let observations = 0;
    const execution = productionExecution({
      enqueue: async request => ({ status: 'accepted', localId: deriveWorkflowSessionInputLocalIdV2(request.workflow) }),
      observe: async ({ sessionId, localId }) => ({
        ok: true, sessionId, localId,
        result: ++observations === 1 && seriesAction === undefined ? { kind: 'final_text', text: JSON.stringify(series) }
          : observations === (seriesAction === undefined ? 2 : 1) ? { kind: 'final_text', text: metric === 10 ? 'stale alarm text' : 'Metric changed' }
          : interrupt ? { kind: 'terminal_no_result', reason: 'missing_final_assistant_text' } : { kind: 'final_text', text: 'done' },
      }),
    });
    const interruptedClaim = new AbortController();
    const restart = restartDuringRecovery && pauseAlertForReview;
    const coordinate = (runStorage = storage) => createProductionWorkflowRunCoordinator({
      token: credentials.token, accountId, machineId, storage: runStorage,
      workspaceScm: { inspectLocation: async () => null, verifyRecordedWorkspace: async () => 'available' },
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation' }),
      resolveAccountEncryption: async () => ({ kind: 'available', witness: accountCurrentness }),
      isAcceptedAuthorizationCurrent: async () => true,
      prepareAcceptedWorkspaceTarget: async () => ({ ok: true, workspaceTarget: {
        project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } } }),
      resolveMaterializationHost: async input => {
        const host = await productionMaterializationHost(input);
        return { ...host, effects: { ...host.effects,
          readWorkflowDefinition: async ref => {
            const sourceKey = formatWorkflowDefinitionRefV1(ref);
            const child = children.get(sourceKey);
            return child ? { sourceKey, definition: child } : null;
          },
          readActionContract: async id =>
          freezeWorkflowActionContractV1(seriesAction && id === seriesAction.action.id
            ? seriesAction.action : actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))) } };
      },
      execution: { ...execution, credentials,
        action: { executor, buildContext: async source => ({ ...buildWorkflowActionContext(source), runtimeAccountId: accountId, serverId: 'server-1' }),
          observeRun: async () => { throw new Error('No detached Run expected'); } },
        detachedRun: { ...execution.detachedRun, actionExecutor: { execute: readHistory } } },
    });
    const definitionEnvelope = JSON.stringify({ t: 'plain', v: {
      inlineDefinition: calledAlerts ? { version: 1, blocks: [...children.keys()].map((workflowRef, index) => ({
        kind: 'workflow', id: `check-${index}`, workflowRef, input: {},
      })) } : definition(), workspace: { directory: '/repo' }, executionTarget: { kind: 'session' },
    } });
    const claim = checkNow && manual
      ? toWorkflowClaimForCoordination({ protocol: 'v3', accountCurrentness,
        automation: { id: automationId, name: 'Metric check', enabled: true },
        run: AutomationV3WorkerClaimedRunSchema.parse({
          id: runId, automationId, attempt: 1, revision: 0, leaseExpiresAt: scheduledFor + day,
          recipeKind: 'workflow-v2', executionInputEnvelope: definitionEnvelope, automationEvidenceEnvelope: null,
          triggerId: null, triggerRetired: false, cause: automationCause,
          causeWorkDepth: 0,
          subject: { subjectKind: AUTOMATION_CHECK_NOW_SUBJECT_KIND, subjectKey: triggerId },
          resultDelivery: { kind: 'finalResult', accountId, handoffId: 'metric-check-result' },
        }),
      })
      : { runId, attempt: 0, expectedRevision: 0, automationId, automationCause, accountCurrentness, causeWorkDepth: 0,
        definitionEnvelope };
    if (restart) {
      // Home retains the terminal leaf before the daemon can advance the enclosing Workflow.
      const storageDuringRestart = { ...storage, async execute(...args: Parameters<typeof storage.execute>) {
        interruptedClaim.signal.throwIfAborted();
        const [operation] = args;
        const result = await storage.execute(...args);
        if (operation.operation === 'invocations.fact' && operation.lifecycle === 'completed') {
          const retained = storage.rowById(operation.invocationId)!;
          const { id, sequence, parentRecordId, memberOrdinal, attempt } = retained.index;
          const opened = openWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
            envelope: parseWorkflowStoredContentEnvelopeV1(retained.contentEnvelope),
            binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: id,
              sequence, parentRecordId, memberOrdinal, attempt },
          });
          if (opened.kind === 'available' && opened.content.invocationPath.blockId === 'alert') {
            interruptedClaim.abort(new Error('automation_claim_lease_expired'));
            interruptedClaim.signal.throwIfAborted();
          }
        }
        return result;
      } };
      await expect(coordinate(storageDuringRestart)({ ...claim, signal: interruptedClaim.signal }))
        .rejects.toThrow('automation_claim_lease_expired');
      expect(interruptedClaim.signal.aborted).toBe(true);
    }
    const result = restart
      ? await coordinate()({ runId, attempt: 1, expectedRevision: storage.run().revision, accountCurrentness,
        acceptedEnvelope: storage.acceptedEnvelope()! })
      : await coordinate()(claim);
    const expectedState = metric === null ? 'failed' : finishesWithNoWork ? 'skipped' : interrupt || expectDeliveryFailure ? 'interrupted' : 'succeeded';
    expect(result, 'reason' in result ? result.reason : undefined).toMatchObject({ state: expectedState });
    expect(storage.run().state).toBe(expectedState);
    history.unshift(storage);
    return { storage, observations };
  };

  if (finishesWithNoWork) {
    await runAt(6, 60, false);
    expect(send.mock.calls.map(([{ title }]) => title)).toEqual(['Metric changed']);
    await runAt(7, 60, false);
    await runAt(8, 10, false);
    await runAt(9, 10, false);
    expect(send.mock.calls.map(([{ title }]) => title)).toEqual(['Metric changed', 'Back to normal: Metric changed']);
    return;
  }
  if (defaultRecovery || selectedRecovery) {
    const recipients = defaultRecovery ? ['fixture.alerts/mail', 'fixture.alerts/backup'] : ['room-a', 'room-b'];
    const sends = () => send.mock.calls.map(([{ channelId, destination, title }]) => ({
      recipient: (destination as { roomId?: string } | undefined)?.roomId ?? channelId, title,
    }));
    await runAt(6, 40, false);
    expect(sends()).toHaveLength(2);
    expect(sends()).toEqual(expect.arrayContaining(recipients.map(recipient => ({ recipient, title: 'Metric changed' }))));
    unavailableRoutes = [recipients[1]!];
    await runAt(7, 10, false);
    const recoveryTitle = 'Back to normal: Metric changed';
    expect(sends()).toHaveLength(4);
    expect(sends().slice(2)).toEqual(expect.arrayContaining(recipients.map(recipient => ({ recipient, title: recoveryTitle }))));
    const firstRecovery = await Promise.allSettled(send.mock.results.slice(2).map(result => result.value));
    expect(firstRecovery.map((result, index) => ({ status: result.status, ...sends()[index + 2] }))).toEqual(expect.arrayContaining([
      { recipient: recipients[0], title: recoveryTitle, status: 'fulfilled' },
      { recipient: recipients[1], title: recoveryTitle, status: 'rejected' },
    ]));
    unavailableRoutes = [];
    await runAt(7, 10, false, 'view-a', 1);
    expect(sends().slice(4)).toEqual([{ recipient: recipients[1], title: recoveryTitle }]);
    await expect(send.mock.results[4]?.value).resolves.toMatchObject({ status: 'accepted' });
    const recoveryReceipts = await Promise.all(notify.mock.results.slice(1).map(result => result.value));
    expect(recoveryReceipts).toEqual([
      expect.objectContaining({ attemptedChannels: defaultRecovery ? 2 : 3, deliveredChannels: 1,
        notReached: expect.arrayContaining([expect.objectContaining({ channelId: defaultRecovery ? recipients[1] : 'fixture.alerts/mail' })]) }),
      { attemptedChannels: 1, deliveredChannels: 1, reached: [expect.objectContaining({
        channelId: defaultRecovery ? recipients[1] : 'fixture.alerts/mail',
      })] },
    ]);
    await runAt(8, 10, false);
    expect(sends()).toHaveLength(5);
    return;
  }
  if (restartDuringRecovery) {
    await runAt(6, 60, false);
    pauseAlertForReview = true;
    const childRef = [...children.keys()][0]!;
    children.set(childRef, definition());
    await runAt(7, 10, false);
    expect(send.mock.calls.map(([{ title }]) => title)).toEqual(['Metric changed', 'Back to normal: Metric changed']);
    return;
  }
  if (calledAlerts) {
    await runAt(6, 60, false);
    await runAt(6, 60, false, 'view-a', 1);
    for (const [index, value] of [60, 10, 10].entries()) await runAt(7 + index, value, false);
    for (const { destination } of routedDestinations.slice(0, children.size)) {
      expect(send.mock.calls.filter(([request]) => request.destination
        && (request.destination as typeof destination).roomId === destination.roomId).map(([{ title }]) => title))
        .toEqual(['Metric changed', 'Back to normal: Metric changed']);
    }
    return;
  }
  if (thresholdDirection === 'below') {
    await runAt(6, 40, false);
    expect(send.mock.calls.map(([{ title, destination }]) => ({ title, destination })))
      .toEqual([{ title: 'Metric changed', destination: routedDestinations[0]!.destination }]);
    return;
  }
  if (thresholdDirection === 'above') {
    const openRoot = (storage: ReturnType<typeof createWorkflowRunStorageTestkit>) => {
      const { index, contentEnvelope } = storage.rows().find(row => row.index.parentRecordId === null)!;
      return openWorkflowProgressStoredEnvelopeV1({ mode: 'plain', envelope: parseWorkflowStoredContentEnvelopeV1(contentEnvelope),
        binding: { v: 1, purpose: 'invocation_progress', accountId, runId: storage.run().id, recordId: index.id,
          sequence: index.sequence, parentRecordId: null, memberOrdinal: index.memberOrdinal, attempt: index.attempt } });
    };
    const epoch = Date.UTC(2026, 11, 1);
    if (checkNow) {
      const firstLook = await runAt(6, 10, false, 'view-a', 0, false, true);
      expect(openRoot(firstLook.storage)).toMatchObject({ kind: 'available', content: { checkReading: {
        outcome: 'good', period: { from: epoch + 6 * day, to: epoch + 7 * day }, value: 10, told: false,
      } } });
      const { storage, observations } = await runAt(7, 60, false, 'view-a', 0, false, true);
      expect(observations).toBe(0);
      expect(send).not.toHaveBeenCalled();
      expect(openRoot(storage)).toMatchObject({ kind: 'available', content: { checkReading: {
        at: expect.any(Number), period: { from: epoch + 7 * day, to: epoch + 8 * day }, value: 60, limits: [50],
      } } });
      await runAt(7, 60, false);
      await runAt(7, 60, false, 'view-a', 1);
      await runAt(8, 60, false);
      expect(send.mock.calls.map(([delivery]) => delivery.title)).toEqual(['Metric changed']);
      return;
    }
    for (const [index, value] of [10, 60, 60, 10, 10].entries()) {
      const period = 6 + index;
      const { storage } = await runAt(period, value, false);
      expect(openRoot(storage)).toMatchObject({ kind: 'available', content: { checkReading: {
        at: epoch + (period + 1) * day, period: { from: epoch + period * day, to: epoch + (period + 1) * day },
        outcome: value > 50 ? 'crossed' : 'good', value, limits: [50],
      } } });
      expect(send).toHaveBeenCalledTimes([0, 1, 1, 2, 2][index]!);
    }
    const destination = routedDestinations[0]!.destination;
    expect(send.mock.calls.map(([{ title, destination }]) => ({ title, destination }))).toEqual([
      { title: 'Metric changed', destination }, { title: 'Back to normal: Metric changed', destination },
    ]);
    const { storage: failed } = await runAt(11, null, false);
    const failedRoot = openRoot(failed);
    expect(failedRoot).toMatchObject({ kind: 'available' });
    if (failedRoot.kind === 'available') expect(failedRoot.content).toHaveProperty('checkReading', {
      at: epoch + 12 * day, outcome: 'failed', reason: 'series_unavailable', told: false,
    });
    const { storage } = await runAt(12, 60, false, 'view-a', 0, false, true);
    expect(send).toHaveBeenCalledTimes(3);
    const opened = openRoot(storage);
    expect(opened).toMatchObject({ kind: 'available' });
    if (opened.kind === 'available') {
      expect(opened.content.alertConditionStates).toBeUndefined();
      expect(opened.content).not.toHaveProperty('checkReading');
    }
    return;
  }

  if (scenario.startsWith('partial delivery')) {
    unavailableRoutes = repeatAfterCooldown ? ['room-b', 'room-c'] : ['room-b'];
    await runAt(6, 40, false);
    expect(send.mock.calls.map(([request]) => request.destination)).toEqual(routedDestinations.map(route => route.destination));
    let period = 7;
    if (repeatAfterCooldown) {
      unavailableRoutes = ['room-a', 'room-c'];
      await runAt(period++, 40, false);
      expect(send).toHaveBeenCalledTimes(6);
    }
    unavailableRoutes = [];
    if (scenario === 'partial delivery with removed recipient') selectedDestinations = routedDestinations.slice(1);
    if (scenario === 'partial delivery with added recipient') {
      selectedDestinations = [...routedDestinations, { channelId: 'fixture.alerts/mail', destination: { roomId: 'room-c' } }];
    }
    const beforeRecovery = send.mock.calls.length;
    if (scenario === 'partial delivery with removed recipient') {
      // The remaining recovery is Inbox-only here. This fixture has no authenticated Inbox.
      await runAt(period, 10, false, 'view-a', 0, true);
      expect(send).toHaveBeenCalledTimes(beforeRecovery);
      await expect(notify.mock.results.at(-1)?.value).resolves.toMatchObject({
        ok: false, errorCode: 'notification_delivery_unavailable',
        details: { inboxFailure: { errorCode: 'notice_account_scope_mismatch' } },
      });
      return;
    }
    await runAt(period++, 10, false);
    const destinations = send.mock.calls.slice(beforeRecovery).map(([{ destination, title }]) => {
      expect(title).toBe('Back to normal: Metric changed');
      return destination;
    });
    if (repeatAfterCooldown) expect(destinations).toEqual([{ roomId: 'room-a' }, { roomId: 'room-b' }]);
    else expect(destinations).toEqual([{ roomId: 'room-a' }]);
    if (scenario !== 'partial delivery with added recipient') selectedDestinations = routedDestinations;
    await runAt(period, 10, false);
    expect(send).toHaveBeenCalledTimes(beforeRecovery + destinations.length);
    return;
  }
  if (scenario === 'never alarmed') {
    await runAt(6, 10, false);
    await runAt(7, 10, false);
    expect(send).not.toHaveBeenCalled();
    rejectNextDelivery = true;
    await runAt(8, 40, false, 'view-a', 0, true);
    await runAt(9, 10, false);
    expect(send).toHaveBeenCalledTimes(1);
    return;
  }
  await runAt(6, 40, scenario === 'cooldown' || scenario === 'retargeting');
  expect(send).toHaveBeenCalledTimes(1);
  if (scenario === 'recovery' || scenario === 'recovery from cooldown' || scenario === 'failed recovery'
    || scenario === 'recovery after quiet hours') {
    let normalPeriod = 7;
    if (scenario === 'recovery after quiet hours') {
      setNotificationPolicy(true);
      const clock = vi.spyOn(Date, 'now').mockReturnValue(Math.floor(Date.now() / day) * day + day / 2);
      try {
        // Policy suppresses the outbound destinations. This fixture has no authenticated Inbox.
        await runAt(normalPeriod++, 10, false, 'view-a', 0, true);
        expect(send).toHaveBeenCalledTimes(1);
      } finally {
        clock.mockRestore();
        setNotificationPolicy(false);
      }
    }
    if (scenario === 'recovery from cooldown') {
      await runAt(normalPeriod++, 40, false);
      expect(send).toHaveBeenCalledTimes(1);
    }
    if (scenario === 'failed recovery') {
      rejectNextDelivery = true;
      await runAt(normalPeriod++, 10, false, 'view-a', 0, true);
      expect(send).toHaveBeenCalledTimes(2);
    }
    const beforeRecovery = send.mock.calls.length;
    const { storage, observations } = await runAt(normalPeriod, 10, scenario === 'recovery');
    expect(send).toHaveBeenCalledTimes(beforeRecovery + 1);
    const recoveryDay = normalPeriod === 7 ? 'Thursday' : 'Friday';
    expect(send.mock.lastCall?.[0]).toMatchObject({
      channelId: send.mock.calls[0]?.[0].channelId, title: 'Back to normal: Metric changed',
      body: `Back to 10 on ${recoveryDay}.`,
    });
    expect(observations).toBe(3);
    const completedRecovery = storage.rows().some(({ index, contentEnvelope }) => {
      if (index.lifecycle !== 'completed') return false;
      const opened = openWorkflowProgressStoredEnvelopeV1({ mode: 'plain', envelope: parseWorkflowStoredContentEnvelopeV1(contentEnvelope),
        binding: { v: 1, purpose: 'invocation_progress', accountId, runId: storage.run().id, recordId: index.id,
          sequence: index.sequence, parentRecordId: index.parentRecordId, memberOrdinal: index.memberOrdinal, attempt: index.attempt } });
      return opened.kind === 'available' && opened.content.invocationPath.blockId === 'alert' && opened.content.result === undefined;
    });
    expect(completedRecovery).toBe(true);
    await runAt(normalPeriod + 1, 10, false);
    expect(send).toHaveBeenCalledTimes(beforeRecovery + 1);
    await runAt(normalPeriod + 2, 40, false);
    expect(send).toHaveBeenCalledTimes(beforeRecovery + 2);
  } else {
    await runAt(7, 40, false);
    expect(send).toHaveBeenCalledTimes(1);
    if (scenario === 'retargeting') {
      // The Views share the underlying query and latest period. The producing
      // step, condition and trigger all retain their original identities.
      await runAt(7, 40, false, 'view-b', 1);
      expect(send).toHaveBeenCalledTimes(2);
    }
  }
});

async function commandOutputAdmissionFixture(mode: 'plain' | 'e2ee', fault?: 'result_ack_lost' | 'admission_ack_lost', memberOrdinal = '0',
  actionId: 'machines.command.run' | 'machines.services.exec' = 'machines.command.run') {
  const rootId = 'root-command-output';
  const runDataKey = new Uint8Array(32).fill(7);
  const encryption: WorkflowRunEncryptionV1 = { witness: { mode, version: 1,
    contentKeyFingerprint: mode === 'plain' ? null : 'a'.repeat(64) },
    runCrypto: mode === 'plain' ? { mode } : { mode, runDataKey } };
  const sealMode = mode === 'plain' ? { mode: 'plain' as const }
    : { mode: 'e2ee' as const, runDataKey, randomBytes: (length: number) => new Uint8Array(length).fill(3) };
  const rootEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ ...sealMode,
    binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: rootId,
      sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0' },
    progress: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId: '$root', scope: [] },
      blockKind: 'root', attempt: '0', logicalInvocationRecordId: rootId } }));
  const boundary = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope: 'accepted' });
  await boundary.execute({ operation: 'initialize', runId, expectedRevision: 0, checkpointEnvelope: 'checkpoint',
    rootInvocation: { id: rootId, contentEnvelope: rootEnvelope } });
  let lostAck = false;
  const store = await DurableWorkflowCoordinatorStore.load({ accountId, runId, parentAttempt: 0,
    rootRecordId: rootId, revision: boundary.run().revision, encryption,
    checkpoint: { kind: 'happier.workflow-checkpoint.v1', rootRecordId: rootId, nextSequence: '1', frontier: { nextBlockOrdinal: 0, paused: false } },
    storage: { execute: async operation => {
      const result = await boundary.execute(operation);
      // A real storage write followed by a lost HTTP response is a system boundary fault.
      if (fault === 'result_ack_lost' && !lostAck && operation.operation === 'invocations.fact' && operation.lifecycle === 'completed') {
        lostAck = true;
        throw new Error('result_ack_lost');
      }
      if (fault === 'admission_ack_lost' && operation.operation === 'invocations.fact' && operation.lifecycle === 'admitting') {
        throw new WorkflowInputResolutionError('workflow_input_too_large');
      }
      return result;
    } } });
  const key = workflowInvocationKey({ runId, blockId: 'command', scope: [], attempt: 0 });
  const intent = await store.ensureIntent({ key, recordId: 'command-leaf', runId, blockId: 'command', path: { blockId: 'command', scope: [] },
    blockKind: 'action', memberOrdinal, attempt: 0, acceptedAtMs: 1, lifecycle: 'pending' });
  const row = boundary.rowById(intent.recordId)!;
  const binding = { v: 1 as const, purpose: 'invocation_progress' as const, accountId, runId,
    recordId: row.index.id, sequence: row.index.sequence, parentRecordId: row.index.parentRecordId,
    memberOrdinal: row.index.memberOrdinal, attempt: row.index.attempt };
  const input: Record<string, JsonValue> = actionId === 'machines.command.run' ? { command: 'fixed command' }
    : { serverId: 'home', machineId, target: { kind: 'current', serviceId: 'service', expectedGeneration: 'generation' },
      mode: 'exec', argv: ['tool', 'fixed-argument'] };
  const execution = { kind: 'action' as const, actionId, actionRequestId: 'command-request',
    localInputId: 'command-request', input };
  return { store, boundary, key, intent, binding, execution, sealMode, rootId, encryption,
    open: () => openWorkflowProgressStoredEnvelopeV1({ ...encryption.runCrypto, binding,
      envelope: parseWorkflowStoredContentEnvelopeV1(boundary.rowById(intent.recordId)!.contentEnvelope) }) };
}

/** The details of one version of the saved Workflow, as an unencrypted Home stores them. */
const plainDetails = (bodyVersion: number, provenance: ArtifactRevisionProvenanceV1) => encodeArtifactRevisionDetailsFrameV1('plain',
  buildPlainArtifactRevisionFrameV1({ artifactId: runId, bodyVersion, provenance }));

describe('production workflow coordinator', () => {
  it.each([2, 20])('reads %i selected Sessions once and publishes separate private notices after a write refusal', async count => {
    const { default: Fastify } = await import('fastify');
    const { registerAccountHomeHttp, registerPlainArtifactRoutes } = await import('@/session/actions/widgetApproval.testkit');
    const { runWithServerHttpBaseUrl } = await import('@/api/client/serverHttpBaseUrl');
    const { buildSessionWorkSuggestionTargetV1 } = await import('@happier-dev/protocol/workflows/builtins/sessionWorkSuggestion');
    const accountCurrentness = { mode: 'plain', version: 1, contentKeyFingerprint: null } as const;
    const itemId = 'selected-task';
    const sessions = Array.from({ length: count }, (_, index) => ({ sessionId: 'selected-session-' + index, itemId }));
    const { definition, inputs } = buildSessionWorkSuggestionTargetV1({ sessions, sources: [] });
    const serverId = 'server-1';
    const token = `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
    let activeRunId = runId;
    let storage = createWorkflowRunStorageTestkit({ runId, accountId, machineId, origin: { kind: 'direct' } });
    const reservations: Array<{ key: string; scope: string; runId: string }> = [];
    let compareObservation = false;
    const home = {
      execute: async (operation: Parameters<typeof storage.execute>[0]) => {
        if (operation.operation === 'admit') compareObservation = operation.observationComparison === 'compare';
        if (operation.operation === 'observation.reserve') {
          expect(operation).toMatchObject({ runId: activeRunId, key: expect.any(String), comparisonScope: expect.any(String) });
          const key = String(operation.key), scope = String(operation.comparisonScope);
          const held = reservations.find(entry => entry.scope === scope && entry.key === key);
          reservations.push({ key, scope, runId: activeRunId });
          return { reserved: held === undefined || held.runId === activeRunId, runId: held?.runId ?? activeRunId };
        }
        const response = await storage.execute(operation);
        if (operation.operation === 'get' && compareObservation && response && typeof response === 'object'
          && 'acceptedEnvelope' in response) return { ...response, compareObservation: true };
        return response;
      },
    };
    const owner = createWorkflowAccountRunActionOwner({ resolveAccountId: async () => accountId, storage: home,
      definitions: { get: async () => { throw new Error('inline_has_no_artifact'); } },
      resolveEncryption: async () => ({ kind: 'available', witness: accountCurrentness }),
      normalizeAbsolutePath: path => path.startsWith('/') ? path : null,
      randomBytes: () => { throw new Error('plain_has_no_keys'); },
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } } }),
      resolveMaterializationContext: async () => ({ effects: {
        resolveTargetAvailability: async () => true,
        readActionContract: async id => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))),
      } }),
    });
    const context = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo',
      externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory: '/repo' } } } as const;
    await expect(owner.execute({ actionId: 'workflow.run.start', context,
      input: { runId, source: { kind: 'inline', definition }, inputs, observationComparison: 'compare' } })).resolves.toMatchObject({ admission: 'created' });
    const acceptedEnvelope = storage.acceptedEnvelope();
    if (!acceptedEnvelope) throw new Error('missing accepted Run');
    let changed = false;
    const sessionRead = vi.fn(async ({ sessionId }: { sessionId: string }) => ({
      sessionTitle: 'Incident response', workState: { v: 1, backendId: 'agent', updatedAt: 400,
        items: [{ id: itemId, kind: 'task', origin: 'happier', status: 'blocked',
          statusReason: changed && sessionId === sessions[0].sessionId ? 'usageLimited' : 'budgetLimited',
          title: activeRunId === runId ? 'Review rollback' : 'Review the rollback', updatedAt: activeRunId === runId ? 400 : 800 }] },
    }));
    const executor = createActionExecutor({ sessionWorkStateGet: sessionRead });
    const coordinate = createProductionWorkflowRunCoordinator({ token, accountId, machineId, storage: home,
      execution: { ...productionExecution(), credentials: { token, encryption: null },
        action: { executor, buildContext: async execution => buildWorkflowActionContext(execution),
          observeRun: async () => { throw new Error('fixed read must not launch an Agent'); } } },
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation' }),
      resolveAccountEncryption: async () => ({ kind: 'available', witness: accountCurrentness }),
      isAcceptedAuthorizationCurrent: async () => true,
      workspaceScm: { inspectLocation: async () => null, verifyRecordedWorkspace: async () => 'available' },
    });
    const app = Fastify();
    let failPublication = true;
    const publications: unknown[] = [];
    const noticeUpdates: unknown[] = [];
    let noticeHeaderPages = 0;
    app.addHook('preHandler', async (request, reply) => {
      if (request.method === 'GET' && request.url.split('?')[0] === '/v1/artifacts') noticeHeaderPages++;
      if (request.method === 'POST' && /^\/v1\/artifacts\/(?!read$)[^/]+$/.test(request.url)) noticeUpdates.push(request.body);
      if (request.method !== 'POST' || request.url !== '/v1/artifacts') return;
      expect(request.headers.authorization).toBe(`Bearer ${token}`);
      publications.push(request.body);
      if (failPublication) await reply.code(503).send({ error: 'storage_unavailable' });
    });
    registerAccountHomeHttp(app, { accountId, serverId });
    registerPlainArtifactRoutes(app, accountId);
    const url = await app.listen({ host: '127.0.0.1', port: 0 });
    const get = vi.mocked(axios.get).getMockImplementation()!;
    const post = vi.mocked(axios.post).getMockImplementation()!;
    // Send this Home's HTTP traffic through its fixtures. Other RPC and
    // readiness boundaries use the enclosing suite's transport fixtures.
    vi.mocked(axios.get).mockImplementation((requestUrl, config) => requestUrl.startsWith(url)
      ? axios.request({ ...config, url: requestUrl, method: 'GET' }) : get(requestUrl, config));
    vi.mocked(axios.post).mockImplementation((requestUrl, data, config) => requestUrl.startsWith(url)
      ? axios.request({ ...config, url: requestUrl, method: 'POST', data }) : post(requestUrl, data, config));
    try {
      await runWithServerHttpBaseUrl(url, async () => {
        const claim = { runId, attempt: 0, expectedRevision: storage.run().revision, acceptedEnvelope, accountCurrentness };
        await expect(coordinate(claim)).resolves.toMatchObject({ state: 'interrupted', reason: 'create_failed' });
        expect(sessionRead.mock.calls.map(([input]) => input.sessionId).sort()).toEqual(sessions.map(session => session.sessionId).sort());
        expect(publications).toHaveLength(1);
        expect(reservations).toHaveLength(1);
        failPublication = false;
        await storage.execute({ operation: 'resume', runId, expectedRevision: storage.run().revision });
        const revision = storage.run().revision;
        await expect(coordinate({ ...claim, expectedRevision: revision, workflowResumeRequestedRevision: revision }))
          .resolves.toMatchObject({ state: 'succeeded', finalResult: { result: { value: { workSuggestions: expect.arrayContaining(sessions.map(session => ({ ...session, artifactId: expect.any(String) }))) } } } });
        expect(sessionRead).toHaveBeenCalledTimes(count);
        expect(publications).toHaveLength(count + 1);
        const { decodePlainArtifactStoredContent } = await import('@happier-dev/protocol');
        const sent = publications[1] as { header: string };
        const notice = decodePlainArtifactStoredContent(sent.header);
        expect(notice).toMatchObject({ title: 'Review rollback', suggestion: {
          itemTitle: 'Review rollback', sessionTitle: 'Incident response',
          reason: { kind: 'item_blocked', statusReason: 'budgetLimited', sinceMs: 400 },
        } });
        expect(new Set(publications.slice(1).map(body => {
          const header = decodePlainArtifactStoredContent((body as { header: string }).header);
          return header && 'source' in header && JSON.stringify(header.source);
        })).size).toBe(count);
        expect(notice).not.toHaveProperty('suggestion.whyNow');
        expect(notice).not.toHaveProperty('suggestion.prompt');
        expect(reservations.every(item => item.key === reservations[0]?.key && item.scope === reservations[0]?.scope)).toBe(true);

        const lookAgain = async () => {
          activeRunId = randomUUID();
          storage = createWorkflowRunStorageTestkit({ runId: activeRunId, accountId, machineId, origin: { kind: 'direct' } });
          await expect(owner.execute({ actionId: 'workflow.run.start', context,
            input: { runId: activeRunId, source: { kind: 'inline', definition }, inputs, observationComparison: 'compare' } }))
            .resolves.toMatchObject({ admission: 'created' });
          const acceptedEnvelope = storage.acceptedEnvelope();
          if (!acceptedEnvelope) throw new Error('missing accepted Run');
          return coordinate({ ...claim, runId: activeRunId, acceptedEnvelope, expectedRevision: storage.run().revision });
        };
        await expect(lookAgain()).resolves.toMatchObject({ state: 'skipped', skippedReason: 'unchanged' });
        expect(sessionRead).toHaveBeenCalledTimes(count * 2);
        expect(publications).toHaveLength(count + 1);
        expect(noticeUpdates).toHaveLength(0);

        changed = true;
        await expect(lookAgain()).resolves.toMatchObject({ state: 'succeeded', observedAgentTurns: 0 });
        expect(sessionRead).toHaveBeenCalledTimes(count * 3);
        expect(publications).toHaveLength(count + 1);
        expect(noticeUpdates).toHaveLength(1);
        expect(noticeHeaderPages).toBe(1);
        const changedNotice = decodePlainArtifactStoredContent((noticeUpdates[0] as { header: string }).header);
        expect(changedNotice).toMatchObject({ suggestion: { reason: { statusReason: 'usageLimited' } } });
      });
    } finally {
      vi.mocked(axios.get).mockImplementation(get);
      vi.mocked(axios.post).mockImplementation(post);
      await app.close();
    }
  });

  it.each([
    { coverageKind: 'complete' }, { coverageKind: 'partial' }, { coverageKind: 'refused' },
    { coverageKind: 'refused', custodianAccountId: 'other-person' },
  ] as const)('keeps the Session citation and named Sentry scan on a private work suggestion ($coverageKind, custodian $custodianAccountId)', async scenario => {
    const { coverageKind } = scenario;
    const custodianAccountId = 'custodianAccountId' in scenario ? scenario.custodianAccountId : accountId;
    const guest = custodianAccountId !== accountId;
    const { default: Fastify } = await import('fastify');
    const { registerAccountHomeHttp, registerPlainArtifactRoutes } = await import('@/session/actions/widgetApproval.testkit');
    const { runWithServerHttpBaseUrl } = await import('@/api/client/serverHttpBaseUrl');
    const { decodePlainArtifactStoredContent } = await import('@happier-dev/protocol');
    const { ACTION_SPEC_GET_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/actionIds');
    const { formatQualifiedPluginActionId } = await import('@happier-dev/protocol/plugins/actions/qualifiedActionId');
    const { PluginPortableReleaseManifestV1Schema } = await import('@happier-dev/protocol/plugins/availability');
    const { createCommittedContributedActionSchemaReader, projectDaemonContributedActionDefinition } =
      await import('@/plugins/runtime/invocation/actions/createCommittedContributedActionDeps');
    const { createPluginHttpFixture, createPluginTestkit } = await import('@happier-dev/plugin-sdk/testing');
    const { PLUGIN_MANIFEST, SENTRY_PLUGIN, SENTRY_ACTION_IDS } = await import('@happier-dev/plugins-sentry/manifest');
    const { activate: activateAccount } = await import('@happier-dev/plugins-sentry/happier-plugin-ui/sentry-account-runtime');
    const { SENTRY_CONNECTED_ACCOUNT_ID, SENTRY_CONNECTED_ACCOUNT_PURPOSE, SENTRY_CONTRIBUTION_ID, SENTRY_FAILURE_CODES,
      SENTRY_MAX_NATIVE_ISSUE_PAGE_LIMIT, SENTRY_SCOPE_SEPARATOR } =
      await import('../../../../../packages/plugins/sentry/src/sentryContracts');
    const { encodeSentryInstanceConfiguration } =
      await import('../../../../../packages/plugins/sentry/src/instances/sentryInstanceConfiguration');
    const { default: recorded } = await import('../../../../../packages/plugins/sentry/src/fixtures/issuesListNoLinkHeader.json');
    const { buildSessionWorkSuggestionTargetV1 } = await import('@happier-dev/protocol/workflows/builtins/sessionWorkSuggestion');

    const accountCurrentness = { mode: 'plain', version: 1, contentKeyFingerprint: null } as const;
    const sessionId = 'selected-session';
    const itemId = 'selected-task';
    const serverId = 'server-1';
    const organizationId = '7701';
    const providerOrigin = new URL(recorded.request.url).origin;
    const token = `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
    const custodianToken = `header.${Buffer.from(JSON.stringify({ sub: custodianAccountId })).toString('base64url')}.signature`;
    const action = { pluginId: PLUGIN_MANIFEST.id, localId: SENTRY_ACTION_IDS.scan };
    const actionId = formatQualifiedPluginActionId(action);
    const sourceCoverage = coverageKind === 'complete' ? undefined : {
      actionId, kind: coverageKind,
      reason: coverageKind === 'partial' ? SENTRY_FAILURE_CODES.paginationHeaderAbsent : SENTRY_FAILURE_CODES.insufficientPermission,
    };
    const providerAccount = { service: { pluginId: PLUGIN_MANIFEST.id, localId: SENTRY_CONNECTED_ACCOUNT_ID },
      accountId: 'selected-sentry-account' };
    const otherAccount = { ...providerAccount, accountId: 'other-sentry-account' };
    const source = { pluginId: PLUGIN_MANIFEST.id, localId: SENTRY_CONTRIBUTION_ID };
    const configured = (account: typeof providerAccount, sourceInstanceId: string, org: string) => ({
      v: 1, instance: { source, sourceInstanceId },
      binding: { purpose: SENTRY_CONNECTED_ACCOUNT_PURPOSE, account },
      localInstanceKey: `${providerOrigin}${SENTRY_SCOPE_SEPARATOR}${org}`,
      configuration: { v: 1, token: encodeSentryInstanceConfiguration({ v: 1, organizationId: org,
        projectScope: { kind: 'allAccessible' }, environmentScope: { kind: 'all' } }) },
    } as const);
    const selected = configured(providerAccount, '2f1c9c4e-8c1f-4a53-9c2a-4c9a7b1d3e05', organizationId);
    const first = configured(otherAccount, '2f1c9c4e-8c1f-4a53-9c2a-4c9a7b1d3e04', '7700');
    let sourceReads: Array<ReturnType<typeof import('@happier-dev/triage-protocol/v1').TriageScanConnectedAccountInputV1Schema.parse>> = [];
    const request = vi.fn(async ({ url }: { url: string }) => {
      const org = url.includes('/7700/') ? '7700' : organizationId;
      const refused = org !== organizationId && coverageKind === 'refused';
      const partial = org !== organizationId && coverageKind === 'partial';
      return {
        status: refused ? 403 : recorded.status,
        headers: partial ? recorded.headers : { ...recorded.headers,
          link: '<' + providerOrigin + '/api/0/organizations/' + org + '/issues/>; rel="next"; results="false"' },
        body: new TextEncoder().encode(JSON.stringify(refused ? {} : recorded.body)),
      };
    });
    // The Home credential fixture has the same provider account IDs under both people,
    // with different material, so a substitution by Account or by service is observable.
    const providerToken = (owner: string, account: typeof providerAccount) => `Bearer fixture-${owner}:${account.accountId}`;
    const accountMaterials = [otherAccount, providerAccount].map(account => ({
      account, requesterToken: token, providerToken: providerToken(accountId, account),
    }));
    if (guest) accountMaterials.push(...[otherAccount, providerAccount].map(account => ({
      account, requesterToken: custodianToken, providerToken: providerToken(custodianAccountId, account),
    })));
    const unexpectedBindingAccess = () => { throw new Error('The scan must use the exact listed account'); };
    const accountService = (requesterToken: string): import('@happier-dev/plugin-sdk/connected-accounts').ConnectedAccountsService => ({
      getBinding: async () => null,
      requestSelection: unexpectedBindingAccess,
      materialize: unexpectedBindingAccess,
      watch: unexpectedBindingAccess,
      listAccounts: async () => ({ status: 'complete', accounts: accountMaterials
        .filter(material => material.requesterToken === requesterToken)
        .map(({ account }) => ({
          account, displayName: account.accountId, state: 'connected' as const,
          connectedAccountOrigins: [providerOrigin], connectedAccountBases: [providerOrigin],
        })) }),
      materializeListedAccount: async ({ account }) => {
        const material = accountMaterials.find(candidate =>
          candidate.requesterToken === requesterToken && candidate.account.accountId === account.accountId
          && candidate.account.service.pluginId === account.service.pluginId
          && candidate.account.service.localId === account.service.localId);
        if (!material) throw new Error('No matching provider credential for this Home bearer');
        return { kind: 'httpHeaders', headers: { authorization: material.providerToken } };
      },
    });
    const http = createPluginHttpFixture({ request });
    const plugin = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate: SENTRY_PLUGIN.activate, activateAccount },
      services: { http, connectedAccounts: accountService(custodianToken) },
    });
    const nativeReading = { workState: { v: 1 as const, backendId: 'agent', updatedAt: 400,
      items: [{ id: itemId, kind: 'task' as const, origin: 'happier' as const, status: 'blocked' as const, title: 'Review', updatedAt: 400 }] } };
    const sessionRead = vi.fn(async (_input: { sessionId: string }) => nativeReading);
    const manifest = PluginPortableReleaseManifestV1Schema.parse(PLUGIN_MANIFEST);
    const definitions = manifest.contributes.actions.map(declaration => projectDaemonContributedActionDefinition(manifest, declaration));
    const list = () => definitions;
    const executor = createActionExecutor({
      ...createUnavailableActionTransportDeps(),
      sessionWorkStateGet: sessionRead,
      listContributedActionDefinitions: list,
      readContributedActionSchemas: createCommittedContributedActionSchemaReader(list),
      // The Account-plugin transport ends at the SDK host fixture with the real Sentry registration.
      invokeContributedAction: async invocation => {
        expect(invocation.action).toEqual(action);
        expect(sourceReads).toContainEqual(invocation.input);
        expect(invocation.context).toMatchObject({ surface: 'agent', admittedReadOnlyContributedAction: true });
        const requester = invocation.context.requesterSessionBootstrap;
        if (guest) {
          expect(invocation.context).toMatchObject({
            runtimeAccountId: accountId, executionRunWorkflowRunId: runId,
            admittedHostWorkflowRequester: { actorAccountId: accountId, custodianAccountId, machineId, role: 'use' },
          });
          expect(requester).toMatchObject({ attribution: { accountId, machineId }, allowNativeAccountCredentials: false });
        }
        return { ok: true, result: await plugin.invokeAction(action.localId,
          invocation.input as import('@happier-dev/plugin-sdk').JsonValue, {
            surface: 'agent',
            services: { http, connectedAccounts: accountService(requester?.credentials.token ?? custodianToken) },
          }) };
      },
    });

    const storage = createWorkflowRunStorageTestkit({ runId, accountId, machineId, origin: { kind: 'direct' } });
    const reserve = vi.fn((_operation: { runId: string; key: string; comparisonScope?: string }) => ({ reserved: true, runId }));
    const home = {
      execute: async (operation: Parameters<typeof storage.execute>[0]) => {
        if (operation.operation === 'observation.reserve') return reserve(operation);
        const response = await storage.execute(operation);
        return operation.operation === 'get' && response && typeof response === 'object'
          && 'acceptedEnvelope' in response ? { ...response, compareObservation: true } : response;
      },
    };
    const owner = createWorkflowAccountRunActionOwner({ resolveAccountId: async () => accountId, storage: home,
      definitions: { get: async () => { throw new Error('inline_has_no_artifact'); } },
      resolveEncryption: async () => ({ kind: 'available', witness: accountCurrentness }),
      normalizeAbsolutePath: path => path.startsWith('/') ? path : null,
      randomBytes: () => { throw new Error('plain_has_no_keys'); },
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } } }),
      resolveMaterializationContext: async () => ({ effects: {
        resolveTargetAvailability: async () => true,
        readActionContract: async id => {
          const contract = await executor.execute(ACTION_SPEC_GET_ACTION_ID_V1, { id, includeOutputSchema: true }, {
            surface: id === actionId ? 'agent' : 'cli', authority: 'account_automation', workflowActionContractRead: true,
          });
          return contract.ok ? freezeWorkflowActionContractV1(ActionDefinitionV1Schema.parse(
            (contract.result as { actionSpec: unknown }).actionSpec,
          )) : null;
        },
      } }),
    });

    const app = Fastify();
    if (guest) {
      const { SESSION_FOLLOW_HTTP_PATHS_V1 } = await import('@happier-dev/protocol/sessions/follow/api');
      const { PROMPT_LIBRARY_ROWS_ROUTE_V1 } = await import('@happier-dev/protocol/prompts/library/promptLibraryRowsV1');
      app.get(SESSION_FOLLOW_HTTP_PATHS_V1.otherSource, async () => ({ follows: [] }));
      app.get(PROMPT_LIBRARY_ROWS_ROUTE_V1, async () => ({ status: 'listed', rows: [] }));
      app.addHook('onRequest', async request => {
        if (request.url.startsWith('/v1/account/') || request.url.startsWith('/v2/account/')) {
          expect(request.headers.authorization).toBe(`Bearer ${token}`);
        }
      });
      const connect = readinessSockets.connect.getMockImplementation()!;
      readinessSockets.connect.mockImplementation(options => {
        if (options.clientPurpose === 'scoped-rpc') return connect(options);
        expect(options.token).toBe(token);
        const socket = createApiSessionSocketStub();
        return { socket, transport: createSocketTransportAdapter(socket) };
      });
    }
    const features = registerAccountHomeHttp(app, { accountId, serverId });
    if (guest) app.get('/v1/features', async () => features);
    const artifacts = registerPlainArtifactRoutes(app, accountId);
    const get = vi.mocked(axios.get).getMockImplementation()!;
    const post = vi.mocked(axios.post).getMockImplementation()!;
    try {
      {
        const { PLUGIN_MANIFEST: TRIAGE_MANIFEST, TRIAGE_PLUGIN } = await import('@happier-dev/plugins-triage/manifest');
        const { createResolvedContributionRegistry } = await import('@/plugins/projection/registry/createResolvedContributionRegistry');
        const { projectLoadedPluginContributes } = await import('@/plugins/projection/registry/fullProjection');
        const { ingestCanonicalPluginManifest } = await import('@/plugins/manifest/ingest');
        const { createTargetedContributionsService, projectAdmittedTargetedContributionSnapshot } =
          await import('@happier-dev/cli-common/plugins/registration');
        const { TRIAGE_SOURCES_READ_CONFIGURED_ACTION_LOCAL_ID_V1, TriageReadConfiguredSourceInstancesResultV1Schema } =
          await import('@happier-dev/triage-protocol/v1');
        const { createTestkitCorpusCollections } =
          await import('../../../../../packages/plugins/triage/src/corpus/testkit/corpusCollections.test-support');
        const { toCorpusStoredValue } = await import('../../../../../packages/plugins/triage/src/corpus/collections/rowCodec');
        const { CORPUS_SOURCE_INSTANCE_LIFECYCLE } = await import('../../../../../packages/plugins/triage/src/corpus/collections/ids');
        const { CORPUS_SOURCE_INSTANCES_COLLECTION, CORPUS_SESSION_LINKS_COLLECTION, CORPUS_USER_MARKS_COLLECTION } =
          await import('../../../../../packages/plugins/triage/src/corpus/collections/definitions');
        const corpus = createTestkitCorpusCollections();
        for (const [index, instance] of [first, selected].entries()) {
          corpus.control.sourceInstances.seed(toCorpusStoredValue({
            instanceTag: String(index).repeat(43), sourceQualifiedId: `${source.pluginId}/${source.localId}`,
            lifecycle: CORPUS_SOURCE_INSTANCE_LIFECYCLE.active, configuredAtMs: index + 1, configured: instance,
          }));
        }
        const collections = {
          [CORPUS_SOURCE_INSTANCES_COLLECTION.id]: corpus.collections.sourceInstances,
          [CORPUS_SESSION_LINKS_COLLECTION.id]: corpus.collections.sessionLinks,
          [CORPUS_USER_MARKS_COLLECTION.id]: corpus.collections.userMarks,
        };
        const loadedPlugins = [[TRIAGE_MANIFEST, '@happier-dev/plugins-triage'], [PLUGIN_MANIFEST, '@happier-dev/plugins-sentry']]
          .map(([declaration, packageName]) => {
            if (typeof packageName !== 'string') throw new Error('Missing bundled registration');
            const ingested = ingestCanonicalPluginManifest(declaration, { sourceProvenance: 'localSource',
              manifestAuthority: 'bundled_first_party', enforceEngineCompatibility: false });
            if (!ingested.ok) throw new Error('Invalid test plugin declaration');
            return { pluginId: ingested.manifest.id, pluginRootPath: packageName, manifestPath: `bundled:${ingested.manifest.id}`,
              daemonEntryPath: packageName, devDaemonEntryPath: null, manifest: ingested.manifest,
              sourceSpec: { kind: 'bundled', locator: packageName, trustPolicy: 'local_trusted',
                installPolicy: 'link', resolvedVersion: ingested.manifest.version } } as const;
          });
        const registry = createResolvedContributionRegistry({ ...projectLoadedPluginContributes({
          loadResult: { loadedPlugins, diagnosticsByPluginId: {} }, provenance: 'first_party',
        }), occurrenceIdsByPluginId: Object.fromEntries(loadedPlugins.map(({ pluginId }) =>
          [pluginId, pluginId as import('@/plugins/runtime/runtimeSlots').PluginRuntimeOccurrenceId])) });
        const catalogLifetime = new AbortController();
        const targetedContributions = createTargetedContributionsService({
          subscribeToCatalogChanges: () => () => {},
          async readAdmittedSnapshot({ pluginId, point }) {
            const admission = registry.readAdmittedTargetedContributions({
              targetPluginId: pluginId, pointId: point.id, protocol: point.protocol,
            });
            if (!admission) throw new Error('Configured-source inventory unavailable');
            return projectAdmittedTargetedContributionSnapshot(point, admission,
              id => ({ kind: 'development', registeredRootId: `test:${id}` }));
          },
        }).bind({ pluginId: TRIAGE_MANIFEST.id, signal: catalogLifetime.signal, isCurrent: () => !catalogLifetime.signal.aborted });
        const triage = await createPluginTestkit({ manifest: TRIAGE_MANIFEST, module: TRIAGE_PLUGIN,
          services: { targetedContributions,
            // The canonical in-memory fixture supplies the Account's generic Storage service.
            storage: { account: { collection: ({ id }: { id: string }) => {
              const collection = collections[id as keyof typeof collections];
              if (!collection) throw new Error(`Unexpected Account Collection ${id}`);
              return collection;
            } } } as unknown as import('@happier-dev/plugin-sdk/storage').StorageService,
          },
        });
        try {
          const readConfigured = async (input: Parameters<typeof triage.invokeAction>[1]) =>
            TriageReadConfiguredSourceInstancesResultV1Schema.parse(await triage.invokeAction(
              TRIAGE_SOURCES_READ_CONFIGURED_ACTION_LOCAL_ID_V1, input, { surface: 'ui' },
            ));
          const ordinary = await readConfigured({ v: 1, source });
          if (ordinary.kind !== 'read') throw new Error('Configured-source App picker refused the admitted source');
          expect(ordinary.instances.map(record => record.configured)).toEqual(expect.arrayContaining([first, selected]));
          expect(ordinary.instances.every(record => !('sourceRead' in record))).toBe(true);
          const initialScanPage = { kind: 'initial', limit: SENTRY_MAX_NATIVE_ISSUE_PAGE_LIMIT } as const;
          const withRead = await readConfigured({ v: 1, source, initialScanPage });
          if (withRead.kind !== 'read') throw new Error('Configured-source preview was refused');
          sourceReads = withRead.instances.map(record => {
            if (!record.sourceRead) throw new Error('Selected binding has no Workflow scan input');
            return record.sourceRead;
          });
          expect(sourceReads).toEqual(expect.arrayContaining([first, selected].map(instance => ({ v: 1, instance, page: initialScanPage }))));
          expect(request).not.toHaveBeenCalled();
        } finally {
          catalogLifetime.abort();
          await triage.dispose();
        }
      }
      const url = await app.listen({ host: '127.0.0.1', port: 0 });
      vi.mocked(axios.get).mockImplementation((requestUrl, config) => requestUrl.startsWith(url)
        ? axios.request({ ...config, url: requestUrl, method: 'GET' }) : get(requestUrl, config));
      vi.mocked(axios.post).mockImplementation((requestUrl, data, config) => requestUrl.startsWith(url)
        ? axios.request({ ...config, url: requestUrl, method: 'POST', data }) : post(requestUrl, data, config));
      await runWithServerHttpBaseUrl(url, async () => {
        const context = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo',
          externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory: '/repo' } } } as const;
        const { definition, inputs } = buildSessionWorkSuggestionTargetV1({
          sessions: [{ sessionId, itemId }], sources: sourceReads.map(sourceRead => ({ actionId, sourceRead })),
        });
        await expect(owner.execute({ actionId: 'workflow.run.start', context, input: { runId,
          source: { kind: 'inline', definition }, inputs, observationComparison: 'compare' } }))
          .resolves.toMatchObject({ admission: 'created' });
        const acceptedEnvelope = storage.acceptedEnvelope();
        if (!acceptedEnvelope) throw new Error('missing accepted Run');
        const credentials = { token, encryption: null };
        let buildContext: NonNullable<WorkflowProductionExecutionDeps['action']>['buildContext'] =
          async execution => buildWorkflowActionContext(execution);
        if (guest) {
          const { createWorkflowRunMachineTransport } = await import('./workflowMachineTransport');
          const { createWorkflowActionContextResolver } = await import('./workflowActionContext');
          const { projectWorkflowMaterializationLaunchFacts } =
            await import('@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1');
          const requesterWorkAttributionV1 = { serverId, accountId, machineId, installationId: 'borrowed-installation' };
          const machineAdmission = { actorAccountId: accountId, custodianAccountId, machineId,
            installationId: requesterWorkAttributionV1.installationId, role: 'use', encryptionMode: 'plain' } as const;
          const transport = createWorkflowRunMachineTransport({
            runId, credentials, requesterWorkAttributionV1, machineAdmission, isCurrent: async () => true,
            boundary: { serverId, serverHttpBaseUrl: url, happyHomeDir: configuration.happyHomeDir,
              getObservedServerIdentityId: () => 'fixture-home' },
            transport: { machineId, invoke: async () => { throw new Error('These reads execute on the Run host'); } },
          });
          onTestFinished(() => transport.dispose());
          // Opened Account policy and the authenticated installation are the external inputs.
          const policy = { agentStartPolicySnapshot: projectWorkflowMaterializationLaunchFacts(accountSettingsParse({})) };
          buildContext = createWorkflowActionContextResolver(async () => policy as Awaited<
            ReturnType<Parameters<typeof createWorkflowActionContextResolver>[0]>>,
          requesterWorkAttributionV1, transport.resolveActionRequesterContext);
        }
        const coordinate = createProductionWorkflowRunCoordinator({ token, accountId, machineId, storage: home,
          execution: { ...productionExecution(), credentials,
            action: { executor, buildContext,
              observeRun: async () => { throw new Error('fixed reads must not launch an Agent'); } } },
          resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation' }),
          resolveAccountEncryption: async () => ({ kind: 'available', witness: accountCurrentness }),
          isAcceptedAuthorizationCurrent: async () => true,
          workspaceScm: { inspectLocation: async () => null, verifyRecordedWorkspace: async () => 'available' },
        });
        const outcome = await coordinate({ runId, attempt: 0, expectedRevision: storage.run().revision, acceptedEnvelope, accountCurrentness });
        expect(sessionRead.mock.calls).toEqual([[expect.objectContaining({ sessionId })]]);
        expect(request).toHaveBeenCalledTimes(2);
        for (const [org, account] of [['7700', otherAccount], [organizationId, providerAccount]] as const) {
          expect(request).toHaveBeenCalledWith(expect.objectContaining({ method: 'GET',
            headers: expect.objectContaining({ Authorization: providerToken(accountId, account) }),
            url: expect.stringContaining(providerOrigin + '/api/0/organizations/' + org + '/issues/'),
          }), expect.anything());
        }
        const readings = storage.rows().flatMap(row => {
          const opened = openWorkflowProgressStoredEnvelopeV1({ mode: 'plain', envelope: parseWorkflowStoredContentEnvelopeV1(row.contentEnvelope),
            binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: row.index.id,
              sequence: row.index.sequence, parentRecordId: row.index.parentRecordId, memberOrdinal: row.index.memberOrdinal, attempt: row.index.attempt } });
          return opened.kind === 'available' ? [{ id: row.index.id, ...opened.content }] : [];
        });
        const sessionReading = readings.find(reading => reading.invocationPath.blockId === 'read-work-state-0');
        expect(sessionReading?.result).toEqual(nativeReading);
        expect(readings.find(reading => reading.invocationPath.blockId === 'read-connected-source-0')?.result).toMatchObject(
          coverageKind === 'refused' ? { kind: 'failed', failure: { code: sourceCoverage?.reason } }
            : { kind: 'complete',
              evidence: coverageKind === 'complete' ? { kind: 'walkFinished' } : { kind: 'partial', reason: sourceCoverage?.reason },
              observations: [expect.objectContaining({ kind: 'present', localRef: expect.objectContaining({ entryId: recorded.body[0]!.id }) })],
            },
        );
        if (sourceCoverage) {
          expect(reserve).not.toHaveBeenCalled();
        } else {
          expect(reserve).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({ runId, key: expect.any(String), comparisonScope: expect.any(String) }),
          );
        }
        const storedArtifacts = await app.inject({ method: 'GET', url: '/v1/artifacts' });
        const [card] = storedArtifacts.json<Array<NonNullable<ReturnType<typeof artifacts.read>>>>();
        expect(card).toMatchObject({ ownerAccountId: accountId, publicAudience: 'none' });
        const header = decodePlainArtifactStoredContent(card!.header);
        expect(header).toMatchObject({
          source: { kind: 'host', topic: 'work_suggestion', subject: itemId },
          suggestion: { observation: { runId, stepId: sessionReading?.id } },
        });
        expect(header).not.toHaveProperty('suggestion.sourceCoverage');
        expect(outcome).toMatchObject({ state: 'succeeded', finalResult: { result: { value: {
          workSuggestions: [{ sessionId, itemId, artifactId: card!.id }],
          sourceCoverage: [
            { sourceInstanceId: first.instance.sourceInstanceId, ...(sourceCoverage ?? { actionId, kind: 'complete' }) },
            { sourceInstanceId: selected.instance.sourceInstanceId, actionId, kind: 'complete' },
          ],
        } } } });
      });
    } finally {
      vi.mocked(axios.get).mockImplementation(get);
      vi.mocked(axios.post).mockImplementation(post);
      await Promise.all([app.close(), plugin.dispose()]);
    }
  });

  it('reopens a skipped Action with its stale reason after an approval hold', async () => {
    const { store, boundary, key, intent, rootId, encryption } = await commandOutputAdmissionFixture('plain');
    await store.commitFact({ key, lifecycle: 'admitting' });
    await store.commitFact({ key, lifecycle: 'waiting_for_approval', reason: 'approval_required' });
    await store.commitFact({ key, lifecycle: 'skipped', reason: 'stale' });

    const reopened = await DurableWorkflowCoordinatorStore.load({
      accountId, runId, parentAttempt: 0, rootRecordId: rootId,
      revision: boundary.run().revision, encryption, storage: boundary,
      checkpoint: { kind: 'happier.workflow-checkpoint.v1', rootRecordId: rootId, nextSequence: '2',
        frontier: { nextBlockOrdinal: 0, paused: false } },
    });
    await expect(reopened.readByLogicalInvocation(intent.recordId)).resolves.toMatchObject({
      lifecycle: 'skipped', reason: 'stale',
    });
  });
  it.each(['machine', 'configuredSandbox'] as const)('runs a saved Code step only at its selected %s placement', async selected => {
    const accountCurrentness = { mode: 'plain', version: 1, contentKeyFingerprint: null } as const;
    const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' } });
    const coordinate = createProductionWorkflowRunCoordinator({
      token: 'token', accountId, machineId, storage,
      resolveAccountEncryption: async () => ({ kind: 'available', witness: accountCurrentness }),
      isAcceptedAuthorizationCurrent: async () => true,
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation' }),
      resolveMaterializationHost: productionMaterializationHost,
      prepareAcceptedWorkspaceTarget: input => prepareWorkflowAcceptedWorkspaceTarget({
        ...input, inspectLocation: async () => null,
      }),
      workspaceScm: { inspectLocation: async () => null, verifyRecordedWorkspace: async () => 'available' },
      execution: productionExecution(),
      onCommittedTransition: () => {},
    });
    const configuredSandbox = selected === 'configuredSandbox' ? {
      kind: 'sandbox', configuredSandboxId: 'development', lifecycle: 'shared-kept',
      provisioner: { pluginId: 'happier.machine.test', localId: 'sandbox' }, presetId: 'development',
    } : undefined;
    const result = await coordinate({ runId, attempt: 0, expectedRevision: 0, automationId: 'automation-1',
      accountCurrentness, automationCause: { kind: 'manual', invokedAt: 1 }, causeWorkDepth: 0,
      definitionEnvelope: JSON.stringify({ t: 'plain', v: {
        executionTarget: { kind: 'session' },
        workspace: { directory: process.cwd(), sessionPlacement: {
          kind: 'machine', target: { serverId: 'server-1', machineId }, configuredSandbox,
        } },
        inlineDefinition: { version: 1, defaults: {}, inputs: [],
          blocks: [{ kind: 'code', id: 'check', input: [], code: 'return { outcome: "continue", data: "controller" };' }],
        },
      } }),
    });
    if (selected === 'machine') {
      expect(result).toMatchObject({ state: 'succeeded' });
    } else {
      expect(result).toMatchObject({ state: 'failed', reason: 'workspace_unavailable' });
    }
  });

  it.each(['first', 'check', 'pause', 'restart', 'refusal', 'authorship', 'policy-refusal', 'holder-refusal', 'clone-refusal', 'agent'] as const)('runs a saved configured-Sandbox Code step (%s)', async event => {
    const accountCurrentness = { mode: 'plain', version: 1, contentKeyFingerprint: null } as const;
    const { spawn } = await import('node:child_process');
    const { mkdtemp, rm } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { localWorkspaceSource } = await import('@/workspaces/source/localWorkspaceSource');
    const { ManagedMachineControllerError } = await import('@/machines/managed/controllerErrors');
    const { SAVED_CONTENT_AUTHORSHIP_REQUIRED } = await import('@happier-dev/protocol/actions/actionExecutionResult');
    const failureCause = { phase: 'machines.managed.acquire', errorClass: 'Error', httpStatus: null,
      errorCode: SAVED_CONTENT_AUTHORSHIP_REQUIRED, details: { savedContentKind: 'preset' } } as const;
    const directory = process.cwd();
    const { ActionsSettingsV1Schema } = await import('@happier-dev/protocol/actions/actionSettings');
    const actions = ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'machines.command.run': ['cli'] } });
    const guest = await mkdtemp(join(tmpdir(), 'happier-workflow-sandbox-'));
    try {
      const definition: WorkflowDefinitionV1 = { version: 1, inputs: [],
        defaults: event === 'agent' ? { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } } : {},
        blocks: [{ kind: 'code', id: 'code', input: [],
          code: event === 'check' ? 'return { outcome: "continue", data: process.cwd() };' : 'return { cwd: process.cwd() };' },
          ...(event === 'agent' ? [onlyStep] : [])] };
      const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition, context: {
        source: { kind: 'inline' }, inputs: {}, machineId, executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory }, sessionPlacement: {
          kind: 'machine', target: { serverId: 'server-1', machineId }, configuredSandbox: {
            kind: 'sandbox', configuredSandboxId: 'development', lifecycle: 'shared-kept',
            provisioner: { pluginId: 'happier.machine.test', localId: 'sandbox' }, presetId: 'development',
          },
          ...(event === 'clone-refusal' ? { projectFiles: { kind: 'git_clone' as const } } : {}),
        } },
        origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } },
      }, admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true },
      });
      if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));
      const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
        mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: accepted.snapshot,
      }));
      const boundary = createWorkflowRunStorageTestkit({ runId, accountId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
      const restart = new Error('test daemon stopped after Sandbox admission');
      const clone = { kind: 'git_clone', source: {
        provider: { id: 'happier.scm.forge.github/github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
        repository: { nameWithOwner: 'fixture/chosen-project' }, protocol: 'https',
      }, branch: 'refs/heads/chosen-branch' } as const;
      const managedId = 'sandbox-on-controller';
      const workspaces: string[] = [];
      const installations: string[] = [];
      let linked: string | undefined;
      let starts = 0;
      const storage: Parameters<typeof createProductionWorkflowRunCoordinator>[0]['storage'] = {
        ...boundary,
        execute: async (operation, options) => {
          const result = await boundary.execute(operation, options);
          return operation.operation === 'get' && linked && result && typeof result === 'object'
            ? { ...result, managedCreationId: linked } : result;
        },
      };
      const createCoordinator = () =>
        createProductionWorkflowRunCoordinator({
          token: 'token', accountId, machineId, storage,
          resolveAccountEncryption: async () => ({ kind: 'available', witness: accountCurrentness }),
          isAcceptedAuthorizationCurrent: async () => true,
          resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation' }),
          workspaceScm: { inspectLocation: async () => null, verifyRecordedWorkspace: async () => 'available' },
          openRunSandbox: async request => {
            if (event === 'clone-refusal') {
              const { openWorkflowRunSandbox } = await import('./openRunSandbox');
              return openWorkflowRunSandbox({
                ...request, requesterAccountId: accountId, requesterCredentials: { token: 'fixture-token', encryption: null },
                invokeProjectFilesSource: async () => ({ ok: true, result: {
                  kind: 'opened', directory, setup: 'notRequired',
                  workspace: { workspaceId: 'project', serverId: 'server-1', machineId, rootPath: directory },
                  cloneSource: { source: null, branch: 'main' },
                } }),
              }, {
                serverId: 'server-1', installationId: 'installation', machineId,
                signal: request.signal, activeServerDir: directory, readMachineMetadata: () => undefined,
                holder: { version: 'test', resolveArtifacts: async () => { throw new Error('unexpected holder installation'); } },
                adapter: {
                  acquireRunSandbox: async ({ prepareProjectFiles }) => {
                    await prepareProjectFiles?.();
                    throw new Error('unexpected Sandbox provisioning');
                  },
                  openSessionTarget: async () => { throw new Error('unexpected Sandbox open'); },
                },
              });
            }
            expect(request.managedCreationId).toBe(linked);
            if (event === 'restart') {
              if (linked) expect(request.settledProjectFiles).toEqual(clone);
              else {
                expect(request.settledProjectFiles).toBeUndefined();
                await request.retainProjectFiles(clone);
              }
            }
            if (!request.managedCreationId) {
              installations.push(request.runId);
              if (event === 'refusal') throw new ManagedMachineControllerError('native_provider_refused');
              if (event === 'authorship') {
                throw ManagedMachineControllerError.fromActionFailure({
                  ok: false, errorCode: failureCause.errorCode, error: 'Save the Preset again.', failureCause,
                }, 'machines.managed.acquire');
              }
              if (event === 'holder-refusal') {
                throw new PluginError({ code: 'session_holder_unavailable', retryable: false, message: 'No Session holder' });
              }
              if (event === 'policy-refusal') {
                const { resolveSessionSpawnIsolation } = await import('@/session/creation/resolveSessionSpawnManagedDefaults');
                resolveSessionSpawnIsolation({}, {}, undefined, {
                  kind: 'machine', target: { serverId: 'server-1', machineId }, configuredSandbox: request.selection,
                });
              }
              linked = managedId;
              if (event === 'restart') throw restart;
              if (event === 'pause') boundary.requestControl('pause_requested');
            }
            return { managedId, rootPath: guest, directory: guest, source: {
              ...localWorkspaceSource, kind: 'target', id: managedId, rootPath: guest,
              resolveJavaScriptRuntime: async () => process.execPath,
              spawn: request => {
                expect(request.cwd).toBe(guest);
                workspaces.push(guest);
                const child = spawn(request.command, [...request.args], { cwd: request.cwd, env: request.env,
                  stdio: ['pipe', 'pipe', 'pipe'] });
                return Object.assign(child, { terminateTree: async () => { child.kill(); } });
              },
            } };
          },
          execution: {
            ...productionExecution({
              enqueue: async request => ({ status: 'accepted', localId: deriveWorkflowSessionInputLocalIdV2(request.workflow) }),
              observe: async ({ sessionId, localId }) => ({
                ok: true, sessionId, localId, result: { kind: 'final_text', text: 'Sandbox agent completed' },
              }),
            }),
            sessionStartup: async ({ request, actionAdmission }) => {
              starts++;
              expect(request.managedTargetPlacement).toMatchObject({ managedId, workspaceRoot: guest });
              expect(actionAdmission?.input).toMatchObject({ managedTargetPlacement: { managedId, workspaceRoot: guest } });
              return { sessionId: 'sandbox-agent' };
            },
            action: { executor: createActionExecutor({ readActionsSettings: () => actions }),
              buildContext: async execution => execution.sessionStartup ? buildWorkflowActionContext(execution) : ({
                surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo',
              }),
              observeRun: async () => { throw new Error('unexpected child Run'); } },
          },
          onCommittedTransition: () => {},
        });
      const first = createCoordinator();
      const claim = { runId, attempt: 0, expectedRevision: 0, accountCurrentness, acceptedEnvelope };
      if (event === 'authorship') {
        await expect(first(claim)).resolves.toMatchObject({ state: 'failed', reason: failureCause.errorCode });
        const { index, contentEnvelope } = boundary.rows().find(row => row.index.parentRecordId === null)!;
        expect(openWorkflowProgressStoredEnvelopeV1({ mode: 'plain', envelope: parseWorkflowStoredContentEnvelopeV1(contentEnvelope),
          binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: index.id,
            sequence: index.sequence, parentRecordId: index.parentRecordId, memberOrdinal: index.memberOrdinal, attempt: index.attempt },
        })).toMatchObject({ kind: 'available', content: { reason: { code: failureCause.errorCode, failureCause } } });
        return;
      }
      if (event === 'clone-refusal') {
        await expect(first(claim)).resolves.toMatchObject({ state: 'failed' });
        const storedRun = boundary.run();
        expect(resolveWorkflowRunProblemPresentation(storedRun)?.message)
          .toBe('This folder has no repository Happier can clone. Choose another folder, or another way to bring the project files.');
        expect(storedRun).toMatchObject({ state: 'failed', errorCode: 'project_files_clone_source_unavailable' });
        expect(starts).toBe(0);
        return;
      }
      const reason = { refusal: 'native_provider_refused', 'policy-refusal': 'machine_isolation_sandbox_unavailable',
        'holder-refusal': 'session_holder_unavailable' }[event as string];
      if (reason) {
        await expect(first(claim)).resolves.toMatchObject({ state: 'failed', reason });
        expect(boundary.calls).toContainEqual(expect.objectContaining({
          operation: 'transition', state: 'failed', errorCode: reason,
        }));
        expect(workspaces).toEqual([]);
        return;
      }
      if (event === 'pause') {
        await expect(first(claim)).resolves.toMatchObject({ state: 'paused' });
        await boundary.execute({ operation: 'resume', runId, expectedRevision: boundary.run().revision });
      } else if (event === 'restart') {
        await expect(first(claim)).rejects.toBe(restart);
        expect(boundary.run().state).toBe('running');
      }
      const continueRun = event === 'restart' ? createCoordinator() : first;
      await expect(continueRun({ ...claim, expectedRevision: boundary.run().revision,
        ...(event === 'pause' ? { workflowResumeRequestedRevision: boundary.run().revision } : {}) }))
        .resolves.toMatchObject({ state: 'succeeded' });
      expect(installations).toEqual([runId]);
      expect(workspaces).toEqual([guest]);
      expect(starts).toBe(event === 'agent' ? 1 : 0);
    } finally {
      await rm(guest, { recursive: true, force: true });
    }
  });

  it.each(['plain', 'e2ee'] as const)('sends no storage request for equal pending facts and retains input admission (%s)', async mode => {
    const { store, boundary, key, execution } = await commandOutputAdmissionFixture(mode);
    const before = boundary.calls.length;
    for (let repeat = 0; repeat < 10; repeat++) await store.commitFact({ key, lifecycle: 'pending' });
    expect(boundary.calls.slice(before)).toHaveLength(0);
    const workspace = { descriptor: { machineId, directory: '/repo', checkoutRootPath: '/repo' } };
    await store.commitFact({ key, lifecycle: 'pending', workspace });
    const changed = boundary.calls.length;
    expect(changed - before).toBe(1);
    for (let repeat = 0; repeat < 10; repeat++) await store.commitFact({ key, lifecycle: 'pending', workspace });
    expect(boundary.calls.length).toBe(changed);
    expect(store.read(key)?.workspace).toEqual(workspace);
    await store.commitFact({ key, lifecycle: 'admitting', execution });
    const admitted = boundary.calls.length;
    // Re-presenting input must still consult the final parent/control predicate.
    await store.commitFact({ key, lifecycle: 'admitting', execution });
    expect(boundary.calls.length - admitted).toBe(1);
  });
  it.each([
    { placement: 'step failure', callerPermissionMode: 'default' },
    { placement: 'step failure', callerPermissionMode: 'read-only' },
    { placement: 'nested step failure', callerPermissionMode: 'safe-yolo' },
    { placement: 'run failure', callerPermissionMode: 'default' },
    { placement: 'run cleanup', callerPermissionMode: 'default' },
  ] as const)('admits existing Session permissions for $placement at Start ($callerPermissionMode)', async ({
    placement, callerPermissionMode,
  }) => {
    const accountCurrentness = { mode: 'plain', version: 1, contentKeyFingerprint: null } as const;
    const sessionId = 'retained-session';
    const handler = { ...onlyStep, id: 'handler', execution: {
      conversation: { kind: 'existing_session' as const, sessionId, machineId },
      ...(placement === 'nested step failure' ? { permissionMode: 'safe-yolo' as const } : {}),
    } };
    const main: WorkflowActionLeafV1 = { kind: 'action', id: 'inventory', actionId: 'machines.list', input: {} };
    const recover: WorkflowActionLeafV1 = { ...main, onFailure: { then: 'continue', steps: [handler] } };
    const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {},
      blocks: placement === 'nested step failure' ? [{ kind: 'group', id: 'group', body: [recover] }]
        : [placement === 'step failure' ? recover : main],
      ...(placement === 'run failure' ? { onRunFailure: [handler] } : {}),
      ...(placement === 'run cleanup' ? { alwaysAtEnd: [handler] } : {}),
    };
    const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' } });
    const owner = createWorkflowAccountRunActionOwner({ resolveAccountId: async () => accountId, storage,
      definitions: { get: async () => { throw new Error('inline_has_no_artifact'); } },
      resolveEncryption: async () => ({ kind: 'available', witness: accountCurrentness }),
      normalizeAbsolutePath: path => path.startsWith('/') ? path : null,
      randomBytes: () => { throw new Error('plain_has_no_keys'); },
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } } }),
      resolveMaterializationContext: async () => ({ effects: {
        resolveTargetAvailability: async () => true,
        readActionContract: async id => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))),
      } }),
    });
    const context = { surface: 'ui', authority: 'present_user', callerPermissionMode,
      externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory: '/repo' } } } as const;
    const start = () => owner.execute({ actionId: 'workflow.run.start', context,
      input: { runId, source: { kind: 'inline', definition }, inputs: {} } });
    if (callerPermissionMode === 'read-only') {
      await expect(start()).rejects.toMatchObject({ code: 'run_access_denied' });
      expect(storage.acceptedEnvelope()).toBeNull();
      return;
    }
    await expect(start()).resolves.toMatchObject({ admission: 'created', run: { id: runId } });
    const acceptedEnvelope = storage.acceptedEnvelope();
    if (!acceptedEnvelope) throw new Error('missing accepted Run');
    const sent: string[] = [];
    const executor = createActionExecutor({ machinesList: async () => {
      if (placement !== 'run cleanup') throw new Error('Inventory transport unavailable');
      return { items: [] };
    } });
    const coordinate = createProductionWorkflowRunCoordinator({ token: 'token', accountId, machineId, storage,
      execution: { ...productionExecution({
        enqueue: async request => {
          sent.push(request.sessionId);
          return { status: 'accepted', localId: deriveWorkflowSessionInputLocalIdV2(request.workflow) };
        },
        observe: async ({ sessionId, localId }) => ({ ok: true, sessionId, localId, result: { kind: 'final_text', text: 'handled' } }),
      }), action: { executor, buildContext: async execution => buildWorkflowActionContext(execution),
        observeRun: async () => { throw new Error('machines.list does not launch work'); } } },
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation' }),
      resolveAccountEncryption: async () => ({ kind: 'available', witness: accountCurrentness }),
      isAcceptedAuthorizationCurrent: async () => true,
      workspaceScm: { inspectLocation: async () => null, verifyRecordedWorkspace: async () => 'available' },
    });
    await coordinate({ runId, attempt: 0, expectedRevision: storage.run().revision, acceptedEnvelope, accountCurrentness });
    const invocations = WorkflowActionOutputSchemasV1['workflow.run.invocations.list'].parse(await owner.execute({
      actionId: 'workflow.run.invocations.list', context, input: { runId, includeContent: true },
    })).invocationDetails;
    expect(invocations?.find(row => row.progress.invocationPath.blockId === handler.id)).toMatchObject({
      index: { lifecycle: 'completed' }, progress: { execution: { kind: 'session', sessionId } },
    });
    expect(sent).toEqual([sessionId]);
    expect(storage.run().state).toBe(placement === 'run failure' ? 'failed' : 'succeeded');
  });

  it.each([false, true])('reopens detached helper outcomes with a successful sibling: %s', async partialSuccess => {
    const accountCurrentness = { mode: 'plain', version: 1, contentKeyFingerprint: null } as const;
    const keys = ['agent:codex', 'agent:claude'];
    const plan: WorkflowActionLeafV1 = { kind: 'action', id: 'plan', actionId: 'subagents.plan.start', input: {
      target: { kind: 'literal', value: { kind: 'detached' } },
      backendTargetKeys: { kind: 'literal', value: keys },
      instructions: { kind: 'literal', value: 'Plan the change' },
    }, onFailure: { then: 'continue', steps: [{ kind: 'action', id: 'recover', actionId: 'machines.list', input: {} }] } };
    const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {}, blocks: [plan] };
    const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' } });
    const owner = createWorkflowAccountRunActionOwner({ resolveAccountId: async () => accountId, storage,
      definitions: { get: async () => { throw new Error('inline_has_no_artifact'); } },
      resolveEncryption: async () => ({ kind: 'available', witness: accountCurrentness }),
      normalizeAbsolutePath: path => path.startsWith('/') ? path : null,
      randomBytes: () => { throw new Error('plain_has_no_keys'); },
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } } }),
      resolveMaterializationContext: async () => ({ effects: {
        resolveTargetAvailability: async () => true,
        readActionContract: async id => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))),
      } }),
    });
    const context = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo',
      externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory: '/repo' } } } as const;
    await expect(owner.execute({ actionId: 'workflow.run.start', context,
      input: { runId, source: { kind: 'inline', definition }, inputs: {} } })).resolves.toMatchObject({ admission: 'created' });
    const acceptedEnvelope = storage.acceptedEnvelope();
    if (!acceptedEnvelope) throw new Error('missing accepted Run');
    const launches: unknown[] = [];
    const executor = createActionExecutor({
      machinesList: async () => ({ items: [] }),
      executionRunCheckProtocolV2: async () => ({ ok: true }),
      executionRunStart: async (target, request, options) => {
        launches.push({ target, request, options });
        const id = `helper-${launches.length}`;
        return { runId: id, callId: id, sidechainId: id };
      },
    });
    const helperValue = { summary: 'Plan from helper 1' };
    const coordinate = createProductionWorkflowRunCoordinator({ token: 'token', accountId, machineId, storage,
      execution: { ...productionExecution(), action: { executor, buildContext: async execution => ({
        ...buildWorkflowActionContext(execution),
        externalActionTarget: { kind: 'machine', machineId: execution.workspace.machineId,
          project: { machineId: execution.workspace.machineId, directory: execution.workspace.directory } },
      }),
        observeRun: async target => partialSuccess && target.runId === 'helper-1'
          ? { kind: 'completed', result: helperValue } : { kind: 'failed', code: 'provider_connection_not_found' } } },
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation' }),
      resolveAccountEncryption: async () => ({ kind: 'available', witness: accountCurrentness }),
      isAcceptedAuthorizationCurrent: async () => true,
      workspaceScm: { inspectLocation: async () => null, verifyRecordedWorkspace: async () => 'available' },
    });
    await coordinate({ runId, attempt: 0, expectedRevision: storage.run().revision, acceptedEnvelope, accountCurrentness });
    const opened = WorkflowActionOutputSchemasV1['workflow.run.invocations.list'].parse(await owner.execute({
      actionId: 'workflow.run.invocations.list', context, input: { runId, includeContent: true },
    })).invocationDetails;
    expect(launches, JSON.stringify(opened?.map(row => row.progress.reason))).toHaveLength(2);
    for (const launch of launches) expect(launch).toMatchObject({
      target: null, request: { intent: 'plan', cwd: '/repo' }, options: { targetMachineId: machineId },
    });
    expect(opened?.find(row => row.progress.invocationPath.blockId === plan.id)).toMatchObject({
      index: { lifecycle: partialSuccess ? 'completed' : 'failed' },
      progress: { result: {
        plans: partialSuccess ? [{ runId: 'helper-1', value: helperValue }] : [],
        perEngineOutcome: [{ runId: 'helper-1', outcome: partialSuccess ? 'completed' : 'failed' },
          { runId: 'helper-2', outcome: 'failed' }],
      } },
    });
    expect(opened?.some(row => row.progress.invocationPath.blockId === 'recover')).toBe(!partialSuccess);
    expect(storage.run().state).toBe('succeeded');
  });

  it.each(['existing folder', 'Copy once', 'Copy once via Home alias'] as const)('rejoins a committed Start with %s while its selected model step is running', async files => {
    const accountCurrentness = { mode: 'plain', version: 1, contentKeyFingerprint: null } as const;
    const agentTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } };
    const definition: WorkflowDefinitionV1 = { version: 1, defaults: {},
      inputs: [{ name: 'chosen', valueType: 'json', required: true, inputType: { hostType: 'agentParticipant' } }],
      blocks: [{ ...onlyStep, execution: { participant: { kind: 'input', name: 'chosen' } } }] };
    const { projectDiscussionModelParticipantLaunchV1 } = await import('@happier-dev/protocol/discussions/participants');
    const launch = projectDiscussionModelParticipantLaunchV1({ executionTarget: { serverId: 'server-1', machineId },
      directory: { kind: 'path', path: '/repo' }, agentTarget });
    const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' } });
    const owner = createWorkflowAccountRunActionOwner({ resolveAccountId: async () => accountId, storage,
      definitions: { get: async () => { throw new Error('inline_has_no_artifact'); } },
      resolveEncryption: async () => ({ kind: 'available', witness: accountCurrentness }),
      normalizeAbsolutePath: path => path.startsWith('/') ? path : null,
      randomBytes: () => { throw new Error('plain_has_no_keys'); },
      prepareWorkspace: input => prepareWorkflowAcceptedWorkspaceTarget({ ...input, currentServerId: 'server-1', currentServerProfileId: 'local-home-profile',
        pathIsDirectory: async () => true, inspectLocation: async () => null }),
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
    });
    const executionTarget = { serverId: files === 'Copy once via Home alias' ? 'local-home-profile' : 'server-1', machineId };
    const context = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'default',
      externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory: '/repo',
        ...(files !== 'existing folder' ? { sessionPlacement: { kind: 'machine', target: executionTarget,
          projectFiles: { kind: 'copy_once' }, projectFilesSource: { target: executionTarget, directory: '/repo' } } } : {}),
      } } } as const;
    const start = { actionId: 'workflow.run.start', context,
      input: { runId, source: { kind: 'inline', definition }, inputs: { chosen: { kind: 'model', launch } } } } as const;
    const modelRunning = createDeferred<string>();
    const finishModel = createDeferred();
    const sessions = new Map<string, string>();
    const coordinate = createProductionWorkflowRunCoordinator({ token: 'token', accountId, machineId, storage,
      execution: { ...productionExecution({
        enqueue: async request => ({ status: 'accepted', localId: deriveWorkflowSessionInputLocalIdV2(request.workflow) }),
        observe: async ({ sessionId, localId }) => {
          modelRunning.resolve(sessionId);
          await finishModel.promise;
          return { ok: true, sessionId, localId, result: { kind: 'final_text', text: 'finished model step' } };
        },
      }), sessionStartup: async ({ creationKey, isAcceptedStep }) => {
        // Only the step this Run is on is a step of its definition; its name alone proves nothing.
        const names = [creationKey, `workflow:${runId}:another-step`, creationKey.replace(runId, 'another-run')];
        expect(await Promise.all(names.map(async name => Boolean(await isAcceptedStep?.(name))))).toEqual([true, false, false]);
        // The process boundary allocates a Session for every new startup that reaches it.
        const sessionId = `model-session-${sessions.size + 1}`;
        sessions.set(sessionId, creationKey);
        return { sessionId };
      }, action: { executor: createActionExecutor(createUnavailableActionTransportDeps()),
        buildContext: async execution => buildWorkflowActionContext(execution),
        observeRun: async () => { throw new Error('unexpected child Run'); } } },
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation' }),
      resolveAccountEncryption: async () => ({ kind: 'available', witness: accountCurrentness }),
      isAcceptedAuthorizationCurrent: async () => true,
      workspaceScm: { realizeWorktree: async () => { throw new Error('unexpected worktree'); },
        inspectLocation: async () => null, verifyRecordedWorkspace: async () => 'available' },
    });
    const loseStartResponse = new Error('Start response was dropped after admission');
    let worker: ReturnType<typeof coordinate> | undefined;
    try {
      await expect((async () => {
        await expect(owner.execute(start)).resolves.toMatchObject({ admission: 'created', run: { id: runId } });
        const acceptedEnvelope = storage.acceptedEnvelope();
        if (!acceptedEnvelope) throw new Error('missing accepted Run');
        worker = coordinate({ runId, attempt: 0, expectedRevision: storage.run().revision, acceptedEnvelope, accountCurrentness });
        await Promise.race([modelRunning.promise, worker.then(result => { throw new Error(`Run ended before the model was in flight: ${JSON.stringify(result)}`); })]);
        throw loseStartResponse;
      })()).rejects.toBe(loseStartResponse);
      const sessionId = await modelRunning.promise;
      expect([...sessions.keys()]).toEqual([sessionId]);
      await expect(owner.execute(start)).resolves.toMatchObject({ admission: 'existing', run: { id: runId, state: 'running' } });
      const readStep = async () => WorkflowActionOutputSchemasV1['workflow.run.invocations.list'].parse(
        await owner.execute({ actionId: 'workflow.run.invocations.list', input: { runId, includeContent: true }, context }),
      ).invocationDetails?.filter(row => row.progress.invocationPath.blockId === onlyStep.id);
      expect(await readStep()).toMatchObject([{ index: { lifecycle: 'running' }, progress: { execution: { kind: 'session', sessionId } } }]);
      finishModel.resolve();
      await expect(worker).resolves.toMatchObject({ state: 'succeeded' });
      expect(await readStep()).toMatchObject([{ index: { lifecycle: 'completed' }, progress: { execution: { kind: 'session', sessionId } } }]);
      expect([...sessions.keys()]).toEqual([sessionId]);
    } finally {
      finishModel.resolve();
      await worker?.catch(() => {});
    }
  });
  it('materializes an explicitly selected model worktree before fresh Session creation', async () => {
    const agentTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } };
    const authored: WorkflowDefinitionV1 = { version: 1, defaults: {}, inputs: [{ name: 'chosen', valueType: 'json', required: true,
      inputType: { hostType: 'agentParticipant' } }], blocks: [{ ...onlyStep, execution: {
        participant: { kind: 'input', name: 'chosen' }, workspace: { kind: 'new_worktree', source: { kind: 'original' } },
      } }] };
    const { projectDiscussionModelParticipantLaunchV1 } = await import('@happier-dev/protocol/discussions/participants');
    const launch = projectDiscussionModelParticipantLaunchV1({ executionTarget: { serverId: 'server-1', machineId },
      directory: { kind: 'path', path: '/repo' }, agentTarget });
    const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition: authored, context: {
      source: { kind: 'inline' }, inputs: { chosen: { kind: 'model', launch } }, machineId, executionTarget: { kind: 'session' },
      workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' }, originalCommittedRevision: 'a'.repeat(40) },
      origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } },
    }, admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true } });
    if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: accepted.snapshot,
    }));
    const boundary = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
    const scmBoundary = new Error('worktree_materialization_reached');
    const coordinate = createProductionWorkflowRunCoordinator({ token: 'token', accountId, machineId, storage: boundary,
      execution: productionExecution(),
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' }),
      resolveAccountEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      isAcceptedAuthorizationCurrent: async () => true,
      // Stop at the OS SCM boundary: this regression concerns production preparation,
      // before the separately tested Git materialization and Session launch owners.
      workspaceScm: { realizeWorktree: async intent => {
        expect(intent).toMatchObject({ sourceDirectory: '/repo', baseRef: 'a'.repeat(40) });
        throw scmBoundary;
      }, inspectLocation: async () => null, verifyRecordedWorkspace: async () => 'available' },
    });
    await expect(coordinate({ runId, attempt: 0, expectedRevision: 0, acceptedEnvelope,
      accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null } })).rejects.toBe(scmBoundary);
  });
  it('projects progress from admitted slots without reading future authored slots on startup or facts', async () => {
    const fixture = await commandOutputAdmissionFixture('plain');
    let futureSlotVisits = 0;
    const authored: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {}, blocks: [
      { ...onlyStep, id: 'command' }, ...Array.from({ length: 79 }, (_, i) => ({ ...onlyStep,
        get id() { futureSlotVisits++; return `future-${i}`; } })),
    ] };
    const operations: WorkflowRunStorageOperation[] = [];
    const load = () => DurableWorkflowCoordinatorStore.load({ accountId, runId, parentAttempt: 0,
      rootRecordId: fixture.rootId, revision: fixture.boundary.run().revision, encryption: fixture.encryption,
      authoredDefinition: authored, definition: authored,
      destinations: deriveWorkflowDestinationsV1({ definition: authored }).leaves,
      checkpoint: { kind: 'happier.workflow-checkpoint.v1', rootRecordId: fixture.rootId, nextSequence: '2',
        frontier: { nextBlockOrdinal: 0, paused: false } },
      storage: { execute: async operation => { operations.push(operation); return fixture.boundary.execute(operation); } } });
    const store = await load();
    await store.refreshStepProgress();
    expect(operations.filter(op => op.operation === 'invocations.current')).toHaveLength(0);
    const command = await store.readByLogicalInvocation(fixture.intent.recordId);
    if (!command) throw new Error('missing_command');
    operations.length = 0;
    futureSlotVisits = 0;
    await store.commitFact({ key: command.key, lifecycle: 'completed', result: 'done' });
    expect(operations.filter(op => op.operation === 'invocations.current' || op.operation === 'invocations.list'
      || op.operation === 'invocations.get')).toHaveLength(0);
    expect(futureSlotVisits).toBe(0);
    const progress = () => {
      const row = fixture.boundary.rowById(fixture.rootId)!;
      return openWorkflowProgressStoredEnvelopeV1({ mode: 'plain', envelope: parseWorkflowStoredContentEnvelopeV1(row.contentEnvelope),
        binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: fixture.rootId,
          sequence: row.index.sequence, parentRecordId: null, memberOrdinal: '0', attempt: row.index.attempt } });
    };
    expect(progress()).toMatchObject({ kind: 'available', content: { stepProgress: { completed: 1, skipped: 0, total: 80 } } });
    operations.length = 0;
    const restored = await load();
    await restored.refreshStepProgress();
    expect(operations.filter(op => op.operation === 'invocations.current')).toHaveLength(0);
    expect(operations.filter(op => op.operation === 'invocations.get').map(op => op.invocationId)).toEqual([fixture.rootId]);
    expect(progress()).toMatchObject({ kind: 'available', content: { stepProgress: { completed: 1, skipped: 0, total: 80 } } });
  });

  it.each(['plain', 'e2ee'] as const)('retains the Action failure cause through persisted progress and store reload (%s)', async mode => {
    const fixture = await commandOutputAdmissionFixture(mode);
    const failureCause = { phase: 'machines.command.run', errorClass: 'Error', errorCode: 'ECONNRESET', httpStatus: null } as const;
    const result = { exitCode: -1, stdout: '', stderr: '' };
    await fixture.store.commitFact({ key: fixture.key, lifecycle: 'failed', reason: 'outcome_unknown', failureCause, result });
    expect(fixture.open()).toMatchObject({ kind: 'available', content: { reason: { code: 'outcome_unknown', failureCause }, result } });
    const reloaded = await DurableWorkflowCoordinatorStore.load({ accountId, runId, parentAttempt: 0,
      rootRecordId: fixture.rootId, revision: fixture.boundary.run().revision, encryption: fixture.encryption,
      checkpoint: { kind: 'happier.workflow-checkpoint.v1', rootRecordId: fixture.rootId, nextSequence: '2',
        frontier: { nextBlockOrdinal: 0, paused: false } }, storage: fixture.boundary });
    expect(await reloaded.readByLogicalInvocation(fixture.intent.recordId)).toMatchObject({ reason: 'outcome_unknown', failureCause, result });
  });
  it.each([
    { stopped: false, hostedRun: false }, { stopped: true, hostedRun: false },
    { stopped: false, hostedRun: true }, { stopped: true, hostedRun: true },
  ])('returns child cancellation to its awaiting starter (Stop: $stopped, hosted Run: $hostedRun)', async ({ stopped, hostedRun }) => {
    const originSessionId = 'starting-session';
    const starter = { kind: 'execution_run', sessionId: originSessionId, runId: 'starting-run' } as const;
    const origin = { kind: 'direct', originSessionId, ...(hostedRun ? { executionRunStarter: starter } : {}) } as const;
    const witness = { mode: 'plain', version: 1, contentKeyFingerprint: null } as const;
    const resolveEncryption = async () => ({ kind: 'available' as const, witness });
    const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } },
      conversation: { kind: 'existing_session', sessionId: 'child-session', machineId },
    }, blocks: [onlyStep] };
    const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition, context: {
      source: { kind: 'inline' }, inputs: {}, machineId, executionTarget: { kind: 'session' },
      workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } },
      origin, authorization: { principal: { kind: 'host' } },
      resultDelivery: { kind: 'originating_session', originSessionId, reportPolicy: { preset: 'custom', events: {} } },
    }, admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true } });
    if (!accepted.ok) throw new Error(accepted.error.code);
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId },
      acceptedSnapshot: { ...accepted.snapshot, startedBy: 'agent' },
    }));
    const boundary = createWorkflowRunStorageTestkit({ runId, accountId, machineId, origin: { kind: 'direct', originSessionId }, acceptedEnvelope,
      originDeliveryAckRevision: 0 });
    const coordinate = createProductionWorkflowRunCoordinator({ token: 'token', accountId, machineId, storage: boundary,
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'present_user', callerPermissionMode: 'yolo' }),
      resolveAccountEncryption: resolveEncryption, isAcceptedAuthorizationCurrent: async () => true,
      execution: productionExecution({
        enqueue: async request => ({ status: 'accepted', localId: deriveWorkflowSessionInputLocalIdV2(request.workflow) }),
        observe: async ({ sessionId, localId }) => {
          if (stopped) boundary.requestControl('cancel_requested');
          return { ok: true, sessionId, localId, result: { kind: 'cancelled' } };
        },
      }),
      workspaceScm: { inspectLocation: async () => null, verifyRecordedWorkspace: async () => 'available' },
    });
    await expect(coordinate({ runId, attempt: 0, expectedRevision: boundary.run().revision,
      acceptedEnvelope, accountCurrentness: witness })).resolves.toMatchObject({ state: 'cancelled' });

    const offers: unknown[] = [];
    const reopenedOrigin = createWorkflowOriginContextInputPort({
      accountId, originSessionId, machineId, resolveEncryption, onError: error => { throw error; },
      readDispatchFact: async () => 'not_dispatched', onDispatchedInput: () => undefined,
      deliverRunReturn: async offer => { offers.push(offer); return 'openable'; },
      storage: { execute: async operation => operation.operation === 'delivery.pull'
        ? { runs: [await boundary.execute({ operation: 'get', runId })], nextCursor: null }
        : await boundary.execute(operation) },
    });
    const wake = await reopenedOrigin.take(new AbortController().signal);
    if (stopped || hostedRun) expect(wake).toBeNull();
    else expect(wake).toMatchObject({ kind: 'worker_update', update: { workerId: runId, ownerState: 'cancelled' } });
    if (hostedRun && !stopped) expect(offers).toMatchObject([{ starter, update: { workerId: runId, ownerState: 'cancelled' } }]);
    else expect(offers).toEqual([]);
  });

  it.each(['complete', 'boundary_resume', 'boundary_resume_denied', 'stop_during_preparation', 'pause_during_preparation', 'capacity', 'pause_after_first_input'] as const)('releases multiple already-admitted inputs without re-listing their accepted API authority (%s)', async outcome => {
    const controller = new AbortController();
    const readSession = vi.mocked(axios.get).getMockImplementation()!;
    if (outcome === 'stop_during_preparation' || outcome === 'pause_during_preparation') {
      vi.mocked(axios.get).mockImplementation(async (...args) => {
        const result = await readSession(...args);
        // Native Session readiness is an HTTP boundary beneath real preparation.
        if (args[0].includes('/v2/sessions/')) {
          if (outcome === 'pause_during_preparation') boundary.requestControl('pause_requested');
          else controller.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);
        }
        return result;
      });
    }
    const credentialId = '8f250f0e-4f31-4f7d-8f68-61638b73b526';
    const witness = { mode: 'plain' as const, version: 1, contentKeyFingerprint: null };
    const leaves = [{ ...onlyStep, id: 'first' }, { ...onlyStep, id: 'second' }];
    const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } },
      conversation: { kind: 'existing_session', sessionId: 'session-1', machineId },
    }, blocks: outcome === 'capacity' || outcome === 'pause_after_first_input'
      ? [{ kind: 'parallel', id: 'parallel', maxConcurrent: 1, failurePolicy: 'collect_outcomes',
        branches: leaves.map(leaf => ({ id: `branch-${leaf.id}`, blocks: [leaf] })) }] : leaves };
    const admitted = await materializeWorkflowAcceptedSnapshotV1({ definition, context: {
      source: { kind: 'inline' }, inputs: {}, machineId, executionTarget: { kind: 'session' },
      workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } },
      origin: { kind: 'direct' }, authorization: { principal: { kind: 'api', accountId,
        principalId: accountId, credentialId } },
    }, admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true } });
    if (!admitted.ok) throw new Error(admitted.error.code);
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: admitted.snapshot,
    }));
    const resuming = outcome === 'boundary_resume' || outcome === 'boundary_resume_denied';
    const boundary = createWorkflowRunStorageTestkit({ runId, accountId, machineId,
      origin: { kind: 'direct' }, acceptedEnvelope, ...(resuming ? { state: 'paused' } : {}) });
    if (resuming) await boundary.execute({ operation: 'resume', runId, expectedRevision: boundary.run().revision });
    let authorityReads = 0;
    let credentialRevoked = outcome === 'boundary_resume_denied';
    const isAcceptedAuthorizationCurrent = createWorkflowAcceptedAuthorizationCurrentness({ accountId,
      // Account API-token storage is an external service boundary. The real
      // currentness reader and production coordinator remain beneath it.
      listAccountApiTokens: async () => {
        authorityReads += 1;
        if (credentialRevoked) return { tokens: [] };
        return { tokens: [{ tokenId: credentialId, label: 'automation', displayPrefix: 'hap_v1_8f250f0e',
          createdAt: now, lastUsedAt: null, expiresAt: null, hasEncryptionAccess: false,
          hasUnattendedTeamAccess: false, grant: API_TOKEN_FULL_GRANT_V1,
          parentTokenId: null, activeChildCount: 0, embedConfig: null }] };
      },
      resolveCurrentPluginOccurrenceId: async () => null,
      isMediatedSourceCurrent: async () => false,
    });
    const inputs: string[] = [];
    const inputControlReads: number[] = [];
    const snapshotReadsAtInput: number[] = [];
    let snapshotReads = 0;
    let pendingInputControlReads: number | null = null;
    const coordinate = createProductionWorkflowRunCoordinator({ token: 'token', accountId, machineId, storage: {
      observeChanges: boundary.observeChanges,
      execute: async (operation, options) => {
        const result = await boundary.execute(operation, options);
        if (operation.operation === 'get') snapshotReads++;
        if (operation.operation === 'invocations.fact' && operation.lifecycle === 'admitting') pendingInputControlReads = 0;
        else if (operation.operation === 'get' && pendingInputControlReads !== null) pendingInputControlReads += 1;
        return result;
      },
    },
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'present_user', callerPermissionMode: 'yolo' }),
      resolveAccountEncryption: async () => ({ kind: 'available', witness }),
      isAcceptedAuthorizationCurrent,
      execution: productionExecution({ enqueue: async request => {
        inputs.push(request.workflow.invocationRecordId);
        // Revocation affects the next admission; both inputs in this admitted
        // Run retain their frozen principal and finish unless explicitly stopped.
        credentialRevoked = true;
        if (pendingInputControlReads === null) throw new Error('Input bypassed the durable admission boundary');
        inputControlReads.push(pendingInputControlReads);
        snapshotReadsAtInput.push(snapshotReads);
        pendingInputControlReads = null;
        if (outcome === 'pause_after_first_input') boundary.requestControl('pause_requested');
        return { status: 'accepted', localId: deriveWorkflowSessionInputLocalIdV2(request.workflow) };
      }, observe: async ({ sessionId, localId }) => ({ ok: true, sessionId, localId,
        result: { kind: 'final_text', text: 'done' } }) }),
      workspaceScm: { inspectLocation: async () => null, verifyRecordedWorkspace: async () => 'available' },
    });
    await expect(coordinate({ runId, attempt: 0, expectedRevision: boundary.run().revision,
      ...(resuming ? { workflowResumeRequestedRevision: boundary.run().revision } : {}),
      acceptedEnvelope, accountCurrentness: witness, signal: controller.signal })).resolves.toMatchObject({
        state: outcome === 'stop_during_preparation' ? 'cancelled'
          : outcome === 'pause_during_preparation' || outcome === 'pause_after_first_input' || outcome === 'boundary_resume_denied' ? 'paused' : 'succeeded',
        ...(outcome === 'boundary_resume_denied' ? { reason: 'run_access_denied' } : {}) });
    if (outcome === 'boundary_resume_denied') {
      const root = boundary.rows().find(row => row.index.parentRecordId === null)!;
      expect(openWorkflowProgressStoredEnvelopeV1({ mode: 'plain', envelope: parseWorkflowStoredContentEnvelopeV1(root.contentEnvelope),
        binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: root.index.id, sequence: root.index.sequence,
          parentRecordId: null, memberOrdinal: root.index.memberOrdinal, attempt: root.index.attempt } }))
        .toMatchObject({ kind: 'available', content: { reason: { code: 'run_access_denied',
          message: 'The API token that started this Run is no longer valid. Stop this Run and start a new one as yourself.' } } });
    }
    expect(inputs).toHaveLength(outcome === 'stop_during_preparation' || outcome === 'pause_during_preparation' || outcome === 'boundary_resume_denied'
      ? 0 : outcome === 'pause_after_first_input' ? 1 : 2);
    expect(new Set(inputs).size).toBe(inputs.length);
    expect.soft(authorityReads).toBe(resuming ? 1 : 0);
    expect.soft(inputControlReads).toEqual(inputs.map(() => 0));
    // Only the initial Run snapshot is needed before releasing the first input;
    // authored capacity visibility is not another control/permission owner.
    if (outcome === 'capacity') expect(snapshotReadsAtInput[0]).toBe(1);
    if (outcome === 'pause_after_first_input') expect(boundary.rowById(inputs[0])?.index.lifecycle).toBe('completed');
    if (outcome !== 'pause_during_preparation') return;
    // Resume sends each step to the existing Session exactly once.
    vi.mocked(axios.get).mockImplementation(readSession);
    await boundary.execute({ operation: 'resume', runId, expectedRevision: boundary.run().revision });
    await expect(coordinate({ runId, attempt: 0, expectedRevision: boundary.run().revision,
      workflowResumeRequestedRevision: boundary.run().revision, acceptedEnvelope, accountCurrentness: witness,
      signal: controller.signal })).resolves.toMatchObject({ state: 'succeeded' });
    expect(inputs).toHaveLength(2);
    expect(new Set(inputs).size).toBe(2);
  });

  it.each(['run_access_denied', 'workspace_unavailable'] as const)(
    'shows the real Resume refusal after opening or reloading a paused Run (%s)', async (reason) => {
      const credentialId = '8f250f0e-4f31-4f7d-8f68-61638b73b526';
      const witness = { mode: 'plain' as const, version: 1, contentKeyFingerprint: null };
      const directory = process.cwd();
      const sessionPlacement = reason === 'workspace_unavailable' ? {
        kind: 'in_place' as const, workspace: { v: 2 as const, kind: 'managed' as const, serverId: 'server-1',
          workspaceId: 'guest-ref', managedId: 'guest-id', controller: { machineId, installationId: 'installation-1' },
          rootPath: directory },
      } : undefined;
      const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } },
        conversation: { kind: 'existing_session', sessionId: 'session-1', machineId },
      }, blocks: ['first', 'second', 'third'].map(id => ({ ...onlyStep, id })) };
      const admitted = await materializeWorkflowAcceptedSnapshotV1({ definition, context: {
        source: { kind: 'inline' }, inputs: {}, machineId, executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory },
          ...(sessionPlacement ? { sessionPlacement } : {}) },
        origin: { kind: 'direct' }, authorization: { principal: { kind: 'api', accountId, principalId: accountId, credentialId } },
      }, admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true } });
      if (!admitted.ok) throw new Error(admitted.error.code);
      const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
        mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: admitted.snapshot,
      }));
      const storage = createWorkflowRunStorageTestkit({ runId, accountId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
      const { localWorkspaceSource } = await import('@/workspaces/source/localWorkspaceSource');
      let sourceAvailable = true;
      const inputs: string[] = [];
      const coordinate = createProductionWorkflowRunCoordinator({
        token: 'token', accountId, machineId, storage,
        resolveControllerContext: async () => ({ surface: 'cli', authority: 'present_user', callerPermissionMode: 'yolo' }),
        resolveAccountEncryption: async () => ({ kind: 'available', witness }),
        isAcceptedAuthorizationCurrent: createWorkflowAcceptedAuthorizationCurrentness({ accountId,
          listAccountApiTokens: async () => ({ tokens: sourceAvailable || reason !== 'run_access_denied' ? [{
            tokenId: credentialId, label: 'automation', displayPrefix: 'hap_v1_8f250f0e',
            createdAt: now, lastUsedAt: null, expiresAt: null, hasEncryptionAccess: false, hasUnattendedTeamAccess: false,
            grant: API_TOKEN_FULL_GRANT_V1, parentTokenId: null, activeChildCount: 0, embedConfig: null,
          }] : [] }),
          resolveCurrentPluginOccurrenceId: async () => null,
          isMediatedSourceCurrent: async () => false,
        }),
        restoreManagedWorkspaceSource: async () => sourceAvailable ? { ...localWorkspaceSource, kind: 'target', id: 'guest' } : null,
        execution: productionExecution({ enqueue: async request => {
          inputs.push(request.workflow.invocationRecordId);
          storage.requestControl('pause_requested');
          return { status: 'accepted', localId: deriveWorkflowSessionInputLocalIdV2(request.workflow) };
        }, observe: async ({ sessionId, localId }) => ({ ok: true, sessionId, localId,
          result: { kind: 'final_text', text: 'done' } }) }),
        workspaceScm: { inspectLocation: async () => null, verifyRecordedWorkspace: async () => 'available' },
      });
      const claim = () => ({ runId, attempt: 0, expectedRevision: storage.run().revision, acceptedEnvelope, accountCurrentness: witness });
      const resume = async () => {
        await storage.execute({ operation: 'resume', runId, expectedRevision: storage.run().revision });
        return coordinate({ ...claim(), workflowResumeRequestedRevision: storage.run().revision });
      };
      await expect(coordinate(claim())).resolves.toMatchObject({ state: 'paused' });
      expect(inputs).toHaveLength(1);

      // Serve the coordinator's exact stored envelopes at the Home HTTP boundary.
      // The routed App opens and publishes them through its ordinary history read.
      const homeTransport = createWorkflowActionHttpTransport({
        fixtureResponse: async (actionId) => { throw new Error(`Unexpected Home Action ${actionId}`); },
        accountId: () => accountId,
      });
      setSocketInitialCurrentnessBoundary(() => createPlainAccountEncryptionCurrentnessFixture());
      const { installLocalStorageMock } = await import(
        '../../../../ui/sources/auth/storage/tokenStorage.web.testHelpers');
      const browserStorage = installLocalStorageMock();
      try {
        const connection = await restoreServerAccountForTest({
          serverUrl: 'https://resume-reason.test', accountId, configureSocket: configureConnectedServerSocketBoundary,
          request: async (url, init) => new URL(String(url)).pathname === '/v3/automations/runs/workflow-storage'
            ? Response.json(await storage.execute(JSON.parse(String(init?.body))))
            : homeTransport.fetch(url, init),
        });
        try {
          resumeReasonRoute.runId = runId;
          resumeReasonRoute.serverId = connection.serverId;
          const assertPage = async (width: number, cause: string | null) => {
            const root = storage.rows().find(row => row.index.parentRecordId === null);
            expect(root).toBeDefined();
            const runKey = workflowRunStoreKey(runId);
            // A reload starts with an empty history cache for this Run.
            const appStorage = getStorage();
            const invocationsByRun = { ...appStorage.getState().workflowRunInvocationsByRunId };
            delete invocationsByRun[runKey];
            appStorage.setState({ workflowRunInvocationsByRunId: invocationsByRun });
            Object.assign(resumeReasonRoute.viewport, { width, height: width === 390 ? 844 : 1000 });
            const storedReadsBeforeOpen = storage.calls.length;
            const screen = await renderScreen(createElement(Fragment), {
              wrapper: ({ children }) => createElement(AppPaneProvider, null, createElement(ModalProvider, null, children)),
            });
            try {
              await screen.update(createElement(WorkflowRunScreen));
              await vi.waitFor(() => {
                expect(screen.findByTestId('workflow-run-outcome')).not.toBeNull();
                const history = appStorage.getState().workflowRunInvocationsByRunId[runKey];
                const opened = history?.factsById[root!.index.id]?.opened;
                expect(opened?.index.contentRevision).toBe(root!.index.contentRevision);
                expect(opened?.progress.reason?.code ?? null).toBe(cause === null ? null : reason);
                expect(screen.findByTestId('workflow-run-resume')).not.toBeNull();
                expect(screen.findByTestId('workflow-run-cancel')).not.toBeNull();
                expect(storage.calls.slice(storedReadsBeforeOpen)).toContainEqual(expect.objectContaining({
                  operation: 'invocations.list', runId, progressEnvelopes: true,
                }));
              });
              const causeNode = screen.findByTestId('workflow-run-failure-reason');
              if (cause === null) expect(causeNode).toBeNull();
              else expect.soft(causeNode?.props.children).toBe(cause);
            } finally {
              await screen.unmount();
            }
          };
          await assertPage(390, null);
          sourceAvailable = false;
          await expect(resume()).resolves.toMatchObject({ state: 'paused', reason });
          expect(inputs).toHaveLength(1);
          const cause = reason === 'run_access_denied' ? t('workflows.problem.credentialNotCurrent') : t('workflows.problem.workspaceUnavailable');
          await assertPage(390, cause);
          await assertPage(1440, cause);
          sourceAvailable = true;
          await expect(resume()).resolves.toMatchObject({ state: 'paused' });
          expect(new Set(inputs).size).toBe(2);
          await assertPage(1440, null);
        } finally {
          await connection.dispose();
        }
      } finally {
        browserStorage.restore();
      }
    },
  );

  it('finishes the Home Session reply before pausing the next step', async () => {
    const sessionId = 'session-1';
    const origin = { kind: 'direct', originSessionId: sessionId } as const;
    const witness = { mode: 'plain' as const, version: 1, contentKeyFingerprint: null };
    const firstAnswer = 'answer from the first step';
    const firstInputObserved = Promise.withResolvers<void>();
    const releaseFirstAnswer = Promise.withResolvers<void>();
    const definition: WorkflowDefinitionV1 = {
      version: 1,
      inputs: [],
      defaults: {
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } },
        conversation: { kind: 'origin_session' },
      },
      blocks: [
        { ...onlyStep, id: 'first', document: { ...onlyStep.document, text: 'first message' } },
        { ...onlyStep, id: 'next', document: { ...onlyStep.document, text: 'use the previous answer' },
          input: [{ kind: 'result', producer: { blockId: 'first', scope: { kind: 'current' } }, path: [] }] },
      ],
    };
    const admitted = await materializeWorkflowAcceptedSnapshotV1({ definition, context: {
      source: { kind: 'inline' }, inputs: {}, machineId, executionTarget: { kind: 'session' },
      workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } },
      origin, authorization: { principal: { kind: 'host' } },
    }, admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true } });
    if (!admitted.ok) throw new Error(admitted.error.code);
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: admitted.snapshot,
    }));
    const boundary = createWorkflowRunStorageTestkit({ runId, accountId, machineId, origin, acceptedEnvelope });
    const submissions: { invocationRecordId: string; localId: string; text: string }[] = [];
    const coordinate = createProductionWorkflowRunCoordinator({
      token: 'token', accountId, machineId,
      storage: {
        observeChanges: boundary.observeChanges,
        execute: async operation => {
          if (operation.operation !== 'origin-input.home') return boundary.execute(operation);
          expect(operation.runId).toBe(runId);
          expect(operation.cancel).toBeUndefined();
          if (operation.input === undefined) return { kind: 'home', sessionId };
          const input = WorkflowRunHomeOriginInputV1Schema.parse(operation.input);
          const localId = deriveWorkflowSessionInputLocalIdV2({
            purpose: 'invocation', runId, invocationRecordId: input.invocationRecordId,
          });
          submissions.push({ invocationRecordId: input.invocationRecordId, localId, text: input.text });
          return { kind: 'input', sessionId, result: { status: 'accepted', localId } };
        },
      },
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'present_user', callerPermissionMode: 'yolo' }),
      resolveAccountEncryption: async () => ({ kind: 'available', witness }),
      isAcceptedAuthorizationCurrent: async () => true,
      workspaceScm: { inspectLocation: async () => null, verifyRecordedWorkspace: async () => 'available' },
      execution: productionExecution({
        enqueue: async () => { throw new Error('Home sends its own input'); },
        observe: async ({ sessionId: observedSessionId, localId, observeThroughHomeReplyWait, onInputMaterialized, signal }) => {
          expect(observedSessionId).toBe(sessionId);
          expect(observeThroughHomeReplyWait).toBe(true);
          expect(submissions.at(-1)?.localId).toBe(localId);
          await onInputMaterialized?.(Date.now());
          const observingFirst = submissions.length === 1;
          if (observingFirst) {
            firstInputObserved.resolve();
            await releaseFirstAnswer.promise;
          }
          if (signal?.aborted) return { ok: false, code: 'cancelled' };
          return { ok: true, sessionId, localId,
            result: { kind: 'final_text', text: observingFirst ? firstAnswer : 'workflow finished' } };
        },
      }),
    });
    const request = { runId, attempt: 0, acceptedEnvelope, accountCurrentness: witness, signal: new AbortController().signal };
    const running = coordinate({ ...request, expectedRevision: boundary.run().revision });
    try {
      await Promise.race([
        firstInputObserved.promise,
        running.then(outcome => { throw new Error(`The Run settled before the first reply: ${outcome.state}`); }),
      ]);
      await boundary.execute({ operation: 'pause', runId, expectedRevision: boundary.run().revision });
      expect(boundary.run().state).toBe('pause_requested');
      expect(submissions).toEqual([expect.objectContaining({ text: 'first message' })]);
    } finally {
      releaseFirstAnswer.resolve();
    }
    await expect(running).resolves.toMatchObject({ state: 'paused' });
    expect(boundary.run().state).toBe('paused');
    expect(boundary.rowById(submissions[0]!.invocationRecordId)?.index.lifecycle).toBe('completed');
    expect(submissions).toHaveLength(1);

    await boundary.execute({ operation: 'resume', runId, expectedRevision: boundary.run().revision });
    const resumedRevision = boundary.run().revision;
    await expect(coordinate({ ...request, expectedRevision: resumedRevision, workflowResumeRequestedRevision: resumedRevision }))
      .resolves.toMatchObject({ state: 'succeeded' });
    expect(submissions).toEqual([
      expect.objectContaining({ text: 'first message' }),
      expect.objectContaining({ text: expect.stringContaining(firstAnswer) }),
    ]);
    expect(submissions[1]!.localId).not.toBe(submissions[0]!.localId);
  });

  it('continues the existing boundary past an observed completed native input without replaying it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(now));
    try {
      const witness = { mode: 'plain' as const, version: 1, contentKeyFingerprint: null };
      const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } },
        conversation: { kind: 'existing_session', sessionId: 'session-1', machineId },
      }, blocks: [{ ...onlyStep, id: 'sibling' }, { ...onlyStep, id: 'native', timeoutMs: 1_000 },
        { ...onlyStep, id: 'next' }] };
      const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition,
        context: { source: { kind: 'inline' }, inputs: {}, machineId, executionTarget: { kind: 'session' },
          workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } },
          origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
        admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true } });
      if (!accepted.ok) throw new Error(accepted.error.code);
      const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
        mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: accepted.snapshot,
      }));
      const boundary = createWorkflowRunStorageTestkit({ runId, accountId, machineId,
        origin: { kind: 'direct' }, acceptedEnvelope });
      const inputs: SessionInputWorkflowV2[] = [];
      const observations: string[] = [];
      const coordinate = createProductionWorkflowRunCoordinator({ token: 'token', accountId, machineId, storage: boundary,
        resolveControllerContext: async () => ({ surface: 'cli', authority: 'present_user', callerPermissionMode: 'yolo' }),
        resolveAccountEncryption: async () => ({ kind: 'available', witness }),
        isAcceptedAuthorizationCurrent: async () => true,
        workspaceScm: { inspectLocation: async () => null, verifyRecordedWorkspace: async () => 'available' },
        execution: productionExecution({ enqueue: async request => {
          inputs.push(request.workflow);
          return { status: 'accepted', localId: deriveWorkflowSessionInputLocalIdV2(request.workflow) };
        }, observe: async ({ sessionId, localId, onInputMaterialized }) => {
          observations.push(localId);
          await onInputMaterialized?.(Date.now());
          if (inputs.length === 2) {
            vi.setSystemTime(Date.now() + 2_000);
            return { ok: true, sessionId, localId, result: { kind: 'pending' } };
          }
          return { ok: true, sessionId, localId, result: { kind: 'final_text', text: 'done' } };
        } }),
      });
      const claim = { runId, attempt: 0, expectedRevision: 0, acceptedEnvelope, accountCurrentness: witness };
      await expect(coordinate(claim)).resolves.toMatchObject({ state: 'interrupted', reason: 'workflow_step_timeout' });
      expect(inputs).toHaveLength(2);
      const sibling = structuredClone(boundary.rowById(inputs[0]!.invocationRecordId)!);
      const native = boundary.rowById(inputs[1]!.invocationRecordId)!;
      const binding = { v: 1 as const, purpose: 'invocation_progress' as const, accountId, runId,
        recordId: native.index.id, sequence: native.index.sequence, parentRecordId: native.index.parentRecordId,
        memberOrdinal: native.index.memberOrdinal, attempt: native.index.attempt };
      const opened = openWorkflowProgressStoredEnvelopeV1({ mode: 'plain', binding,
        envelope: parseWorkflowStoredContentEnvelopeV1(native.contentEnvelope) });
      if (opened.kind !== 'available') throw new Error('native_progress_unavailable');
      expect(native.index).toMatchObject({ lifecycle: 'needs_attention', attempt: '0' });
      expect(opened.content).toMatchObject({ execution: { kind: 'session', sessionId: 'session-1',
        localInputId: deriveWorkflowSessionInputLocalIdV2(inputs[1]!) },
        observationDeadline: { kind: 'at', expiresAt: '2026-01-01T00:00:01.000Z' } });
      // Recovery's observed terminal fact is a storage boundary input here;
      // server composed coverage owns its admission and Continue availability.
      const { reason: _reason, ...completedProgress } = opened.content;
      await boundary.execute({ operation: 'invocations.fact', runId, expectedRevision: boundary.run().revision,
        resolution: 'observed_terminal_execution', invocationId: native.index.id, invocationAttempt: native.index.attempt,
        expectedLifecycle: native.index.lifecycle, expectedContentRevision: native.index.contentRevision,
        lifecycle: 'completed', contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
          mode: 'plain', binding, progress: { ...completedProgress, result: 'late native answer' },
        })) });
      const completedNative = structuredClone(boundary.rowById(native.index.id)!);
      expect(boundary.run().state).toBe('interrupted');
      expect(inputs).toHaveLength(2);
      expect(observations).toHaveLength(2);
      await boundary.execute({ operation: 'resume', runId, expectedRevision: boundary.run().revision });
      await expect(coordinate({ ...claim, expectedRevision: boundary.run().revision,
        workflowResumeRequestedRevision: boundary.run().revision })).resolves.toMatchObject({ state: 'succeeded' });
      expect(inputs).toHaveLength(3);
      expect(new Set(inputs.map(input => input.invocationRecordId)).size).toBe(3);
      expect(observations).toEqual(inputs.map(deriveWorkflowSessionInputLocalIdV2));
      const next = boundary.rowById(inputs[2]!.invocationRecordId)!;
      expect(openWorkflowProgressStoredEnvelopeV1({ mode: 'plain', binding: { ...binding,
        recordId: next.index.id, sequence: next.index.sequence, parentRecordId: next.index.parentRecordId,
        memberOrdinal: next.index.memberOrdinal, attempt: next.index.attempt },
        envelope: parseWorkflowStoredContentEnvelopeV1(next.contentEnvelope) }))
        .toMatchObject({ kind: 'available', content: { invocationPath: { blockId: 'next' } } });
      expect(boundary.rowById(native.index.id)).toEqual(completedNative);
      expect(boundary.rowById(sibling.index.id)).toEqual(sibling);
      expect(boundary.rows().filter(row => row.index.parentRecordId !== null).map(row => row.index.attempt)).toEqual(['0', '0', '0']);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['healthy', 'network_failure', 'never_answers'] as const)('keeps renewing a claimed Workflow during slow native admission (%s)', async scenario => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(0);
    const leaseLog = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
    let releaseNative!: () => void;
    const nativeOpen = new Promise<void>(resolve => { releaseNative = resolve; });
    let nativeEntered = false;
    let reachNative!: () => void;
    const nativeReached = new Promise<void>(resolve => { reachNative = resolve; });
    let currentnessEntered = false;
    const witness = { mode: 'plain' as const, version: 1, contentKeyFingerprint: null };
    const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } },
      conversation: { kind: 'existing_session', sessionId: 'session-1', machineId },
    }, blocks: [onlyStep] };
    const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition,
      context: { source: { kind: 'inline' }, inputs: {}, machineId, executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } },
        origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
      admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true } });
    if (!accepted.ok) throw new Error(accepted.error.code);
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: accepted.snapshot,
    }));
    const boundary = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
    const enqueue = vi.fn(async (request: Parameters<NonNullable<WorkflowProductionExecutionDeps['sessionInput']>['enqueue']>[0]) => {
      nativeEntered = true;
      reachNative();
      await nativeOpen;
      return { status: 'accepted' as const, localId: deriveWorkflowSessionInputLocalIdV2(request.workflow) };
    });
    const coordinate = createProductionWorkflowRunCoordinator({ token: 'token', accountId, machineId, storage: boundary,
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' }),
      resolveAccountEncryption: async () => {
        if (nativeEntered) currentnessEntered = true;
        return { kind: 'available', witness };
      },
      isAcceptedAuthorizationCurrent: async () => true,
      execution: productionExecution({ enqueue, observe: async ({ sessionId, localId }) => ({
        ok: true, sessionId, localId, result: { kind: 'final_text', text: 'done' },
      }) }),
      workspaceScm: { inspectLocation: async () => null, verifyRecordedWorkspace: async () => 'available' },
    });
    const polling = resolveAutomationPollingConfig(scenario === 'healthy' ? {} : { HAPPIER_AUTOMATION_HEARTBEAT_MS: '5000' });
    let failHeartbeat = false;
    const renewalStarts: number[] = [];
    const renewalBudgets: number[] = [];
    const readinessPost = vi.mocked(axios.post).getMockImplementation()!;
    const heartbeatHttp = vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
      if (!url.endsWith('/heartbeat')) return await readinessPost(url, body, config);
      renewalStarts.push(Date.now());
      renewalBudgets.push(config?.timeout ?? 0);
      if (scenario === 'never_answers' || (scenario === 'network_failure' && renewalStarts.length === 1)) {
        // Axios/HTTP is the boundary: a silent server consumes the actual
        // timeout supplied by the real ClaimClient, never a fixture deadline.
        await new Promise((_resolve, reject) => setTimeout(() => reject(
          Object.assign(new Error('HTTP response deadline'), { code: 'ECONNABORTED' }),
        ), scenario === 'network_failure' ? polling.heartbeatMs * 2 : config?.timeout));
      }
      if (failHeartbeat) throw { response: { status: 503, data: { token: 'private-response-token' } } };
      return { status: 200, data: { ok: true, leaseExpiresAt: Date.now() + polling.leaseDurationMs } };
    });
    const claimClient = createAutomationClaimClient({ token: 'private-account-token',
      createPublisherHeader: async () => 'private-publisher-proof' });
    const heartbeatRun = vi.fn(claimClient.heartbeatRun);
    const running = executeClaimedRun({ machineId, coordinateWorkflowRun: coordinate,
      ...polling,
      claimClient: { heartbeatRun, failRun: async () => { throw new Error('unexpected refusal'); } },
      claimed: { protocol: 'v3', automation: null, accountCurrentness: witness,
        run: { id: runId, automationId: null, attempt: 0, revision: 0, leaseExpiresAt: polling.leaseDurationMs,
          origin: { kind: 'direct' }, triggerId: null, workflowAcceptedSnapshotEnvelope: acceptedEnvelope } },
    });
    try {
      // The actual coordinator reaches the machine input boundary before time advances.
      // A Run that settles first reports its own outcome instead of a hang.
      await Promise.race([nativeReached, running]);
      expect(nativeEntered).toBe(true);
      if (scenario !== 'healthy') {
        await vi.advanceTimersByTimeAsync(polling.leaseDurationMs);
        const observations = leaseLog.mock.calls.filter(([message]) => message === '[DAEMON AUTOMATION] Claim lease observation')
          .map(([, observation]) => observation);
        expect(renewalStarts[0]).toBe(5_000);
        expect(renewalBudgets[0]).toBe(polling.leaseDurationMs - renewalStarts[0]);
        if (scenario === 'never_answers') {
          expect(observations).toContainEqual(expect.objectContaining({ event: 'expired', observedAtMs: 30_000,
            leaseExpiresAtMs: 30_000 }));
          expect(renewalStarts.every(start => start < 30_000)).toBe(true);
        } else {
          expect(observations).not.toContainEqual(expect.objectContaining({ event: 'expired' }));
          expect(renewalStarts[1]).toBe(20_000);
        }
        expect(currentnessEntered).toBe(false);
        releaseNative();
        await running;
        // An expired claimant has no authority to publish a parent transition;
        // the server's ordinary reclaim owns the still-running row.
        expect(boundary.run().state).toBe(scenario === 'never_answers' ? 'running' : 'succeeded');
        return;
      }
      const elapsed = polling.leaseDurationMs * 6;
      await vi.advanceTimersByTimeAsync(elapsed);
      expect(currentnessEntered).toBe(false);
      expect(heartbeatRun).toHaveBeenCalledTimes(elapsed / polling.heartbeatMs);
      const leaseRecords = () => leaseLog.mock.calls.filter(([message]) =>
        message === '[DAEMON AUTOMATION] Claim lease observation' || message === '[DAEMON AUTOMATION] Lease renewal transport');
      expect(leaseRecords()).toEqual([]);
      failHeartbeat = true;
      await vi.advanceTimersByTimeAsync(polling.heartbeatMs);
      expect(leaseLog).toHaveBeenCalledWith('[DAEMON AUTOMATION] Claim lease observation',
        expect.objectContaining({ runId, machineId, attempt: 0, event: 'transient_failure',
          renewalTransport: expect.objectContaining({ stage: 'http', publisherProofDurationMs: 0 }) }));
      expect(leaseLog).toHaveBeenCalledWith('[DAEMON AUTOMATION] Lease renewal transport',
        expect.objectContaining({ runId, machineId, attempt: 0, event: 'failure', stage: 'http', status: 503 }));
      expect(JSON.stringify(leaseRecords())).not.toMatch(/private-account-token|private-publisher-proof|private-response-token/);
      failHeartbeat = false;
      await vi.advanceTimersByTimeAsync(polling.heartbeatMs / 2);
      releaseNative();
      await running;
      expect(boundary.run().state).toBe('succeeded');
      expect(enqueue).toHaveBeenCalledOnce();
      expect(leaseLog).toHaveBeenCalledWith('[DAEMON AUTOMATION] Claim lease observation',
        expect.objectContaining({ event: 'stopped', runId, machineId, attempt: 0 }));
    } finally {
      releaseNative();
      await running;
      leaseLog.mockRestore();
      heartbeatHttp.mockRestore();
      vi.useRealTimers();
    }
  });

  it.each(['none', 'lost_ack', 'denied', 'round_denied_active', 'cancelled_publication_pending', 'cancelled_publication_miswired', 'cancelled_root_publication_pending', 'cancelled_publication_race', 'review', 'review_stable_home', 'round_native_no_outcome', 'round_already_returned', 'round_concurrent', 'round_reclaimed_published'] as const)('materializes authorized Discussion history and repairs lost publication acknowledgements (publication=%s)', async scenario => {
    const publication = scenario !== 'none';
    let publicationAuthorityReads = 0;
    const cancelledPublication = scenario === 'cancelled_publication_pending' || scenario === 'cancelled_publication_miswired'
      || scenario === 'cancelled_root_publication_pending' || scenario === 'cancelled_publication_race';
    const hasReview = scenario === 'review' || scenario === 'review_stable_home';
    const deniedActive = scenario === 'round_denied_active';
    const concurrentRound = scenario === 'round_concurrent' || deniedActive;
    const reclaimedPublished = scenario === 'round_reclaimed_published';
    const expiredClaim = new AbortController();
    const projectsRound = scenario === 'round_native_no_outcome' || scenario === 'round_already_returned' || concurrentRound || reclaimedPublished;
    const participants = (concurrentRound ? ['session-1', 'session-2'] : ['session-1'])
      .map(sessionId => ({ kind: 'session' as const, session: { serverId: 'server-1', sessionId } }));
    const discussion = { serverId: scenario === 'review_stable_home' ? 'srv_workflow_home' : 'server-1', discussionId: 'discussion-1' };
    const agentTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.test', localId: 'test' } };
    const credentials = { token: 'e30.eyJzdWIiOiJhY2NvdW50LTEifQ.signature', encryption: null } as const;
    const step: WorkflowDefinitionV1['blocks'][number] = { ...onlyStep, input: [{ kind: 'discussion_context', scope: 'addressing_message' },
      { kind: 'discussion_context', scope: 'so_far' }] };
    const definition: WorkflowDefinitionV1 = { version: 1, inputs: projectsRound ? [{ name: 'participants', valueType: 'json',
      multiple: true, inputType: { hostType: 'agentParticipant' }, required: true }] : [], defaults: {
      agentTarget,
      conversation: { kind: 'existing_session', sessionId: 'session-1', machineId },
    }, blocks: projectsRound ? [{ kind: 'loop', id: 'opinions', repetition: { kind: 'items',
      items: { kind: 'input', name: 'participants', path: [] }, execution: 'parallel', failurePolicy: 'collect_outcomes' },
      body: [{ ...step, execution: { participant: { kind: 'item', field: 'value' } } }] },
      { kind: 'action', id: 'outcomes', actionId: 'workflow.discussion.round.project',
        input: { collections: { kind: 'literal', value: ['opinions'] } } }]
      : [step, ...(hasReview ? [{ ...onlyStep, id: 'review',
        discussionReplyTo: { blockId: 'work', scope: { kind: 'current' as const } },
        input: [{ kind: 'result' as const, producer: { blockId: 'work', scope: { kind: 'current' as const } }, path: [] }] }] : [])] };
    const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition,
      context: { source: { kind: 'inline' }, inputs: projectsRound ? { participants } : {}, machineId, executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } },
        origin: { kind: 'direct', discussion: { discussion, messageId: 'question', throughSeq: 2 } },
        ...(publication ? { resultDelivery: { kind: 'originating_discussion' as const, discussion, messageId: 'question', throughSeq: 2 } } : {}),
        authorization: { principal: { kind: 'host' } } }, admission: { kind: 'user' },
      effects: { resolveTargetAvailability: async () => true,
        resolveSessionTarget: async value => {
          const participant = participants.find(candidate => JSON.stringify(candidate.session) === JSON.stringify(value));
          return participant ? { address: participant.session, machineId }
            : projectsRound ? null : { address: participants[0]!.session, machineId };
        },
        readActionContract: async actionId => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(actionId)))),
      } });
    if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: accepted.snapshot,
    }));
    const boundary = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
    const reads: { throughSeq?: number; beforeSeq?: number }[] = [];
    const transportRequests: string[] = [];
    const features = FeaturesResponseSchema.parse({ features: { sessions: { enabled: true,
      conversations: { enabled: true } }, sharing: { enabled: true, session: { enabled: true } } },
      capabilities: { serverIdentity: { serverIdentityId: 'srv_workflow_home' } } });
    vi.stubGlobal('fetch', async () => Response.json(features));
    const settings = accountSettingsParse({});
    setActiveAccountSettingsSnapshot({ settings, source: 'network', rawSettings: {}, settingsVersion: 1,
      loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) });
    const wireMessage = (seq: number) => ({ id: seq === 2 ? 'question' : seq === 4 ? 'published-answer' : `message-${seq}`,
      discussionId: discussion.discussionId, localId: `local-${seq}`, seq, authorAccountId: accountId,
      accountActor: { v: 1, accountId, profile: null }, producerV1: seq === 4 ? { v: 1, kind: 'agent', sessionId: 'session-1', runId,
        replyReturn: { serverId: discussion.serverId, requestLocalId: [...admittedInputs.keys()][0], acceptedTurnId: 'accepted-turn',
          workflow: { runId, invocationRecordId: [...admittedInputs.values()][0]!.workflow.invocationRecordId, invocationAttempt: '0' }, outcome: 'answer' } } : null, createdAt: seq,
      content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: seq === 3 ? 'peer sentinel' : `message ${seq}` }] } },
      mentionedAccountIds: [] });
    vi.spyOn(axios, 'request').mockImplementation(async request => {
      const url = new URL(String(request.url));
      transportRequests.push(`request ${url.pathname}`);
      if (url.pathname === '/v1/features') return { status: 200, data: features };
      if (url.pathname === '/v1/discussions/discussion-1/participants') return { status: 200, data: {
        discussionId: discussion.discussionId, ownerAccountId: accountId, access: 'owner', grants: [],
        participants: [{ participant: { kind: 'session', sessionId: 'session-1' }, answerPolicy: 'when_addressed', createdAt: 1 }],
      } };
      if (url.pathname === '/v1/discussions/discussion-1') return { status: 200, data: { discussion: {
        id: discussion.discussionId, ownerAccountId: accountId, encryptionMode: 'plain', anchor: null,
        access: 'owner', keyReadiness: true, dataEncryptionKey: null, creationLocalId: 'creation',
        titleContent: { t: 'plain', v: { v: 1, title: 'Discussion' } }, messageSeq: 3,
        lastReadSeq: 0, unreadCount: 3, unreadMentionCount: 0, recentAuthorAccountIds: [accountId],
        latestMessage: { id: 'message-3', localId: 'local-3', seq: 3, authorAccountId: accountId,
          accountActor: { v: 1, accountId, profile: null }, producerV1: null, createdAt: 3 },
        archivedAt: null, capabilities: { postMessages: true, rename: true,
          archive: true, restore: false, askAgent: true, sendToSession: true, manageAccess: true, leave: false },
      } } };
      if (url.pathname.endsWith('/messages')) {
        const throughSeq = Number(url.searchParams.get('throughSeq') ?? (publishedInputs.size ? 4 : 3));
        const beforeSeq = url.searchParams.has('beforeSeq') ? Number(url.searchParams.get('beforeSeq')) : undefined;
        reads.push({ throughSeq, ...(beforeSeq === undefined ? {} : { beforeSeq }) });
        const seq = Math.min(throughSeq, (beforeSeq ?? throughSeq + 1) - 1);
        return { status: 200, data: { messages: [wireMessage(seq)], messageSeq: throughSeq, hasMoreOlder: seq > 1 } };
      }
      throw new Error(`Unexpected Discussion request: ${url.pathname}`);
    });
    const inputs: string[] = [];
    let workflow: SessionInputWorkflowV2 | undefined;
    let inputLocalId = '';
    const committedPosts = new Map<string, string>();
    const publishedInputs = new Map<string, string>();
    const publicationStates = new Map<string, SessionMessageReplyPublicationV1>();
    const admittedInputs = new Map<string, { workflow: SessionInputWorkflowV2;
      discussion: NonNullable<Parameters<NonNullable<WorkflowProductionExecutionDeps['sessionInput']>['enqueue']>[0]['discussionAddressing']> }>();
    const parents: string[] = [];
    const pendingC2 = new Set(concurrentRound ? ['session-2'] : scenario === 'round_native_no_outcome' || reclaimedPublished ? ['session-1'] : []);
    const materializedInputs = new Set<string>();
    const settleOriginalReply = (sessionId: string, localId: string) => {
      if (!pendingC2.delete(sessionId)) return;
      if (reclaimedPublished) {
        // C3 committed the answer while attempt 1 was observing native
        // completion; its lease expires before any terminal Workflow fact.
        publishedInputs.set(localId, 'published-answer');
        committedPosts.set(deriveSessionMessageReplyReturnLocalIdV1({ sessionId, localId, acceptedTurnId: 'accepted-turn' }), 'published-answer');
        expiredClaim.abort(new Error('automation_claim_lease_expired'));
      }
      for (const socket of observationConnections.get(sessionId) ?? []) {
        socket.trigger('ephemeral', { type: 'session-message-reply-pending-v1', v: 1, sessionId, requestLocalId: localId });
      }
    };
    const observedNative = new Set<string>();
    const observationConnections = new Map<string, ReturnType<typeof createApiSessionSocketStub>[]>();
    observationSockets.connect.mockImplementation(({ sessionId }: { sessionId: string }) => {
      const socket = createApiSessionSocketStub({ connected: true });
      observationConnections.set(sessionId, [...(observationConnections.get(sessionId) ?? []), socket]);
      return { socket, transport: createSocketTransportAdapter(socket) };
    });
    const publicationDiagnostics: unknown[] = [];
    vi.spyOn(logger, 'warnLocalFile').mockImplementation((...args) => { publicationDiagnostics.push(args); });
    let denied = false;
    let releaseDeniedSibling = () => {};
    const denialObserved = new Promise<void>(resolve => { releaseDeniedSibling = resolve; });
    let releaseLateOpinion = () => {};
    const firstOpinionPublished = new Promise<void>(resolve => { releaseLateOpinion = resolve; });
    const previousGet = vi.mocked(axios.get).getMockImplementation()!;
    vi.mocked(axios.get).mockImplementation(async (url, config) => {
      transportRequests.push(`get ${url}`);
      if (url.includes('/by-local-id/') && new URL(url, 'http://home.test').pathname.endsWith('/reply')) {
        const localId = decodeURIComponent(/\/by-local-id\/([^/]+)\/reply$/.exec(new URL(url).pathname)![1]!);
        const admitted = admittedInputs.get(localId)!;
        // An input's materialization and its original-reply C2 settlement are separate
        // committed facts. Settle it, with its canonical custody wake, while the observer waits for the reply.
        if (materializedInputs.has(localId) && pendingC2.has(admitted.discussion.participantSessionId)) {
          setImmediate(() => settleOriginalReply(admitted.discussion.participantSessionId, localId));
        }
        const publicationId = publishedInputs.get(localId) ?? (scenario === 'round_already_returned'
          && observedNative.has(admitted.discussion.participantSessionId) ? 'published-answer' : undefined);
        return { status: 200, data: { v: 1, status: 'available', progress: {
        v: 1, mode: 'wait', workflow: admitted.workflow, acceptedTurnId: 'accepted-turn', disposition: publicationId ? 'returned' : 'observing',
        discussion: admitted.discussion,
        ...(publicationStates.has(localId) ? { returnPublication: publicationStates.get(localId) } : {}),
        ...(!pendingC2.has(admitted.discussion.participantSessionId) ? { outcome: publicationId
          ? { kind: 'answer', publicationRef: { kind: 'discussion', discussion, messageId: publicationId } }
          : { kind: 'answer', result: { sessionId: admitted.discussion.participantSessionId, messageId: 'exact-result' } } } : {}),
      } } };
      }
      if (projectsRound && (url.includes('/messages?') || url.includes('/messages/by-local-id/') || url.endsWith('/turns'))) {
        const sessionId = /\/v[12]\/sessions\/([^/?]+)/.exec(url)?.[1];
        const admitted = [...admittedInputs.entries()].find(([, value]) => value.discussion.participantSessionId === sessionId);
        if (!sessionId || !admitted) throw new Error('Unbound native observation');
        const [localId, source] = admitted;
        const input = { id: `input-${sessionId}`, localId, seq: 1, createdAt: 1, updatedAt: 1,
          content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Work' }, meta: {
            happierInputAuthorityV1: SessionInputAuthorityV2Schema.parse({ v: 2, producer: 'workflow', caller: { kind: 'host' },
              permission: { admittedPermissionCeiling: 'default', requestedPermissionCeiling: 'default' }, workflow: source.workflow }),
          } } } };
        if (url.endsWith('/turns')) return { status: 200, data: { v: 1, sessionId, updatedAt: 2, turns: [{
          turnId: 'accepted-turn', status: 'completed', startedAt: 1, updatedAt: 2, initiator: 'workflow', workDepth: 1,
          workflowInvocation: { runId, invocationRecordId: source.workflow.invocationRecordId },
          transcriptAnchors: { startUserMessageSeq: 1, userMessageSeqs: [1], finalAssistantMessageSeq: 2 },
        }] } };
        if (url.includes('/by-local-id/')) {
          materializedInputs.add(localId);
          return { status: 200, data: { message: input } };
        }
        const answer = { id: 'exact-result', seq: 2, createdAt: 2, updatedAt: 2, content: { t: 'plain',
          v: buildAcpAgentMessageEnvelope({ provider: 'external-agent', body: { type: 'message', message: 'answer' },
            meta: { runtimeTurnId: 'accepted-turn', runtimeEventKind: 'transcript-message-committed' } }) } };
        const exactMessageId = new URL(url).searchParams.get('messageId');
        return { status: 200, data: { hasMore: false,
          messages: [input, answer].filter(row => exactMessageId === null || row.id === exactMessageId) } };
      }
      return previousGet(url, config);
    });
    const previousPost = vi.mocked(axios.post).getMockImplementation()!;
    vi.mocked(axios.post).mockImplementation(async (url, body, config) => {
      if (!url.includes('/by-local-id/') || !new URL(url, 'http://home.test').pathname.endsWith('/reply')) return previousPost(url, body, config);
      const mutation = SessionMessageReplyAccountMutationV1Schema.parse(body);
      if (mutation.kind !== 'discussion_publication') throw new Error('Unexpected original return mutation');
      const localId = decodeURIComponent(/\/by-local-id\/([^/]+)\/reply$/.exec(url)![1]!);
      const original = SessionMessageReplyReadResultV1Schema.parse((await axios.get(url)).data);
      if (original.status !== 'available') throw new Error('Missing original return');
      if (original.progress.disposition === 'returned') return { status: 200, data: { v: 1, ok: true, progress: original.progress } };
      publicationStates.set(localId, mutation.publication);
      return { status: 200, data: { v: 1, ok: true, progress: { ...original.progress,
        returnPublication: mutation.publication,
        disposition: mutation.publication.kind === 'failed' && !mutation.publication.failure.retryable ? 'released' : 'return_pending' } } };
    });
    const publishNativeReturn = async (request: import('@happier-dev/protocol/discussions/api').DiscussionAgentPostPublicationV1) => {
      const replyReturn = request.replyReturn;
      if (!replyReturn?.workflow) throw new Error('Expected an accepted Workflow return');
      const publicationInputId = concurrentRound ? replyReturn.requestLocalId : inputLocalId;
      const publicationWorkflow = admittedInputs.get(publicationInputId)!.workflow;
      const publicationSessionId = concurrentRound ? request.sessionId : 'session-1';
      const isReview = hasReview && publicationWorkflow.invocationRecordId !== [...admittedInputs.values()][0]!.workflow.invocationRecordId;
      const expectedParent = isReview ? 'published-answer' : 'question';
      const expectedLocalId = deriveSessionMessageReplyReturnLocalIdV1({ sessionId: publicationSessionId, localId: publicationInputId,
        acceptedTurnId: 'accepted-turn' });
      expect(request).toMatchObject({ sessionId: publicationSessionId, discussionId: discussion.discussionId,
        replyReturn: { requestLocalId: publicationInputId, acceptedTurnId: 'accepted-turn', workflow: {
          runId, invocationRecordId: publicationWorkflow.invocationRecordId, invocationAttempt: '0',
        } }, request: { localId: expectedLocalId, replyTarget: { kind: 'message', messageId: expectedParent },
          content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: isReview ? 'reviewed' : 'answer' }] } } } });
      if ((scenario === 'denied' || deniedActive) && !denied) {
        denied = true;
        releaseDeniedSibling();
        return { v: 1, ok: false, error: 'discussion_post_denied' };
      }
      // This is the installed Machine network boundary: the real append owner commits
      // one reply and C2 publicationRef, then its acknowledgement is lost.
      const publicationId = concurrentRound ? `published-${publicationSessionId}` : isReview ? 'published-review' : 'published-answer';
      committedPosts.set(expectedLocalId, publicationId);
      publishedInputs.set(publicationInputId, publicationId);
      parents.push(expectedParent);
      if (scenario === 'round_concurrent' && publicationSessionId === 'session-1') releaseLateOpinion();
      const publicationSeq = concurrentRound ? parents.length + 3 : 4;
      if (scenario === 'denied' || hasReview || projectsRound) return { v: 1, ok: true, value: {
        message: { ...wireMessage(publicationSeq), id: publicationId, localId: expectedLocalId, content: request.request.content,
          producerV1: { v: 1, kind: 'agent', sessionId: publicationSessionId, runId,
            replyReturn: { ...request.replyReturn, outcome: 'answer' } } }, messageSeq: publicationSeq,
      } };
      throw new Error('committed_reply_ack_lost');
    };
    const runOwner = createWorkflowAccountRunActionOwner({ resolveAccountId: async () => accountId,
      storage: boundary, definitions: { get: async () => { throw new Error('No mutable definition read'); } },
      resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      normalizeAbsolutePath: path => path, randomBytes: () => { throw new Error('Plain keys are absent'); },
    });
    let observing = 0;
    let releaseObservations = () => {};
    const bothObserving = new Promise<void>(resolve => { releaseObservations = resolve; });
    let cancellationRaced = false;
    const coordinate = createProductionWorkflowRunCoordinator({ token: credentials.token, accountId, machineId,
      storage: { ...boundary, execute: async (operation, options) => {
        if (deniedActive && operation.operation === 'transition' && operation.custodyState === 'settled') {
          // Match workflowRunService's real unsettled-index guard. An accepted
          // sibling whose observation failed still owns native input custody.
          const unsettled = new Set<string>(WORKFLOW_UNSETTLED_INVOCATION_LIFECYCLES_V1);
          // This opaque storage boundary receives the public transition packet.
          const transitions = (operation.invocationTransitions ?? []) as ReadonlyArray<Readonly<{ id: string; lifecycle: string }>>;
          const closing = new Set(transitions.filter(row => isTerminalWorkflowInvocationLifecycleV1(row.lifecycle)).map(row => row.id));
          if (boundary.rows().some(row => unsettled.has(row.index.lifecycle) && !closing.has(row.index.id))) {
            throw Object.assign(new Error('currentness_conflict'), { response: { status: 409, data: { error: 'currentness_conflict' } } });
          }
        }
        if (scenario === 'cancelled_publication_race' && !cancellationRaced
          && operation.operation === 'invocations.fact' && operation.lifecycle === 'needs_attention') {
          cancellationRaced = true;
          boundary.requestControl('cancel_requested');
        }
        return await boundary.execute(operation, options);
      } },
      execution: { ...productionExecution({ enqueue: async request => {
        if (scenario === 'round_concurrent' && request.sessionId === 'session-2') await firstOpinionPublished;
        inputs.push(request.text);
        workflow = request.workflow;
        inputLocalId = deriveWorkflowSessionInputLocalIdV2(request.workflow);
        admittedInputs.set(inputLocalId, { workflow: request.workflow, discussion: request.discussionAddressing! });
        return { status: 'accepted', localId: inputLocalId };
      }, observe: async ({ sessionId, localId, signal }) => {
        if (deniedActive) {
          if (++observing === participants.length) releaseObservations();
          await bothObserving;
        }
        if (deniedActive && sessionId === 'session-2') {
          await denialObserved;
          // Let the refused publication finish its already-resolved HTTP
          // settlement before the independent native observation responds.
          await new Promise(resolve => setImmediate(resolve));
          return { ok: false, code: 'session_not_found' };
        }
        if (projectsRound) {
          const observed = await observeWorkflowSessionInputResult({ credentials, sessionId, localId, ...(signal ? { signal } : {}) });
          observedNative.add(sessionId);
          return observed;
        }
        if (cancelledPublication && scenario !== 'cancelled_publication_race') {
          boundary.requestControl('cancel_requested');
          if (scenario === 'cancelled_root_publication_pending') {
            const root = boundary.rows().find(row => row.index.parentRecordId === null)!;
            await boundary.execute({ operation: 'invocations.fact', runId, parentAttempt: 0,
              invocationId: root.index.id, invocationAttempt: root.index.attempt,
              expectedLifecycle: root.index.lifecycle, expectedContentRevision: root.index.contentRevision,
              lifecycle: 'cancelled', contentEnvelope: root.contentEnvelope });
          }
        }
        return { ok: true, sessionId, localId,
          result: { kind: 'final_text', text: hasReview && admittedInputs.size > 1 ? 'reviewed' : 'answer' },
          ...(projectsRound && !(concurrentRound && sessionId === 'session-1') ? {}
            : { replyOutcome: { kind: 'answer' as const, result: { sessionId, messageId: 'exact-result' } } }) };
      } }), credentials,
        ...(concurrentRound ? { resolveExistingSessionConversation: async ({ sessionId }) => ({ sessionId, machineId, directory: '/repo' }) } : {}),
        // Round projection reaches only the Run-scoped Workflow Actions this owner serves.
        ...(projectsRound ? { action: { executor: createActionExecutor({ workflowAction: args =>
          runOwner.execute(args as Parameters<typeof runOwner.execute>[0]) } as ActionExecutorDeps),
          buildContext: async execution => buildWorkflowActionContext(execution),
          observeRun: async () => { throw new Error('Round projection does not launch a Run'); } },
        } : {}),
        ...(scenario === 'cancelled_publication_miswired' ? {} : { postWorkflowMessage: async (publication: Parameters<NonNullable<WorkflowProductionExecutionDeps['postWorkflowMessage']>>[0]) => cancelledPublication
          ? DiscussionAgentPostResponseV1Schema.parse({ v: 1, ok: false, error: 'discussions_unavailable' })
          : 'producer' in publication
          ? DiscussionAgentPostResponseV1Schema.parse({ v: 1, ok: true,
            value: { message: { ...wireMessage(5), content: publication.request.content, producerV1: publication.producer }, messageSeq: 5 } })
          : DiscussionAgentPostResponseV1Schema.parse(await publishNativeReturn(publication)) }),
        ...(scenario === 'review_stable_home' ? { serverIdentityId: 'srv_workflow_home' } : {}) },
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation' }),
      resolveAccountEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      // Delivering to the frozen origin Discussion is admitted work: no principal re-read.
      isAcceptedAuthorizationCurrent: async () => { publicationAuthorityReads++; return true; },
      workspaceScm: { realizeWorktree: async () => { throw new Error('unexpected worktree'); },
        inspectLocation: async () => null, verifyRecordedWorkspace: async () => 'available' },
      onCommittedTransition: async () => {},
    });
    const claim = { runId, attempt: 0, expectedRevision: 0,
      accountCurrentness: { mode: 'plain' as const, version: 1, contentKeyFingerprint: null }, acceptedEnvelope };
    if (cancelledPublication) {
      await expect(coordinate(claim)).resolves.toMatchObject({ state: 'cancelled' });
      expect(boundary.run()).toMatchObject({ state: 'cancelled', workflowCustodyState: 'pending' });
      expect(boundary.rows().find(row => row.index.parentRecordId === null)?.index.lifecycle).toBe('cancelled');
      expect(boundary.rows().filter(row => row.index.parentRecordId !== null).map(row => row.index.lifecycle)).toEqual(['completed']);
      expect(inputs).toHaveLength(1);
      expect(committedPosts.size).toBe(0);
      if (scenario === 'cancelled_root_publication_pending') {
        const root = boundary.rows().find(row => row.index.parentRecordId === null)!;
        const terminalContent = root.contentEnvelope;
        const beforeReclaim = boundary.calls.length;
        await expect(coordinate({ ...claim, attempt: 1, expectedRevision: boundary.run().revision }))
          .resolves.toMatchObject({ state: 'cancelled' });
        expect(boundary.rowById(root.index.id)?.contentEnvelope).toBe(terminalContent);
        expect(boundary.calls.slice(beforeReclaim).filter(operation => operation.operation === 'invocations.fact'
          && operation.invocationId === root.index.id)).toEqual([]);
        expect(boundary.run()).toMatchObject({ state: 'cancelled', workflowCustodyState: 'pending' });
        expect(inputs).toHaveLength(1);
      }
      return;
    } else if (deniedActive) {
      expect(await coordinate(claim)).toMatchObject({ state: 'failed', reason: 'discussion_post_denied' });
      expect(denied).toBe(true);
      expect(boundary.run()).toMatchObject({ state: 'failed', workflowCustodyState: 'pending' });
      expect(boundary.rows().find(row => row.index.parentRecordId === null)?.index.lifecycle).toBe('failed');
      expect(boundary.rows().filter(row => row.index.lifecycle === 'completed')).toHaveLength(1);
      const sibling = [...admittedInputs.values()].find(value => value.discussion.participantSessionId === 'session-2');
      if (!sibling) throw new Error('Missing accepted sibling input');
      const active = boundary.rowById(sibling.workflow.invocationRecordId);
      expect(active).toBeDefined();
      if (!active) throw new Error('Missing retained accepted sibling');
      expect(active.index.lifecycle).toBe('needs_attention');
      expect(openWorkflowProgressStoredEnvelopeV1({ mode: 'plain', binding: { v: 1, purpose: 'invocation_progress',
        accountId, runId, recordId: active.index.id, sequence: active.index.sequence, parentRecordId: active.index.parentRecordId,
        memberOrdinal: active.index.memberOrdinal, attempt: active.index.attempt },
        envelope: parseWorkflowStoredContentEnvelopeV1(active.contentEnvelope) })).toMatchObject({ kind: 'available',
        content: { execution: { kind: 'session', sessionId: 'session-2', localInputId: expect.any(String) } } });
      expect(inputs).toHaveLength(2);
      expect(committedPosts.size).toBe(0);
      return;
    } else if (scenario === 'denied') {
      expect(await coordinate(claim)).toMatchObject({ state: 'failed', reason: 'discussion_post_denied' });
      expect(boundary.run()).toMatchObject({ state: 'failed', workflowCustodyState: 'settled' });
      expect(boundary.rows().some(row => row.index.lifecycle === 'completed')).toBe(true);
      expect(boundary.rows().find(row => row.index.parentRecordId === null)?.index.lifecycle).toBe('failed');
      expect(publicationStates.get(inputLocalId)).toMatchObject({ kind: 'failed',
        failure: { code: 'discussion_post_denied', retryable: false } });
      expect(committedPosts.size).toBe(0);
    } else if (projectsRound) {
      if (reclaimedPublished) {
        await expect(coordinate({ ...claim, attempt: 1, signal: expiredClaim.signal })).rejects.toThrow('runtime_interrupted');
        const leaf = boundary.rows().find(row => row.index.parentRecordId !== null && row.index.lifecycle === 'running');
        expect(leaf).toBeDefined();
        expect(committedPosts.size).toBe(1);
        expect(boundary.rows().filter(row => row.index.lifecycle === 'completed')).toEqual([]);
      }
      const result = await coordinate({ ...claim, ...(reclaimedPublished ? { attempt: 2, expectedRevision: boundary.run().revision } : {}) });
      const opened = await runOwner.execute({ actionId: 'workflow.run.invocations.list',
        input: { runId, includeContent: true }, context: { surface: 'cli' } });
      const details = WorkflowActionOutputSchemasV1['workflow.run.invocations.list'].parse(opened).invocationDetails;
      const answers = details?.filter(row => row.progress.invocationPath.blockId === 'work') ?? [];
      const answer = answers[0];
      expect(answers).toHaveLength(participants.length);
      for (const participant of participants) {
        expect(answers.find(row => row.progress.execution?.kind === 'session'
          && row.progress.execution.sessionId === participant.session.sessionId)?.progress.replyOutcome)
          .toMatchObject({ kind: 'answer' });
      }
      const reply = reclaimedPublished ? { kind: 'answer' as const,
        publicationRef: { kind: 'discussion' as const, discussion, messageId: 'published-answer' } }
        : { kind: 'answer' as const, result: { sessionId: 'session-1', messageId: 'exact-result' } };
      expect(answer?.progress.replyOutcome).toEqual(reply);
      expect(answer?.index.lifecycle).toBe('completed');
      expect(answer?.progress.result).toBe('answer');
      expect(result).toMatchObject({ state: 'succeeded' });
      const projection = WorkflowDiscussionRoundProjectResultV1Schema.parse(details?.find(row => row.progress.invocationPath.blockId === 'outcomes')?.progress.result);
      expect(projection).toMatchObject({ allPassed: false, nextParticipants: expect.arrayContaining(participants),
        outcomeReferences: expect.arrayContaining(participants.map(participant => ({ runId,
          invocationRecordId: answers.find(row => row.progress.execution?.kind === 'session'
            && row.progress.execution.sessionId === participant.session.sessionId)!.index.id,
          participant, kind: 'answer', executionSessionId: participant.session.sessionId, result: 'answer',
          reply: reclaimedPublished ? reply : { kind: 'answer', result: { sessionId: participant.session.sessionId, messageId: 'exact-result' } },
        }))) });
      expect(projection.nextParticipants).toHaveLength(participants.length);
      expect(projection.outcomeReferences).toHaveLength(participants.length);
      expect(parents).toEqual(scenario === 'round_already_returned' || reclaimedPublished ? [] : participants.map(() => 'question'));
    } else if (hasReview) {
      expect(await coordinate(claim)).toMatchObject({ state: 'succeeded' });
      expect(parents).toEqual(['question', 'published-answer']);
      expect(committedPosts.size).toBe(2);
      const openedRows = boundary.rows().map(row => openWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
        binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: row.index.id,
          sequence: row.index.sequence, parentRecordId: row.index.parentRecordId,
          memberOrdinal: row.index.memberOrdinal, attempt: row.index.attempt },
        envelope: parseWorkflowStoredContentEnvelopeV1(row.contentEnvelope) }));
      const review = openedRows.find(row => row.kind === 'available' && row.content.invocationPath.blockId === 'review');
      expect(review).toMatchObject({ kind: 'available', content: { discussionReplyTo: {
        discussion, messageId: 'published-answer', throughSeq: 4,
      } } });
      if (review?.kind !== 'available') throw new Error('review_progress_unavailable');
      expect(review.content.input).not.toHaveProperty('discussionReplyTo');
    } else if (publication) {
      expect(await coordinate(claim)).toMatchObject({ state: 'succeeded' });
      expect(boundary.run()).toMatchObject({ state: 'succeeded', workflowCustodyState: 'settled' });
      expect(boundary.rows().some(row => row.index.lifecycle === 'completed')).toBe(true);
      expect(committedPosts.size, JSON.stringify({ publicationDiagnostics, transportRequests })).toBe(1);
    } else expect(await coordinate(claim)).toMatchObject({ state: 'succeeded' });
    expect(inputs).toHaveLength(hasReview ? 2 : participants.length);
    const values = readPromptContext(inputs[0]!);
    const fixed = values.filter(value => value.reference.kind === 'discussion_context' && value.reference.scope === 'addressing_message');
    const current = values.filter(value => value.reference.kind === 'discussion_context' && value.reference.scope === 'so_far');
    expect(fixed.map(value => isWorkflowJsonObject(value.value) ? value.value.id : undefined)).toEqual(['message-1', 'question']);
    expect(fixed.every(value => value.source && isWorkflowJsonObject(value.source) && value.source.throughSeq === 2)).toBe(true);
    expect(JSON.stringify(fixed)).not.toContain('peer sentinel');
    expect(current.map(value => isWorkflowJsonObject(value.value) ? value.value.id : undefined)).toEqual(['message-1', 'question', 'message-3']);
    const previousReads = reads.length;
    if (scenario === 'round_concurrent') {
      for (const prompt of inputs) {
        const addressed = readPromptContext(prompt).filter(value => value.reference.kind === 'discussion_context'
          && value.reference.scope === 'addressing_message');
        expect(addressed.map(value => isWorkflowJsonObject(value.value) ? value.value.id : undefined))
          .toEqual(['message-1', 'question']);
      }
      expect([...committedPosts.values()]).toEqual(['published-session-1', 'published-session-2']);
    }
    if (scenario === 'denied') {
      const root = boundary.rows().find(row => row.index.parentRecordId === null)!;
      const owner = createWorkflowAccountRunActionOwner({ resolveAccountId: async () => accountId,
        storage: boundary, definitions: { get: async () => { throw new Error('No mutable definition read'); } },
        resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
        normalizeAbsolutePath: path => path, randomBytes: () => { throw new Error('Plain keys are absent'); },
        isAcceptedAuthorizationCurrent: async () => true,
      });
      await expect(owner.execute({
        actionId: 'workflow.run.invocations.retry', context: { surface: 'cli', authority: 'present_user',
          callerPermissionMode: 'yolo', actionCaller: { kind: 'host' }, actionRequestId: 'retry-publication' },
        input: { runId, expectedRevision: boundary.run().revision, invocation: { recordId: root.index.id },
          causalInvocationIds: [root.index.id], conversation: 'fresh_agent',
          input: { kind: 'original' } },
      })).rejects.toMatchObject({ code: 'ineligible_state' });
      expect(boundary.rows().find(row => row.index.id === workflow!.invocationRecordId)?.index).toMatchObject({
        attempt: '0', lifecycle: 'completed',
      });
      expect(inputs).toHaveLength(1);
      expect(reads).toHaveLength(previousReads);
      return;
    }
    expect(await coordinate({ ...claim, expectedRevision: boundary.run().revision })).toMatchObject({ state: 'succeeded' });
    expect(inputs).toHaveLength(hasReview ? 2 : participants.length);
    expect(reads).toHaveLength(previousReads);
    if (scenario === 'round_concurrent') {
      expect([...committedPosts.values()]).toEqual(['published-session-1', 'published-session-2']);
    }
    expect(publicationAuthorityReads).toBe(0);
  });
  it.each([
    { status: 500, committed: false, recordingAvailable: true, settlement: false },
    { status: 500, committed: true, recordingAvailable: true, settlement: false },
    { status: 503, committed: false, recordingAvailable: true, settlement: false },
    { status: 503, committed: false, recordingAvailable: true, settlement: false, debate: true },
    { status: 503, committed: false, recordingAvailable: true, settlement: false, cancelAtAttention: true },
    { status: 500, committed: false, recordingAvailable: false, settlement: false },
    { status: 500, committed: true, recordingAvailable: true, settlement: true },
  ])('retains a readable recoverable storage cause after HTTP $status (committed=$committed, recording=$recordingAvailable, settlement=$settlement, cancel=$cancelAtAttention, debate=$debate)', async ({ status, committed, recordingAvailable, settlement, cancelAtAttention = false, debate = false }) => {
    const definition: WorkflowDefinitionV1 = debate ? resolveBuiltinWorkflowDefinitionV1('debate')!.definition : { version: 1, inputs: [], defaults: {
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.external-test', localId: 'external' } },
      conversation: { kind: 'existing_session', sessionId: 'session-1', machineId },
    }, blocks: [onlyStep, { kind: 'parallel', id: 'together', failurePolicy: 'fail_stop', branches: [
      { id: 'first', blocks: [{ ...onlyStep, id: 'alpha' }] },
      { id: 'second', blocks: [{ ...onlyStep, id: 'beta' }] },
    ] }] };
    const inputsForAdmission = debate ? bindAutomationWorkflowInputs({ definition, evidence: { question: 'Prefer tea or coffee?', rounds: 1,
      participants: [{ kind: 'model', launch: { executionTarget: { serverId: 'server-1', machineId },
        directory: { kind: 'path', path: '/repo' }, agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
        modelSelection: { v: 1, updatedAt: 0, ref: { agentTargetKey: buildBackendTargetKeyV2({ kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } }), providerConnectionId: null, modelId: 'gpt-6-luna' } },
        configuration: { mode: { value: null, updatedAtMs: 0 }, model: { value: null, updatedAtMs: 0 },
          permissionIntent: { value: null, updatedAtMs: 0 }, options: { reasoning_effort: { value: 'low', updatedAtMs: 0 } } },
      } }],
    } }) : {};
    const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition,
      context: { source: { kind: 'inline' }, inputs: inputsForAdmission, machineId, executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } },
        origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
      admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true,
        readActionContract: async id => {
          const parsed = ActionIdSchema.safeParse(id);
          return parsed.success ? freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(parsed.data))) : null;
        },
      } });
    if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: accepted.snapshot,
    }));
    const boundary = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
    const openProgress = (row: ReturnType<typeof boundary.rows>[number]) => openWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
      envelope: parseWorkflowStoredContentEnvelopeV1(row.contentEnvelope),
      binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: row.index.id,
        sequence: row.index.sequence, parentRecordId: row.index.parentRecordId, memberOrdinal: row.index.memberOrdinal, attempt: row.index.attempt } });
    let faulted = false;
    const storageFailure = Object.assign(new Error('Request failed with status code ' + status), {
      isAxiosError: true, code: 'ERR_BAD_RESPONSE', response: { status, data: { error: status === 503 ? 'database_transaction_timeout' : 'Internal Server Error' } },
    });
    const originalPost = vi.mocked(axios.post).getMockImplementation()!;
    vi.spyOn(axios, 'post').mockImplementation(async (url, body: unknown, config) => {
      if (!url.endsWith('/v3/automations/runs/workflow-storage')) return await originalPost(url, body, config);
      if (faulted && !recordingAvailable) throw storageFailure;
      const operation = body as WorkflowRunStorageOperation;
      if (faulted && cancelAtAttention && operation.operation === 'invocations.fact' && operation.lifecycle === 'needs_attention') {
        boundary.requestControl('cancel_requested');
      }
      const candidates = operation.operation === 'invocations.admit'
        ? operation.invocations as readonly { id: string; sequence: string; parentRecordId: string; memberOrdinal: string; contentEnvelope: string }[] : [];
      const beta = candidates.some(candidate => {
        const opened = openWorkflowProgressStoredEnvelopeV1({ mode: 'plain', envelope: parseWorkflowStoredContentEnvelopeV1(candidate.contentEnvelope),
          binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: candidate.id, sequence: candidate.sequence,
            parentRecordId: candidate.parentRecordId, memberOrdinal: candidate.memberOrdinal, attempt: '0' } });
        return opened.kind === 'available' && opened.content.invocationPath.blockId === (debate ? 'context' : 'beta');
      });
      if (!faulted && (settlement ? operation.operation === 'transition' && operation.state === 'succeeded' : beta)) {
        faulted = true;
        if (committed) await boundary.execute(operation);
        throw storageFailure;
      }
      return { status: 200, data: await boundary.execute(operation) };
    });
    const storage = createWorkflowRunStorageClient({ token: 'token', machineId, serverHttpBaseUrl: 'https://home.test',
      createPublisherHeader: async () => 'signed-publisher' });
    const inputs: string[] = [];
    const coordinate = createProductionWorkflowRunCoordinator({ token: 'token', accountId, machineId, storage,
      execution: { ...productionExecution({
        enqueue: async request => {
          const localId = deriveWorkflowSessionInputLocalIdV2(request.workflow);
          inputs.push(localId);
          return { status: 'accepted', localId };
        },
        observe: async ({ sessionId, localId }) => ({ ok: true, sessionId, localId, result: { kind: 'final_text', text: 'done' } }),
      }), action: { executor: createActionExecutor({}),
        buildContext: async () => ({ surface: 'cli', authority: 'account_automation' }),
        observeRun: async () => { throw new Error('Storage must refuse admission before Action execution'); } } },
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' }),
      resolveAccountEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      isAcceptedAuthorizationCurrent: async () => true,
      workspaceScm: { realizeWorktree: async () => { throw new Error('unexpected worktree'); },
        inspectLocation: async () => null, verifyRecordedWorkspace: async () => 'available' },
    });
    const outcome = coordinate({ runId, attempt: 0, expectedRevision: 0, acceptedEnvelope,
      accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null } });
    if (cancelAtAttention) await expect(outcome).resolves.toMatchObject({ state: 'cancelled' });
    else if (settlement) await expect(outcome).resolves.toMatchObject({ state: 'succeeded' });
    else if (recordingAvailable) await expect(outcome).resolves.toMatchObject({ state: 'interrupted', reason: 'storage_unavailable' });
    else await expect(outcome).rejects.toBe(storageFailure);
    expect(faulted).toBe(true);
    expect(boundary.run()).toMatchObject({ state: cancelAtAttention ? 'cancelled' : settlement ? 'succeeded' : recordingAvailable ? 'interrupted' : 'running',
      workflowCustodyState: settlement ? 'settled' : 'pending' });
    if (cancelAtAttention) expect(boundary.rows().some(row => row.index.parentRecordId !== null
      && (row.index.lifecycle === 'cancel_requested' || row.index.lifecycle === 'outcome_uncertain'))).toBe(true);
    const root = boundary.rows().find(row => row.index.parentRecordId === null)!;
    expect(root.index.lifecycle).toBe(cancelAtAttention ? 'cancelled' : settlement ? 'completed' : recordingAvailable ? 'needs_attention' : 'running');
    const opened = openProgress(root);
    if (recordingAvailable && !settlement && !cancelAtAttention) expect(opened).toMatchObject({ kind: 'available', content: { reason: {
      code: 'storage_unavailable', message: expect.any(String),
    } } });
    else expect(opened).toMatchObject({ kind: 'available', content: expect.not.objectContaining({ reason: expect.anything() }) });
    if (recordingAvailable && !settlement && !cancelAtAttention) {
      const reader = createWorkflowAccountRunActionOwner({ resolveAccountId: async () => accountId,
        storage: boundary, definitions: { get: async () => { throw new Error('must_not_read_mutable_definition'); } },
        resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
        normalizeAbsolutePath: directory => directory.startsWith('/') ? directory : null,
        randomBytes: () => { throw new Error('plain_account_does_not_need_keys'); },
      });
      const readable = WorkflowActionOutputSchemasV1['workflow.run.invocations.get'].parse(await reader.execute({
        actionId: 'workflow.run.invocations.get', input: { runId, invocationId: root.index.id }, context: {},
      }));
      expect(readable.invocation.progress.reason).toMatchObject({ code: 'storage_unavailable', message: expect.any(String) });
      if (status === 503) {
        expect(readable.invocation.progress.reason).toMatchObject({ failureCause: {
          phase: 'workflow.storage.invocations.admit', errorCode: 'database_transaction_timeout', httpStatus: 503,
        }, message: expect.stringContaining('database_transaction_timeout') });
      }
    }
    expect(new Set(inputs).size).toBe(inputs.length);
    const completedPredecessor = boundary.rows().filter(row => {
      const progress = openProgress(row);
      return row.index.lifecycle === 'completed' && progress.kind === 'available' && progress.content.invocationPath.blockId === 'work';
    });
    expect(completedPredecessor).toHaveLength(debate ? 0 : 1);
    const betaRows = boundary.rows().filter(row => {
      const progress = openProgress(row);
      return progress.kind === 'available' && progress.content.invocationPath.blockId === 'beta';
    });
    expect(betaRows).toHaveLength(Number(committed));
  });

  it.each([{ mode: 'plain', pending: undefined }, { mode: 'e2ee', pending: undefined },
    { mode: 'plain', pending: true }, { mode: 'plain', pending: false }] as const)(
    'retains evaluated quiet provenance on the real durable root ($mode, pending=$pending)', async ({ mode, pending }) => {
    const rootId = 'condition-root';
    const runDataKey = new Uint8Array(32).fill(7);
    const encryption: WorkflowRunEncryptionV1 = { witness: { mode, version: 1,
      contentKeyFingerprint: mode === 'plain' ? null : 'a'.repeat(64) },
      runCrypto: mode === 'plain' ? { mode } : { mode, runDataKey } };
    const sealMode = mode === 'plain' ? { mode: 'plain' as const } : { mode: 'e2ee' as const, runDataKey, randomBytes: (length: number) => new Uint8Array(length).fill(3) };
    const binding = { v: 1 as const, purpose: 'invocation_progress' as const, accountId, runId, recordId: rootId,
      sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0' };
    const boundary = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope: 'accepted' });
    await boundary.execute({ operation: 'initialize', runId, expectedRevision: 0, checkpointEnvelope: 'checkpoint',
      rootInvocation: { id: rootId, contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
        ...sealMode, binding, progress: { kind: 'happier.workflow-progress.v1', blockKind: 'root',
          invocationPath: { blockId: '$root', scope: [] }, attempt: '0', logicalInvocationRecordId: rootId },
      })) } });
    const checkpoint = { kind: 'happier.workflow-checkpoint.v1' as const, rootRecordId: rootId,
      nextSequence: '1', frontier: { nextBlockOrdinal: 0, paused: false } };
    let holdControlRead = false;
    let releaseControl = () => {};
    const controlGate = new Promise<void>(resolve => { releaseControl = resolve; });
    let controlReadStarted = () => {};
    const controlStarted = new Promise<void>(resolve => { controlReadStarted = resolve; });
    let sourceCompleted = () => {};
    const sourceCommitted = new Promise<void>(resolve => { sourceCompleted = resolve; });
    // Delay only the real storage boundary. Notification evaluation, root
    // capture, the root queue and membership projection remain production code.
    const storage = { execute: async (request: Parameters<typeof boundary.execute>[0]) => {
      const response = await boundary.execute(request);
      if (holdControlRead && request.operation === 'get') {
        holdControlRead = false;
        controlReadStarted();
        await controlGate;
      }
      if (request.operation === 'invocations.fact' && request.invocationId !== rootId
        && request.lifecycle === 'completed') sourceCompleted();
      return response;
    } };
    const store = await DurableWorkflowCoordinatorStore.load({ accountId, runId, parentAttempt: 0, encryption,
      rootRecordId: rootId, revision: boundary.run().revision, checkpoint, storage });
    const rootKey = workflowInvocationKey({ runId, blockId: '$root', scope: [], attempt: 0 });
    await store.commitFact({ key: rootKey, lifecycle: 'running' });
    if (pending === false) await store.reconcilePublicationApprovalAttention(() => true);
    holdControlRead = pending !== undefined;
    const attention = pending === undefined ? undefined : store.reconcilePublicationApprovalAttention(() => pending);
    if (attention) await controlStarted;
    const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: { agentTarget: {
      kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } }, blocks: [
      { kind: 'step', id: 'report', document: { text: 'Report', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
      { kind: 'action', id: 'notice', actionId: 'notifications.notify_me',
        input: { message: { kind: 'result', producer: { blockId: 'report', scope: { kind: 'current' } }, path: [] } },
        onlyWhen: { kind: 'compare', operator: 'neq',
          left: { kind: 'result', producer: { blockId: 'report', scope: { kind: 'current' } }, path: [] },
          right: { kind: 'literal', value: '' } } },
    ] };
    const coordinator = createWorkflowCoordinator({ store, rootInvocationRecordId: rootId,
      resolveWorkspace: async () => ({ ok: true, workspace: { machineId, directory: '/repo', checkoutRootPath: '/repo' } }),
      executeStep: async () => ({ kind: 'completed', result: '' }) });
    const coordination = coordinator.run({ runId, definition, inputs: {}, executionTarget: { kind: 'session' },
      authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } });
    if (attention) {
      await sourceCommitted;
      // Let the real false-condition branch queue its provenance behind the
      // held root mutation, preserving the caller's now-stale lifecycle.
      await new Promise<void>(resolve => setImmediate(resolve));
      releaseControl();
      await attention;
    }
    expect(await coordination).toMatchObject({ state: 'succeeded' });
    if (pending !== undefined) {
      expect(boundary.rowById(rootId)?.index.lifecycle).toBe(pending ? 'needs_attention' : 'running');
      expect(store.read(rootKey)?.reason).toBe(pending ? 'approval_required' : undefined);
    }
    const source = boundary.rows().find(row => row.index.id !== rootId && row.index.lifecycle === 'completed')!;
    const opened = openWorkflowProgressStoredEnvelopeV1({ ...encryption.runCrypto, binding,
      envelope: parseWorkflowStoredContentEnvelopeV1(boundary.rowById(rootId)!.contentEnvelope) });
    expect(opened).toMatchObject({ kind: 'available', content: { resultProvenance: {
      [source.index.id]: { notificationCondition: 'suppressed' },
    } } });
    const rejoined = await DurableWorkflowCoordinatorStore.load({ accountId, runId, parentAttempt: 0, encryption,
      rootRecordId: rootId, revision: boundary.run().revision, checkpoint: store.checkpoint, storage: boundary });
    expect(rejoined.read(rootKey)?.resultProvenance).toEqual({ [source.index.id]: { notificationCondition: 'suppressed' } });
  });
  it('recovers inputless Session creation from sealed rows after losing the leaf completion write', async () => {
    const rootId = 'inputless-root';
    const encryption = { witness: { mode: 'plain' as const, version: 1, contentKeyFingerprint: null }, runCrypto: { mode: 'plain' as const } };
    const checkpoint = { kind: 'happier.workflow-checkpoint.v1' as const, rootRecordId: rootId,
      nextSequence: '1', frontier: { nextBlockOrdinal: 0, paused: false } };
    const boundary = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope: 'accepted' });
    const rootEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: rootId,
        sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0' },
      progress: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId: '$root', scope: [] },
        blockKind: 'root', attempt: '0', logicalInvocationRecordId: rootId } }));
    await boundary.execute({ operation: 'initialize', runId, expectedRevision: 0, checkpointEnvelope: 'checkpoint',
      rootInvocation: { id: rootId, contentEnvelope: rootEnvelope } });
    let lossPending = true;
    let creations = 0;
    const runProcess = async () => {
      const store = await DurableWorkflowCoordinatorStore.load({ accountId, runId, parentAttempt: 0,
        rootRecordId: rootId, revision: boundary.run().revision, encryption, checkpoint,
        storage: { execute: async operation => {
          if (lossPending && operation.operation === 'invocations.fact' && operation.invocationId !== rootId && operation.lifecycle === 'completed') {
            lossPending = false;
            throw new Error('inputless_completion_write_lost');
          }
          return boundary.execute(operation);
        } } });
      const executeStep = createProductionWorkflowSessionStepExecutor({
        credentials: { token: 'token', encryption: null }, machineId, machineAdmissionTransport: vi.fn(),
        createFreshConversation: async ({ workspace }) => { creations++; return { sessionId: 'created-session', machineId, directory: workspace.directory }; },
        resolveSharedRunConversation: async () => null, resolveProducerConversation: async () => null,
        resolveExistingSessionConversation: async () => { throw new Error('Durable creation needs no runtime input'); },
        sessionInput: { enqueue: async () => { throw new Error('Inputless creation has no input'); }, observe: async () => { throw new Error('Inputless creation has no turn'); } },
      });
      const coordinator = createWorkflowCoordinator({ store, rootInvocationRecordId: rootId, executeStep,
        resolveWorkspace: async () => ({ ok: true, workspace: { machineId, directory: '/repo', checkoutRootPath: '/repo' } }),
      });
      return coordinator.run({ runId, inputs: {}, executionTarget: { kind: 'session' },
        authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
        definition: { version: 1, inputs: [], defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } }, conversation: { kind: 'fresh' } },
          blocks: [{ ...onlyStep, inputMode: 'none', document: { text: '', references: [], attachments: [] } }] },
      });
    };
    await expect(runProcess()).rejects.toThrow('inputless_completion_write_lost');
    const leaf = boundary.rows().find(row => row.index.id !== rootId)!;
    expect(openWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: leaf.index.id,
        sequence: leaf.index.sequence, parentRecordId: leaf.index.parentRecordId, memberOrdinal: leaf.index.memberOrdinal, attempt: leaf.index.attempt },
      envelope: parseWorkflowStoredContentEnvelopeV1(leaf.contentEnvelope),
    })).toMatchObject({ kind: 'available', content: { execution: { kind: 'session_ready', sessionId: 'created-session' } } });
    await expect(runProcess()).resolves.toMatchObject({ state: 'succeeded' });
    expect(creations).toBe(1);
  });

  it.each([
    ['plain', 'machines.command.run'], ['e2ee', 'machines.command.run'],
    ['plain', 'machines.services.exec'], ['e2ee', 'machines.services.exec'],
  ] as const)('persists complete command output independently of the Automation envelope budget (%s, %s)', async (mode, actionId) => {
    const fixture = await commandOutputAdmissionFixture(mode, 'result_ack_lost', '0', actionId);
    await fixture.store.commitFact({ key: fixture.key, lifecycle: 'admitting', execution: fixture.execution });
    const raw = { exitCode: 7, stdout: `old-out:${'😀\n"'.repeat(MAX_AUTOMATION_STORED_ENVELOPE_UTF8_BYTES / 4)}:stdout-end😀`,
      stderr: `old-error:${'é\\'.repeat(MAX_AUTOMATION_STORED_ENVELOPE_UTF8_BYTES / 2)}:stderr-end😀` };
    const fact = { key: fixture.key, lifecycle: 'completed' as const, result: raw };
    const committed = await fixture.store.commitFact(fact);
    const output = WorkflowMachineCommandOutputV1Schema.parse(committed.result);
    expect(output.exitCode).toBe(7);
    expect(output).toEqual(raw);
    expect(fixture.open()).toMatchObject({ kind: 'available', content: { result: committed.result, execution: fixture.execution } });
    // A duplicate caller rejoins the exact committed fact after the lost acknowledgement.
    await expect(fixture.store.commitFact(fact)).resolves.toMatchObject({ lifecycle: 'completed', result: committed.result });
  });

  it.each([
    ['plain', 'machines.command.run'], ['e2ee', 'machines.command.run'],
    ['plain', 'machines.services.exec'], ['e2ee', 'machines.services.exec'],
  ] as const)('keeps cancelled command result and execution output coherent after the Stop CAS (%s, %s)', async (mode, actionId) => {
    const fixture = await commandOutputAdmissionFixture(mode, undefined, '0', actionId);
    await fixture.store.commitFact({ key: fixture.key, lifecycle: 'admitting', execution: fixture.execution });
    fixture.boundary.requestControl('cancel_requested');
    const swept = fixture.boundary.rowById(fixture.intent.recordId)!;
    const current = fixture.open();
    if (current.kind !== 'available') throw new Error('expected stopped command row');
    const concurrentInteraction = { message: 'concurrent row data😀'.repeat(128) };
    await fixture.boundary.execute({ operation: 'invocations.fact', runId, parentAttempt: 0,
      accountCurrentness: { mode, version: 1, contentKeyFingerprint: mode === 'plain' ? null : 'a'.repeat(64) },
      invocationId: swept.index.id, invocationAttempt: swept.index.attempt, expectedContentRevision: swept.index.contentRevision,
      expectedLifecycle: 'cancel_requested', lifecycle: 'cancel_requested',
      contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
        ...fixture.sealMode, binding: fixture.binding, progress: { ...current.content, interaction: concurrentInteraction } })) });
    const raw = { exitCode: -1, stdout: `${'😀'.repeat(MAX_AUTOMATION_STORED_ENVELOPE_UTF8_BYTES)}:stdout-end😀`, stderr: 'short stderr' };
    const committed = await fixture.store.commitFact({ key: fixture.key, lifecycle: 'cancelled', result: raw,
      execution: { ...fixture.execution, output: raw }, reason: 'command_cancelled' });
    const output = WorkflowMachineCommandOutputV1Schema.parse(committed.result);
    expect(committed).toMatchObject({ lifecycle: 'cancelled', execution: { ...fixture.execution, output: committed.result } });
    expect(output).toEqual(raw);
    expect(fixture.open()).toMatchObject({ kind: 'available', content: { result: committed.result, interaction: concurrentInteraction,
      execution: { ...fixture.execution, output: committed.result } } });
  });

  it.each(['finite', 'outcome_unknown'] as const)('settles only finite service command output after the Stop CAS (%s)', async outcome => {
    const fixture = await commandOutputAdmissionFixture('plain', undefined, '0', 'machines.services.exec');
    await fixture.store.commitFact({ key: fixture.key, lifecycle: 'admitting', execution: fixture.execution });
    fixture.boundary.requestControl('cancel_requested');
    const result: JsonValue = outcome === 'finite' ? { exitCode: -1, stdout: 'before Stop', stderr: '' } : { kind: 'outcome_unknown' };
    const settlement = fixture.store.commitFact({ key: fixture.key, lifecycle: 'cancelled', reason: 'command_cancelled', result });
    if (outcome === 'finite') {
      await expect(settlement).resolves.toMatchObject({ lifecycle: 'cancelled', result });
      expect(fixture.open()).toMatchObject({ kind: 'available', content: { result } });
    } else {
      await expect(settlement).rejects.toThrow();
      expect(fixture.store.read(fixture.key)?.lifecycle).toBe('cancel_requested');
      expect(fixture.store.read(fixture.key)?.result).toBeUndefined();
    }
  });

  it('leaves a small command result unchanged', async () => {
    const fixture = await commandOutputAdmissionFixture('plain');
    await fixture.store.commitFact({ key: fixture.key, lifecycle: 'admitting', execution: fixture.execution });
    const output = { exitCode: 0, stdout: 'whole stdout😀', stderr: 'whole stderr' };
    await expect(fixture.store.commitFact({ key: fixture.key, lifecycle: 'completed', result: output }))
      .resolves.toMatchObject({ result: output });
    expect(fixture.open()).toMatchObject({ kind: 'available', content: { result: output } });
  });

  it.each([
    ['plain', 'machines.command.run'], ['e2ee', 'machines.command.run'],
    ['plain', 'machines.services.exec'], ['e2ee', 'machines.services.exec'],
  ] as const)('persists complete command input independently of the Automation envelope budget (%s, %s)', async (mode, actionId) => {
    const fixture = await commandOutputAdmissionFixture(mode, undefined, '0', actionId);
    const value = 'x'.repeat(MAX_AUTOMATION_STORED_ENVELOPE_UTF8_BYTES + 1);
    const execution = { ...fixture.execution,
      input: actionId === 'machines.command.run' ? { ...fixture.execution.input, env: { VALUE: value } }
        : { ...fixture.execution.input, argv: ['tool', value] } };
    await expect(fixture.store.commitFact({ key: fixture.key, lifecycle: 'admitting', execution }))
      .resolves.toMatchObject({ lifecycle: 'admitting', execution });
    expect(fixture.open()).toMatchObject({ kind: 'available', content: { execution } });
  });

  it('does not repeat command admission after losing its persisted acknowledgement', async () => {
    const fixture = await commandOutputAdmissionFixture('plain', 'admission_ack_lost', '1');
    const producerKey = workflowInvocationKey({ runId, blockId: 'producer', scope: [], attempt: 0 });
    await fixture.store.ensureIntent({ key: producerKey, recordId: 'producer-leaf', runId,
      blockId: 'producer', path: { blockId: 'producer', scope: [] }, blockKind: 'step', memberOrdinal: '0', attempt: 0,
      acceptedAtMs: 1, lifecycle: 'pending' });
    await fixture.store.commitFact({ key: producerKey, lifecycle: 'completed', result: { VALUE: 'producer value' } });
    let effects = 0;
    const executor = createActionExecutor(createCliActionDeps({ token: 'token', sessionId: '', mode: 'plain', ctx: null,
      serverId: 'home', serverHttpBaseUrl: 'https://home.example.test', machineActionDirectTargetTransport: { machineId,
        invoke: async () => { effects++; return { success: true, exitCode: 0, stdout: '', stderr: '' }; } } }));
    const command: WorkflowActionLeafV1 = { kind: 'action', id: 'command', actionId: 'machines.command.run', input: {
      command: { kind: 'literal', value: 'fixed command' }, env: { kind: 'result', producer: { blockId: 'producer', scope: { kind: 'current' } }, path: [] },
    } };
    const spec = getActionSpec('machines.command.run');
    const frozen: WorkflowMaterializedLeafV1 = { kind: 'action', authoredWorkspace: { kind: 'inherit' }, sourceKey: '$root',
      blockId: 'command', selection: {}, executionTarget: { kind: 'session' }, actionId: command.actionId,
      actionContract: { inputSchema: StrictJsonValueSchema.parse(zodSchemaToJsonSchemaObject(spec.inputSchema, { target: 'draft-7' })),
        outputSchema: StrictJsonValueSchema.parse(zodSchemaToJsonSchemaObject(spec.outputSchema!, { target: 'draft-7' })) } };
    const workspace = { machineId, directory: '/repo', checkoutRootPath: '/repo' };
    const coordinator = createWorkflowCoordinator({ store: fixture.store, rootInvocationRecordId: fixture.rootId,
      executeStep: async () => { throw new Error('producer is already completed'); }, resolveWorkspace: async () => ({ ok: true, workspace }), action: { executor, buildContext: async () => ({ surface: 'cli',
        authority: 'account_automation', bypassApprovals: true, serverId: 'home',
        externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory: '/repo' } } }),
        observeRun: async () => { throw new Error('immediate Action has no child Runs'); } } });
    const outcome = await coordinator.run({ runId, definition: { version: 1, inputs: [], defaults: {},
      blocks: [{ ...onlyStep, id: 'producer', result: { kind: 'json', schema: { type: 'object',
        properties: { VALUE: { type: 'string' } }, required: ['VALUE'], additionalProperties: false } } }, command] },
      inputs: {}, executionTarget: { kind: 'session' },
      authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' }, materializedLeaves: [
        { kind: 'step', authoredWorkspace: { kind: 'inherit' }, sourceKey: '$root', blockId: 'producer',
          selection: {}, executionTarget: { kind: 'session' } }, frozen] });
    expect(effects).toBe(0);
    expect(outcome).toEqual({ state: 'outcome_uncertain', reason: 'outcome_uncertain' });
  });
  it('executes an admitted Run lifecycle Notify me through the real worker and notification Action once', async () => {
    // The registered plugin sender is an external delivery boundary. Workflow,
    // Action, Activity policy and plugin-notification ownership stay real.
    const deliveries: unknown[] = [];
    const pluginEvents: string[] = [];
    const workflowReads: unknown[] = [];
    const actionObservations: unknown[] = [];
    const pluginNotifications = createStablePluginNotificationsOwner({ categories: [],
      channels: [{ provenance: 'external', source: { kind: 'path' }, pluginId: 'acme.delivery',
        definition: { id: 'digest', kind: 'plugin', title: 'Digest', configurable: true, defaultEnabled: true } }],
      activateChannel: async () => { pluginEvents.push('activate'); }, readChannel: () => {
        pluginEvents.push('read');
        return { occurrenceId: 'current', isCurrent: () => true,
        send: async request => { pluginEvents.push('send'); deliveries.push(request); return { deliveryId: request.deliveryId,
          channelId: request.channelId, status: 'accepted', evidence: 'provider' }; } };
      },
    });
    const settings = accountSettingsParse({ attentionDeliveryPolicyV1: { v: 1 } });
    const credentials = { token: 'e30.eyJzdWIiOiJhY2NvdW50LTEifQ.signature', encryption: null } as const;
    // Plugin contributions are executable channels, but notification dispatch
    // still requires a complete Account channel catalog. Install the exact
    // authenticated Account lifetime this production fixture represents.
    setActiveAccountSettingsSnapshot({ settings, source: 'network', rawSettings: {}, settingsVersion: 1,
      loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials),
      notificationChannelCatalog: notificationCatalogFixture(settings).notificationChannelCatalog });
    const boundary = createWorkflowRunStorageTestkit({ runId, machineId,
      origin: { kind: 'automation', automationId: 'automation-1' } });
    const runOwner = createWorkflowAccountRunActionOwner({
      resolveAccountId: async () => accountId,
      storage: boundary,
      definitions: { get: async () => { throw new Error('must_not_read_mutable_definition'); } },
      resolveEncryption: async () => ({ kind: 'available', witness: {
        mode: 'plain', version: 1, contentKeyFingerprint: null,
      } }),
      normalizeAbsolutePath: directory => directory.startsWith('/') ? directory : null,
      randomBytes: () => { throw new Error('plain_account_does_not_need_keys'); },
    });
    const unexpectedDefinitionRead = async () => { throw new Error('Notification observes the accepted Run, not mutable definitions'); };
    const executeWorkflowAction = createWorkflowActionExecutor({ isWorkflowFeatureEnabled: () => true, runs: runOwner,
      // Only Artifact persistence is unavailable; run the real definition owner.
      definitions: createWorkflowDefinitionActions({
        artifactStore: { read: unexpectedDefinitionRead, list: unexpectedDefinitionRead, create: unexpectedDefinitionRead,
          update: unexpectedDefinitionRead, delete: unexpectedDefinitionRead },
        encodeListCursor: () => { throw new Error('unexpected_definition_cursor'); },
        assertDefinitionWriteAllowed: unexpectedDefinitionRead,
      }) });
    const actionDeps = createCliActionDeps({ token: credentials.token, sessionId: '',
      mode: 'plain', ctx: null,
      credentials, serverId: 'server-1', serverHttpBaseUrl: 'https://home.example.test',
      actionsSettingsProvider: createActionSettingsProvider({ accountSettings: settings }),
      resolvePluginNotifications: () => pluginNotifications,
      workflowAction: async args => {
        try {
          const result = await executeWorkflowAction(args);
          workflowReads.push({ actionId: args.actionId, result });
          return result;
        } catch (error) {
          workflowReads.push({ actionId: args.actionId, thrown: error instanceof Error ? {
            name: error.name, message: error.message,
            ...('code' in error && typeof error.code === 'string' ? { code: error.code } : {}),
          } : String(error) });
          throw error;
        }
      },
    });
    const executor = createActionExecutor({ ...actionDeps,
      observeActionExecution: async observation => { actionObservations.push({
        actionId: observation.actionId, result: observation.result,
      }); },
    });
    const definitionEnvelope = JSON.stringify({ t: 'plain', v: {
      inlineDefinition: { version: 1, blocks: [{ kind: 'action', id: 'notice', actionId: 'notifications.notify_me',
        input: { message: { kind: 'literal', value: 'Source Run finished' },
          channels: { kind: 'literal', value: ['acme.delivery/digest'] } } }] },
      workspace: { directory: process.cwd() }, executionTarget: { kind: 'session' },
    } });
    const coordinate = createProductionWorkflowRunCoordinator({ token: credentials.token, accountId, machineId, storage: boundary,
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' }),
      resolveAccountEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      isAcceptedAuthorizationCurrent: async () => true,
      resolveMaterializationHost: async target => {
        const host = await productionMaterializationHost(target);
        return { ...host, effects: { ...host.effects, readActionContract: async actionId => {
          const spec = await executor.execute('action.spec.get', { id: actionId }, { surface: 'cli', authority: 'account_automation' });
          if (!spec.ok || typeof spec.result !== 'object' || spec.result === null) return null;
          const action = ActionDefinitionV1Schema.parse(Reflect.get(spec.result, 'actionSpec'));
          if (action.id !== 'notifications.notify_me') return null;
          const hostSpec = getActionSpec('notifications.notify_me');
          return { inputSchema: StrictJsonValueSchema.parse(zodSchemaToJsonSchemaObject(hostSpec.inputSchema, { target: 'draft-7' })),
            outputSchema: StrictJsonValueSchema.parse(zodSchemaToJsonSchemaObject(hostSpec.outputSchema!, { target: 'draft-7' })) };
        } } };
      },
      prepareAcceptedWorkspaceTarget: input => prepareWorkflowAcceptedWorkspaceTarget({ ...input,
        inspectLocation: async () => null }),
      onCommittedTransition: async () => {},
      workspaceScm: { realizeWorktree: async () => { throw new Error('unexpected worktree'); },
        inspectLocation: async () => null, verifyRecordedWorkspace: async () => 'available' },
      execution: { ...productionExecution(), detachedRun: { actionExecutor: executor,
        buildActionContext: () => ({ surface: 'cli', authority: 'account_automation' }) }, action: { executor,
        buildContext: async () => ({ surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' }),
        observeRun: async () => { throw new Error('Notify me has no launched Run'); } } },
    });
    const settlements: string[] = [];
    const coordinationErrors: unknown[] = [];
    const occurrence = { v: 1 as const, kind: 'runLifecycle' as const,
      source: { kind: 'workflow_run' as const, runId: 'source-run' }, condition: 'terminal' as const,
      sourceRevision: 4, occurredAt: 200 };
    const cause = AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'runLifecycle',
      triggerId: 'source-trigger', triggerRevision: 0, occurredAt: occurrence.occurredAt,
      occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId: 'source-trigger', evidence: occurrence }),
      evidence: { source: occurrence.source, condition: occurrence.condition, sourceRevision: occurrence.sourceRevision } });
    const claimed = { protocol: 'v3' as const,
      accountCurrentness: { mode: 'plain' as const, version: 1, contentKeyFingerprint: null },
      automation: { id: 'automation-1', name: 'Notify me', enabled: true },
      run: { id: runId, automationId: 'automation-1', attempt: 0, leaseExpiresAt: Date.now() + 120_000, revision: 0, recipeKind: 'workflow-v2' as const,
        triggerId: AutomationTriggerIdSchema.parse('source-trigger'), cause,
        causeWorkDepth: 0, resultDelivery: { kind: 'none' as const }, executionInputEnvelope: definitionEnvelope },
    };
    await executeClaimedRun({ machineId, claimed,
      coordinateWorkflowRun: async claim => {
        try { return await coordinate(claim); }
        catch (error) { coordinationErrors.push(error); throw error; }
      },
      heartbeatMs: 60_000, leaseDurationMs: 120_000,
      resolveAutomationAccountEncryption: async () => ({ kind: 'available', witness: claimed.accountCurrentness }),
      claimClient: { heartbeatRun: async (request: { leaseDurationMs: number }) => Date.now() + request.leaseDurationMs, failRun: async failure => { settlements.push(failure.errorCode); } },
    });
    expect(coordinationErrors).toEqual([]);
    // The Workflow coordinator owns durable terminal settlement; the ordinary
    // Automation claim settlement API is used only for pre-start refusal here.
    expect(settlements).toEqual([]);
    expect(boundary.run().state, JSON.stringify({ run: boundary.run(), progress: boundary.rows(),
      workflowReads, actionObservations, pluginEvents })).toBe('succeeded');
    expect(deliveries).toEqual([expect.objectContaining({ body: 'Source Run finished' })]);
    // Resume reads the retained completed Action row; it cannot repeat delivery.
    await coordinate({ runId, attempt: 0, expectedRevision: boundary.run().revision,
      accountCurrentness: claimed.accountCurrentness, acceptedEnvelope: boundary.acceptedEnvelope()! });
    expect(deliveries).toHaveLength(1);
  });

  it.each(['removed', 'hidden', 'offline'] as const)('presents the persisted refusal for a %s continuation Machine', async visibility => {
    const continuationMachineId = 'continuation-machine';
    const sessionId = 'continued-session';
    const definition: WorkflowDefinitionV1 = {
      version: 1,
      inputs: [],
      defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } },
      blocks: [{ ...onlyStep, inputMode: 'none', document: { text: '', references: [], attachments: [] },
        execution: { conversation: { kind: 'existing_session', sessionId, machineId: continuationMachineId } } }],
    };
    const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition,
      context: { source: { kind: 'inline' }, inputs: {}, machineId, executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } },
        origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
      admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true },
    });
    if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: accepted.snapshot,
    }));
    const boundary = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
    const read = vi.mocked(axios.get).getMockImplementation()!;
    const readContinuationMachine = vi.fn(async () => {
      if (visibility === 'hidden') throw new axios.AxiosError('Machine not found', undefined, undefined, undefined, {
        status: 404, statusText: 'Not Found', data: { error: 'Machine not found' },
        headers: {}, config: { headers: new axios.AxiosHeaders() },
      });
      return { status: 200, data: { machine: {
        ...createAvailableSessionSpawnMachineSnapshot(continuationMachineId), storageMode: 'plain',
        ...(visibility === 'offline' ? { active: false, presenceProtocolVersion: 1 } : { revokedAt: 1 }),
      } } };
    });
    vi.mocked(axios.get).mockImplementation(async url => {
      if (url.endsWith(`/v1/machines/${continuationMachineId}`)) return readContinuationMachine();
      if (url.endsWith(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session: createSessionRecordFixture({
        id: sessionId, active: false, encryptionMode: 'plain', machineId: continuationMachineId,
        metadata: JSON.stringify({ machineId: continuationMachineId, path: '/repo',
          claudeSessionId: 'native-session', runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} } }),
      }) } };
      return read(url);
    });
    readinessMachineRpc.callMachineRpc.mockClear();
    const coordinate = createProductionWorkflowRunCoordinator({ token: 'token', accountId, machineId, storage: boundary,
      execution: { ...productionExecution(), resolveExistingSessionConversation: async () => ({
        sessionId, machineId: continuationMachineId, directory: '/repo',
      }) },
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' }),
      resolveAccountEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      isAcceptedAuthorizationCurrent: async () => true,
      workspaceScm: { inspectLocation: async () => null, verifyRecordedWorkspace: async () => 'available' },
    });
    await coordinate({ runId, attempt: 0, expectedRevision: 0, acceptedEnvelope,
      accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null } });

    expect(boundary.run().state).toBe('interrupted');
    expect(readContinuationMachine).toHaveBeenCalled();
    expect(readinessMachineRpc.callMachineRpc).not.toHaveBeenCalledWith(expect.objectContaining({
      method: RPC_METHODS.SPAWN_HAPPY_SESSION, request: expect.objectContaining({ sessionId }),
    }));
    const row = boundary.rows().find(row => row.index.parentRecordId !== null)!;
    const opened = openWorkflowProgressStoredEnvelopeV1({ mode: 'plain', envelope: parseWorkflowStoredContentEnvelopeV1(row.contentEnvelope),
      binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: row.index.id,
        sequence: row.index.sequence, parentRecordId: row.index.parentRecordId,
        memberOrdinal: row.index.memberOrdinal, attempt: row.index.attempt } });
    if (opened.kind !== 'available') throw new Error('Continuation step progress is unavailable');
    const recovery = projectWorkflowInvocationRecovery({ run: boundary.run(), invocation: row.index,
      progress: opened.content, machineHomeDirectory: null });
    const removed = t('session.startFailure.cause.machine_revoked_or_replaced');
    if (visibility === 'removed') {
      expect(opened.content.reason).toMatchObject({
        code: 'machine_target_not_current', message: 'machine_revoked_or_replaced',
      });
      expect(recovery.failureCause).toMatchObject({ kind: 'reported_failure', headline: removed });
    } else if (visibility === 'offline') {
      expect(opened.content.reason).toMatchObject({ code: 'machine_offline' });
      expect(recovery.failureCause).toMatchObject({ kind: 'reported_failure', headline: t('session.machineOfflineCannotResume') });
    } else {
      expect(opened.content.reason).toEqual({ code: 'resume_failed' });
      expect(recovery.failureCause).toMatchObject({ kind: 'reported_failure', code: 'resume_failed' });
      expect(recovery.failureCause).not.toMatchObject({ headline: removed });
    }
  });

  it('publishes distinct accepted destination writers during parallel nested execution', async () => {
    const writer = (id: string, name: string, sessionId: string) => ({ ...onlyStep, id, name,
      execution: { conversation: { kind: 'existing_session' as const, sessionId, machineId } } });
    const authored: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } },
      conversation: { kind: 'existing_session', sessionId: 'session-1', machineId },
    }, blocks: [{ kind: 'parallel', id: 'together', failurePolicy: 'collect_outcomes', branches: [
      { id: 'first', blocks: [writer('check', 'Check', 'session-1')] },
      { id: 'second', blocks: [{ kind: 'if', id: 'nested',
        when: { kind: 'exists', value: { kind: 'literal', value: true } }, otherwise: [],
        then: [writer('report', 'Report', 'session-2'), { kind: 'workflow', id: 'child', name: 'Child', workflowRef: 'builtin:child',
          input: {}, execution: { conversation: { kind: 'existing_session', sessionId: 'session-2', machineId } } }] }] },
    ] }] };
    const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition: authored,
      context: { source: { kind: 'inline' }, inputs: {}, machineId, executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } },
        origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
      admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true,
        readWorkflowDefinition: async () => ({ sourceKey: 'builtin:child', definition: { version: 1, inputs: [],
          defaults: { ...authored.defaults, conversation: { kind: 'existing_session', sessionId: 'session-2', machineId } },
          blocks: [{ kind: 'loop', id: 'repeated', repetition: { kind: 'count', count: { kind: 'literal', value: 2 } },
            body: [writer('follow-up', 'Follow up', 'session-2')] }] } }) } });
    if (!accepted.ok) throw new Error(accepted.error.code);
    const { acceptedEnvelope, displayEnvelope } = sealWorkflowRunAcceptedEnvelopesV1({
      mode: 'plain', accountId, runId, acceptedSnapshot: accepted.snapshot,
    });
    const boundary = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope, displayEnvelope });
    const rootProgress = () => {
      const row = boundary.rows().find(row => row.index.parentRecordId === null)!;
      const opened = openWorkflowProgressSnapshotV1({ mode: 'plain', destinationEnvelopes: row.destinationEnvelopes, envelope: parseWorkflowStoredContentEnvelopeV1(row.contentEnvelope),
        binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: row.index.id,
          sequence: row.index.sequence, parentRecordId: null, memberOrdinal: row.index.memberOrdinal, attempt: row.index.attempt } });
      if (opened.kind !== 'available') throw new Error('root_unavailable');
      return opened.content.stepProgress;
    };
    const runningProgress: unknown[] = [];
    const coordinate = createProductionWorkflowRunCoordinator({ token: 'token', accountId, machineId, storage: boundary,
      execution: productionExecution({
        enqueue: async request => ({ status: 'accepted', localId: deriveWorkflowSessionInputLocalIdV2(request.workflow) }),
        observe: async ({ sessionId, localId }) => {
          runningProgress.push(rootProgress());
          return { ok: true, sessionId, localId, result: { kind: 'final_text', text: 'done' } };
        },
      }),
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' }),
      resolveAccountEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      isAcceptedAuthorizationCurrent: async () => true,
      workspaceScm: { realizeWorktree: async () => { throw new Error('unexpected worktree'); },
        inspectLocation: async () => null, verifyRecordedWorkspace: async () => 'available' },
    });
    await expect(coordinate({ runId, attempt: 0, expectedRevision: 0, acceptedEnvelope,
      accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null } })).resolves.toMatchObject({ state: 'succeeded' });
    expect(runningProgress).toContainEqual(expect.objectContaining({ destinations: expect.arrayContaining([
      expect.objectContaining({ blockId: 'check', name: 'Check', ordinal: 1, sessionIds: ['session-1'] }),
      expect.objectContaining({ blockId: 'report', name: 'Report', ordinal: 2, sessionIds: ['session-2'],
        observation: expect.objectContaining({ lifecycle: 'running' }) }),
    ]) }));
    expect(rootProgress()).toMatchObject({ destinations: expect.arrayContaining([
      expect.objectContaining({ blockId: 'check', observation: expect.objectContaining({ lifecycle: 'completed' }) }),
      expect.objectContaining({ blockId: 'report', observation: expect.objectContaining({ lifecycle: 'completed' }) }),
      expect.objectContaining({ sourceKey: 'builtin:child', blockId: 'follow-up', ordinal: 1, name: 'Follow up', sessionIds: ['session-2'],
        observation: expect.objectContaining({ lifecycle: 'completed' }) }),
    ]) });
    expect(rootProgress()).toMatchObject({ completed: 3, skipped: 0, total: 3 });
    const owner = createWorkflowAccountRunActionOwner({ resolveAccountId: async () => accountId,
      storage: boundary, definitions: { get: async () => { throw new Error('must_not_read_mutable_definition'); } },
      resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      normalizeAbsolutePath: directory => directory.startsWith('/') ? directory : null,
      randomBytes: () => { throw new Error('plain_account_does_not_need_keys'); },
    });
    const beforeList = boundary.calls.length;
    const listed = WorkflowActionOutputSchemasV1['workflow.run.list'].parse(
      await owner.execute({ actionId: 'workflow.run.list', input: { targetSessionId: 'session-2' }, context: {} }),
    );
    expect(listed.runs[0]?.stepProgress).toEqual(rootProgress());
    expect(boundary.calls.slice(beforeList).map(call => call.operation)).toEqual(['list']);
    const root = boundary.rows().find(row => row.index.parentRecordId === null)!;
    const beforeReload = rootProgress();
    const restored = await DurableWorkflowCoordinatorStore.load({ accountId, runId, parentAttempt: 0,
      rootRecordId: root.index.id, revision: boundary.run().revision, storage: boundary,
      encryption: { witness: { mode: 'plain', version: 1, contentKeyFingerprint: null }, runCrypto: { mode: 'plain' } },
      checkpoint: { kind: 'happier.workflow-checkpoint.v1', rootRecordId: root.index.id, nextSequence: '20',
        frontier: { nextBlockOrdinal: 1, paused: false } },
      authoredDefinition: accepted.snapshot.authoredDefinition, definition: accepted.snapshot.definition,
      frozenChildren: accepted.snapshot.frozenChildren,
      destinations: deriveWorkflowDestinationsV1({ definition: accepted.snapshot.authoredDefinition,
        children: accepted.snapshot.frozenChildren, materializedLeaves: accepted.snapshot.materializedLeaves }).leaves,
    });
    await restored.refreshStepProgress();
    expect(rootProgress()?.destinations).toEqual(beforeReload?.destinations);
    const newestFollowUp = beforeReload?.destinations?.find(leaf => leaf.blockId === 'follow-up')?.observation;
    if (!newestFollowUp) throw new Error('expected observed follow-up');
    const earlierFollowUps = boundary.rows().filter(row => {
      const opened = openWorkflowProgressStoredEnvelopeV1({ mode: 'plain', envelope: parseWorkflowStoredContentEnvelopeV1(row.contentEnvelope),
        binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: row.index.id,
          sequence: row.index.sequence, parentRecordId: row.index.parentRecordId,
          memberOrdinal: row.index.memberOrdinal, attempt: row.index.attempt } });
      return opened.kind === 'available' && opened.content.invocationPath.blockId === 'follow-up'
        && BigInt(row.index.sequence) < BigInt(newestFollowUp.sequence);
    });
    expect(earlierFollowUps).toHaveLength(1);
    await restored.readByLogicalInvocation(earlierFollowUps[0]!.index.id);
    await restored.refreshStepProgress();
    expect(rootProgress()?.destinations).toEqual(beforeReload?.destinations);
  });

  it.each([
    { name: 'Action obeys its abort signal', abortOnSignal: true, nested: false },
    { name: 'Action ignores its abort signal', abortOnSignal: false, nested: false },
    { name: 'Action obeys its abort signal inside a Group', abortOnSignal: true, nested: true },
  ])('finishes alwaysAtEnd after Stop crosses production coordination ($name)', async ({ abortOnSignal, nested }) => {
    const witness = { mode: 'plain' as const, version: 1, contentKeyFingerprint: null };
    const cleanupAction = (id: string): WorkflowActionLeafV1 => ({
      kind: 'action', id, actionId: 'machines.command.run', input: { command: { kind: 'literal', value: id } },
    });
    const cleanup = [cleanupAction('cleanup-1'), cleanupAction('cleanup-2')];
    const authored: WorkflowDefinitionV1 = {
      version: 1, inputs: [], defaults: {},
      blocks: [{ kind: 'action', id: 'work', actionId: 'machines.list', input: {} }],
      alwaysAtEnd: nested ? [{ kind: 'group', id: 'cleanup-group', body: cleanup }] : cleanup,
    };
    const accepted = await materializeWorkflowAcceptedSnapshotV1({
      definition: authored,
      context: {
        source: { kind: 'inline' }, inputs: {}, machineId, executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } },
        origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } },
      },
      admission: { kind: 'user' },
      effects: {
        resolveTargetAvailability: async () => true,
        readActionContract: async id => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))),
      },
    });
    if (!accepted.ok) throw new Error(accepted.error.code);
    const runId = 'stop-during-production-cleanup';
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: accepted.snapshot,
    }));
    const boundary = createWorkflowRunStorageTestkit({
      runId, accountId, machineId, origin: { kind: 'direct' }, acceptedEnvelope, hasCleanup: true,
    });
    const stop = new AbortController();
    const worker = new AbortController();
    const release = new AbortController();
    const cleanupStarted = Promise.withResolvers<AbortSignal | undefined>();
    const started: string[] = [];
    const finished: string[] = [];
    const aborted: string[] = [];
    const executor = createActionExecutor({
      ...createUnavailableActionTransportDeps(),
      machinesList: async () => ({ items: [] }),
      machineCommandRun: async ({ command }, context) => {
        started.push(command);
        if (command === 'cleanup-1') {
          cleanupStarted.resolve(context.signal);
          try {
            await once(release.signal, 'abort', { signal: abortOnSignal ? context.signal : undefined });
          } catch {
            aborted.push(command);
            // The command started, but the transport lost its terminal acknowledgement.
            throw createActionExecuteFailureError({
              ok: false, errorCode: 'action_outcome_unknown', error: 'Cleanup result is unknown after abort',
            });
          }
        }
        finished.push(command);
        return { exitCode: 0, stdout: '', stderr: '' };
      },
    });
    const actionContext = { surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo', bypassApprovals: true } as const;
    const coordinate = createProductionWorkflowRunCoordinator({
      token: 'token', accountId, machineId, storage: boundary,
      execution: { ...productionExecution(), action: { executor,
        buildContext: async execution => ({ ...actionContext, signal: execution.signal,
          externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory: '/repo' } } }),
        observeRun: async () => { throw new Error('immediate Action does not launch a child Run'); } } },
      resolveControllerContext: async () => actionContext,
      resolveAccountEncryption: async () => ({ kind: 'available', witness }),
      isAcceptedAuthorizationCurrent: async () => true,
      workspaceScm: { inspectLocation: async () => null, verifyRecordedWorkspace: async () => 'available' },
    });
    const running = coordinate({
      runId, attempt: 0, expectedRevision: 0, acceptedEnvelope,
      accountCurrentness: witness, signal: stop.signal, storageSignal: worker.signal,
    });
    const signal = await Promise.race([
      cleanupStarted.promise,
      running.then(result => { throw new Error(`Run settled before cleanup-1 started: ${JSON.stringify(result)}`); }),
    ]);
    boundary.requestControl('cancel_requested');
    stop.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);
    release.abort();
    const result = await running;

    const observed = JSON.stringify({
      result, rows: boundary.rows().map(row => row.index.lifecycle),
      actionFacts: boundary.calls.filter(call => call.operation === 'invocations.fact'
        && (call.lifecycle === 'outcome_uncertain' || call.expectedLifecycle === 'admitting'))
        .map(call => ({ expected: call.expectedLifecycle, lifecycle: call.lifecycle })),
    });
    expect(signal).toBeDefined();
    expect(aborted, observed).toEqual([]);
    expect(started, observed).toEqual(['cleanup-1', 'cleanup-2']);
    expect(finished).toEqual(['cleanup-1', 'cleanup-2']);
    expect(result).toMatchObject({ state: 'cancelled' });
    expect(boundary.run()).toMatchObject({ state: 'cancelled' });
    const rows = boundary.rows();
    expect(rows.some(row => row.index.lifecycle === 'outcome_uncertain')).toBe(false);
    const second = rows.find(row => {
      const progress = openWorkflowProgressStoredEnvelopeV1({
        mode: 'plain', envelope: parseWorkflowStoredContentEnvelopeV1(row.contentEnvelope),
        binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: row.index.id,
          sequence: row.index.sequence, parentRecordId: row.index.parentRecordId,
          memberOrdinal: row.index.memberOrdinal, attempt: row.index.attempt },
      });
      return progress.kind === 'available' && progress.content.invocationPath.blockId === 'cleanup-2';
    });
    expect(second?.index.lifecycle).toBe('completed');
    expect(boundary.calls.some(call => call.cancelCleanup === true
      && ((call.operation === 'invocations.admit' && Array.isArray(call.invocations)
          && call.invocations.some(row => row.id === second?.index.id && row.lifecycle === 'admitting'))
        || (call.operation === 'invocations.fact' && call.invocationId === second?.index.id && call.lifecycle === 'admitting')))).toBe(true);
  });

  it.each(['then', 'otherwise', 'all_taken', 'seq_1', 'seq_3', 'seq_4', 'seq_4_claim', 'seq_4_cancel', 'seq_10', 'fanout_5'] as const)('projects finished and skipped Action steps through the Run presenter (%s)', async branch => {
    const action = (id: string): WorkflowActionLeafV1 => ({ kind: 'action', id, actionId: 'machines.list', input: {} });
    const cancelAtSettlement = branch === 'seq_4_cancel';
    const size = branch === 'seq_1' ? 1 : branch === 'seq_3' ? 3
      : branch === 'seq_4' || branch === 'seq_4_claim' || cancelAtSettlement ? 4
      : branch === 'seq_10' ? 10 : branch === 'fanout_5' ? 5 : null;
    const actions = Array.from({ length: size ?? 0 }, (_, i) => action(`action-${i}`));
    const authored: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {}, blocks: branch === 'fanout_5'
      ? [{ kind: 'parallel', id: 'fanout', failurePolicy: 'collect_outcomes',
        branches: actions.map(leaf => ({ id: `branch-${leaf.id}`, blocks: [leaf] })) }]
      : size !== null ? actions : branch === 'all_taken'
      ? [action('first'), action('second')]
      : [{ kind: 'if', id: 'choose', when: { kind: 'exists', value: { kind: 'literal', value: branch === 'then' ? true : null } },
        then: [action('taken')], otherwise: [action('alternative')] }] };
    const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition: authored,
      context: { source: { kind: 'inline' }, inputs: {}, machineId, executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } },
        origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
      admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true,
        readActionContract: async id => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))) } });
    if (!accepted.ok) throw new Error(accepted.error.code);
    const { acceptedEnvelope, displayEnvelope } = sealWorkflowRunAcceptedEnvelopesV1({
      mode: 'plain', accountId, runId, acceptedSnapshot: accepted.snapshot,
    });
    const boundary = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope, displayEnvelope });
    // Only the Account inventory transport is replaced; Action dispatch, admission,
    // coordinator execution, durable projection and both presenters stay real.
    const executor = createActionExecutor({ machinesList: async () => ({ items: [] }) });
    let workspaceChecks = 0;
    const start = performance.now();
    const storage = cancelAtSettlement ? { ...boundary, execute: async (
      operation: Parameters<typeof boundary.execute>[0], options?: Parameters<typeof boundary.execute>[1],
    ) => {
      if (operation.operation !== 'transition' || operation.state !== 'succeeded') return boundary.execute(operation, options);
      boundary.requestControl('cancel_requested');
      try {
        return await boundary.execute(operation, options);
      } catch (error) {
        // This fixture stands in for the Axios HTTP boundary.
        throw Object.assign(error as Error, { isAxiosError: true });
      }
    } } : boundary;
    const coordinate = createProductionWorkflowRunCoordinator({ token: 'token', accountId, machineId, storage,
      execution: { ...productionExecution(), action: { executor,
        buildContext: async () => ({ surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' }),
        observeRun: async () => { throw new Error('machines.list does not launch work'); } } },
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' }),
      resolveAccountEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      isAcceptedAuthorizationCurrent: async () => true,
      workspaceScm: { realizeWorktree: async () => { throw new Error('unexpected worktree'); },
        inspectLocation: async () => null, verifyRecordedWorkspace: async () => { workspaceChecks++; return 'available'; } },
    });
    const workflowSnapshot = branch === 'seq_4_claim' ? {
      run: boundary.run(), keyCensus: createPlainWorkflowRunKeyCensusFixture({ runId }), checkpointEnvelope: null, resultEnvelope: null,
    } : undefined;
    await expect(coordinate({ runId, attempt: 0, expectedRevision: 0, acceptedEnvelope,
      ...(workflowSnapshot ? { workflowSnapshot } : {}),
      accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }))
      .resolves.toMatchObject({ state: cancelAtSettlement ? 'cancelled' : 'succeeded' });
    const root = boundary.rows().find(row => row.index.parentRecordId === null)!;
    if (cancelAtSettlement) {
      expect(boundary.run()).toMatchObject({ state: 'cancelled', workflowCustodyState: 'settled' });
      expect(root.index.lifecycle).toBe('cancelled');
      expect(boundary.calls.filter(call => call.operation === 'get')).toHaveLength(2);
      return;
    }
    const rootFacts = boundary.calls.filter(call => call.operation === 'invocations.fact' && call.invocationId === root.index.id);
    const rootBytes = rootFacts.reduce((total, call) => total + Buffer.byteLength(JSON.stringify(call)), 0);
    const slotReads = boundary.calls.filter(call => call.operation === 'invocations.current').length;
    const rootDestinationWrites = rootFacts.flatMap(call => Array.isArray(call.destinationWrites) ? call.destinationWrites : []);
    const initialize = boundary.calls.find(call => call.operation === 'initialize');
    const rootInitializeBytes = Buffer.byteLength(JSON.stringify(initialize?.rootInvocation ?? null));
    const callKinds = boundary.calls.reduce<Record<string, number>>((kinds, call) => {
      const kind = call.operation === 'invocations.fact'
        ? call.invocationId === root.index.id ? 'root.fact'
          : `leaf.fact.${call.lifecycle}${call.frontier === undefined ? '' : '+frontier'}`
        : String(call.operation);
      kinds[kind] = (kinds[kind] ?? 0) + 1;
      return kinds;
    }, {});
    console.info('WORKFLOW_STEP_COST', JSON.stringify({ branch, calls: boundary.calls.length, rootFacts: rootFacts.length,
      rootBytes, rootInitializeBytes, rootDestinationWrites: rootDestinationWrites.length, requestBytes: boundary.calls.reduce((total, call) => total + Buffer.byteLength(JSON.stringify(call)), 0),
      slotReads, workspaceChecks, callKinds, elapsedMs: Math.round(performance.now() - start) }));
    if (size !== null && branch !== 'fanout_5') {
      // Root progress and changed destination envelopes fold into the leaf's terminal fact (0 separate root facts).
      const foldedRootDestinationWrites = boundary.calls.flatMap(call =>
        call.operation === 'invocations.fact'
        && call.rootProgress && typeof call.rootProgress === 'object' && 'destinationWrites' in call.rootProgress
        && Array.isArray((call.rootProgress as { destinationWrites?: unknown[] }).destinationWrites)
          ? (call.rootProgress as { destinationWrites: unknown[] }).destinationWrites : []);
      expect.soft(rootBytes / size).toBeLessThan(3500);
      expect(rootFacts).toHaveLength(0);
      expect(rootDestinationWrites).toHaveLength(0);
      expect(foldedRootDestinationWrites).toHaveLength(size);
      expect(workspaceChecks).toBe(size);
      expect.soft(callKinds['leaf.fact.pending'] ?? 0).toBe(0);
      expect(boundary.calls).toHaveLength((workflowSnapshot ? 2 : 3) + 2 * size);
      expect(boundary.calls.filter(call => call.operation === 'transition' && call.state === 'running')).toEqual([]);
      expect(boundary.calls.filter(call => call.operation === 'invocations.fact' && call.frontier !== undefined)).toHaveLength(size);
    }
    if (branch === 'fanout_5') {
      const admissions = boundary.calls.filter(call => call.operation === 'invocations.admit');
      expect(admissions.some(call => Array.isArray(call.invocations) && call.invocations.length > 1)).toBe(true);
    }
    if (branch === 'fanout_5' || branch === 'then' || branch === 'otherwise') {
      const admittedInvocations = boundary.calls.filter(call => call.operation === 'invocations.admit')
        .flatMap(call => call.invocations as readonly { id: string; lifecycle?: string }[]);
      const runningStructures = admittedInvocations.filter(row => row.lifecycle === 'running');
      const admittingLeaves = admittedInvocations.filter(row => row.lifecycle === 'admitting');
      expect(runningStructures).toHaveLength(branch === 'fanout_5' ? 6 : 1);
      expect(boundary.calls.filter(call => call.operation === 'invocations.fact' && call.expectedLifecycle === 'pending'
        && call.lifecycle === 'running')).toEqual([]);
      expect(admittingLeaves).toHaveLength(size ?? 1);
      expect(boundary.calls.filter(call => call.operation === 'invocations.fact' && call.lifecycle === 'admitting')).toHaveLength(0);
    }
    expect(slotReads).toBe(0);
    const owner = createWorkflowAccountRunActionOwner({ resolveAccountId: async () => accountId,
      storage: boundary, definitions: { get: async () => { throw new Error('must_not_read_mutable_definition'); } },
      resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      normalizeAbsolutePath: directory => directory.startsWith('/') ? directory : null,
      randomBytes: () => { throw new Error('plain_account_does_not_need_keys'); },
    });
    const beforeList = boundary.calls.length;
    const listed = WorkflowActionOutputSchemasV1['workflow.run.list'].parse(
      await owner.execute({ actionId: 'workflow.run.list', input: {}, context: {} }));
    expect(boundary.calls.slice(beforeList).map(call => call.operation)).toEqual(['list']);
    const run = listed.runs[0]!;
    const expected = size !== null ? { completed: size, skipped: 0, total: size }
      : branch === 'all_taken' ? { completed: 2, skipped: 0, total: 2 } : { completed: 1, skipped: 1, total: 2 };
    expect(run.stepProgress).toMatchObject(expected);
    if (size !== null) {
      expect(run.stepProgress?.destinations).toHaveLength(size);
      expect(run.stepProgress?.destinations?.map(row => row.observation?.lifecycle)).toEqual(Array(size).fill('completed'));
    }
    const coverage = { observedLeafCounts: { completed: expected.completed, failed: 0, attention: 0 },
      coverage: 'complete' as const, knownFailure: false };
    if (size === null) expect(formatWorkflowRunOutcomeSentence({ run, coverage, historyComplete: true })).toBe(branch === 'all_taken'
      ? t('workflows.run.completedCount', { count: 2 })
      : t('workflows.run.completedRestNotNeeded', { completed: 1 }));
    expect(formatWorkflowRunOutcomeSentence({ run, coverage: { ...coverage, knownFailure: true }, historyComplete: true }))
      .toBe(t('workflows.runState.completed_with_failures'));
    if (size === null) expect(describeWorkflowRunProgress(run.stepProgress)).toBe(branch === 'all_taken'
      ? t('workflows.list.stepsProgress', expected)
      : t('workflows.run.completedWithSkipped', { completed: 1, skipped: 1 }));
    const get = WorkflowActionOutputSchemasV1['workflow.run.get'].parse(
      await owner.execute({ actionId: 'workflow.run.get', input: { runId }, context: {} }));
    expect(get.run.stepProgress).toEqual(run.stepProgress);
  });

  it('reports the withdrawn starter token when the owner continues a fieldless Wait', async () => {
    const credentialId = '8f250f0e-4f31-4f7d-8f68-61638b73b526';
    const witness = { mode: 'plain' as const, version: 1, contentKeyFingerprint: null };
    const accepted = await materializeWorkflowAcceptedSnapshotV1({
      definition: { version: 1, inputs: [], defaults: {}, blocks: [
        { kind: 'wait', id: 'release', document: { text: 'Continue', references: [], attachments: [] } },
      ] },
      context: { source: { kind: 'inline' }, inputs: {}, machineId, executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } },
        origin: { kind: 'direct' }, authorization: { principal: { kind: 'api', accountId, principalId: accountId, credentialId } } },
      admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true },
    });
    if (!accepted.ok) throw new Error(accepted.error.code);
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: accepted.snapshot,
    }));
    const storage = createWorkflowRunStorageTestkit({ runId, accountId, machineId, acceptedEnvelope, origin: { kind: 'direct' } });
    let revoked = false;
    const isAcceptedAuthorizationCurrent = createWorkflowAcceptedAuthorizationCurrentness({ accountId,
      listAccountApiTokens: async () => ({ tokens: revoked ? [] : [{
        tokenId: credentialId, label: 'automation', displayPrefix: 'hap_v1_8f250f0e', createdAt: now,
        lastUsedAt: null, expiresAt: null, hasEncryptionAccess: false, hasUnattendedTeamAccess: false,
        grant: API_TOKEN_FULL_GRANT_V1, parentTokenId: null, activeChildCount: 0, embedConfig: null,
      }] }),
      resolveCurrentPluginOccurrenceId: async () => null,
      isMediatedSourceCurrent: async () => false,
    });
    const resolveEncryption = async () => ({ kind: 'available' as const, witness });
    const coordinate = createProductionWorkflowRunCoordinator({ token: 'token', accountId, machineId, storage,
      execution: productionExecution(), resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' }),
      resolveAccountEncryption: resolveEncryption, isAcceptedAuthorizationCurrent,
      workspaceScm: { realizeWorktree: async () => { throw new Error('unexpected worktree'); },
        inspectLocation: async () => null, verifyRecordedWorkspace: async () => 'available' },
    });
    await expect(coordinate({ runId, attempt: 0, expectedRevision: 0, acceptedEnvelope,
      accountCurrentness: witness })).resolves.toMatchObject({ state: 'waiting_for_review' });
    const hold = storage.rows().find(row => row.index.lifecycle === 'waiting_for_review');
    if (!hold) throw new Error('Missing waiting invocation');
    const owner = createWorkflowAccountRunActionOwner({ resolveAccountId: async () => accountId, storage,
      definitions: { get: async () => { throw new Error('unexpected definition read'); } },
      resolveEncryption, isAcceptedAuthorizationCurrent, normalizeAbsolutePath: path => path,
      randomBytes: () => { throw new Error('plain account does not need keys'); },
    });
    revoked = true;
    await expect(owner.execute({ actionId: 'workflow.run.invocations.complete_review',
      input: { runId, invocation: { recordId: hold.index.id }, expectedContentRevision: hold.index.contentRevision, mode: 'use_result' },
      context: { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, runtimeAccountId: accountId, callerPermissionMode: 'yolo' },
    })).rejects.toMatchObject({ code: 'run_access_denied', details: { reason: 'credential_not_current' } });
    expect(storage.run().state).toBe('waiting_for_review');
    expect(storage.rows().find(row => row.index.id === hold.index.id)?.index).toEqual(hold.index);
  });

  it('carries zero observed turns from a fresh quiet Run through bodyless History and detail', async () => {
    const authored: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {}, blocks: [
      { kind: 'action', id: 'check', actionId: 'machines.list', input: {} },
      { kind: 'finish', id: 'quiet', outcome: 'no_work' },
    ] };
    const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition: authored,
      context: { source: { kind: 'inline' }, inputs: {}, machineId, executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } },
        origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
      admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true,
        readActionContract: async id => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))) } });
    if (!accepted.ok) throw new Error(accepted.error.code);
    const { acceptedEnvelope, displayEnvelope } = sealWorkflowRunAcceptedEnvelopesV1({
      mode: 'plain', accountId, runId, acceptedSnapshot: accepted.snapshot,
    });
    const boundary = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope, displayEnvelope });
    const executor = createActionExecutor({ machinesList: async () => ({ items: [] }) });
    const coordinate = createProductionWorkflowRunCoordinator({ token: 'token', accountId, machineId, storage: boundary,
      execution: { ...productionExecution(), action: { executor,
        buildContext: async () => ({ surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' }),
        observeRun: async () => { throw new Error('machines.list does not launch work'); } } },
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' }),
      resolveAccountEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      isAcceptedAuthorizationCurrent: async () => true,
      workspaceScm: { realizeWorktree: async () => { throw new Error('unexpected worktree'); },
        inspectLocation: async () => null, verifyRecordedWorkspace: async () => 'available' },
    });
    await expect(coordinate({ runId, attempt: 0, expectedRevision: 0, acceptedEnvelope,
      accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null } })).resolves.toMatchObject({ state: 'skipped' });
    const owner = createWorkflowAccountRunActionOwner({ resolveAccountId: async () => accountId,
      storage: boundary, definitions: { get: async () => { throw new Error('unexpected definition read'); } },
      resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      normalizeAbsolutePath: directory => directory.startsWith('/') ? directory : null,
      randomBytes: () => { throw new Error('plain account does not need keys'); },
    });
    const beforeList = boundary.calls.length;
    const listed = WorkflowActionOutputSchemasV1['workflow.run.list'].parse(
      await owner.execute({ actionId: 'workflow.run.list', input: {}, context: {} }));
    expect(boundary.calls.slice(beforeList).map(call => call.operation)).toEqual(['list']);
    expect(listed.runs[0]).toMatchObject({ state: 'skipped', observedAgentTurns: 0 });
    const detail = WorkflowActionOutputSchemasV1['workflow.run.get'].parse(
      await owner.execute({ actionId: 'workflow.run.get', input: { runId }, context: {} }));
    expect(detail.run.observedAgentTurns).toBe(0);
  });

  it('settles and starts the next durable Session invocation without firing an interval or deadline', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const fakeTimeout = globalThis.setTimeout;
    let timerFires = 0;
    const timeout = vi.spyOn(globalThis, 'setTimeout').mockImplementation((callback, delay, ...args) =>
      fakeTimeout(() => { timerFires += 1; callback(...args); }, delay));
    const interval = vi.spyOn(globalThis, 'setInterval');
    try {
      const authored: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } },
        conversation: { kind: 'existing_session', sessionId: 'session-1', machineId },
      }, blocks: [onlyStep, { ...onlyStep, id: 'next' }] };
      const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition: authored,
        context: { source: { kind: 'inline' }, inputs: {}, machineId, executionTarget: { kind: 'session' },
          workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } },
          origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
        admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true } });
      if (!accepted.ok) throw new Error(accepted.error.code);
      const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
        mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: accepted.snapshot,
      }));
      const boundary = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
      let firstSettled = false;
      let readsAtSettlement = 0;
      let operationsBeforeNextInput: readonly string[] = [];
      const admitted: string[] = [];
      const execution = productionExecution({
        enqueue: async request => {
          if (admitted.length === 1) {
            expect(firstSettled).toBe(true);
            expect(boundary.rows().filter(row => row.index.lifecycle === 'completed')).toHaveLength(1);
            operationsBeforeNextInput = boundary.operations().slice(readsAtSettlement);
          }
          const localId = deriveWorkflowSessionInputLocalIdV2(request.workflow);
          admitted.push(localId);
          return { status: 'accepted', localId };
        },
        observe: async ({ sessionId, localId }) => {
          if (admitted.length === 1) {
            firstSettled = true;
            readsAtSettlement = boundary.calls.length;
          }
          return { ok: true, sessionId, localId, result: { kind: 'final_text', text: 'done' } };
        },
      });
      const coordinate = createProductionWorkflowRunCoordinator({ token: 'token', accountId, machineId, storage: boundary, execution,
        resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' }),
        resolveAccountEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
        isAcceptedAuthorizationCurrent: async () => true,
        workspaceScm: { realizeWorktree: async () => { throw new Error('unexpected worktree'); },
          inspectLocation: async () => null, verifyRecordedWorkspace: async () => 'available' },
      });
      const startedAt = Date.now();
      // Never advance the fake clock: any interval-dependent handoff cannot complete.
      await expect(coordinate({ runId, attempt: 0, expectedRevision: 0, acceptedEnvelope,
        accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null } })).resolves.toMatchObject({ state: 'succeeded' });
      expect(new Set(admitted).size).toBe(2);
      expect(boundary.rows().filter(row => row.index.lifecycle === 'completed')).toHaveLength(3);
      expect(Date.now()).toBe(startedAt);
      expect(timerFires).toBe(0);
      expect(interval).not.toHaveBeenCalled();
      // The next intent carries its resolved input; no separate input fact and
      // corresponding root projection round trips precede Session admission.
      // This claim created the root and already knows its admitted slots.
      expect(operationsBeforeNextInput).not.toContain('invocations.current');
      expect(operationsBeforeNextInput.length).toBeLessThanOrEqual(11);
      // Home's transition owns the unsettled-custody check: settlement sends
      // no separate unsettled-invocation read and asks Home to settle when clear.
      const transitionAt = boundary.calls.findIndex(call => call.operation === 'transition' && call.state === 'succeeded');
      const lastFactAt = boundary.calls.map(call => call.operation).lastIndexOf('invocations.fact', transitionAt);
      expect(boundary.calls.slice(lastFactAt + 1, transitionAt).filter(call => call.operation === 'invocations.list'
        && Array.isArray(call.lifecycles) && call.lifecycles.includes('waiting_for_review'))).toEqual([]);
      expect(boundary.calls[transitionAt]).toMatchObject({ settleCustodyWhenClear: true });
      expect(boundary.calls[transitionAt]).not.toHaveProperty('custodyState');
      expect(boundary.run().workflowCustodyState).toBe('settled');
      console.info('FIN-HANDOFF-COST', JSON.stringify({ timerFires, intervalInstalls: interval.mock.calls.length, invocationsStarted: admitted.length,
        deadlineDelaysMs: timeout.mock.calls.map(([, delay]) => delay),
        storageOperations: boundary.calls.length, operationsFromFirstResultToNextInput: operationsBeforeNextInput }));
      expect(boundary.calls.filter(call => call.operation === 'invocations.fact' && call.lifecycle === 'completed'
        && call.frontier !== undefined)).toHaveLength(2);
      expect(boundary.calls.filter(call => call.operation === 'transition' && call.state === 'running')).toEqual([]);
    } finally {
      timeout.mockRestore();
      interval.mockRestore();
      vi.useRealTimers();
    }
  });

  it('routes inherited Agents to separate parallel lane Sessions and one sequential item Session', async () => {
    const { resolveWorkflowBodyConversationSummary } = await import('../../../../ui/sources/sync/domains/workflows/workflowAuthoring');
    const parallel = { kind: 'parallel' as const, id: 'lanes', failurePolicy: 'fail_stop' as const,
      branches: [{ id: 'first', blocks: [{ ...onlyStep, id: 'first-agent' }] },
        { id: 'second', blocks: [{ ...onlyStep, id: 'second-agent' }] }] };
    const sequential = { kind: 'loop' as const, id: 'items', repetition: { kind: 'items' as const,
      items: { kind: 'literal' as const, value: ['first', 'second'] }, execution: 'sequential' as const,
      failurePolicy: 'fail_stop' as const }, body: [{ ...onlyStep, id: 'item-agent' }] };
    const agentTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } };
    const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: { agentTarget }, blocks: [parallel, sequential] };
    const accountCurrentness = { mode: 'plain', version: 1, contentKeyFingerprint: null } as const;
    const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition,
      context: { source: { kind: 'inline' }, inputs: {}, machineId, executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } },
        origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
      admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true } });
    if (!accepted.ok) throw new Error(accepted.error.code);
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: accepted.snapshot,
    }));
    const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
    const sessions = new Map<string, { sessionId: string; machineId: string; directory: string;
      agentTarget: typeof agentTarget; origin: { kind: 'run_step'; runId: string }; workDepth: number }>();
    const coordinate = createProductionWorkflowRunCoordinator({ token: 'token', accountId, machineId, storage,
      execution: { ...productionExecution({
        enqueue: async request => ({ status: 'accepted', localId: deriveWorkflowSessionInputLocalIdV2(request.workflow) }),
        observe: async ({ sessionId, localId }) => ({ ok: true, sessionId, localId, result: { kind: 'final_text', text: 'done' } }),
      }),
        resolveExistingSessionConversation: async ({ sessionId }) => sessions.get(sessionId) ?? null,
        sessionStartup: async ({ request }) => {
          if (request.originKind !== 'run_step') throw new Error('expected_workflow_session_origin');
          const sessionId = `conversation-session-${sessions.size + 1}`;
          sessions.set(sessionId, { sessionId, machineId, directory: '/repo', agentTarget,
            origin: { kind: 'run_step', runId: request.originRunId }, workDepth: 1 });
          return { sessionId };
        },
        action: { executor: createActionExecutor(createUnavailableActionTransportDeps()),
          buildContext: async execution => buildWorkflowActionContext(execution),
          observeRun: async () => { throw new Error('unexpected child Run'); } } },
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation' }),
      resolveAccountEncryption: async () => ({ kind: 'available', witness: accountCurrentness }),
      isAcceptedAuthorizationCurrent: async () => true,
      workspaceScm: { inspectLocation: async () => null, verifyRecordedWorkspace: async () => 'available' },
    });
    await expect(coordinate({ runId, attempt: 0, expectedRevision: storage.run().revision, acceptedEnvelope, accountCurrentness }))
      .resolves.toMatchObject({ state: 'succeeded' });
    const steps = storage.rows().flatMap(({ index, contentEnvelope }) => {
      const row = openWorkflowProgressStoredEnvelopeV1({ mode: 'plain', envelope: parseWorkflowStoredContentEnvelopeV1(contentEnvelope),
        binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: index.id,
          sequence: index.sequence, parentRecordId: index.parentRecordId, memberOrdinal: index.memberOrdinal, attempt: index.attempt } });
      if (row.kind !== 'available' || row.content.execution?.kind !== 'session') return [];
      return [{ blockId: row.content.invocationPath.blockId, sessionId: row.content.execution.sessionId }];
    });
    const lanes = steps.filter(row => row.blockId === 'first-agent' || row.blockId === 'second-agent').map(row => row.sessionId);
    const items = steps.filter(row => row.blockId === 'item-agent').map(row => row.sessionId);
    expect(lanes).toHaveLength(2);
    expect(items).toHaveLength(2);
    expect(new Set(lanes).size).toBe(2);
    expect(new Set(items).size).toBe(1);
    expect(new Set([...lanes, ...items]).size).toBe(3);
    expect(resolveWorkflowBodyConversationSummary({ defaults: definition.defaults }, parallel)).toBe('separate');
    expect(resolveWorkflowBodyConversationSummary({ defaults: definition.defaults }, sequential)).toBe('shared');
  });

  it('publishes authored step counts and completed parallel items rather than admission cursors', async () => {
    const authored: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } },
      conversation: { kind: 'existing_session', sessionId: 'session-1', machineId },
    }, blocks: [onlyStep, { kind: 'if', id: 'conditional',
      when: { kind: 'exists', value: { kind: 'literal', value: true } }, otherwise: [],
      then: [{ kind: 'loop', id: 'empty', repetition: { kind: 'count', count: { kind: 'literal', value: 0 } }, body: [{ ...onlyStep, id: 'unused' }, { ...onlyStep, id: 'also-unused' }] }] },
      { kind: 'loop', id: 'batch', repetition: { kind: 'items', items: { kind: 'literal', value: ['slow', 'fast', 'third'] },
        execution: 'parallel', maxConcurrent: 2, failurePolicy: 'collect_outcomes' }, body: [{ ...onlyStep, id: 'item' }] }] };
    const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition: authored,
      context: { source: { kind: 'inline' }, inputs: {}, machineId, executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } },
        origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
      admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true } });
    if (!accepted.ok) throw new Error(accepted.error.code);
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: accepted.snapshot,
    }));
    const boundary = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
    const openedRoot = () => {
      const row = boundary.rows().find((row) => row.index.parentRecordId === null);
      if (!row) throw new Error('root_missing');
      return openWorkflowProgressStoredEnvelopeV1({ mode: 'plain', envelope: parseWorkflowStoredContentEnvelopeV1(row.contentEnvelope),
        binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: row.index.id,
          sequence: row.index.sequence, parentRecordId: row.index.parentRecordId, memberOrdinal: row.index.memberOrdinal, attempt: row.index.attempt } });
    };
    let releaseSlow: (() => void) | undefined;
    const slow = new Promise<void>((resolve) => { releaseSlow = resolve; });
    const observed: unknown[] = [];
    let item = 0;
    const execution = productionExecution({
      enqueue: async request => ({ status: 'accepted', localId: deriveWorkflowSessionInputLocalIdV2(request.workflow) }),
      observe: async ({ sessionId, localId }) => {
        const opened = openedRoot();
        observed.push(opened.kind === 'available' ? Reflect.get(opened.content, 'stepProgress') : opened.kind);
        const ordinal = item++;
        if (ordinal === 1) await slow;
        if (ordinal === 3) releaseSlow?.();
        return { ok: true, sessionId, localId, result: { kind: 'final_text', text: 'done' } };
      },
    });
    const coordinate = createProductionWorkflowRunCoordinator({ token: 'token', accountId, machineId, storage: boundary, execution,
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' }),
      resolveAccountEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      isAcceptedAuthorizationCurrent: async () => true,
      workspaceScm: { realizeWorktree: async () => { throw new Error('unexpected worktree'); },
        inspectLocation: async () => null, verifyRecordedWorkspace: async () => 'available' },
    });
    await expect(coordinate({ runId, attempt: 0, expectedRevision: 0, acceptedEnvelope,
      accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null } })).resolves.toMatchObject({ state: 'succeeded' });
    expect(observed[0]).toMatchObject({ completed: 0, total: 4 });
    expect(observed[3]).toMatchObject({ completed: 1, skipped: 2, total: 4, currentLoop: { completed: 1, total: 3 } });
    expect(openedRoot()).toMatchObject({ kind: 'available', content: { stepProgress: { completed: 2, skipped: 2, total: 4 } } });
  });

  it.each(['item', 'aggregate'] as const)('retains completed loop progress when Stop races the %s publication', async stopAt => {
    const authored: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'loop', id: 'batch',
      repetition: { kind: 'items', items: { kind: 'literal', value: ['first', 'second'] },
        execution: 'sequential', failurePolicy: 'collect_outcomes' },
      body: [{ kind: 'action', id: 'inventory', actionId: 'machines.list', input: {} }] }] };
    const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition: authored,
      context: { source: { kind: 'inline' }, inputs: {}, machineId, executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } },
        origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
      admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true,
        readActionContract: async id => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))) } });
    if (!accepted.ok) throw new Error(accepted.error.code);
    const { acceptedEnvelope, displayEnvelope } = sealWorkflowRunAcceptedEnvelopesV1({
      mode: 'plain', accountId, runId, acceptedSnapshot: accepted.snapshot,
    });
    const boundary = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope, displayEnvelope });
    const open = (row: NonNullable<ReturnType<typeof boundary.rowById>>) => openWorkflowProgressStoredEnvelopeV1({
      mode: 'plain', envelope: parseWorkflowStoredContentEnvelopeV1(row.contentEnvelope),
      binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: row.index.id, sequence: row.index.sequence,
        parentRecordId: row.index.parentRecordId, memberOrdinal: row.index.memberOrdinal, attempt: row.index.attempt },
    });
    let stopped = false;
    const storage: typeof boundary = { ...boundary, execute: async (operation, options) => {
      const result = await boundary.execute(operation, options);
      if (!stopped && operation.operation === 'invocations.fact') {
        const opened = open(boundary.rowById(operation.invocationId)!);
        if (opened.kind === 'available' && (stopAt === 'item'
          ? operation.lifecycle === 'completed' && opened.content.frame?.source.kind === 'item'
          : opened.content.stepProgress?.currentLoop?.completed === 1)) {
          stopped = true;
          boundary.requestControl('cancel_requested');
        }
      }
      return result;
    } };
    const executor = createActionExecutor({ machinesList: async () => ({ items: [] }) });
    const coordinate = createProductionWorkflowRunCoordinator({ token: 'token', accountId, machineId, storage,
      execution: { ...productionExecution(), action: { executor,
        buildContext: async () => ({ surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' }),
        observeRun: async () => { throw new Error('unexpected run observation'); } } },
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' }),
      resolveAccountEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      isAcceptedAuthorizationCurrent: async () => true,
      workspaceScm: { realizeWorktree: async () => { throw new Error('unexpected worktree'); },
        inspectLocation: async () => null, verifyRecordedWorkspace: async () => 'available' },
    });
    await expect(coordinate({ runId, attempt: 0, expectedRevision: 0, acceptedEnvelope,
      accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null } })).resolves.toMatchObject({ state: 'cancelled' });
    expect(stopped).toBe(true);
    const items = boundary.rows().filter(row => {
      const opened = open(row);
      return opened.kind === 'available' && opened.content.frame?.source.kind === 'item';
    });
    expect(items.filter(row => row.index.lifecycle === 'completed')).toHaveLength(1);
    const root = boundary.rows().find(row => row.index.parentRecordId === null)!;
    expect(root.index.lifecycle).toBe('cancelled');
    expect(open(root)).toMatchObject({ kind: 'available', content: { stepProgress: {
      completed: 0, total: 1, currentLoop: { completed: 1, total: 2 },
    } } });
    const loop = boundary.rows().find(row => row.index.parentRecordId === root.index.id)!;
    expect(loop.index.lifecycle).toBe('cancelled');
    expect(open(loop)).toMatchObject({ kind: 'available', content: { loopProgress: { completed: 1, total: 2 } } });
    const owner = createWorkflowAccountRunActionOwner({ resolveAccountId: async () => accountId,
      storage: boundary, definitions: { get: async () => { throw new Error('unexpected definition read'); } },
      resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      normalizeAbsolutePath: directory => directory.startsWith('/') ? directory : null,
      randomBytes: () => { throw new Error('unexpected key creation'); },
    });
    const listed = WorkflowActionOutputSchemasV1['workflow.run.list'].parse(
      await owner.execute({ actionId: 'workflow.run.list', input: {}, context: {} }));
    expect(listed.runs[0]).toMatchObject({ state: 'cancelled', stepProgress: {
      completed: 0, total: 1, currentLoop: { completed: 1, total: 2 },
    } });
  });

  it('settles a late child without republishing immutable cancelled root and loop aggregates', async () => {
    const rootId = 'cancelled-projection-root';
    const loopId = 'cancelled-projection-loop';
    const childId = 'late-cancelled-item';
    const authored: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'loop', id: 'batch',
      repetition: { kind: 'items', items: { kind: 'literal', value: [1] }, execution: 'parallel', failurePolicy: 'collect_outcomes' }, body: [onlyStep] }] };
    const checkpoint = { kind: 'happier.workflow-checkpoint.v1' as const, rootRecordId: rootId,
      nextSequence: '3', frontier: { nextBlockOrdinal: 0, paused: false } };
    const checkpointEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'checkpoint', accountId, runId }, checkpoint }));
    const seal = (id: string, sequence: string, parentRecordId: string | null, progress: WorkflowProgressEnvelopeV1) =>
      serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
        binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: id, sequence, parentRecordId, memberOrdinal: '0', attempt: '0' }, progress }));
    const boundary = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope: 'opaque-accepted' });
    await boundary.execute({ operation: 'initialize', runId, expectedRevision: 0, checkpointEnvelope,
      rootInvocation: { id: rootId, contentEnvelope: seal(rootId, '0', null, { kind: 'happier.workflow-progress.v1', blockKind: 'root',
        invocationPath: { blockId: '$root', scope: [] }, attempt: '0', logicalInvocationRecordId: rootId }) } });
    await boundary.execute({ operation: 'invocations.admit', runId, expectedRevision: boundary.run().revision, checkpointEnvelope, invocations: [
      { id: loopId, sequence: '1', parentRecordId: rootId, memberOrdinal: '0', lifecycle: 'running',
        contentEnvelope: seal(loopId, '1', rootId, { kind: 'happier.workflow-progress.v1', blockKind: 'loop',
          invocationPath: { blockId: 'batch', scope: [] }, attempt: '0', logicalInvocationRecordId: loopId,
          container: { kind: 'loop', mode: 'items', source: { kind: 'definition', reference: { kind: 'literal', value: [1] } }, itemCount: '1', nextMemberIndex: '1', nextBodyBlockOrdinal: '0' } }) },
      { id: childId, sequence: '2', parentRecordId: loopId, memberOrdinal: '0', lifecycle: 'running',
        contentEnvelope: seal(childId, '2', loopId, { kind: 'happier.workflow-progress.v1', blockKind: 'loop',
          invocationPath: { blockId: 'batch', scope: [{ kind: 'iteration', blockId: 'batch', index: 0 }] }, attempt: '0', logicalInvocationRecordId: childId,
          frame: { ownerBlockId: 'batch', source: { kind: 'item', index: '0' } }, container: { kind: 'body', nextBlockOrdinal: '0' } }) },
    ] });
    boundary.requestControl('cancel_requested');
    for (const id of [rootId, loopId]) {
      const row = boundary.rowById(id)!;
      await boundary.execute({ operation: 'invocations.fact', runId, parentAttempt: 0, invocationId: id, invocationAttempt: '0',
        expectedLifecycle: row.index.lifecycle, expectedContentRevision: row.index.contentRevision, lifecycle: 'cancelled', contentEnvelope: row.contentEnvelope });
    }
    const terminalContent = [rootId, loopId].map(id => boundary.rowById(id)!.contentEnvelope);
    const store = await DurableWorkflowCoordinatorStore.load({ accountId, runId, parentAttempt: 0, storage: boundary, checkpoint,
      revision: boundary.run().revision, rootRecordId: rootId, authoredDefinition: authored,
      encryption: { witness: { mode: 'plain', version: 1, contentKeyFingerprint: null }, runCrypto: { mode: 'plain' } } });
    await store.readByLogicalInvocation(loopId);
    const child = await store.readByLogicalInvocation(childId);
    if (!child) throw new Error('late_child_missing');
    const beforeSettlement = boundary.calls.length;
    await expect(store.commitFact({ key: child.key, lifecycle: 'cancelled' })).resolves.toMatchObject({ lifecycle: 'cancelled' });
    await store.refreshStepProgress();
    expect(boundary.rowById(childId)?.index.lifecycle).toBe('cancelled');
    expect([rootId, loopId].map(id => boundary.rowById(id)!.contentEnvelope)).toEqual(terminalContent);
    expect(boundary.calls.slice(beforeSettlement).filter(operation => operation.operation === 'invocations.fact')
      .map(operation => operation.invocationId)).toEqual([childId]);
  });

  it('counts only current loop-item attempts after reload and replacement', async () => {
    const rootId = 'projection-root';
    const loopId = 'projection-loop';
    const authored: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'loop', id: 'batch',
      repetition: { kind: 'items', items: { kind: 'literal', value: [1, 2] }, execution: 'parallel', failurePolicy: 'collect_outcomes' }, body: [onlyStep] }] };
    const boundary = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope: 'opaque-accepted' });
    const checkpoint = { kind: 'happier.workflow-checkpoint.v1' as const, rootRecordId: rootId,
      nextSequence: '5', frontier: { nextBlockOrdinal: 0, paused: false } };
    const checkpointEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'checkpoint', accountId, runId }, checkpoint }));
    const seal = (id: string, sequence: string, parentRecordId: string | null, memberOrdinal: string,
      progress: WorkflowProgressEnvelopeV1) => serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
        binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: id, sequence, parentRecordId, memberOrdinal, attempt: progress.attempt }, progress }));
    const rootEnvelope = seal(rootId, '0', null, '0', { kind: 'happier.workflow-progress.v1', blockKind: 'root',
      invocationPath: { blockId: '$root', scope: [] }, attempt: '0', logicalInvocationRecordId: rootId });
    await boundary.execute({ operation: 'initialize', runId, expectedRevision: 0, checkpointEnvelope,
      rootInvocation: { id: rootId, contentEnvelope: rootEnvelope } });
    const frame = (id: string, index: number, attempt = '0'): WorkflowProgressEnvelopeV1 => ({
      kind: 'happier.workflow-progress.v1', blockKind: 'loop', invocationPath: { blockId: 'batch', scope: [{ kind: 'iteration', blockId: 'batch', index }] },
      attempt, logicalInvocationRecordId: attempt === '0' ? id : 'item-old',
      ...(attempt === '0' ? {} : { previousAttemptRecordId: 'item-old' }),
      frame: { ownerBlockId: 'batch', source: { kind: 'item', index: String(index) } },
      container: { kind: 'body', nextBlockOrdinal: '1' },
    });
    await boundary.execute({ operation: 'invocations.admit', runId, expectedRevision: 1, checkpointEnvelope, invocations: [
      { id: loopId, sequence: '1', parentRecordId: rootId, memberOrdinal: '0', lifecycle: 'running',
        contentEnvelope: seal(loopId, '1', rootId, '0', { kind: 'happier.workflow-progress.v1', blockKind: 'loop',
          invocationPath: { blockId: 'batch', scope: [] }, attempt: '0', logicalInvocationRecordId: loopId,
          container: { kind: 'loop', mode: 'items', source: { kind: 'definition', reference: { kind: 'literal', value: [1, 2] } }, itemCount: '2', nextMemberIndex: '2', nextBodyBlockOrdinal: '0' } }) },
      { id: 'item-old', sequence: '2', parentRecordId: loopId, memberOrdinal: '0', lifecycle: 'completed', contentEnvelope: seal('item-old', '2', loopId, '0', frame('item-old', 0)) },
      { id: 'item-other', sequence: '3', parentRecordId: loopId, memberOrdinal: '1', lifecycle: 'pending', contentEnvelope: seal('item-other', '3', loopId, '1', frame('item-other', 1)) },
    ] });
    const store = await DurableWorkflowCoordinatorStore.load({ accountId, runId, parentAttempt: 0, storage: boundary, checkpoint,
      revision: boundary.run().revision, rootRecordId: rootId, authoredDefinition: authored,
      encryption: { witness: { mode: 'plain', version: 1, contentKeyFingerprint: null }, runCrypto: { mode: 'plain' } } });
    const progress = () => openWorkflowProgressStoredEnvelopeV1({ mode: 'plain', envelope: parseWorkflowStoredContentEnvelopeV1(boundary.rowById(rootId)?.contentEnvelope),
      binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: rootId, sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0' } });
    await store.refreshStepProgress();
    expect(progress()).toMatchObject({ kind: 'available', content: { stepProgress: { completed: 0, total: 1, currentLoop: { completed: 1, total: 2 } } } });
    await boundary.execute({ operation: 'invocations.admit', runId, expectedRevision: boundary.run().revision, checkpointEnvelope,
      invocations: [{ id: 'item-new', sequence: '4', parentRecordId: loopId, memberOrdinal: '0', lifecycle: 'running',
        contentEnvelope: seal('item-new', '4', loopId, '0', frame('item-new', 0, '1')) }] });
    // Seed a persisted newer attempt at the HTTP/database boundary, not inside the projector.
    boundary.rowById('item-new')!.index.attempt = '1';
    const replacement = await store.readByLogicalInvocation('item-new');
    if (!replacement) throw new Error('replacement_missing');
    await store.refreshStepProgress();
    expect(progress()).toMatchObject({ kind: 'available', content: { stepProgress: { completed: 0, total: 1, currentLoop: { completed: 0, total: 2 } } } });
    await store.commitFact({ key: replacement.key, lifecycle: 'completed' });
    expect(progress()).toMatchObject({ kind: 'available', content: { stepProgress: { completed: 0, total: 1, currentLoop: { completed: 1, total: 2 } } } });
    const openRow = (id: string) => {
      const row = boundary.rowById(id)!;
      return openWorkflowProgressStoredEnvelopeV1({ mode: 'plain', envelope: parseWorkflowStoredContentEnvelopeV1(row.contentEnvelope),
        binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: id, sequence: row.index.sequence,
          parentRecordId: row.index.parentRecordId, memberOrdinal: row.index.memberOrdinal, attempt: row.index.attempt } });
    };
    const openedLoop = openRow(loopId);
    expect(openedLoop).toMatchObject({ kind: 'available', content: { loopProgress: { completed: 1, total: 2 } } });
    if (openedLoop.kind !== 'available') throw new Error('loop_progress_missing');
    // Reloading an already-running older occurrence does not invent its original start.
    expect(openedLoop.content.timing).toBeUndefined();
    // Terminal bookkeeping must not make a completed occurrence's duration grow.
    const running = await store.readByLogicalInvocation('item-other');
    if (!running) throw new Error('item_missing');
    const clock = vi.spyOn(Date, 'now');
    try {
      clock.mockReturnValue(Date.parse('2026-10-11T10:00:00.000Z'));
      await store.commitFact({ key: running.key, lifecycle: 'running' });
      clock.mockReturnValue(Date.parse('2026-10-11T10:01:00.000Z'));
      await store.commitFact({ key: running.key, lifecycle: 'waiting_for_review' });
      const held = openRow('item-other');
      expect(held).toMatchObject({ kind: 'available', content: { timing: { startedAt: '2026-10-11T10:00:00.000Z' } } });
      if (held.kind !== 'available') throw new Error('held_timing_missing');
      expect(held.content.timing).not.toHaveProperty('finishedAt');
      clock.mockReturnValue(Date.parse('2026-10-11T10:02:00.000Z'));
      await store.commitFact({ key: running.key, lifecycle: 'completed' });
      clock.mockReturnValue(Date.parse('2026-10-11T11:00:00.000Z'));
      await store.commitFact({ key: running.key, lifecycle: 'completed', interaction: {} });
      expect(openRow('item-other')).toMatchObject({ kind: 'available', content: { timing: {
        startedAt: '2026-10-11T10:00:00.000Z', finishedAt: '2026-10-11T10:02:00.000Z',
      } } });
    } finally { clock.mockRestore(); }
    await boundary.execute({ operation: 'invocations.admit', runId, expectedRevision: boundary.run().revision, checkpointEnvelope,
      invocations: [{ id: 'loop-recovered', sequence: '5', parentRecordId: rootId, memberOrdinal: '0', lifecycle: 'running',
        contentEnvelope: seal('loop-recovered', '5', rootId, '0', { kind: 'happier.workflow-progress.v1', blockKind: 'loop',
          invocationPath: { blockId: 'batch', scope: [] }, attempt: '1', logicalInvocationRecordId: loopId, previousAttemptRecordId: loopId,
          container: { kind: 'loop', mode: 'items', source: { kind: 'definition', reference: { kind: 'literal', value: [1, 2] } }, itemCount: '2', nextMemberIndex: '2', nextBodyBlockOrdinal: '0' } }) }] });
    boundary.rowById('loop-recovered')!.index.attempt = '1';
    await store.readByLogicalInvocation('loop-recovered');
    await store.refreshStepProgress();
    const inherited = await store.readByLogicalInvocation('item-other');
    if (!inherited) throw new Error('inherited_item_missing');
    await store.commitFact({ key: inherited.key, lifecycle: 'completed' });
    expect(progress()).toMatchObject({ kind: 'available', content: { stepProgress: { completed: 0, total: 1, currentLoop: { completed: 2, total: 2 } } } });
  });
  it.each(['session', 'detached_run'] as const)('renders each nested leaf with its frozen source-qualified role, and only a new conversation with the limits of its Workflow (%s)', async (childTarget) => {
    const target = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.test', localId: 'test' } };
    const retained = { kind: 'existing_session' as const, sessionId: 'session-1', machineId };
    const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: { agentTarget: target, conversation: retained },
      blocks: [onlyStep, { kind: 'workflow', id: 'nested', workflowRef: 'builtin:child', input: {} }] };
    const child: WorkflowDefinitionV1 = { ...definition, blocks: [onlyStep] };
    const role = (instructions: string): NonNullable<WorkflowMaterializedLeafV1['role']> => ({
      roleId: instructions, name: instructions, instructions: roleInstructionsFromTextV1(instructions), runsAs: { kind: 'session' },
      workspaceWrites: 'allow', secondOpinion: 'off', enabled: true,
    });
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: {
        startedBy: 'user', definition, authoredDefinition: definition, inputs: {}, workDepth: 0, metadata: null, machineId,
        executionTarget: { kind: 'session' }, source: { kind: 'inline' }, origin: { kind: 'direct' },
        workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } },
        authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default', callerLimits: { onlyTools: ['Read'] } },
        frozenChildren: { 'builtin:child': child }, materializedLeaves: [
          { authoredWorkspace: { kind: 'inherit' as const }, sourceKey: '$root', blockId: 'work', kind: 'step', selection: definition.defaults,
            executionTarget: { kind: 'session' }, role: role('Root role only') },
          { authoredWorkspace: { kind: 'inherit' as const }, sourceKey: '$root', blockId: 'nested', kind: 'workflow', selection: definition.defaults,
            executionTarget: { kind: 'session' }, childRef: 'builtin:child' },
          { authoredWorkspace: { kind: 'inherit' as const }, sourceKey: 'builtin:child', blockId: 'work', kind: 'step',
            selection: childTarget === 'session' ? child.defaults : { agentTarget: target, permissionMode: 'default', conversation: { kind: 'fresh' } },
            executionTarget: { kind: childTarget }, role: role('Child role only') },
        ],
      },
    }));
    const boundary = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
    const sent: string[] = [];
    const execution = productionExecution({
      enqueue: async request => { sent.push(request.text); return { status: 'accepted', localId: deriveWorkflowSessionInputLocalIdV2(request.workflow) }; },
      observe: async ({ sessionId, localId }) => ({ ok: true, sessionId, localId, result: { kind: 'final_text', text: 'done' } }),
    });
    // The native start is replaced: it records what the new Run is told, then refuses.
    vi.mocked(execution.detachedRun.actionExecutor.execute).mockImplementation(async (_actionId, input) => {
      sent.push(String((input as { instructions?: unknown }).instructions));
      return { ok: false as const, errorCode: 'unused', error: 'unused' };
    });
    const coordinate = createProductionWorkflowRunCoordinator({ token: 'token', accountId, machineId,
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' }),
      resolveAccountEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      isAcceptedAuthorizationCurrent: async () => true, storage: boundary, onCommittedTransition: vi.fn(), execution,
      workspaceScm: { realizeWorktree: async () => { throw new Error('unexpected worktree'); },
        inspectLocation: async () => null, verifyRecordedWorkspace: async () => 'available' },
    });
    await expect(coordinate({ runId, attempt: 0, expectedRevision: 0, acceptedEnvelope,
      accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }))
      .resolves.toMatchObject({ state: childTarget === 'session' ? 'succeeded' : 'outcome_uncertain' });
    expect(sent).toHaveLength(2);
    expect(sent.map(text => text.includes('only these tools: Read'))).toEqual([false, childTarget === 'detached_run']);
    expect(sent[0]).toContain('Root role only');
    expect(sent[1]).toContain('Child role only');
    expect(sent[1]).not.toContain('Root role only');
  });
  it.each(['existing_session', 'fresh'] as const)('continues a Session with its original caller limits (%s)', async kind => {
    const accountCurrentness = { mode: 'plain', version: 1, contentKeyFingerprint: null } as const;
    const sessionId = kind === 'fresh' ? 'run-session' : 'retained-session';
    const agentTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } };
    const first = { agentTarget, conversation: kind === 'fresh' ? { kind } : { kind, sessionId, machineId } } as const;
    const second = { agentTarget, conversation: { kind: 'from_step', producer: { blockId: onlyStep.id, scope: { kind: 'current' } } } } as const;
    const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {}, blocks: [
      { ...onlyStep, execution: first }, { ...onlyStep, id: 'continue', execution: second },
    ] };
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: {
        startedBy: 'user', definition, authoredDefinition: definition, inputs: {}, workDepth: 0, metadata: null, machineId,
        executionTarget: { kind: 'session' }, source: { kind: 'inline' }, origin: { kind: 'direct' },
        workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } },
        authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default', callerLimits: { onlyTools: ['Read'] } },
        frozenChildren: {},
        materializedLeaves: definition.blocks.map((block, index) => ({
          authoredWorkspace: { kind: 'inherit' }, sourceKey: '$root', blockId: block.id, kind: 'step',
          selection: index === 0 ? first : second, executionTarget: { kind: 'session' },
        })),
      },
    }));
    const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
    const sent: { sessionId: string; text: string }[] = [];
    let creationOrigin: import('@happier-dev/protocol').SessionAwarenessOriginV1 | undefined;
    const coordinate = createProductionWorkflowRunCoordinator({ token: 'token', accountId, machineId, storage,
      execution: { ...productionExecution({
        enqueue: async request => {
          sent.push({ sessionId: request.sessionId, text: request.text });
          return { status: 'accepted', localId: deriveWorkflowSessionInputLocalIdV2(request.workflow) };
        },
        observe: async ({ sessionId, localId }) => ({ ok: true, sessionId, localId, result: { kind: 'final_text', text: 'done' } }),
      }),
      resolveExistingSessionConversation: async ({ sessionId: opened }) => ({ sessionId: opened, machineId, directory: '/repo', agentTarget,
        ...(creationOrigin ? { origin: creationOrigin, workDepth: 1 } : {}) }),
      sessionStartup: async ({ request }) => {
        if (request.originKind === 'run_step') creationOrigin = { kind: 'run_step', runId: request.originRunId };
        return { sessionId };
      }, action: { executor: createActionExecutor(createUnavailableActionTransportDeps()),
        buildContext: async execution => buildWorkflowActionContext(execution),
        observeRun: async () => { throw new Error('unexpected child Run'); } },
      },
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation' }),
      resolveAccountEncryption: async () => ({ kind: 'available', witness: accountCurrentness }),
      isAcceptedAuthorizationCurrent: async () => true,
      workspaceScm: { inspectLocation: async () => null, verifyRecordedWorkspace: async () => 'available' },
    });
    await expect(coordinate({ runId, attempt: 0, expectedRevision: 0, acceptedEnvelope, accountCurrentness }))
      .resolves.toMatchObject({ state: 'succeeded' });
    expect(sent.map(request => request.sessionId)).toEqual([sessionId, sessionId]);
    expect(sent.map(request => request.text.includes('only these tools: Read'))).toEqual([kind === 'fresh', kind === 'fresh']);
  });
  it('accepts the same origin input after sealed durable reload regardless of correspondence field order', async () => {
    const rootId = 'root-origin-reload';
    const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct', originSessionId: 'origin' }, acceptedEnvelope: 'accepted' });
    const rootEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: rootId,
        sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0' },
      progress: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId: '$root', scope: [] },
        blockKind: 'root', attempt: '0', logicalInvocationRecordId: rootId } }));
    await storage.execute({ operation: 'initialize', runId, expectedRevision: 0, checkpointEnvelope: 'checkpoint',
      rootInvocation: { id: rootId, contentEnvelope: rootEnvelope } });
    const load = () => DurableWorkflowCoordinatorStore.load({ accountId, runId, parentAttempt: 0, rootRecordId: rootId,
      revision: storage.run().revision, storage,
      encryption: { witness: { mode: 'plain', version: 1, contentKeyFingerprint: null }, runCrypto: { mode: 'plain' } },
      checkpoint: { kind: 'happier.workflow-checkpoint.v1', rootRecordId: rootId, nextSequence: '2', frontier: { nextBlockOrdinal: 0, paused: false } },
    });
    const first = await load();
    const key = workflowInvocationKey({ runId, blockId: 'work', scope: [], attempt: 0 });
    await first.ensureIntent({ blockKind: 'step', key, recordId: 'origin-reload-leaf', runId, blockId: 'work', path: { blockId: 'work', scope: [] },
      memberOrdinal: '0', attempt: 0, acceptedAtMs: Date.now(), lifecycle: 'pending' });
    const correspondence = { kind: 'session' as const, sessionId: 'origin', localInputId: 'same-origin-input' };
    await first.commitFact({ key, lifecycle: 'admitting', execution: correspondence, input: { document: onlyStep.document, input: [] }, resultContract: onlyStep.result });
    const restored = await load();
    const executeStep = createWorkflowSessionStepExecutor({ credentials: { token: 'token', encryption: null },
      prepareConversation: async () => { throw new Error('must retain conversation'); },
      materializeConversation: async () => { throw new Error('must not create conversation'); },

      sessionInput: { enqueue: async () => { throw new Error('must not enqueue'); },
        observe: async ({ sessionId, localId, onInputMaterialized }) => {
          await onInputMaterialized?.(2_000);
          return { ok: true, sessionId, localId, result: { kind: 'final_text', text: 'rejoined origin result' } };
        } },
    });
    const coordinator = createWorkflowCoordinator({ store: restored, rootInvocationRecordId: rootId, executeStep,
      resolveWorkspace: async () => ({ ok: true, workspace: { machineId, directory: '/repo', checkoutRootPath: '/repo' } }) });
    await expect(coordinator.run({ runId, inputs: {}, originSessionId: 'origin', executionTarget: { kind: 'session' },
      authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' },
      definition: { version: 1, inputs: [], defaults: {}, blocks: [{ ...onlyStep, execution: { conversation: { kind: 'origin_session' } } }] } }))
      .resolves.toMatchObject({ state: 'succeeded' });
    expect(restored.read(key)).toMatchObject({ lifecycle: 'completed', result: 'rejoined origin result', execution: correspondence });
  });

  it.each(['acknowledged', 'delayed_response', 'lost_response'] as const)('adopts attention revisions so approval, sibling allocation and frontier completion keep the same claim (%s)', async (responseKind) => {
    const rootId = 'root-attention-claim';
    const rootEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: rootId,
        sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0' },
      progress: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId: '$root', scope: [] },
        blockKind: 'root', attempt: '0', logicalInvocationRecordId: rootId },
    }));
    const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope: 'accepted' });
    await storage.execute({ operation: 'initialize', runId, expectedRevision: 0, checkpointEnvelope: 'checkpoint',
      rootInvocation: { id: rootId, contentEnvelope: rootEnvelope } });
    let releaseResponse = () => {};
    let reportApplied = () => {};
    const applied = new Promise<void>(resolve => { reportApplied = resolve; });
    const responseReleased = new Promise<void>(resolve => { releaseResponse = resolve; });
    // The HTTP boundary can apply an attention fact before its response reaches the worker.
    const delayedStorage = { execute: async (operation: WorkflowRunStorageOperation) => {
      const result = await storage.execute(operation);
      if (operation.operation === 'invocations.fact' && operation.lifecycle === 'waiting_for_approval') {
        reportApplied();
        if (responseKind === 'delayed_response') await responseReleased;
        if (responseKind === 'lost_response') throw new Error('lost_attention_response');
      }
      return result;
    } };
    const store = await DurableWorkflowCoordinatorStore.load({ accountId, runId, parentAttempt: 0,
      rootRecordId: rootId, revision: storage.run().revision, storage: delayedStorage,
      encryption: { witness: { mode: 'plain', version: 1, contentKeyFingerprint: null }, runCrypto: { mode: 'plain' } },
      checkpoint: { kind: 'happier.workflow-checkpoint.v1', rootRecordId: rootId, nextSequence: '1',
        frontier: { nextBlockOrdinal: 0, paused: false } },
    });
    const key = workflowInvocationKey({ runId, blockId: 'work', scope: [], attempt: 0 });
    await store.ensureIntent({ blockKind: 'step', key, recordId: 'approval-leaf', runId, blockId: 'work', path: { blockId: 'work', scope: [] },
      memberOrdinal: '0', attempt: 0, acceptedAtMs: Date.now(), lifecycle: 'pending' });
    await store.readCurrent({ runId, blockId: 'sibling', scope: [], memberOrdinal: '1' });
    const attention = store.commitFact({ key, lifecycle: 'waiting_for_approval' });
    await applied;
    if (responseKind !== 'delayed_response') await attention;
    try {
      await store.ensureIntent({ blockKind: 'step', key: workflowInvocationKey({ runId, blockId: 'sibling', scope: [], attempt: 0 }),
        recordId: 'sibling-leaf', runId, blockId: 'sibling', path: { blockId: 'sibling', scope: [] },
        memberOrdinal: '1', attempt: 0, acceptedAtMs: Date.now(), lifecycle: 'pending' });
    } finally {
      releaseResponse();
      await attention;
    }
    expect(store.revision).toBe(storage.run().revision);
    await store.commitFact({ key, lifecycle: 'running' });
    await store.commitFact({ key, lifecycle: 'completed', result: 'approved result' });
    await expect(store.commitFrontier({ nextBlockOrdinal: 1 })).resolves.toBeUndefined();
    expect(store.readFrontier().nextBlockOrdinal).toBe(1);
    expect(store.revision).toBe(storage.run().revision);
  });

  it('refreshes input and numeric conditions from the frozen origin through nested loop frames', async () => {
    const frozenOriginId = 'c123456789012345678901234';
    const continuedSessionId = 'c987654321098765432109876';
    const callerOriginId = 'c111111111111111111111111';
    const authored: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } },
      conversation: { kind: 'existing_session', sessionId: continuedSessionId, machineId },
    }, blocks: [{ kind: 'loop', id: 'rounds', repetition: { kind: 'count', count: { kind: 'literal', value: 2 } },
      body: [{ kind: 'if', id: 'budget',
        when: { kind: 'compare', operator: 'lt',
          left: { kind: 'session_context_field', field: 'usage.tokensUsed' },
          right: { kind: 'session_context_field', field: 'goal.tokenBudget' },
        },
        then: [{ ...onlyStep, input: [{ kind: 'session_context', recentTurns: 0 }] }], otherwise: [],
      }],
    }] };
    const materialized = await materializeWorkflowAcceptedSnapshotV1({ definition: authored,
      admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true },
      context: { source: { kind: 'inline' }, origin: { kind: 'direct', originSessionId: frozenOriginId },
        inputs: {}, machineId, executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } },
        authorization: { principal: { kind: 'host' } },
      },
    });
    if (!materialized.ok) throw new Error(materialized.error.code);
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: materialized.snapshot,
    }));
    const boundary = createWorkflowRunStorageTestkit({ runId, machineId,
      origin: { kind: 'direct', originSessionId: frozenOriginId }, acceptedEnvelope });
    const credentials = { token: 'token', encryption: null } as const;
    let accountedTokens = 3;
    const sentInputs: string[] = [];
    const metadataReads: string[] = [];
    const readinessGet = vi.mocked(axios.get).getMockImplementation()!;
    const get = vi.spyOn(axios, 'get').mockImplementation(async (url) => {
      const path = String(url);
      if (path.endsWith(`/v1/machines/${machineId}`)) return readinessGet(url);
      if (path.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
        mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
      } };
      const sessionId = path.includes(`/v2/sessions/${frozenOriginId}`) ? frozenOriginId
        : path.includes(`/v2/sessions/${continuedSessionId}`) ? continuedSessionId : undefined;
      if (!sessionId) throw new Error(`unexpected Session metadata lookup: ${path}`);
      metadataReads.push(sessionId);
      return { status: 200, data: { session: { id: sessionId, seq: 0, createdAt: 0, updatedAt: 0,
        active: true, activeAt: 0, metadataVersion: 0, agentStateVersion: 0, agentState: null,
        dataEncryptionKey: null, encryptionMode: 'plain', metadata: JSON.stringify({ machineId, path: '/repo',
          claudeSessionId: 'native-session', runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} },
          sessionWorkStateV1: { v: 1, backendId: 'test', updatedAt: 10, primaryItemId: 'goal', items: [{
            id: 'goal', kind: 'goal', origin: 'happier', status: 'active', title: 'Frozen origin goal',
            updatedAt: 10, tokenBudget: 50, tokensUsed: 9999, startedAt: 5, createdAt: 1,
          }] },
        }),
      } } };
    });
    const post = vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
      expect(String(url)).toMatch(/\/v2\/usage\/query$/u);
      expect(body).toMatchObject({ filters: { sessionIds: [frozenOriginId] }, dateRange: { startMs: 5 } });
      return { status: 200, data: { v: 1, totals: { eventCount: 1,
        tokens: { input: accountedTokens, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: accountedTokens },
        cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' },
      } } };
    });
    try {
      const execution = productionExecution({
        enqueue: async (request) => {
          expect(request.sessionId).toBe(continuedSessionId);
          sentInputs.push(request.text);
          accountedTokens = 10;
          return { status: 'accepted', localId: deriveWorkflowSessionInputLocalIdV2(request.workflow) };
        },
        observe: async ({ sessionId, localId }) => ({ ok: true, sessionId, localId, result: { kind: 'final_text', text: 'done' } }),
      });
      const coordinate = createProductionWorkflowRunCoordinator({ token: 'token', accountId, machineId,
        resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' }),
        resolveAccountEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
        isAcceptedAuthorizationCurrent: async () => true, storage: boundary, onCommittedTransition: vi.fn(),
        execution: { ...execution, resolveExistingSessionConversation: async (identity) =>
          await resolveWorkflowSessionConversation({ credentials, ...identity }) },
        workspaceScm: { realizeWorktree: async () => { throw new Error('context does not create a worktree'); },
          inspectLocation: async () => null, verifyRecordedWorkspace: async () => 'available' },
      });
      await expect(coordinate({ runId, attempt: 0, expectedRevision: 0, acceptedEnvelope,
        scopeSessionId: callerOriginId, accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
      })).resolves.toMatchObject({ state: 'succeeded' });
      expect(sentInputs).toHaveLength(2);
      const capturedContexts = sentInputs.map(readPromptContext);
      expect(capturedContexts).toMatchObject([
        [{ reference: { kind: 'session_context' }, value: { usage: { kind: 'accounted', tokensUsed: 3 } } }],
        [{ reference: { kind: 'session_context' }, value: { usage: { kind: 'accounted', tokensUsed: 10 } } }],
      ]);
      for (const text of sentInputs) {
        expect(text).toContain('Frozen origin goal');
        expect(text).not.toContain('9999');
      }
      expect(metadataReads).toContain(frozenOriginId);
      expect(metadataReads).not.toContain(callerOriginId);
    } finally {
      get.mockRestore();
      post.mockRestore();
    }
  });

  it.each(['native_shared', 'retained_session'] as const)('preserves frozen authored omission for the root default worktree and nearest shared conversation owner with %s', async (scenario) => {
    const retainedSession = scenario === 'retained_session';
    const rootId = 'root-materialized-default';
    const rootKey = workflowInvocationKey({ runId, blockId: '$root', scope: [], attempt: 0 });
    const authored = { version: 1 as const, inputs: [], defaults: {
      agentTarget: { kind: 'agent' as const, identity: { pluginId: 'happier.agent.test', localId: 'test' } },
      conversation: retainedSession
        ? { kind: 'existing_session' as const, sessionId: 'retained-session', machineId }
        : { kind: 'shared_run' as const },
      workspace: { kind: 'new_worktree' as const, source: { kind: 'original' as const } },
    }, blocks: [{ kind: 'parallel' as const, id: 'parallel', maxConcurrent: 1, failurePolicy: 'fail_stop' as const, branches: [
      { id: 'inherited-branch', blocks: [{ ...onlyStep, id: 'inherited' }] },
      { id: 'explicit-branch', blocks: [{ ...onlyStep, id: 'explicit',
        ...(retainedSession ? {} : { execution: { conversation: { kind: 'shared_run' as const } } }) }] },
    ] }] };
    const materialized = await materializeWorkflowAcceptedSnapshotV1({ definition: authored,
      context: { source: { kind: 'automation', automationId: 'automation-1' }, inputs: {}, machineId,
        executionTarget: { kind: retainedSession ? 'session' : 'detached_run' },
        workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' }, originalCommittedRevision: 'a'.repeat(40) },
        authorization: { principal: { kind: 'host' } } },
      admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true },
    });
    expect(materialized).toMatchObject({ ok: true });
    if (!materialized.ok) throw new Error(materialized.error.code);
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: materialized.snapshot,
    }));
    const boundary = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'automation', automationId: 'automation-1' }, acceptedEnvelope });
    await boundary.execute({ operation: 'initialize', runId, expectedRevision: 0, checkpointEnvelope: 'checkpoint',
      rootInvocation: { id: rootId, contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
        mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: rootId,
          sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0' },
        progress: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId: '$root', scope: [] },
          blockKind: 'root', attempt: '0', logicalInvocationRecordId: rootId },
      })) } });
    const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId },
      envelope: parseWorkflowStoredContentEnvelopeV1(boundary.acceptedEnvelope()),
    });
    if (opened.kind !== 'available') throw new Error('accepted_snapshot_unavailable');
    const accepted = opened.content;
    const store = await DurableWorkflowCoordinatorStore.load({ accountId, runId, parentAttempt: 0,
      rootRecordId: rootId, revision: boundary.run().revision,
      encryption: { witness: { mode: 'plain', version: 1, contentKeyFingerprint: null }, runCrypto: { mode: 'plain' } },
      checkpoint: { kind: 'happier.workflow-checkpoint.v1', rootRecordId: rootId, nextSequence: '1', frontier: { nextBlockOrdinal: 0, paused: false } },
       storage: boundary,
    });
    await store.commitFact({ key: rootKey, lifecycle: 'running' });
    // Only SCM materialization/verification and agent execution cross external boundaries.
    const realizeWorktree = vi.fn(async (intent: WorkflowWorkspaceCreationIntentV1) => ({
      directory: `/worktrees/${intent.displayName}`, checkoutRootPath: `/worktrees/${intent.displayName}`, branchName: intent.displayName,
    }));
    const resolveWorkspace = createCoordinatorWorkspaceResolver({ store, projectWorkspace: accepted.workspaceTarget.project,
      originalCommittedRevision: accepted.workspaceTarget.originalCommittedRevision,
      scm: { realizeWorktree, inspectLocation: async () => null, verifyRecordedWorkspace: async () => 'available' },
    });
    const conversations = createProductionWorkflowConversationOwner({ machineId,
      createFreshConversation: async () => { throw new Error('unexpected_fresh_session'); },
      resolveSharedRunConversation: async () => null,
      resolveProducerConversation: async () => null,
      // Session metadata is reached over the authenticated server boundary.
      resolveExistingSessionConversation: async () => ({ sessionId: 'retained-session', machineId,
        directory: '/retained', agentTarget: authored.defaults.agentTarget }),
    });
    const coordinator = createWorkflowCoordinator({ store, rootInvocationRecordId: rootId,
      resolveWorkspace: async (params) => await resolveWorkspace(params),
      ...(retainedSession ? { prepareStep: async (params: Parameters<typeof conversations.prepare>[0]) => {
        const prepared = await conversations.prepare(params);
        return { ...(prepared.existing ? { conversationWorkspace: prepared.existing } : {}) };
      } } : {}),
      executeStep: async (params) => {
        const binding = params.conversationBinding;
        await params.beforeInputAdmission();
        if (retainedSession) await params.onInputAccepted({ kind: 'session', sessionId: 'retained-session', localInputId: params.step.id });
        else {
          if (binding?.kind !== 'shared') throw new Error('shared_binding_expected');
          await params.onInputAccepted({ kind: 'detached_run', runId: `native-${binding.scopeOwnerKey}`,
            localInputId: params.step.id, runtimeSelection: {} });
        }
        return { kind: 'completed', result: params.step.id };
      },
    });
    await expect(coordinator.run({ runId, definition: accepted.definition, inputs: accepted.inputs,
      executionTarget: accepted.executionTarget, authorization: accepted.authorization,
      materializedLeaves: accepted.materializedLeaves,
      authoredDefinition: accepted.authoredDefinition,
    })).resolves.toEqual({ state: 'succeeded' });
    const records = await Promise.all(boundary.rows().map(async (row) => await store.readByLogicalInvocation(row.index.id)));
    const inherited = records.find((record) => record?.blockId === 'inherited');
    const explicit = records.find((record) => record?.blockId === 'explicit');
    const inheritedBody = records.find((record) => record?.frame?.source.kind === 'branch' && record.frame.source.branchId === 'inherited-branch');
    const root = await store.readByLogicalInvocation(rootId);
    if (retainedSession) {
      expect(realizeWorktree).not.toHaveBeenCalled();
      expect(root?.workspace).toBeUndefined();
      for (const record of [inherited, explicit]) expect(record?.workspace).toEqual({ descriptor: {
        machineId, directory: '/retained', checkoutRootPath: '/retained',
      } });
      return;
    }
    expect(inheritedBody?.sharedConversationInvocationRecordId?.detached_run).toBe(inherited?.recordId);
    expect(root?.sharedConversationInvocationRecordId?.detached_run).toBe(explicit?.recordId);
    expect(realizeWorktree).toHaveBeenCalledOnce();
    expect(root?.workspace?.descriptor).toBeDefined();
    expect(inherited?.workspace).toEqual(root?.workspace);
    expect(explicit?.workspace).toEqual(root?.workspace);
  });

  it('records the visitor Always branch when Stop ends the live allocation', async () => {
    const { visitorExperimentRoundsV1 } = await import('@happier-dev/protocol/workflows/builtins/visitorExperimentRound');
    const { DeploymentVersionStartInputV1Schema, DeploymentVersionStopInputV1Schema } =
      await import('@happier-dev/protocol/deployments/deploymentVersionsV1');
    const [, loop] = visitorExperimentRoundsV1();
    const group = loop?.kind === 'loop' ? loop.body[0] : undefined;
    if (loop?.kind !== 'loop' || group?.kind !== 'group') throw new Error('Expected the visitor round Group');
    const start = group.body.find(block => block.id === 'visitor-switch');
    const record = group.always?.[0];
    if (start?.kind !== 'action' || record?.kind !== 'action') throw new Error('Expected the visitor switch and record');
    const address = { kind: 'visitors', serverId: 'home', environmentId: 'site', key: 'trial' };
    const deployment = { serverId: address.serverId, environmentId: address.environmentId, key: address.key, expectedRevision: 17 };
    const duration = { enrollmentMs: 86400000, readingDelayMs: 86400000, totalMs: 432000000 };
    const startedAt = Date.now();
    const endsAtMs = startedAt + duration.totalMs;
    const inputs = DeploymentVersionStartInputV1Schema.parse({ ...deployment,
      shares: [{ versionId: 'original', percent: 50 }, { versionId: 'candidate', percent: 50 }],
      newVisitorsUntilMs: null, resultOnMs: null, firstRoundDuration: duration });
    const { onlyWhen: _loopCondition, ...unconditionalLoop } = loop;
    const { onlyWhen: _startCondition, ...unconditionalStart } = start;
    const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {}, blocks: [
      { ...unconditionalLoop, body: [{ ...group, body: [
        { ...unconditionalStart, input: Object.fromEntries(Object.entries(inputs).map(([field, value]) => [field, { kind: 'literal', value }])) },
        { kind: 'action', id: 'hold-while-serving', actionId: 'machines.command.run', input: { command: { kind: 'literal', value: 'hold' } } },
      ], always: [{ ...record, input: {
        address: { kind: 'literal', value: address }, phase: record.input.phase!, round: record.input.round!, endsAtMs: record.input.endsAtMs!,
      } }] }] },
    ] };
    const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition, context: {
      source: { kind: 'inline' }, inputs: {}, machineId, executionTarget: { kind: 'session' },
      workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } },
      origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } },
    }, admission: { kind: 'user' }, effects: {
      resolveTargetAvailability: async () => true,
      readActionContract: async id => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))),
    } });
    if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));
    const runId = 'stop-live-visitor-allocation';
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: accepted.snapshot,
    }));
    const boundary = createWorkflowRunStorageTestkit({ runId, accountId, machineId, origin: { kind: 'direct' }, acceptedEnvelope, hasCleanup: true });
    const signal = new AbortController();
    const holding = Promise.withResolvers<void>();
    let serving = 'original';
    const homeDomainAction: NonNullable<Parameters<typeof createActionExecutor>[0]['homeDomainAction']> = async request => {
      if (request.actionId === DEPLOYMENT_VERSION_START_ACTION_ID_V1) {
        expect(DeploymentVersionStartInputV1Schema.parse(request.input)).toEqual(inputs);
        serving = 'candidate';
        return { environmentId: address.environmentId, key: address.key, revision: 18, allocationRevision: 18,
          testId: 'visitor-test', round: 1, endsAtMs, readingAt: new Date(startedAt + duration.enrollmentMs + duration.readingDelayMs).toISOString() };
      }
      if (request.actionId === DEPLOYMENT_VERSION_STOP_ACTION_ID_V1) {
        expect(DeploymentVersionStopInputV1Schema.parse(request.input)).toEqual({ ...deployment, allocationRevision: 18 });
        serving = 'original';
        return { environmentId: address.environmentId, key: address.key, revision: 19 };
      }
      throw new Error('Unexpected Home Action ' + request.actionId);
    };
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), homeDomainAction,
      resolveEnvironmentApprovalScope: async () => ({ scope: { kind: 'environment', environmentId: address.environmentId } }),
      machineCommandRun: async (_input, context) => {
        holding.resolve();
        if (!context.signal?.aborted) await once(context.signal!, 'abort');
        return { exitCode: 0, stdout: '', stderr: '' };
      },
    });
    const actionContext = { surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo', bypassApprovals: true } as const;
    const witness = { mode: 'plain', version: 1, contentKeyFingerprint: null } as const;
    const { buildWorkflowActionContext } = await import('./workflowActionContext');
    const coordinate = createProductionWorkflowRunCoordinator({ token: 'token', accountId, machineId, storage: boundary,
      canReportWorkflowOnStop: true, resolveControllerContext: async () => actionContext,
      resolveAccountEncryption: async () => ({ kind: 'available', witness }), isAcceptedAuthorizationCurrent: async () => true,
      workspaceScm: { inspectLocation: async () => null, verifyRecordedWorkspace: async () => 'available' },
      execution: { ...productionExecution(), action: { executor, buildContext: async params => ({
        ...buildWorkflowActionContext(params), ...actionContext,
        externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory: '/repo' } },
      }), observeRun: async () => { throw new Error('An immediate Action never starts a Run'); } } },
    });
    const running = coordinate({ runId, attempt: 0, expectedRevision: 0, accountCurrentness: witness,
      acceptedEnvelope, signal: signal.signal, storageSignal: new AbortController().signal });
    await Promise.race([holding.promise, running.then(result => { throw new Error(JSON.stringify(result)); })]);
    expect(serving).toBe('candidate');
    const armed = boundary.calls.find(op => op.operation === 'invocations.fact' && op.onStop);
    if (armed?.operation !== 'invocations.fact' || !armed.onStop) throw new Error('Expected the live allocation to have Stop custody');
    boundary.requestControl('cancel_requested');
    signal.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);
    const stop = await executor.execute(armed.onStop.actionId, armed.onStop.input, actionContext);
    expect(stop.ok).toBe(true);
    await expect(running).resolves.toMatchObject({ state: 'cancelled' });
    expect(serving).toBe('original');
    const records = boundary.rows().flatMap(row => {
      const { id, sequence, parentRecordId, memberOrdinal, attempt, lifecycle } = row.index;
      const opened = openWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
        envelope: parseWorkflowStoredContentEnvelopeV1(row.contentEnvelope),
        binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: id, sequence, parentRecordId, memberOrdinal, attempt },
      });
      return opened.kind === 'available' && opened.content.invocationPath.blockId === 'visitor-record'
        ? [{ lifecycle, result: opened.content.result }] : [];
    });
    expect(records).toEqual([{ lifecycle: 'completed', result: { round: 1, keep: null, endsAtMs } }]);
  });

  it.each([true, false])('records the visitor Stop address only on the owner Machine (%s)', async canReportWorkflowOnStop => {
    const rootId = 'visitor-root';
    const rootEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: rootId,
        sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0' },
      progress: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId: '$root', scope: [] },
        blockKind: 'root', attempt: '0', logicalInvocationRecordId: rootId },
    }));
    const boundary = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope: 'accepted' });
    await boundary.execute({ operation: 'initialize', runId, expectedRevision: 0, checkpointEnvelope: 'checkpoint',
      rootInvocation: { id: rootId, contentEnvelope: rootEnvelope } });
    const store = await DurableWorkflowCoordinatorStore.load({
      accountId, runId, machineId, canReportWorkflowOnStop, parentAttempt: 0, rootRecordId: rootId, revision: boundary.run().revision,
      encryption: { witness: { mode: 'plain', version: 1, contentKeyFingerprint: null }, runCrypto: { mode: 'plain' } },
      checkpoint: { kind: 'happier.workflow-checkpoint.v1', rootRecordId: rootId, nextSequence: '1', frontier: { nextBlockOrdinal: 0, paused: false } },
      storage: boundary,
    });
    const blockId = 'visitor-start';
    const key = workflowInvocationKey({ runId, blockId, scope: [], attempt: 0 });
    const intent = await store.ensureIntent({ blockKind: 'action', key, recordId: 'visitor-start-intent', runId,
      blockId, path: { blockId, scope: [] }, memberOrdinal: '0', attempt: 0, acceptedAtMs: Date.now(), lifecycle: 'pending' });
    const address = { serverId: 'home', environmentId: 'site', key: 'trial', expectedRevision: 17 };
    const execution: WorkflowExecutionCorrespondenceV1 = { kind: 'action', actionId: DEPLOYMENT_VERSION_START_ACTION_ID_V1,
      actionRequestId: 'visitor-start-request', localInputId: 'visitor-start-request',
      input: { ...address, shares: [{ versionId: 'original', percent: 50 }, { versionId: 'trial-b', percent: 50 }],
        newVisitorsUntilMs: 100, resultOnMs: 200, endsAtMs: 300 } };

    await expect(store.commitFact({ key, lifecycle: 'admitting', execution })).resolves.toMatchObject({ lifecycle: 'admitting' });
    const sent = boundary.calls.find(op => op.operation === 'invocations.fact' && op.invocationId === intent.recordId);
    if (!sent || sent.operation !== 'invocations.fact') throw new Error('Expected the retained Start fact');
    if (canReportWorkflowOnStop) {
      expect(sent.onStop).toEqual({ actionId: DEPLOYMENT_VERSION_STOP_ACTION_ID_V1, input: { ...address, allocationRevision: 18 } });
    } else {
      expect(sent).not.toHaveProperty('onStop');
    }
  });

  it.each(['lost_response', 'pause_before_repeat'] as const)('never treats an admitting reload as release authority after %s', async (failure) => {
    const rootId = 'root-admission';
    const rootEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: rootId,
        sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0' },
      progress: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId: '$root', scope: [] },
        blockKind: 'root', attempt: '0', logicalInvocationRecordId: rootId },
    }));
    const boundary = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope: 'accepted' });
    await boundary.execute({ operation: 'initialize', runId, expectedRevision: 0, checkpointEnvelope: 'checkpoint',
      rootInvocation: { id: rootId, contentEnvelope: rootEnvelope } });
    const lostResponse = new Error('admission_acknowledgement_lost');
    const store = await DurableWorkflowCoordinatorStore.load({
      accountId, runId, parentAttempt: 0, rootRecordId: rootId, revision: 1,
      encryption: { witness: { mode: 'plain', version: 1, contentKeyFingerprint: null }, runCrypto: { mode: 'plain' } },
      checkpoint: { kind: 'happier.workflow-checkpoint.v1', rootRecordId: rootId, nextSequence: '1', frontier: { nextBlockOrdinal: 0, paused: false } },
       storage: { execute: async (operation: WorkflowRunStorageOperation) => {
        const result = await boundary.execute(operation);
        if (failure === 'lost_response' && operation.operation === 'invocations.fact' && operation.lifecycle === 'admitting') throw lostResponse;
        return result;
      } },
    });
    const key = workflowInvocationKey({ runId, blockId: 'work', scope: [], attempt: 0 });
    await store.ensureIntent({ blockKind: 'step', key, recordId: 'pending-leaf', runId, blockId: 'work', path: { blockId: 'work', scope: [] },
      memberOrdinal: '0', attempt: 0, acceptedAtMs: Date.now(), lifecycle: 'pending' });
    if (failure === 'pause_before_repeat') {
      await store.commitFact({ key, lifecycle: 'admitting' });
      boundary.requestControl('pause_requested');
    }
    await expect(store.commitFact({ key, lifecycle: 'admitting' })).rejects.toThrow();
    expect(store.read(key)?.lifecycle).toBe('admitting');
  });

  it.each(['session', 'action', 'immediate_action', 'unrelated_immediate_action', 'command', 'foreign_command', 'terminal_command', 'different_attempt'] as const)('merges only exact late %s acceptance into refreshed cancellation custody without losing row content', async (kind) => {
    const command = kind === 'command' || kind === 'foreign_command' || kind === 'terminal_command' || kind === 'different_attempt';
    const rootId = 'root-origin-cancel-race';
    const rootEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: rootId,
        sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0' },
      progress: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId: '$root', scope: [] },
        blockKind: 'root', attempt: '0', logicalInvocationRecordId: rootId },
    }));
    const boundary = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct', originSessionId: 'origin' }, acceptedEnvelope: 'accepted' });
    await boundary.execute({ operation: 'initialize', runId, expectedRevision: 0, checkpointEnvelope: 'checkpoint',
      rootInvocation: { id: rootId, contentEnvelope: rootEnvelope } });
    const store = await DurableWorkflowCoordinatorStore.load({
      accountId, runId, parentAttempt: 0, rootRecordId: rootId, revision: boundary.run().revision,
      encryption: { witness: { mode: 'plain', version: 1, contentKeyFingerprint: null }, runCrypto: { mode: 'plain' } },
      checkpoint: { kind: 'happier.workflow-checkpoint.v1', rootRecordId: rootId, nextSequence: '1', frontier: { nextBlockOrdinal: 0, paused: false } },
       storage: boundary,
    });
    const key = workflowInvocationKey({ runId, blockId: 'work', scope: [], attempt: 0 });
    const immediate = kind === 'immediate_action' || kind === 'unrelated_immediate_action';
    const commandOutput = { exitCode: -1, stdout: 'partial stdout', stderr: 'partial stderr' };
    const correspondence: WorkflowExecutionCorrespondenceV1 = kind === 'session'
      ? { kind: 'session', sessionId: 'origin', localInputId: 'origin-input' }
      : { kind: 'action', actionId: (immediate || command) ? 'machines.command.run' : 'review.start', actionRequestId: 'action-request', localInputId: 'action-request', input: {} };
    const acknowledgement: WorkflowExecutionCorrespondenceV1 = correspondence.kind === 'action'
      ? immediate
        ? { ...correspondence, ...(kind === 'unrelated_immediate_action' ? { actionRequestId: 'unrelated-request' } : {}), output: commandOutput }
        : { ...correspondence, output: { results: [{ key: 'codex', ok: true, result: { runId: 'native-review' } }] },
          awaitedRuns: [{ key: 'codex', runId: 'native-review' }] } : correspondence;
    const intent = await store.ensureIntent({ key, recordId: 'origin-leaf', runId, blockId: 'work', path: { blockId: 'work', scope: [] },
      blockKind: kind === 'session' ? 'step' : 'action', memberOrdinal: '0', attempt: 0, acceptedAtMs: Date.now(), lifecycle: 'pending' });
    await store.commitFact({ key, lifecycle: 'admitting', execution: correspondence,
      input: { document: onlyStep.document, input: [] }, resultContract: onlyStep.result });
    boundary.requestControl('cancel_requested');
    const swept = boundary.rowById(intent.recordId)!;
    const binding = { v: 1 as const, purpose: 'invocation_progress' as const, accountId, runId, recordId: swept.index.id,
      sequence: swept.index.sequence, parentRecordId: swept.index.parentRecordId, memberOrdinal: swept.index.memberOrdinal, attempt: swept.index.attempt };
    const current = openWorkflowProgressStoredEnvelopeV1({ mode: 'plain', binding,
      envelope: parseWorkflowStoredContentEnvelopeV1(swept.contentEnvelope) });
    if (current.kind !== 'available') throw new Error('expected readable current row');
    // A concurrent owner may publish into the same opaque row before this
    // host acceptance reaches the daemon; the merge must use current bytes.
    await boundary.execute({ operation: 'invocations.fact', runId, parentAttempt: 0,
      accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
      invocationId: swept.index.id, invocationAttempt: swept.index.attempt,
      expectedContentRevision: swept.index.contentRevision, expectedLifecycle: 'cancel_requested', lifecycle: 'cancel_requested',
      contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
        mode: 'plain', binding, progress: { ...current.content,
          ...(!immediate && !command ? { result: 'published before acknowledgement' } : {}),
          interaction: command ? { permission: 'published before acknowledgement' } : { message: 'concurrent row content' },
          ...(kind === 'foreign_command' && correspondence.kind === 'action'
            ? { execution: { ...correspondence, actionRequestId: 'another-action-request' } } : {}) },
      })),
    });
    if (command) {
      if (kind === 'terminal_command') {
        const row = boundary.rowById(intent.recordId)!;
        await boundary.execute({ operation: 'invocations.fact', runId, parentAttempt: 0,
          accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
          invocationId: row.index.id, invocationAttempt: row.index.attempt,
          expectedContentRevision: row.index.contentRevision, expectedLifecycle: 'cancel_requested', lifecycle: 'cancelled',
          contentEnvelope: row.contentEnvelope });
      }
      if (kind === 'different_attempt') {
        // Seed a newer stored attempt at the opaque HTTP/database boundary.
        // Its content binding no longer grants the old attempt write authority.
        const row = boundary.rowById(intent.recordId)!;
        row.index.attempt = '1';
        row.contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
          mode: 'plain', binding: { ...binding, attempt: '1' }, progress: { ...current.content, attempt: '1', previousAttemptRecordId: 'prior-command-attempt' },
        }));
      }
      const result = { exitCode: -1, stdout: 'printed before Stop', stderr: '' };
      const retained = store.commitFact({ key, lifecycle: 'cancelled', reason: 'command_cancelled', result });
      if (kind !== 'command') {
        await expect(retained).rejects.toThrow();
        expect(boundary.rowById(intent.recordId)!.index.lifecycle).toBe(kind === 'terminal_command' ? 'cancelled' : 'cancel_requested');
        expect(store.read(key)?.result).not.toEqual(result);
        return;
      }
      await expect(retained).resolves.toMatchObject({ lifecycle: 'cancelled', reason: 'command_cancelled', result });
      const committed = boundary.rowById(intent.recordId)!;
      expect(openWorkflowProgressStoredEnvelopeV1({ mode: 'plain', binding,
        envelope: parseWorkflowStoredContentEnvelopeV1(committed.contentEnvelope) }))
        .toMatchObject({ kind: 'available', content: { execution: correspondence, result,
          reason: { code: 'command_cancelled' }, input: { document: onlyStep.document, input: [] }, resultContract: onlyStep.result,
          interaction: { permission: 'published before acknowledgement' } } });
      return;
    }
    const observationDeadline = { kind: 'at' as const, expiresAt: '2026-01-01T00:00:10.000Z' };
    const commit = store.commitFact({ key, lifecycle: immediate ? 'cancelled' : 'running', execution: acknowledgement,
      ...(immediate ? { result: commandOutput, reason: 'command_cancelled' } : { observationDeadline }) });
    if (kind === 'unrelated_immediate_action') {
      await expect(commit).rejects.toThrow('cancelled');
      expect(openWorkflowProgressStoredEnvelopeV1({ mode: 'plain', binding,
        envelope: parseWorkflowStoredContentEnvelopeV1(boundary.rowById(intent.recordId)!.contentEnvelope) }))
        .toMatchObject({ kind: 'available', content: { execution: correspondence, interaction: { message: 'concurrent row content' } } });
      return;
    }
    const expectedResult = immediate ? commandOutput : 'published before acknowledgement';
    await expect(commit)
      .resolves.toMatchObject({ lifecycle: immediate ? 'cancelled' : 'cancel_requested', execution: acknowledgement,
        ...(immediate ? { reason: 'command_cancelled' } : { observationDeadline }), result: expectedResult });
    const committed = boundary.rowById(intent.recordId)!;
    expect(committed.index.lifecycle).toBe(immediate ? 'cancelled' : 'cancel_requested');
    expect(openWorkflowProgressStoredEnvelopeV1({ mode: 'plain', binding,
      envelope: parseWorkflowStoredContentEnvelopeV1(committed.contentEnvelope) }))
      .toMatchObject({ kind: 'available', content: { execution: acknowledgement, ...(immediate ? {} : { observationDeadline }),
        input: { document: onlyStep.document, input: [] }, resultContract: onlyStep.result,
        interaction: { message: 'concurrent row content' }, result: expectedResult } });
  });

  it('binds the default Workflow push client to the active Home', async () => {
    const release = publishServerHttpRuntimeOrigin('https://active-home.example.test/', 'https');
    const get = vi.spyOn(axios, 'get').mockResolvedValue({ data: { tokens: [] } });
    try {
      const client = createWorkflowRunPushNotificationClient({ token: 'token-1', encryption: null });
      await expect(client.fetchPushTokens()).resolves.toEqual([]);
      expect(get).toHaveBeenCalledWith(
        'https://active-home.example.test/v1/push-tokens',
        expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer token-1' }) }),
      );
    } finally {
      get.mockRestore();
      release();
    }
  });

  it('persists independent class pointers beside the default workspace and replays a fresh rebind without writes', async () => {
    const rootId = 'root-class-pointers';
    const rootKey = workflowInvocationKey({ runId, blockId: '$root', scope: [], attempt: 0 });
    const workspace = {
      creationIntent: { kind: 'git_worktree', sourceDirectory: '/repo', baseRef: 'a'.repeat(40),
        displayName: 'workflow-default', branchMode: 'new' },
      descriptor: { machineId, directory: '/worktrees/default/packages/app', checkoutRootPath: '/worktrees/default',
        checkout: { kind: 'git_worktree', branchName: 'workflow-default' } },
    } satisfies WorkflowWorkspaceProgressV1;
    const rootBinding = { v: 1 as const, purpose: 'invocation_progress' as const, accountId, runId,
      recordId: rootId, sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0' };
    const boundary = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope: 'accepted' });
    await boundary.execute({ operation: 'initialize', runId, expectedRevision: 0, checkpointEnvelope: 'checkpoint',
      rootInvocation: { id: rootId, contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
        mode: 'plain', binding: rootBinding,
        progress: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId: '$root', scope: [] },
          blockKind: 'root', attempt: '0', logicalInvocationRecordId: rootId, workspace },
      })) } });
    const load = (checkpoint: ConstructorParameters<typeof DurableWorkflowCoordinatorStore>[0]['checkpoint']) =>
      DurableWorkflowCoordinatorStore.load({
        accountId, runId, parentAttempt: 0, rootRecordId: rootId, revision: boundary.run().revision,
        encryption: { witness: { mode: 'plain', version: 1, contentKeyFingerprint: null }, runCrypto: { mode: 'plain' } },
        checkpoint,
        storage: boundary,
      });
    const store = await load({ kind: 'happier.workflow-checkpoint.v1', rootRecordId: rootId,
      nextSequence: '1', frontier: { nextBlockOrdinal: 0, paused: false } });
    await store.commitFact({ key: rootKey, lifecycle: 'running' });
    const admit = async (blockId: string, ordinal: string, execution?: WorkflowExecutionCorrespondenceV1) =>
      store.ensureIntent({ blockKind: 'step', key: workflowInvocationKey({ runId, blockId, scope: [], attempt: 0 }),
        recordId: `inv-${blockId}`, runId, blockId, path: { blockId, scope: [] }, attempt: 0,
        memberOrdinal: ordinal, parentKey: rootKey, acceptedAtMs: 1, lifecycle: execution ? 'running' : 'pending', ...(execution ? { execution } : {}) });
    const originalExecution = { kind: 'session', sessionId: 'session-original', localInputId: 'input-original' } satisfies WorkflowExecutionCorrespondenceV1;
    const detachedExecution = { kind: 'detached_run', runId: 'native-detached', localInputId: 'input-detached', runtimeSelection: {} } satisfies WorkflowExecutionCorrespondenceV1;
    const replacementExecution = { kind: 'session', sessionId: 'session-replacement', localInputId: 'input-replacement' } satisfies WorkflowExecutionCorrespondenceV1;
    const original = await admit('session-first', '0', originalExecution);
    const detached = await admit('detached', '1', detachedExecution);
    const replacement = await admit('session-replacement', '2', replacementExecution);
    const unexecuted = await admit('not-started', '3');
    await expect(store.commitSharedConversation({ scopeOwnerKey: rootId, targetClass: 'session', invocationRecordId: detached.recordId }))
      .rejects.toMatchObject({ message: 'workflow_conversation_unavailable', details: { reason: 'target_kind_mismatch',
        expected: { kind: 'session' }, observed: { kind: 'detached_run' } } });
    await store.commitFact({ key: rootKey, lifecycle: 'running', sharedConversationInvocationRecordId: { session: unexecuted.recordId } });
    await expect(store.resolveSharedInvocation({ kind: 'shared', scopeOwnerKey: rootId, targetClass: 'session' }))
      .rejects.toMatchObject({ message: 'workflow_conversation_unavailable', details: { reason: 'session_unavailable' } });
    await expect(store.commitSharedConversation({ scopeOwnerKey: rootId, targetClass: 'session', invocationRecordId: original.recordId }))
      .rejects.toMatchObject({ message: 'workflow_conversation_unavailable', details: { reason: 'recovery_execution_missing' } });
    await store.commitFact({ key: rootKey, lifecycle: 'running', sharedConversationInvocationRecordId: { session: original.recordId } });
    await store.commitSharedConversation({ scopeOwnerKey: rootId, targetClass: 'session', invocationRecordId: original.recordId });
    await store.commitSharedConversation({ scopeOwnerKey: rootId, targetClass: 'detached_run', invocationRecordId: detached.recordId });

    const reopened = await load({ ...store.checkpoint });
    const shared = (targetClass: 'session' | 'detached_run') => ({ kind: 'shared' as const, scopeOwnerKey: rootId, targetClass });
    await expect(reopened.resolveSharedInvocation(shared('session'))).resolves.toMatchObject({ recordId: original.recordId, execution: originalExecution });
    await expect(reopened.resolveSharedInvocation(shared('detached_run'))).resolves.toMatchObject({ recordId: detached.recordId, execution: detachedExecution });
    expect(reopened.read(rootKey)).toMatchObject({ workspace, sharedConversationInvocationRecordId: {
      session: original.recordId, detached_run: detached.recordId,
    } });
    expect(reopened.read(rootKey)?.execution).toBeUndefined();

    // The recovery admitter supplies the new exact leaf and the previous
    // target; the pointer owner changes only this class's future binding.
    const rebind = { scopeOwnerKey: rootId, targetClass: 'session' as const,
      invocationRecordId: replacement.recordId, replacesExecution: originalExecution };
    const beforeRebind = boundary.calls.length;
    await Promise.all([reopened.commitSharedConversation(rebind), reopened.commitSharedConversation(rebind)]);
    expect(boundary.calls.slice(beforeRebind).filter((operation) => operation.operation === 'invocations.fact')).toHaveLength(1);
    await expect(reopened.resolveSharedInvocation(shared('session'))).resolves.toMatchObject({ recordId: replacement.recordId, execution: replacementExecution });
    await expect(reopened.resolveSharedInvocation(shared('detached_run'))).resolves.toMatchObject({ recordId: detached.recordId, execution: detachedExecution });
    await expect(reopened.readByLogicalInvocation(original.recordId)).resolves.toMatchObject({ execution: originalExecution });

    const sealedRoot = boundary.rowById(rootId)?.contentEnvelope;
    if (!sealedRoot) throw new Error('Missing sealed scope owner');
    const opened = openWorkflowProgressStoredEnvelopeV1({ mode: 'plain', binding: rootBinding,
      envelope: parseWorkflowStoredContentEnvelopeV1(sealedRoot) });
    expect(opened).toMatchObject({ kind: 'available', content: { workspace,
      sharedConversationInvocationRecordId: { session: replacement.recordId, detached_run: detached.recordId } } });
    const replayed = await load({ ...reopened.checkpoint });
    const beforeReplay = boundary.calls.length;
    await replayed.commitSharedConversation(rebind);
    await replayed.commitSharedConversation(rebind);
    await expect(replayed.resolveSharedInvocation(shared('session'))).resolves.toMatchObject({ recordId: replacement.recordId, execution: replacementExecution });
    await expect(replayed.resolveSharedInvocation(shared('detached_run'))).resolves.toMatchObject({ recordId: detached.recordId, execution: detachedExecution });
    expect(boundary.calls.slice(beforeReplay).filter((operation) => (
      operation.operation === 'invocations.fact' || operation.operation === 'invocations.admit' || operation.operation === 'transition'
    ))).toEqual([]);
    expect(boundary.rowById(rootId)?.contentEnvelope).toBe(sealedRoot);
    expect(boundary.rows()).toHaveLength(5);
  });

  it.each(['before_mutation', 'after_mutation'] as const)('acknowledges a pointer-only fact only when its sealed mutation applied after %s', async (failure) => {
    const rootId = 'root-pointer-ack';
    const rootKey = workflowInvocationKey({ runId, blockId: '$root', scope: [], attempt: 0 });
    const rootEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: rootId,
        sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0' },
      progress: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId: '$root', scope: [] },
        blockKind: 'root', attempt: '0', logicalInvocationRecordId: rootId },
    }));
    const boundary = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope: 'accepted' });
    await boundary.execute({ operation: 'initialize', runId, expectedRevision: 0, checkpointEnvelope: 'checkpoint',
      rootInvocation: { id: rootId, contentEnvelope: rootEnvelope } });
    const storageFailure = new Error('pointer_storage_response_lost');
    let failNextPointerWrite = true;
    const store = await DurableWorkflowCoordinatorStore.load({
      accountId, runId, parentAttempt: 0, rootRecordId: rootId, revision: boundary.run().revision,
      encryption: { witness: { mode: 'plain', version: 1, contentKeyFingerprint: null }, runCrypto: { mode: 'plain' } },
      checkpoint: { kind: 'happier.workflow-checkpoint.v1', rootRecordId: rootId, nextSequence: '1', frontier: { nextBlockOrdinal: 0, paused: false } },
       storage: { execute: async (operation: WorkflowRunStorageOperation) => {
        // Fault only the transport boundary; real sealing, store publication,
        // and the server-shaped durable row owner remain in the path.
        if (failNextPointerWrite && operation.operation === 'invocations.fact' && operation.invocationId === rootId) {
          failNextPointerWrite = false;
          if (failure === 'after_mutation') await boundary.execute(operation);
          throw storageFailure;
        }
        return await boundary.execute(operation);
      } },
    });
    const execution = { kind: 'session', sessionId: 'pointer-session', localInputId: 'pointer-input' } satisfies WorkflowExecutionCorrespondenceV1;
    const leaf = await store.ensureIntent({ blockKind: 'step', key: workflowInvocationKey({ runId, blockId: 'work', scope: [], attempt: 0 }),
      recordId: 'pointer-leaf', runId, blockId: 'work', path: { blockId: 'work', scope: [] },
      memberOrdinal: '0', parentKey: rootKey, attempt: 0, acceptedAtMs: 1, lifecycle: 'running', execution });
    const publication = { scopeOwnerKey: rootId, targetClass: 'session' as const, invocationRecordId: leaf.recordId };
    const binding = { kind: 'shared' as const, scopeOwnerKey: rootId, targetClass: 'session' as const };
    if (failure === 'before_mutation') {
      await expect(store.commitSharedConversation(publication)).rejects.toBe(storageFailure);
      expect(boundary.rowById(rootId)?.contentEnvelope).toBe(rootEnvelope);
      await expect(store.resolveSharedInvocation(binding)).resolves.toBeNull();
    } else {
      await expect(store.commitSharedConversation(publication)).resolves.toBeUndefined();
      await expect(store.resolveSharedInvocation(binding)).resolves.toMatchObject({ recordId: leaf.recordId, execution });
    }
    await store.commitSharedConversation(publication);
    await expect(store.resolveSharedInvocation(binding)).resolves.toMatchObject({ recordId: leaf.recordId, execution });
    const sealedRoot = boundary.rowById(rootId)?.contentEnvelope;
    const beforeReplay = boundary.calls.length;
    await store.commitSharedConversation(publication);
    expect(boundary.calls.slice(beforeReplay).filter((operation) => operation.operation === 'invocations.fact')).toEqual([]);
    expect(boundary.rowById(rootId)?.contentEnvelope).toBe(sealedRoot);
    expect(store.read(rootKey)?.lifecycle).toBe('pending');
  });

  it.each([
    { pointer: 'present', defaultTarget: 'detached_run' },
    { pointer: 'absent', defaultTarget: 'detached_run' },
    { pointer: 'present', defaultTarget: 'session' },
  ] as const)('reserves recovered native input before a fresh earlier branch with a $pointer pointer under a $defaultTarget default', async ({ pointer, defaultTarget }) => {
    const rootId = 'root-native-restart';
    const parallelId = 'parallel-native-restart';
    const bodyId = 'body-native-restart';
    const recoveredId = 'leaf-native-restart';
    const producerId = 'producer-native-restart';
    const rootKey = workflowInvocationKey({ runId, blockId: '$root', scope: [], attempt: 0 });
    const parallelKey = workflowInvocationKey({ runId, blockId: 'parallel', scope: [], attempt: 0 });
    const scope = [{ kind: 'branch' as const, blockId: 'parallel', branchId: 'recovered' }];
    const bodyKey = workflowInvocationKey({ runId, blockId: 'parallel', scope, attempt: 0 });
    const workspace = { machineId, directory: '/repo', checkoutRootPath: '/repo' };
    const retainedAgentTarget = { kind: 'agent' as const,
      identity: { pluginId: 'happier.agent.claude', localId: 'claude' } };
    const execution = { kind: 'detached_run', runId: 'native-owned', localInputId: 'input-owned',
      runtimeSelection: { agentTarget: retainedAgentTarget } } satisfies WorkflowExecutionCorrespondenceV1;
    const boundary = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope: 'accepted' });
    await boundary.execute({ operation: 'initialize', runId, expectedRevision: 0, checkpointEnvelope: 'checkpoint',
      rootInvocation: { id: rootId, contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
        mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: rootId,
          sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0' },
        progress: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId: '$root', scope: [] },
          blockKind: 'root', attempt: '0', logicalInvocationRecordId: rootId, workspace: { descriptor: workspace } },
      })) } });
    const load = (checkpoint: ConstructorParameters<typeof DurableWorkflowCoordinatorStore>[0]['checkpoint'],
      storage: ConstructorParameters<typeof DurableWorkflowCoordinatorStore>[0]['storage']) => DurableWorkflowCoordinatorStore.load({
      accountId, runId, parentAttempt: 0, rootRecordId: rootId, revision: boundary.run().revision,
      encryption: { witness: { mode: 'plain', version: 1, contentKeyFingerprint: null }, runCrypto: { mode: 'plain' } }, checkpoint, storage,
    });
    const seed = await load({ kind: 'happier.workflow-checkpoint.v1', rootRecordId: rootId,
      nextSequence: '1', frontier: { nextBlockOrdinal: 0, paused: false } }, boundary);
    await seed.commitFact({ key: rootKey, lifecycle: 'running' });
    if (defaultTarget === 'session') {
      const producerKey = workflowInvocationKey({ runId, blockId: 'producer', scope: [], attempt: 0 });
      await seed.ensureIntent({ blockKind: 'step', key: producerKey, recordId: producerId, runId, blockId: 'producer',
        path: { blockId: 'producer', scope: [] }, parentKey: rootKey, memberOrdinal: '0', attempt: 0, acceptedAtMs: 1,
        lifecycle: 'running', execution, input: { document: onlyStep.document, input: [] }, workspace: { descriptor: workspace } });
      await seed.commitFact({ key: producerKey, lifecycle: 'completed', result: 'producer' });
    }
    await seed.ensureIntent({ blockKind: 'parallel', key: parallelKey, recordId: parallelId, runId, blockId: 'parallel',
      path: { blockId: 'parallel', scope: [] }, parentKey: rootKey, memberOrdinal: defaultTarget === 'session' ? '1' : '0', attempt: 0, acceptedAtMs: 1,
      lifecycle: 'running', container: { kind: 'parallel', nextBranchOrdinal: '2' } });
    await seed.ensureIntent({ blockKind: 'parallel', key: bodyKey, recordId: bodyId, runId, blockId: 'parallel',
      path: { blockId: 'parallel', scope }, parentKey: parallelKey, memberOrdinal: '1', attempt: 0, acceptedAtMs: 1,
      lifecycle: 'running', frame: { ownerBlockId: 'parallel', source: { kind: 'branch', branchId: 'recovered' } },
      container: { kind: 'body', nextBlockOrdinal: '0' } });
    await seed.ensureIntent({ blockKind: 'step', key: workflowInvocationKey({ runId, blockId: 'owned', scope, attempt: 0 }),
      recordId: recoveredId, runId, blockId: 'owned', path: { blockId: 'owned', scope }, parentKey: bodyKey,
      memberOrdinal: '0', attempt: 0, acceptedAtMs: 1, lifecycle: 'running', execution,
      input: { document: onlyStep.document, input: [] }, workspace: { descriptor: workspace } });
    if (pointer === 'present') await seed.commitSharedConversation({ scopeOwnerKey: rootId,
      targetClass: 'detached_run', invocationRecordId: defaultTarget === 'session' ? producerId : recoveredId });

    let releaseLookup!: () => void;
    const lookupHeld = new Promise<void>((resolve) => { releaseLookup = resolve; });
    let notifyLookup!: () => void;
    const lookupEntered = new Promise<void>((resolve) => { notifyLookup = resolve; });
    let releaseNative!: () => void;
    const nativeHeld = new Promise<void>((resolve) => { releaseNative = resolve; });
    let notifyObserved!: () => void;
    const recoveredObserved = new Promise<void>((resolve) => { notifyObserved = resolve; });
    const store = await load({ ...seed.checkpoint }, { execute: async (operation: WorkflowRunStorageOperation) => {
      // Slow the genuine exact DB lookup, not the internal binder or store.
      if (operation.operation === 'invocations.current' && operation.parentRecordId === bodyId && operation.memberOrdinal === '0') {
        notifyLookup();
        await lookupHeld;
      }
      return await boundary.execute(operation);
    } });
    const events: string[] = [];
    const coordinator = createWorkflowCoordinator({ store, rootInvocationRecordId: rootId,
      allocateInvocationRecordId: (() => { let ordinal = 0; return () => `new-restart-${ordinal++}`; })(),
      resolveWorkspace: async () => ({ ok: true, workspace }),
      prepareStep: async ({ step }) => { events.push(`prepare:${step.id}`); return {}; },
      executeStep: async (params) => {
        if (params.step.id === 'owned') {
          expect(params.invocation.execution).toEqual(execution);
          events.push('observe:owned');
          notifyObserved();
          await nativeHeld;
          events.push('settle:owned');
        } else {
          await params.beforeInputAdmission();
          events.push('admit:new');
          const binding = params.conversationBinding;
          const retained = binding?.kind === 'shared' ? await store.resolveSharedInvocation(binding)
            : binding?.kind === 'from_step' ? await params.producerBinding?.resolve(binding.producer) : undefined;
          if (!retained && binding?.kind !== 'shared') throw new Error('Missing retained binding');
          await params.onInputAccepted({ ...execution, runId: retained?.execution?.kind === 'detached_run'
            ? retained.execution.runId : 'incorrect-fresh-native', localInputId: 'input-new' });
        }
        return { kind: 'completed', result: params.step.id };
      },
    });
    const conversation = defaultTarget === 'session'
      ? { kind: 'from_step' as const, producer: { blockId: 'producer', scope: { kind: 'outer' as const, levels: 1 } } }
      : { kind: 'shared_run' as const };
    const freshStep = { ...onlyStep, id: 'new', execution: { conversation } };
    const recoveredStep = { ...onlyStep, id: 'owned', execution: { conversation } };
    const definition = { version: 1, inputs: [], defaults: { agentTarget: retainedAgentTarget }, blocks: [
      ...(defaultTarget === 'session' ? [{ ...onlyStep, id: 'producer' }] : []),
      { kind: 'parallel', id: 'parallel', failurePolicy: 'fail_stop',
        branches: [{ id: 'fresh', blocks: [freshStep] }, { id: 'recovered', blocks: [recoveredStep] }] },
    ] } satisfies WorkflowDefinitionV1;
    const materializedLeaves = ['producer', 'owned', 'new'].map((blockId) => ({ authoredWorkspace: { kind: 'inherit' as const }, sourceKey: '$root', blockId,
      kind: 'step' as const, selection: { agentTarget: retainedAgentTarget,
        ...(blockId === 'producer' ? {} : { conversation }) },
      executionTarget: { kind: 'detached_run' as const } })) satisfies WorkflowMaterializedLeafV1[];
    const run = { runId, definition, inputs: {}, executionTarget: { kind: defaultTarget },
      authorization: { admittedPermissionCeiling: 'default' as const, principal: { kind: 'host' as const } },
      ...(defaultTarget === 'session' ? { materializedLeaves } : {}) };
    const running = coordinator.run(run);
    const until = (event: Promise<void>) => Promise.race([event, running.then(() => {
      throw new Error('Workflow settled before the restart handshake');
    })]);
    try {
      await until(lookupEntered);
      // Every unblocked boundary above resolves synchronously. One event-loop
      // turn drains that work without a timing budget or a negative waitFor.
      await new Promise<void>((resolve) => setImmediate(resolve));
      const duringLookup = [...events];
      releaseLookup();
      await until(recoveredObserved);
      await new Promise<void>((resolve) => setImmediate(resolve));
      const duringNative = [...events];
      releaseNative();
      await expect(running).resolves.toMatchObject({ state: 'succeeded' });
      expect(duringLookup).toEqual([]);
      expect(duringNative).toEqual(['observe:owned']);
      expect(events).toEqual(['observe:owned', 'settle:owned', 'prepare:new', 'admit:new']);
      await expect(store.resolveSharedInvocation({ kind: 'shared', scopeOwnerKey: rootId, targetClass: 'detached_run' }))
        .resolves.toMatchObject({ recordId: defaultTarget === 'session' ? producerId : recoveredId, execution });
    } finally {
      releaseLookup();
      releaseNative();
      await running;
    }
  });

  it('loads one exact greatest-attempt parent slot without paging preceding siblings again', async () => {
    const rootId = 'root-current-slot';
    const currentId = 'attempt-current-slot';
    const rootIndex = {
      id: rootId, runId, sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0',
      contentRevision: '0', lifecycle: 'running' as const, createdAt: now, updatedAt: now,
    };
    const currentIndex = {
      id: currentId, runId, sequence: '501', parentRecordId: rootId, memberOrdinal: '499', attempt: '3',
      contentRevision: '0', lifecycle: 'running' as const, createdAt: now, updatedAt: now,
    };
    const decoyIndex = { ...currentIndex, id: 'other-slot-attempt', memberOrdinal: '500', attempt: '4' };
    const sealProgress = (
      index: typeof rootIndex | typeof currentIndex,
      blockId: '$root' | 'work',
    ) => serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
      mode: 'plain',
      binding: {
        v: 1, purpose: 'invocation_progress', accountId, runId,
        recordId: index.id, sequence: index.sequence, parentRecordId: index.parentRecordId,
        memberOrdinal: index.memberOrdinal, attempt: index.attempt,
      },
      progress: {
        kind: 'happier.workflow-progress.v1', invocationPath: { blockId, scope: index.id === currentId
          ? [{ kind: 'branch', blockId: 'parallel-owner', branchId: 'selected-branch' }] : [] },
        blockKind: blockId === '$root' ? 'root' : 'step', attempt: index.attempt,
        logicalInvocationRecordId: blockId === '$root' ? rootId : 'attempt-original-slot',
        ...(blockId === '$root' ? {} : { previousAttemptRecordId: 'attempt-previous-slot' }),
      },
    }));
    const execute = vi.fn(async (operation: Readonly<Record<string, unknown>>) => {
      if (operation.operation === 'invocations.get') {
        if (operation.invocationId === decoyIndex.id) {
          return { invocation: { index: decoyIndex, contentEnvelope: sealProgress(decoyIndex, 'work') } };
        }
        return { invocation: { index: rootIndex, contentEnvelope: sealProgress(rootIndex, '$root') } };
      }
      if (operation.operation === 'invocations.current') {
        return { invocation: { index: currentIndex, contentEnvelope: sealProgress(currentIndex, 'work') } };
      }
      throw new Error(`unexpected:${String(operation.operation)}`);
    });
    const store = await DurableWorkflowCoordinatorStore.load({
      accountId, runId, parentAttempt: 0, storage: { execute },
      encryption: { witness: { mode: 'plain', version: 1, contentKeyFingerprint: null }, runCrypto: { mode: 'plain' } },
      rootRecordId: rootId,
      checkpoint: { kind: 'happier.workflow-checkpoint.v1', rootRecordId: rootId, nextSequence: '502', frontier: { nextBlockOrdinal: 0, paused: false } },
      revision: 3,
    });

    const lookup = { runId, blockId: 'work', scope: [], parentKey: workflowInvocationKey({ runId, blockId: '$root', scope: [], attempt: 0 }), memberOrdinal: '499' };
    await store.readByLogicalInvocation(decoyIndex.id);
    await expect(store.readCurrent(lookup)).resolves.toMatchObject({ recordId: currentId, attempt: 3 });
    await expect(store.readCurrent(lookup)).resolves.toMatchObject({ recordId: currentId, attempt: 3 });
    expect(execute.mock.calls.filter(([operation]) => operation.operation === 'invocations.current')).toHaveLength(1);
    expect(execute.mock.calls.some(([operation]) => operation.operation === 'invocations.list')).toBe(false);
  });

  it.each(['inherited', 'replacement', 'skipped'] as const)('selects the nearest child slot through successive recovered structural parents after restart (%s)', async selection => {
    const rootId = 'root-structural-recovery';
    const oldParentId = 'parallel-old';
    const middleParentId = 'parallel-middle';
    const newParentId = 'parallel-new';
    const childId = 'successful-child';
    const makeIndex = (id: string, sequence: string, parentRecordId: string | null, memberOrdinal: string, attempt: string, lifecycle: 'running' | 'pending' | 'completed' | 'superseded' | 'skipped') => ({
      id, runId, sequence, parentRecordId, memberOrdinal, attempt, contentRevision: '0', lifecycle, createdAt: now, updatedAt: now,
    });
    const rootIndex = makeIndex(rootId, '0', null, '0', '0', 'running');
    const oldParentIndex = makeIndex(oldParentId, '1', rootId, '0', '0', 'superseded');
    const middleParentIndex = makeIndex(middleParentId, '2', rootId, '0', '1', 'superseded');
    const newParentIndex = makeIndex(newParentId, '3', rootId, '0', '2', 'pending');
    const childIndex = makeIndex(childId, '4', oldParentId, '0', '0', 'completed');
    const replacement = makeIndex('replacement-child', '5', newParentId, '0', '1', selection === 'skipped' ? 'skipped' : 'completed');
    const selectedChild = selection === 'inherited' ? childIndex : replacement;
    const progress = (index: ReturnType<typeof makeIndex>, blockId: string, blockKind: 'root' | 'parallel' | 'step', previousAttemptRecordId?: string) =>
      serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
        mode: 'plain', binding: {
          v: 1, purpose: 'invocation_progress', accountId, runId, recordId: index.id,
          sequence: index.sequence, parentRecordId: index.parentRecordId,
          memberOrdinal: index.memberOrdinal, attempt: index.attempt,
        },
        progress: {
          kind: 'happier.workflow-progress.v1', invocationPath: { blockId, scope: [] }, blockKind,
          attempt: index.attempt, logicalInvocationRecordId: blockId === 'parallel-1' ? oldParentId : blockKind === 'step' ? childId : index.id,
          ...(previousAttemptRecordId ? { previousAttemptRecordId } : {}),
          ...(blockKind === 'parallel' ? { container: { kind: 'parallel' as const, nextBranchOrdinal: '0' } } : {}),
          ...(blockKind === 'step' ? { result: 'kept', replyOutcome: { kind: 'answer' as const,
            result: { sessionId: 'reviewer-session', messageId: 'committed-answer' } } } : {}),
        },
      }));
    const details = new Map([
      [rootId, { index: rootIndex, contentEnvelope: progress(rootIndex, '$root', 'root') }],
      [oldParentId, { index: oldParentIndex, contentEnvelope: progress(oldParentIndex, 'parallel-1', 'parallel') }],
      [middleParentId, { index: middleParentIndex, contentEnvelope: progress(middleParentIndex, 'parallel-1', 'parallel', oldParentId) }],
      [newParentId, { index: newParentIndex, contentEnvelope: progress(newParentIndex, 'parallel-1', 'parallel', middleParentId) }],
    ]);
    const execute = vi.fn(async (operation: Readonly<Record<string, unknown>>) => {
      if (operation.operation === 'invocations.get') return { invocation: details.get(String(operation.invocationId)) };
      if (operation.operation === 'invocations.list') return { invocations: operation.parentRecordId === oldParentId ? [childIndex]
        : operation.parentRecordId === newParentId && selection !== 'inherited' ? [replacement] : [] };
      if (operation.operation === 'invocations.current') {
        if (operation.parentRecordId === newParentId && selection !== 'inherited') return { invocation: {
          index: replacement, contentEnvelope: progress(replacement, 'successful-step', 'step', childId) } };
        if (operation.parentRecordId === newParentId || operation.parentRecordId === middleParentId) return { invocation: null };
        if (operation.parentRecordId === oldParentId) return { invocation: { index: childIndex, contentEnvelope: progress(childIndex, 'successful-step', 'step') } };
      }
      throw new Error(`unexpected:${String(operation.operation)}`);
    });
    const store = await DurableWorkflowCoordinatorStore.load({
      accountId, runId, parentAttempt: 0, storage: { execute },
      encryption: { witness: { mode: 'plain', version: 1, contentKeyFingerprint: null }, runCrypto: { mode: 'plain' } },
      rootRecordId: rootId,
      checkpoint: { kind: 'happier.workflow-checkpoint.v1', rootRecordId: rootId, nextSequence: '5', frontier: { nextBlockOrdinal: 0, paused: false } },
      revision: 2,
    });
    await store.readByLogicalInvocation(newParentId);
    await expect(store.readCurrent({
      runId, blockId: 'successful-step', scope: [],
      parentKey: workflowInvocationKey({ runId, blockId: 'parallel-1', scope: [], attempt: 2 }),
      memberOrdinal: '0',
    })).resolves.toMatchObject({ recordId: selectedChild.id, lifecycle: selectedChild.lifecycle, result: 'kept',
      replyOutcome: { kind: 'answer', result: { sessionId: 'reviewer-session', messageId: 'committed-answer' } } });
    await expect(store.listCurrentMembers(workflowInvocationKey({ runId, blockId: 'parallel-1', scope: [], attempt: 2 })))
      .resolves.toEqual([selectedChild]);
    expect(execute.mock.calls.filter(([operation]) => operation.operation === 'invocations.current')
      .map(([operation]) => operation.parentRecordId)).toEqual(selection === 'inherited' ? [newParentId, middleParentId, oldParentId] : [newParentId]);
  });

  it('reads user cancellation only from the root control fact, not a descendant fail-stop request', async () => {
    const rootId = 'root-control';
    const rootIndex = {
      id: rootId, runId, sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0',
      contentRevision: '0', lifecycle: 'running' as const, createdAt: now, updatedAt: now,
    };
    const rootEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
      mode: 'plain',
      binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: rootId,
        sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0' },
      progress: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId: '$root', scope: [] },
        blockKind: 'root', attempt: '0', logicalInvocationRecordId: rootId },
    }));
    const execute = vi.fn(async (operation: Readonly<Record<string, unknown>>) => {
      if (operation.operation === 'invocations.get') {
        return { invocation: { index: rootIndex, contentEnvelope: rootEnvelope } };
      }
      if (operation.operation === 'get') return {
        run: { sourceArtifactId: null, ownerAccountId: 'account-1', visibleTeamId: null, id: runId, origin: { kind: 'direct' }, state: 'running', revision: 3, machineId: 'machine-1',
          attentionRequired: false, failureUnseen: false, invocationAttentionRequired: false, attentionSeenFailureAt: null, finishedAt: null,
          workflowCustodyState: 'pending', originDeliveryAckRevision: null, availability,
          createdAt: now, updatedAt: now },
        acceptedEnvelope: '{}', checkpointEnvelope: null, resultEnvelope: null,
        keyCensus: createPlainWorkflowRunKeyCensusFixture({ runId, accountId }),
      };
      if (operation.operation === 'invocations.list') return {
        invocations: [{ ...rootIndex, id: 'descendant-stop', parentRecordId: rootId, lifecycle: 'cancel_requested' }],
      };
      throw new Error(`unexpected:${String(operation.operation)}`);
    });
    const store = await DurableWorkflowCoordinatorStore.load({
      accountId, runId, parentAttempt: 0, storage: { execute },
      encryption: { witness: { mode: 'plain', version: 1, contentKeyFingerprint: null }, runCrypto: { mode: 'plain' } },
      rootRecordId: rootId,
      checkpoint: { kind: 'happier.workflow-checkpoint.v1', rootRecordId: rootId, nextSequence: '2', frontier: { nextBlockOrdinal: 0, paused: false } },
      revision: 3,
    });

    await expect(store.readControl()).resolves.toBe('running');
    expect(execute.mock.calls.some(([operation]) => operation.operation === 'invocations.list')).toBe(false);
  });

  it('reloads the exact previous attempt for same-conversation retry preparation after restart', async () => {
    const rootId = 'root-retry';
    const previousId = 'attempt-0';
    const retryId = 'attempt-1';
    const workspace = { machineId, directory: '/repo/retry', checkoutRootPath: '/repo/retry' };
    const execution = { kind: 'session' as const, sessionId: 'session-previous', localInputId: 'input-previous' };
    const rootIndex = {
      id: rootId, runId, sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0',
      contentRevision: '0', lifecycle: 'running' as const, createdAt: now, updatedAt: now,
    };
    const previousIndex = {
      id: previousId, runId, sequence: '1', parentRecordId: rootId, memberOrdinal: '0', attempt: '0',
      // Retry storage atomically supersedes the failed row when creating its replacement.
      contentRevision: '1', lifecycle: 'superseded' as const, createdAt: now, updatedAt: now,
    };
    let retryIndex = {
      id: retryId, runId, sequence: '2', parentRecordId: rootId, memberOrdinal: '0', attempt: '1',
      contentRevision: '0', lifecycle: 'admitting' as const, createdAt: now, updatedAt: now,
    };
    const sealProgress = (
      index: typeof rootIndex | typeof previousIndex | typeof retryIndex,
      progress: import('@happier-dev/protocol').WorkflowProgressEnvelopeV1,
    ) => serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
      mode: 'plain',
      binding: {
        v: 1, purpose: 'invocation_progress', accountId, runId,
        recordId: index.id, sequence: index.sequence, parentRecordId: index.parentRecordId,
        memberOrdinal: index.memberOrdinal, attempt: index.attempt,
      },
      progress,
    }));
    const rows = new Map([
      [rootId, { index: rootIndex, contentEnvelope: sealProgress(rootIndex, {
        kind: 'happier.workflow-progress.v1', invocationPath: { blockId: '$root', scope: [] },
        blockKind: 'root', attempt: '0', logicalInvocationRecordId: rootId,
      }) }],
      [previousId, { index: previousIndex, contentEnvelope: sealProgress(previousIndex, {
        kind: 'happier.workflow-progress.v1', invocationPath: { blockId: 'work', scope: [] },
        blockKind: 'step', attempt: '0', logicalInvocationRecordId: previousId,
        execution, workspace: { descriptor: workspace },
        usage: { inputTokens: 120, outputTokens: 30, costUsd: 0.04 },
      }) }],
      [retryId, { index: retryIndex, contentEnvelope: sealProgress(retryIndex, {
        kind: 'happier.workflow-progress.v1', invocationPath: { blockId: 'work', scope: [] },
        blockKind: 'step', attempt: '1', logicalInvocationRecordId: previousId,
        previousAttemptRecordId: previousId,
        recovery: { conversation: 'same_conversation', input: { kind: 'original' } },
      }) }],
    ]);
    const execute = vi.fn(async (operation: Readonly<Record<string, unknown>>) => {
      if (operation.operation === 'invocations.list') {
        // The parent-slot projection intentionally contains only the newest attempt.
        return { invocations: [retryIndex], parentRevision: 3 };
      }
      if (operation.operation === 'invocations.current') {
        return { invocation: rows.get(retryId), parentRevision: 3 };
      }
      if (operation.operation === 'invocations.get') {
        const row = rows.get(operation.invocationId as string);
        if (!row) throw new Error('unexpected_invocation');
        return { invocation: row, parentRevision: 3 };
      }
      if (operation.operation === 'invocations.fact') {
        const row = rows.get(retryId)!;
        retryIndex = { ...retryIndex, lifecycle: operation.lifecycle as typeof retryIndex.lifecycle };
        row.index = retryIndex;
        row.contentEnvelope = operation.contentEnvelope as string;
        return { ...retryIndex, parentRevision: 3 };
      }
      throw new Error(`unexpected:${String(operation.operation)}`);
    });
    const store = await DurableWorkflowCoordinatorStore.load({
      accountId, runId, parentAttempt: 0, storage: { execute },
      encryption: { witness: { mode: 'plain', version: 1, contentKeyFingerprint: null }, runCrypto: { mode: 'plain' } },
      rootRecordId: rootId,
      checkpoint: { kind: 'happier.workflow-checkpoint.v1', rootRecordId: rootId, nextSequence: '3', frontier: { nextBlockOrdinal: 0, paused: false } },
      revision: 3,
    });
    const prepareStep = vi.fn(async () => ({ failure: { kind: 'needs_attention' as const, code: 'stop_after_prepare' } }));
    const executeStep = vi.fn(async () => ({ kind: 'completed' as const, result: 'must-not-replay' }));
    const coordinator = createWorkflowCoordinator({
      store,
      prepareStep,
      executeStep,
      resolveWorkspace: async () => ({ ok: true, workspace }),
    });

    await expect(coordinator.run({
      runId,
      definition: {
        version: 1, inputs: [],
        defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } },
        blocks: [onlyStep],
      },
      inputs: {}, executionTarget: { kind: 'session' },
      authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
    })).resolves.toEqual({ state: 'interrupted', reason: 'stop_after_prepare' });
    expect(prepareStep).toHaveBeenCalledWith(expect.objectContaining({
      invocationRecordId: retryId,
      recoveryPreviousExecution: execution,
      recoveryPreviousWorkspace: workspace,
    }));
    expect(executeStep).not.toHaveBeenCalled();
    expect(execute.mock.calls
      .map(([operation]) => operation)
      .filter((operation) => operation.operation === 'invocations.get')
      .map((operation) => operation.invocationId)).toEqual([rootId, previousId]);
    expect(execute.mock.calls.filter(([operation]) => operation.operation === 'invocations.current')).toHaveLength(1);
    await expect(store.readByLogicalInvocation(previousId)).resolves.toMatchObject({
      usage: { inputTokens: 120, outputTokens: 30, costUsd: 0.04 },
    });
  });

  it('keeps exact prior-attempt Account and row binding validation on cache-miss reload', async () => {
    const rootId = 'root-binding';
    const previousId = 'attempt-binding';
    const rootIndex = {
      id: rootId, runId, sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0',
      contentRevision: '0', lifecycle: 'running' as const, createdAt: now, updatedAt: now,
    };
    const previousIndex = {
      id: previousId, runId, sequence: '1', parentRecordId: rootId, memberOrdinal: '0', attempt: '0',
      contentRevision: '0', lifecycle: 'failed' as const, createdAt: now, updatedAt: now,
    };
    const rootEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
      mode: 'plain',
      binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: rootId,
        sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0' },
      progress: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId: '$root', scope: [] },
        blockKind: 'root', attempt: '0', logicalInvocationRecordId: rootId },
    }));
    const wronglyBoundPreviousEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
      mode: 'plain',
      binding: { v: 1, purpose: 'invocation_progress', accountId: 'account-other', runId,
        recordId: previousId, sequence: '1', parentRecordId: rootId, memberOrdinal: '0', attempt: '0' },
      progress: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId: 'work', scope: [] },
        blockKind: 'step', attempt: '0', logicalInvocationRecordId: previousId },
    }));
    const execute = vi.fn(async (operation: Readonly<Record<string, unknown>>) => {
      if (operation.operation !== 'invocations.get') throw new Error(`unexpected:${String(operation.operation)}`);
      return operation.invocationId === rootId
        ? { invocation: { index: rootIndex, contentEnvelope: rootEnvelope }, parentRevision: 0 }
        : { invocation: { index: previousIndex, contentEnvelope: wronglyBoundPreviousEnvelope }, parentRevision: 0 };
    });
    const store = await DurableWorkflowCoordinatorStore.load({
      accountId, runId, parentAttempt: 0, storage: { execute },
      encryption: { witness: { mode: 'plain', version: 1, contentKeyFingerprint: null }, runCrypto: { mode: 'plain' } },
      rootRecordId: rootId,
      checkpoint: { kind: 'happier.workflow-checkpoint.v1', rootRecordId: rootId, nextSequence: '2', frontier: { nextBlockOrdinal: 0, paused: false } },
      revision: 0,
    });

    await expect(store.readByLogicalInvocation(previousId)).rejects.toThrow('workflow_invocation_content_unavailable');
  });

  it('keeps an exact invocation permission pending across detached execution observations', async () => {
    const rootId = 'root-interaction';
    const rootIndex = {
      id: rootId, runId, sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0',
      contentRevision: '0', lifecycle: 'running' as const, createdAt: now, updatedAt: now,
    };
    const binding = {
      v: 1 as const, purpose: 'invocation_progress' as const, accountId, runId,
      recordId: rootId, sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0',
    };
    let persistedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
      mode: 'plain', binding, progress: {
        kind: 'happier.workflow-progress.v1', invocationPath: { blockId: '$root', scope: [] },
        blockKind: 'root', attempt: '0', logicalInvocationRecordId: rootId, result: { changed: true },
      },
    }));
    const execute = vi.fn(async (operation: Readonly<Record<string, unknown>>) => {
      if (operation.operation === 'invocations.get') {
        return { invocation: { index: rootIndex, contentEnvelope: persistedEnvelope }, parentRevision: 0 };
      }
      if (operation.operation === 'invocations.fact') {
        persistedEnvelope = operation.contentEnvelope as string;
        return { ...rootIndex, lifecycle: operation.lifecycle, parentRevision: 1 };
      }
      throw new Error(`unexpected:${String(operation.operation)}`);
    });
    const store = await DurableWorkflowCoordinatorStore.load({
      accountId, runId, parentAttempt: 0, storage: { execute },
      encryption: { witness: { mode: 'plain', version: 1, contentKeyFingerprint: null }, runCrypto: { mode: 'plain' } },
      rootRecordId: rootId,
      checkpoint: { kind: 'happier.workflow-checkpoint.v1', rootRecordId: rootId, nextSequence: '1', frontier: { nextBlockOrdinal: 0, paused: false } },
      revision: 0,
    });
    const rootKey = workflowInvocationKey({ runId, blockId: '$root', scope: [], attempt: 0 });
    const requestStore = new AgentStateRequestStore({
      target: store.createInteractionPersistenceTarget(rootKey),
      logPrefix: '[WORKFLOW TEST]',
    });

    const toolInput = { path: '/repo/file.txt', content: 'x'.repeat(MAX_AUTOMATION_STORED_ENVELOPE_UTF8_BYTES + 1) };
    await requestStore.publishRequestAndWait({
      requestId: 'permission-1', toolName: 'Write', toolInput, createdAt: 1,
    });
    expect(execute).toHaveBeenCalledWith(expect.objectContaining({
      operation: 'invocations.fact',
      lifecycle: 'waiting_for_approval',
    }));

    const execution = { kind: 'detached_run', runId: 'native-run', localInputId: 'native-input', runtimeSelection: {} } satisfies WorkflowExecutionCorrespondenceV1;
    await expect(store.commitFact({ key: rootKey, lifecycle: 'running', execution })).resolves.toMatchObject({
      lifecycle: 'waiting_for_approval',
      execution,
    });

    const opened = openWorkflowProgressStoredEnvelopeV1({
      mode: 'plain', binding, envelope: parseWorkflowStoredContentEnvelopeV1(persistedEnvelope),
    });
    expect(opened).toMatchObject({
      kind: 'available',
      content: {
        result: { changed: true },
        execution,
        interaction: { requests: { 'permission-1': { tool: 'Write', arguments: toolInput } } },
      },
    });

    await expect(requestStore.completeRequest({
      requestId: 'permission-1',
      status: 'approved',
      decision: 'approved',
    })).resolves.toBe(true);
    expect(execute).toHaveBeenLastCalledWith(expect.objectContaining({
      operation: 'invocations.fact',
      lifecycle: 'running',
    }));

    await store.commitFact({ key: rootKey, lifecycle: 'completed' });
    await requestStore.publishRequestAndWait({
      requestId: 'permission-late', toolName: 'Write', toolInput: { path: '/repo/late.txt' }, createdAt: 3,
    });
    expect(execute).toHaveBeenLastCalledWith(expect.objectContaining({
      operation: 'invocations.fact',
      lifecycle: 'completed',
    }));
  });

  it('retires a still-outstanding request when its invocation settles', async () => {
    // The native answer is applied before its durable completion write, so the
    // turn can settle the row first. The server refuses any later content write
    // to a settled row, so a request left there would stay answerable forever.
    const rootId = 'root-settled-interaction';
    const rootIndex = {
      id: rootId, runId, sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0',
      contentRevision: '0', lifecycle: 'running' as const, createdAt: now, updatedAt: now,
    };
    const binding = {
      v: 1 as const, purpose: 'invocation_progress' as const, accountId, runId,
      recordId: rootId, sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0',
    };
    let persistedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
      mode: 'plain', binding, progress: {
        kind: 'happier.workflow-progress.v1', invocationPath: { blockId: '$root', scope: [] },
        blockKind: 'root', attempt: '0', logicalInvocationRecordId: rootId,
      },
    }));
    const execute = vi.fn(async (operation: Readonly<Record<string, unknown>>) => {
      if (operation.operation === 'invocations.get') {
        return { invocation: { index: rootIndex, contentEnvelope: persistedEnvelope }, parentRevision: 0 };
      }
      if (operation.operation === 'invocations.fact') {
        persistedEnvelope = operation.contentEnvelope as string;
        return { ...rootIndex, lifecycle: operation.lifecycle, parentRevision: 1 };
      }
      throw new Error(`unexpected:${String(operation.operation)}`);
    });
    const store = await DurableWorkflowCoordinatorStore.load({
      accountId, runId, parentAttempt: 0, storage: { execute },
      encryption: { witness: { mode: 'plain', version: 1, contentKeyFingerprint: null }, runCrypto: { mode: 'plain' } },
      rootRecordId: rootId,
      checkpoint: { kind: 'happier.workflow-checkpoint.v1', rootRecordId: rootId, nextSequence: '1', frontier: { nextBlockOrdinal: 0, paused: false } },
      revision: 0,
    });
    const rootKey = workflowInvocationKey({ runId, blockId: '$root', scope: [], attempt: 0 });
    const requestStore = new AgentStateRequestStore({
      target: store.createInteractionPersistenceTarget(rootKey),
      logPrefix: '[WORKFLOW TEST]',
    });
    await requestStore.publishRequestAndWait({
      requestId: 'permission-1', toolName: 'Bash', toolInput: { command: 'echo settled' }, createdAt: 1,
    });

    await store.commitFact({ key: rootKey, lifecycle: 'completed', result: 'settled' });

    const opened = openWorkflowProgressStoredEnvelopeV1({
      mode: 'plain', binding, envelope: parseWorkflowStoredContentEnvelopeV1(persistedEnvelope),
    });
    expect(opened).toMatchObject({ kind: 'available', content: { result: 'settled' } });
    const interaction = opened.kind === 'available' ? opened.content.interaction : undefined;
    const requests = interaction && typeof interaction === 'object' && !Array.isArray(interaction)
      ? (interaction as Readonly<Record<string, unknown>>).requests : undefined;
    expect(requests ?? {}).toEqual({});
  });

  it.each([
    { mode: 'plain', committed: false }, { mode: 'plain', committed: true },
    { mode: 'e2ee', committed: false }, { mode: 'e2ee', committed: true },
  ] as const)('only acknowledges a second Workflow permission after the write commits ($mode, committed=$committed)', async ({ mode, committed }) => {
    const rootId = 'permission-write-root';
    const leafId = 'permission-write-leaf';
    const runDataKey = new Uint8Array(32).fill(7);
    const encryption: WorkflowRunEncryptionV1 = {
      witness: { mode, version: 1, contentKeyFingerprint: mode === 'plain' ? null : 'a'.repeat(64) },
      runCrypto: mode === 'plain' ? { mode } : { mode, runDataKey },
    };
    const seal = encryption.runCrypto.mode === 'plain'
      ? encryption.runCrypto : { ...encryption.runCrypto, randomBytes: getRandomBytes };
    const checkpoint = {
      kind: 'happier.workflow-checkpoint.v1' as const, rootRecordId: rootId,
      nextSequence: '1', frontier: { nextBlockOrdinal: 0, paused: false },
    };
    const boundary = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope: 'accepted' });
    await boundary.execute({
      operation: 'initialize', runId, expectedRevision: 0, checkpointEnvelope: 'checkpoint',
      rootInvocation: {
        id: rootId,
        contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
          ...seal,
          binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: rootId,
            sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0' },
          progress: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId: '$root', scope: [] },
            blockKind: 'root', attempt: '0', logicalInvocationRecordId: rootId },
        })),
      },
    });
    const writeError = new Error('second permission write interrupted');
    let interruptWrite = false;
    const storage = { execute: async (operation: Parameters<typeof boundary.execute>[0]) => {
      if (!interruptWrite || operation.operation !== 'invocations.fact' || operation.invocationId !== leafId) {
        return boundary.execute(operation);
      }
      interruptWrite = false;
      if (committed) await boundary.execute(operation);
      throw writeError;
    } };
    const load = () => DurableWorkflowCoordinatorStore.load({
      accountId, runId, parentAttempt: 0, rootRecordId: rootId,
      checkpoint, revision: boundary.run().revision, encryption, storage,
    });
    const store = await load();
    const path = { blockId: 'work', scope: [] };
    const key = workflowInvocationKey({ runId, ...path, attempt: 0 });
    await store.ensureIntent({ key, recordId: leafId, runId, blockId: path.blockId, blockKind: 'step',
      path, memberOrdinal: '0', attempt: 0, acceptedAtMs: 1, lifecycle: 'running' });
    const requestStore = new AgentStateRequestStore({ target: store.createInteractionPersistenceTarget(key), logPrefix: '[WORKFLOW TEST]' });
    await requestStore.publishRequestAndWait({
      requestId: 'permission-1', toolName: 'Bash', toolInput: { command: 'echo first' }, createdAt: 1,
    });
    expect(store.read(key)?.lifecycle).toBe('waiting_for_approval');

    interruptWrite = true;
    const secondPublication = requestStore.publishRequestAndWait({
      requestId: 'permission-2', toolName: 'Bash', toolInput: { command: 'echo second' }, createdAt: 2,
    });
    if (committed) await expect(secondPublication).resolves.toBeUndefined();
    else await expect(secondPublication).rejects.toBe(writeError);

    const reopened = await load();
    await expect(reopened.readByLogicalInvocation(leafId)).resolves.toMatchObject({ lifecycle: 'waiting_for_approval' });
    expect(reopened.createInteractionPersistenceTarget(key).readState()?.requests).toEqual({
      'permission-1': expect.objectContaining({ tool: 'Bash', arguments: { command: 'echo first' } }),
      ...(committed ? { 'permission-2': expect.objectContaining({ tool: 'Bash', arguments: { command: 'echo second' } }) } : {}),
    });
  });

  it('keeps waiting when a Review Action records the native run that already asked a question', async () => {
    const rootId = 'root-review-question';
    const encryption: WorkflowRunEncryptionV1 = { witness: { mode: 'plain', version: 1, contentKeyFingerprint: null }, runCrypto: { mode: 'plain' } };
    const checkpoint = { kind: 'happier.workflow-checkpoint.v1' as const, rootRecordId: rootId,
      nextSequence: '1', frontier: { nextBlockOrdinal: 0, paused: false } };
    const boundary = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope: 'accepted' });
    await boundary.execute({ operation: 'initialize', runId, expectedRevision: 0, checkpointEnvelope: 'checkpoint', rootInvocation: {
      id: rootId, contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
        binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: rootId, sequence: '0',
          parentRecordId: null, memberOrdinal: '0', attempt: '0' },
        progress: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId: '$root', scope: [] },
          blockKind: 'root', attempt: '0', logicalInvocationRecordId: rootId } })),
    } });
    const store = await DurableWorkflowCoordinatorStore.load({ accountId, runId, parentAttempt: 0, rootRecordId: rootId,
      checkpoint, revision: boundary.run().revision, encryption, storage: boundary });
    const path = { blockId: 'reviewer', scope: [] };
    const key = workflowInvocationKey({ runId, ...path, attempt: 0 });
    const execution = { kind: 'action' as const, actionId: REVIEW_START_ACTION_ID_V1, actionRequestId: 'request',
      localInputId: 'input', input: {} };
    await store.ensureIntent({ key, recordId: 'reviewer-leaf', runId, blockId: path.blockId, blockKind: 'action', path,
      memberOrdinal: '0', attempt: 0, acceptedAtMs: 1, lifecycle: 'admitting', execution });
    const requestStore = new AgentStateRequestStore({ target: store.createInteractionPersistenceTarget(key), logPrefix: '[WORKFLOW TEST]' });
    await requestStore.publishRequestAndWait({
      requestId: 'question', toolName: 'AskUserQuestion', toolInput: { questions: [] }, createdAt: 1,
    });
    const recorded = await store.commitFact({ key, lifecycle: 'running', execution: {
      ...execution, awaitedRuns: [{ key: 'reviewer', runId: 'reviewer-native' }],
    } });
    expect(recorded).toMatchObject({ lifecycle: 'waiting_for_approval', execution: { awaitedRuns: [{ runId: 'reviewer-native' }] } });
  });

  it.each([false, true])('acknowledges a competing terminal fact only when its reply custody matches (matching=%s)', async matching => {
    const rootId = 'root-reply-conflict';
    const encryption: WorkflowRunEncryptionV1 = { witness: { mode: 'plain', version: 1, contentKeyFingerprint: null }, runCrypto: { mode: 'plain' } };
    const checkpoint = { kind: 'happier.workflow-checkpoint.v1' as const, rootRecordId: rootId,
      nextSequence: '1', frontier: { nextBlockOrdinal: 0, paused: false } };
    const boundary = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope: 'accepted' });
    await boundary.execute({ operation: 'initialize', runId, expectedRevision: 0, checkpointEnvelope: 'checkpoint', rootInvocation: {
      id: rootId, contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
        binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: rootId, sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0' },
        progress: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId: '$root', scope: [] }, blockKind: 'root', attempt: '0', logicalInvocationRecordId: rootId } })),
    } });
    const load = () => DurableWorkflowCoordinatorStore.load({ accountId, runId, parentAttempt: 0, rootRecordId: rootId,
      checkpoint, revision: boundary.run().revision, encryption, storage: boundary });
    const coordinator = await load();
    const key = workflowInvocationKey({ runId, blockId: 'work', scope: [], attempt: 0 });
    const leaf = await coordinator.ensureIntent({ key, recordId: 'reply-conflict-leaf', runId, blockId: 'work', blockKind: 'step',
      path: { blockId: 'work', scope: [] }, memberOrdinal: '0', attempt: 0, acceptedAtMs: 1, lifecycle: 'running' });
    const replyOutcome = { kind: 'answer' as const, result: { sessionId: 'session-1', messageId: 'exact-result' } };
    // A second real durable owner represents recovery observing the same
    // ordinary retained turn before or after its independent C2 settlement.
    const recovery = await load();
    await recovery.readByLogicalInvocation(leaf.recordId);
    await recovery.commitFact({ key, lifecycle: 'completed', result: 'answer', ...(matching ? { replyOutcome } : {}) });
    const completion = coordinator.commitFact({ key, lifecycle: 'completed', result: 'answer', replyOutcome });
    if (matching) await expect(completion).resolves.toMatchObject({ lifecycle: 'completed', replyOutcome });
    else await expect(completion).rejects.toThrow('currentness_conflict');
    expect((await recovery.read(key))?.replyOutcome).toEqual(matching ? replyOutcome : undefined);
  });

  it('serializes facts for one invocation row so concurrent workspace commits cannot erase each other', async () => {
    const rootId = 'root-1';
    const rootIndex = {
      id: rootId,
      runId,
      sequence: '0',
      parentRecordId: null,
      memberOrdinal: '0',
      attempt: '0',
      contentRevision: '0', lifecycle: 'running' as const,
      createdAt: now,
      updatedAt: now,
    };
    const rootProgress = {
      kind: 'happier.workflow-progress.v1' as const,
      invocationPath: { blockId: '$root', scope: [] },
      blockKind: 'root' as const,
      attempt: '0',
      logicalInvocationRecordId: rootId,
    };
    const rootEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
      mode: 'plain',
      binding: {
        v: 1,
        purpose: 'invocation_progress',
        accountId,
        runId,
        recordId: rootId,
        sequence: '0',
        parentRecordId: null,
        memberOrdinal: '0',
        attempt: '0',
      },
      progress: rootProgress,
    }));
    let persistedEnvelope = rootEnvelope;
    let releaseFirst!: () => void;
    const firstRelease = new Promise<void>((resolve) => { releaseFirst = resolve; });
    let factCalls = 0;
    const execute = vi.fn(async (operation: Readonly<Record<string, unknown>>) => {
      if (operation.operation === 'invocations.get') {
        return { invocation: { index: rootIndex, contentEnvelope: persistedEnvelope }, parentRevision: 0 };
      }
      if (operation.operation === 'invocations.fact') {
        factCalls += 1;
        if (factCalls === 1) await firstRelease;
        persistedEnvelope = operation.contentEnvelope as string;
        return { ...rootIndex, parentRevision: 0 };
      }
      throw new Error(`unexpected:${String(operation.operation)}`);
    });
    const store = await DurableWorkflowCoordinatorStore.load({
      accountId,
      runId,
      parentAttempt: 0,
      storage: { execute },
      encryption: { witness: { mode: 'plain', version: 1, contentKeyFingerprint: null }, runCrypto: { mode: 'plain' } },
      rootRecordId: rootId,
      checkpoint: {
        kind: 'happier.workflow-checkpoint.v1',
        rootRecordId: rootId,
        nextSequence: '1',
        frontier: { nextBlockOrdinal: 0, paused: false },
      },
      revision: 0,
    });
    const rootKey = workflowInvocationKey({ runId, blockId: '$root', scope: [], attempt: 0 });
    const creationIntent = {
      kind: 'git_worktree' as const,
      sourceDirectory: '/repo',
      baseRef: 'a'.repeat(40),
      displayName: 'workflow-root',
      branchMode: 'new' as const,
    };
    const descriptor = { machineId, directory: '/worktree', checkoutRootPath: '/worktree' };

    const first = store.commitFact({ key: rootKey, lifecycle: 'running', workspace: { creationIntent },
      resultProvenance: { report: { notificationCondition: 'suppressed' } } });
    await Promise.resolve();
    const second = store.commitFact({ key: rootKey, lifecycle: 'running', workspace: { descriptor },
      resultProvenance: { report: { notificationCondition: 'matched' }, other: { notificationCondition: 'suppressed' } } });
    await Promise.resolve();
    releaseFirst();
    await Promise.all([first, second]);
    expect(await store.read(rootKey)).toMatchObject({ resultProvenance: {
      report: { notificationCondition: 'matched' }, other: { notificationCondition: 'suppressed' },
    } });

    const opened = openWorkflowProgressStoredEnvelopeV1({
      mode: 'plain',
      binding: {
        v: 1,
        purpose: 'invocation_progress',
        accountId,
        runId,
        recordId: rootId,
        sequence: '0',
        parentRecordId: null,
        memberOrdinal: '0',
        attempt: '0',
      },
      envelope: parseWorkflowStoredContentEnvelopeV1(persistedEnvelope),
    });
    expect(opened).toMatchObject({
      kind: 'available',
      content: { workspace: { creationIntent, descriptor } },
    });
  });

  it('derives Automation host authority only from the normalized frozen program', () => {
    // The definition itself is valid, so the rejection isolates the caller
    // supplied `authorization` rather than an empty block list.
    const stored = {
      inlineDefinition: { version: 1, inputs: [], defaults: {}, blocks: [onlyStep] },
      workspace: { directory: '/repo' },
      executionTarget: { kind: 'session' },
    };
    expect(AutomationStoredWorkflowDefinitionV2Schema.safeParse(stored).success).toBe(true);
    expect(AutomationStoredWorkflowDefinitionV2Schema.safeParse({
      ...stored,
      authorization: { admittedPermissionCeiling: 'yolo', principal: { kind: 'host' } },
    }).success).toBe(false);
  });

  it('keeps the structural root running when the parent is recoverably interrupted', () => {
    expect(projectWorkflowRootSettlementLifecycle('interrupted', 'running')).toBe('running');
    expect(projectWorkflowRootSettlementLifecycle('failed', 'running')).toBe('failed');
  });


  it('requests same-transition custody settlement for every terminal result', () => {
    expect(projectWorkflowTerminalCustodySettlement('succeeded')).toBe('settled');
    expect(projectWorkflowTerminalCustodySettlement('failed')).toBe('settled');
    expect(projectWorkflowTerminalCustodySettlement('cancelled')).toBe('settled');
    expect(projectWorkflowTerminalCustodySettlement('outcome_uncertain')).toBe('settled');
    expect(projectWorkflowTerminalCustodySettlement('interrupted')).toBeUndefined();
    expect(projectWorkflowTerminalCustodySettlement('paused')).toBeUndefined();
  });

  it('rejects a Run admitted for another Machine before initializing workflow progress', async () => {
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId },
      acceptedSnapshot: {
        startedBy: 'trigger',
        definition: { version: 1, inputs: [], defaults: {}, blocks: [onlyStep] },
        authoredDefinition: { version: 1, inputs: [], defaults: {}, blocks: [onlyStep] },
        workDepth: 0, metadata: null, materializedLeaves: [], frozenChildren: {},
        inputs: {},
        machineId: 'machine-other',
        executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId: 'machine-other', directory: '/repo', checkoutRootPath: '/repo' } },
        authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
        source: { kind: 'automation', automationId: 'automation-1' },
      },
    }));
    const execute = vi.fn(async (operation: Readonly<Record<string, unknown>>) => {
      if (operation.operation !== 'get') throw new Error(`unexpected:${String(operation.operation)}`);
      return {
        run: { sourceArtifactId: null, ownerAccountId: 'account-1', visibleTeamId: null,
          attentionRequired: false, failureUnseen: false, invocationAttentionRequired: false, attentionSeenFailureAt: null, finishedAt: null,
          id: runId, origin: { kind: 'automation', automationId: 'automation-1' }, state: 'queued', revision: 0,
          machineId: 'machine-other', workflowCustodyState: 'pending', originDeliveryAckRevision: null,
          availability, createdAt: now, updatedAt: now,
        },
        acceptedEnvelope,
        checkpointEnvelope: null,
        resultEnvelope: null,
        keyCensus: createPlainWorkflowRunKeyCensusFixture({ runId, accountId }),
      };
    });
    const coordinate = createProductionWorkflowRunCoordinator({
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' }),
      token: 'token', accountId, machineId,
      resolveAccountEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      isAcceptedAuthorizationCurrent: async () => true,
      execution: productionExecution(),
      onCommittedTransition: vi.fn(),
      storage: { observeChanges: quietStorageChanges, execute },
    });
    await expect(coordinate({ runId, attempt: 0, expectedRevision: 0,
      accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null }, acceptedEnvelope,
      automationEvidenceEnvelope: null })).resolves.toEqual({ state: 'failed', reason: 'workspace_conflict' });
    expect(execute).toHaveBeenCalledOnce();
  });

  it('prepares a projectless Action Link only on the invocation Machine', async () => {
    const pathIsDirectory = vi.fn(async () => false);
    const coordinate = createProductionWorkflowRunCoordinator({
      token: 'token', accountId, machineId,
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation' }),
      resolveAccountEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      isAcceptedAuthorizationCurrent: async () => true,
      execution: productionExecution(),
      prepareAcceptedWorkspaceTarget: input => prepareWorkflowAcceptedWorkspaceTarget({
        ...input, env: { HOME: '/actor-home' }, platform: 'linux', pathIsDirectory,
      }),
      onCommittedTransition: vi.fn(),
      storage: { observeChanges: quietStorageChanges, execute: vi.fn() },
    });
    const claim = (admittedMachineId: string) => coordinate({
      runId, attempt: 0, expectedRevision: 0,
      accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
      automationId: 'automation-1', scopeSessionId: null, workflowDefinitionId: 'builtin:repository-review',
      automationCause: { kind: 'trigger', triggerKind: 'action', triggerId: 'trigger-1', triggerRevision: 1,
        occurrenceKey: 'occurrence-1', occurredAt: 1, evidence: { actionId: 'deployments.deploy',
          requestId: 'material-action-request', phase: 'after', status: 'succeeded', machineId: admittedMachineId } },
      causeWorkDepth: 0,
      definitionEnvelope: JSON.stringify({ t: 'plain', v: { executionTarget: { kind: 'session' },
        workflowTarget: { workflowDefinitionId: 'builtin:repository-review', owner: null },
        inputs: { cwd: '/actor-home', reviewers: [], instructions: 'Review the actor workspace' } } }),
      automationEvidenceEnvelope: null,
    });
    await expect(claim('other-machine')).resolves.toMatchObject({ state: 'failed', reason: 'source_unavailable' });
    expect(pathIsDirectory).not.toHaveBeenCalled();
    await expect(claim(machineId)).resolves.toMatchObject({ state: 'failed', reason: 'workspace_unavailable' });
    expect(pathIsDirectory).toHaveBeenCalledExactlyOnceWith('/actor-home');
  });

  it.each([
    { name: 'its folder', reason: 'workspace_unavailable', looked: ['/srv/agent-user'] },
    { name: 'the reason when that user is not ready', reason: 'agent_isolation_unavailable', looked: [] },
  ])('gives a scheduled Run without a folder the one of the Agent user: $name', async ({ reason, looked }) => {
    const pathIsDirectory = vi.fn(async () => false);
    const coordinate = createProductionWorkflowRunCoordinator({
      token: 'token', accountId, machineId,
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation' }),
      resolveAccountEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      isAcceptedAuthorizationCurrent: async () => true,
      execution: productionExecution(),
      resolveRequesterFolder: async () => {
        if (reason === 'workspace_unavailable') return '/srv/agent-user';
        throw Object.assign(new Error(reason), { code: reason });
      },
      prepareAcceptedWorkspaceTarget: input => prepareWorkflowAcceptedWorkspaceTarget({ ...input,
        env: { HOME: '/home/daemon' }, platform: 'linux', pathIsDirectory }),
      onCommittedTransition: vi.fn(),
      storage: { observeChanges: quietStorageChanges, execute: vi.fn() },
    });
    await expect(coordinate({
      runId, attempt: 0, expectedRevision: 0,
      accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
      automationId: 'automation-1', automationCause: { kind: 'manual', invokedAt: 1 }, causeWorkDepth: 0,
      definitionEnvelope: JSON.stringify({ t: 'plain', v: {
        inlineDefinition: { version: 1, inputs: [], defaults: {}, blocks: [onlyStep] },
        workspace: { directory: '~', sessionPlacement: { kind: 'preset', homeId: 'srv_home', presetId: 'cloud' } },
        executionTarget: { kind: 'session' },
      } }),
      automationEvidenceEnvelope: null,
    })).resolves.toMatchObject({ state: 'failed', reason });
    expect(pathIsDirectory.mock.calls).toEqual(looked.map(path => [path]));
  });

  const clonedProjectFiles = { kind: 'git_clone', source: { provider: { id: 'happier.scm.forge.github/github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
    repository: { nameWithOwner: 'org/repo' }, protocol: 'https' }, branch: 'main' };
  it.each([
    { name: 'its home folder', files: {}, placement: {} },
    { name: 'the repository the set names', files: { projectFiles: clonedProjectFiles },
      placement: { sessionPlacement: { kind: 'machine', target: { serverId: 'srv_home', machineId },
        projectFiles: clonedProjectFiles } } },
  ])('starts a scheduled Run of a Machine Pool on the computer that got it, in $name', async ({ files, placement }) => {
    const prepareAcceptedWorkspaceTarget = vi.fn(async () => ({ ok: false as const, code: 'workspace_unavailable' as const }));
    const coordinate = createProductionWorkflowRunCoordinator({
      token: 'token', accountId, machineId,
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation' }),
      resolveAccountEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      isAcceptedAuthorizationCurrent: async () => true,
      execution: { ...productionExecution(), serverId: 'local-profile', serverIdentityId: 'srv_home' },
      prepareAcceptedWorkspaceTarget,
      onCommittedTransition: vi.fn(),
      storage: { observeChanges: quietStorageChanges, execute: vi.fn() },
    });
    await expect(coordinate({
      runId, attempt: 0, expectedRevision: 0,
      accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
      automationId: 'automation-1', automationCause: { kind: 'manual', invokedAt: 1 }, causeWorkDepth: 0,
      definitionEnvelope: JSON.stringify({ t: 'plain', v: {
        inlineDefinition: { version: 1, inputs: [], defaults: {}, blocks: [onlyStep] },
        workspace: { directory: '~', sessionPlacement: { kind: 'pool', homeId: 'srv_home',
          poolId: '8f1c2d34-5a6b-4c7d-8e9f-0a1b2c3d4e5f', ...files } },
        executionTarget: { kind: 'session' },
      } }),
      automationEvidenceEnvelope: null,
    })).resolves.toMatchObject({ state: 'failed', reason: 'workspace_unavailable' });
    expect(prepareAcceptedWorkspaceTarget).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      projectTarget: { machineId, directory: '~', ...placement } }));
  });

  it('resolves an Automation workspace reference from current settings at claim admission', async () => {
    const oldRef: import('@happier-dev/protocol').WorkspaceRefV1 = {
      id: 'workspace-1', serverId: 'server-1', machineId,
      rootPath: '/old-root', createdAtMs: 1,
    };
    const currentRef: import('@happier-dev/protocol').WorkspaceRefV1 = {
      id: 'workspace-1', serverId: 'srv_home', machineId,
      rootPath: '/current-root', createdAtMs: 2,
    };
    let currentWorkspaceRefs: readonly import('@happier-dev/protocol').WorkspaceRefV1[] = [oldRef];
    let resolvedRef: import('@happier-dev/protocol').WorkspaceRefV1 | null = null;
    const coordinate = createProductionWorkflowRunCoordinator({
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' }),
      token: 'token', accountId, machineId,
      resolveAccountEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      isAcceptedAuthorizationCurrent: async () => true,
      execution: { ...productionExecution(), serverId: 'local-profile', serverIdentityId: 'srv_home' },
      resolveCurrentWorkspaceRefs: async () => currentWorkspaceRefs,
      prepareAcceptedWorkspaceTarget: async ({ projectTarget, resolveWorkspaceRef }) => {
        expect(projectTarget).toEqual({ machineId, directory: '/old-root', workspaceRefId: 'workspace-1' });
        resolvedRef = resolveWorkspaceRef?.('workspace-1') ?? null;
        return { ok: false as const, code: 'workspace_unavailable' as const };
      },
      onCommittedTransition: vi.fn(),
      storage: { observeChanges: quietStorageChanges, execute: vi.fn() },
    });
    currentWorkspaceRefs = [currentRef];

    await expect(coordinate({
      runId,
      attempt: 0,
      expectedRevision: 0,
      accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
      automationId: 'automation-1',
      automationCause: { kind: 'manual', invokedAt: 1 },
      causeWorkDepth: 0,
      definitionEnvelope: JSON.stringify({
        t: 'plain',
        v: {
          inlineDefinition: { version: 1, inputs: [], defaults: {}, blocks: [onlyStep] },
          workspace: { directory: '/old-root', workspaceRefId: 'workspace-1' },
          executionTarget: { kind: 'session' },
        },
      }),
      automationEvidenceEnvelope: null,
    })).resolves.toEqual({ state: 'failed', reason: 'workspace_unavailable', admission: 'refused' });
    expect(resolvedRef).toEqual(currentRef);

    currentWorkspaceRefs = [];
    resolvedRef = oldRef;
    await expect(coordinate({
      runId: '1d4dd16c-d69b-4115-a3b0-e3c92f47f3bd',
      attempt: 0,
      expectedRevision: 0,
      accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
      automationId: 'automation-1',
      automationCause: { kind: 'manual', invokedAt: 2 },
      causeWorkDepth: 0,
      definitionEnvelope: JSON.stringify({
        t: 'plain',
        v: {
          inlineDefinition: { version: 1, inputs: [], defaults: {}, blocks: [onlyStep] },
          workspace: { directory: '/old-root', workspaceRefId: 'workspace-1' },
          executionTarget: { kind: 'session' },
        },
      }),
      automationEvidenceEnvelope: null,
    })).resolves.toEqual({ state: 'failed', reason: 'workspace_unavailable', admission: 'refused' });
    expect(resolvedRef).toBeNull();
  });

  it('resolves a missing live Artifact through the Account owner and refuses it before effects', async () => {
    const release = publishServerHttpRuntimeOrigin('https://claim-home.example.test/', 'https');
    const get = vi.spyOn(axios, 'get').mockResolvedValue({ status: 404, data: {} });
    const execute = vi.fn();
    const coordinate = createProductionWorkflowRunCoordinator({
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' }),
      token: 'token', accountId, machineId,
      resolveAccountEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      isAcceptedAuthorizationCurrent: async () => true,
      execution: productionExecution(), onCommittedTransition: vi.fn(), storage: { observeChanges: quietStorageChanges, execute },
    });
    try {
      await expect(coordinate({
        runId, attempt: 0, expectedRevision: 0, automationId: 'automation-1',
        accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
        workflowDefinitionId: runId, causeWorkDepth: 0,
        automationCause: { kind: 'manual', invokedAt: 1 },
        definitionEnvelope: JSON.stringify({ t: 'plain', v: {
          workflowTarget: { workflowDefinitionId: runId, owner: { kind: 'account', accountId } },
          workspace: { directory: '/repo' }, executionTarget: { kind: 'session' },
        } }),
      })).resolves.toEqual({ state: 'failed', reason: 'source_unavailable', admission: 'refused' });
      expect(get).toHaveBeenCalledWith(`https://claim-home.example.test/v1/artifacts/${runId}`, expect.any(Object));
      expect(execute).not.toHaveBeenCalled();
      get.mockClear();
      const failRun = vi.fn(async () => {});
      await executeClaimedRun({
        machineId, coordinateWorkflowRun: coordinate,
        heartbeatMs: 60_000, leaseDurationMs: 120_000,
        claimClient: { heartbeatRun: vi.fn(async (request: { leaseDurationMs: number }) => Date.now() + request.leaseDurationMs), failRun },
        resolveAutomationAccountEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
        claimed: { protocol: 'v3', accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
          automation: { id: 'automation-1', name: 'missing source', enabled: true, workflowDefinitionId: runId },
          run: { id: runId, automationId: 'automation-1', attempt: 0, leaseExpiresAt: Date.now() + 120_000, revision: 0, recipeKind: 'workflow-v2',
            triggerId: null, cause: { kind: 'manual', invokedAt: 1 }, causeWorkDepth: 0,
            resultDelivery: { kind: 'none' }, executionInputEnvelope: JSON.stringify({ t: 'plain', v: {
              workflowTarget: { workflowDefinitionId: runId, owner: { kind: 'account', accountId } },
              workspace: { directory: '/repo' }, executionTarget: { kind: 'session' },
            } }),
          },
        },
      });
      expect(failRun).toHaveBeenCalledWith(expect.objectContaining({ errorCode: 'source_unavailable' }));
      expect(get).toHaveBeenCalledWith(`https://claim-home.example.test/v1/artifacts/${runId}`, expect.any(Object));
    } finally {
      get.mockRestore(); release();
    }
  });

  it.each(['self', 'legacy'] as const)('checks the %s owner seal before automatically opening a saved Workflow', async suite => {
    const machineKey = new Uint8Array(32).fill(7);
    const credentials = { token: 'token', encryption: {
      type: 'dataKey' as const, publicKey: x25519.getPublicKey(machineKey), machineKey, contentRoot: new Uint8Array(32).fill(17),
    } };
    const material = createCliAccountScopedCryptoMaterialSnapshot(credentials);
    if (!material) throw new Error('Expected the Account key snapshot');
    const key = await createResourceDataKey({ mode: 'e2ee', suite, purpose: 'artifact', credentials });
    if (key.mode !== 'e2ee') throw new Error('Expected the encrypted Artifact fixture');
    const encode = (value: unknown) => encodeBase64(encryptWithDataKey(value, key.dataKey));
    const artifactUrl = `https://claim-home.example.test/v1/artifacts/${runId}`;
    const release = publishServerHttpRuntimeOrigin('https://claim-home.example.test/', 'https');
    const get = vi.spyOn(axios, 'get').mockImplementation(async (url) => {
      if (url === artifactUrl) return { status: 200, data: {
        id: runId, ownerAccountId: accountId, access: 'owner', encryptionMode: 'e2ee', dataEncryptionKey: key.dataEncryptionKey,
        headerVersion: 3, bodyVersion: 3, seq: 3, createdAt: 1, updatedAt: 3,
        header: encode({ kind: 'workflow-definition.v1', definitionId: runId,
          revision: { headerVersion: 3, bodyVersion: 3 }, metadata: { title: 'Current source' } }),
        body: encode({ body: JSON.stringify({ kind: 'workflow-definition.v1',
          definition: { version: 1, inputs: [], defaults: {
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } },
          }, blocks: [onlyStep] },
        }) }),
      } };
      if (url === `${artifactUrl}/access/recipients`) return { status: 403, data: { error: 'artifact_access_forbidden' } };
      throw new Error(`Unexpected source read ${url}`);
    });
    try {
      const read = resolveWorkflowTriggerClaimSource({
        target: { kind: 'workflow', ref: runId }, credentials,
        encryption: { kind: 'available',
          witness: { mode: 'e2ee', version: 1, contentKeyFingerprint: material.contentPublicKeyFingerprint },
          material },
      });
      if (suite === 'self') {
        await expect(read).resolves.toMatchObject({ kind: 'saved', revision: { headerVersion: 3, bodyVersion: 3 },
          definition: { blocks: [{ id: onlyStep.id }] } });
      } else {
        await expect(read).rejects.toMatchObject({ errorCode: 'saved_content_authorship_required',
          details: { savedContentKind: 'workflow' }, effectAttempted: false });
      }
      // This computer's own key carries no older recovery keys, so the source is the only read.
      expect(get.mock.calls.map(([url]) => url)).toEqual([artifactUrl]);
    } finally {
      get.mockRestore();
      release();
    }
  });

  it.each([
    { who: 'the person', access: 'owner', stored: 'self', bodyWrittenBy: accountId, savedBy: { kind: 'person', accountId } },
    { who: 'nobody known, for their own that an editor may have changed', access: 'owner', stored: 'self', savedBy: undefined },
    { who: 'nobody known, for one shared with them', access: 'edit', stored: 'legacy', savedBy: undefined },
    { who: 'nobody known, for one shared with them unencrypted', access: 'edit', stored: 'plain', savedBy: undefined },
    { who: 'nobody known, for one shared with them that only the Home calls theirs', access: 'edit', stored: 'legacy', bodyWrittenBy: accountId, savedBy: undefined },
    { who: 'nobody known, for one shared unencrypted that only the Home calls theirs', access: 'edit', stored: 'plain', bodyWrittenBy: accountId, savedBy: undefined },
  ] satisfies ReadonlyArray<{ who: string; access: 'owner' | 'edit'; stored: 'self' | 'legacy' | 'plain'; bodyWrittenBy?: string;
    savedBy: { kind: 'person'; accountId: string } | undefined }>)('names $who as the one who saved a Workflow that starts by itself on an encrypted Account', async ({ access, stored, bodyWrittenBy, savedBy }) => {
    const machineKey = new Uint8Array(32).fill(7);
    const credentials = { token: 'e30.eyJzdWIiOiJhY2NvdW50LTEifQ.signature', encryption: {
      type: 'dataKey' as const, publicKey: x25519.getPublicKey(machineKey), machineKey, contentRoot: new Uint8Array(32).fill(17),
    } };
    const material = createCliAccountScopedCryptoMaterialSnapshot(credentials);
    if (!material) throw new Error('Expected the Account key snapshot');
    const plain = stored === 'plain';
    const key = await createResourceDataKey({ mode: 'e2ee', suite: plain ? 'legacy' : stored, purpose: 'artifact', credentials });
    if (key.mode !== 'e2ee') throw new Error('Expected the encrypted Artifact fixture');
    const encode = (value: unknown) => plain ? encodePlainArtifactStoredContent(value) : encodeBase64(encryptWithDataKey(value, key.dataKey));
    const details = { v: 1, artifactId: runId, bodyVersion: 3, part: 'readers', facts: { savedBy: { kind: 'person', accountId } } };
    const release = publishServerHttpRuntimeOrigin('https://claim-home.example.test/', 'https');
    const get = vi.spyOn(axios, 'get').mockImplementation(async () => ({ status: 200, data: {
      id: runId, ownerAccountId: access === 'owner' ? accountId : 'account-2', access, ...(bodyWrittenBy ? { bodyWrittenBy } : {}),
      ...(plain ? { encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, provenance: plainDetails(3, { savedBy: { kind: 'person', accountId } }) }
        : { encryptionMode: 'e2ee', dataEncryptionKey: key.dataEncryptionKey,
          provenance: encodeArtifactRevisionDetailsFrameV1('e2ee', { readers: { t: 'encrypted', c: encode(details) } }) }),
      headerVersion: 3, bodyVersion: 3, seq: 3, createdAt: 1, updatedAt: 3,
      header: encode({ kind: 'workflow-definition.v1', definitionId: runId,
        revision: { headerVersion: 3, bodyVersion: 3 }, metadata: { title: 'Current source' } }),
      body: encode({ body: JSON.stringify({ kind: 'workflow-definition.v1', definition: { version: 1, inputs: [], defaults: {
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } }, blocks: [onlyStep] } }) }),
    } }));
    try {
      const source = await resolveWorkflowTriggerClaimSource({ target: { kind: 'workflow', ref: runId }, credentials,
        encryption: { kind: 'available', witness: { mode: 'e2ee', version: 1, contentKeyFingerprint: material.contentPublicKeyFingerprint }, material } });
      if (source?.kind !== 'saved') throw new Error('Expected the saved Workflow');
      expect(source.definition.blocks).toMatchObject([{ id: onlyStep.id }]);
      expect(source.savedBy).toEqual(savedBy);
    } finally {
      get.mockRestore();
      release();
    }
  });

  it('starts nothing from an own Workflow that the Home serves unencrypted to an encrypted Account', async () => {
    const release = publishServerHttpRuntimeOrigin('https://claim-home.example.test/', 'https');
    const get = vi.spyOn(axios, 'get').mockImplementation(async () => ({ status: 200, data: {
      id: runId, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, ownerAccountId: accountId, access: 'owner', encryptionMode: 'plain',
      headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1, bodyWrittenBy: accountId,
      provenance: plainDetails(1, { savedBy: { kind: 'person', accountId } }),
      header: encodePlainArtifactStoredContent({ kind: 'workflow-definition.v1', definitionId: runId,
        revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'From the Home' } }),
      body: encodePlainArtifactStoredContent({ body: JSON.stringify({ kind: 'workflow-definition.v1', definition: { version: 1, inputs: [], defaults: {
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } }, blocks: [onlyStep] } }) }),
    } }));
    const claim = (mode: 'plain' | 'e2ee') => resolveWorkflowTriggerClaimSource({ target: { kind: 'workflow', ref: runId },
      credentials: { token: 'e30.eyJzdWIiOiJhY2NvdW50LTEifQ.signature', encryption: null },
      encryption: { kind: 'available', witness: { mode, version: 1, contentKeyFingerprint: null } } });
    try {
      await expect(claim('e2ee')).rejects.toMatchObject({ code: 'artifact_account_mode_mismatch' });
      await expect(claim('plain')).resolves.toMatchObject({ kind: 'saved', savedBy: { kind: 'person', accountId } });
    } finally {
      get.mockRestore();
      release();
    }
  });

  it('reads a saved trigger source again after an edit through the real definition and Artifact owners', async () => {
    const release = publishServerHttpRuntimeOrigin('https://claim-home.example.test/', 'https');
    let version = 2;
    let prompt = 'Before edit';
    const get = vi.spyOn(axios, 'get').mockImplementation(async () => ({ status: 200, data: {
      id: runId, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
      ownerAccountId: accountId, access: 'owner', encryptionMode: 'plain', bodyWrittenBy: accountId,
      headerVersion: version, bodyVersion: version, seq: version, createdAt: 1, updatedAt: version,
      provenance: plainDetails(version, { savedBy: { kind: 'person', accountId } }),
      header: encodePlainArtifactStoredContent({ kind: 'workflow-definition.v1', definitionId: runId,
        revision: { headerVersion: version, bodyVersion: version }, metadata: { title: 'Live source' },
      }),
      body: encodePlainArtifactStoredContent({ body: JSON.stringify({ kind: 'workflow-definition.v1',
        definition: { version: 1, inputs: [], defaults: {
          agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } },
        }, blocks: [{ ...onlyStep, document: { text: prompt, references: [], attachments: [] } }] },
      }) }),
    } }));
    const params = {
      target: { kind: 'workflow' as const, ref: runId }, // The Account in this token owns the Workflow the Trigger names.
      credentials: { token: 'e30.eyJzdWIiOiJhY2NvdW50LTEifQ.signature', encryption: null },
      encryption: { kind: 'available' as const, witness: { mode: 'plain' as const, version: 1, contentKeyFingerprint: null } },
    };
    try {
      const first = await resolveWorkflowTriggerClaimSource(params);
      expect(first).toMatchObject({ kind: 'saved', revision: { headerVersion: 2, bodyVersion: 2 } });
      version = 3; prompt = 'After edit';
      const next = await resolveWorkflowTriggerClaimSource(params);
      expect(next).toMatchObject({ kind: 'saved', revision: { headerVersion: 3, bodyVersion: 3 }, savedBy: { kind: 'person', accountId },
        definition: { blocks: [{ document: { text: 'After edit' } }] },
      });
      expect(first).toMatchObject({ definition: { blocks: [{ document: { text: 'Before edit' } }] } });
      const captured = new Error('saved_snapshot_captured');
      const accepted: unknown[] = [];
      const coordinate = createProductionWorkflowRunCoordinator({
        resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' }),
        token: 'token', accountId, machineId,
        resolveAccountEncryption: async () => params.encryption,
        isAcceptedAuthorizationCurrent: async () => true,
        execution: { ...productionExecution(), credentials: params.credentials }, onCommittedTransition: vi.fn(),
        resolveMaterializationHost: productionMaterializationHost,
        prepareAcceptedWorkspaceTarget: async () => ({ ok: true,
          workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } },
        }),
        storage: { observeChanges: quietStorageChanges, execute: async (operation) => {
          if (operation.operation !== 'accepted-snapshot.resolve') throw new Error('unexpected_storage_effect');
          expect(operation.visibleTeamId).toBe('team-chosen');
          const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({
            mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId },
            envelope: parseWorkflowStoredContentEnvelopeV1(operation.acceptedEnvelope),
          });
          if (opened.kind !== 'available') throw new Error('snapshot_unavailable');
          accepted.push(opened.content);
          throw captured;
        } },
      });
      const claim = { runId, attempt: 0, expectedRevision: 0, automationId: 'automation-1',
        accountCurrentness: params.encryption.witness, workflowDefinitionId: runId, causeWorkDepth: 3,
        automationCause: { kind: 'manual' as const, invokedAt: 1 },
        definitionEnvelope: JSON.stringify({ t: 'plain', v: {
          visibleTeamId: 'team-chosen',
          workflowTarget: { workflowDefinitionId: runId, owner: { kind: 'account', accountId } },
          workspace: { directory: '/repo' }, executionTarget: { kind: 'session' },
        } }),
      };
      await expect(coordinate(claim)).rejects.toBe(captured);
      expect(accepted[0]).toMatchObject({ source: { kind: 'automation', automationId: 'automation-1',
        definitionId: runId, revision: { headerVersion: 3, bodyVersion: 3 }, savedBy: { kind: 'person', accountId } },
        workDepth: 3, metadata: { title: 'Live source' },
        definition: { blocks: [{ document: { text: 'After edit' } }] },
      });
      version = 4; prompt = 'Next firing';
      await expect(coordinate(claim)).rejects.toBe(captured);
      expect(accepted[1]).toMatchObject({ source: { revision: { headerVersion: 4, bodyVersion: 4 } },
        definition: { blocks: [{ document: { text: 'Next firing' } }] },
      });
      expect(accepted[0]).toMatchObject({ source: { revision: { headerVersion: 3, bodyVersion: 3 } },
        definition: { blocks: [{ document: { text: 'After edit' } }] },
      });
    } finally {
      get.mockRestore(); release();
    }
  });

  it('preserves cancellation from the Artifact boundary instead of classifying it as a missing source', async () => {
    const controller = new AbortController();
    const reason = new Error('claim_cancelled');
    controller.abort(reason);
    const get = vi.spyOn(axios, 'get');
    try {
      await expect(resolveWorkflowTriggerClaimSource({
        target: { kind: 'workflow', ref: runId }, credentials: { token: 'token', encryption: null },
        encryption: { kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } },
        signal: controller.signal,
      })).rejects.toBe(reason);
      expect(get).not.toHaveBeenCalled();
    } finally { get.mockRestore(); }
  });

  it('preserves transient Artifact errors instead of classifying them as missing trigger sources', async () => {
    const failure = Object.assign(new Error('connection reset'), { code: 'ECONNRESET' });
    const get = vi.spyOn(axios, 'get').mockRejectedValue(failure);
    try {
      await expect(resolveWorkflowTriggerClaimSource({
        target: { kind: 'workflow', ref: runId }, credentials: { token: 'token', encryption: null },
        encryption: { kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } },
      })).rejects.toBe(failure);
    } finally { get.mockRestore(); }
  });

  it('refuses an unavailable claim leaf with its block identity before snapshot effects', async () => {
    const execute = vi.fn();
    const coordinate = createProductionWorkflowRunCoordinator({
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' }),
      token: 'token', accountId, machineId,
      resolveAccountEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      isAcceptedAuthorizationCurrent: async () => true,
      execution: productionExecution(), onCommittedTransition: vi.fn(), storage: { observeChanges: quietStorageChanges, execute },
      resolveMaterializationHost: async (input) => ({ ...await productionMaterializationHost(input),
        effects: { resolveTargetAvailability: async () => false },
      }),
      prepareAcceptedWorkspaceTarget: async () => ({ ok: true,
        workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } },
      }),
    });
    await expect(coordinate({ runId, attempt: 0, expectedRevision: 0, automationId: 'automation-1',
      accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
      automationCause: { kind: 'manual', invokedAt: 1 }, causeWorkDepth: 0,
      definitionEnvelope: JSON.stringify({ t: 'plain', v: {
        inlineDefinition: { version: 1, inputs: [], defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } }, blocks: [onlyStep] },
        workspace: { directory: '/repo' }, executionTarget: { kind: 'session' },
      } }),
    })).resolves.toEqual({ state: 'failed', reason: 'target_unavailable', blockId: 'work', admission: 'refused',
      targetUnavailableReason: 'selection_unavailable' });
    expect(execute).not.toHaveBeenCalled();
  });

  it.each([
    { deliver: false, policy: { preset: 'important' }, selected: true, wake: true },
    { deliver: true, policy: { preset: 'important' }, selected: true, wake: true },
    { deliver: true, policy: { preset: 'quiet' }, selected: true, wake: false },
    { deliver: true, policy: { preset: 'custom', events: {} }, selected: false, wake: false },
    { deliver: true, policy: { preset: 'custom', events: { failed_or_stopped: { delivery: 'interrupt' } } }, selected: true, wake: true },
  ] satisfies Array<{ deliver: boolean; policy: FollowPolicyV1; selected: boolean; wake: boolean }>)('freezes trigger Run report policy $policy.preset into selected delivery ($deliver/$selected/$wake)', async ({ deliver, policy, selected, wake }) => {
    const captured = new Error('snapshot_captured');
    const preferenceRead = vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: {
      ...DEFAULT_SESSION_AUTO_FOLLOW_PREFERENCES_V1, ...DEFAULT_SESSION_FOLLOW_CREATION_POLICIES_V1, runReportPolicy: policy,
    } });
    const execute = vi.fn(async (operation: Readonly<Record<string, unknown>>) => {
      expect(operation.operation).toBe('accepted-snapshot.resolve');
      const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({
        mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId },
        envelope: parseWorkflowStoredContentEnvelopeV1(operation.acceptedEnvelope),
      });
      expect(opened).toMatchObject({ kind: 'available', content: { executionTarget: { kind: 'detached_run' }, machineId } });
      if (opened.kind !== 'available') throw new Error('snapshot_unavailable');
      expect(opened.content.source).toEqual({ kind: 'automation', automationId: 'automation-1' });
      expect(opened.content.origin).toEqual({ kind: 'direct', originSessionId: 'origin-session',
        authenticatedStarterV1: { requestRef: runId, requester: { serverId: 'server-1', accountId } } });
      expect(opened.content.resultDelivery).toEqual(deliver
        ? { kind: 'originating_session', originSessionId: 'origin-session', reportPolicy: policy } : undefined);
      // Opaque accepted bytes cannot establish the server's origin lookup or ack request.
      expect(operation.originSessionId).toBe('origin-session');
      expect(operation.resultDelivery).toEqual(deliver ? { kind: 'originating_session' } : undefined);
      if (deliver) {
        // Run storage is the boundary. The real producer, strict sealed snapshot,
        // source classification and origin input port remain composed beneath it.
        const failedRun = { ...createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct', originSessionId: 'origin-session' }, acceptedEnvelope: String(operation.acceptedEnvelope) }).run(),
          state: 'failed', revision: 1, originDeliveryAckRevision: 0 };
        const port = createWorkflowOriginContextInputPort({ accountId, originSessionId: 'origin-session', machineId,
          resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
          readDispatchFact: async () => 'not_dispatched', onDispatchedInput: () => {}, onError: error => { throw error; },
          storage: { execute: async request => {
            if (request.operation === 'run-key.census') return createPlainWorkflowRunKeyCensusFixture({ runId, accountId });
            if (request.operation === 'delivery.pull') return { runs: [{ run: failedRun, acceptedEnvelope: operation.acceptedEnvelope }] };
            if (request.operation === 'invocations.list') return { invocations: [], progressEnvelopesByInvocationId: {} };
            throw new Error('unexpected_report_effect');
          } },
        });
        const signal = new AbortController().signal;
        expect((await port.prepareWorkerUpdates!({ signal, maxUtf8Bytes: 65536 })).length).toBe(selected ? 1 : 0);
        const taken = await port.take(signal);
        if (wake) expect(taken).toMatchObject({ kind: 'worker_update' });
        else expect(taken).toBeNull();
      }
      throw captured;
    });
    const token = `header.${Buffer.from(JSON.stringify({ sub: accountId, session: 'terminal' })).toString('base64url')}.signature`;
    const coordinate = createProductionWorkflowRunCoordinator({
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' }),
      token, accountId, machineId,
      resolveAccountEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      isAcceptedAuthorizationCurrent: async () => true,
      execution: { ...productionExecution(), credentials: { token, encryption: null } }, onCommittedTransition: vi.fn(), storage: { observeChanges: quietStorageChanges, execute },
      resolveMaterializationHost: productionMaterializationHost,
      prepareAcceptedWorkspaceTarget: async () => ({ ok: true,
        workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } },
      }),
    });
    await expect(coordinate({ runId, attempt: 0, expectedRevision: 0, automationId: 'automation-1',
      accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null }, scopeSessionId: 'origin-session',
      automationCause: { kind: 'manual', invokedAt: 1 }, causeWorkDepth: 0,
      definitionEnvelope: JSON.stringify({ t: 'plain', v: {
        inlineDefinition: { version: 1, inputs: [], defaults: {
          agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } },
        }, blocks: [onlyStep] },
        workspace: { directory: '/repo' }, executionTarget: { kind: 'detached_run' },
        ...(deliver ? { onComplete: { kind: 'originating_session' } } : {}),
      } }),
    })).rejects.toBe(captured);
    expect(preferenceRead).toHaveBeenCalledTimes(deliver ? 1 : 0);
    preferenceRead.mockRestore();
  });

  it.each(['artifact_http_500', 'workflow_http_500', 'nested_workflow_http_500', 'nested_workflow_typed', 'nested_workflow_cancelled',
    'external_plugin', 'external_plugin_typed', 'retired_account', 'cancelled_claim'] as const)(
    'settles unavailable required admission sources through the real claim failure transport (%s)', async fault => {
    const release = publishServerHttpRuntimeOrigin('https://role-claim.example.test/', 'https');
    const credentials = { token: 'e30.eyJzdWIiOiJhY2NvdW50LTEifQ.signature', encryption: null } as const;
    const worker = new AbortController();
    const nested = fault.startsWith('nested_workflow');
    const pluginRole = fault.startsWith('external_plugin');
    const roleId = pluginRole ? 'plugin:external.roles/scout' : 'required-role';
    const reads: string[] = [];
    const childReads: string[] = [];
    const pluginReads: string[] = [];
    const get = vi.spyOn(axios, 'get').mockImplementation(async url => {
      const path = new URL(String(url)).pathname;
      reads.push(path);
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: {
        mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
      } };
      if (path === '/v2/account/settings') return { status: 200, data: { version: 1, content: { t: 'plain', v: {} } } };
      if (path === `/v1/artifacts/${runId}` && (fault === 'workflow_http_500' || nested)) {
        if (fault === 'nested_workflow_cancelled') worker.abort(new Error('claim_retired'));
        return { status: 500, data: { code: 'internal_error' } };
      }
      if (path === `/v1/artifacts/${roleId}`) {
        if (fault === 'cancelled_claim') worker.abort(new Error('claim_retired'));
        return { status: 500, data: { code: 'internal_error' } };
      }
      throw new Error(`unexpected_role_admission_read:${path}`);
    });
    const failures: ReturnType<typeof AutomationV3WorkerFailRequestSchema.parse>[] = [];
    const post = vi.spyOn(axios, 'post').mockImplementation(async (url, body: unknown) => {
      expect(url).toBe(`https://role-claim.example.test/v3/automations/runs/${runId}/fail`);
      // The real transport producer must be accepted by the server's exact strict consumer.
      failures.push(AutomationV3WorkerFailRequestSchema.parse(body));
      return { status: 200, data: {} };
    });
    const nativeStart = vi.fn(async () => { throw new Error('must_not_start_native_work'); });
    const execute = vi.fn(async () => { throw new Error('must_not_create_accepted_workflow'); });
    const readWorkflowDefinition: Parameters<typeof createCredentialedWorkflowMaterializationHostV1>[0]['readWorkflowDefinition'] = async (ref, signal) => {
      const key = formatWorkflowDefinitionRefV1(ref);
      childReads.push(key);
      // Definition acquisition is the external source boundary; materialization
      // and the refusal classifier remain real for typed plugin read errors.
      if (fault === 'nested_workflow_typed') throw Object.assign(new Error('child_target_unavailable'), { code: 'target_unavailable' });
      const source = await resolveWorkflowTriggerClaimSource({ target: { kind: 'workflow', ref: key }, credentials,
        encryption: { kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } },
        ...(signal ? { signal } : {}),
      });
      return source ? { ...source, sourceKey: key } : null;
    };
    const resolveMaterializer = createCredentialedWorkflowMaterializationHostV1({ credentials, accountId,
      callMachineAction: nativeStart, readWorkflowDefinition,
      readRoleSources: createRoleSourceReader({ artifactStore: createCredentialedAccountArtifactStore(credentials),
        accountId, readRawAccountSettings: async () => ({}), readPluginRoles: () => {
          pluginReads.push(roleId);
          if (fault === 'external_plugin') throw new Error('external_role_projection_unavailable');
          if (fault === 'external_plugin_typed') throw Object.assign(new Error('external_role_content_unavailable'), { code: 'content_unavailable' });
          return [];
        } }),
    });
    const coordinate = createProductionWorkflowRunCoordinator({
      token: credentials.token, accountId, machineId,
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' }),
      resolveAccountEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      isAcceptedAuthorizationCurrent: async () => true,
      execution: { ...productionExecution(), credentials, machineAdmissionTransport: nativeStart },
      onCommittedTransition: vi.fn(), storage: { observeChanges: quietStorageChanges, execute },
      prepareAcceptedWorkspaceTarget: async () => ({ ok: true,
        workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } } }),
      resolveMaterializationHost: async target => {
        if (nested) {
          const host = await productionMaterializationHost(target);
          return { ...host, effects: { ...host.effects,
            readWorkflowDefinition: ref => readWorkflowDefinition(ref, target.signal) } };
        }
        const host = await resolveMaterializer({ machineId, directory: target.directory, signal: target.signal });
        return { ...host, admitLeaf: (await productionMaterializationHost(target)).admitLeaf };
      },
    });
    try {
      await executeClaimedRun({ machineId, coordinateWorkflowRun: coordinate, signal: worker.signal,
        heartbeatMs: 60_000, leaseDurationMs: 120_000,
        claimClient: createAutomationClaimClient({ token: credentials.token, createPublisherHeader: async () => null }),
        resolveAutomationAccountEncryption: async () => {
          if (fault === 'retired_account') throw new Error('account_currentness_unavailable');
          return { kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } };
        },
        claimed: { protocol: 'v3', accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
          automation: { id: 'automation-1', name: 'Role source outage', enabled: true,
            ...(fault === 'workflow_http_500' ? { workflowDefinitionId: runId } : {}) },
          run: { id: runId, automationId: 'automation-1', attempt: 3, leaseExpiresAt: Date.now() + 120_000,
            revision: 4, recipeKind: 'workflow-v2', triggerId: null, cause: { kind: 'manual', invokedAt: 1 },
            causeWorkDepth: 0, resultDelivery: { kind: 'none' }, executionInputEnvelope: JSON.stringify({ t: 'plain', v: {
              ...(fault === 'workflow_http_500' ? { workflowTarget: { workflowDefinitionId: runId,
                owner: { kind: 'account', accountId } } } : { inlineDefinition: { version: 1, inputs: [],
                defaults: nested ? {} : { roleId: roleId },
                blocks: nested ? [{ kind: 'workflow', id: 'nested', workflowRef: runId, input: {} }] : [onlyStep] } }),
              workspace: { directory: '/repo' }, executionTarget: { kind: 'session' },
            } }),
          },
        },
      });
      if (nested) expect(childReads).toEqual([runId]);
      if (pluginRole) expect(pluginReads).toEqual([roleId]);
      else if (fault !== 'nested_workflow_typed') expect(reads).toContain(nested || fault === 'workflow_http_500'
        ? `/v1/artifacts/${runId}` : `/v1/artifacts/${roleId}`);
      expect(reads).not.toContain('/v1/artifacts');
      expect(execute).not.toHaveBeenCalled();
      expect(nativeStart).not.toHaveBeenCalled();
      expect(failures).toEqual(fault === 'retired_account' || fault === 'cancelled_claim' || fault === 'nested_workflow_cancelled' ? []
        : [expect.objectContaining({ machineId, attempt: 3,
          accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
          errorCode: fault === 'nested_workflow_typed' ? 'target_unavailable'
            : fault === 'external_plugin_typed' ? 'content_unavailable'
              // Only a failed read of the Workflow itself says that the Workflow is unavailable.
              : fault === 'workflow_http_500' ? 'source_unavailable' : 'admission_unavailable',
          errorDetailEnvelope: expect.any(String) })]);
    } finally { get.mockRestore(); post.mockRestore(); release(); }
  });

  it('avoids Artifact inventory walks across repeated pre-acceptance claim attempts', async () => {
    const release = publishServerHttpRuntimeOrigin('https://role-claim.example.test/', 'https');
    const credentials = { token: 'e30.eyJzdWIiOiJhY2NvdW50LTEifQ.signature', encryption: null } as const;
    const currentness = { mode: 'plain' as const, version: 1, contentKeyFingerprint: null };
    const reads: string[] = [];
    const attempts: number[] = [];
    const policyDepthLimits: number[] = [];
    let attempt = 0;
    const unrelated = Array.from({ length: 501 }, (_, index) => ({ id: `unrelated-${index}`,
      ownerAccountId: accountId, access: 'owner', encryptionMode: 'plain', publicAudience: 'none',
      header: encodePlainArtifactStoredContent({ kind: 'document.v1', title: 'Unrelated document' }),
      body: encodePlainArtifactStoredContent({ body: 'Unrelated document' }),
      dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, headerVersion: 1, bodyVersion: 1,
      seq: index + 1, createdAt: 1, updatedAt: 1 }));
    const get = vi.spyOn(axios, 'get').mockImplementation(async input => {
      const url = new URL(String(input));
      expect(url.origin).toBe('https://role-claim.example.test');
      reads.push(url.pathname);
      if (url.pathname === '/v1/account/encryption/currentness') return { status: 200, data: {
        ...currentness, signingKeyFingerprint: null, updatedAt: 1,
      } };
      if (url.pathname === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (url.pathname === '/v2/account/settings') return { status: 200, data: { version: attempt + 1,
        content: { t: 'plain', v: { workDepthLimit: attempt + 1 } } } };
      if (url.pathname === '/v1/account/entity-rows/prompt-library') return { status: 200,
        data: PromptLibraryRowsListResponseV1Schema.parse({ status: 'listed', rows:
          PromptLibraryCatalogKeyV1Schema.options.map(key => ({ key, revision: 1,
            content: { t: 'plain', v: emptyPromptLibraryRecordV1(key) } })) }) };
      if (url.pathname === '/v1/account/entity-rows/profiles/transfer') return { status: 200, data: { status: 'absent' } };
      if (url.pathname === '/v2/account/settings/history') return { status: 200, data: { snapshots: [] } };
      if (url.pathname === '/v1/artifacts') {
        const items = url.searchParams.has('cursor') ? unrelated.slice(500) : unrelated.slice(0, 500);
        return { status: 200, data: url.searchParams.has('kind') ? { items, hasUnclassified: false } : items };
      }
      throw new Error(`unexpected_no_role_claim_read:${url.pathname}`);
    });
    const failures: ReturnType<typeof AutomationV3WorkerFailRequestSchema.parse>[] = [];
    const post = vi.spyOn(axios, 'post').mockImplementation(async (url, body: unknown) => {
      expect(url).toBe(`https://role-claim.example.test/v3/automations/runs/${runId}/fail`);
      failures.push(AutomationV3WorkerFailRequestSchema.parse(body));
      return { status: 200, data: {} };
    });
    const nativeStart = vi.fn(async () => { throw new Error('must_not_start_native_work'); });
    const storageUnavailable = new Error('accepted_snapshot_storage_unavailable');
    const execute = vi.fn(async (operation: Readonly<Record<string, unknown>>) => {
      expect(operation.operation).toBe('accepted-snapshot.resolve');
      const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
        binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId },
        envelope: parseWorkflowStoredContentEnvelopeV1(operation.acceptedEnvelope),
      });
      expect(opened).toMatchObject({ kind: 'available', content: { materializedLeaves: [{ kind: 'wait' }] } });
      attempts.push(attempt);
      // A pre-acceptance storage outage leaves no accepted envelope for the
      // next server-granted attempt; the incumbent claim path must re-admit.
      throw storageUnavailable;
    });
    const resolveMaterializer = createCredentialedWorkflowMaterializationHostV1({ credentials, accountId,
      callMachineAction: nativeStart, readWorkflowDefinition: async () => null });
    const coordinate = createProductionWorkflowRunCoordinator({
      token: credentials.token, accountId, machineId,
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' }),
      resolveAccountEncryption: async () => ({ kind: 'available', witness: currentness }),
      isAcceptedAuthorizationCurrent: async () => true,
      execution: { ...productionExecution(), credentials, machineAdmissionTransport: nativeStart },
      onCommittedTransition: vi.fn(), storage: { observeChanges: quietStorageChanges, execute },
      prepareAcceptedWorkspaceTarget: async () => ({ ok: true,
        workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } } }),
      resolveMaterializationHost: async target => {
        const host = await resolveMaterializer({ machineId, directory: target.directory, minSettingsVersion: attempt + 1, signal: target.signal });
        policyDepthLimits.push(host.agentStartPolicySnapshot.workDepthLimit);
        return { ...host, admitLeaf: (await productionMaterializationHost(target)).admitLeaf };
      },
    });
    try {
      for (attempt of [0, 1, 2]) await executeClaimedRun({ machineId, coordinateWorkflowRun: coordinate,
        heartbeatMs: 60_000, leaseDurationMs: 120_000,
        claimClient: createAutomationClaimClient({ token: credentials.token, createPublisherHeader: async () => null }),
        resolveAutomationAccountEncryption: async () => ({ kind: 'available', witness: currentness }),
        claimed: { protocol: 'v3', accountCurrentness: currentness,
          automation: { id: 'automation-1', name: 'No Role claim', enabled: true },
          run: { id: runId, automationId: 'automation-1', attempt, leaseExpiresAt: Date.now() + 120_000,
            revision: 0, recipeKind: 'workflow-v2', triggerId: null, cause: { kind: 'manual', invokedAt: 1 },
            causeWorkDepth: 0, resultDelivery: { kind: 'none' }, executionInputEnvelope: JSON.stringify({ t: 'plain', v: {
              inlineDefinition: { version: 1, defaults: {}, blocks: [{ kind: 'wait', id: 'review',
                document: { text: 'Review', references: [], attachments: [] } }] },
              workspace: { directory: '/repo' }, executionTarget: { kind: 'session' },
            } }),
          },
        },
      });
      expect(attempts).toEqual([0, 1, 2]);
      expect(policyDepthLimits).toEqual([1, 2, 3]);
      expect(reads.filter(path => path.startsWith('/v1/artifacts'))).toEqual([]);
      expect(nativeStart).not.toHaveBeenCalled();
      expect(failures).toEqual([]);
    } finally { get.mockRestore(); post.mockRestore(); release(); }
  });

  it('settles invalid trigger constants as a typed pre-start refusal without row or Session effects', async () => {
    const execute = vi.fn();
    const failRun = vi.fn(async () => {});
    const coordinate = createProductionWorkflowRunCoordinator({
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' }),
      token: 'token', accountId, machineId,
      resolveAccountEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      isAcceptedAuthorizationCurrent: async () => true,
      execution: productionExecution(), onCommittedTransition: vi.fn(), storage: { observeChanges: quietStorageChanges, execute },
    });
    const definitionEnvelope = JSON.stringify({ t: 'plain', v: {
      inlineDefinition: { version: 1, inputs: [{ name: 'repository', valueType: 'string', required: true }], defaults: {
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } },
      }, blocks: [onlyStep] },
      workspace: { directory: '/repo' }, executionTarget: { kind: 'session' }, inputs: { repository: 123 },
    } });
    await expect(coordinate({ runId, attempt: 0, expectedRevision: 0, automationId: 'automation-1',
      accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
      automationCause: { kind: 'manual', invokedAt: 1 }, causeWorkDepth: 0, definitionEnvelope,
    })).resolves.toEqual({ state: 'failed', reason: 'invalid_input', admission: 'refused' });
    await executeClaimedRun({
      machineId, coordinateWorkflowRun: coordinate,
      heartbeatMs: 60_000, leaseDurationMs: 120_000,
      claimClient: { heartbeatRun: vi.fn(async (request: { leaseDurationMs: number }) => Date.now() + request.leaseDurationMs), failRun },
      resolveAutomationAccountEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      claimed: { protocol: 'v3', accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
        automation: { id: 'automation-1', name: 'invalid input', enabled: true },
        run: { id: runId, automationId: 'automation-1', attempt: 0, leaseExpiresAt: Date.now() + 120_000, revision: 0, recipeKind: 'workflow-v2',
          triggerId: null, cause: { kind: 'manual', invokedAt: 1 }, causeWorkDepth: 0,
          resultDelivery: { kind: 'none' }, executionInputEnvelope: definitionEnvelope,
        },
      },
    });
    expect(failRun).toHaveBeenCalledWith(expect.objectContaining({ errorCode: 'invalid_input' }));
    expect(execute).not.toHaveBeenCalled();
  });

  it('preserves cancellation while reading current workspace settings before trigger admission', async () => {
    const execute = vi.fn();
    const abort = new AbortController();
    const cancelled = new Error('claim cancelled');
    const coordinate = createProductionWorkflowRunCoordinator({
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' }),
      token: 'token', accountId, machineId,
      resolveAccountEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      isAcceptedAuthorizationCurrent: async () => true,
      execution: productionExecution(), onCommittedTransition: vi.fn(), storage: { observeChanges: quietStorageChanges, execute },
      // Account settings are a network boundary, not a second workspace resolver.
      resolveCurrentWorkspaceRefs: async () => { abort.abort(cancelled); throw cancelled; },
    });
    await expect(coordinate({ runId, attempt: 0, expectedRevision: 0, automationId: 'automation-1',
      accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
      automationCause: { kind: 'manual', invokedAt: 1 }, causeWorkDepth: 0, signal: abort.signal,
      definitionEnvelope: JSON.stringify({ t: 'plain', v: {
        inlineDefinition: { version: 1, inputs: [], defaults: {
          agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } },
        }, blocks: [onlyStep] },
        workspace: { directory: '/repo', workspaceRefId: 'workspace-ref-1' }, executionTarget: { kind: 'session' },
      } }),
    })).rejects.toBe(cancelled);
    expect(execute).not.toHaveBeenCalled();
  });

  it.each([
    { definition: { version: 1, inputs: [], defaults: {}, blocks: [onlyStep] }, project: { machineId, directory: '/repo' } },
    { workspace: { directory: '/repo' }, executionTarget: { kind: 'session' } },
  ])('refuses an invalid trigger target before workspace or row effects', async (payload) => {
    const execute = vi.fn();
    const coordinate = createProductionWorkflowRunCoordinator({
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' }),
      token: 'token', accountId, machineId,
      resolveAccountEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      isAcceptedAuthorizationCurrent: async () => true,
      execution: productionExecution(), onCommittedTransition: vi.fn(), storage: { observeChanges: quietStorageChanges, execute },
    });
    await expect(coordinate({ runId, attempt: 0, expectedRevision: 0, automationId: 'automation-1',
      accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
      automationCause: { kind: 'manual', invokedAt: 1 }, causeWorkDepth: 0,
      definitionEnvelope: JSON.stringify({ t: 'plain', v: payload }),
    })).resolves.toEqual({ state: 'failed', reason: 'source_unavailable', admission: 'refused' });
    expect(execute).not.toHaveBeenCalled();
  });

  it('refuses missing occurrence depth before effects', async () => {
    const execute = vi.fn();
    const coordinate = createProductionWorkflowRunCoordinator({
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' }),
      token: 'token', accountId, machineId,
      resolveAccountEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      isAcceptedAuthorizationCurrent: async () => true,
      execution: productionExecution(), onCommittedTransition: vi.fn(), storage: { observeChanges: quietStorageChanges, execute },
    });
    await expect(coordinate({ runId, attempt: 0, expectedRevision: 0, automationId: 'automation-1',
      accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
      automationCause: { kind: 'manual', invokedAt: 1 }, causeWorkDepth: undefined,
      definitionEnvelope: JSON.stringify({ t: 'plain', v: {
        inlineDefinition: { version: 1, inputs: [], defaults: {}, blocks: [onlyStep] },
        workspace: { directory: '/repo' }, executionTarget: { kind: 'session' },
      } }),
    })).resolves.toEqual({ state: 'failed', reason: 'source_unavailable', admission: 'refused' });
    expect(execute).not.toHaveBeenCalled();
  });

  it.each(['admitted', 'different'] as const)('checks a scheduled write in the selected Session current workspace (%s)', async binding => {
    const originSessionId = 'c987654321098765432109876';
    const selectedSessionId = 'c123456789012345678901234';
    const directory = '/current-selected-project';
    const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`,
      encryption: null };
    const accountCurrentness = { mode: 'plain', version: 1, contentKeyFingerprint: null } as const;
    const triggerId = AutomationTriggerIdSchema.parse('11111111-1111-4111-8111-111111111111');
    const evidence = { v: 1, kind: 'schedule', scheduledFor: 1 } as const;
    const automationCause = AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'schedule', triggerId,
      triggerRevision: 1, occurredAt: 1, evidence: { scheduledFor: 1 }, occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence }) });
    const readinessGet = vi.mocked(axios.get).getMockImplementation()!;
    const get = vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
      if (url.endsWith('/v2/account/session-follow-preferences')) return { status: 200, data: {
        ...DEFAULT_SESSION_AUTO_FOLLOW_PREFERENCES_V1, ...DEFAULT_SESSION_FOLLOW_CREATION_POLICIES_V1,
      } };
      if (url.endsWith(`/v2/sessions/${originSessionId}`)) return { status: 404 };
      if (url.endsWith(`/v2/sessions/${selectedSessionId}`)) {
        expect(config?.headers).toMatchObject({ Authorization: `Bearer ${credentials.token}` });
        return { status: 200, data: { session: createSessionRecordFixture({ id: selectedSessionId, active: true,
          encryptionMode: 'plain', machineId, metadata: JSON.stringify({ machineId, path: directory,
            claudeSessionId: 'native-session', runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} },
          }) }) } };
      }
      return readinessGet(url, config);
    });
    const captured = new Error('accepted_snapshot_captured');
    const execute = vi.fn(async (operation: Readonly<Record<string, unknown>>) => {
      expect(operation).toMatchObject({ operation: 'accepted-snapshot.resolve', originSessionId });
      const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({
        mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId },
        envelope: parseWorkflowStoredContentEnvelopeV1(operation.acceptedEnvelope),
      });
      expect(opened).toMatchObject({ kind: 'available', content: {
        workspaceTarget: { project: { machineId, directory } },
        materializedLeaves: [{ selection: { conversation: { kind: 'existing_session', sessionId: selectedSessionId, machineId } } }],
        origin: { originSessionId }, resultDelivery: { kind: 'originating_session', originSessionId },
      } });
      throw captured;
    });
    const coordinate = createProductionWorkflowRunCoordinator({
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' }),
      token: credentials.token, accountId, machineId,
      resolveAccountEncryption: async () => ({ kind: 'available', witness: accountCurrentness }),
      isAcceptedAuthorizationCurrent: async () => true,
      execution: { ...productionExecution(), credentials,
        resolveExistingSessionConversation: async identity => await resolveWorkflowSessionConversation({ credentials, ...identity }) },
      onCommittedTransition: vi.fn(), storage: { observeChanges: quietStorageChanges, execute },
      prepareAcceptedWorkspaceTarget: async ({ projectTarget }) => ({ ok: true, workspaceTarget: {
        project: { machineId: projectTarget.machineId, directory: projectTarget.directory, checkoutRootPath: projectTarget.directory },
      } }),
      resolveMaterializationHost: async input => {
        const host = await productionMaterializationHost(input);
        return { ...host, effects: { resolveTargetAvailability: async (leaf, { sessionIds }) =>
          sessionIds.every(id => id === selectedSessionId) && leaf.selection.conversation?.kind === 'existing_session'
            && leaf.selection.conversation.machineId === machineId } };
      },
    });
    try {
      const result = coordinate({ runId, attempt: 0, expectedRevision: 0, automationId: 'automation-1',
        accountCurrentness, automationCause, causeWorkDepth: 0, scopeSessionId: originSessionId,
        admittedSelectedSessionId: binding === 'admitted' ? selectedSessionId : 'another-home-admitted-session',
        definitionEnvelope: JSON.stringify({ t: 'plain', v: {
          scopeSessionId: originSessionId, selectedSessionId, onComplete: { kind: 'originating_session' },
          inlineDefinition: { version: 1, inputs: [], defaults: {
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } },
            conversation: { kind: 'existing_session', sessionId: selectedSessionId, machineId: 'the-saved-computer' },
          }, blocks: [onlyStep] }, workspace: { directory: '/saved-selected-project' }, executionTarget: { kind: 'session' },
        } }),
      });
      if (binding === 'admitted') {
        await expect(result).rejects.toBe(captured);
      } else {
        await expect(result).resolves.toMatchObject({ state: 'failed', reason: 'workflow_conversation_unavailable' });
        expect(get.mock.calls.some(([url]) => url.endsWith(`/v2/sessions/${selectedSessionId}`))).toBe(false);
      }
    } finally { get.mockRestore(); }
  });

  it.each([3, 4])('materializes an inline claim at its frozen firing depth %s before any row effect', async (causeWorkDepth) => {
    const captured = new Error('accepted_snapshot_captured');
    const execute = vi.fn(async (operation: Readonly<Record<string, unknown>>) => {
      expect(operation.operation).toBe('accepted-snapshot.resolve');
      const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({
        mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId },
        envelope: parseWorkflowStoredContentEnvelopeV1(operation.acceptedEnvelope),
      });
      expect(opened).toMatchObject({ kind: 'available', content: { workDepth: causeWorkDepth, startedBy: 'user' } });
      throw captured;
    });
    const coordinate = createProductionWorkflowRunCoordinator({
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' }),
      token: 'token', accountId, machineId,
      resolveAccountEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      isAcceptedAuthorizationCurrent: async () => true,
      execution: productionExecution(), onCommittedTransition: vi.fn(), storage: { observeChanges: quietStorageChanges, execute },
      prepareAcceptedWorkspaceTarget: async () => ({ ok: true, workspaceTarget: {
        project: { machineId, directory: '/repo', checkoutRootPath: '/repo' },
      } }),
      // Account policy and run-machine catalogs are genuine external boundaries.
      // The actual Protocol policy and materializer remain in the tested path.
      resolveMaterializationHost: async ({ runId: admittedRunId, workDepth, directory }) => ({
        effects: {
          readWorkflowDefinition: async () => null,
          readLaunchProfile: async () => null,
          readActionContract: async () => null,
          resolveTargetAvailability: async () => true,
        },
        admitLeaf: async (leaf) => admitAgentStartV1(DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
          { kind: 'workflow_run_leaf', leaf }, {
            caller: { kind: 'originless', runId: admittedRunId, runDepth: workDepth },
            baseline: { machineId, directory }, ledSubtreeSessionIds: [], roles: {},
            workDepthLimit: 4, callerPermissionCeiling: 'default',
          }),
      }),
    });
    const claim = { runId, attempt: 0, expectedRevision: 0, automationId: 'automation-1',
      accountCurrentness: { mode: 'plain' as const, version: 1, contentKeyFingerprint: null },
      automationCause: { kind: 'manual' as const, invokedAt: 1 }, causeWorkDepth,
      definitionEnvelope: JSON.stringify({ t: 'plain', v: {
        inlineDefinition: { version: 1, inputs: [], defaults: {
          agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } },
        }, blocks: [onlyStep] },
        workspace: { directory: '/repo' }, executionTarget: { kind: 'session' },
      } }),
    };
    if (causeWorkDepth === 3) await expect(coordinate(claim)).rejects.toBe(captured);
    else {
      await expect(coordinate(claim)).resolves.toEqual({ state: 'failed', reason: 'work_depth_exceeded', admission: 'refused', blockId: 'work' });
      expect(execute).not.toHaveBeenCalled();
    }
  });

  it.each(['profile:trigger', null] as const)('carries a stored trigger approval reference into accepted child Action context (%s)', async approvalProfileId => {
    const captured = new Error('accepted_snapshot_captured');
    let childContext: ReturnType<typeof buildWorkflowActionContext> | undefined;
    const coordinate = createProductionWorkflowRunCoordinator({
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' }),
      token: 'token', accountId, machineId,
      resolveAccountEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      isAcceptedAuthorizationCurrent: async () => true,
      execution: productionExecution(), onCommittedTransition: vi.fn(),
      resolveMaterializationHost: productionMaterializationHost,
      prepareAcceptedWorkspaceTarget: async () => ({ ok: true,
        workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } },
      }),
      storage: { observeChanges: quietStorageChanges, execute: async operation => {
        if (operation.operation !== 'accepted-snapshot.resolve') throw new Error('unexpected_storage_effect');
        const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
          binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId },
          envelope: parseWorkflowStoredContentEnvelopeV1(operation.acceptedEnvelope),
        });
        if (opened.kind !== 'available') throw new Error('snapshot_unavailable');
        childContext = buildWorkflowActionContext({ ...opened.content, runId });
        throw captured;
      } },
    });
    await expect(coordinate({ runId, attempt: 0, expectedRevision: 0, automationId: 'automation-1',
      accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
      automationCause: { kind: 'manual', invokedAt: 1 }, causeWorkDepth: 0,
      definitionEnvelope: JSON.stringify({ t: 'plain', v: { approvalProfileId,
        inlineDefinition: { version: 1, inputs: [], defaults: {
          agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } },
        }, blocks: [onlyStep] }, workspace: { directory: '/repo' }, executionTarget: { kind: 'session' },
      } }),
    })).rejects.toBe(captured);
    expect(childContext).toHaveProperty('approvalProfileId', approvalProfileId);
  });

  it.each([
    { defaultApprovalProfileId: 'profile:private-pr', expectedProfile: 'profile:private-pr', hasEnvelope: true },
    { defaultApprovalProfileId: null, expectedProfile: null, hasEnvelope: true },
    { defaultApprovalProfileId: undefined, expectedProfile: undefined, hasEnvelope: true },
    { defaultApprovalProfileId: undefined, expectedProfile: undefined, hasEnvelope: false },
    // The next comment after a save that left the profile out: both envelopes come from the trigger's own writer.
    { defaultApprovalProfileId: 'profile:private-pr', expectedProfile: 'profile:private-pr', hasEnvelope: true, savedAgain: true },
    { defaultApprovalProfileId: null, expectedProfile: null, hasEnvelope: true, savedAgain: true },
  ])('keeps every PR trigger profile out of retained Session delivery and gives child Actions the chosen one ($expectedProfile with envelope $hasEnvelope, saved again $savedAgain)', async ({
    defaultApprovalProfileId, expectedProfile, hasEnvelope, savedAgain,
  }) => {
    const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } },
    }, blocks: [{ ...onlyStep, execution: { conversation: { kind: 'origin_session' } } }] };
    const saved = savedAgain && defaultApprovalProfileId !== undefined
      ? await savePullRequestTriggerTwice({ kind: 'inline', definition }, defaultApprovalProfileId) : undefined;
    const triggerRevision = saved ? 1 : 0;
    const captured = new Error('accepted_snapshot_captured');
    let childContext: ReturnType<typeof buildWorkflowActionContext> | undefined;
    let deliveryProfile: string | null | undefined;
    const coordinate = createProductionWorkflowRunCoordinator({
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' }),
      token: 'token', accountId, machineId,
      resolveAccountEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      isAcceptedAuthorizationCurrent: async () => true,
      execution: productionExecution(), onCommittedTransition: vi.fn(),
      resolveMaterializationHost: productionMaterializationHost,
      prepareAcceptedWorkspaceTarget: async () => ({ ok: true,
        workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } },
      }),
      storage: { observeChanges: quietStorageChanges, execute: async operation => {
        if (operation.operation !== 'accepted-snapshot.resolve') throw new Error('unexpected_storage_effect');
        const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
          binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId },
          envelope: parseWorkflowStoredContentEnvelopeV1(operation.acceptedEnvelope),
        });
        if (opened.kind !== 'available') throw new Error('snapshot_unavailable');
        childContext = buildWorkflowActionContext({ ...opened.content, runId });
        const delivery = opened.content.materializedLeaves.find(leaf => leaf.blockId === 'work');
        expect(delivery?.selection.conversation).toEqual({ kind: 'origin_session' });
        deliveryProfile = delivery?.selection.approvalProfileId;
        throw captured;
      } },
    });
    const triggerId = AutomationTriggerIdSchema.parse('trigger-private-pr');
    const evidence = buildAutomationConversationOccurrenceEvidenceV1({
      accountMode: 'plain', bindingId: 'github-pr-notices', occurrenceId: 'review-comment-1', occurredAt: 1,
      caller: { pluginId: 'happier.github', contributionLocalId: 'conversation/run', machineId },
      sender: { principalId: 'github:user:7' }, text: 'A new PR review comment', resultDelivery: { kind: 'none' },
      hostEvidence: {
        bindingId: 'github-pr-notices', triggerId, triggerRevision, triggerKind: 'prComment', sessionId: 'session-with-pr-link',
        pullRequest: { repository: 'owner/repo', number: 42 }, observationActorPrincipalId: 'github:user:7',
        actor: { principalId: 'github:user:7', repositoryWriteAccess: true },
      },
    });
    await expect(coordinate({ runId, attempt: 0, expectedRevision: 0, automationId: 'automation-1',
      scopeSessionId: 'session-with-pr-link',
      accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
      automationCause: AutomationRunCauseSchema.parse({
        kind: 'conversation', triggerId, occurrenceKey: deriveAutomationOccurrenceKeyV1(evidence), occurredAt: 1,
      }), causeWorkDepth: 0,
      automationEvidenceEnvelope: JSON.stringify({ t: 'plain', v: evidence }),
      ...(hasEnvelope ? { triggerDefinitionEnvelope: JSON.stringify({ t: 'plain', v: {
        v: 1,
        binding: { v: 1, automationId: 'automation-1', triggerId, triggerRevision: 0, triggerKind: 'prComment' },
        definition: { kind: 'prComment', pullRequest: { repository: 'owner/repo', number: 42 }, defaultApprovalProfileId },
      } }) } : {}),
      definitionEnvelope: JSON.stringify({ t: 'plain', v: { inlineDefinition: definition,
        workspace: { directory: '/repo' }, executionTarget: { kind: 'session' },
      } }),
      ...saved,
    })).rejects.toBe(captured);
    expect(childContext).toBeDefined();
    expect(childContext?.approvalProfileId).toBe(expectedProfile);
    // The watched Session keeps its own profile; only the Run's new work takes the trigger's.
    expect(deliveryProfile).toBeUndefined();
  });

  // The profile saved in a Workflow counts for every start, whoever saved it, and before the one on the trigger.
  it.each([
    { saver: 'agent', chosen: 'custom:own', onTrigger: undefined, expected: 'custom:own' },
    { saver: 'agent', chosen: null, onTrigger: undefined, expected: null },
    { saver: 'agent', chosen: 'custom:own', onTrigger: 'custom:person', expected: 'custom:own' },
    { saver: 'person', chosen: 'custom:own', onTrigger: undefined, expected: 'custom:own' },
  ] as const)('starts work for a pull request comment under $expected when a saved Workflow by a $saver chose $chosen', async ({
    saver, chosen, onTrigger, expected,
  }) => {
    const { createWorkflowDefinitionActions } = await import('@happier-dev/protocol/actions/executor/workflowDefinitions');
    const stored: Parameters<Parameters<typeof createWorkflowDefinitionActions>[0]['artifactStore']['create']>[0][] = [];
    const unavailable = async () => { throw new Error('Unexpected Artifact operation'); };
    const definitions = createWorkflowDefinitionActions({ encodeListCursor: () => '',
      resolveMaterializer: async target => await productionMaterializationHost({ runId, workDepth: 0, directory: target.directory }),
      artifactStore: { read: unavailable, list: unavailable, update: unavailable, delete: unavailable,
        // Home answers a save with the row it stored.
        create: async input => { stored.push(input); return { acknowledged: { artifactId: input.artifactId, header: input.header,
          body: input.body, revision: { headerVersion: 1, bodyVersion: 1 }, access: 'owner' as const, ownerAccountId: accountId } }; } } });
    const agentTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.test', localId: 'test' } };
    const created = await definitions.create({ definitionId: runId, metadata: { title: 'Answer comments' },
      definition: { version: 1, inputs: [], defaults: { agentTarget, approvalProfileId: chosen },
        blocks: [onlyStep, { ...onlyStep, id: 'own', execution: { approvalProfileId: chosen } }] } }, undefined,
    saver === 'agent' ? { surface: 'agent', authority: 'account_automation', runtimeAccountId: accountId,
      actionCaller: { kind: 'session', sessionId: 'agent-session' }, approvalProfileId: 'custom:own',
      sessionAgentSpawnPolicyV1: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, agentStartContext: {
        caller: { kind: 'session', sessionId: 'agent-session', starterDepth: 0, turnDepth: 0 }, baseline: { machineId, directory: '/repo' },
        ledSubtreeSessionIds: [], roles: {}, workDepthLimit: 4, callerPermissionCeiling: 'default' } }
      : { surface: 'ui', authority: 'present_user', runtimeAccountId: accountId, actionCaller: { kind: 'host' } });
    const [artifact] = stored;
    if (!artifact) throw new Error('Expected the saved Workflow');
    const saved = await savePullRequestTriggerTwice({ kind: 'workflow', ref: runId }, onTrigger, created.definition);
    const release = publishServerHttpRuntimeOrigin('https://claim-home.example.test/', 'https');
    const get = vi.spyOn(axios, 'get').mockImplementation(async () => ({ status: 200, data: {
      id: runId, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, ownerAccountId: accountId, access: 'owner', encryptionMode: 'plain',
      headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1, bodyWrittenBy: accountId,
      provenance: plainDetails(1, { savedBy: artifact.savedBy }),
      header: encodePlainArtifactStoredContent(artifact.header), body: encodePlainArtifactStoredContent({ body: artifact.body }),
    } }));
    // The Artifact reader takes its own Account from the sign-in.
    const ownToken = `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.sig`;
    const captured = new Error('accepted_snapshot_captured');
    const runs: import('@happier-dev/protocol').WorkflowAcceptedSnapshotV1[] = [];
    try {
      const coordinate = createProductionWorkflowRunCoordinator({
        resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' }),
        token: 'token', accountId, machineId,
        resolveAccountEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
        isAcceptedAuthorizationCurrent: async () => true,
        execution: { ...productionExecution(), credentials: { token: ownToken, encryption: null } }, onCommittedTransition: vi.fn(),
        resolveMaterializationHost: productionMaterializationHost,
        prepareAcceptedWorkspaceTarget: async () => ({ ok: true,
          workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } } }),
        storage: { observeChanges: quietStorageChanges, execute: async operation => {
          if (operation.operation !== 'accepted-snapshot.resolve') throw new Error('unexpected_storage_effect');
          const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
            binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId },
            envelope: parseWorkflowStoredContentEnvelopeV1(operation.acceptedEnvelope) });
          if (opened.kind !== 'available') throw new Error('snapshot_unavailable');
          runs.push(opened.content);
          throw captured;
        } },
      });
      const triggerId = AutomationTriggerIdSchema.parse('trigger-private-pr');
      const evidence = buildAutomationConversationOccurrenceEvidenceV1({
        accountMode: 'plain', bindingId: 'github-pr-notices', occurrenceId: 'review-comment-1', occurredAt: 1,
        caller: { pluginId: 'happier.github', contributionLocalId: 'conversation/run', machineId },
        sender: { principalId: 'github:user:7' }, text: 'Please merge this', resultDelivery: { kind: 'none' },
        hostEvidence: {
          bindingId: 'github-pr-notices', triggerId, triggerRevision: 1, triggerKind: 'prComment', sessionId: 'session-with-pr-link',
          pullRequest: { repository: 'owner/repo', number: 42 }, observationActorPrincipalId: 'github:user:7',
          actor: { principalId: 'github:user:7', repositoryWriteAccess: true },
        },
      });
      await expect(coordinate({ runId, attempt: 0, expectedRevision: 0, automationId: 'automation-1', workflowDefinitionId: runId,
        scopeSessionId: 'session-with-pr-link',
        accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
        automationCause: AutomationRunCauseSchema.parse({
          kind: 'conversation', triggerId, occurrenceKey: deriveAutomationOccurrenceKeyV1(evidence), occurredAt: 1,
        }), causeWorkDepth: 0, automationEvidenceEnvelope: JSON.stringify({ t: 'plain', v: evidence }), ...saved,
      })).rejects.toBe(captured);
    } finally { get.mockRestore(); release(); }
    const [accepted] = runs;
    if (!accepted) throw new Error('Expected the accepted Run');
    expect(accepted.materializedLeaves.map(leaf => leaf.selection.approvalProfileId)).toEqual([expected, expected]);
    // A pull request's comment starts work by itself: only what was written on the trigger is recorded for the Run.
    expect(accepted.origin?.actionPolicy?.approvalProfileId).toBe(onTrigger);
  });

  it.each([
    { automationName: 'Library memory upkeep', stepName: undefined, title: 'Library memory upkeep' },
    { automationName: 'Workflow triggers', stepName: undefined, title: 'Send a prompt' },
    { automationName: 'Workflow triggers', stepName: 'Review the garden', title: 'Review the garden' },
    { automationName: 'Automation', display: { name: 'Private release review', description: null }, stepName: undefined, title: 'Private release review' },
  ])('names an inline trigger Run by its Library display name: $title', async ({ automationName, display, stepName, title }) => {
    const captured = new Error('accepted_snapshot_captured');
    const accepted: unknown[] = [];
    const coordinate = createProductionWorkflowRunCoordinator({
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' }),
      token: 'token', accountId, machineId,
      resolveAccountEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      isAcceptedAuthorizationCurrent: async () => true,
      execution: productionExecution(), onCommittedTransition: vi.fn(),
      resolveMaterializationHost: productionMaterializationHost,
      prepareAcceptedWorkspaceTarget: async () => ({ ok: true,
        workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } },
      }),
      storage: { observeChanges: quietStorageChanges, execute: async (operation) => {
        if (operation.operation !== 'accepted-snapshot.resolve') throw new Error('unexpected_storage_effect');
        const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({
          mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId },
          envelope: parseWorkflowStoredContentEnvelopeV1(operation.acceptedEnvelope),
        });
        if (opened.kind !== 'available') throw new Error('snapshot_unavailable');
        accepted.push(opened.content);
        throw captured;
      } },
    });
    const claim = { runId, attempt: 0, expectedRevision: 0, automationId: 'automation-1',
      accountCurrentness: { mode: 'plain' as const, version: 1, contentKeyFingerprint: null },
      automationCause: { kind: 'manual' as const, invokedAt: 1 }, causeWorkDepth: 0,
      definitionEnvelope: JSON.stringify({ t: 'plain', v: {
        inlineDefinition: { version: 1, inputs: [], defaults: {
          agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } },
        }, blocks: [{ ...onlyStep, ...(stepName ? { name: stepName } : {}) }] },
        workspace: { directory: '/repo' }, executionTarget: { kind: 'session' },
        ...(display ? { display } : {}),
      } }),
    };
    await expect(coordinate({ ...claim, automationName })).rejects.toBe(captured);
    expect(accepted[0]).toMatchObject({ source: { kind: 'automation' }, metadata: { title } });
    await expect(coordinate(claim)).rejects.toBe(captured);
    expect((accepted[1] as { metadata?: unknown }).metadata ?? null).toEqual(
      display ? { title } : null,
    );
  });

  it.each([
    { author: 'MEMBER', association: 'internal', mode: 'plain', state: 'succeeded', workspacePrepares: 1, stepStarts: 1 },
    { author: 'MEMBER', association: 'internal-fork', mode: 'plain', state: 'waiting_for_review', workspacePrepares: 0, stepStarts: 0 },
    { author: 'CONTRIBUTOR', association: 'external', mode: 'plain', state: 'succeeded', workspacePrepares: 1, stepStarts: 1 },
    { author: 'CONTRIBUTOR', association: 'external-fork', mode: 'plain', state: 'waiting_for_review', workspacePrepares: 0, stepStarts: 0 },
    // A source the forge doesn't name can't be told from a fork.
    { author: 'MEMBER', association: 'unnamed-source', mode: 'plain', state: 'waiting_for_review', workspacePrepares: 0, stepStarts: 0 },
    { author: 'CONTRIBUTOR', association: 'advanced-head', mode: 'plain', state: 'waiting_for_review', workspacePrepares: 0, stepStarts: 0 },
    { author: 'CONTRIBUTOR', association: 'advanced-default-checkout', mode: 'plain', state: 'waiting_for_review', workspacePrepares: 0, stepStarts: 0 },
    { author: 'CONTRIBUTOR', association: 'unavailable-approved-head', mode: 'plain', state: 'waiting_for_review', workspacePrepares: 0, stepStarts: 0 },
    { author: 'CONTRIBUTOR', association: 'external-fork', mode: 'e2ee', state: 'waiting_for_review', workspacePrepares: 0, stepStarts: 0 },
    // Settled without the person's answer in its content.
    { author: 'CONTRIBUTOR', association: 'unanswered-fork', mode: 'plain', state: 'waiting_for_review', workspacePrepares: 0, stepStarts: 0 },
    { author: 'CONTRIBUTOR', association: 'unanswered-fork', mode: 'e2ee', state: 'waiting_for_review', workspacePrepares: 0, stepStarts: 0 },
    { author: undefined, association: 'unknown', mode: 'plain', state: 'succeeded', workspacePrepares: 1, stepStarts: 1 },
    // Its trigger names one exact commit, so the person has already chosen it.
    { author: undefined, association: 'checks', mode: 'plain', state: 'succeeded', workspacePrepares: 1, stepStarts: 1 },
    { author: 'CONTRIBUTOR', association: 'merged-fork', mode: 'plain', state: 'succeeded', workspacePrepares: 1, stepStarts: 1 },
    { author: 'CONTRIBUTOR', association: 'merged-lifecycle', mode: 'plain', state: 'succeeded', workspacePrepares: 1, stepStarts: 1 },
    { author: undefined, association: 'gitlab-merged', mode: 'plain', state: 'succeeded', workspacePrepares: 1, stepStarts: 1 },
    { author: undefined, association: 'gitlab-merged-fast-forward', mode: 'plain', state: 'succeeded', workspacePrepares: 1, stepStarts: 1 },
    { author: undefined, association: 'gitlab-opened', mode: 'plain', state: 'waiting_for_review', workspacePrepares: 0, stepStarts: 0 },
    { author: undefined, association: 'gitlab-own-opened', mode: 'plain', state: 'succeeded', workspacePrepares: 1, stepStarts: 1 },
    { author: undefined, association: 'bitbucket-merged', mode: 'plain', state: 'succeeded', workspacePrepares: 1, stepStarts: 1 },
    { author: undefined, association: 'bitbucket-merged-unnamed', mode: 'plain', state: 'waiting_for_review', workspacePrepares: 0, stepStarts: 0 },
    { author: undefined, association: 'bitbucket-opened', mode: 'plain', state: 'waiting_for_review', workspacePrepares: 0, stepStarts: 0 },
    { author: undefined, association: 'bitbucket-own-opened', mode: 'plain', state: 'succeeded', workspacePrepares: 1, stepStarts: 1 },
    { author: 'CONTRIBUTOR', association: 'opened-fork', mode: 'plain', state: 'waiting_for_review', workspacePrepares: 0, stepStarts: 0 },
    { author: 'CONTRIBUTOR', association: 'closed-fork', mode: 'plain', state: 'waiting_for_review', workspacePrepares: 0, stepStarts: 0 },
    { author: 'MEMBER', association: 'opened-event', mode: 'plain', state: 'succeeded', workspacePrepares: 1, stepStarts: 1 },
    { author: 'MEMBER', association: 'opened-event-fork', mode: 'plain', state: 'waiting_for_review', workspacePrepares: 0, stepStarts: 0 },
    { author: 'CONTRIBUTOR', association: 'opened-event-external', mode: 'plain', state: 'succeeded', workspacePrepares: 1, stepStarts: 1 },
    { author: undefined, association: 'opened-event-polled', mode: 'plain', state: 'succeeded', workspacePrepares: 1, stepStarts: 1 },
    { author: 'CONTRIBUTOR', association: 'missing-head', mode: 'plain', state: 'failed', workspacePrepares: 0, stepStarts: 0 },
  ] as const)('admits a PR Workflow before workspace preparation ($association, $mode)', checkPullRequestWorkflow);

  async function checkPullRequestWorkflow({
    author, association, mode, state, workspacePrepares, stepStarts,
  }: { author?: string; association: string; mode: 'plain' | 'e2ee'; state: string;
    workspacePrepares: number; stepStarts: number }) {
    const captured = capturedRepositoryPullRequestEvent;
    const brokered = association.startsWith('brokered-fork-head');
    const hasOrdinaryRemoteCommit = association === 'brokered-fork-head-remote-available';
    const privateFork = brokered || association.startsWith('private-fork-head');
    const refusedAccount = association.endsWith('-unusable-account');
    const movedHead = association === 'private-fork-head-pushed-again';
    const repository = privateFork
      ? { v: 1 as const, repositoryId: '77', owner: 'octocat', name: 'selected', nameWithOwner: 'octocat/selected' }
      : { v: 1 as const, repositoryId: '77', owner: 'acme', name: 'widgets', nameWithOwner: 'acme/widgets' };
    const forge = privateFork ? await startRunRepositoryForge('token-saved') : undefined;
    const checkout = forge ? join(forge.rootDirectory, 'saved') : '/repo';
    const usedAccounts: string[] = [];
    let headSha = captured.payload.pull_request.head.sha;
    if (forge) {
      const git = (cwd: string, ...args: string[]) => runScmExecutable(cwd, 'git', args).trim();
      headSha = git(forge.sourceRepositoryPath, 'rev-parse', 'HEAD');
      const number = captured.payload.pull_request.number;
      git(forge.bareRepositoryPath, 'update-ref', `refs/pull/${number}/head`, headSha);
      git(forge.bareRepositoryPath, 'update-ref', '-d', `refs/heads/${forge.branch}`);
      git(forge.rootDirectory, 'clone', '--no-local', '--single-branch', forge.bareRepositoryPath, checkout);
      expect(() => git(checkout, 'cat-file', '-e', `${headSha}^{commit}`)).toThrow();
      if (movedHead) git(forge.bareRepositoryPath, 'update-ref', `refs/pull/${number}/head`, git(checkout, 'rev-parse', 'HEAD'));
      if (brokered) {
        const remotePath = hasOrdinaryRemoteCommit ? forge.bareRepositoryPath : join(forge.rootDirectory, 'empty.git');
        if (!hasOrdinaryRemoteCommit) git(forge.rootDirectory, 'init', '--bare', remotePath);
        git(checkout, 'remote', 'set-url', 'origin', remotePath);
      } else {
        git(checkout, 'remote', 'set-url', 'origin', 'https://github.com/octocat/selected.git');
      }
      const runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
        runtimeOptions: { pluginIds: [...RUN_REPOSITORY.pluginIds, 'happier.agent.codex'],
          connectedAccounts: createRunRepositoryAccounts(refusedAccount ? ['default'] : ['default', 'saved'], usedAccounts) } });
      onTestFinished(runtime.dispose);
      onTestFinished(() => { vi.unstubAllGlobals(); });
    }
    const updatedHead = 'f'.repeat(40);
    const advanced = privateFork || association === 'advanced-head' || association === 'advanced-default-checkout'
      || association === 'unavailable-approved-head';
    const fork = advanced || association === 'internal-fork' || association === 'external-fork' || association === 'unanswered-fork';
    const mergeCommitSha = 'c'.repeat(40);
    const merged = association === 'merged-fork' || association === 'merged-lifecycle' || association === 'gitlab-merged' || association === 'gitlab-merged-fast-forward' || association === 'bitbucket-merged';
    const ownBranch = association.includes('-own-');
    // A fast-forward merge puts the request's own last commit on the target branch and makes no other.
    const landedSha = association === 'gitlab-merged-fast-forward' ? headSha : mergeCommitSha;
    const raw = (body: unknown) => new TextEncoder().encode(JSON.stringify(body));
    // The same fork, or a branch of the same repository, as each other forge delivers it.
    const otherForge = association.startsWith('gitlab-') ? normalizeGitlabWebhookDelivery({ eventType: 'Merge Request Hook', providerDeliveryId: 'delivery-1',
      receivedAtMs: 1, baseUrl: 'https://gitlab.com', rawBody: raw({ project: { id: 77, path_with_namespace: 'acme/widgets' }, object_attributes: {
        id: 456, iid: 34, author_id: 101, source_project_id: ownBranch ? 77 : 88, target_project_id: 77, source_branch: 'feature', target_branch: 'main',
        source: { path_with_namespace: ownBranch ? 'acme/widgets' : 'fork-owner/widgets' }, last_commit: { id: headSha }, squash_commit_sha: null,
        ...(merged ? { action: 'merge', state: 'merged',
          merge_commit_sha: association === 'gitlab-merged' ? mergeCommitSha : null } : { action: 'open', state: 'opened', merge_commit_sha: null }),
      } }) }) : association.startsWith('bitbucket-') ? normalizeBitbucketWebhookDelivery({ providerDeliveryId: 'delivery-1', receivedAtMs: 1,
      eventType: association.endsWith('-opened') ? 'pullrequest:created' : 'pullrequest:fulfilled',
      rawBody: raw({ repository: { uuid: '{11111111-1111-4111-8111-111111111111}', full_name: 'acme/widgets' }, pullrequest: {
        id: 34, state: association.endsWith('-opened') ? 'OPEN' : 'MERGED', author: { account_id: 'contributor' },
        source: { branch: { name: 'feature' }, commit: { hash: headSha },
          repository: ownBranch ? { uuid: '{11111111-1111-4111-8111-111111111111}', full_name: 'acme/widgets' }
            : { uuid: '{22222222-2222-4222-8222-222222222222}', full_name: 'fork-owner/widgets' } },
        destination: { branch: { name: 'main' }, commit: { hash: 'b'.repeat(40) },
          repository: { uuid: '{11111111-1111-4111-8111-111111111111}', full_name: 'acme/widgets' } },
        merge_commit: merged ? { hash: mergeCommitSha } : null,
      } }) }) : null;
    // The older "pull request opened" event has its own id; the same rule decides over the same facts.
    const openedEvent = association === 'opened-event' || association === 'opened-event-fork' || association === 'opened-event-external';
    const delivered = otherForge !== null || merged || openedEvent || association === 'opened-fork' || association === 'closed-fork';
    const pinned = advanced || merged;
    let remoteHead = headSha;
    // Until it is merged, a pull request's merge commit is only GitHub's test merge of the contributor's head.
    const delivery = delivered && !otherForge ? normalizeGithubWebhookDelivery({ eventType: 'pull_request', providerDeliveryId: 'delivery-1', receivedAtMs: 1,
      rawBody: new TextEncoder().encode(JSON.stringify({
        action: openedEvent || association === 'opened-fork' ? 'opened' : 'closed', repository: { id: 77, full_name: 'acme/widgets' }, pull_request: {
          id: 456, number: 34, title: 'Update the project', merged, merge_commit_sha: mergeCommitSha, author_association: author,
          created_at: '2026-08-10T12:05:06Z', closed_at: '2026-08-10T12:05:06Z', merged_at: merged ? '2026-08-10T12:05:06Z' : null,
          user: { id: 101, login: 'contributor', type: 'User' },
          head: { sha: headSha, ref: 'feature', repo: association === 'opened-event' || association === 'opened-event-external'
            ? { id: 77, full_name: 'acme/widgets' } : { id: 88, full_name: 'fork-owner/widgets' } },
          base: { ref: 'main', repo: { id: 77, full_name: 'acme/widgets' } },
        } })) }) : null;
    if (association === 'closed-fork') expect(delivery?.automationEvent).toBeNull();
    const deliveredEvent = otherForge ?? (association === 'merged-fork' || openedEvent ? delivery?.automationEvent
      : delivery?.automationEvents.find(row => row.eventRef.localId === GITHUB_AUTOMATION_EVENT_LOCAL_IDS.pullRequestLifecycle));
    const event = deliveredEvent ? { payload: deliveredEvent.payload, eventRef: deliveredEvent.eventRef } : association === 'checks' ? normalizeGithubAutomationEvent({ kind: 'checksPassed', repository,
      checks: { pullRequestNumber: 17, headSha, currentHeadSha: headSha, selection: 'all',
        state: 'passed', complete: true, passed: true },
    }) : normalizeGithubRepositoryEventForAutomation({
      ...captured,
      ...(privateFork ? { repo: { ...captured.repo, name: repository.nameWithOwner } } : {}),
      payload: { ...captured.payload, ...(fork ? { action: 'synchronize' } : {}), pull_request: { ...captured.payload.pull_request,
        title: 'Update the project', user: { id: 101, login: 'contributor', type: 'User' }, author_association: author,
        ...(fork ? { head: { ...captured.payload.pull_request.head, sha: headSha,
          repo: { id: 88, name: 'widgets', url: 'https://api.github.com/repos/fork-owner/widgets' } } } : {}),
        ...(association === 'unnamed-source' ? { head: { ...captured.payload.pull_request.head, repo: null } } : {}),
      } },
    }, repository,
    association === 'opened-event-polled' ? GITHUB_AUTOMATION_EVENT_LOCAL_IDS.pullRequestOpened
      : GITHUB_AUTOMATION_EVENT_LOCAL_IDS.pullRequestLifecycle).observation;
    if (!event) throw new Error('Expected the forge occurrence');
    const pullRequest = 'pullRequest' in event.payload ? event.payload.pullRequest : undefined;
    if (openedEvent || association === 'opened-event-polled') expect(event.eventRef.localId).toBe(GITHUB_AUTOMATION_EVENT_LOCAL_IDS.pullRequestOpened);
    if (association !== 'opened-event-polled' && association !== 'missing-head' && association !== 'checks' && !delivered) expect(pullRequest).toMatchObject({
      authorAssociation: author === 'MEMBER' ? 'internal' : author === 'CONTRIBUTOR' ? 'external' : 'unknown', headSha,
      ...(fork ? { action: 'synchronize', headRepository: { repository: 'fork-owner/widgets' } } : {}),
    });

    const automationId = 'automation-1';
    const triggerId = AutomationTriggerIdSchema.parse('github-pr-trigger');
    const machineKey = new Uint8Array(32).fill(7);
    const contentRoot = new Uint8Array(32).fill(9);
    const credentials = { token: 'token', encryption: mode === 'e2ee' ? {
      type: 'dataKey' as const, publicKey: x25519.getPublicKey(machineKey), machineKey, contentRoot,
    } : null };
    const material = mode === 'e2ee' ? createCliAccountScopedCryptoMaterialSnapshot(credentials) : null;
    if (mode === 'e2ee' && !material) throw new Error('Expected the Account key snapshot');
    const recipientPublicKey = material ? await deriveAccountXWingDraft11PublicKey(contentRoot) : null;
    const resolveAccountEncryption: Parameters<typeof createProductionWorkflowRunCoordinator>[0]['resolveAccountEncryption'] = async () =>
      material?.contentPublicKeyFingerprint ? { kind: 'available', material,
        witness: { mode: 'e2ee', version: 1, contentKeyFingerprint: material.contentPublicKeyFingerprint } }
        : { kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } };
    const { witness: accountCurrentness } = await resolveAccountEncryption();
    expect(accountCurrentness.mode).toBe(mode);
    const seal = (kind: 'automation_template_payload' | 'automation_trigger_evidence', payload: unknown) => JSON.stringify(material
      ? { t: 'encrypted', c: sealAccountScopedBlobCiphertext({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
        kind, material: material.material, payload, randomBytes: getRandomBytes }) }
      : { t: 'plain', v: payload });
    const buildStorage = (id: string, cause?: ReturnType<typeof AutomationRunCauseSchema.parse>) => createWorkflowRunStorageTestkit({ accountId, runId: id, machineId,
      origin: { kind: 'automation', automationId, ...(cause ? { cause } : {}) },
      keyCensus: { runId: id, ownerAccountId: accountId, access: 'owner', visibleTeamId: null,
        ownerAccountCurrentness: accountCurrentness, encryptionMode: accountCurrentness.mode, dataEncryptionKey: null,
        callerDataEncryptionKey: null, recipients: [], ...(recipientPublicKey ? {
          ownerWriteRecipient: { kind: 'other', publicKey: encodeBase64(recipientPublicKey),
            bindingFingerprint: computeContentPublicKeyFingerprint(recipientPublicKey) },
        } : {}) },
    });
    const prepareAcceptedWorkspaceTarget = vi.fn(async () => ({ ok: true as const,
      workspaceTarget: { project: { machineId, directory: checkout, checkoutRootPath: checkout } } }));
    const enqueue = vi.fn<NonNullable<WorkflowProductionExecutionDeps['sessionInput']>['enqueue']>(
      async request => ({ status: 'accepted', localId: deriveWorkflowSessionInputLocalIdV2(request.workflow) }),
    );
    const ref = buildMentionRefForKindV1(MENTION_KIND_V1.workflowInput, '0');
    const label = 'Approved head';
    const token = formatInlineReferenceTokenV1({ ref, label });
    const renderHeadStep = { ...onlyStep, document: { text: `Review ${token}`,
      references: [{ kind: MENTION_KIND_V1.workflowInput, ref, label, token }], attachments: [] },
    input: [{ kind: 'input' as const, name: 'expectedHeadSha' }] };
    const checkouts: string[] = [];
    // At this SCM boundary a branch resolves to its current tip, while a
    // commit can be retained or disappear following a force push.
    const workspaceScm: NonNullable<Parameters<typeof createProductionWorkflowRunCoordinator>[0]['workspaceScm']> = {
      inspectLocation: async () => null, verifyRecordedWorkspace: async () => 'available',
      ...(pinned ? {
        inspectCommittedRevision: async directory => directory === checkout ? remoteHead
          : brokered ? runScmExecutable(directory, 'git', ['rev-parse', 'HEAD']).trim() : checkouts.at(-1) ?? null,
        ...(!brokered ? { realizeWorktree: async intent => {
          const revision = intent.baseRef === 'preview' ? remoteHead : intent.baseRef;
          if (revision === headSha && (association === 'unavailable-approved-head' || forge)) {
            try {
              if (!forge) throw new Error('fixture head removed');
              runScmExecutable(checkout, 'git', ['cat-file', '-e', `${headSha}^{commit}`]);
            } catch {
              throw Object.assign(new Error('The selected Git ref is unavailable'), { code: 'ref_unavailable' });
            }
          }
          checkouts.push(revision);
          const directory = `/worktrees/${revision}`;
          return { directory, checkoutRootPath: directory, branchName: 'workflow-preview' };
        } } : {}),
      } : {}),
    };
    const buildCoordinator = (targetStorage: ReturnType<typeof buildStorage>) => createProductionWorkflowRunCoordinator({
      token: 'token', accountId, machineId, storage: targetStorage, prepareAcceptedWorkspaceTarget,
      resolveAccountEncryption,
      isAcceptedAuthorizationCurrent: async () => true,
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation' }),
      resolveMaterializationHost: productionMaterializationHost,
      workspaceScm, ...(privateFork ? { machineOwnRuntime: true } : {}),
      execution: { ...productionExecution({ enqueue, observe: async ({ sessionId, localId }) => ({ ok: true, sessionId,
        localId, result: { kind: 'final_text', text: 'Finished' } }) }), credentials,
        ...(pinned ? { sessionStartup: async () => ({ sessionId: 'session-1' }), action: {
          executor: createActionExecutor(createUnavailableActionTransportDeps()),
          buildContext: async execution => buildWorkflowActionContext(execution),
          observeRun: async () => { throw new Error('unexpected child Run'); },
        } } : {}) },
    });
    const occurrence = {
      v: 1 as const, kind: 'pluginEvent' as const, occurredAt: 1, occurrenceId: 'pr-opened',
      eventRef: event.eventRef, sourceSelectorId: '9d5af559-2c82-4c22-b6a0-ecabce38a631',
      payload: association === 'missing-head'
        ? { ...event.payload, pullRequest: { ...pullRequest, headSha: null } }
        : event.payload,
    };
    const evidence = { ...occurrence, sourceInstanceId: '11111111-1111-4111-8111-111111111111',
      sourceContractVersion: 1, observationReceivedAt: 1, filter: { version: null, result: 'matched' } };
    const cause = AutomationRunCauseSchema.parse({
      kind: 'trigger', triggerKind: 'pluginEvent', triggerId, triggerRevision: 1, occurredAt: 1,
      occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: occurrence }),
      evidence: { eventRef: occurrence.eventRef, sourceSelectorId: occurrence.sourceSelectorId },
    });
    const storage = buildStorage(runId, privateFork ? cause : undefined);
    const coordinate = buildCoordinator(storage);
    const claim = { runId, attempt: 0, expectedRevision: 0, automationId,
      accountCurrentness, automationCause: cause, causeWorkDepth: 0,
      ...(privateFork ? { signal: new AbortController().signal,
        triggerDefinitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'plain',
          binding: { v: 1, automationId, triggerId, triggerRevision: 1, triggerKind: 'pluginEvent',
            eventRef: occurrence.eventRef, sourceSelectorId: occurrence.sourceSelectorId },
          definition: { v: 1, sourceInstanceId: evidence.sourceInstanceId, displayLabel: 'Pull request', filter: null,
            maximumObservationAgeMs: null, sourceConfig: { v: 1, repository,
              credentialRef: brokered ? { teamId: 'fixture-team', selection: {
                source: 'team_resource', resourceId: 'fixture-resource', deliveryMode: 'brokered',
              } } : { service: RUN_REPOSITORY.service, accountId: 'saved' } } },
        })),
      } : {}),
      automationEvidenceEnvelope: seal('automation_trigger_evidence', evidence),
      // An encrypted Account always saves the event's definition with its trigger.
      ...(material ? { triggerDefinitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
        mode: 'e2ee', material: material.material, randomBytes: getRandomBytes,
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
        binding: { v: 1, automationId, triggerId, triggerRevision: 1, triggerKind: 'pluginEvent',
          eventRef: occurrence.eventRef, sourceSelectorId: occurrence.sourceSelectorId },
        definition: { v: 1, sourceInstanceId: evidence.sourceInstanceId, displayLabel: 'Pull request', filter: null,
          maximumObservationAgeMs: null, sourceConfig: {} },
      })) } : {}),
      definitionEnvelope: seal('automation_template_payload', {
        workspace: { directory: checkout }, executionTarget: { kind: 'session' }, inlineDefinition: {
          version: 1, inputs: pinned ? [{ name: 'expectedHeadSha', valueType: 'string', required: false }] : [], defaults: {
            agentTarget: { kind: 'agent', identity: pinned
              ? { pluginId: 'happier.agent.codex', localId: 'codex' }
              : { pluginId: 'happier.agent.test', localId: 'test' } },
            conversation: pinned ? { kind: 'fresh' } : { kind: 'existing_session', sessionId: 'session-1', machineId },
            ...(advanced && association !== 'advanced-default-checkout'
              ? { workspace: { kind: 'new_worktree', source: { kind: 'workflow' }, baseRef: 'preview' } } : {}),
          }, blocks: mode === 'e2ee' ? [{ kind: 'wait', id: 'authored-review',
            document: { text: 'Review', references: [], attachments: [] }, result: { kind: 'text' } }]
            : [pinned ? renderHeadStep : onlyStep],
        },
      }),
    };
    const result = await coordinate(claim);
    expect.soft(result.state, JSON.stringify(result)).toBe(state);
    if (state === 'failed') expect.soft(result).toMatchObject({ admission: 'refused', reason: 'pull_request_head_unavailable' });
    else expect.soft(storage.run().state).toBe(state);
    expect.soft(prepareAcceptedWorkspaceTarget).toHaveBeenCalledTimes(workspacePrepares);
    expect.soft(enqueue).toHaveBeenCalledTimes(stepStarts);
    if (merged) {
      expect(checkouts).toEqual([landedSha]);
      expect(enqueue.mock.calls[0]?.[0].text).toContain(landedSha);
      expect(storage.rows().filter(row => row.index.lifecycle === 'waiting_for_review')).toEqual([]);
    }
    if (state !== 'waiting_for_review' || result.state !== 'waiting_for_review') return;

    expect(storage.acceptedEnvelope()).toBeNull();
    const holds = storage.rows().filter(row => row.index.lifecycle === 'waiting_for_review');
    expect(holds).toHaveLength(1);
    const hold = holds[0]!;
    if (mode === 'e2ee') expect(hold.contentEnvelope).not.toContain(headSha);
    else expect(hold.contentEnvelope).toContain(headSha);
    const rejoined = await coordinate({ ...claim, expectedRevision: storage.run().revision });
    expect(rejoined.state).toBe('waiting_for_review');
    expect(storage.rows().filter(row => row.index.lifecycle === 'waiting_for_review')).toHaveLength(1);
    expect(prepareAcceptedWorkspaceTarget).not.toHaveBeenCalled();
    if (association === 'internal-fork' || association === 'unnamed-source' || delivered) return;
    if (association === 'unanswered-fork') {
      await storage.execute({ operation: 'invocations.complete_review', runId, invocationId: hold.index.id,
        invocationAttempt: hold.index.attempt, expectedContentRevision: hold.index.contentRevision,
        accountCurrentness, mode: 'use_result', contentEnvelope: hold.contentEnvelope });
      expect(await buildCoordinator(storage)({ ...claim, attempt: 1, expectedRevision: storage.run().revision }))
        .toMatchObject({ state: 'failed', reason: 'content_unavailable' });
      expect(prepareAcceptedWorkspaceTarget).not.toHaveBeenCalled();
      expect(enqueue).not.toHaveBeenCalled();
      return;
    }
    const reader = createWorkflowAccountRunActionOwner({ resolveAccountId: async () => accountId,
      resolveEncryption: resolveAccountEncryption, normalizeAbsolutePath: path => path, randomBytes: getRandomBytes,
      definitions: { get: async () => { throw new Error('Review needs no definition'); } }, storage });
    await reader.execute({ actionId: 'workflow.run.invocations.complete_review', input: { runId,
      invocation: { recordId: hold.index.id }, expectedContentRevision: hold.index.contentRevision, mode: 'use_result' },
      context: { surface: 'ui', authority: 'present_user' } });
    remoteHead = updatedHead;
    const approved = await buildCoordinator(storage)({ ...claim, attempt: 1, expectedRevision: storage.run().revision });
    if (brokered) {
      expect(approved).toMatchObject(hasOrdinaryRemoteCommit ? { state: 'succeeded' }
        : { reason: 'committed_revision_unavailable' });
      expect(usedAccounts).toEqual([]);
      expect(forge?.requests).toEqual([]);
      if (hasOrdinaryRemoteCommit) {
        expect(enqueue).toHaveBeenCalledOnce();
        expect(runScmExecutable(checkout, 'git', ['rev-parse', `${headSha}^{commit}`]).trim()).toBe(headSha);
      } else {
        expect(enqueue).not.toHaveBeenCalled();
      }
      return;
    }
    if (refusedAccount) {
      expect(approved).toMatchObject({ reason: 'REMOTE_AUTH_REQUIRED' });
      expect(storage.run().errorCode).toBe('REMOTE_AUTH_REQUIRED');
      expect(usedAccounts).toEqual([]);
      expect(forge?.requests).toEqual([]);
      expect(enqueue).not.toHaveBeenCalled();
      return;
    }
    if (movedHead) {
      expect(approved).toMatchObject({ reason: 'committed_revision_unavailable' });
      expect(enqueue).not.toHaveBeenCalled();
      return;
    }
    if (forge) {
      expect(approved).toMatchObject({ state: 'succeeded' });
      expect(checkouts).toEqual([headSha]);
      expect([...new Set(usedAccounts)]).toEqual(['saved']);
      expect(forge.requests).toContainEqual(expect.objectContaining({
        path: '/repository.git/git-upload-pack', status: 200, hadAuthorizationHeader: true,
      }));
    }
    if (advanced) {
      if (association === 'unavailable-approved-head') {
        expect.soft(approved).toMatchObject({ reason: 'committed_revision_unavailable' });
        expect.soft(checkouts).toEqual([]);
        expect.soft(enqueue).not.toHaveBeenCalled();
      } else {
        expect.soft(checkouts).toEqual([headSha]);
        expect.soft(approved, JSON.stringify(approved)).toMatchObject({ state: 'succeeded' });
        expect.soft(enqueue.mock.calls.map(([request]) => request.text)).toEqual([expect.stringContaining(headSha)]);
        expect.soft(enqueue.mock.calls[0]?.[0].text).not.toContain(updatedHead);
        const accepted = storage.acceptedEnvelope();
        expect(accepted).not.toBeNull();
        const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
          binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId },
          envelope: parseWorkflowStoredContentEnvelopeV1(accepted!),
        });
        expect.soft(opened).toMatchObject({ kind: 'available', content: { inputs: { expectedHeadSha: headSha },
          workspaceTarget: { expectedHeadSha: headSha } } });
      }
      return;
    }
    if (mode === 'e2ee') {
      expect(approved.state).toBe('waiting_for_review');
      expect(storage.acceptedEnvelope()).not.toBeNull();
      expect(storage.rows().find(row => row.index.id === hold.index.id)?.index.lifecycle).toBe('completed');
      expect(prepareAcceptedWorkspaceTarget).toHaveBeenCalledTimes(1);
      expect(enqueue).not.toHaveBeenCalled();
      return;
    }
    expect(approved.state).toBe('succeeded');
    expect(prepareAcceptedWorkspaceTarget).toHaveBeenCalledTimes(1);
    expect(enqueue).toHaveBeenCalledTimes(1);

    if (association !== 'external-fork') return;
    const synchronized = normalizeGithubRepositoryEventForAutomation({ ...captured,
      payload: { ...captured.payload, action: 'synchronize', pull_request: {
        ...captured.payload.pull_request, author_association: author,
        head: { ...captured.payload.pull_request.head, sha: updatedHead,
          repo: { id: 88, name: 'widgets', url: 'https://api.github.com/repos/fork-owner/widgets' } },
      } },
    }, { v: 1, repositoryId: '77', owner: 'acme', name: 'widgets', nameWithOwner: 'acme/widgets' },
    GITHUB_AUTOMATION_EVENT_LOCAL_IDS.pullRequestLifecycle).observation;
    if (!synchronized || !('pullRequest' in synchronized.payload)) throw new Error('Expected the synchronized occurrence');
    expect(synchronized.payload.pullRequest).toMatchObject({ headSha: updatedHead });
    const newRunId = 'c3b499ca-beb9-473f-a2d5-92b0918bf327';
    const newOccurrence = { ...occurrence, occurrenceId: 'pr-synchronize', payload: synchronized.payload };
    const newCause = AutomationRunCauseSchema.parse({
      ...cause, occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: newOccurrence }),
    });
    const newStorage = buildStorage(newRunId);
    expect(await buildCoordinator(newStorage)({ ...claim, runId: newRunId, automationCause: newCause,
      automationEvidenceEnvelope: seal('automation_trigger_evidence', { ...evidence, ...newOccurrence }),
    })).toMatchObject({ state: 'waiting_for_review' });
    expect(prepareAcceptedWorkspaceTarget).toHaveBeenCalledTimes(1);
    expect(enqueue).toHaveBeenCalledTimes(1);
  }

  it('freezes an Automation definition and evidence before durable row admission, Session execution, and parent settlement', async () => {
    const definition = {
      version: 1 as const,
      inputs: [
        { name: 'request', valueType: 'string' as const, required: true },
        { name: 'repository', valueType: 'string' as const, required: true },
        { name: 'permissionMode', valueType: 'string' as const, required: false },
        { name: 'authorization', valueType: 'json' as const, required: false },
      ],
      defaults: {
        agentTarget: { kind: 'agent' as const, identity: { pluginId: 'happier.agent.test', localId: 'test' } },
        conversation: { kind: 'existing_session' as const, sessionId: 'session-1', machineId },
      },
      blocks: [{ kind: 'step' as const, id: 'work', document: { text: 'work', references: [], attachments: [] }, input: [], result: { kind: 'text' as const } }],
      finalOutput: { kind: 'result' as const, producer: { blockId: 'work', scope: { kind: 'current' as const } }, path: [] },
    };
    const definitionEnvelope = JSON.stringify({ t: 'plain', v: {
      inlineDefinition: definition,
      workspace: { directory: '/repo' },
      executionTarget: { kind: 'session' },
      inputs: { repository: '/repo', request: 'constant loses to occurrence' },
    } });
    const automationEvidenceEnvelope = JSON.stringify({
      t: 'plain',
      v: { request: 'ship it', permissionMode: 'yolo', authorization: { admittedPermissionCeiling: 'yolo' } },
    });
    let acceptedEnvelope: string | null = null;
    let revision = 0;
    let checkpointEnvelope: string | null = null;
    let persistedResultEnvelope: string | null = null;
    let durableState = 'queued';
    let durableCustody: 'pending' | 'settled' = 'pending';
    let lostFinalTransitionResponse = false;
    const rows = new Map<string, { index: Record<string, unknown>; contentEnvelope: string; destinationEnvelopes?: string[] }>();
    const summary = (state: string) => ({ sourceArtifactId: null, ownerAccountId: 'account-1', visibleTeamId: null, id: runId, origin: { kind: 'automation', automationId: 'automation-1' }, state,
      attentionRequired: false, failureUnseen: false, invocationAttentionRequired: false, attentionSeenFailureAt: null, finishedAt: null,
      revision, machineId, workflowCustodyState: durableCustody, originDeliveryAckRevision: null,
      availability, createdAt: now, updatedAt: now });
    const execute = vi.fn(async (operation: Readonly<Record<string, unknown>>) => {
      switch (operation.operation) {
        case 'accepted-snapshot.resolve': {
          expect(operation).toMatchObject({
            automationId: 'automation-1', expectedAttempt: 0, expectedRevision: 0, definitionEnvelope,
          });
          const candidate = operation.acceptedEnvelope;
          expect(typeof candidate).toBe('string');
          const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({
            mode: 'plain',
            binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId },
            envelope: parseWorkflowStoredContentEnvelopeV1(candidate),
          });
          expect(opened).toMatchObject({ kind: 'available', content: {
            definition,
            inputs: {
              request: 'ship it',
              repository: '/repo',
              permissionMode: 'yolo',
              authorization: { admittedPermissionCeiling: 'yolo' },
            },
            machineId,
            executionTarget: { kind: 'session' },
            workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } },
            authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
            source: { kind: 'automation', automationId: 'automation-1' },
          } });
          acceptedEnvelope = candidate as string;
          revision = 1;
          return { disposition: 'created', acceptedEnvelope, run: summary('queued'),
            keyCensus: createPlainWorkflowRunKeyCensusFixture({ runId, accountId }) };
        }
        case 'get': return { run: summary(durableState), acceptedEnvelope, checkpointEnvelope, resultEnvelope: persistedResultEnvelope,
          keyCensus: createPlainWorkflowRunKeyCensusFixture({ runId, accountId }) };
        case 'initialize': {
          revision = 1;
          durableState = 'running';
          checkpointEnvelope = operation.checkpointEnvelope as string;
          const root = operation.rootInvocation as { id: string; contentEnvelope: string; destinationWrites?: readonly WorkflowRunDestinationWriteV1[] };
          rows.set(root.id, { index: { id: root.id, runId, sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0', contentRevision: '0', lifecycle: operation.rootLifecycle === 'running' ? 'running' : 'pending', createdAt: now, updatedAt: now },
            contentEnvelope: root.contentEnvelope, destinationEnvelopes: root.destinationWrites?.map(write => write.contentEnvelope) });
          return { initialization: 'created', run: summary('running') };
        }
        case 'invocations.list': {
          const selected = [...rows.values()].filter(({ index }) => {
            if (operation.parentRecordId !== undefined && index.parentRecordId !== operation.parentRecordId) return false;
            const lifecycles = operation.lifecycles;
            return !Array.isArray(lifecycles) || lifecycles.includes(index.lifecycle);
          });
          return { invocations: selected.map(row => row.index), parentRevision: revision,
            ...(operation.progressEnvelopes ? { progressEnvelopesByInvocationId: Object.fromEntries(
              selected.map(row => [row.index.id, row.contentEnvelope]),
            ) } : {}) };
        }
        case 'invocations.current': {
          const current = [...rows.values()]
            .filter((row) => row.index.parentRecordId === operation.parentRecordId
              && row.index.memberOrdinal === operation.memberOrdinal)
            .sort((left, right) => Number(right.index.attempt) - Number(left.index.attempt))[0];
          return { invocation: current ?? null, parentRevision: revision };
        }
        case 'invocations.get': return { invocation: { ...rows.get(operation.invocationId as string)!, parentRevision: revision } };
        case 'invocations.admit': {
          const item = (operation.invocations as Array<Record<string, unknown>>)[0]!;
          expect(item.sequence).toBe('1');
          revision += 1;
          checkpointEnvelope = operation.checkpointEnvelope as string;
          const index = { id: item.id, runId, sequence: item.sequence, parentRecordId: item.parentRecordId,
            memberOrdinal: item.memberOrdinal, attempt: '0', contentRevision: '0', lifecycle: 'pending', createdAt: now, updatedAt: now };
          rows.set(item.id as string, { index, contentEnvelope: item.contentEnvelope as string });
          return { disposition: 'created', parentRevision: revision, invocations: [index] };
        }
        case 'invocations.fact': {
          const row = rows.get(operation.invocationId as string)!;
          expect(operation.expectedContentRevision).toBe(row.index.contentRevision);
          row.index = { ...row.index, lifecycle: operation.lifecycle,
            contentRevision: (BigInt(String(row.index.contentRevision)) + 1n).toString() };
          row.contentEnvelope = operation.contentEnvelope as string;
          const destinationWrites = operation.destinationWrites as readonly WorkflowRunDestinationWriteV1[] | undefined;
          if (destinationWrites?.length) {
            const envelopes = row.destinationEnvelopes ??= [];
            for (const write of destinationWrites) envelopes[write.ordinal] = write.contentEnvelope;
          }
          return { ...row.index, parentRevision: revision };
        }
        case 'transition': {
          expect(operation.expectedRevision).toBe(revision);
          revision += 1;
          durableState = operation.state as string;
          checkpointEnvelope = operation.checkpointEnvelope as string;
          if (typeof operation.resultEnvelope === 'string') persistedResultEnvelope = operation.resultEnvelope;
          if (operation.custodyState === 'settled') durableCustody = 'settled';
          if (operation.settleCustodyWhenClear === true) {
            // Mirrors Home: rows closing terminal in this transition are reconciled.
            const closing = new Set(((operation.invocationTransitions ?? []) as Array<Record<string, unknown>>)
              .filter(item => isTerminalWorkflowInvocationLifecycleV1(String(item.lifecycle)))
              .map(item => String(item.id)));
            const unsettled = new Set<string>(WORKFLOW_UNSETTLED_INVOCATION_LIFECYCLES_V1);
            if (![...rows.values()].some(row => unsettled.has(row.index.lifecycle) && !closing.has(row.index.id))) durableCustody = 'settled';
          }
          for (const item of (operation.invocationTransitions ?? []) as Array<Record<string, unknown>>) {
            const row = rows.get(item.id as string)!;
            expect(item.expectedContentRevision).toBe(row.index.contentRevision);
            row.index = { ...row.index, lifecycle: item.lifecycle,
              contentRevision: (BigInt(String(row.index.contentRevision)) + 1n).toString() };
          }
          if (typeof operation.resultEnvelope === 'string' && !lostFinalTransitionResponse) {
            lostFinalTransitionResponse = true;
            throw new Error('simulated_lost_transition_response');
          }
          return summary(durableState);
        }
        default: throw new Error(`unexpected:${String(operation.operation)}`);
      }
    });
    const enqueue = vi.fn(async (input: Readonly<Record<string, unknown>>) => {
      expect(input).toMatchObject({
        sessionId: 'session-1',
        workflow: { purpose: 'invocation', runId, invocationRecordId: expect.any(String) },
      });
      return { status: 'accepted' as const, localId: 'local-1' };
    });
    const observe = vi.fn(async () => ({
      ok: true as const,
      sessionId: 'session-1',
      localId: 'local-1',
      result: { kind: 'final_text' as const, text: 'done' },
    }));
    const onCommittedTransition = vi.fn();
    const coordinate = createProductionWorkflowRunCoordinator({
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' }),
      token: 'token', accountId, machineId,
      resolveAccountEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      isAcceptedAuthorizationCurrent: async () => true,
      execution: productionExecution({  enqueue, observe }),
      resolveMaterializationHost: productionMaterializationHost,
      prepareAcceptedWorkspaceTarget: async () => ({
        ok: true,
        workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } },
      }),
      // Recorded-workspace verification reaches the SCM owner through the
      // daemon-applied plugin runtime, which no unit process provides.
      workspaceScm: {
        inspectLocation: async () => null,
        verifyRecordedWorkspace: async () => 'available' as const,
      },
      onCommittedTransition,
      storage: { observeChanges: quietStorageChanges, execute },
    });
    const claimClient = {
      startRun: vi.fn(), heartbeatRun: vi.fn(async (request: { leaseDurationMs: number }) => Date.now() + request.leaseDurationMs), succeedRun: vi.fn(), failRun: vi.fn(),
    };
    let coordinationFailure: unknown;
    await executeClaimedRun({
      machineId, claimClient,
      heartbeatMs: 60_000, leaseDurationMs: 120_000, coordinateWorkflowRun: async (claim) => {
        try { return await coordinate(claim); } catch (error) { coordinationFailure = error; throw error; }
      },
      claimed: {
        protocol: 'v3', accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
        automation: { id: 'automation-1' },
        run: {
          id: runId, automationId: 'automation-1', attempt: 0, leaseExpiresAt: Date.now() + 120_000, revision: 0,
          origin: { kind: 'automation', automationId: 'automation-1' }, recipeKind: 'workflow-v2',
          executionInputEnvelope: definitionEnvelope, automationEvidenceEnvelope,
          causeWorkDepth: 0,
          cause: { kind: 'conversation', occurrenceKey: 'A'.repeat(43), occurredAt: 1 }, triggerId: null,
        },
      } as never,
    });
    if (coordinationFailure) throw coordinationFailure;
    expect(execute.mock.calls[0]?.[0]).toMatchObject({ operation: 'accepted-snapshot.resolve' });
    expect(claimClient.startRun).not.toHaveBeenCalled();
    expect(enqueue).toHaveBeenCalledOnce();
    expect(observe).toHaveBeenCalledOnce();
    expect(execute.mock.calls.some(([operation]) => operation.operation === 'invocations.admit')).toBe(true);
    expect(execute.mock.calls.some(([operation]) => operation.operation === 'transition')).toBe(true);
    for (const [operation] of execute.mock.calls) {
      if (['accepted-snapshot.resolve', 'initialize', 'invocations.admit', 'invocations.fact', 'transition']
        .includes(String(operation.operation))) {
        expect(operation.accountCurrentness).toEqual({ mode: 'plain', version: 1, contentKeyFingerprint: null });
      }
    }
    const transitions = execute.mock.calls.map(([operation]) => operation).filter((operation) => operation.operation === 'transition');
    expect(transitions.at(-1)).toMatchObject({
      resultEnvelope: expect.any(String),
      invocationTransitions: [expect.objectContaining({ expectedLifecycle: 'running', lifecycle: 'completed' })],
    });
    expect(onCommittedTransition).toHaveBeenCalledOnce();
    expect(lostFinalTransitionResponse).toBe(true);
  });

  it.each(['private-fork-head', 'private-fork-head-unusable-account', 'private-fork-head-pushed-again',
    'brokered-fork-head-remote-available', 'brokered-fork-head-remote-missing'])(
    'admits a PR Workflow before workspace preparation (%s)', association => checkPullRequestWorkflow({
      author: 'CONTRIBUTOR', association, mode: 'plain', state: 'waiting_for_review', workspacePrepares: 0, stepStarts: 0,
    }),
  );
});
