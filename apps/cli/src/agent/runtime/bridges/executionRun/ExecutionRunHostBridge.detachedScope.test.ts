import { CURRENT_HOME_CAPABILITIES } from '@/testkit/backends/currentHomeCapabilities';
import axios from 'axios';
import { definePlugin } from '@happier-dev/plugin-sdk';
import { defineProtocolObject, defineProtocolString } from '@happier-dev/plugin-sdk/protocol';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import type { WorkflowValueReference } from '@happier-dev/protocol/workflows';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { MENTION_KIND_V1, buildMentionRefForKindV1 } from '@happier-dev/protocol/runtime/input/mentionRefV1';
import { formatInlineReferenceTokenV1 } from '@happier-dev/protocol/runtime/input/inlineReferenceTokenV1';
import { formatWidgetInstanceRefKeyV1 } from '@happier-dev/protocol/widgets';
import { ArtifactAccessGrantsListResponseV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { buildWidgetSurfaceArtifactHeaderV1, buildWidgetSurfaceArtifactIdV1, WidgetAreaLayoutV1Schema } from '@happier-dev/protocol/widgets/widgetSurfaceArtifactV1';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { registerSessionClientRuntimeHandlers } from '@/api/session/client/executionRuns/registerSessionClientRuntimeHandlers';
import type { ExecutionRunAdmittedPendingInputV1 } from '@/api/session/client/transport/sessionClientInteractionApi';
import { hostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScopeStore';
import type { StructuredInputCatalogReaders } from '@/agent/runtime/turns/resolveStructuredInputProviderContext';
import type { NativeAgentSessionInteractionHostBinding } from '@/agent/runtime/registry/engineRegistryTypes';
import { SessionRuntimeConfiguration } from '@/configuration/sessionRuntimeConfiguration';
import { admitRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { retainScopedRunSignIns } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { WorkflowRunSignInsV1Schema } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';
import { createDetachedRunModelWithdrawalReader } from '@/daemon/providers/lentTeamModel';
import { createDetachedRunTeamCredentialProviderBindingPreparer, openDaemonSessionTeamCredentialProviderBinding } from '@/daemon/providers/sessionTeamCredentialProviderBindingComposition';
import { createPluginReloadController } from '@/plugins/runtime/reload/controller';
import { createManagedRunLaunchFixture } from '@/providers/lifecycle/managedRunLaunch.testkit';
import type { ExecutionRunTeamCredentialProviderBindingPreparer } from './runtime/providerLaunch';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { createProjectSessionRuntimeFixture, type ProjectSessionRuntimeFixture } from '@/daemon/testkit/projectSessionRuntimeFixture';
import { createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { reloadConfiguration } from '@/configuration';
import { listExecutionRunMarkers, readRetainedExecutionRunRecord } from '@/daemon/executionRunRegistry';
import { ExecutionRunFollowFrontierResponseSchema, ExecutionRunGetResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { deriveSessionFollowOriginalOccurrenceKeyV1, resolveExecutionRunFollowOccurrenceV1, SessionFollowInputV1Schema } from '@happier-dev/protocol/sessions/follow/sessionFollowInputV1';

import type { AgentMessage } from '@/agent/core/AgentMessage';
import type {
  AgentExecutionRunConversationEventV1,
  AgentExecutionRunConversationRuntimeV1,
  AgentExecutionRunRuntimeContextV1,
  AgentRuntime,
} from '@happier-dev/plugin-sdk/agents/runtime';
import type { ExecutionRunHostRuntime } from '@/agent/runtime/bridges/executionRun/executionRunHostRuntime';
import {
  createTestExecutionRunHostRuntime,
  type TestExecutionRunHostRuntime,
} from '@/agent/runtime/bridges/executionRun/testkit';
import {
  createNativeAgentExecutionRunContextLeaseFactory,
  createNativeAgentExecutionRunHostRuntime,
} from './nativeAgentExecutionRun';
import { observeWorkflowDetachedExecutionRunInput } from '@/daemon/workflows/stepExecution';
import { createWorkflowInteractionCapacityError } from '@/agent/permissions/interactionPersistenceError';
import { buildRunScopedExecutionPermissionRequestId } from '@/agent/executionRuns/policy/runScopedExecutionPermissionHandler';
import { AgentStateRequestStore } from '@/agent/permissions/agentStateRequestStore';
import type { AgentState } from '@/api/types';
import { ActionsSettingsV1Schema, createActionExecutor, StrictJsonValueSchema, waitForExecutionRunTerminal } from '@happier-dev/protocol';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { freezeActionCompletionContractV1 } from '@happier-dev/protocol/actions/actionCompletion';
import { zodSchemaToJsonSchemaObject } from '@happier-dev/protocol/actions/actionInputJsonSchema';
import { normalizePluginJsonSchema } from '@happier-dev/protocol/plugins/actions/protocol-composable-schema';
import { materializeWorkflowAcceptedSnapshotV1, type WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows';
import { createWorkflowCoordinator, type WorkflowStepExecutor } from '@/daemon/workflows/coordinator';
import { evaluateWorkflowCondition } from '@/daemon/workflows/input';
import { registerSessionTranscriptSecret, TRANSCRIPT_SECRET_REDACTED } from '@/api/session/client/transport/transcriptSecretRedaction';
import { createConnectedAccountCredentialRedaction } from '@happier-dev/cli-common/connectedAccounts';
import type { ExecutionRunHostRuntimeEvent } from './executionRunHostRuntime';
import { createInMemoryWorkflowCoordinatorStore } from '@/daemon/workflows/workflowCoordinator.testkit';
import { buildBackendTargetKeyV2, convertBackendTargetRefV2ToV1, readBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { ExecutionRunStartRequestSchema } from '@happier-dev/protocol/execution/runs/startRequest';
import { ExecutionRunPermissionRespondInputSchema } from '@happier-dev/protocol/actions/specs/executionRuns';
import type { ExecutionRunPermissionRequestStore, ExecutionRunPermissionRequestStoreProvider } from './executionRunPermissionResponseTarget';
import { buildExecutionRunPermissionRequestEnvelope } from '@/agent/executionRuns/policy/executionRunPermissionInteractionPolicy';
import { createExecutionRunPermissionHandler } from '@/agent/executionRuns/policy/executionRunPermissionDecision';
import { createMcpServerActionExecuteV1 } from '@happier-dev/protocol/mcp/servers/serverActionsV1';
import { applyMcpServerCatalogMutationV1, loadMcpServerCatalogV1 } from '@happier-dev/protocol/mcp/servers/serverCatalogV1';
import { McpServerCatalogRowReadResponseV1Schema, type McpServerCatalogV1 } from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import { TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1 } from '@happier-dev/protocol/teams/credentials/resourceV1';

const runtimeFactoryMock = vi.hoisted(() => ({
  createExecutionRunBridgeRuntime: vi.fn(),
}));

vi.mock('./createExecutionRunBridgeRuntime', () => ({
  createExecutionRunBridgeRuntime: runtimeFactoryMock.createExecutionRunBridgeRuntime,
}));

import { ExecutionRunHostBridge } from './ExecutionRunHostBridge';
import { createTestExecutionRunHostRuntime as createProviderHarness } from './testkit/runtime';

const TEST_BACKEND_ID = `${'task'}.${'backend'}` as never;
let directory: string;
afterEach(() => {
  vi.unstubAllEnvs();
  reloadConfiguration();
  rmSync(directory, { recursive: true, force: true });
});

describe('ExecutionRunHostBridge detached task scope', () => {
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'happier-detached-scope-'));
    vi.stubEnv('HAPPIER_HOME_DIR', directory);
    reloadConfiguration();
    runtimeFactoryMock.createExecutionRunBridgeRuntime.mockReset();
  });

  it.each([
    // The daemon answers a protected Session's own Widgets; its Workflow mentions keep the author's label.
    { session: 'protected', requester: 'guest', widget: 'guest', workflow: null },
    { session: 'protected', requester: 'contributor', widget: 'contributor', workflow: 'contributor' },
    { session: 'protected', requester: undefined, widget: null, workflow: null },
    { session: 'ordinary', requester: 'installed', widget: 'installed', workflow: 'installed' },
    { session: 'ordinary', requester: 'contributor', widget: 'contributor', workflow: 'contributor' },
  ] as const)('resolves $session Session Run mentions only as the person who requested it ($requester)', async ({ session: sessionKind, requester, widget, workflow }) => {
    const sessionPerson = sessionKind === 'protected' ? 'guest' : 'installed';
    const homeServerIdentityId = 'srv_widget_run';
    const serverId = 'widget-run-profile';
    const serverUrl = 'https://widget-run.test';
    const sessionId = 'guest-session';
    const credentialsFor = (accountId: string) => ({
      token: `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.fixture`, encryption: null } as const);
    const people = [sessionPerson, 'contributor'];
    const layouts = people.map(accountId => WidgetAreaLayoutV1Schema.parse({
      v: 1, surface: { serverId: homeServerIdentityId, accountId, owner: { kind: 'corePage', pageId: 'shared-catalog', area: 'start', layoutId: 'first' } },
      items: [{ kind: 'widget', instance: { v: 1, id: 'selection', definition: { kind: 'builtin', id: 'session_summary' },
        displayName: `${accountId} current widget`, bindings: { private: { kind: 'value', value: 'PRIVATE WIDGET BODY' } } } }],
    }));
    const artifactReaders: unknown[] = [];
    const tokenOf = (accountId: string): string => accountId === 'installed' ? home.storedTerminalSignIn!.token : credentialsFor(accountId).token;
    const home: ProjectSessionRuntimeFixture = await createProjectSessionRuntimeFixture({
      accountId: 'installed', serverId, homeServerIdentityId, serverUrl, storeTerminalSignIn: true,
      additionalAccountCredentials: people.filter(person => person !== 'installed').map(credentialsFor),
      async readAdditionalHttpResponse(url, config) {
        const shared = layouts.find(entry => new URL(url).pathname === `/v1/artifacts/${buildWidgetSurfaceArtifactIdV1(entry.surface)}/access/grants`)?.surface;
        if (shared) {
          artifactReaders.push(config?.headers?.Authorization);
          if (config?.headers?.Authorization !== `Bearer ${tokenOf(shared.accountId)}`) return { status: 404, data: { error: 'artifact_not_found' } };
          return { status: 200, data: ArtifactAccessGrantsListResponseV1Schema.parse({ artifactId: buildWidgetSurfaceArtifactIdV1(shared),
            ownerAccountId: shared.accountId, access: 'owner', writtenByOthers: false, grants: [] }) };
        }
        const workflowOwner = people.find(person => new URL(url).pathname === `/v1/artifacts/workflow-${person}`);
        if (workflowOwner) {
          artifactReaders.push(config?.headers?.Authorization);
          if (config?.headers?.Authorization !== `Bearer ${tokenOf(workflowOwner)}`) return { status: 404, data: { error: 'artifact_not_found' } };
          return { status: 200, data: { id: `workflow-${workflowOwner}`, ownerAccountId: workflowOwner, access: 'owner',
            encryptionMode: 'plain', publicAudience: 'none', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            header: encodePlainArtifactStoredContent({ kind: 'workflow-definition.v1', definitionId: `workflow-${workflowOwner}`,
              revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: `${workflowOwner} current workflow` } }),
            body: encodePlainArtifactStoredContent({ body: JSON.stringify({ kind: 'workflow-definition.v1', definition: {
              version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'wait', id: 'check',
                document: { text: 'PRIVATE WORKFLOW BODY', references: [], attachments: [] } }] } }) }),
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } };
        }
        const layout = layouts.find(entry => new URL(url).pathname === `/v1/artifacts/${buildWidgetSurfaceArtifactIdV1(entry.surface)}`);
        if (!layout) return undefined;
        artifactReaders.push(config?.headers?.Authorization);
        const accountId = layout.surface.accountId;
        if (config?.headers?.Authorization !== `Bearer ${tokenOf(accountId)}`) return { status: 404, data: { error: 'artifact_not_found' } };
        return { status: 200, data: { id: buildWidgetSurfaceArtifactIdV1(layout.surface), ownerAccountId: accountId, access: 'owner',
          encryptionMode: 'plain', publicAudience: 'none', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
          header: encodePlainArtifactStoredContent(buildWidgetSurfaceArtifactHeaderV1(layout)),
          body: encodePlainArtifactStoredContent({ body: JSON.stringify(layout) }),
          headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } };
      },
    });
    const { installationId } = home.installation;
    const readHome = vi.mocked(globalThis.fetch).getMockImplementation()!;
    vi.mocked(globalThis.fetch).mockImplementation(async (request, init) => {
      const { pathname } = new URL(request instanceof Request ? request.url : String(request));
      return pathname.startsWith('/v1/features') ? Response.json(FeaturesResponseSchema.parse({
        features: { automations: { enabled: true }, workflows: { enabled: true } },
        capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: homeServerIdentityId } },
      })) : await readHome(request, init);
    });
    // The person's own signed admission, as the Machine keeps it for a Run it admitted.
    const admitted = requester && requester !== 'installed' ? await admitRequesterAccountActionContext({
      authorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'admitted-widget-run', binding: {
        accountId: requester, custodianAccountId: 'installed', authentication: { kind: 'account', tokenEpoch: 0 },
        accountEncryptionMode: 'plain', serverIdentityId: homeServerIdentityId, machineId: 'machine', installationId,
        actionId: 'execution.run.start', admittedMachineRole: 'use', requestId: 'run-widget',
        requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: 'machine' },
      } }),
      credentials: credentialsFor(requester), serverId, serverIdentityId: homeServerIdentityId, serverHttpBaseUrl: serverUrl,
      isCurrent: async () => true,
    }) : undefined;
    if (requester && requester !== 'installed' && !admitted?.accountSettingsContext) throw new Error('Missing admitted Run requester');
    const mentions = [...layouts.map(({ surface }) => {
      const ref = buildMentionRefForKindV1(MENTION_KIND_V1.widget, formatWidgetInstanceRefKeyV1({ surface, instanceId: 'selection' }));
      return { kind: MENTION_KIND_V1.widget, ref, label: 'Composer label', token: formatInlineReferenceTokenV1({ label: 'Composer label', ref }) };
    }), ...people.map(person => {
      const ref = buildMentionRefForKindV1(MENTION_KIND_V1.workflow, `workflow-${person}`);
      return { kind: MENTION_KIND_V1.workflow, ref, label: 'Composer label', token: formatInlineReferenceTokenV1({ label: 'Composer label', ref }) };
    })];
    const text = mentions.map(({ token }) => token).join(' ');

    // An ordinary Session looks mentions up with its own Account, through this same executor.
    const sessionCredentials = home.storedTerminalSignIn!;
    const sessionActions = createCliActionExecutorFromCredentials({ credentials: sessionCredentials, serverId, serverApiUrl: serverUrl,
      readCredentials: async () => sessionCredentials });
    const readReferenceAction: StructuredInputCatalogReaders['readReferenceAction'] = async (actionId, input, signal) => {
      if (sessionKind === 'protected') return actionId === 'workflow.definition.get' ? undefined : null;
      const result = await sessionActions.execute(actionId, input, { surface: 'cli', authority: 'account_automation', actionCaller: { kind: 'host' }, signal });
      return result.ok ? result.result : null;
    };
    // The daemon's read for the Session's own requester is the process boundary; whose Widgets a Run reads is decided
    // by the real registrar, inside the guest's protected launch.
    const readWidgetMentions = vi.fn(async () => [{ ref: mentions[0]!.ref, label: 'guest current widget', available: true },
      { ref: mentions[1]!.ref, available: false, unavailableCode: 'account_target_mismatch' }]);
    const permissionHandler = { handleToolCall: async () => ({ decision: 'approved' as const }) };
    let realHost: NativeAgentSessionInteractionHostBinding | undefined;
    const metadata = createTestMetadata({ path: directory, machineId: 'machine' });
    const session = createMutableApiSessionClientFixture({ sessionId, metadata, overrides: {
      setExecutionRunWorkerUpdateSource: source => {
        realHost = Reflect.get(source, 'sessionInteractionHost') as NativeAgentSessionInteractionHostBinding;
      },
    } });
    const unexpectedWrite = async () => { throw new Error('Unexpected transcript write'); };
    const environment = { ...process.env };
    const registration = hostedSessionScope.run({
      environment, runtimeConfiguration: new SessionRuntimeConfiguration(environment), startupStop: new AbortController(), termination: undefined, sessionId,
      ...(sessionKind === 'protected' ? { protectedRequesterLaunch: { projection: { accountId: 'guest', serverId, homeServerIdentityId, sessionId, versionFloor: 0 } } } : {}),
    }, () => registerSessionClientRuntimeHandlers({
      rpcHandlerManager: new RpcHandlerManager({ scopePrefix: sessionId, encryptionMode: 'plain', logger: () => {} }),
      token: tokenOf(sessionPerson), serverId, serverUrl, session, sessionId, metadataPath: directory, metadata,
      getSessionMetadata: () => metadata,
      sessionRuntimeControls: { readReferenceAction, ...(sessionKind === 'protected' ? { readWidgetMentions } : {}), readPermissionHandler: () => permissionHandler as never },
      readOwnerAccountCredentials: async () => null,
      enqueueSessionUserMessage: unexpectedWrite, enqueueUserTextMessageCommitted: unexpectedWrite,
      enqueueAgentMessageCommitted: unexpectedWrite, enqueueVoiceAgentTranscriptTurnCommitted: unexpectedWrite,
      sendAgentMessageEphemeral: () => { throw new Error('Unexpected ephemeral write'); },
      getTranscriptQueryContext: () => ({ encryptionMode: 'plain' }),
      persistVoiceAgentRunMetadataFromPublicRun: () => {}, socketEmitExecutionRunUpdated: () => {},
    }));

    const sent = Promise.withResolvers<string>();
    runtimeFactoryMock.createExecutionRunBridgeRuntime.mockImplementation(() => ({
      ...createProviderHarness({ sendPrompt: (_runtimeId, prompt) => { sent.resolve(prompt); } }).runtime,
      interaction: { kind: 'retained_agent_session.v1', capabilities: { open: ['create', 'resume'], delivery: ['newTurn'], cancel: true } },
    }));
    const pendingInput = { role: 'user', content: { type: 'text', text }, localId: 'widget-pending',
      ...(requester ? { authorAccountId: requester } : {}), inputAdmissionReceipt: null, pendingProviderAction: 'send',
      meta: { happierStructuredInputV1: { v: 1, mentions } } } as ExecutionRunAdmittedPendingInputV1;
    let pending = true;
    if (!realHost) throw new Error('Missing Session interaction host');
    // The registrar's own mention reads; parent model selection and voice follow aren't part of this Run.
    const { readAppliedChildSelection: _selection, prepareAccountVoiceFollowContext: _voice, ...mentionHost } = realHost;
    const manager = new ExecutionRunHostBridge({ parentProvider: 'claude', cwd: directory, machineId: 'machine',
      runtimeAccountId: 'installed', sendAcp: async () => {}, resolveAccountSettingsSnapshot: async () => null,
      sessionInteractionHost: { ...mentionHost, machineId: 'machine', permissionHandler,
        session: { sessionId, getMetadataSnapshot: () => null,
          enqueueAgentMessageCommitted: async () => ({ persisted: true, delivered: true }),
          updateMetadata: vi.fn(), updateAgentState: vi.fn(),
          bindExecutionRunPendingInput: binding => ({
            getMetadataSnapshot: () => ({}), waitForMetadataUpdate: () => new Promise<boolean>(() => undefined),
            shouldAttemptPendingMaterialization: () => pending,
            reconcilePendingProviderInputCustodyBeforeMaterialization: async () => true,
            async materializeNextPendingMessageSafely() {
              if (!pending) return { type: 'no_pending' };
              pending = false;
              binding.consume(pendingInput);
              return { type: 'materialized', localId: 'widget-pending', seq: null, content: null };
            },
            observeProviderInputSettlement: async () => true,
            readHomeConnection: () => 1,
            waitForHomeConnection: async () => {},
            runPendingInputWithAdmission: async (signal, operation) => signal.aborted ? undefined : await operation(),
            releaseUndeliveredInput: () => {},
            returnInputForPreparation: async () => true,
            readDurableProviderInputAcceptanceV1: async () => 'unknown', dispose() {},
          }),
        },
      },
    });
    try {
      const started = await manager.start({ sessionId, cwd: directory, intent: 'delegate', modelSelection: null,
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, instructions: text,
        initialInput: { kind: 'deferred_session_pending' }, permissionMode: 'read_only',
        runClass: 'long_lived', retentionPolicy: 'resumable', ioMode: 'streaming',
        ...(admitted ? { requesterExecutionAuthorization: admitted.authorization } : {}),
        ...(requester ? {
          requesterWorkAttributionV1: { serverId, accountId: requester, machineId: 'machine', installationId } } : {}),
      });
      const prompt = await Promise.race([sent.promise, manager.waitForTerminal(started.runId).then(run => {
        throw new Error(`Run ended before provider input: ${JSON.stringify(run)}`);
      })]);
      // Control: every Run's input reaches its Agent with both mentions.
      expect(prompt.split('Composer label').length).toBeGreaterThan(2);
      expect(people.map(person => prompt.includes(`@Widget "${person} current widget"`)))
        .toEqual(people.map(person => person === widget));
      expect(people.map(person => prompt.includes(`@Workflow "${person} current workflow"`)))
        .toEqual(people.map(person => person === workflow));
      expect(prompt).not.toContain('PRIVATE WIDGET BODY');
      expect(prompt).not.toContain('PRIVATE WORKFLOW BODY');
      expect(readWidgetMentions.mock.calls.length > 0).toBe(requester === 'guest');
      expect([...new Set(artifactReaders)]).toEqual(workflow ? [`Bearer ${tokenOf(workflow)}`] : []);
    } finally {
      await manager.dispose();
      await registration.disposeExecutionRuns();
      await registration.dispose();
      await admitted?.dispose();
    }
  });

  it.each(['warm', 'reopened', 'owner-issue', 'foreign-issue'] as const)('dispatches admitted Workflow attachments (%s)', async lifecycle => {
    const { createWorkflowDetachedExecutionRunStepExecutor } = await import('@/daemon/workflows/executionRunStepExecutor');
    const { createWorkflowProducerBinding } = await import('@/daemon/workflows/workflowScopeBinding');
    const { createExecutionRunRpcActionDeps } = await import('@/rpc/handlers/executionRuns/dispatchExecutionRunRpcAction');
    const sent: Parameters<AgentExecutionRunConversationRuntimeV1['send']>[0][] = [];
    const opens: Parameters<NonNullable<Parameters<typeof createNativeAgentExecutionRunHostRuntime>[0]['openRun']>>[0][] = [];
    let publish: ((event: AgentExecutionRunConversationEventV1) => void) | undefined;
    const factory: { openRun: NonNullable<Parameters<typeof createNativeAgentExecutionRunHostRuntime>[0]['openRun']> } = {
      async openRun(request) {
        opens.push(request);
        return {
          watch(listener) {
            publish = listener;
            listener({ kind: 'provider-session-id', providerSessionId: 'workflow-native-session' });
            return { dispose() { publish = undefined; } };
          },
          async send(input) {
            sent.push(input);
            const { turnId } = input.delivery;
            publish?.({ kind: 'input-accepted', inputIds: input.inputIds, delivery: input.delivery });
            publish?.({ kind: 'turn-start', turnId, startedBy: 'host' });
            publish?.({ kind: 'message-delta', turnId, channel: 'assistant', text: JSON.stringify({ turn: sent.length }) });
            publish?.({ kind: 'turn-complete', turnId });
            return { status: 'admitted' };
          },
          async dispose() {},
        };
      },
    };
    const issue = lifecycle === 'owner-issue' || lifecycle === 'foreign-issue';
    const owner = 'workflow-owner';
    const providerIssueRead = vi.fn(async (request: import('@happier-dev/protocol').ComposerAttachmentResolveRequestV2) => ({
      attachments: request.attachments.map(({ instanceId }) => ({
        instanceId, status: 'ready' as const, context: 'Ticket visible to the installed Account.',
      })),
    }));
    const plugin = definePlugin({
      id: 'acme.review', version: '1.0.0',
      ...(issue ? { entrypoints: { daemon: './daemon.mjs' } } : {}),
      composer: { attachments: { comment: {
        title: 'Review', icon: 'chat', cardinality: 'many',
        ...(issue ? { runtime: { resolveForDispatchV2: providerIssueRead } } : {}),
        value: defineProtocolObject({ comment: defineProtocolString() }, { policy: 'closed' }),
      } } },
    });
    const admitted = await createAuthoredAdmittedPluginRuntimeFixture({
      plugins: [{ manifest: plugin.manifest, files: issue ? { 'daemon.mjs': 'export function activate() {}' } : {},
        ...(issue ? { instantiateCommittedModule: () => ({ activate: plugin.activate }) } : {}) }], coldStart: true,
    });
    const lease = { pluginId: 'happier.agent.claude', pluginVersion: '1.0.0', agentId: 'happier.agent.claude/claude',
      localAgentId: 'claude', occurrenceId: 'workflow-per-input', isCurrent: () => true };
    const createNativeRuntime = (options: Parameters<typeof createNativeAgentExecutionRunHostRuntime>[0]['options']) => {
      const createExecutionRunContext = createNativeAgentExecutionRunContextLeaseFactory({
        lease, runId: options.runId!, controllerOccurrenceId: options.controllerOccurrenceId!,
        callId: options.callId!, sidechainId: options.sidechainId!,
        runtimeRegistry: admitted.registry, directory, machineId: 'machine-1', accountSettings: null,
        permissionMode: options.permissionMode, start: options.start ?? {},
      });
      return createNativeAgentExecutionRunHostRuntime({
        runtime: { sessions: { open() { throw new Error('Expected the retained conversation adapter'); } } },
        options, openRun: factory.openRun, supportsResume: true, lease, createExecutionRunContext,
        resolveStructuredInputForDispatch: createExecutionRunContext.resolveStructuredInputForDispatch,
      });
    };
    // The existing fixture substitutes the loaded plugin/provider boundary.
    // Both Action dispatch and the detached Run receiver use their real owners.
    runtimeFactoryMock.createExecutionRunBridgeRuntime.mockImplementation(createNativeRuntime);
    const manager = new ExecutionRunHostBridge({ parentProvider: 'claude', cwd: directory, sendAcp: async () => {},
      ...(issue ? { runtimeAccountId: owner } : {}) });
    const actionExecutor = createActionExecutor(createExecutionRunRpcActionDeps({
      manager, context: { sessionId: null, cwd: directory }, isExecutionRunsEnabled: () => true,
      policy: { boundedTimeoutMs: null, reviewBoundedTimeoutMs: null, maxTurns: null, allowIoModes: new Set(['streaming', 'request_response']) },
    }));
    type Step = Parameters<WorkflowStepExecutor>[0];
    type Detached = Extract<Parameters<Step['onInputAccepted']>[0], { kind: 'detached_run' }>;
    const conversation: { basis?: Detached } = {};
    const workspace = { machineId: 'machine-1', directory, checkoutRootPath: directory };
    const requester = { accountId: lifecycle === 'foreign-issue' ? 'other-requester' : owner, serverId: 'test-home', machineId: workspace.machineId, installationId: 'installation-1' };
    const execution: Step['execution'] = {
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
      permissionMode: 'read-only', conversation: { kind: 'shared_run' },
    };
    const execute = createWorkflowDetachedExecutionRunStepExecutor({
      actionExecutor, workDepth: 0,
      buildActionContext: () => ({
        surface: 'agent', authority: 'account_automation', callerPermissionMode: 'read_only',
        requesterWorkAttributionV1: requester,
        causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'read_only' },
        actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: {
          'execution.run.start': ['agent'], 'execution.run.send': ['agent'],
        } }),
      }),
      resolveSharedRunConversation: async () => {
        const basis = conversation.basis;
        if (!basis) return null;
        return { ...workspace, runId: basis.runId, runtimeSelection: basis.runtimeSelection,
          providerResumeIdentity: basis.providerResumeIdentity };
      },
      resolveProducerConversation: async () => null,
    });
    const attachment = (id: string) => ({
      v: 1 as const, instanceId: id, attachment: { pluginId: 'acme.review', localId: 'comment' },
      key: id, value: { comment: id }, presentation: { label: 'Review', typeLabel: 'Comment' },
    });
    const first = attachment('first');
    const third = attachment('third');
    const runId = 'workflow-per-input';
    const producerBinding = createWorkflowProducerBinding({
      runId, store: createInMemoryWorkflowCoordinatorStore(), frame: { blocks: [], scope: [] },
    });
    const runStep = (id: string, text: string, attachments: ReturnType<typeof attachment>[]) => execute({
      runId, execution, workspace, producerBinding, executionTarget: { kind: 'detached_run' },
      authorization: { admittedPermissionCeiling: 'read-only', principal: { kind: 'host' } },
      step: { kind: 'step', id, document: { text, references: [], attachments }, input: [], result: { kind: 'json', schema: { type: 'object' } } },
      invocation: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId: id, scope: [] }, blockKind: 'step',
        attempt: '0', logicalInvocationRecordId: id },
      input: { text, references: [], attachments, values: [] },
      beforeInputAdmission: async () => {},
      onInputAccepted: async admission => {
        if (admission.kind === 'detached_run') conversation.basis = admission;
      },
      onExecutionObservation: async observation => {
        if (observation.execution.kind === 'detached_run' && observation.execution.providerResumeIdentity) {
          conversation.basis = observation.execution;
        }
      },
    });
    try {
      expect(admitted.registry.composerAttachments?.isDeclared(first.attachment)).toBe(true);
      if (lifecycle === 'foreign-issue') {
        const refused = await runStep('first', 'Start with the first attachment', [first]);
        expect(refused).toMatchObject({ kind: 'failed', code: 'plugin_action_caller_unavailable' });
        expect(providerIssueRead).not.toHaveBeenCalled();
        expect(sent).toEqual([]);
        return;
      }
      await expect(runStep('first', 'Start with the first attachment', [first])).resolves.toEqual({ kind: 'completed', result: { turn: 1 }, resultEncoding: 'typed' });
      if (lifecycle === 'owner-issue') {
        expect(providerIssueRead).toHaveBeenCalledOnce();
        expect(sent[0]?.input.text).toContain('Ticket visible to the installed Account.');
        return;
      }
      await expect(runStep('second', 'Text only', [])).resolves.toEqual({ kind: 'completed', result: { turn: 2 }, resultEncoding: 'typed' });
      if (lifecycle === 'reopened') {
        const retainedRunId = conversation.basis!.runId;
        publish?.({ kind: 'runtime-ended', cause: 'processExited', retryable: true, diagnostic: { code: 'native_process_exited', severity: 'error' } });
        await vi.waitFor(() => expect(manager.stop(retainedRunId)).resolves.toMatchObject({ ok: true }));
        // The Run is gone while the Workflow's admitted provider witness
        // survives. Send must get a real not-found before the Workflow resumes it.
        await expect(manager.deleteForRequest(retainedRunId, requester, undefined)).resolves.toEqual({ success: true });
      }
      await expect(runStep('third', 'Use the third attachment', [third])).resolves.toEqual({ kind: 'completed', result: { turn: 3 }, resultEncoding: 'typed' });
      expect(sent.map(({ input }) => input.structuredInput)).toEqual([
        { v: 1, resolvedComposerAttachments: [first] }, undefined, { v: 1, resolvedComposerAttachments: [third] },
      ]);
      expect(new Set(sent.flatMap(input => input.inputIds)).size).toBe(3);
      expect(opens.map(request => request.kind)).toEqual(lifecycle === 'warm' ? ['create'] : ['create', 'resume']);
    } finally {
      try { await manager.dispose(); }
      finally { await admitted.dispose(); }
    }
  });

  it.each([
    { delivery: 'steer_if_supported', withUpdateAttachment: true },
    { delivery: 'interrupt', withUpdateAttachment: true },
    { delivery: 'interrupt', withUpdateAttachment: false },
  ] as const)('delivers attachments on a busy bounded Run ($delivery, update attachments=$withUpdateAttachment)', async ({ delivery, withUpdateAttachment }) => {
    const attachment = (id: string) => ({
      v: 1 as const, instanceId: id, attachment: { pluginId: 'acme.review', localId: 'comment' },
      key: id, value: { comment: id }, presentation: { label: 'Review', typeLabel: 'Comment' },
    });
    const opening = { v: 1 as const, composerAttachments: [attachment('opening')] };
    const update = { v: 1 as const, composerAttachments: [attachment('update')] };
    type Input = Parameters<ExecutionRunHostRuntime['deliverInput']>[1];
    const delivered: Input[] = [];
    const steered: Input[] = [];
    const opened = Promise.withResolvers<void>();
    const firstTerminal = Promise.withResolvers<void>();
    const provider = createProviderHarness({
      async deliverInput(_runtimeId, input) {
        delivered.push(input);
        if (delivered.length === 1) opened.resolve();
        else provider.emit({ type: 'model-output', fullText: 'Finished the updated task.' });
        return { status: 'admitted' };
      },
      async steerInput(_runtimeId, input) {
        steered.push(input);
        return { status: 'admitted' };
      },
      cancel() { firstTerminal.resolve(); },
      async waitForTurnCompletion() {
        if (delivered.length === 1) await firstTerminal.promise;
      },
    });
    runtimeFactoryMock.createExecutionRunBridgeRuntime.mockReturnValue(provider.runtime);
    const manager = new ExecutionRunHostBridge({ parentProvider: TEST_BACKEND_ID, cwd: directory, sendAcp: async () => {} });
    try {
      const started = await manager.start({ sessionId: null, intent: 'agent', modelSelection: null,
        backendTarget: { kind: 'builtInAgent', agentId: TEST_BACKEND_ID }, instructions: 'Open the bounded task.',
        permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
        structuredInput: opening });
      await opened.promise;
      expect(await manager.send(started.runId, {
        message: 'Continue the task with this update.', delivery,
        ...(withUpdateAttachment ? { structuredInput: update } : {}),
      })).toMatchObject({ ok: true });
      if (delivery === 'steer_if_supported') {
        expect(delivered.map(input => input.structuredInput)).toEqual([opening]);
        expect(steered).toMatchObject([{ text: 'Continue the task with this update.', structuredInput: update }]);
        provider.emit({ type: 'model-output', fullText: 'Finished the steered task.' });
        firstTerminal.resolve();
      } else {
        await manager.waitForTerminal(started.runId);
        expect(steered).toEqual([]);
        expect(delivered.map(input => input.structuredInput)).toEqual([opening, withUpdateAttachment ? update : opening]);
        expect(delivered[1]?.text).toContain('Open the bounded task.');
        expect(delivered[1]?.text).toContain('Continue the task with this update.');
      }
      await manager.waitForTerminal(started.runId);
      expect(manager.get(started.runId)?.status).toBe('succeeded');
    } finally {
      firstTerminal.resolve();
      await manager.dispose();
    }
  });

  it('returns the native result when a bounded interrupt is aborted after leaving the queue', async () => {
    const delivered: string[] = [];
    const opened = Promise.withResolvers<void>();
    const cancelRequested = Promise.withResolvers<void>();
    const firstTerminal = Promise.withResolvers<void>();
    const provider = createProviderHarness({
      async deliverInput(_runtimeId, input) {
        delivered.push(input.text);
        if (delivered.length === 1) opened.resolve();
        else provider.emit({ type: 'model-output', fullText: 'Finished the updated task.' });
        return { status: 'admitted' };
      },
      cancel() { cancelRequested.resolve(); },
      async waitForTurnCompletion() {
        if (delivered.length === 1) await firstTerminal.promise;
      },
    });
    runtimeFactoryMock.createExecutionRunBridgeRuntime.mockReturnValue(provider.runtime);
    const manager = new ExecutionRunHostBridge({ parentProvider: TEST_BACKEND_ID, cwd: directory, sendAcp: async () => {} });
    try {
      const { runId } = await manager.start({ sessionId: null, intent: 'agent', modelSelection: null,
        backendTarget: { kind: 'builtInAgent', agentId: TEST_BACKEND_ID }, instructions: 'Open the bounded task.',
        permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response' });
      await opened.promise;
      const active = new AbortController();
      const replacement = manager.send(runId, { message: 'Admit this replacement.', delivery: 'interrupt', signal: active.signal });
      await cancelRequested.promise;
      const queued = new AbortController();
      const second = manager.send(runId, { message: 'Discard this queued update.', delivery: 'interrupt', signal: queued.signal });
      queued.abort();
      await expect(second).resolves.toMatchObject({ ok: false, errorCode: 'cancelled' });
      active.abort();
      expect(delivered).toHaveLength(1);
      firstTerminal.resolve();
      const result = await replacement;
      await manager.waitForTerminal(runId);
      expect(delivered).toHaveLength(2);
      expect(delivered[1]).toContain('Admit this replacement.');
      expect(delivered[1]).not.toContain('Discard this queued update.');
      expect(result).toMatchObject({ ok: true });
    } finally {
      firstTerminal.resolve();
      await manager.dispose();
    }
  });

  it('keeps the most recent attachments on a second interrupt without attachments', async () => {
    const attachment = (id: string) => ({
      v: 1 as const, instanceId: id, attachment: { pluginId: 'acme.review', localId: 'comment' },
      key: id, value: { comment: id }, presentation: { label: 'Review', typeLabel: 'Comment' },
    });
    const opening = { v: 1 as const, composerAttachments: [attachment('opening')] };
    const update = { v: 1 as const, composerAttachments: [attachment('update')] };
    type Input = Parameters<ExecutionRunHostRuntime['deliverInput']>[1];
    const inputs: Input[] = [];
    const opened = Promise.withResolvers<void>();
    const firstTerminal = Promise.withResolvers<void>();
    const secondTerminal = Promise.withResolvers<void>();
    const terminals = [firstTerminal, secondTerminal];
    const provider = createProviderHarness({
      async deliverInput(_runtimeId, input) {
        inputs.push(input);
        if (inputs.length === 1) opened.resolve();
        if (inputs.length === 3) provider.emit({ type: 'model-output', fullText: 'Finished.' });
        return { status: 'admitted' };
      },
      cancel() { terminals[inputs.length - 1]?.resolve(); },
      async waitForTurnCompletion() { await terminals[inputs.length - 1]?.promise; },
    });
    runtimeFactoryMock.createExecutionRunBridgeRuntime.mockReturnValue(provider.runtime);
    const manager = new ExecutionRunHostBridge({ parentProvider: TEST_BACKEND_ID, cwd: directory, sendAcp: async () => {} });
    try {
      const { runId } = await manager.start({ sessionId: null, intent: 'agent', modelSelection: null,
        backendTarget: { kind: 'builtInAgent', agentId: TEST_BACKEND_ID }, instructions: 'Open the bounded task.',
        permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
        structuredInput: opening });
      await opened.promise;
      await expect(manager.send(runId, { message: 'First update.', delivery: 'interrupt', structuredInput: update })).resolves.toMatchObject({ ok: true });
      await expect(manager.send(runId, { message: 'Second update.', delivery: 'interrupt' })).resolves.toMatchObject({ ok: true });
      await manager.waitForTerminal(runId);
      expect(inputs[2]?.text).toContain('First update.');
      expect(inputs[2]?.text).toContain('Second update.');
      expect(inputs.map(({ structuredInput }) => structuredInput)).toEqual([opening, update, update]);
      expect(manager.get(runId)?.status).toBe('succeeded');
    } finally {
      firstTerminal.resolve();
      secondTerminal.resolve();
      await manager.dispose();
    }
  });

  it('admits a detached plan at the profile owner and retains its structured result without Session facts', async () => {
    const runtime = createTestExecutionRunHostRuntime({
      onSendPrompt: async () => runtime.emitMessage({ type: 'model-output',
        fullText: JSON.stringify({ summary: 'Plan ready', sections: [{ title: 'Steps', items: ['Verify the result'] }] }),
      } as AgentMessage),
      onWaitForTurnCompletion: async () => {},
    });
    runtimeFactoryMock.createExecutionRunBridgeRuntime.mockReturnValue(runtime);
    const manager = new ExecutionRunHostBridge({ parentProvider: TEST_BACKEND_ID, cwd: process.cwd(), sendAcp: async () => {} });
    try {
      const started = await manager.start({ sessionId: null, intent: 'plan', modelSelection: null,
        backendTarget: { kind: 'builtInAgent', agentId: TEST_BACKEND_ID }, instructions: 'Plan this work',
        permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response' });
      await manager.waitForTerminal(started.runId);
      expect(manager.get(started.runId)).toMatchObject({ sessionId: null, intent: 'plan', status: 'succeeded',
        structuredMeta: { kind: 'plan_output.v1', payload: { summary: 'Plan ready' } } });
      expect(await listExecutionRunMarkers()).toEqual(expect.arrayContaining([expect.objectContaining({
        runId: started.runId, happySessionId: null,
      })]));
    } finally { await manager.dispose(); }
  });

  it.each([true, false])('runs an originless Workflow plan through the real Action and profile (detached target wired=%s)', async (detached) => {
    const runtime = createTestExecutionRunHostRuntime({
      onSendPrompt: async () => runtime.emitMessage({ type: 'model-output',
        fullText: JSON.stringify({ summary: 'External workflow plan', sections: [{ title: 'Steps', items: ['Ship the plan'] }] }),
      } as AgentMessage),
      onWaitForTurnCompletion: async () => {},
    });
    runtimeFactoryMock.createExecutionRunBridgeRuntime.mockReturnValue(runtime);
    const manager = new ExecutionRunHostBridge({ parentProvider: TEST_BACKEND_ID, cwd: process.cwd(), sendAcp: async () => {} });
    const workspace = { machineId: 'machine', directory: process.cwd(), checkoutRootPath: process.cwd() };
    const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {}, blocks: [{
      kind: 'action', id: 'member', actionId: 'subagents.plan.start', input: {
        ...(detached ? { target: { kind: 'literal' as const, value: { kind: 'detached' } } } : {}),
        backendTargetKeys: { kind: 'literal', value: ['agent:happier.agent.codex/codex'] },
        instructions: { kind: 'literal', value: 'Plan this work' },
      },
    }] };
    const spec = getActionSpec('subagents.plan.start');
    const outputSchema = spec.completion?.terminalOutputSchema;
    if (!outputSchema || !spec.completion) throw new Error('Missing plan completion contract');
    const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition, context: {
      source: { kind: 'catalog', ref: 'plugin:acme.workflows/panel', version: '1.0.0' }, inputs: {}, machineId: workspace.machineId,
      executionTarget: { kind: 'detached_run' }, workspaceTarget: { project: workspace }, origin: { kind: 'direct' },
      authorization: { principal: { kind: 'host' } },
    }, admission: { kind: 'user' }, effects: {
      resolveTargetAvailability: async () => true, // installed-Agent inventory boundary
      readActionContract: async () => ({
        inputSchema: normalizePluginJsonSchema(zodSchemaToJsonSchemaObject(spec.inputSchema, { target: 'draft-7' })),
        outputSchema: normalizePluginJsonSchema(zodSchemaToJsonSchemaObject(outputSchema, { target: 'draft-7' })),
        completion: freezeActionCompletionContractV1(spec.completion!),
      }),
    } });
    if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));
    // This replaces only the machine transport/native runtime. Action admission,
    // profile capability, completion and Workflow result validation remain real.
    const executor = createActionExecutor({
      ...createUnavailableActionTransportDeps(),
      executionRunCheckProtocolV2: async () => ({ ok: true }),
      executionRunStart: async (sessionId, request) => {
        const parsed = ExecutionRunStartRequestSchema.parse(request);
        return manager.start({ ...parsed, sessionId: sessionId ?? null, modelSelection: null,
          backendTarget: convertBackendTargetRefV2ToV1(readBackendTargetRefV2(parsed.backendTarget)) });
      },
    });
    const store = createInMemoryWorkflowCoordinatorStore();
    const coordinator = createWorkflowCoordinator({ store, executeStep: async () => { throw new Error('Unexpected Agent leaf'); },
      allocateInvocationRecordId: () => `invocation-${store.list().length}`,
      resolveWorkspace: async () => ({ ok: true, workspace }),
      action: { executor, buildContext: async ({ runId, authorization }) => ({ surface: 'cli',
        authority: 'account_automation', actionCaller: { kind: 'workflowRun', runId, authorization },
        externalActionTarget: { kind: 'machine', machineId: workspace.machineId, project: workspace } }),
        observeRun: async ({ runId }) => {
          await manager.waitForTerminal(runId);
          const run = manager.get(runId);
          if (run?.status !== 'succeeded') throw new Error('Plan did not succeed');
          return { kind: 'completed', result: StrictJsonValueSchema.parse(run.latestToolResult) };
        },
      },
    });
    try {
      const outcome = await coordinator.run({ ...accepted.snapshot, runId: 'external-workflow' });
      if (detached) {
        expect(outcome).toMatchObject({ state: 'succeeded' });
        expect(store.list().find(row => row.blockId === 'member')).toMatchObject({ lifecycle: 'completed',
          result: { perEngineOutcome: [expect.objectContaining({ key: 'agent:happier.agent.codex/codex', outcome: 'completed' })] } });
        const markers = await listExecutionRunMarkers();
        expect(markers).toHaveLength(1);
        expect(markers[0]).toMatchObject({ happySessionId: null });
      } else {
        expect(outcome).toMatchObject({ state: 'interrupted', reason: 'session_not_selected' });
        expect(await listExecutionRunMarkers()).toEqual([]);
      }
    } finally { await manager.dispose(); }
  });

  it('observes persisted permission and question attention without settling the Run terminal waiter', async () => {
    let state: AgentState = {};
    const store = new AgentStateRequestStore({ logPrefix: '[test]', target: {
      scopeId: 'workflow-input', readState: () => state,
      updateState: async (update) => { state = update(state); },
    } });
    let getStore: ExecutionRunPermissionRequestStoreProvider | undefined;
    let occurrence = '';
    let finishTurn: (() => void) | undefined;
    runtimeFactoryMock.createExecutionRunBridgeRuntime.mockImplementation((options: { getPermissionRequestStore?: ExecutionRunPermissionRequestStoreProvider; controllerOccurrenceId: string }) => {
      getStore = options.getPermissionRequestStore;
      occurrence = options.controllerOccurrenceId;
      return createTestExecutionRunHostRuntime({ onSendPrompt: async () => {},
        onRespondToPermission: async () => ({ delivered: true }),
        onWaitForTurnCompletion: async () => await new Promise<void>((resolve) => { finishTurn = resolve; }) });
    });
    const manager = new ExecutionRunHostBridge({ parentProvider: TEST_BACKEND_ID, cwd: process.cwd(), sendAcp: async () => {},
      getPermissionRequestStore: () => store, resolveRunReportPolicy: async () => ({ preset: 'important' }) });
    const abort = new AbortController();
    try {
      const started = await manager.start({ sessionId: 'follow-source', intent: 'agent',
        modelSelection: null,
        backendTarget: { kind: 'builtInAgent', agentId: TEST_BACKEND_ID }, permissionMode: 'default',
        instructions: 'Await permission in this exact input', localInputId: 'permission-input',
        retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response' });
      await vi.waitFor(() => expect(getStore?.()).toBeTruthy());
      const observer = waitForExecutionRunTerminal({ runId: started.runId, timeoutMs: null, condition: 'needs_attention',
        signal: abort.signal, readRun: async ({ runId }) => ({ ok: true as const, data: { run: manager.getPublic(runId) } }),
        waitForTerminal: (id, signal) => manager.waitForTerminal(id, { signal }),
        waitForChange: (id, signal) => manager.waitForRunStateChange(id, signal),
      });
      void observer.catch(() => {});
      let terminalSettled = false;
      const terminal = manager.waitForTerminal(started.runId).then(() => { terminalSettled = true; });
      expect(occurrence).toBeTruthy();
      const responseTarget = buildExecutionRunPermissionRequestEnvelope({ sessionId: 'follow-source', runId: started.runId,
        callId: started.callId, sidechainId: started.sidechainId, backendId: TEST_BACKEND_ID, runtimeKind: 'native_agent_session',
        controllerOccurrenceId: occurrence, providerRequestId: 'permission-native', permissionMode: 'default',
        providerPayload: {}, toolName: 'bash', reason: 'bash' }).responseTarget;
      const requestId = buildRunScopedExecutionPermissionRequestId({ runId: started.runId,
        controllerOccurrenceId: occurrence, providerRequestId: 'permission-native' });
      const nativeChoices = { requirementId: 'native-occurrence', source: 'test-agent', choices: [{ id: 'remember', label: 'Remember',
        decision: 'approved' as const, scope: 'session' as const, response: { approved: true },
        followUp: { actionId: 'mcp.servers.tools.set', input: { serverId: 'docs', tools: { write: 'allow' } } } },
        { id: 'deny', label: 'Deny', decision: 'denied' as const, scope: 'once' as const, response: { approved: false } }] };
      await getStore?.()?.publishRequestAndWait?.({ requestId, toolName: 'bash', toolInput: {}, createdAt: 1, responseTarget, nativeChoices });
      expect(ExecutionRunGetResponseSchema.parse({ run: manager.getPublic(started.runId) }).run.attention?.requests)
        .toMatchObject([{ requestId, nativeChoices }]);
      await expect(observer).resolves.toMatchObject({ disposition: 'needs_attention', result: { run: {
        attention: { kind: 'permission_required', requestIds: [requestId] },
      } } });
      await vi.waitFor(async () => expect((await readRetainedExecutionRunRecord(started.runId))?.state)
        .toMatchObject({ attention: { kind: 'permission_required', requestIds: [requestId] } }));
      const retained = (await readRetainedExecutionRunRecord(started.runId))!;
      const frontier = ExecutionRunFollowFrontierResponseSchema.parse({ sessionId: 'follow-source', runId: started.runId,
        status: retained.state.status, terminalEventId: null, attention: retained.state.attention });
      const followOccurrence = resolveExecutionRunFollowOccurrenceV1(frontier);
      expect(SessionFollowInputV1Schema.parse({ v: 1, ...followOccurrence, delivery: 'wake' })).toMatchObject({
        original: { source: { kind: 'execution_run', sessionId: 'follow-source', runId: started.runId }, permissionRequests: [{ requestId, createdAt: 1 }] },
        event: { kind: 'needs_you', type: 'approval' },
      });
      expect(terminalSettled).toBe(false);
      const change = manager.waitForRunStateChange(started.runId);
      expect(await getStore?.()?.completeRequest?.({ requestId, status: 'denied', decision: 'denied', extraCompletedFields: {
        nativeChoice: { requirementId: 'native-occurrence', choiceId: 'deny' },
      } })).toBe(true);
      await change;
      expect(manager.getPublic(started.runId)?.attention).toBeUndefined();
      await vi.waitFor(async () => expect((await readRetainedExecutionRunRecord(started.runId))?.state.attention).toBeUndefined());
      expect(resolveExecutionRunFollowOccurrenceV1({ ...frontier, attention: undefined })).toBeNull();
      await getStore?.()?.publishRequestAndWait?.({ requestId, toolName: 'bash', toolInput: {}, createdAt: 2, responseTarget });
      await vi.waitFor(async () => expect((await readRetainedExecutionRunRecord(started.runId))?.state.attention?.requests)
        .toEqual([{ requestId, createdAt: 2 }]));
      const reopened = (await readRetainedExecutionRunRecord(started.runId))!;
      const reopenedOccurrence = resolveExecutionRunFollowOccurrenceV1({ ...frontier, attention: reopened.state.attention })!;
      expect(deriveSessionFollowOriginalOccurrenceKeyV1(reopenedOccurrence.original))
        .not.toBe(deriveSessionFollowOriginalOccurrenceKeyV1(followOccurrence!.original));
      await getStore?.()?.completeRequest?.({ requestId, status: 'denied' });

      const questionId = buildRunScopedExecutionPermissionRequestId({ runId: started.runId,
        controllerOccurrenceId: occurrence, providerRequestId: 'question-native' });
      const watchQuestionChanges = vi.fn((id: string, signal?: AbortSignal) => manager.waitForRunStateChange(id, signal));
      const waitForQuestion = waitForExecutionRunTerminal({ runId: started.runId, timeoutMs: 1000, condition: 'needs_attention',
        signal: abort.signal, readRun: async ({ runId }) => ({ ok: true as const, data: { run: manager.getPublic(runId) } }),
        waitForTerminal: (id, signal) => manager.waitForTerminal(id, { signal }),
        waitForChange: watchQuestionChanges,
      });
      void waitForQuestion.catch(() => {});
      await vi.waitFor(() => expect(watchQuestionChanges).toHaveBeenCalled());
      const attentionChange = manager.waitForRunStateChange(started.runId, AbortSignal.timeout(1000));
      void attentionChange.catch(() => {});
      // The native Session adapter owns its request and writes through the Session store.
      await store.publishRequestAndWait({ requestId: questionId, toolName: 'AskUserQuestion', kind: 'user_action',
        toolInput: { questions: [{ question: 'Which branch?', options: [{ label: 'dev' }] }] }, createdAt: 3 });
      await attentionChange;
      expect(ExecutionRunGetResponseSchema.parse({ run: manager.getPublic(started.runId) }).run.attention)
        .toMatchObject({ kind: 'user_action_required', requestIds: [questionId] });
      await expect(waitForQuestion).resolves.toMatchObject({ disposition: 'needs_attention', result: { run: {
        attention: { kind: 'user_action_required', requestIds: [questionId] },
      } } });
      await vi.waitFor(async () => expect((await readRetainedExecutionRunRecord(started.runId))?.state.attention)
        .toMatchObject({ kind: 'user_action_required', requestIds: [questionId], requests: [{ requestId: questionId, createdAt: 3 }] }));
      expect(terminalSettled).toBe(false);
      await manager.stop(started.runId);
      await terminal;
    } finally { abort.abort(); finishTurn?.(); await manager.dispose(); }
  });

  it('removes one aborted terminal observer without disturbing the run or its sibling observer', async () => {
    const runtime = createTestExecutionRunHostRuntime({
      onSendPrompt: async () => {},
      onWaitForTurnCompletion: async () => {},
    });
    runtimeFactoryMock.createExecutionRunBridgeRuntime.mockReturnValue(runtime);
    const manager = new ExecutionRunHostBridge({
      parentProvider: TEST_BACKEND_ID,
      cwd: process.cwd(),
      sendAcp: async () => {},
    });

    try {
      const started = await manager.start({
        sessionId: null,
        intent: 'agent',
        backendTarget: { kind: 'builtInAgent', agentId: TEST_BACKEND_ID },
        permissionMode: 'read_only',
        retentionPolicy: 'resumable',
        runClass: 'long_lived',
        ioMode: 'request_response',
      });
      const abort = new AbortController();
      const cancelledWait = manager.waitForTerminal(started.runId, { signal: abort.signal });
      const siblingWait = manager.waitForTerminal(started.runId);

      const cancellation = new Error('caller stopped observing');
      abort.abort(cancellation);
      await expect(cancelledWait).rejects.toBe(cancellation);
      expect(manager.get(started.runId)?.status).toBe('running');

      await expect(manager.stop(started.runId)).resolves.toEqual({ ok: true, status: 'cancelled' });
      await expect(siblingWait).resolves.toBeUndefined();
    } finally {
      await manager.dispose();
    }
  });

  it('projects the actual retained interaction for a live detached general Agent run', async () => {
    const interaction = {
      kind: 'retained_agent_session.v1' as const,
      capabilities: { open: ['create' as const, 'resume' as const], delivery: ['newTurn' as const], cancel: true },
    };
    const runtime = {
      ...createTestExecutionRunHostRuntime({
        onSendPrompt: async () => {},
        onWaitForTurnCompletion: async () => {},
      }),
      interaction,
    };
    runtimeFactoryMock.createExecutionRunBridgeRuntime.mockReturnValue(runtime);
    const manager = new ExecutionRunHostBridge({
      parentProvider: TEST_BACKEND_ID,
      cwd: process.cwd(),
      sendAcp: async () => {},
      getNowMs: () => 1_700_000_000_000,
    });

    try {
      const started = await manager.start({
        sessionId: null,
        intent: 'agent',
        backendTarget: { kind: 'builtInAgent', agentId: TEST_BACKEND_ID },
        instructions: 'Keep this runtime retained.',
        permissionMode: 'read_only',
        retentionPolicy: 'resumable',
        runClass: 'long_lived',
        ioMode: 'request_response',
      });

      expect(manager.getPublic(started.runId)?.interaction).toEqual(interaction);
    } finally {
      await manager.dispose();
    }
  });

  it('applies a stored detached native choice before its offered catalog Action', async () => {
    let state: AgentState = {};
    const store = new AgentStateRequestStore({ logPrefix: '[test]', target: { scopeId: 'native-follow-up', readState: () => state,
      updateState: async update => { state = update(state); } } });
    let requestId = ''; let finishTurn: (() => void) | undefined;
    const trace: string[] = [];
    const followUp = { actionId: 'mcp.servers.tools.set', input: { serverId: 'docs', tools: { write: 'allow' } } };
    runtimeFactoryMock.createExecutionRunBridgeRuntime.mockImplementation((options: { getPermissionRequestStore?: ExecutionRunPermissionRequestStoreProvider;
      controllerOccurrenceId: string; runId: string; callId: string; sidechainId: string; backendId: string }) => {
      return createTestExecutionRunHostRuntime({ onSendPrompt: async () => {
        const currentStore = options.getPermissionRequestStore?.();
        if (!currentStore?.publishRequestAndWait) throw new Error('Missing exact Run input store');
        const envelope = buildExecutionRunPermissionRequestEnvelope({ sessionId: null, runId: options.runId, callId: options.callId,
          sidechainId: options.sidechainId, backendId: options.backendId, runtimeKind: 'native_agent_session', controllerOccurrenceId: options.controllerOccurrenceId,
          providerRequestId: 'native-request', permissionMode: 'default', providerPayload: {}, toolName: 'McpTool', reason: 'Write document' });
        requestId = buildRunScopedExecutionPermissionRequestId({ runId: options.runId, controllerOccurrenceId: options.controllerOccurrenceId, providerRequestId: 'native-request' });
        await currentStore.publishRequestAndWait({ requestId, toolName: 'McpTool', toolInput: {}, createdAt: 1, responseTarget: envelope.responseTarget,
          nativeChoices: { requirementId: 'occurrence', source: 'test-agent', choices: [{ id: 'remember', label: 'Remember',
            decision: 'approved', scope: 'session', response: { approved: true }, followUp }] } });
      }, onRespondToPermission: async () => {
        trace.push('native'); return { delivered: true }; },
        onWaitForTurnCompletion: async () => await new Promise<void>(resolve => { finishTurn = resolve; }) });
    });
    const manager = new ExecutionRunHostBridge({ parentProvider: TEST_BACKEND_ID, cwd: process.cwd(), sendAcp: async () => {} });
    try {
      const started = await manager.start({ sessionId: null, intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: TEST_BACKEND_ID },
        instructions: 'Wait for native consent', localInputId: 'native-input', permissionMode: 'default',
        retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response', getPermissionRequestStore: () => store });
      await vi.waitFor(() => expect(finishTurn).toBeTypeOf('function'));
      let catalog: McpServerCatalogV1 = { v: 1, bindings: [], servers: [{ id: 'docs', name: 'docs', transport: 'stdio',
        stdio: { command: 'docs-mcp', args: [] }, env: {}, createdAt: 1, updatedAt: 1 }] };
      const executor = createActionExecutor({
        executionRunCheckProtocolV2: async () => ({ ok: true }), executionRunGet: async (_session, input) => ({ run: manager.getPublic(input.runId) }),
        executionRunPermissionRespond: input => manager.completePermissionRequest(input.runId, ExecutionRunPermissionRespondInputSchema.parse(input)),
        mcpServerAction: createMcpServerActionExecuteV1({ readCatalog: () => loadMcpServerCatalogV1({ mode: 'plain', material: null,
          readRow: async () => McpServerCatalogRowReadResponseV1Schema.parse({ status: 'present', revision: 1, content: { t: 'plain', v: catalog } }) }),
          mutate: async mutation => { trace.push('save'); catalog = applyMcpServerCatalogMutationV1(catalog, mutation);
            return { status: 'updated', revision: 2, cursor: 2 }; }, machine: async () => { throw new Error('No process'); } }),
      });
      const answered = await executor.execute('execution.run.permission.respond', { runId: started.runId, requestId,
        nativeChoice: { requirementId: 'occurrence', choiceId: 'remember' } }, { surface: 'ui', authority: 'present_user',
        serverId: 'home', runtimeAccountId: 'account', executionRunTargetMachineId: 'machine' });
      expect(answered, JSON.stringify(answered)).toMatchObject({ ok: true });
      expect(trace).toEqual(['native', 'save']);
      expect(catalog.servers[0]).toMatchObject({ tools: { overrides: { write: 'allow' } } });
    } finally { finishTurn?.(); await manager.dispose(); }
  });

  it.each([[true, 'once'], [false, 'deny']] as const)('answers the choices an Agent offers with a plain approved: %s', async (approved, choiceId) => {
    let state: AgentState = {};
    const store = new AgentStateRequestStore({ logPrefix: '[test]', target: { scopeId: 'native-plain', readState: () => state,
      updateState: async update => { state = update(state); } } });
    let requestId = ''; let finishTurn: (() => void) | undefined;
    const answers: unknown[] = [];
    runtimeFactoryMock.createExecutionRunBridgeRuntime.mockImplementation((options: { getPermissionRequestStore?: ExecutionRunPermissionRequestStoreProvider;
      controllerOccurrenceId: string; runId: string; callId: string; sidechainId: string; backendId: string }) => createTestExecutionRunHostRuntime({
      onSendPrompt: async () => {
        const envelope = buildExecutionRunPermissionRequestEnvelope({ sessionId: null, runId: options.runId, callId: options.callId,
          sidechainId: options.sidechainId, backendId: options.backendId, runtimeKind: 'native_agent_session', controllerOccurrenceId: options.controllerOccurrenceId,
          providerRequestId: 'native-request', permissionMode: 'default', providerPayload: {}, toolName: 'write', reason: 'Write a file' });
        requestId = buildRunScopedExecutionPermissionRequestId({ runId: options.runId, controllerOccurrenceId: options.controllerOccurrenceId, providerRequestId: 'native-request' });
        await options.getPermissionRequestStore!()!.publishRequestAndWait!({ requestId, toolName: 'write', toolInput: {}, createdAt: 1, responseTarget: envelope.responseTarget,
          nativeChoices: { requirementId: 'occurrence', source: 'test-agent', choices: [
            { id: 'once', label: 'Allow once', decision: 'approved', scope: 'once', response: { approved: true } },
            { id: 'session', label: 'Allow for this session', decision: 'approved_for_session', scope: 'session', response: { approved: true } },
            { id: 'deny', label: 'Deny', decision: 'denied', scope: 'once', response: { approved: false } }] } });
      },
      onRespondToPermission: async (...answer) => { answers.push(answer); return { delivered: true }; },
      onWaitForTurnCompletion: async () => await new Promise<void>(resolve => { finishTurn = resolve; }) }));
    const manager = new ExecutionRunHostBridge({ parentProvider: TEST_BACKEND_ID, cwd: process.cwd(), sendAcp: async () => {} });
    try {
      const started = await manager.start({ sessionId: null, intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: TEST_BACKEND_ID },
        instructions: 'Wait for native consent', localInputId: 'native-input', permissionMode: 'default',
        retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response', getPermissionRequestStore: () => store });
      await vi.waitFor(() => expect(finishTurn).toBeTypeOf('function'));
      await expect(manager.completePermissionRequest(started.runId, { requestId, approved })).resolves.toEqual({ ok: true });
      // The Agent only takes an answer that names one of its own choices.
      expect(JSON.stringify(answers)).toContain(JSON.stringify({ requirementId: 'occurrence', choiceId }));
    } finally { finishTurn?.(); await manager.dispose(); }
  });

  it('rebinds a reconstructed detached run permission target to the exact active continuation turn', async () => {
    const secondTurnControl: { release: (() => void) | null } = { release: null };
    let completionCount = 0;
    const runtimeOptions: Array<Record<string, unknown>> = [];
    const observedStores: ExecutionRunPermissionRequestStore[] = [];
    const runtime = createTestExecutionRunHostRuntime({
      onSendPrompt: async () => {
        const current = runtimeOptions[0]?.getPermissionRequestStore as ExecutionRunPermissionRequestStoreProvider | undefined;
        const store = current?.();
        if (store) observedStores.push(store);
      },
      onWaitForTurnCompletion: async () => {
        completionCount += 1;
        if (completionCount === 1) return;
        await new Promise<void>((resolve) => { secondTurnControl.release = resolve; });
      },
    });
    runtimeFactoryMock.createExecutionRunBridgeRuntime.mockImplementation((options: Record<string, unknown>) => {
      runtimeOptions.push(options);
      return runtime;
    });
    const releaseA = vi.fn();
    const releaseB = vi.fn();
    const completeA = vi.fn(async () => true);
    const completeB = vi.fn(async () => true);
    let outstandingB: Record<string, unknown> | null = null;
    const storeA = {
      publishRequest: vi.fn(),
      publishRequestAndWait: vi.fn(async () => undefined),
      registerResponseTargetHandler: vi.fn(() => releaseA),
      readOutstandingRequest: vi.fn(() => null),
      completeRequest: completeA,
    };
    const storeB = {
      publishRequest: vi.fn(),
      publishRequestAndWait: vi.fn(async () => undefined),
      registerResponseTargetHandler: vi.fn(() => releaseB),
      readOutstandingRequest: vi.fn(() => outstandingB),
      completeRequest: completeB,
    };
    const manager = new ExecutionRunHostBridge({
      parentProvider: TEST_BACKEND_ID,
      cwd: process.cwd(),
      sendAcp: async () => {},
    });

    try {
      const started = await manager.start({
        sessionId: null,
        intent: 'agent',
        backendTarget: { kind: 'builtInAgent', agentId: TEST_BACKEND_ID },
        instructions: 'Invocation A',
        localInputId: 'workflow-input-a',
        permissionMode: 'default',
        retentionPolicy: 'resumable',
        runClass: 'long_lived',
        ioMode: 'request_response',
        workflowRunId: 'workflow-run',
        getPermissionRequestStore: () => storeA as never,
      });
      await vi.waitFor(() => expect(releaseA).toHaveBeenCalledOnce());

      await expect(manager.send(started.runId, {
        message: 'Invocation B',
        localInputId: 'workflow-input-b',
        permissionRequestStore: storeB as never,
      })).resolves.toEqual({ ok: true });
      const internals = manager as unknown as {
        controllers: Map<string, import('@/agent/executionRuns/controllers/types').ExecutionRunController>;
      };
      const controller = internals.controllers.get(started.runId);
      const run = manager.get(started.runId);
      if (!run || controller?.kind !== 'backend' || !controller.currentInputTurn) {
        throw new Error('expected active detached continuation turn');
      }
      const permissionRequestId = buildRunScopedExecutionPermissionRequestId({
        runId: run.runId,
        controllerOccurrenceId: controller.controllerOccurrenceId,
        providerRequestId: 'permission-b',
      });
      outstandingB = {
        requestId: permissionRequestId,
        toolName: 'AskUserQuestion',
        kind: 'user_action',
        toolInput: { questions: [{ question: 'Which branch?', options: [{ label: 'dev' }] }] },
        createdAt: 2,
        turnId: controller.currentInputTurn.turnId,
        responseTarget: {
          kind: 'execution_run_host_bridge',
          sessionId: null,
          runId: run.runId,
          callId: run.callId,
          sidechainId: run.sidechainId,
          backendId: run.backendId,
          runtimeKind: 'native_agent_session',
          providerRequestId: 'permission-b',
          controllerOccurrenceId: controller.controllerOccurrenceId,
        },
      };

      await expect(manager.completePermissionRequest(started.runId, {
        requestId: `${permissionRequestId}-mismatch`,
        approved: true,
      })).resolves.toMatchObject({ ok: false, errorCode: 'permission_request_not_found' });
      expect(completeB).not.toHaveBeenCalled();

      await expect(manager.completePermissionRequest(started.runId, {
        requestId: permissionRequestId,
        answers: { 'Which branch?': ['dev'] },
      })).resolves.toEqual({ ok: true });
      expect(completeA).not.toHaveBeenCalled();
      expect(completeB).toHaveBeenCalledWith({
        requestId: permissionRequestId,
        status: 'approved',
        decision: 'approved',
        extraCompletedFields: { decision: 'approved', answers: { 'Which branch?': ['dev'] } },
        expectedQuestionOccurrence: outstandingB,
        structuredAnswersV1: { 'Which branch?': ['dev'] },
      });
      expect(observedStores[0]?.readOutstandingRequest?.(permissionRequestId)).toBeNull();
      expect(observedStores[1]?.readOutstandingRequest?.(permissionRequestId)).toEqual(outstandingB);

      const booleanPermissionRequestId = buildRunScopedExecutionPermissionRequestId({
        runId: run.runId,
        controllerOccurrenceId: controller.controllerOccurrenceId,
        providerRequestId: 'permission-b-boolean',
      });
      const structuredQuestionRequest = outstandingB;
      if (!structuredQuestionRequest) throw new Error('expected outstanding structured question');
      outstandingB = {
        ...structuredQuestionRequest,
        requestId: booleanPermissionRequestId,
        toolName: 'Write',
        kind: 'permission',
        toolInput: { path: '/repo/file.txt' },
        responseTarget: {
          ...(structuredQuestionRequest.responseTarget as Record<string, unknown>),
          providerRequestId: 'permission-b-boolean',
        },
      };
      await expect(manager.completePermissionRequest(started.runId, {
        requestId: booleanPermissionRequestId,
        approved: true,
      })).resolves.toEqual({ ok: true });
      expect(completeB).toHaveBeenLastCalledWith({
        requestId: booleanPermissionRequestId,
        status: 'approved',
        decision: 'approved',
        extraCompletedFields: { decision: 'approved' },
      });

      outstandingB = null;
      await expect(manager.completePermissionRequest(started.runId, {
        requestId: 'permission-a-stale',
        approved: true,
      })).resolves.toMatchObject({ ok: false, errorCode: 'permission_request_not_found' });
      expect(completeA).not.toHaveBeenCalled();

      secondTurnControl.release?.();
      await vi.waitFor(() => expect(releaseB).toHaveBeenCalledOnce());
    } finally {
      secondTurnControl.release?.();
      await manager.dispose();
    }
  });

  it('gives a parked step its running answer back, and only that step', async () => {
    let finishAnswer!: () => void;
    const answer = new Promise<void>(resolve => { finishAnswer = resolve; });
    let turns = 0;
    const runtime = createTestExecutionRunHostRuntime({ permissionCapability: 'responds',
      onWaitForTurnCompletion: async () => { if (++turns > 1) await answer; } });
    runtimeFactoryMock.createExecutionRunBridgeRuntime.mockImplementation(() => runtime);
    const openStore = (scopeId: string) => {
      let state: AgentState = {};
      const store = new AgentStateRequestStore({ logPrefix: '[test]', target: { scopeId, readState: () => state,
        updateState: async update => { state = update(state); } } });
      return { store, asked: () => Object.keys(state.requests ?? {}).length };
    };
    const first = openStore('first-step');
    const parked = openStore('parked-step');
    const foreign = openStore('foreign-step');
    const manager = new ExecutionRunHostBridge({ parentProvider: TEST_BACKEND_ID, cwd: process.cwd(), sendAcp: async () => {} });
    try {
      const started = await manager.start({ sessionId: null, intent: 'agent',
        backendTarget: { kind: 'builtInAgent', agentId: TEST_BACKEND_ID }, instructions: 'First step', localInputId: 'first-input',
        workflowRunId: 'workflow-run', permissionMode: 'default', retentionPolicy: 'resumable', runClass: 'long_lived',
        ioMode: 'request_response', getPermissionRequestStore: () => first.store });
      await vi.waitFor(() => expect(manager.getPublic(started.runId)?.inputTurns?.last).toMatchObject({ state: 'completed' }));
      // The person allowed this message while no step was there: it runs without a question store.
      await expect(manager.send(started.runId, { message: 'Second step', localInputId: 'approved-input' })).resolves.toEqual({ ok: true });
      const claim = (over: Partial<{ workflowRunId: string; localInputId: string }> = {}, store = foreign.store) => manager
        .rebindWorkflowInputPermissionRequestStore(started.runId, { workflowRunId: 'workflow-run', localInputId: 'approved-input', store, ...over });
      expect(claim({ workflowRunId: 'another-run' })).toBe(false);
      expect(claim({ localInputId: 'another-input' })).toBe(false);
      expect(claim({}, parked.store)).toBe(true);
      // Its own later observer keeps that target; a store of another step never replaces it.
      expect(claim({}, parked.store)).toBe(true);
      expect(claim()).toBe(false);
      runtime.emitMessage({ type: 'permission-request', id: 'ask-1', reason: 'Bash', payload: { toolName: 'Bash', input: { command: 'pwd' } } } as AgentMessage);
      await vi.waitFor(() => expect(parked.asked()).toBe(1));
      expect([first.asked(), foreign.asked()]).toEqual([0, 0]);
      finishAnswer();
      await vi.waitFor(() => expect(manager.getPublic(started.runId)?.inputTurns?.last)
        .toMatchObject({ inputIds: ['approved-input'], state: 'completed' }));
    } finally { finishAnswer(); await manager.dispose(); }
  });

  it('surfaces detached execution-run Workflow persistence capacity failure through the exact Run input', async () => {
    let executionRunContext: AgentExecutionRunRuntimeContextV1 | null = null;
    const providerExecution = vi.fn();
    const publishRequestAndWait = vi.fn(async () => { throw createWorkflowInteractionCapacityError(); });
    const permissionRequestStore = {
      publishRequest: vi.fn(),
      publishRequestAndWait,
      registerResponseTargetHandler: vi.fn(() => () => undefined),
      readOutstandingRequest: vi.fn(() => null),
      completeRequest: vi.fn(async () => false),
      retireCompletedRequestsForTurn: vi.fn(async () => undefined),
    };
    const runFixture: { openRun: NonNullable<Parameters<typeof createNativeAgentExecutionRunHostRuntime>[0]['openRun']> } = { async openRun(_request, context) {
      executionRunContext = context;
      let listener: ((event: AgentExecutionRunConversationEventV1) => void) | undefined;
      return {
        watch(next) { listener = next; return { dispose() { listener = undefined; } }; },
        async send(input) {
          const { turnId } = input.delivery;
          listener?.({ kind: 'input-accepted', inputIds: input.inputIds, delivery: input.delivery });
          listener?.({ kind: 'turn-start', turnId, startedBy: 'host' });
          void context.services.interactions.requestApproval({
            kind: 'approval', title: 'Allow write?',
            subject: { kind: 'tool', name: 'Write', input: { path: '/repo/a.txt' } },
          }).then(() => {
            providerExecution();
            listener?.({ kind: 'turn-complete', turnId });
          }, (error: unknown) => listener?.({ kind: 'turn-failed', turnId, diagnostic: {
            code: (error as { code?: string }).code ?? 'generic_failure',
            message: error instanceof Error ? error.message : 'failure',
            severity: 'error',
          } }));
          return { status: 'admitted' };
        },
        async dispose() {},
      };
    } };
    const agentRuntime: AgentRuntime = { sessions: { open: vi.fn() } };
    const lease = {
      pluginId: 'acme.agent', pluginVersion: '1.0.0', agentId: 'acme.agent/default',
      localAgentId: 'default', occurrenceId: 'fixture-occurrence', isCurrent: () => true,
    };
    runtimeFactoryMock.createExecutionRunBridgeRuntime.mockImplementation((options: Record<string, unknown>) => {
      const createExecutionRunContext = createNativeAgentExecutionRunContextLeaseFactory({
        lease,
        runId: String(options.runId),
        controllerOccurrenceId: String(options.controllerOccurrenceId),
        callId: String(options.callId),
        sidechainId: String(options.sidechainId),
        runtimeRegistry: null,
        directory: String(options.cwd),
        machineId: 'machine-1',
        accountSettings: null,
        permissionMode: String(options.permissionMode),
        start: options.start as never,
        causalPermissionAuthority: options.causalPermissionAuthority as never,
        getPermissionRequestStore: options.getPermissionRequestStore as never,
      });
      return createNativeAgentExecutionRunHostRuntime({
        runtime: agentRuntime,
        openRun: runFixture.openRun,
        lease,
        options: options as never,
        supportsResume: false,
        createExecutionRunContext,
        respondToPermissionRequest: createExecutionRunContext.respondToPermissionRequest,
        abortPendingPermissionRequests: createExecutionRunContext.abortPendingPermissionRequests,
      });
    });
    const manager = new ExecutionRunHostBridge({
      parentProvider: TEST_BACKEND_ID,
      cwd: '/repo',
      sendAcp: async () => {},
    });

    try {
      const started = await manager.start({
        sessionId: null,
        intent: 'agent',
        backendTarget: { kind: 'builtInAgent', agentId: TEST_BACKEND_ID },
        instructions: 'Write the file.',
        localInputId: 'workflow-input-capacity',
        permissionMode: 'default',
        causalPermissionAuthority: {
          kind: 'admittedSessionInputV1',
          admittedPermissionCeiling: 'default',
        },
        retentionPolicy: 'resumable',
        runClass: 'long_lived',
        ioMode: 'request_response',
        getPermissionRequestStore: () => permissionRequestStore as never,
      });
      await vi.waitFor(() => expect(publishRequestAndWait).toHaveBeenCalledOnce());
      await manager.waitForTerminal(started.runId);

      expect(executionRunContext).toMatchObject({
        scope: { kind: 'execution_run', executionRunId: started.runId },
        executionRun: { id: started.runId },
      });
      expect(executionRunContext).not.toHaveProperty('session');
      expect(publishRequestAndWait).toHaveBeenCalledOnce();
      expect(providerExecution).not.toHaveBeenCalled();
      expect(manager.getPublic(started.runId)).toMatchObject({
        status: 'failed',
        error: { code: 'workflow_interaction_capacity_exceeded' },
      });
      await expect(observeWorkflowDetachedExecutionRunInput({
        runId: started.runId,
        localInputId: 'workflow-input-capacity',
        get: async ({ runId }) => ({ run: manager.getPublic(runId) }),
      })).resolves.toMatchObject({ kind: 'failed', code: 'workflow_interaction_capacity_exceeded', message: expect.any(String) });
    } finally {
      await manager.dispose();
    }
  });

  it('executes a detached structured generic task at the incumbent run and marker owner without Session facts', async () => {
    const sent = vi.fn(async () => {});
    const committed = vi.fn(async () => ({ persisted: true, delivered: false }));
    const publicRuns: unknown[] = [];
    const createdRuntimeOptions: Array<Record<string, unknown>> = [];
    const prompts: string[] = [];

    let runtime!: TestExecutionRunHostRuntime;
    runtime = createTestExecutionRunHostRuntime({
      onSendPrompt: async (_sessionId, prompt) => {
        prompts.push(prompt);
        runtime.emitMessage({ type: 'model-output', fullText: '{"answer":"detached result"}' } as AgentMessage);
      },
      onWaitForTurnCompletion: async () => {},
    });
    runtimeFactoryMock.createExecutionRunBridgeRuntime.mockImplementation((options: Record<string, unknown>) => {
      createdRuntimeOptions.push(options);
      return runtime as ExecutionRunHostRuntime;
    });

    const manager = new ExecutionRunHostBridge({
      parentProvider: TEST_BACKEND_ID,
      cwd: process.cwd(),
      sendAcp: sent,
      streamedTranscriptSession: {
        enqueueAgentMessageCommitted: committed,
      },
      onPublicStateUpdated: (run) => publicRuns.push(run),
      getNowMs: () => 1_700_000_000_000,
    });

    try {
      const started = await manager.start({
        sessionId: null,
        intent: 'task',
        backendTarget: { kind: 'builtInAgent', agentId: TEST_BACKEND_ID },
        instructions: 'Return a bounded result.',
        intentInput: {
          input: { topic: 'execution lifecycle' },
          resultSchema: {
            type: 'object',
            properties: { answer: { type: 'string' } },
            required: ['answer'],
            additionalProperties: false,
          },
        },
        permissionMode: 'read_only',
        retentionPolicy: 'ephemeral',
        runClass: 'bounded',
        ioMode: 'request_response',
      });

      await manager.waitForTerminal(started.runId);

      expect(manager.get(started.runId)).toMatchObject({
        runId: started.runId,
        sessionId: null,
        intent: 'task',
        status: 'succeeded',
        latestToolResult: { answer: 'detached result' },
      });
      expect(prompts).toEqual([
        expect.stringContaining('Task input (strict JSON):\n{"topic":"execution lifecycle"}'),
      ]);
      expect(prompts[0]).toContain('Return only one strict JSON value that satisfies this required result schema:');
      expect(createdRuntimeOptions).toHaveLength(1);
      expect(createdRuntimeOptions[0]).not.toHaveProperty('happierSessionId');
      expect(sent).not.toHaveBeenCalled();
      expect(committed).not.toHaveBeenCalled();
      expect(publicRuns).toEqual([]);
      expect(await listExecutionRunMarkers()).toEqual(expect.arrayContaining([expect.objectContaining({
        runId: started.runId,
        happySessionId: null,
      })]));
    } finally {
      await manager.dispose();
    }
  });

  it.each(['a step that opens its model', 'a step that brings the opened key', 'a step without that', 'no Workflow'] as const)(
    'opens the shared model of a guest who left no sign-in only as the Workflow step it belongs to (%s)', async from => {
    const selection = { kind: 'team_credential_provider_model' as const, resourceId: 'team-model', teamId: 'team', expectedResourceRevision: 7,
      agentTargetKey: buildBackendTargetKeyV2({ kind: 'backend', backendId: TEST_BACKEND_ID }), modelId: 'model-team', deliveryMode: from === 'a step that brings the opened key' ? 'direct' as const : 'brokered' as const };
    const opensModel = from === 'a step that opens its model' || from === 'a step that brings the opened key';
    const reads = { homeDomainAction: vi.fn(), brokerAuthority: { accountId: 'guest', open: vi.fn() },
      ...(from === 'a step that brings the opened key' ? { lentDirectMaterial: {
        v: 1 as const, domain: 'happier.team-credential-direct-material' as const, homeServerIdentityId: 'home', teamId: 'team',
        resourceId: 'team-model', resourceRevision: 7, recipientAccountId: 'guest', sourceVersion: 'source',
        sourceMember: { kind: 'provider_credential_slot' as const, connectionId: 'connection', credentialSlotId: 'apiKey' },
        material: { kind: 'provider_api_key' as const, value: 'fixture-key', runtimeBinding: {
          provider: { identity: { pluginId: 'acme.models', localId: 'models' }, definitionRevision: 1 }, endpoints: [] } },
      } } : {}) };
    const openTeamModelReads = vi.fn(async () => reads);
    let prepare: ExecutionRunTeamCredentialProviderBindingPreparer | undefined;
    runtimeFactoryMock.createExecutionRunBridgeRuntime.mockImplementation((options: {
      prepareRunTeamCredentialProviderBinding?: ExecutionRunTeamCredentialProviderBindingPreparer }) => {
      prepare = options.prepareRunTeamCredentialProviderBinding;
      return createProviderHarness({}).runtime;
    });
    const handed: Parameters<ExecutionRunTeamCredentialProviderBindingPreparer>[0][] = [];
    const manager = new ExecutionRunHostBridge({ parentProvider: TEST_BACKEND_ID, cwd: directory, machineId: 'machine',
      runtimeAccountId: 'installed', sendAcp: async () => {},
      prepareRunTeamCredentialProviderBinding: async request => { handed.push(request); return null; } });
    try {
      const { runId } = await manager.start({ sessionId: null, intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: TEST_BACKEND_ID },
        teamCredentialModel: selection, permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'long_lived', ioMode: 'request_response',
        requesterWorkAttributionV1: { serverId: 'home', accountId: 'guest', machineId: 'machine', installationId: 'installation' },
        projectLaunchContext: { isCurrent: async () => true, resolveRuntime: async () => null, ingress: { signal: new AbortController().signal,
          localActionContext: { surface: 'agent', authority: 'account_automation', ...(from === 'no Workflow' ? {} : {
            executionRunWorkflowObservationSink: { workflowRunId: 'workflow', invocationPath: { scope: [], blockId: 'step' }, async commit() {},
              ...(opensModel ? { openTeamModelReads } : {}) } }) } } } });
      if (!prepare) throw new Error('The Run got no opener');
      const opened = prepare({ runId, agentId: TEST_BACKEND_ID, machineId: 'machine', selection });
      if (!opensModel) {
        await expect(opened).rejects.toMatchObject({ executionRunErrorCode: 'requester_account_context_unavailable' });
        expect(handed).toEqual([]);
        return;
      }
      await opened;
      expect(openTeamModelReads).toHaveBeenCalledExactlyOnceWith(selection);
      expect(handed).toEqual([expect.objectContaining({ runId, selection, ...reads })]);
      // The Home's refusal of the step reaches the Run as it is, and nothing else is tried.
      openTeamModelReads.mockRejectedValueOnce(Object.assign(new Error('The Team model is unavailable for this step.'),
        { code: 'team_credential_provider_binding_unavailable' }));
      await expect(prepare({ runId, agentId: TEST_BACKEND_ID, machineId: 'machine', selection }))
        .rejects.toMatchObject({ code: 'team_credential_provider_binding_unavailable' });
      expect(handed).toHaveLength(1);
    } finally {
      await manager.dispose();
    }
  });

  it('forwards the daemon-owned Team credential opener into a detached explicit Run without inventing Session scope', async () => {
    const prepareRunTeamCredentialProviderBinding = vi.fn(async () => null);
    const createdRuntimeOptions: Array<Record<string, unknown>> = [];
    const runtime = createTestExecutionRunHostRuntime({
      onSendPrompt: async () => {},
      onWaitForTurnCompletion: async () => {},
    });
    runtimeFactoryMock.createExecutionRunBridgeRuntime.mockImplementation((options: Record<string, unknown>) => {
      createdRuntimeOptions.push(options);
      return runtime as ExecutionRunHostRuntime;
    });
    const selection = {
      kind: 'team_credential_provider_model' as const,
      resourceId: 'resource-detached',
      teamId: 'team-detached',
      expectedResourceRevision: 7,
      agentTargetKey: buildBackendTargetKeyV2({ kind: 'backend', backendId: TEST_BACKEND_ID }),
      modelId: 'model-detached' as never,
      deliveryMode: 'brokered' as const,
    };
    const manager = new ExecutionRunHostBridge({
      parentProvider: TEST_BACKEND_ID,
      cwd: process.cwd(),
      sendAcp: async () => {},
      prepareRunTeamCredentialProviderBinding,
    });

    try {
      const started = await manager.start({
        sessionId: null,
        intent: 'agent',
        backendTarget: { kind: 'builtInAgent', agentId: TEST_BACKEND_ID },
        teamCredentialModel: selection,
        permissionMode: 'read_only',
        retentionPolicy: 'resumable',
        runClass: 'long_lived',
        ioMode: 'request_response',
      });

      expect(createdRuntimeOptions).toHaveLength(1);
      expect(createdRuntimeOptions[0]).not.toHaveProperty('happierSessionId');
      const prepare = createdRuntimeOptions[0]?.prepareRunTeamCredentialProviderBinding as
        | ((input: Readonly<{ runId: string; agentId: string; selection?: typeof selection }>) => Promise<unknown>)
        | undefined;
      expect(prepare).toBe(prepareRunTeamCredentialProviderBinding);
      await expect(prepare?.({ runId: started.runId, agentId: 'task.backend', selection }))
        .resolves.toBeNull();
      expect(prepareRunTeamCredentialProviderBinding).toHaveBeenCalledWith({
        runId: started.runId,
        agentId: 'task.backend',
        selection,
      });
    } finally {
      await manager.dispose();
    }
  });

  it.each(['guest', 'installed'] as const)('asks before the next message of an open detached Run whether its directly shared model still is (%s)', async requester => {
    const serverId = 'detached-direct-profile';
    const homeServerIdentityId = 'srv_detached_direct';
    const serverUrl = 'https://detached-direct.test';
    const credentialsFor = (accountId: string) => ({
      token: `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.fixture`, encryption: null } as const);
    const home = await createProjectSessionRuntimeFixture({ accountId: 'installed', serverId, homeServerIdentityId, serverUrl,
      additionalAccountCredentials: [credentialsFor('guest')] });
    const { installationId } = home.installation;
    const admitted = requester === 'guest' ? await admitRequesterAccountActionContext({
      authorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'admitted-detached-run', binding: {
        accountId: 'guest', custodianAccountId: 'installed', authentication: { kind: 'account', tokenEpoch: 0 },
        accountEncryptionMode: 'plain', serverIdentityId: homeServerIdentityId, machineId: 'machine', installationId,
        actionId: 'execution.run.start', admittedMachineRole: 'use', requestId: 'run-detached',
        requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: 'machine' },
      } }),
      credentials: credentialsFor('guest'), serverId, serverIdentityId: homeServerIdentityId, serverHttpBaseUrl: serverUrl,
      isCurrent: async () => true,
    }) : undefined;
    if (requester === 'guest' && !admitted) throw new Error('Missing admitted Run requester');
    let shared = true;
    const askedAs: unknown[] = [];
    const post = vi.spyOn(axios, 'post').mockImplementation(async (url, body, options) => {
      if (new URL(String(url)).pathname !== TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1) throw new Error(`Unexpected Home write: ${url}`);
      expect(body).toMatchObject({ teamIds: ['team'], resourceIds: ['resource-detached'], executionMachineId: 'machine' });
      askedAs.push(options?.headers?.Authorization);
      return { status: 200, data: { nextCursor: null, failures: [], resources: shared ? [{ id: 'resource-detached', teamId: 'team',
        resourceRevision: 7, displayName: null, readiness: { kind: 'available' }, recoveryAction: null, mayBroker: false, mayReceiveDirect: true,
        directMaterialState: 'current', sessionUsePolicy: 'personal_allowed', sourcePresentation: { kind: 'provider', provider: null }, providerModels: [] }] : [] } };
    });
    const delivered: string[] = [];
    runtimeFactoryMock.createExecutionRunBridgeRuntime.mockReturnValue(createProviderHarness({
      sendPrompt: (_runtimeId, prompt) => { delivered.push(prompt); } }).runtime);
    const manager = new ExecutionRunHostBridge({ parentProvider: TEST_BACKEND_ID, cwd: directory, machineId: 'machine',
      runtimeAccountId: 'installed', sendAcp: async () => {},
      readModelWithdrawal: createDetachedRunModelWithdrawalReader(() => ({ token: credentialsFor('installed').token, serverId, serverHttpBaseUrl: serverUrl }), () => 'machine') });
    try {
      const { runId } = await manager.start({ sessionId: null, intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: TEST_BACKEND_ID },
        teamCredentialModel: { kind: 'team_credential_provider_model', resourceId: 'resource-detached', teamId: 'team', expectedResourceRevision: 7,
          agentTargetKey: buildBackendTargetKeyV2({ kind: 'backend', backendId: TEST_BACKEND_ID }), modelId: 'model-detached' as never, deliveryMode: 'direct' },
        permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'long_lived', ioMode: 'request_response',
        ...(admitted ? { requesterExecutionAuthorization: admitted.authorization } : {}),
        requesterWorkAttributionV1: { serverId, accountId: requester, machineId: 'machine', installationId } });
      await expect(manager.send(runId, { message: 'Still shared.' })).resolves.toMatchObject({ ok: true });
      shared = false;
      await expect(manager.send(runId, { message: 'No longer shared.' })).resolves
        .toMatchObject({ ok: false, errorCode: 'session_team_credential_binding_rejected' });
      expect(delivered.join()).toContain('Still shared.');
      expect(delivered.join()).not.toContain('No longer shared.');
      // Whoever started the Run asks, never another person's computer for them.
      const bearer = `Bearer ${credentialsFor(requester).token}`;
      expect(askedAs).toEqual([bearer, bearer]);
    } finally {
      await manager.dispose();
      await admitted?.dispose();
      post.mockRestore();
    }
  });

  it.each([
    { starter: 'guest', carried: true, opensAs: 'guest' },
    { starter: 'guest', carried: false, opensAs: null },
    { starter: 'installed', carried: false, opensAs: 'installed' },
  ] as const)('opens the shared model of a detached Run as its starter ($starter, sign-in carried: $carried)', async ({ starter, carried, opensAs }) => {
    const serverId = 'detached-open-profile';
    const homeServerIdentityId = 'srv_detached_open';
    const serverUrl = 'https://detached-open.test';
    const credentialsFor = (accountId: string) => ({
      token: `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.fixture`, encryption: null } as const);
    const home = await createProjectSessionRuntimeFixture({ accountId: 'installed', serverId, homeServerIdentityId, serverUrl,
      additionalAccountCredentials: [credentialsFor('guest')] });
    const { installationId } = home.installation;
    const admitted = carried ? await admitRequesterAccountActionContext({
      authorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'admitted-detached-open', binding: {
        accountId: 'guest', custodianAccountId: 'installed', authentication: { kind: 'account', tokenEpoch: 0 },
        accountEncryptionMode: 'plain', serverIdentityId: homeServerIdentityId, machineId: 'machine', installationId,
        actionId: 'execution.run.start', admittedMachineRole: 'use', requestId: 'run-detached-open',
        requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: 'machine' },
      } }),
      credentials: credentialsFor('guest'), serverId, serverIdentityId: homeServerIdentityId, serverHttpBaseUrl: serverUrl,
      isCurrent: async () => true,
    }) : undefined;
    if (carried && !admitted) throw new Error('Missing admitted Run requester');
    const askedAs: string[] = [];
    // This Home lists nothing for anybody: which bearer asked is what counts.
    const post = vi.spyOn(axios, 'request').mockImplementation(async config => {
      askedAs.push(String(config.headers?.Authorization));
      const { applications } = config.data as { applications: readonly unknown[] };
      return { status: 200, data: { resources: [], applicationPages: applications.map(() => ({ resources: [], nextCursor: null })),
        nextCursor: null, failures: [] } };
    });
    let prepare: ExecutionRunTeamCredentialProviderBindingPreparer | undefined;
    runtimeFactoryMock.createExecutionRunBridgeRuntime.mockImplementation((options: {
      prepareRunTeamCredentialProviderBinding?: ExecutionRunTeamCredentialProviderBindingPreparer }) => {
      prepare = options.prepareRunTeamCredentialProviderBinding;
      return createProviderHarness({}).runtime;
    });
    const controller = createPluginReloadController();
    const agent = await createManagedRunLaunchFixture({ controller });
    const manager = new ExecutionRunHostBridge({ parentProvider: TEST_BACKEND_ID, cwd: directory, machineId: 'machine',
      runtimeAccountId: 'installed', sendAcp: async () => {},
      prepareRunTeamCredentialProviderBinding: createDetachedRunTeamCredentialProviderBindingPreparer(
        input => openDaemonSessionTeamCredentialProviderBinding(input, { machineId: agent.machineId, accountId: 'installed', serverId,
          serverHttpBaseUrl: serverUrl, credentials: credentialsFor('installed'), happyHomeDir: agent.happyHomeDir, controller, resolveTrustRoots: () => [] }),
        () => agent.machineId) });
    const selection = { kind: 'team_credential_provider_model' as const, resourceId: 'resource-detached', teamId: null, expectedResourceRevision: 7,
      agentTargetKey: buildBackendTargetKeyV2({ kind: 'backend', backendId: TEST_BACKEND_ID }), modelId: 'model-detached' as never, deliveryMode: 'direct' as const };
    try {
      const { runId } = await manager.start({ sessionId: null, intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: TEST_BACKEND_ID },
        teamCredentialModel: selection, permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'long_lived', ioMode: 'request_response',
        ...(admitted ? { requesterExecutionAuthorization: admitted.authorization } : {}),
        requesterWorkAttributionV1: { serverId, accountId: starter, machineId: 'machine', installationId } });
      if (!prepare) throw new Error('The Run got no opener');
      await expect(prepare({ runId, agentId: agent.agentId, machineId: agent.machineId,
        selection: { ...selection, agentTargetKey: agent.agentTargetKey } })).rejects.toMatchObject(opensAs
        ? { code: 'session_team_credential_binding_rejected', failureCause: { providerErrorCode: 'access_removed' } }
        : { executionRunErrorCode: 'requester_account_context_unavailable' });
      expect([...new Set(askedAs)]).toEqual(opensAs ? [`Bearer ${credentialsFor(opensAs).token}`] : []);
    } finally {
      await manager.dispose();
      await admitted?.dispose();
      await agent.cleanup();
      post.mockRestore();
    }
  });

  it.each([
    { start: 'the chosen model', accountId: 'guest', key: 'given' },
    { start: 'another model', accountId: 'guest', key: 'withheld' },
    { start: 'a request with its own sign-in', accountId: 'guest', key: 'given' },
    { start: 'a request that names no model', accountId: 'guest', key: 'withheld' },
    { start: 'my own Review on my own Restricted computer', accountId: 'installed', key: 'withheld' },
    { start: 'a Review that sends no sign-in', accountId: 'guest', key: 'given' },
    { start: 'another model in a Review that sends no sign-in', accountId: 'guest', key: 'refused' },
  ] as const)('uses the key a person sent with their start only for the model it was opened for ($start)', async ({ start, accountId, key }) => {
    const [serverId, homeServerIdentityId, serverUrl] = ['detached-lent-key', 'srv_detached_lent_key', 'https://detached-lent-key.test'];
    const credentialsFor = (id: string) => ({
      token: `e30.${Buffer.from(JSON.stringify({ sub: id })).toString('base64url')}.fixture`, encryption: null } as const);
    const home = await createProjectSessionRuntimeFixture({ accountId: 'installed', serverId, homeServerIdentityId, serverUrl,
      additionalAccountCredentials: [credentialsFor('guest')] });
    const { installationId } = home.installation;
    const own = accountId === 'installed';
    const sealedReview = start.endsWith('a Review that sends no sign-in');
    const runner = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } };
    const selection = { kind: 'team_credential_provider_model' as const, resourceId: 'lent-model', teamId: null, expectedResourceRevision: 7,
      agentTargetKey: buildBackendTargetKeyV2(own || sealedReview ? runner : { kind: 'backend', backendId: TEST_BACKEND_ID }),
      modelId: 'model-lent', deliveryMode: 'direct' as const };
    const runSignIns = WorkflowRunSignInsV1Schema.parse({ defaultsByAgentTargetKey: {}, accounts: [], teamModel: { selection,
      directAdmission: { reasoningEffort: { allowedValues: ['low', 'high'], value: 'low' } }, payload: {
      v: 1, domain: 'happier.team-credential-direct-material', homeServerIdentityId, teamId: null, resourceId: selection.resourceId,
      resourceRevision: selection.expectedResourceRevision, recipientAccountId: accountId, sourceVersion: 'source-7',
      sourceMember: { kind: 'provider_credential_slot', connectionId: 'lender-connection', credentialSlotId: 'apiKey' },
      material: { kind: 'provider_api_key', value: 'fixture-lent-key', runtimeBinding: {
        provider: { identity: { pluginId: 'acme.models', localId: 'models' }, definitionRevision: 1 },
        endpoints: [{ endpointTemplateId: 'responses', normalizedUrl: 'https://provider.test/v1', protocol: 'openai-responses', publicHeaders: {},
          credentialTransport: { id: 'bearer', protocols: ['openai-responses'], uses: ['runtime'],
            destination: { kind: 'httpHeader', name: 'authorization', format: 'bearer' } } }] } },
    } } });
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'admitted-lent-key', binding: {
      accountId, custodianAccountId: 'installed', authentication: { kind: 'account', tokenEpoch: 0 },
      accountEncryptionMode: sealedReview ? 'e2ee' : 'plain', serverIdentityId: homeServerIdentityId, machineId: 'machine', installationId,
      actionId: own || sealedReview ? 'review.start' : 'execution.run.start', requestId: 'run-lent-key', requestEnvelopeDigest: 'a'.repeat(43),
      target: { kind: 'machine', machineId: 'machine' }, ...(own ? { restrictedTarget: true } : { admittedMachineRole: 'use' }),
      ...(sealedReview ? { restrictedReviewStartCodec: true } : {}),
    } });
    const admitted = own || sealedReview ? undefined : await admitRequesterAccountActionContext({ authorization, runSignIns,
      credentials: credentialsFor(accountId), serverId, serverIdentityId: homeServerIdentityId, serverHttpBaseUrl: serverUrl,
      isCurrent: async () => true });
    if (own || sealedReview) retainScopedRunSignIns(authorization, runSignIns);
    else if (!admitted) throw new Error('Missing admitted Run requester');
    let prepare: ExecutionRunTeamCredentialProviderBindingPreparer | undefined;
    runtimeFactoryMock.createExecutionRunBridgeRuntime.mockImplementation((options: {
      prepareRunTeamCredentialProviderBinding?: ExecutionRunTeamCredentialProviderBindingPreparer }) => {
      prepare = options.prepareRunTeamCredentialProviderBinding;
      return createProviderHarness({}).runtime;
    });
    // The process that would start with the opened model is outside this test; what it is handed is the result.
    const handed: Parameters<ExecutionRunTeamCredentialProviderBindingPreparer>[0][] = [];
    const manager = new ExecutionRunHostBridge({ parentProvider: TEST_BACKEND_ID, cwd: directory, machineId: 'machine',
      runtimeAccountId: 'installed', sendAcp: async () => {},
      prepareRunTeamCredentialProviderBinding: async request => { handed.push(request); throw new Error('No process starts here'); } });
    try {
      const { runId } = await manager.start({ sessionId: null, intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: own || sealedReview ? 'claude' : TEST_BACKEND_ID },
        ...(own || sealedReview ? { runnerAgentTarget: runner } : {}),
        // The lender admits two efforts and proposes the lower; this person picked the other.
        ...(sealedReview ? { sessionConfigOptionOverrides: { v: 1, updatedAt: 1, overrides: { reasoning_effort: { updatedAt: 1, value: 'high' } } } } : {}),
        teamCredentialModel: selection, permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'long_lived', ioMode: 'request_response',
        requesterExecutionAuthorization: admitted?.authorization ?? authorization,
        requesterWorkAttributionV1: { serverId, accountId, machineId: 'machine', installationId } });
      if (!prepare) throw new Error('The Run got no opener');
      const ownSignIn = start === 'a request with its own sign-in' ? createInvocationSavedSecretOperationContextV1({
        credentials: credentialsFor(accountId), serverHttpBaseUrl: serverUrl, isCurrent: async () => true,
        snapshot: admitted!.savedSecretOperationContext!.readSnapshot()! }) : undefined;
      await expect(prepare({ runId, agentId: TEST_BACKEND_ID, machineId: 'machine',
        ...(start === 'a request that names no model' ? {}
          : { selection: start.startsWith('another model') ? { ...selection, modelId: 'model-other' } : selection }),
        ...(ownSignIn ? { providerSettingsOperationContext: ownSignIn } : {}) })).rejects.toMatchObject(key === 'refused'
        ? { executionRunErrorCode: 'requester_account_context_unavailable' } : { message: 'No process starts here' });
      const [request] = handed;
      expect(handed).toHaveLength(key === 'refused' ? 0 : 1);
      expect(request?.lentDirectMaterial).toEqual(key === 'given' ? runSignIns.teamModel?.payload : undefined);
      if (ownSignIn) expect(request?.providerSettingsOperationContext).toBe(ownSignIn);
      else expect(request?.providerSettingsOperationContext?.credentials.token).toBe(own || sealedReview ? undefined : credentialsFor(accountId).token);
      // Without a sign-in the Home's own decision on this model travels with the key, with the effort this person picked.
      expect(request?.acceptedDirectSelection).toEqual(sealedReview && key === 'given' ? { agentTargetKey: selection.agentTargetKey,
        modelId: selection.modelId, directAdmission: { reasoningEffort: { allowedValues: ['low', 'high'], value: 'high' } } } : undefined);
      // The Run's stored record keeps which model was chosen, never its key.
      expect(JSON.stringify([manager.get(runId), await readRetainedExecutionRunRecord(runId)])).not.toContain('fixture-lent-key');
    } finally {
      await manager.dispose();
      await admitted?.dispose();
    }
  });

  it('finds detached Workflow peers only for the verified requester', async () => {
    runtimeFactoryMock.createExecutionRunBridgeRuntime.mockImplementation(() => ({
      ...createProviderHarness({ sendPrompt: () => {} }).runtime,
      interaction: { kind: 'retained_agent_session.v1', capabilities: { open: ['create', 'resume'], delivery: ['newTurn'], cancel: true } },
    }));
    const bridge = new ExecutionRunHostBridge({ parentProvider: TEST_BACKEND_ID, cwd: directory, machineId: 'machine',
      runtimeAccountId: 'installed', sendAcp: async () => {} });
    const requester = { serverId: 'home', accountId: 'guest', machineId: 'machine', installationId: 'install' };
    const workKey = Buffer.alloc(32, 1).toString('base64');
    const start = (title: string, accountId: string, workflowRunId?: string, guestWorkKey = workKey) => bridge.start({
      sessionId: null, intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: TEST_BACKEND_ID },
      instructions: 'Stay ready for the next turn.', modelSelection: null, permissionMode: 'read_only',
      retentionPolicy: 'ephemeral', runClass: 'long_lived', ioMode: 'request_response', display: { title },
      requesterWorkAttributionV1: { ...requester, accountId }, guestWorkKey,
      workflowRunId,
    });
    try {
      const workflow = 'workflow';
      const caller = await start('Calling Run', 'guest', workflow);
      const peer = await start('Published peer title', 'guest', workflow);
      const ended = await start('Ended peer', 'guest', workflow);
      expect(await bridge.stop(ended.runId)).toMatchObject({ ok: true });
      expect(bridge.getPublic(ended.runId)).toMatchObject({ status: 'cancelled' });
      await start('Other person’s Run', 'installed', workflow);
      await start('Same requester, different admitted work', 'guest', workflow, Buffer.alloc(32, 2).toString('base64'));
      await start('Different Workflow', 'guest', 'other-workflow');
      const standalone = await start('No admitted relation', 'guest');
      const { createExecutionRunRpcActionExecutor } = await import('@/rpc/handlers/executionRuns/dispatchExecutionRunRpcAction');
      const { registerExecutionRunActionRpcHandlers } = await import('@/rpc/handlers/executionRuns/actionRpcRegistration');
      const { RpcHandlerManager } = await import('@/api/rpc/RpcHandlerManager');
      const { SESSION_RPC_METHODS } = await import('@happier-dev/protocol/rpc/methods');
      const rpc = new RpcHandlerManager({ scopePrefix: 'machine', localMachineId: 'machine', encryptionMode: 'plain' });
      const executor = createExecutionRunRpcActionExecutor({ manager: bridge, context: {
        sessionId: null, cwd: directory, serverId: 'home', runtimeAccountId: 'installed', machineId: 'machine',
      }, isExecutionRunsEnabled: () => true, policy: { boundedTimeoutMs: null,
        reviewBoundedTimeoutMs: null, maxTurns: null, allowIoModes: new Set(['streaming', 'request_response']) } });
      registerExecutionRunActionRpcHandlers(rpc, { executor, defaultSessionId: null, machineId: 'machine', serverId: 'home' });
      const readAround = (accountId: string, includeFinished?: true, runId = caller.runId) => rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_LIST, {}, {
        localActionContext: { surface: 'agent', authority: 'account_automation', runtimeRunId: runId,
          requesterWorkAttributionV1: { ...requester, accountId }, sessionAroundRunOptions: { includeFinished } },
      });
      const visiblePeer = { name: 'Published peer title', relation: 'peer', state: 'running',
        address: { serverId: 'home', sessionId: null, machineId: 'machine', runId: peer.runId } };
      expect(await readAround('guest')).toMatchObject({ around: { entries: [visiblePeer] } });
      expect(await readAround('guest', true)).toMatchObject({ around: { entries: [
        visiblePeer, { name: 'Ended peer', relation: 'peer', state: 'cancelled', unavailable: 'This Run cannot be written to.' },
      ] } });
      expect(await readAround('guest', true, standalone.runId)).toMatchObject({ around: { entries: [] } });
      expect(await readAround('installed')).toMatchObject({ ok: false, errorCode: 'execution_run_not_found' });
    } finally {
      await bridge.dispose();
    }
  });

  it('forwards the owning Happier Session id to the runtime backend for a Session-scoped run', async () => {
    const sent = vi.fn(async () => {});
    const createdRuntimeOptions: Array<Record<string, unknown>> = [];

    const runtime = createTestExecutionRunHostRuntime({
      onSendPrompt: async () => {},
      onWaitForTurnCompletion: async () => {},
    });
    runtimeFactoryMock.createExecutionRunBridgeRuntime.mockImplementation((options: Record<string, unknown>) => {
      createdRuntimeOptions.push(options);
      return runtime as ExecutionRunHostRuntime;
    });

    const manager = new ExecutionRunHostBridge({
      parentProvider: TEST_BACKEND_ID,
      cwd: process.cwd(),
      sendAcp: sent,
      resolveRunReportPolicy: async () => ({ preset: 'important' }),
      getNowMs: () => 1_700_000_000_000,
    });

    try {
      const started = await manager.start({
        sessionId: 'happier_parent_session_1',
        intent: 'task',
        backendTarget: { kind: 'builtInAgent', agentId: TEST_BACKEND_ID },
        modelSelection: null,
        instructions: 'Return a bounded result.',
        intentInput: {
          input: { topic: 'session scope' },
          resultSchema: {
            type: 'object',
            properties: { answer: { type: 'string' } },
            required: ['answer'],
            additionalProperties: false,
          },
        },
        permissionMode: 'read_only',
        retentionPolicy: 'ephemeral',
        runClass: 'bounded',
        ioMode: 'request_response',
      });

      await manager.waitForTerminal(started.runId);

      expect(createdRuntimeOptions).toHaveLength(1);
      expect(createdRuntimeOptions[0]).toHaveProperty('happierSessionId', 'happier_parent_session_1');
      // The owning Happier Session id is the real Session scope, never the run id.
      expect(createdRuntimeOptions[0].happierSessionId).not.toBe(started.runId);
    } finally {
      await manager.dispose();
    }
  });

  it('masks a detached typed result with the Project secrets its own launch materialized, keeps declared values exact, and leaves a concurrent Run unmasked', async () => {
    // The QA shape: two common-word Project secrets, a typed result with closed choices and a free-text body.
    const answer = { choice: 'postgres', ordinal: '1', count: 1, body: 'connect postgres on replica 1 FIN-CONTROL-OK' };
    const resultContract = { kind: 'json' as const, schema: { type: 'object' as const, required: ['choice', 'ordinal', 'count', 'body'],
      properties: { choice: { enum: ['postgres', 'sqlite'] }, ordinal: { enum: ['1', '2'] }, count: { type: 'integer' as const },
        body: { type: 'string' as const, minLength: 20 } } } };
    const createRun = (projectSecrets: readonly string[]) => {
      let releases: Array<() => void> = [];
      const runtime: TestExecutionRunHostRuntime = createTestExecutionRunHostRuntime({
        // The Agent launch is where the exec owner materializes the Project environment and registers its values.
        onProvisionRuntime: () => { releases = projectSecrets.map(registerSessionTranscriptSecret); },
        onSendPrompt: async (_runtimeId, prompt) => runtime.emitMessage({ type: 'model-output',
          fullText: prompt.includes('Return the typed result') ? JSON.stringify(answer) : 'ready' } as AgentMessage),
        onWaitForTurnCompletion: async () => {},
        onDispose: () => { for (const release of releases) release(); },
      });
      return runtime;
    };
    const runtimes = [createRun(['postgres', '1']), createRun([])];
    runtimeFactoryMock.createExecutionRunBridgeRuntime.mockImplementation(() => runtimes.shift());
    const manager = new ExecutionRunHostBridge({ parentProvider: TEST_BACKEND_ID, cwd: process.cwd(), sendAcp: async () => {} });
    const start = () => manager.start({ sessionId: null, intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: TEST_BACKEND_ID },
      instructions: 'Stay ready.', permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'long_lived',
      ioMode: 'request_response' });
    try {
      const withSecrets = await start();
      const withoutSecrets = await start();
      // Each typed turn arrives later through its own Action call, outside the start that launched the Agent.
      // The start turn settles first; an exact typed turn is admitted only as a new ordinary turn.
      for (const runId of [withSecrets.runId, withoutSecrets.runId]) {
        await vi.waitFor(async () => expect(await manager.send(runId, { message: 'Return the typed result',
          localInputId: `typed-${runId}`, resultContract })).toEqual({ ok: true }));
      }
      const readResult = async (runId: string) => {
        await vi.waitFor(() => expect(manager.get(runId)?.inputTurns?.last?.state).toBe('completed'));
        return manager.get(runId)!.inputTurns!.last!.result;
      };
      const masked = await readResult(withSecrets.runId);
      expect(masked).toEqual({ kind: 'json', value: { choice: 'postgres', ordinal: '1', count: 1,
        body: `connect ${TRANSCRIPT_SECRET_REDACTED} on replica ${TRANSCRIPT_SECRET_REDACTED} FIN-CONTROL-OK` } });
      const value = masked?.kind === 'json' ? masked.value : null;
      const choice = { kind: 'result', producer: { blockId: 'step', scope: { kind: 'current' } }, path: ['choice'] } satisfies WorkflowValueReference;
      await expect(evaluateWorkflowCondition({ kind: 'compare', operator: 'eq', left: choice, right: { kind: 'literal', value: 'postgres' } },
        { inputs: {}, resolveResult: async () => value, resolveWorkspace: async () => { throw new Error('Unexpected Workspace reference'); } })).resolves.toBe(true);
      // Another Run in the same host (another Account's, possibly) is neither masked nor probed with these values.
      expect(await readResult(withoutSecrets.runId)).toEqual({ kind: 'json', value: answer });
    } finally {
      await manager.dispose();
    }
  });

  describe('detached Run secret scope lifetime and sources', () => {
    const openResult = { kind: 'json' as const, schema: { type: 'object' as const, required: ['mode', 'body'],
      properties: { mode: { type: 'string' as const }, body: { type: 'string' as const } } } };
    const startRun = (manager: ExecutionRunHostBridge) => manager.start({ sessionId: null, intent: 'agent',
      backendTarget: { kind: 'builtInAgent', agentId: TEST_BACKEND_ID }, instructions: 'Stay ready.', permissionMode: 'read_only',
      retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response' });
    const sendTyped = async (manager: ExecutionRunHostBridge, runId: string) => {
      await vi.waitFor(async () => expect(await manager.send(runId, { message: 'Return the typed result',
        localInputId: `typed-${runId}`, resultContract: openResult })).toEqual({ ok: true }));
      await vi.waitFor(() => expect(manager.get(runId)?.inputTurns?.last?.state).toBe('completed'));
      return manager.get(runId)!.inputTurns!.last!.result;
    };

    it('masks a Connected Account credential its launch materialized and keeps the collector-excluded metadata exact', async () => {
      // The Providers collector decides which credential values are secret; `native`, `Bearer` and ids are not.
      const registered = createConnectedAccountCredentialRedaction({
        mode: { id: 'device', kind: 'oauthDeviceCode', title: 'Sign in', scopes: [], outcomeReconciliation: 'none' } as never,
        credential: { v: 1, values: { accessToken: 'muse-access-secret', credentialMode: 'native', tokenType: 'Bearer', providerAccountId: 'acct-1' } },
        configuration: {},
      }).readSecretValues();
      let releases: Array<() => void> = [];
      const runtime: TestExecutionRunHostRuntime = createTestExecutionRunHostRuntime({
        onProvisionRuntime: () => { releases = registered.map(registerSessionTranscriptSecret); },
        onSendPrompt: async (_runtimeId, prompt) => runtime.emitMessage({ type: 'model-output', fullText: prompt.includes('Return the typed result')
          ? JSON.stringify({ mode: 'native', body: 'sent muse-access-secret as Bearer for acct-1' }) : 'ready' } as AgentMessage),
        onWaitForTurnCompletion: async () => {},
        onDispose: () => { for (const release of releases) release(); },
      });
      runtimeFactoryMock.createExecutionRunBridgeRuntime.mockReturnValue(runtime);
      const manager = new ExecutionRunHostBridge({ parentProvider: TEST_BACKEND_ID, cwd: process.cwd(), sendAcp: async () => {} });
      try {
        const started = await startRun(manager);
        expect(await sendTyped(manager, started.runId)).toEqual({ kind: 'json',
          value: { mode: 'native', body: `sent ${TRANSCRIPT_SECRET_REDACTED} as Bearer for acct-1` } });
      } finally { await manager.dispose(); }
    });

    it('still masks a result decoded after the launch that materialized the secret was released', async () => {
      // A per-turn Agent process can exit (its launch released) before the completion loop decodes the turn.
      let releases: Array<() => void> = [];
      const runtime: TestExecutionRunHostRuntime = createTestExecutionRunHostRuntime({
        onProvisionRuntime: () => { releases = ['launch-secret-value'].map(registerSessionTranscriptSecret); },
        onSendPrompt: async (_runtimeId, prompt) => runtime.emitMessage({ type: 'model-output', fullText: prompt.includes('Return the typed result')
          ? JSON.stringify({ mode: 'open', body: 'echo launch-secret-value' }) : 'ready' } as AgentMessage),
        onWaitForTurnCompletion: async () => { for (const release of releases) release(); },
      });
      runtimeFactoryMock.createExecutionRunBridgeRuntime.mockReturnValue(runtime);
      const manager = new ExecutionRunHostBridge({ parentProvider: TEST_BACKEND_ID, cwd: process.cwd(), sendAcp: async () => {} });
      try {
        const started = await startRun(manager);
        expect(await sendTyped(manager, started.runId)).toEqual({ kind: 'json',
          value: { mode: 'open', body: `echo ${TRANSCRIPT_SECRET_REDACTED}` } });
      } finally { await manager.dispose(); }
    });

    it.each([
      { case: 'a registered value', secrets: ['postgres'] },
      { case: 'no registered values', secrets: [] },
    ])('releases a detached approval answered outside the Run operation once, with $case, storing every grant in its masked form', async ({ secrets }) => {
      let state: AgentState = {};
      const store = new AgentStateRequestStore({ logPrefix: '[test]', target: { scopeId: 'detached-approval', readState: () => state,
        updateState: async update => { state = update(state); } } });
      const command = 'psql postgres -c "select 1"';
      const grant = { allowedTools: ['Bash(psql postgres:*)'], execPolicyAmendment: { command: ['psql', 'postgres'] },
        updatedPermissions: [{ type: 'addRules', behavior: 'allow', destination: 'session', rules: [{ toolName: 'Bash', ruleContent: 'psql postgres:*' }] }] };
      const offer = { requirementId: 'occurrence', source: 'test-agent', choices: [{ id: 'session', label: 'Allow psql for this Run',
        decision: 'approved_for_session' as const, scope: 'session' as const, response: { approved: true, ...grant } }] };
      // The Agent harness boundary: the Agent's own session rules hold what it was granted.
      const sessionRules: string[] = []; const granted: unknown[] = []; let asks = 0;
      let requestId = ''; let finishTurn: (() => void) | undefined;
      runtimeFactoryMock.createExecutionRunBridgeRuntime.mockImplementation((options: { getPermissionRequestStore?: ExecutionRunPermissionRequestStoreProvider;
        controllerOccurrenceId: string; runId: string; callId: string; sidechainId: string; backendId: string }) => {
        const envelope = buildExecutionRunPermissionRequestEnvelope({ sessionId: null, runId: options.runId, callId: options.callId,
          sidechainId: options.sidechainId, backendId: options.backendId, runtimeKind: 'native_agent_session', controllerOccurrenceId: options.controllerOccurrenceId,
          providerRequestId: 'native-bash', permissionMode: 'default', providerPayload: { command }, toolName: 'Bash', reason: 'Run psql' });
        requestId = buildRunScopedExecutionPermissionRequestId({ runId: options.runId, controllerOccurrenceId: options.controllerOccurrenceId, providerRequestId: 'native-bash' });
        // The production detached permission owner holds the live raw offer and delivers from it.
        const handler = createExecutionRunPermissionHandler({ permissionMode: 'default', backendId: options.backendId,
          getPermissionRequestStore: () => options.getPermissionRequestStore?.() ?? null,
          publishPendingRequest: async request => {
            const currentStore = options.getPermissionRequestStore?.();
            if (!currentStore?.publishRequestAndWait) throw new Error('Missing exact Run input store');
            await currentStore.publishRequestAndWait({ ...request, createdAt: 1, responseTarget: envelope.responseTarget });
          } });
        const runCommand = async () => {
          if (sessionRules.includes('Bash(psql postgres:*)')) return;
          asks += 1;
          const result = await handler.handleToolCall(requestId, 'Bash', { command }, { nativeChoices: offer, source: 'test-agent' });
          granted.push(result);
          sessionRules.push(...result.allowedTools ?? []);
        };
        return createTestExecutionRunHostRuntime({
          // The exec owner registers the Project environment it materialized for this launch.
          onProvisionRuntime: () => { for (const secret of secrets) registerSessionTranscriptSecret(secret); },
          onSendPrompt: async () => { void runCommand().then(runCommand); },
          onRespondToPermission: async (_providerRequestId, _approved, response) => {
            const outcome = response === undefined ? null : await handler.respondToPermissionRequest(requestId, response);
            return outcome !== null && outcome !== false ? { delivered: true } : { delivered: false, reason: 'unknown_request' };
          },
          onWaitForTurnCompletion: async () => await new Promise<void>(resolve => { finishTurn = resolve; }) });
      });
      const manager = new ExecutionRunHostBridge({ parentProvider: TEST_BACKEND_ID, cwd: process.cwd(), sendAcp: async () => {} });
      try {
        const started = await manager.start({ sessionId: null, intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: TEST_BACKEND_ID },
          instructions: 'Query the database', localInputId: 'approval-input', permissionMode: 'default',
          retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response', getPermissionRequestStore: () => store });
        await vi.waitFor(() => expect(state.requests?.[requestId]).toBeDefined());
        if (secrets.length) expect(JSON.stringify(state.requests?.[requestId])).not.toContain('postgres');
        else expect(state.requests?.[requestId]?.nativeChoices).toEqual(offer);
        // The person's answer arrives through its own Action call, outside every Run operation.
        expect(await manager.completePermissionRequest(started.runId, { requestId,
          nativeChoice: { requirementId: 'occurrence', choiceId: 'session' } })).toEqual({ ok: true });
        // The Agent is released exactly once, with the working (raw) grant, and its second identical call needs no answer.
        await vi.waitFor(() => expect(granted).toHaveLength(1));
        expect(granted).toEqual([expect.objectContaining({ decision: 'approved_for_session', ...grant })]);
        await new Promise(resolve => setImmediate(resolve));
        expect(asks).toBe(1);
        const completed = state.completedRequests?.[requestId] ?? null;
        if (secrets.length) {
          // Every stored copy (top-level grants and the embedded offer) takes the masked form.
          expect(JSON.stringify(completed)).not.toContain('postgres');
          expect(completed).toMatchObject({ status: 'approved', arguments: { command: `psql ${TRANSCRIPT_SECRET_REDACTED} -c "select 1"` },
            allowedTools: [`Bash(psql ${TRANSCRIPT_SECRET_REDACTED}:*)`], execPolicyAmendment: { command: ['psql', TRANSCRIPT_SECRET_REDACTED] },
            updatedPermissions: [{ rules: [{ toolName: 'Bash', ruleContent: `psql ${TRANSCRIPT_SECRET_REDACTED}:*` }] }] });
          expect(completed?.nativeChoices?.choices[0]?.response).toMatchObject({
            allowedTools: [`Bash(psql ${TRANSCRIPT_SECRET_REDACTED}:*)`], execPolicyAmendment: { command: ['psql', TRANSCRIPT_SECRET_REDACTED] } });
        } else {
          expect(completed).toMatchObject({ status: 'approved', arguments: { command }, ...grant, nativeChoices: offer });
        }
      } finally { finishTurn?.(); await manager.dispose(); }
    });

    it('settles an ended provider runtime with its failure code and keeps raw diagnostics private', async () => {
      const listeners = new Set<(event: ExecutionRunHostRuntimeEvent) => void>();
      const onSendPrompt = vi.fn(async () => {});
      const runtime = {
        ...createTestExecutionRunHostRuntime({
          onProvisionRuntime: () => { registerSessionTranscriptSecret('ended-secret-value'); },
          onSendPrompt,
          onWaitForTurnCompletion: async () => {},
        }),
        subscribeRuntimeEvents: (listener: (event: ExecutionRunHostRuntimeEvent) => void) => {
          listeners.add(listener);
          return () => { listeners.delete(listener); };
        },
      };
      runtimeFactoryMock.createExecutionRunBridgeRuntime.mockReturnValue(runtime);
      const manager = new ExecutionRunHostBridge({ parentProvider: TEST_BACKEND_ID, cwd: process.cwd(), sendAcp: async () => {} });
      try {
        const started = await startRun(manager);
        await vi.waitFor(() => expect(onSendPrompt).toHaveBeenCalled());
        // Delivered from this test's own context to every listener, as a provider process exit is.
        for (const listener of listeners) {
          listener({ kind: 'runtime-ended', sessionId: 'native', sequence: 1, emittedAtMs: 1, cause: 'processExited', retryable: false,
            diagnostic: { code: 'provider_ended', severity: 'error', message: 'provider rejected ended-secret-value' } });
        }
        await vi.waitFor(() => expect(manager.get(started.runId)).toMatchObject({
          status: 'failed', error: { code: 'provider_ended' },
        }));
        const stored = JSON.stringify(manager.get(started.runId));
        expect(stored).not.toContain('ended-secret-value');
      } finally { await manager.dispose(); }
    });
  });
});
