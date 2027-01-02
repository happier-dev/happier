import { logger } from '@/ui/logger';
import { withExecutionRunStartFailureDetails } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { refuseAgentActionWithoutRequesterSignInV1 } from '@happier-dev/protocol/auth/restrictedMachineCredentialScope';
import { describeExecutionRunProtocolV2 } from '@/session/actions/cliActionDeps/preflight';
import { createTestWorkflowCoordinator as createWorkflowCoordinator } from './workflowCoordinator.testkit';
import { decodeExecutionRunProfileResult, type ExecutionRunProfileResultContract } from '@happier-dev/protocol/execution/runs/resultContract';
import axios from 'axios';
import { io } from 'socket.io-client';
import tweetnacl from 'tweetnacl';
import { createAccountEncryptionCurrentnessFixture, createAccountEncryptionCurrentnessRequestFixture } from '@/testkit/backends/sessionFixtures';
import { bindApiSessionSocketMock, createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { QualifiedConnectedAccountGroupResponseV4Schema, readActiveConnectedAccountPoolMemberV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { ConnectedServiceBindingsV2Schema } from '@happier-dev/protocol/connect/connectedServiceBindings';
import { TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1, TeamCredentialResourceDiscoverInputV1Schema, TeamCredentialResourceDiscoveryPageV1Schema } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { teamCredentialRefusalCodeV1 } from '@happier-dev/protocol/teams/credentials/sessionBindingRejectionV1';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ExecutionRunStartCliInputSchema, bindExecutionRunStartCliInput } from '@happier-dev/protocol/actions/specs/executionRunCli';
import { ActionsSettingsV1Schema, AutomationRunCauseSchema, buildBackendTargetKeyV2, createActionExecutor, DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1, type ActionExecutorDeps } from '@happier-dev/protocol';
import { projectExecutionRunError } from '@/agent/runtime/bridges/executionRun/errors';
import { readExecutionRunWorkflowObservationSink, type ExecutionRunWorkflowObservationSink } from '@/agent/runtime/bridges/executionRun/executionRunWorkflowObservation';
import { deriveExecutionRunIdFromActionRequestId } from '@/agent/runtime/bridges/executionRun/startExecutionRun';
import { SessionTeamCredentialBindingRejectedError } from '@/api/session/sessionCreationInitialAccess';
import { ProjectSessionDefaultsContextSelectionV1Schema } from '@happier-dev/protocol/projects/projectSessionDefaultsSelectionV1';
import { ExecutionRunStartAdmissionRequestSchema } from '@happier-dev/protocol/execution/runs/startRequest';
import { ExecutionRunStartActionRequestSchema } from '@happier-dev/protocol/actions/specs/executionRuns';
import { EXECUTION_RUN_TASK_INSTRUCTIONS_MAX_CHARS, ExecutionRunSendRequestSchema } from '@happier-dev/protocol/execution/runs/index';
import { EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID } from '@happier-dev/protocol/actions/approvalProfiles';
import { bindApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { decideApprovalRequestTransition } from '@happier-dev/protocol/approvals/approvalRequestTransition';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { createWorkflowRunActionOwner } from '@/session/actions/workflowRunActions';
import { createWorkflowRunStorageTestkit } from './workflowRunStorage.testkit';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { createRpcCallError, RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import * as permissionPrivilege from '@happier-dev/protocol/actions/permissionPrivilege';

import {
  materializeWorkflowAcceptedSnapshotV1,
  openWorkflowAcceptedSnapshotStoredEnvelopeV1,
  parseWorkflowStoredContentEnvelopeV1,
  WorkflowRunStartRequestV1Schema,
  projectWorkflowRetainedRuntimeSelectionV1,
  prepareWorkflowRunStartV1,
  WorkflowDefinitionV1Schema,
  validateWorkflowDefinition,
  WorkflowProgressEnvelopeV1Schema,
  type WorkflowStepExecutionSelection,
  type WorkflowDefinitionV1,
} from '@happier-dev/protocol/workflows';
import { bindHeldWorkflowRun, type StoredCredentials } from '@/persistence';
import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';

import {  workflowInvocationKey, WORKFLOW_CANCEL_REQUESTED_ABORT_REASON, WorkflowRuntimeInterruption, type WorkflowActionExecutor, type WorkflowStepExecutor } from './coordinator';
import { createInMemoryWorkflowCoordinatorStore } from './workflowCoordinator.testkit';
import { readHeldWorkflowStepInteraction } from './heldStepInteraction';
import { buildWorkflowActionContext } from './workflowActionContext';
import { createWorkflowRunMachineTransport } from './workflowMachineTransport';
import { readWorkflowRunConsents } from './workflowActionAdmission';
import { bindPressedRestrictedStartToCredentials } from './restrictedWorkflowRunClaimPlaintext';
import { resolveApprovalRequesterConfirmationV1 } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { ApprovalRequestV2Schema, type ApprovalRequestV2 } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { createWorkflowProducerBinding } from './workflowScopeBinding';
import { createCoordinatorWorkspaceResolver } from './resolveWorkflowWorkspace';
import { createGitWorkflowWorkspaceTestDependencies } from './workflowWorkspace.testkit';
import { createCliActionExecutorHarness } from '@/session/actions/createCliActionExecutorHarness';
import { createSnapshotActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';
import { createWithheldRequesterAccountSettings, rememberRequesterActionChoices } from '@/settings/accountSettings/withheldRequesterAccountSettings';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import {
  createWorkflowDetachedExecutionRunStepExecutor,
  createWorkflowStepExecutorDispatcher,
  prepareWorkflowDetachedExecutionRunStep,
} from './executionRunStepExecutor';

vi.mock('socket.io-client', { spy: true });

const CLAUDE_TARGET = {
  kind: 'agent' as const,
  identity: { pluginId: 'happier.agent.claude', localId: 'claude' },
};

const buildActionContext = () => ({
  surface: 'agent' as const,
  authority: 'account_automation' as const,
  callerPermissionMode: 'workspace_write',
  causalPermissionAuthority: {
    kind: 'admittedSessionInputV1' as const,
    admittedPermissionCeiling: 'workspace_write' as const,
  },
});

function isActionInput(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireActionInput(value: unknown): Record<string, unknown> {
  if (isActionInput(value)) return value;
  throw new Error('expected Action input object');
}

function completedRun(runId: string, localInputId: string, value: unknown) {
  return {
    run: {
      runId,
      callId: `call-${runId}`,
      sidechainId: `sidechain-${runId}`,
      intent: 'agent',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      permissionMode: 'workspace_write',
      retentionPolicy: 'resumable',
      runClass: 'long_lived',
      ioMode: 'request_response',
      status: 'running',
      startedAtMs: 1,
      inputTurns: {
        occurrenceId: `occurrence-${runId}`,
        last: {
          turnId: `turn-${localInputId}`,
          inputIds: [localInputId],
          state: 'completed',
          result: { kind: typeof value === 'string' ? 'text' : 'json', value },
        },
      },
    },
  };
}

function activeRun(runId: string, localInputId: string) {
  const { run } = completedRun(runId, localInputId, 'unused');
  return {
    run: {
      ...run,
      inputTurns: {
        occurrenceId: `occurrence-${runId}`,
        current: { turnId: `turn-${localInputId}`, inputIds: [localInputId], state: 'active' },
      },
    },
  };
}

function baseParams(overrides: Record<string, unknown> = {}) {
  return {
    runId: 'workflow-1',
    step: {
      kind: 'step',
      id: 'implement',
      document: { text: 'Implement it', references: [], attachments: [] },
      input: [],
      result: { kind: 'json', schema: { type: 'object' } },
    },
    invocation: {
      kind: 'happier.workflow-progress.v1',
      invocationPath: { blockId: 'implement', scope: [] },
      blockKind: 'step',
      attempt: '0',
      logicalInvocationRecordId: 'invocation-1',
    },
    input: { text: 'Implement it', references: [], attachments: [], values: [] },
    executionTarget: { kind: 'detached_run' },
    execution: {
      agentTarget: CLAUDE_TARGET,
      permissionMode: 'safe-yolo',
      modelSelection: {
        v: 1,
        updatedAt: 1,
        ref: {
          agentTargetKey: buildBackendTargetKeyV2(CLAUDE_TARGET),
          providerConnectionId: null,
          modelId: 'sonnet',
        },
      },
      sessionConfigOptionOverrides: {
        v: 1,
        updatedAt: 1,
        overrides: { effort: { value: 'high', updatedAt: 1 } },
      },
      capabilitySelection: { mcp: {
        v: 1,
        managedServersEnabled: true,
        forceIncludeServerIds: ['repo'],
        forceExcludeServerIds: [],
      } },
      connectedServices: { v: 2, bindingsByServiceId: {} },
      acpSessionModeId: 'plan',
      runtimeDescriptorV1: {
        v: 1,
        agentId: 'happier.agent.claude/claude',
        agent: { backendMode: 'acp' },
      },
      conversation: { kind: 'shared_run' },
    } satisfies WorkflowStepExecutionSelection,
    workspace: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' },
    authorization: { admittedPermissionCeiling: 'safe-yolo', principal: { kind: 'host' } },
    beforeInputAdmission: async () => {},
    producerBinding: createWorkflowProducerBinding({ runId: 'workflow-1', store: createInMemoryWorkflowCoordinatorStore(), frame: { blocks: [], scope: [] } }),
    onInputAccepted: vi.fn(async () => {}),
    ...overrides,
  } satisfies Parameters<WorkflowStepExecutor>[0];
}

describe('workflow detached Execution Run step executor', () => {
  it.each([
    { name: 'gateway unavailable', status: 503, recover: true },
    { name: 'connection refused', networkCode: 'ECONNREFUSED', recover: true },
    { name: 'timed out', networkCode: 'ETIMEDOUT', recover: true },
    { name: 'daemon interruption during the wait', status: 503, stop: true },
    { name: 'sign-in required', status: 401 },
    { name: 'access withdrawn', status: 403 },
    { name: 'account missing', status: 404 },
    { name: 'access withdrawn during the wait', status: 503, recover: true, withdrawn: true },
  ])('settles native launch when Home is $name', async scenario => {
    vi.useFakeTimers();
    try {
      const quit = new AbortController();
      const checkpoint = vi.fn(async () => {});
      const started = Promise.withResolvers<void>();
      const inputAdmission = vi.fn();
      let unavailable = true;
      let localInputId = '';
      const execute = createWorkflowDetachedExecutionRunStepExecutor({
        workDepth: 0, buildActionContext, resolveSharedRunConversation: async () => null,
        resolveProducerConversation: async () => null,
        actionExecutor: { execute: async (actionId, input, context) => {
          if (actionId === 'execution.run.get') {
            return { ok: true, result: completedRun('native-run', localInputId, { answer: 'done' }) };
          }
          if (actionId !== 'execution.run.start') throw new Error(`Unexpected action ${actionId}`);
          started.resolve();
          if (unavailable || scenario.withdrawn) {
            return { ok: false, errorCode: 'connected_services_default_unavailable', error: 'Connected Account unavailable',
              details: withExecutionRunStartFailureDetails(undefined, 'noRunCreated'), failureCause: { phase: 'session.home.read', errorClass: 'Error',
                httpStatus: unavailable ? scenario.status ?? null : 403, errorCode: scenario.networkCode ?? null } };
          }
          await readExecutionRunWorkflowObservationSink(context?.executionRunWorkflowObservationSink)?.beforeInputAdmission?.();
          localInputId = String(requireActionInput(input).localInputId);
          inputAdmission();
          return { ok: true, result: { runId: 'native-run', callId: 'call-native-run', sidechainId: 'sidechain-native-run' } };
        } },
      });
      const result = execute(baseParams({ signal: quit.signal, beforeInputAdmission: checkpoint }));
      const settled = vi.fn();
      void result.then(settled, settled);
      await started.promise;
      if (scenario.stop || scenario.recover) {
        await vi.advanceTimersByTimeAsync(120_000);
        expect(settled).toHaveBeenCalledTimes(0);
        expect(inputAdmission).toHaveBeenCalledTimes(0);
        expect(checkpoint).toHaveBeenCalledTimes(0);
      }
      if (scenario.stop) {
        const reason = new WorkflowRuntimeInterruption();
        quit.abort(reason);
        await expect(result).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
      } else {
        unavailable = false;
        if (scenario.recover) await vi.advanceTimersByTimeAsync(10_000);
        if (scenario.recover && !scenario.withdrawn) {
          await expect(result).resolves.toMatchObject({ kind: 'completed', result: { answer: 'done' } });
        } else {
          await expect(result).resolves.toMatchObject({ code: 'connected_services_default_unavailable' });
        }
      }
      expect(inputAdmission).toHaveBeenCalledTimes(scenario.recover && !scenario.withdrawn ? 1 : 0);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['inline', 'inline with External / Restricted', 'inline with an Account Ask', 'run again unchanged', 'run again with recorded targets', 'run again', 'run again with Action',
    'saved reference', 'combined start'] as const)(
    'executes the stored Workflow after its owner answers a start request (%s)', async source => {
    const matchingReplay = source === 'run again unchanged' || source === 'run again with recorded targets';
    const differentReplay = source === 'run again' || source === 'run again with Action';
    const replay = matchingReplay || differentReplay;
    const combined = source === 'combined start';
    const actionFirst = source === 'run again with Action';
    const reviewedRestricted = source === 'inline with External / Restricted' || source === 'inline with an Account Ask';
    const accountAsksToStart = source === 'inline with an Account Ask';
    const runsWithoutQuestion = source === 'inline' || (reviewedRestricted && !accountAsksToStart) || matchingReplay;
    const params = baseParams();
    const accountId = 'account-1';
    const codeProfileId = 'routine-work';
    const profileId = reviewedRestricted ? EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID : codeProfileId;
    const runId = '22222222-2222-4222-8222-222222222222';
    const previousRunId = '33333333-3333-4333-8333-333333333333';
    const workspace = { ...params.workspace, directory: process.cwd(), checkoutRootPath: process.cwd() };
    const agent = {
      ...params.step,
      execution: { approvalProfileId: profileId, conversation: { kind: 'fresh' } },
    };
    const code = {
      kind: 'code', id: 'answer', execution: { approvalProfileId: codeProfileId },
      code: 'return { outcome: "continue", data: 42 };', timeoutMs: 10_000, input: [],
    };
    const listing = { kind: 'action', id: 'list-machines', actionId: 'machines.list', input: {}, execution: { approvalProfileId: profileId } };
    const first = { ...agent, id: 'first-agent', document: { text: 'Read the old report', references: [], attachments: [] } };
    const definition = WorkflowDefinitionV1Schema.parse({
      version: 1, defaults: { agentTarget: CLAUDE_TARGET },
      blocks: [
        ...(actionFirst ? [listing] : combined ? [{ ...listing, execution: {} }] : []),
        first, { ...agent, id: 'second-agent' }, code,
        ...(differentReplay && !actionFirst ? [listing] : []),
      ],
      finalOutput: { kind: 'result', producer: { blockId: code.id, scope: { kind: 'current' } }, path: [] },
    });
    const savedSource = { kind: 'saved' as const, definitionId: '11111111-1111-4111-8111-111111111111',
      revision: { headerVersion: 1, bodyVersion: 1 } };
    const storage = createWorkflowRunStorageTestkit({ runId, machineId: workspace.machineId, origin: { kind: 'direct' } });
    const previous = createWorkflowRunStorageTestkit({ runId: previousRunId, machineId: workspace.machineId, origin: { kind: 'direct' } });
    const caller = { kind: 'session' as const, sessionId: 'origin', starterDepth: 0, turnDepth: 0 };
    const resolveAgentStartContext: NonNullable<ActionExecutorDeps['resolveAgentStartContext']> = async () => ({
        caller, baseline: { machineId: workspace.machineId, directory: workspace.directory, configuration: {
          agentTarget: CLAUDE_TARGET, permissionMode: 'default' } },
        workDepthLimit: 8, callerPermissionCeiling: 'safe-yolo', roles: {}, ledSubtreeSessionIds: [],
      });
    const owner = createWorkflowRunActionOwner({
      storage: { execute: (operation, options) => (operation.runId === previousRunId ? previous : storage).execute(operation, options) },
      resolveAccountId: async () => accountId,
      definitions: { get: async () => ({ ...savedSource, definition,
        savedBy: { kind: 'agent', accountId, sessionId: 'origin' }, metadata: { title: 'Reports' } }) },
      resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: workspace } }),
      resolveRunReportPolicy: async () => ({ preset: 'important' }),
      resolveAgentStartContext,
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true,
        readActionContract: async () => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec('machines.list'))) } }),
    });
    const requestId = 'start';
    const target = { kind: 'machine', machineId: workspace.machineId,
      project: { machineId: workspace.machineId, directory: workspace.directory } } as const;
    const person = { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' },
      runtimeAccountId: accountId, serverId: 'home', serverIdentityId: 'home',
      externalActionTarget: target, callerPermissionMode: 'safe-yolo' } as const;
    function openStart(runId: string, stored: ReturnType<typeof createWorkflowRunStorageTestkit>) {
      const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
        binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId },
        envelope: parseWorkflowStoredContentEnvelopeV1(stored.acceptedEnvelope()) });
      if (opened.kind !== 'available') throw new Error('Expected the accepted Run');
      return opened.content;
    }
    let submittedDefinition = definition;
    if (replay) {
      await owner.execute({ actionId: 'workflow.run.start', context: person,
        input: WorkflowRunStartRequestV1Schema.parse({ runId: previousRunId,
          executionTarget: { kind: 'detached_run' }, source: { kind: 'inline', definition } }) });
      if (source === 'run again with recorded targets') {
        const acceptedContext = openStart(previousRunId, previous);
        submittedDefinition = prepareWorkflowRunStartV1({ definition: acceptedContext.authoredDefinition, acceptedContext }).definition;
        expect(submittedDefinition).not.toEqual(acceptedContext.authoredDefinition);
      } else if (differentReplay) {
        submittedDefinition = { ...definition, blocks: definition.blocks.map(block => block.kind === 'step' && block.id === first.id
          ? { ...block, document: { ...block.document, text: 'Read the new report' } } : block) };
      }
    }
    const proposed = WorkflowRunStartRequestV1Schema.parse({
      runId, executionTarget: { kind: 'detached_run' },
      source: source === 'saved reference' ? savedSource : { kind: 'inline', definition: submittedDefinition,
        ...(replay ? { replay: { runId: previousRunId } } : {}) },
    });
    const startAction = combined ? 'machines.setup.apply' : 'workflow.run.start';
    const setup = getActionSpec('machines.setup.apply').inputSchema.parse({
      homeId: 'home', machineId: workspace.machineId,
      targets: [{ homeId: 'home', machineId: workspace.machineId, desiredRevision: 0,
        recipePlans: [], sources: [{ kind: 'direct', setup: {} }] }],
    });
    let startApproval: ApprovalRequestV2 | null = null;
    const startActions = createActionExecutor({
      prepareHostReviewedChildren: request => request.actionId === 'workflow.run.start'
        ? owner.prepareStartApproval({ actionId: request.actionId, context: request.context,
          input: WorkflowRunStartRequestV1Schema.parse(request.input) }, {}) : Promise.resolve(null),
      machineSetupApply: async ({ input, context }) => {
        await owner.startCombined({
          parent: { actionId: 'machines.setup.apply', input }, start: proposed, context, orchestrationTarget: workspace,
        });
        return { operationId: 'setup-operation', runId };
      },
      approvalsCreate: async ({ request }) => { startApproval = ApprovalRequestV2Schema.parse(request); return { artifactId: 'start-approval' }; },
      approvalsGet: async () => startApproval,
      approvalsUpdate: async ({ request, expectedStatus }) => {
        if (!startApproval) throw new Error('Expected the start approval');
        const next = ApprovalRequestV2Schema.parse(request);
        const transition = decideApprovalRequestTransition(startApproval, next, { expectedStatus });
        if (!transition.ok) return transition;
        startApproval = next;
        return { ok: true };
      },
      sessionSendMessage: async ({ localId }) => ({ status: 'accepted', localId }),
      isApprovalExecutionOriginCurrent: async () => true,
      resolveAgentStartContext,
    });
    const requested = await startActions.execute(startAction, combined ? setup : proposed, {
      ...person, surface: 'agent', authority: 'account_automation', actionCaller: caller, defaultSessionId: 'origin',
      actionRequestId: requestId, actionRequestAttributionV1: { requestRef: requestId, requester: { serverId: 'home', accountId },
        persona: { serverId: 'home', sessionId: 'origin' }, origin: null },
      actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, actions: {
        [startAction]: { approvalRequiredSurfaces: ['agent'] },
      } }),
    });
    expect(requested, JSON.stringify(requested)).toMatchObject({ ok: true });
    expect(startApproval).toMatchObject({ status: 'open', actionId: startAction });
    if (reviewedRestricted) {
      expect(startApproval).toMatchObject({ actionArgs: { source: { definition: { blocks: [
        expect.objectContaining({ id: first.id, execution: expect.objectContaining({ approvalProfileId: profileId }) }),
        expect.anything(), expect.anything(),
      ] } } } });
    }
    expect(storage.acceptedEnvelope()).toBeNull();
    const settled = await startActions.execute('approval.request.decide', { artifactId: 'start-approval', decision: 'approve' }, person);
    expect(settled, JSON.stringify(settled)).toMatchObject({ ok: true, result: { status: 'executed',
      execution: { ok: true, result: combined ? { runId } : { admission: 'created' } } } });
    const snapshot = openStart(runId, storage);
    expect(snapshot.authoredDefinition.blocks.find(block => block.id === first.id)).toMatchObject({ document: first.document });
    if (reviewedRestricted) {
      expect(snapshot.materializedLeaves).toContainEqual(expect.objectContaining({
        blockId: first.id, selection: expect.objectContaining({ approvalProfileId: profileId }), approvalProfileSource: 'step',
      }));
      expect(snapshot.origin?.startApprovedBy).toEqual({ accountId });
    }
    if (differentReplay || combined) {
      expect(snapshot.approvedOperation).toMatchObject({ parent: { actionId: startAction },
        steps: [{ actionId: 'machines.list', input: {} }] });
    } else {
      expect(snapshot.approvedOperation).toBeUndefined();
    }

    const consents = readWorkflowRunConsents(storage.run(), snapshot);
    if (combined) {
      expect(consents).toContainEqual(snapshot.approvedOperation);
      expect(consents).toContainEqual(expect.objectContaining({ parent: { actionId: 'workflow.run.start', input: {} },
        steps: expect.arrayContaining([expect.objectContaining({ actionId: 'machines.list' })]) }));
    }
    const approvals: ApprovalRequestV2[] = [];
    const starts = new Map<string, Readonly<{ localInputId: string; approvalProfileId?: string | null }>>();
    const profile = { id: codeProfileId, name: 'Routine work', actions: {} };
    let ranListing = false;
    const executor = createActionExecutor({
      readApprovedOperation: async () => consents[0] ?? null,
      machinesList: async () => {
        ranListing = true;
        return { items: [] };
      },
      readApprovalProfile: id => bindApprovalProfileV1([{ id: codeProfileId, profile }], id),
      approvalsCreate: async ({ request }) => { approvals.push(ApprovalRequestV2Schema.parse(request)); return { artifactId: 'profile-review' }; },
      approvalsGet: async () => approvals.at(-1) ?? null,
      executionRunCheckProtocolV2: async () => ({ ok: true, exactMachineId: workspace.machineId }),
      executionRunStart: async (_sessionId, request) => {
        const runId = `native-${starts.size + 1}`;
        starts.set(runId, { localInputId: String(request.localInputId), approvalProfileId: request.approvalProfileId });
        return { runId, callId: `call-${runId}`, sidechainId: `sidechain-${runId}` };
      },
      executionRunGet: async (_sessionId, { runId }) => completedRun(runId, starts.get(runId)!.localInputId, { done: true }),
    });
    const buildContext: WorkflowActionExecutor['buildContext'] = async execution => ({
      ...buildWorkflowActionContext(execution), serverId: 'home', serverIdentityId: 'home',
      runtimeAccountId: accountId, defaultSessionId: 'origin',
      actionsSettings: ActionsSettingsV1Schema.parse({ v: 1,
        ...(accountAsksToStart ? { actions: { 'execution.run.start': { approvalRequiredSurfaces: ['agent'] } } } : {}),
        ...(matchingReplay ? {} : { approvalWaivedSurfaces: {
          'machines.command.run': ['agent'], ...(!reviewedRestricted ? { 'execution.run.start': ['agent'] } : {}),
        } }),
      }),
    });
    const executeStep = createWorkflowDetachedExecutionRunStepExecutor({
      actionExecutor: executor, buildActionContext: buildContext, workDepth: 0,
      resolveSharedRunConversation: async () => null, resolveProducerConversation: async () => null,
    });
    const coordinator = createWorkflowCoordinator({
      store: createInMemoryWorkflowCoordinatorStore(), executeStep,
      resolveWorkspace: async () => ({ ok: true, workspace }),
      action: { executor, buildContext, observeRun: async () => { throw new Error('No external Action Run'); } },
    });
    const result = await coordinator.run({ ...snapshot, runId, originSessionId: snapshot.origin?.originSessionId,
      hasApprovedOperation: consents.length > 0 });
    expect(approvals.map(approval => approval.actionId))
      .toEqual(runsWithoutQuestion ? [] : [actionFirst ? 'machines.list' : 'execution.run.start']);
    expect(ranListing).toBe(combined);
    expect(snapshot.origin?.startApprovedBy).toEqual(differentReplay ? undefined : { accountId });
    if (!runsWithoutQuestion) {
      expect(result).toMatchObject({ state: 'paused', reason: 'approval_required' });
      expect(approvals[0]).toMatchObject({ status: 'open', executionOriginV1: { approvalProfileId: profileId } });
      expect(starts.size).toBe(0);
    } else {
      expect(result).toMatchObject({ state: 'succeeded', finalOutput: { outcome: 'continue', data: 42 } });
      expect([...starts.values()].map(start => start.approvalProfileId)).toEqual([profileId, profileId]);
    }
  });

  it.each(['structure first', 'picture first'] as const)(
    'replays a pending fresh Run with the whole protected result and its picture (%s)',
    async (order) => {
      const accountId = 'account-1';
      const runId = '44444444-4444-4444-8444-444444444444';
      const { step, workspace: baseWorkspace } = baseParams();
      const workspace = { ...baseWorkspace, directory: process.cwd(), checkoutRootPath: process.cwd() };
      const protectedOpening = 'Original structural opening.';
      const structure = protectedOpening + ' Structural detail.'.repeat(6100);
      const picture = { serverId: 'home', artifactId: 'screenshot', revision: { headerVersion: 1, bodyVersion: 1 } };
      const result = (field: string) => ({
        kind: 'result' as const, producer: { blockId: 'capture', scope: { kind: 'current' as const } },
        path: ['data', field], optional: true as const,
      });
      const protectedResult = { ...result('structure'), preserveInPrompt: true };
      const picturedResult = result('pictured');
      const definition = WorkflowDefinitionV1Schema.parse({
        version: 1, defaults: { agentTarget: CLAUDE_TARGET },
        blocks: [
          { kind: 'code', id: 'capture', timeoutMs: 10_000, input: [],
            code: `return { outcome: "continue", data: {
              structure: ${JSON.stringify(protectedOpening)} + ' Structural detail.'.repeat(6100),
              pictured: 'Rendered detail. '.repeat(6400),
              picture: ${JSON.stringify(picture)},
            } };` },
          { ...step, execution: { conversation: { kind: 'fresh' } },
            input: [result('omitted'), ...(order === 'structure first'
              ? [protectedResult, picturedResult] : [picturedResult, protectedResult])],
            imageInputs: [result('missingPicture'), result('picture')] },
        ],
        finalOutput: { kind: 'result', producer: { blockId: step.id, scope: { kind: 'current' } }, path: ['value', 'summary'] },
      });
      const storage = createWorkflowRunStorageTestkit({ runId, machineId: workspace.machineId, origin: { kind: 'direct' } });
      const owner = createWorkflowRunActionOwner({
        storage, resolveAccountId: async () => accountId, definitions: { get: async () => { throw new Error('Expected inline Workflow'); } },
        resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
        prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: workspace } }),
        resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
      });
      await owner.execute({
        actionId: 'workflow.run.start',
        context: { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' },
          runtimeAccountId: accountId, serverId: 'home', serverIdentityId: 'home', callerPermissionMode: 'safe-yolo',
          externalActionTarget: { kind: 'machine', machineId: workspace.machineId, project: workspace } },
        input: WorkflowRunStartRequestV1Schema.parse({ runId,
          executionTarget: { kind: 'detached_run' }, source: { kind: 'inline', definition } }),
      });
      const accepted = openWorkflowAcceptedSnapshotStoredEnvelopeV1({
        mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId },
        envelope: parseWorkflowStoredContentEnvelopeV1(storage.acceptedEnvelope()),
      });
      if (accepted.kind !== 'available') throw new Error('Expected the accepted Run');

      const store = createInMemoryWorkflowCoordinatorStore();
      const dispatches: { instructions: string; structuredInput: unknown }[] = [];
      let localInputId = '';
      const actionExecutor = createActionExecutor({
        executionRunCheckProtocolV2: async () => ({ ok: true, exactMachineId: workspace.machineId }),
        executionRunStart: async (_sessionId, request) => {
          dispatches.push({ instructions: request.instructions ?? '', structuredInput: request.structuredInput });
          localInputId = String(request.localInputId);
          return { runId: 'native', callId: 'call', sidechainId: 'side' };
        },
        executionRunGet: async () => {
          const { run } = completedRun('native', localInputId, { summary: 'Reviewed' });
          return { run: { ...run, inputTurns: { ...run.inputTurns,
            last: { ...run.inputTurns.last, consumedWorkflowImageCount: 1 } } } };
        },
      });
      const executeStep = createWorkflowDetachedExecutionRunStepExecutor({
        actionExecutor, workDepth: 0, buildActionContext, resolveSharedRunConversation: async () => null,
        resolveProducerConversation: async () => null,
      });
      const run = (interrupt: boolean) => createWorkflowCoordinator({
        store, executeStep,
        resolveWorkspace: async ({ step: current }) => {
          if (interrupt && current.id === step.id) throw new WorkflowRuntimeInterruption();
          return { ok: true, workspace };
        },
      }).run({ ...accepted.content, runId });

      await expect(run(true)).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
      const pending = store.list().find(row => row.blockId === step.id);
      expect(pending).toMatchObject({ lifecycle: 'pending', input: { imageInputs: [picture] } });
      expect(dispatches).toHaveLength(0);

      const outcome = await run(false);
      const settled = store.list().find(row => row.blockId === step.id);
      expect(outcome, JSON.stringify({ outcome, reason: settled?.reason, message: settled?.reasonMessage, dispatches: dispatches.length }))
        .toMatchObject({ state: 'succeeded', finalOutput: 'Reviewed' });
      expect(dispatches).toHaveLength(1);
      const [dispatch] = dispatches;
      if (!dispatch) throw new Error('Expected native Run dispatch');
      expect(dispatch.instructions.includes(structure), 'the complete protected structure reached the native Run').toBe(true);
      expect(dispatch.instructions.split(protectedOpening)).toHaveLength(2);
      expect(dispatch.instructions).toBe(pending?.input?.renderedText);
      expect(dispatch.structuredInput).toEqual({ v: 1, workflowImageInputCount: 1 });
    },
  );

  it('keeps a native Workflow start prompt whole at the limit and classifies an over-limit start before launch', async () => {
    let localInputId = '';
    const sentPrompts: string[] = [];
    // The real Action parses the input. Only the native Run transport is replaced.
    const actionExecutor = createActionExecutor({
      executionRunStart: async (_sessionId, request) => {
        localInputId = String(request.localInputId);
        sentPrompts.push(request.instructions ?? '');
        return { runId: 'native', callId: 'call', sidechainId: 'side' };
      },
      executionRunCheckProtocolV2: async () => ({ ok: true, exactMachineId: 'machine-1' }),
      executionRunGet: async () => completedRun('native', localInputId, { done: true }),
    });
    const execute = createWorkflowDetachedExecutionRunStepExecutor({
      actionExecutor, workDepth: 0,
      buildActionContext: execution => buildWorkflowActionContext(execution),
      resolveSharedRunConversation: async () => null,
      resolveProducerConversation: async () => null,
    });
    const endMarker = 'End of selected part';
    const prompt = 'x'.repeat(EXECUTION_RUN_TASK_INSTRUCTIONS_MAX_CHARS - endMarker.length) + endMarker;
    const run = (renderedText: string) => execute(baseParams({
      input: { ...baseParams().input, renderedText },
      execution: { agentTarget: CLAUDE_TARGET, permissionMode: 'default', conversation: { kind: 'fresh' } },
    }));

    await expect(run(prompt)).resolves.toMatchObject({ kind: 'completed', result: { done: true } });
    expect(sentPrompts).toEqual([prompt]);
    await expect(run('x' + prompt)).resolves.toMatchObject({ kind: 'failed', code: 'workflow_input_too_large' });
    expect(sentPrompts).toHaveLength(1);
  });

  it('passes trigger Ask to the native start of a detached Agent', async () => {
    let localInputId = '';
    let approval: ApprovalRequestV2 | undefined;
    const actionExecutor = createActionExecutor({
      approvalsCreate: async ({ request }) => { approval = ApprovalRequestV2Schema.parse(request); return { artifactId: 'trigger-acp-start' }; },
      approvalsGet: async () => approval ?? null,
      approvalsUpdate: async ({ request }) => { approval = ApprovalRequestV2Schema.parse(request); return { ok: true }; },
      isApprovalExecutionOriginCurrent: async () => true,
      executionRunCheckProtocolV2: async () => ({ ok: true, exactMachineId: 'machine-1' }),
      executionRunStart: async (_sessionId, request, context) => {
        if (context?.workflowTriggerAsk) {
          throw createActionExecuteFailureError({ ok: false, errorCode: 'acp_permission_intent_unsupported',
            error: 'The Agent has no asking mode' });
        }
        localInputId = String(request.localInputId);
        return { runId: 'native', callId: 'call', sidechainId: 'side' };
      },
      executionRunGet: async () => completedRun('native', localInputId, { done: true }),
    });
    const execute = createWorkflowDetachedExecutionRunStepExecutor({
      actionExecutor, workDepth: 0, buildActionContext: execution => ({ ...buildWorkflowActionContext(execution), serverId: 'home', runtimeAccountId: 'account-1' }),
      resolveSharedRunConversation: async () => null, resolveProducerConversation: async () => null,
    });
    const run = (actionAsks?: true) => execute(baseParams({
      origin: { kind: 'direct', ...(actionAsks ? { triggerAsks: true, actionPolicy: { authority: 'account_automation',
        approvalProfileId: 'builtin:external_restricted', approvalProfileSource: 'trigger' },
        authenticatedStarterV1: { requestRef: 'trigger-acp', requester: { serverId: 'home', accountId: 'account-1' } },
      } : {}) },
      execution: {
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.test', localId: 'acp' } },
        permissionMode: 'default', conversation: { kind: 'fresh' },
      },
    }));
    await expect(run(true)).resolves.toMatchObject({ kind: 'needs_attention', code: 'approval_required' });
    await actionExecutor.execute('approval.request.decide', { artifactId: 'trigger-acp-start', decision: 'approve' },
      { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: 'home', runtimeAccountId: 'account-1' });
    expect(approval).toMatchObject({ execution: { ok: false, errorCode: 'acp_permission_intent_unsupported' } });
    await expect(run()).resolves.toMatchObject({ kind: 'completed', result: { done: true } });
  });

  it.each([
    { approvalProfileId: undefined, ownMode: 'plan', keptMode: 'plan' },
    { approvalProfileId: null, ownMode: 'build', keptMode: undefined },
  ] as const)('asks before a new detached agent and keeps only its Plan mode ($ownMode)', async ({ approvalProfileId, ownMode, keptMode }) => {
    let localInputId = '';
    let approval: ApprovalRequestV2 | undefined;
    const launches: { profile?: string | null; permission?: string; workspaceWrites?: string; ownMode?: string }[] = [];
    const executionRunStart: NonNullable<ActionExecutorDeps['executionRunStart']> = async (_sessionId, request) => {
      launches.push({ profile: request.approvalProfileId, permission: request.permissionMode, workspaceWrites: request.workspaceWrites, ownMode: request.acpSessionModeId });
      localInputId = String(request.localInputId);
      return { runId: 'native', callId: 'call', sidechainId: 'side' };
    };
    const actionExecutor = createActionExecutor({ executionRunStart,
      approvalsCreate: async ({ request }) => { approval = ApprovalRequestV2Schema.parse(request); return { artifactId: 'outside-start' }; },
      approvalsGet: async () => approval ?? null,
      approvalsUpdate: async ({ request }) => { approval = ApprovalRequestV2Schema.parse(request); return { ok: true }; },
      isApprovalExecutionOriginCurrent: async () => true,
      executionRunCheckProtocolV2: async () => ({ ok: true, exactMachineId: 'machine-1' }),
      executionRunGet: async () => completedRun('native', localInputId, { done: true }) });
    const execute = createWorkflowDetachedExecutionRunStepExecutor({
      actionExecutor,
      workDepth: 0, buildActionContext: execution => ({ ...buildWorkflowActionContext(execution), serverId: 'home', runtimeAccountId: 'account-1' }),
      resolveSharedRunConversation: async () => null, resolveProducerConversation: async () => null,
    });
    const result = await execute(baseParams({
      origin: { kind: 'direct', actionPolicy: { authority: 'account_automation', approvalProfileId: 'builtin:external_restricted',
        approvalProfileSource: 'trigger' },
        authenticatedStarterV1: { requestRef: 'outside-request', requester: { serverId: 'home', accountId: 'account-1' } } },
      authorization: { ...baseParams().authorization, admittedPermissionCeiling: 'yolo' },
      execution: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
        permissionMode: 'yolo', acpSessionModeId: ownMode, approvalProfileId, conversation: { kind: 'fresh' } },
    }));
    // It asks a person before it starts an Agent, then starts it under the same profile.
    expect(result, JSON.stringify(result)).toMatchObject({ kind: 'needs_attention', code: 'approval_required' });
    expect(approval).toMatchObject({ status: 'open', actionId: 'execution.run.start' });
    expect(launches).toEqual([]);
    expect(await actionExecutor.execute('approval.request.decide', { artifactId: 'outside-start', decision: 'approve' },
      { surface: 'ui', authority: 'present_user', serverId: 'home', runtimeAccountId: 'account-1',
        actionCaller: { kind: 'host' }, actionRequestId: 'decision' })).toMatchObject({ ok: true });
    expect(launches).toEqual([{ profile: 'builtin:external_restricted', permission: 'default', workspaceWrites: 'ask', ownMode: keptMode }]);
  });

  it.each([
    { approvalProfileId: 'builtin:full-trust', decision: 'approve', fallback: false },
    { approvalProfileId: null, decision: 'approve', fallback: false },
    { approvalProfileId: null, decision: 'reject', fallback: false },
    { approvalProfileId: null, decision: 'reject', fallback: false, byTrigger: true },
    { approvalProfileId: 'builtin:full-trust', decision: 'approve', fallback: true },
    { approvalProfileId: null, decision: 'unknown', fallback: false },
  ])('retains native start approval and its returned Run identity ($approvalProfileId, $decision, fallback=$fallback, byTrigger=$byTrigger)', async ({ approvalProfileId, decision, fallback, byTrigger }) => {
    let approvals = 0;
    let starts = 0;
    let approval: ApprovalRequestV2 | undefined;
    let localInputId = '';
    let createdRunId = '';
    const origin = { kind: 'direct' as const, originSessionId: 'origin',
      actionRequestAttributionV1: { requestRef: 'request', requester: { serverId: 'home', accountId: 'account-1' },
        persona: { serverId: 'home', sessionId: 'origin' }, origin: null },
      actionPolicy: { authority: 'account_automation' as const, approvalProfileId: fallback ? 'builtin:full-trust' : 'builtin:apply-safe' } };
    const params = baseParams({ origin, originSessionId: 'origin', execution: { agentTarget: CLAUDE_TARGET,
      permissionMode: 'default', approvalProfileId, conversation: { kind: fallback ? 'shared_run' : 'fresh' } } });
    const providerResumeIdentity = { kind: 'provider_session.v1' as const,
      backendTarget: { kind: 'backend' as const, backendId: 'claude', sourceKind: 'built_in' as const }, providerSessionId: 'vanished-provider' };
    const actionExecutor = createActionExecutor({
      readApprovalProfile: async id => bindApprovalProfileV1([], id),
      approvalsCreate: async ({ request }) => { approvals++; approval = ApprovalRequestV2Schema.parse(request); return { artifactId: 'detached-profile-review' }; },
      approvalsGet: async () => approval ?? null,
      approvalsUpdate: async ({ request }) => { approval = ApprovalRequestV2Schema.parse(request); return { ok: true }; },
      isApprovalExecutionOriginCurrent: async () => true,
      executionRunCheckProtocolV2: async () => ({ ok: true, exactMachineId: 'machine-1' }),
      executionRunStart: async (_sessionId, input, options) => {
        starts++; localInputId = String(input.localInputId);
        if (fallback) expect(input.resumeHandle).toEqual(providerResumeIdentity);
        createdRunId = deriveExecutionRunIdFromActionRequestId(String(options?.actionRequestId));
        return { runId: createdRunId, callId: 'call', sidechainId: 'side' };
      },
      detachedExecutionRunSend: async () => ({ ok: false, errorCode: 'execution_run_not_found', error: 'gone' }),
      executionRunGet: async (_sessionId, input) => {
        expect(input.runId).toBe(createdRunId);
        return completedRun(createdRunId, localInputId, { done: true });
      },
    });
    const execute = createWorkflowDetachedExecutionRunStepExecutor({ actionExecutor, workDepth: 0,
      buildActionContext: execution => ({ ...buildWorkflowActionContext(execution),
        serverId: 'home', runtimeAccountId: 'account-1', defaultSessionId: 'origin',
        sessionAgentSpawnPolicyV1: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
        ...(fallback ? { actionsSettings: ActionsSettingsV1Schema.parse({ v: 1,
          actions: { 'execution.run.start': { approvalRequiredSurfaces: ['agent'] } }, approvalWaivedSurfaces: { 'execution.run.send': ['agent'] } }) } : {}) }),
      resolveSharedRunConversation: async () => fallback ? { runId: 'vanished', machineId: 'machine-1', directory: '/repo',
        runtimeSelection: projectWorkflowRetainedRuntimeSelectionV1(params.execution), providerResumeIdentity } : null,
      resolveProducerConversation: async () => null });
    const store = createInMemoryWorkflowCoordinatorStore();
    const makeCoordinator = () => createWorkflowCoordinator({ store, executeStep: execute,
      resolveWorkspace: async () => ({ ok: true, workspace: params.workspace }) });
    const input = { runId: params.runId, definition: { version: 1 as const, inputs: [], defaults: params.execution, blocks: [params.step] },
      inputs: {}, executionTarget: params.executionTarget, origin, originSessionId: 'origin', authorization: params.authorization,
      ...(byTrigger ? { automationCause: AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'schedule', triggerId: 'schedule-1',
        triggerRevision: 1, occurredAt: 1, evidence: { scheduledFor: 1 }, occurrenceKey: 'A'.repeat(43) }) } : {}) };
    expect(await makeCoordinator().run(input)).toMatchObject({ state: 'paused', reason: 'approval_required' });
    expect(store.list().find(row => row.blockId === params.step.id)).toMatchObject({ lifecycle: 'waiting_for_approval',
      execution: { kind: 'action', actionId: 'execution.run.start', output: { kind: 'approval_request_created' } } });
    expect(approvals).toBe(1);
    expect(starts).toBe(0);
    expect(await makeCoordinator().run(input)).toMatchObject({ state: 'paused', reason: 'approval_required' });
    expect(approvals).toBe(1);
    if (decision === 'unknown') {
      if (!approval) throw new Error('Expected retained native start Approval');
      const failureCause = { phase: 'execution.run.start', errorClass: 'Error', errorCode: 'ECONNRESET',
        httpStatus: null, requestId: approval.executionOriginV1.requestId } as const;
      approval = ApprovalRequestV2Schema.parse({ ...approval, status: 'outcome_unknown',
        decision: { kind: 'approve', authority: 'present_user', decidedAtMs: Date.now() },
        execution: { executedAtMs: Date.now(), ok: false, effectAttempted: true,
          errorCode: 'approval_execution_outcome_unknown', error: 'Acknowledgement lost', failureCause } });
      expect(await makeCoordinator().run(input)).toMatchObject({ state: 'interrupted', reason: 'approval_execution_outcome_unknown' });
      expect(await makeCoordinator().run(input)).toMatchObject({ state: 'interrupted', reason: 'approval_execution_outcome_unknown' });
      expect(store.list().find(row => row.blockId === params.step.id)).toMatchObject({
        lifecycle: 'outcome_uncertain', failureCause,
      });
      expect(approvals).toBe(1);
      expect(starts).toBe(0);
      return;
    }
    expect(await actionExecutor.execute('approval.request.decide', { artifactId: 'detached-profile-review', decision },
      { surface: 'ui', authority: 'present_user', serverId: 'home', runtimeAccountId: 'account-1',
        actionCaller: { kind: 'host' }, actionRequestId: 'decision' })).toMatchObject({ ok: true });
    expect(approval).toMatchObject(decision === 'approve' ? { status: 'executed', execution: { ok: true } } : { status: 'rejected' });
    expect(await makeCoordinator().run(input)).toMatchObject(decision === 'approve'
      ? { state: 'succeeded' } : { state: byTrigger ? 'failed' : 'interrupted', reason: 'approval_rejected' });
    expect(store.list().find(row => row.blockId === params.step.id)).toMatchObject(decision === 'approve'
      ? { lifecycle: 'completed', result: { done: true } } : { lifecycle: 'failed', reason: 'approval_rejected' });
    expect(starts).toBe(decision === 'approve' ? 1 : 0);
    if (fallback) expect(store.list().find(row => row.blockId === params.step.id)?.execution)
      .toMatchObject({ kind: 'detached_run', providerResumeIdentity });
    expect(approvals).toBe(1);
  });
  it.each([
    { approvalProfileId: 'builtin:full-trust', decision: 'approve' },
    { approvalProfileId: null, decision: 'approve' },
    { approvalProfileId: null, decision: 'reject' },
    { approvalProfileId: null, decision: 'approve', refusal: true },
    { approvalProfileId: null, decision: 'approve', unknown: true },
    { approvalProfileId: null, decision: 'approve', live: true },
    { approvalProfileId: null, decision: 'reject', live: true },
    { approvalProfileId: null, decision: 'approve', live: true, cancelled: true },
  ] as const)('retains a shared Run send approval across coordinator reclaim (%j)', async (scenario) => {
    const { approvalProfileId, decision } = scenario;
    const refusal = 'refusal' in scenario;
    const unknown = 'unknown' in scenario;
    const live = 'live' in scenario;
    const controller = new AbortController();
    const questions = {};
    let heldRequestId = '';
    const stepRow = () => store.list().find(row => row.blockId === params.step.id);
    const lent = () => readHeldWorkflowStepInteraction({ executionRunWorkflowRunId: params.runId, actionRequestId: heldRequestId });
    const failureCause = { phase: 'execution.run.send', errorClass: 'Error', errorCode: 'ECONNRESET',
      httpStatus: null, requestId: 'original-native-send' } as const;
    let approvals = 0;
    let sends = 0;
    let starts = 0;
    let approval: ApprovalRequestV2 | undefined;
    let localInputId = '';
    const origin = { kind: 'direct' as const, originSessionId: 'origin',
      actionRequestAttributionV1: { requestRef: 'retained-request', requester: { serverId: 'home', accountId: 'account-1' },
        persona: { serverId: 'home', sessionId: 'origin' }, origin: null },
      actionPolicy: { authority: 'account_automation' as const, approvalProfileId: 'builtin:apply-safe' } };
    const params = baseParams({ origin, originSessionId: 'origin', execution: { agentTarget: CLAUDE_TARGET,
      permissionMode: 'default', approvalProfileId, conversation: { kind: 'shared_run' } } });
    const providerResumeIdentity = { kind: 'provider_session.v1' as const,
      backendTarget: { kind: 'backend' as const, backendId: 'claude', sourceKind: 'built_in' as const }, providerSessionId: 'retained-provider' };
    const actionExecutor = createActionExecutor({
      readApprovalProfile: async id => bindApprovalProfileV1([], id),
      // Artifact persistence and native Run transport are the process boundaries.
      approvalsCreate: async ({ request }) => {
        approvals++; approval = ApprovalRequestV2Schema.parse(request);
        return { artifactId: 'retained-send-review' };
      },
      approvalsGet: async () => approval ?? null,
      approvalsUpdate: async ({ request }) => { approval = ApprovalRequestV2Schema.parse(request); return { ok: true }; },
      isApprovalExecutionOriginCurrent: async () => true,
      executionRunCheckProtocolV2: async () => ({ ok: true, exactMachineId: 'machine-1' }),
      executionRunStart: async () => {
        starts++;
        return { runId: 'unexpected-new-run', callId: 'call', sidechainId: 'side' };
      },
      detachedExecutionRunSend: async (_sessionId, request) => {
        expect(request.runId).toBe('retained');
        sends++; localInputId = String(request.localInputId);
        if (refusal) throw createActionExecuteFailureError({ ok: false, errorCode: 'target_unavailable',
          error: 'Target unavailable', failureCause });
        if (unknown) throw createActionExecuteFailureError({ ok: false, errorCode: 'execution_run_send_outcome_unknown',
          error: 'Acknowledgement lost', failureCause });
        if (live) {
          // The Agent already reports through the lent observer while the person's decision is still being recorded.
          expect(approval?.status).not.toBe('executed');
          await readExecutionRunWorkflowObservationSink(lent()?.executionRunWorkflowObservationSink)!
            .commit({ kind: 'input_accepted', runId: 'retained', localInputId, acceptedAtMs: 1 });
          expect(stepRow()).toMatchObject({ lifecycle: 'running', execution: { kind: 'detached_run', runId: 'retained' } });
        }
        return { ok: true };
      },
      executionRunGet: async (_sessionId, request) => {
        // Recording the decision neither put the step back to waiting nor finished it: only its answer does.
        if (live) expect(stepRow()).toMatchObject({ lifecycle: 'running' });
        expect(request.runId).toBe('retained');
        return completedRun('retained', localInputId, { done: true });
      },
    });
    const execute = createWorkflowDetachedExecutionRunStepExecutor({ actionExecutor, workDepth: 0,
      buildActionContext: execution => ({ ...buildWorkflowActionContext(execution),
        serverId: 'home', runtimeAccountId: 'account-1', defaultSessionId: 'origin',
        sessionAgentSpawnPolicyV1: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
        executionRunPermissionRequestStore: questions,
        actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'execution.run.send': ['agent'] } }) }),
      resolveSharedRunConversation: async () => ({ runId: 'retained', machineId: 'machine-1', directory: '/repo',
        runtimeSelection: projectWorkflowRetainedRuntimeSelectionV1(params.execution), providerResumeIdentity }),
      resolveProducerConversation: async () => null });
    const store = createInMemoryWorkflowCoordinatorStore();
    const decide = async () => expect(await actionExecutor.execute('approval.request.decide', { artifactId: 'retained-send-review', decision },
      { surface: 'ui', authority: 'present_user', serverId: 'home', runtimeAccountId: 'account-1',
        actionCaller: { kind: 'host' }, actionRequestId: 'retained-decision' })).toMatchObject({ ok: true });
    // The approval feed is the process boundary: it answers once the person has decided.
    const action: WorkflowActionExecutor = { executor: actionExecutor, buildContext: () => { throw new Error('no Action step runs here'); },
        observeRun: async () => { throw new Error('no Action step runs here'); },
        observeApproval: async ({ artifactId, actionId, actionRequestId }) => {
          expect({ artifactId, actionId }).toEqual({ artifactId: 'retained-send-review', actionId: 'execution.run.send' });
          expect(actionRequestId).toMatch(/:execution-run-send$/);
          expect(sends).toBe(0);
          // Whoever sends the allowed message finds this step's own question store, and nobody else's.
          heldRequestId = actionRequestId;
          expect(lent()).toMatchObject({ executionRunPermissionRequestStore: questions, executionRunWorkflowObservationSink: { workflowRunId: params.runId } });
          expect(readHeldWorkflowStepInteraction({ executionRunWorkflowRunId: 'another-run', actionRequestId })).toBeUndefined();
          if ('cancelled' in scenario) {
            controller.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);
            return { ok: false as const, errorCode: 'cancelled', error: 'cancelled' };
          }
          await decide();
          return decision === 'approve' ? { ok: true as const, result: { ok: true } }
            : { ok: false as const, errorCode: 'approval_rejected', error: 'approval_rejected' };
        } };
    const makeCoordinator = () => createWorkflowCoordinator({ store, executeStep: execute, ...(live ? { action } : {}),
      resolveWorkspace: async () => ({ ok: true, workspace: params.workspace }) });
    const input = { runId: params.runId, definition: { version: 1 as const, inputs: [], defaults: params.execution, blocks: [params.step] },
      inputs: {}, executionTarget: params.executionTarget, origin, originSessionId: 'origin', authorization: params.authorization };
    if ('cancelled' in scenario) {
      expect(await makeCoordinator().run({ ...input, signal: controller.signal })).toMatchObject({ state: 'cancelled' });
      expect(lent()).toBeUndefined();
      expect({ approvals, sends, starts }).toEqual({ approvals: 1, sends: 0, starts: 0 });
      return;
    }
    if (live) {
      // The Run waits for the answer itself: nobody has to press Resume.
      expect(await makeCoordinator().run(input)).toMatchObject(decision === 'approve'
        ? { state: 'succeeded' } : { state: 'interrupted', reason: 'approval_rejected' });
      expect(store.list().find(row => row.blockId === params.step.id)).toMatchObject(decision === 'approve'
        ? { lifecycle: 'completed', result: { done: true } } : { lifecycle: 'failed', reason: 'approval_rejected' });
      expect(lent()).toBeUndefined();
      expect({ approvals, sends, starts }).toEqual({ approvals: 1, sends: decision === 'approve' ? 1 : 0, starts: 0 });
      return;
    }
    expect(await makeCoordinator().run(input)).toMatchObject({ state: 'paused', reason: 'approval_required' });
    expect(store.list().find(row => row.blockId === params.step.id)).toMatchObject({ lifecycle: 'waiting_for_approval',
      execution: { kind: 'action', actionId: 'execution.run.send', output: { kind: 'approval_request_created' } } });
    expect(sends).toBe(0);
    expect(starts).toBe(0);
    expect(await makeCoordinator().run(input)).toMatchObject({ state: 'paused', reason: 'approval_required' });
    expect(approvals).toBe(1);
    await decide();
    if (unknown) {
      expect(await makeCoordinator().run(input)).toMatchObject({ state: 'interrupted' });
      expect(store.list().find(row => row.blockId === params.step.id)).toMatchObject({
        lifecycle: 'outcome_uncertain', failureCause,
      });
      expect(await makeCoordinator().run(input)).toMatchObject({ state: 'interrupted' });
      expect(sends).toBe(1);
      expect(starts).toBe(0);
      expect(approvals).toBe(1);
      return;
    }
    expect(await makeCoordinator().run(input)).toMatchObject(refusal ? { state: 'interrupted', reason: 'target_unavailable' }
      : decision === 'approve' ? { state: 'succeeded' } : { state: 'interrupted', reason: 'approval_rejected' });
    expect(store.list().find(row => row.blockId === params.step.id)).toMatchObject(decision === 'approve'
      ? refusal ? { lifecycle: 'failed', reason: 'target_unavailable', failureCause } : { lifecycle: 'completed', result: { done: true } }
      : { lifecycle: 'failed', reason: 'approval_rejected' });
    if (decision === 'approve' && !refusal) expect(store.list().find(row => row.blockId === params.step.id)?.execution)
      .toMatchObject({ kind: 'detached_run', runId: 'retained', providerResumeIdentity });
    expect(sends).toBe(decision === 'approve' ? 1 : 0);
    expect(starts).toBe(0);
    expect(approvals).toBe(1);
  });

  it.each(['during replay', 'after the receipt', 'before reclaim'] as const)(
    'ends detached observation at the native acceptance deadline when acceptance is %s',
    async acceptance => {
      vi.useFakeTimers();
      vi.setSystemTime(1_000);
      try {
        const store = createInMemoryWorkflowCoordinatorStore();
        const origin = { kind: 'direct' as const, originSessionId: 'origin',
          actionRequestAttributionV1: { requestRef: 'request', requester: { serverId: 'home', accountId: 'account-1' },
            persona: { serverId: 'home', sessionId: 'origin' }, origin: null },
          actionPolicy: { authority: 'account_automation' as const, approvalProfileId: 'builtin:apply-safe' } };
        const params = baseParams({ origin, originSessionId: 'origin', execution: { agentTarget: CLAUDE_TARGET,
          permissionMode: 'default', approvalProfileId: null, conversation: { kind: 'fresh' } } });
        const stepRow = () => store.list().find(row => row.blockId === params.step.id);
        let approval: ApprovalRequestV2 | undefined;
        let actionRequestId = '';
        let localInputId = '';
        let runId = '';
        let sink: ExecutionRunWorkflowObservationSink | null = null;
        const acceptNativeInput = async () => {
          if (!sink) throw new Error('Expected the replayed Run to receive the held Workflow observer');
          await sink.commit({ kind: 'input_accepted', runId, localInputId, acceptedAtMs: Date.now() });
        };
        const decideApproval = Promise.withResolvers<void>();
        const deliverApprovalReceipt = Promise.withResolvers<void>();
        const finishNativeInput = Promise.withResolvers<void>();
        let observing = false;
        const executionRunStart = vi.fn<NonNullable<ActionExecutorDeps['executionRunStart']>>(async (_sessionId, request) => {
          localInputId = String(request.localInputId);
          runId = deriveExecutionRunIdFromActionRequestId(actionRequestId);
          // The native transport receives the exact interaction lent to this approval replay.
          sink = readExecutionRunWorkflowObservationSink(
            readHeldWorkflowStepInteraction({ executionRunWorkflowRunId: params.runId, actionRequestId })
              ?.executionRunWorkflowObservationSink,
          );
          if (acceptance !== 'after the receipt') await acceptNativeInput();
          return { runId, callId: 'call', sidechainId: 'side' };
        });
        const executionRunStop = vi.fn(async () => ({ ok: true }));
        const actionExecutor = createActionExecutor({
          readApprovalProfile: async id => bindApprovalProfileV1([], id),
          approvalsCreate: async ({ request }) => {
            approval = ApprovalRequestV2Schema.parse(request);
            return { artifactId: 'detached-timeout-review' };
          },
          approvalsGet: async () => approval ?? null,
          approvalsUpdate: async ({ request }) => { approval = ApprovalRequestV2Schema.parse(request); return { ok: true }; },
          isApprovalExecutionOriginCurrent: async () => true,
          executionRunCheckProtocolV2: async () => ({ ok: true, exactMachineId: 'machine-1' }),
          executionRunStart,
          executionRunStop,
          executionRunGet: async (_sessionId, request, options) => {
            expect(request).toMatchObject({ runId, waitForInputId: localInputId });
            observing = true;
            return await new Promise<ReturnType<typeof completedRun>>((resolve, reject) => {
              void finishNativeInput.promise.then(() => resolve(completedRun(runId, localInputId, { done: true })));
              const abort = () => reject(new Error('Observation cancelled'));
              if (options?.signal?.aborted) abort();
              else options?.signal?.addEventListener('abort', abort, { once: true });
            });
          },
        });
        const buildContext: WorkflowActionExecutor['buildContext'] = async execution => ({
          ...buildWorkflowActionContext(execution), serverId: 'home', runtimeAccountId: 'account-1', defaultSessionId: 'origin',
          sessionAgentSpawnPolicyV1: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
        });
        const executeStep = createWorkflowDetachedExecutionRunStepExecutor({
          actionExecutor, buildActionContext: buildContext, workDepth: 0,
          resolveSharedRunConversation: async () => null, resolveProducerConversation: async () => null,
        });
        const coordinator = () => createWorkflowCoordinator({
          store, executeStep, resolveWorkspace: async () => ({ ok: true, workspace: params.workspace }),
          action: { executor: actionExecutor, buildContext, observeRun: async () => { throw new Error('No external Action Run'); },
            observeApproval: async approvalInput => {
              actionRequestId = approvalInput.actionRequestId;
              await decideApproval.promise;
              expect(await actionExecutor.execute('approval.request.decide', { artifactId: approvalInput.artifactId, decision: 'approve' },
                { surface: 'ui', authority: 'present_user', serverId: 'home', runtimeAccountId: 'account-1',
                  actionCaller: { kind: 'host' }, actionRequestId: 'decision' })).toMatchObject({ ok: true });
              if (acceptance === 'before reclaim') throw new WorkflowRuntimeInterruption();
              if (acceptance === 'during replay') await deliverApprovalReceipt.promise;
              return { ok: true, result: { ok: true } };
            } },
        });
        const input = { runId: params.runId, definition: { version: 1 as const, inputs: [], defaults: params.execution,
          blocks: [{ ...params.step, timeoutMs: 500 }] }, inputs: {}, executionTarget: params.executionTarget,
          origin, originSessionId: 'origin', authorization: params.authorization };
        let running = coordinator().run(input);
        void running.catch(() => {});
        try {
          await vi.advanceTimersByTimeAsync(5_000);
          expect(stepRow()).toMatchObject({ lifecycle: 'waiting_for_approval' });
          expect(stepRow()?.observationDeadline).toBeUndefined();
          decideApproval.resolve();
          if (acceptance === 'before reclaim') {
            await expect(running).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
            await vi.advanceTimersByTimeAsync(300);
            running = coordinator().run(input);
          }
          let outcome: Awaited<typeof running> | undefined;
          void running.then(result => { outcome = result; }, () => {});
          await vi.advanceTimersByTimeAsync(0);
          expect(observing).toBe(acceptance !== 'during replay');
          if (acceptance === 'after the receipt') {
            expect(approval).toMatchObject({ status: 'executed' });
            expect(stepRow()?.observationDeadline).toBeUndefined();
            await vi.advanceTimersByTimeAsync(1_000);
            await acceptNativeInput();
          }
          const expiresAt = acceptance === 'after the receipt' ? 7_500 : 6_500;
          expect(stepRow()?.observationDeadline).toEqual({ kind: 'at', expiresAt: new Date(expiresAt).toISOString() });
          await vi.advanceTimersByTimeAsync(expiresAt - Date.now() - 1);
          expect(outcome).toBeUndefined();
          await vi.advanceTimersByTimeAsync(1);
          deliverApprovalReceipt.resolve();
          await vi.advanceTimersByTimeAsync(0);
          expect(outcome).toMatchObject({ state: 'interrupted', reason: 'workflow_step_timeout' });
          expect(stepRow()).toMatchObject({ reason: 'workflow_step_timeout', execution: { kind: 'detached_run', runId, localInputId } });
          expect(executionRunStart).toHaveBeenCalledTimes(1);
          expect(executionRunStop).not.toHaveBeenCalled();
        } finally {
          decideApproval.resolve();
          deliverApprovalReceipt.resolve();
          finishNativeInput.resolve();
          await running.catch(() => {});
        }
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it.each(['builtin:full-trust', null] as const)('retains the accepted starter and step approval reference through detached Action admission (%s)', async approvalProfileId => {
    const origin = { kind: 'direct' as const, authenticatedStarterV1: {
      requestRef: 'starter', requester: { serverId: 'home', accountId: 'account-1' },
    }, actionPolicy: { authority: 'account_automation' as const, approvalProfileId: 'builtin:read-propose' } };
    const params = baseParams({ origin, execution: { agentTarget: CLAUDE_TARGET,
      permissionMode: 'default', approvalProfileId, conversation: { kind: 'fresh' } } });
    let localInputId = '';
    const requests: Array<ReturnType<typeof resolveApprovalRequesterConfirmationV1>> = [];
    // Native transport is the boundary. Its admission consumer uses the real
    // requester owner, rather than treating the daemon Account as the starter.
    const actionExecutor = createActionExecutor({
      readApprovalProfile: async id => bindApprovalProfileV1([], id),
      executionRunCheckProtocolV2: async () => ({ ok: true, exactMachineId: 'machine-1' }),
      executionRunStart: async (_sessionId, request, options) => {
        expect(request).toHaveProperty('approvalProfileId', approvalProfileId);
        localInputId = String(request.localInputId);
        const requester = resolveApprovalRequesterConfirmationV1({ actionId: 'execution.run.start', input: request,
          required: false, context: { ...options, surface: 'agent', serverId: 'home', runtimeAccountId: 'account-1' } });
        requests.push(requester);
        if (!requester.ok) return { ...requester, code: requester.errorCode,
          details: { executionRunStart: { v: 1, runCreation: 'noRunCreated' } } };
        return { runId: 'native', callId: 'call', sidechainId: 'side' };
      },
      executionRunGet: async () => completedRun('native', localInputId, { done: true }),
    });
    const execute = createWorkflowDetachedExecutionRunStepExecutor({ actionExecutor, workDepth: 0,
      buildActionContext: execution => buildWorkflowActionContext(execution),
      resolveSharedRunConversation: async () => null, resolveProducerConversation: async () => null });
    const result = await execute(params);
    expect(requests).toMatchObject([{ ok: true }]);
    expect(result).toMatchObject({ kind: 'completed', result: { done: true } });
  });

  it('reports the named result of a detached Agent when its optional image was omitted', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const params = baseParams({ execution: { agentTarget: CLAUDE_TARGET, permissionMode: 'default',
      conversation: { kind: 'fresh' } } });
    let localInputId = '';
    const actionExecutor = createActionExecutor({
      executionRunCheckProtocolV2: async () => ({ ok: true, exactMachineId: 'machine-1' }),
      executionRunStart: async (_sessionId, request) => {
        localInputId = String(request.localInputId);
        return { runId: 'describe', callId: 'call', sidechainId: 'sidechain' };
      },
      executionRunGet: async () => completedRun('describe', localInputId, { summary: 'Ready to review' }),
    });
    const executeStep = createWorkflowDetachedExecutionRunStepExecutor({ actionExecutor, workDepth: 0,
      buildActionContext, resolveSharedRunConversation: async () => null,
      resolveProducerConversation: async () => null });
    const coordinator = createWorkflowCoordinator({ store, executeStep,
      resolveWorkspace: async () => ({ ok: true, workspace: params.workspace }) });
    const validation = validateWorkflowDefinition({
      version: 1, inputs: [], defaults: params.execution,
      blocks: [
        { kind: 'wait', id: 'picture', document: { text: 'Attach a picture', references: [], attachments: [] },
          onlyWhen: { kind: 'compare', operator: 'eq', left: { kind: 'literal', value: true }, right: { kind: 'literal', value: false } } },
        { ...params.step, imageInputs: [{ kind: 'result', producer: { blockId: 'picture', scope: { kind: 'current' } },
          path: [], optional: true }], result: { kind: 'json', schema: { type: 'object', additionalProperties: false,
          required: ['summary'], properties: { summary: { type: 'string' } } } } },
      ],
      finalOutput: { kind: 'result', producer: { blockId: params.step.id, scope: { kind: 'current' } },
        path: ['value', 'summary'] },
    });
    expect(validation.issues).toEqual([]);
    if (!validation.normalizedDefinition) throw new Error('Expected the workflow definition');
    await expect(coordinator.run({ runId: params.runId, definition: validation.normalizedDefinition,
      inputs: {}, executionTarget: { kind: 'detached_run' }, authorization: params.authorization,
    })).resolves.toMatchObject({ state: 'succeeded', finalOutput: 'Ready to review' });
    expect(store.list().find(row => row.blockId === params.step.id)?.result)
      .toEqual({ value: { summary: 'Ready to review' }, consumedImageCount: 0 });
  });

  it.each([
    { kind: 'manual', code: 'approval_requester_unavailable', state: 'interrupted' },
    { kind: 'scheduled', code: 'approval_requester_unavailable', state: 'failed' },
    { kind: 'handled', code: 'approval_requester_unavailable', state: 'succeeded' },
    { kind: 'scheduled', code: 'project_requester_home_unavailable', state: 'interrupted' },
  ] as const)('settles a $kind detached failure through Run start admission ($code)', async ({ kind, code, state }) => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const params = baseParams({ execution: { agentTarget: CLAUDE_TARGET, permissionMode: 'default',
      conversation: { kind: 'fresh' } } });
    let localInputId = '';
    let reads = 0;
    let admittedStart: unknown;
    // Only native Run start/read transport is substituted. Action admission,
    // exact-turn observation and the Workflow failure writer stay real.
    const actionExecutor = createActionExecutor({
      executionRunCheckProtocolV2: async () => ({ ok: true, exactMachineId: 'machine-1' }),
      executionRunStart: async (_sessionId, request) => {
        localInputId = String(request.localInputId);
        admittedStart = ExecutionRunStartAdmissionRequestSchema.parse(JSON.parse(JSON.stringify(request)));
        return { runId: 'detached-requester-refusal', callId: 'call', sidechainId: 'sidechain' };
      },
      executionRunGet: async () => {
        reads++;
        const { run } = completedRun('detached-requester-refusal', localInputId, 'unused');
        return { run: { ...run, status: 'failed', error: { code, message: 'The detached requester is unavailable.' },
          inputTurns: { occurrenceId: run.inputTurns.occurrenceId, last: {
            turnId: `turn-${localInputId}`, inputIds: [localInputId], state: 'failed',
          } },
        } };
      },
    });
    const executeStep = createWorkflowDetachedExecutionRunStepExecutor({ actionExecutor, workDepth: 0,
      buildActionContext, resolveSharedRunConversation: async () => null,
      resolveProducerConversation: async () => null });
    const coordinator = createWorkflowCoordinator({ store, executeStep,
      resolveWorkspace: async () => ({ ok: true, workspace: params.workspace }) });
    await expect(coordinator.run({ runId: params.runId,
      definition: { version: 1, inputs: [], defaults: params.execution, blocks: kind === 'handled'
        ? [{ kind: 'parallel', id: 'group', failurePolicy: 'collect_outcomes', branches: [{ id: 'member', blocks: [params.step] }] }]
        : [params.step] },
      inputs: {}, executionTarget: { kind: 'detached_run' }, authorization: params.authorization,
      ...(kind === 'manual' ? {} : { automationCause: AutomationRunCauseSchema.parse({
        kind: 'trigger', triggerKind: 'schedule', triggerId: 'schedule-1',
        triggerRevision: 1, occurredAt: 1, evidence: { scheduledFor: 1 }, occurrenceKey: 'A'.repeat(43),
      }) }),
    })).resolves.toMatchObject(state === 'succeeded' ? { state } : { state, reason: code });
    expect(ExecutionRunStartAdmissionRequestSchema.parse(admittedStart).workflowOwnsRunFailure)
      .toBe(kind === 'manual' ? undefined : true);
    expect(store.list().find(row => row.blockId === params.step.id))
      .toMatchObject({ lifecycle: 'failed', reason: code });
    expect(reads).toBe(1);
  });

  it.each([true, false])('prepares a person\'s Ask trigger as asking unless they started the Run themselves (scheduled=%s)', async scheduled => {
    const params = baseParams({ execution: { agentTarget: CLAUDE_TARGET, permissionMode: 'default', conversation: { kind: 'fresh' } } });
    const deps = { actionExecutor: { execute: async () => { throw new Error('No Run should start'); } }, workDepth: 0, buildActionContext,
      resolveSharedRunConversation: async () => null, resolveProducerConversation: async () => null };
    let prepared: Awaited<ReturnType<typeof prepareWorkflowDetachedExecutionRunStep>> | undefined;
    await createWorkflowCoordinator({
      store: createInMemoryWorkflowCoordinatorStore(),
      prepareStep: async input => ({ preparedStep: prepared = await prepareWorkflowDetachedExecutionRunStep(deps, input) }),
      executeStep: async () => ({ kind: 'completed', result: { done: true } }),
      resolveWorkspace: async () => ({ ok: true, workspace: params.workspace }),
    }).run({
      runId: params.runId, definition: { version: 1, inputs: [], defaults: params.execution, blocks: [params.step] },
      inputs: {}, executionTarget: { kind: 'detached_run' }, authorization: params.authorization,
      origin: { kind: 'direct',
        authenticatedStarterV1: { requestRef: 'start', requester: { serverId: 'home', accountId: 'account-1' } },
        actionPolicy: { surface: 'ui', authority: 'account_automation',
          approvalProfileId: 'builtin:external_restricted', approvalProfileSource: 'trigger' } },
      ...(scheduled ? { automationCause: AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'schedule', triggerId: 'schedule-1',
        triggerRevision: 1, occurredAt: 1, evidence: { scheduledFor: 1 }, occurrenceKey: 'A'.repeat(43) }) } : {}),
    });
    expect(prepared?.runtimeSelection.workspaceWrites).toBe(scheduled ? 'ask' : undefined);
  });

  it.each(['invalid_selection', 'unexpected_error', 'storage_unavailable'] as const)(
    'settles or reclaims detached preparation according to the failure (%s)',
    async (failure) => {
      const store = createInMemoryWorkflowCoordinatorStore();
      const params = baseParams();
      const projectContext = ProjectSessionDefaultsContextSelectionV1Schema.parse({
        projectRef: { serverId: 'project-home', projectKey: 'project-1' },
      });
      const storageError = new Error('conversation read failed', {
        cause: Object.assign(new Error('storage unavailable'), { status: 503 }),
      });
      const executeAction = vi.fn(async () => { throw new Error('No native Action should run in this fixture'); });
      const reads = vi.fn(async () => {
        if (failure === 'storage_unavailable') throw storageError;
        if (failure === 'unexpected_error') throw new TypeError('timeout is not valid here');
        return null;
      });
      const deps = {
        actionExecutor: { execute: executeAction },
        workDepth: 0,
        buildActionContext,
        resolveSharedRunConversation: reads,
        resolveProducerConversation: async () => null,
      };
      const prepareStep = vi.fn(async (input: Parameters<typeof prepareWorkflowDetachedExecutionRunStep>[1]) => {
        // Feed a retained selection that the current reader cannot parse. The
        // cut-replay harness instead loads the old reader and passes valid data.
        const execution = failure === 'invalid_selection' && !process.env.HAPPIER_TEST_READY311_SELECTION
          ? { ...input.execution, projectContext: { ...projectContext, oldProjectField: true } }
          : input.execution;
        return { preparedStep: await prepareWorkflowDetachedExecutionRunStep(deps, { ...input, execution }) };
      });
      const run = () => createWorkflowCoordinator({
        store,
        prepareStep,
        executeStep: createWorkflowDetachedExecutionRunStepExecutor(deps),
        resolveWorkspace: async () => ({ ok: true, workspace: params.workspace }),
      }).run({
        runId: params.runId,
        definition: { version: 1, inputs: [], defaults: { ...params.execution, projectContext }, blocks: [params.step] },
        inputs: {},
        executionTarget: { kind: 'detached_run' },
        authorization: params.authorization,
      });
      const first = await run().catch((error: unknown) => error);
      const leaf = () => store.list().find(row => row.blockId === params.step.id);
      const firstRows = store.list();
      const replay = await run().catch((error: unknown) => error);
      expect(prepareStep.mock.calls[0]?.[0].execution.projectContext).toEqual(projectContext);
      expect(executeAction).not.toHaveBeenCalled();
      if (failure === 'storage_unavailable') {
        expect(first).toBe(storageError);
        expect(replay).toBe(storageError);
        expect(prepareStep).toHaveBeenCalledTimes(2);
        expect(leaf()).toMatchObject({ lifecycle: 'pending' });
        expect(leaf()?.reason).toBeUndefined();
      } else {
        // Under the old boundary both claims prepare the same pending leaf.
        expect(prepareStep).toHaveBeenCalledTimes(1);
        expect(first).toEqual({ state: 'failed', reason: 'workflow_step_preparation_failed' });
        expect(replay).toEqual(first);
        expect(leaf()).toMatchObject({
          lifecycle: 'failed',
          reason: 'workflow_step_preparation_failed',
          failureCause: { phase: 'workflow.step.prepare', errorClass: failure === 'invalid_selection' ? '$ZodError' : 'TypeError' },
        });
        expect(leaf()?.execution).toBeUndefined();
        expect(store.list()).toEqual(firstRows);
      }
    },
  );

  it.each(['noRunCreated', 'outcomeUnknown'] as const)('retains the classified detached startup failure cause (%s)', async runCreation => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const params = baseParams({ execution: { agentTarget: CLAUDE_TARGET, permissionMode: 'default',
      conversation: { kind: 'fresh' } } });
    const failureCause = { phase: 'execution.run.start', errorClass: 'Error',
      errorCode: 'ECONNRESET', httpStatus: null } as const;
    let requestId: string | undefined;
    const executionRunGet = vi.fn(async () => completedRun('unexpected-run', 'unexpected-input', {}));
    const actionExecutor = createActionExecutor({
      executionRunCheckProtocolV2: async () => ({ ok: true, exactMachineId: 'machine-1' }),
      executionRunStart: async (_sessionId, _request, options) => {
        requestId = options?.actionRequestId;
        return { ok: false, errorCode: 'target_unavailable', error: 'Target unavailable', failureCause,
          details: { executionRunStart: { v: 1, runCreation } } };
      },
      executionRunGet,
    });
    const executeStep = createWorkflowDetachedExecutionRunStepExecutor({ actionExecutor, workDepth: 0,
      buildActionContext, resolveSharedRunConversation: async () => null, resolveProducerConversation: async () => null });
    const coordinator = createWorkflowCoordinator({ store, executeStep,
      resolveWorkspace: async () => ({ ok: true, workspace: params.workspace }) });
    await expect(coordinator.run({ runId: params.runId,
      definition: { version: 1, inputs: [], defaults: params.execution, blocks: [params.step] },
      inputs: {}, executionTarget: { kind: 'detached_run' }, authorization: params.authorization,
    })).resolves.toEqual({ state: runCreation === 'noRunCreated' ? 'interrupted' : 'outcome_uncertain', reason: 'target_unavailable' });
    expect(requestId).toEqual(expect.stringMatching(/:execution-run-start$/u));
    expect(store.list().find(row => row.blockId === params.step.id)).toMatchObject({
      lifecycle: runCreation === 'noRunCreated' ? 'failed' : 'outcome_uncertain',
      reason: 'target_unavailable', failureCause: { ...failureCause, requestId },
    });
    expect(executionRunGet).not.toHaveBeenCalled();
  });

  it('records a no-Session delegate refusal as a plain failed step', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const params = baseParams({ execution: { agentTarget: CLAUDE_TARGET, permissionMode: 'default',
      conversation: { kind: 'fresh' } } });
    const executionRunGet = vi.fn(async () => completedRun('unexpected-run', 'unexpected-input', {}));
    const actionExecutor = createActionExecutor({
      executionRunCheckProtocolV2: async () => ({ ok: true, exactMachineId: 'machine-1' }),
      executionRunStart: async () => ({ ok: false, errorCode: 'session_not_selected', error: 'session_not_selected' }),
      executionRunGet,
    });
    const executeStep = createWorkflowDetachedExecutionRunStepExecutor({ actionExecutor, workDepth: 0,
      buildActionContext, resolveSharedRunConversation: async () => null, resolveProducerConversation: async () => null });
    const coordinator = createWorkflowCoordinator({ store, executeStep,
      resolveWorkspace: async () => ({ ok: true, workspace: params.workspace }) });

    await expect(coordinator.run({ runId: params.runId,
      definition: { version: 1, inputs: [], defaults: params.execution, blocks: [params.step] },
      inputs: {}, executionTarget: { kind: 'detached_run' }, authorization: params.authorization,
    })).resolves.toEqual({ state: 'interrupted', reason: 'session_not_selected' });
    expect(store.list().find(row => row.blockId === params.step.id)).toMatchObject({
      lifecycle: 'failed', reason: 'session_not_selected',
    });
    expect(executionRunGet).not.toHaveBeenCalled();
  });

  it.each([
    { disposition: 'rejected', errorCode: 'execution_run_not_allowed', lifecycle: 'failed' },
    { disposition: 'acknowledgement_lost', errorCode: 'execution_run_send_outcome_unknown', lifecycle: 'outcome_uncertain' },
    { disposition: 'result_lost', errorCode: 'execution_run_send_outcome_unknown', lifecycle: 'outcome_uncertain' },
  ] as const)('keeps the typed cause and input custody of a retained send ($disposition)', async ({ disposition, errorCode, lifecycle }) => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const params = baseParams({ execution: { agentTarget: CLAUDE_TARGET, permissionMode: 'default',
      conversation: { kind: 'shared_run' } } });
    const runId = 'retained-cause';
    const followup = { ...params.step, id: 'followup' };
    let initialInputId: string | undefined;
    let followupInputId: string | undefined;
    let requestId: string | undefined;
    const failureCause = { phase: 'execution.run.send', errorClass: 'Error',
      errorCode: disposition === 'rejected' ? 'execution_run_not_allowed' : 'ECONNRESET', httpStatus: null } as const;
    const send = vi.fn<NonNullable<ActionExecutorDeps['detachedExecutionRunSend']>>(async (_sessionId, input, options) => {
      expect(input.runId).toBe(runId);
      followupInputId = input.localInputId;
      requestId = options?.actionRequestId;
      if (disposition === 'result_lost') return { ok: true };
      // The response's exact Action context is available even if the native
      // cause was projected before it reached the Action transport.
      return { ok: false, code: errorCode, message: errorCode, failureCause };
    });
    const actionExecutor = createActionExecutor({
      executionRunCheckProtocolV2: async () => ({ ok: true, exactMachineId: 'machine-1' }),
      executionRunStart: async (_sessionId, input) => {
        initialInputId = input.localInputId;
        return { runId, callId: 'call', sidechainId: 'side' };
      },
      detachedExecutionRunSend: send,
      executionRunGet: async (_sessionId, request) => {
        if (request.waitForInputId === initialInputId && initialInputId) return completedRun(runId, initialInputId, { done: true });
        expect(request.waitForInputId).toBe(followupInputId);
        if (disposition !== 'result_lost' || !followupInputId || !requestId) throw new Error('Unexpected follow-up observation');
        const { run } = completedRun(runId, followupInputId, 'unused');
        return { run: { ...run, inputTurns: { occurrenceId: run.inputTurns.occurrenceId, last: {
          turnId: `turn-${followupInputId}`, inputIds: [followupInputId], state: 'failed',
          error: { code: errorCode, failureCause: { ...failureCause, requestId } },
        } } } };
      },
    });
    const executeStep = createWorkflowDetachedExecutionRunStepExecutor({ actionExecutor, workDepth: 0,
      buildActionContext: () => ({ ...buildActionContext(),
        actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'execution.run.send': ['agent'] } }) }),
      resolveSharedRunConversation: async () => store.list().some(row => row.blockId === params.step.id && row.lifecycle === 'completed')
        ? { runId, machineId: 'machine-1', directory: '/repo', runtimeSelection: projectWorkflowRetainedRuntimeSelectionV1(params.execution) }
        : null,
      resolveProducerConversation: async () => null });
    const coordinator = createWorkflowCoordinator({ store, executeStep,
      resolveWorkspace: async () => ({ ok: true, workspace: params.workspace }) });
    const input = { runId: params.runId,
      definition: { version: 1 as const, inputs: [], defaults: params.execution, blocks: [params.step, followup] },
      inputs: {}, executionTarget: params.executionTarget, authorization: params.authorization };
    await coordinator.run(input);
    await coordinator.run(input);

    expect(store.list().find(row => row.blockId === params.step.id)).toMatchObject({ lifecycle: 'completed', result: { done: true } });
    expect(send).toHaveBeenCalledOnce();
    expect(requestId).toBe(`${followupInputId}:execution-run-send`);
    const settled = store.list().find(row => row.blockId === followup.id);
    expect(settled).toMatchObject({ lifecycle, reason: errorCode, failureCause: { ...failureCause, requestId } });
    if (disposition === 'result_lost') expect(settled?.execution).toMatchObject({ kind: 'detached_run', runId, localInputId: followupInputId });
    else expect(settled?.execution).toBeUndefined();
  });

  it('stores the exact Team offer refusal on a failed detached Workflow invocation', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const params = baseParams({ execution: { agentTarget: CLAUDE_TARGET, permissionMode: 'default',
      conversation: { kind: 'fresh' } } });
    const refusal = new SessionTeamCredentialBindingRejectedError('access_removed');
    let localInputId = '';
    const actionExecutor = createActionExecutor({
      executionRunCheckProtocolV2: async () => ({ ok: true, exactMachineId: 'machine-1' }),
      executionRunStart: async (_sessionId, request) => {
        localInputId = String(request.localInputId);
        return { runId: 'team-refusal-child', callId: 'call', sidechainId: 'sidechain' };
      },
      executionRunGet: async () => {
        const { run } = completedRun('team-refusal-child', localInputId, 'unused');
        return { run: { ...run, status: 'failed', error: projectExecutionRunError(refusal),
          inputTurns: { occurrenceId: run.inputTurns.occurrenceId, last: {
            turnId: `turn-${localInputId}`, inputIds: [localInputId], state: 'failed',
          } },
        } };
      },
    });
    const executeStep = createWorkflowDetachedExecutionRunStepExecutor({ actionExecutor, workDepth: 0,
      buildActionContext, resolveSharedRunConversation: async () => null,
      resolveProducerConversation: async () => null });
    const coordinator = createWorkflowCoordinator({ store, executeStep,
      resolveWorkspace: async () => ({ ok: true, workspace: params.workspace }) });

    await expect(coordinator.run({ runId: params.runId,
      definition: { version: 1, inputs: [], defaults: params.execution, blocks: [params.step] },
      inputs: {}, executionTarget: { kind: 'detached_run' }, authorization: params.authorization,
    })).resolves.toEqual({ state: 'interrupted', reason: refusal.code });
    expect(store.list().find(row => row.blockId === params.step.id)).toMatchObject({
      lifecycle: 'failed', reason: refusal.code,
      failureCause: { errorCode: refusal.code, nativeErrorReason: refusal.reason },
    });
  });

  it.each([1_794_340_800_000, null])('settles a detached refusal with quota attention and its reported reset (%s)', async resetAtMs => {
    const runtimeIssueV1 = {
      v: 1, scope: 'primary_session', status: 'failed', code: 'claude.usage_limit', source: 'usage_limit', occurredAt: 100,
      usageLimit: { v: 1, resetAtMs, retryAfterMs: null, quotaScope: 'account', recoverability: 'wait' },
    } as const;
    const store = createInMemoryWorkflowCoordinatorStore();
    const params = baseParams({ execution: { agentTarget: CLAUDE_TARGET, permissionMode: 'default',
      conversation: { kind: 'fresh' } } });
    let localInputId = '';
    let reads = 0;
    // Only the native Run transport is substituted; observation and step projection are real.
    const actionExecutor = createActionExecutor({
      executionRunCheckProtocolV2: async () => ({ ok: true, exactMachineId: 'machine-1' }),
      executionRunStart: async (_sessionId, request) => {
        localInputId = String(request.localInputId);
        return { runId: 'quota-child', callId: 'call', sidechainId: 'sidechain' };
      },
      executionRunGet: async () => {
        reads++;
        const { run } = completedRun('quota-child', localInputId, 'unused');
        return { run: { ...run, status: 'failed', error: { code: runtimeIssueV1.code,
          message: 'Weekly usage limit reached', runtimeIssueV1 },
          inputTurns: { occurrenceId: run.inputTurns.occurrenceId, last: {
            turnId: `turn-${localInputId}`, inputIds: [localInputId], state: 'failed',
          } },
        } };
      },
    });
    const executeStep = createWorkflowDetachedExecutionRunStepExecutor({ actionExecutor, workDepth: 0,
      buildActionContext, resolveSharedRunConversation: async () => null,
      resolveProducerConversation: async () => null });
    const coordinator = createWorkflowCoordinator({ store, executeStep,
      resolveWorkspace: async () => ({ ok: true, workspace: params.workspace }) });
    await expect(coordinator.run({ runId: params.runId,
      definition: { version: 1, inputs: [], defaults: params.execution, blocks: [params.step] },
      inputs: {}, executionTarget: { kind: 'detached_run' }, authorization: params.authorization,
    })).resolves.toEqual({ state: 'interrupted', reason: runtimeIssueV1.code });
    expect(store.list().find(row => row.blockId === params.step.id))
      .toMatchObject({ lifecycle: 'needs_attention', reason: runtimeIssueV1.code, runtimeIssueV1 });
    expect(reads).toBe(1);
  });

  it.each(['preflight', 'launch'] as const)('logs safe detached start refusal evidence from %s', async stage => {
    const warning = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
    onTestFinished(() => { warning.mockRestore(); });
    const errorCode = 'execution_run_target_unavailable';
    const privateText = 'private fixture text';
    const preflight = { phase: 'capabilities.describe', cause: { code: 'server_scope_mismatch' } } as const;
    const reason = 'local_account_admission_unavailable';
    const actionExecutor = createActionExecutor({
      executionRunCheckProtocolV2: async () => stage === 'preflight'
        ? { ok: false, errorCode, error: privateText, details: { executionRunPreflight: preflight } }
        : { ok: true, exactMachineId: 'machine-1' },
      executionRunStart: async () => ({
        ok: false, code: errorCode, message: privateText,
        details: withExecutionRunStartFailureDetails({ reason }, 'noRunCreated'),
      }),
    } as unknown as ActionExecutorDeps);
    const executeStep = createWorkflowDetachedExecutionRunStepExecutor({ actionExecutor, workDepth: 0,
      buildActionContext, resolveSharedRunConversation: async () => null,
      resolveProducerConversation: async () => null });
    const params = baseParams({ execution: { agentTarget: CLAUDE_TARGET, permissionMode: 'default',
      conversation: { kind: 'fresh' } } });

    await expect(executeStep(params)).resolves.toMatchObject({ kind: 'failed', code: errorCode });
    const events = warning.mock.calls.filter(([message]) => message === '[Workflow] Detached Run start failed');
    expect(events).toHaveLength(1);
    expect(events[0]?.[1]).toMatchObject({
      runId: params.runId,
      requestId: expect.stringMatching(/:execution-run-start$/),
      errorCode,
      runCreation: 'noRunCreated',
      ...(stage === 'preflight' ? { preflight } : { reason }),
    });
    expect(JSON.stringify(events)).not.toContain(privateText);
  });

  it.each(['execution_run_target_unavailable', 'execution_run_protocol_unsupported'] as const)(
    'retains the typed prelaunch refusal %s through Action admission and Workflow persistence', async errorCode => {
      const store = createInMemoryWorkflowCoordinatorStore();
      const params = baseParams({ execution: { agentTarget: CLAUDE_TARGET, permissionMode: 'default',
        conversation: { kind: 'fresh' } } });
      const executionRunStart = vi.fn(async () => { throw new Error('refused target must not launch'); });
      // Exact-Machine capability discovery is a transport boundary. Keep the
      // Action executor, noRunCreated evidence and Workflow coordinator real.
      const actionExecutor = createActionExecutor({ executionRunStart,
        // An exact Run read goes straight to its Machine, which refuses it itself.
        executionRunGet: async () => ({ ok: false, errorCode, error: errorCode }),
        executionRunCheckProtocolV2: async () => ({ ok: false, errorCode, error: errorCode }),
      } as unknown as ActionExecutorDeps);
      const executeStep = createWorkflowDetachedExecutionRunStepExecutor({ actionExecutor, workDepth: 0,
        buildActionContext, resolveSharedRunConversation: async () => null,
        resolveProducerConversation: async () => null });
      const coordinator = createWorkflowCoordinator({ store, executeStep,
        resolveWorkspace: async () => ({ ok: true, workspace: params.workspace }) });

      await expect(coordinator.run({ runId: params.runId,
        definition: { version: 1, inputs: [], defaults: params.execution, blocks: [params.step] },
        inputs: {}, executionTarget: { kind: 'detached_run' }, authorization: params.authorization,
      })).resolves.toEqual({ state: 'interrupted', reason: errorCode });
      const leaf = store.list().find(row => row.blockId === params.step.id);
      expect(leaf).toMatchObject({ lifecycle: 'failed', reason: errorCode });
      expect(leaf?.execution).toBeUndefined();
      await expect(executeStep(baseParams({ observationOnly: true }))).resolves.toEqual({
        kind: 'needs_attention', code: 'continuation_unavailable',
      });
      expect(executionRunStart).not.toHaveBeenCalled();
    },
  );

  it.each([
    { reason: 'machine_unavailable', code: 'execution_run_target_unavailable', message: 'Machine offline' },
    { reason: 'access_denied', code: RPC_ERROR_CODES.FORBIDDEN, message: undefined },
  ])('fails a new Workflow step without launching when admission returns $reason', async ({ reason, code, message }) => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const params = baseParams({ execution: { agentTarget: CLAUDE_TARGET, permissionMode: 'default',
      conversation: { kind: 'fresh' } } });
    const failureCause = { phase: 'rpc.admission.machine', errorClass: 'Error', errorCode: reason, httpStatus: 403 } as const;
    const refusal = createRpcCallError({ error: 'Forbidden', errorCode: RPC_ERROR_CODES.FORBIDDEN, failureCause });
    const executionRunStart = vi.fn(async () => { throw new Error('refused target must not launch'); });
    const executionRunCheckProtocolV2: NonNullable<ActionExecutorDeps['executionRunCheckProtocolV2']> =
      async (_sessionId, requirement, opts) =>
        await describeExecutionRunProtocolV2(async () => { throw refusal; }, 'machine-1', requirement, opts);
    const actionExecutor = createActionExecutor({ executionRunCheckProtocolV2, executionRunStart } as unknown as ActionExecutorDeps);
    const executeStep = createWorkflowDetachedExecutionRunStepExecutor({ actionExecutor, workDepth: 0,
      buildActionContext, resolveSharedRunConversation: async () => null,
      resolveProducerConversation: async () => null });
    const coordinator = createWorkflowCoordinator({ store, executeStep,
      resolveWorkspace: async () => ({ ok: true, workspace: params.workspace }) });

    await expect(coordinator.run({ runId: params.runId,
      definition: { version: 1, inputs: [], defaults: params.execution, blocks: [params.step] },
      inputs: {}, executionTarget: { kind: 'detached_run' }, authorization: params.authorization,
    })).resolves.toEqual({ state: 'interrupted', reason: code });
    expect(store.list().find(row => row.blockId === params.step.id)).toMatchObject({
      lifecycle: 'failed', reason: code, ...(message === undefined ? {} : { reasonMessage: message }), failureCause,
    });
    expect(executionRunStart).not.toHaveBeenCalled();
  });

  it('keeps the code, sentence and cause of a Machine that refused before the Run was started', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const params = baseParams({ execution: { agentTarget: CLAUDE_TARGET, permissionMode: 'default',
      conversation: { kind: 'fresh' } } });
    const refusal = refuseAgentActionWithoutRequesterSignInV1();
    // The Machine's answer is the boundary; the preflight, the Action executor and the coordinator stay real.
    const executionRunCheckProtocolV2: NonNullable<ActionExecutorDeps['executionRunCheckProtocolV2']> =
      async (_sessionId, requirement, opts) => await describeExecutionRunProtocolV2(async () => refusal, 'machine-1', requirement, opts);
    const actionExecutor = createActionExecutor({ executionRunCheckProtocolV2,
      executionRunStart: async () => { throw new Error('refused target must not launch'); },
    } as unknown as ActionExecutorDeps);
    const executeStep = createWorkflowDetachedExecutionRunStepExecutor({ actionExecutor, workDepth: 0,
      buildActionContext, resolveSharedRunConversation: async () => null,
      resolveProducerConversation: async () => null });
    const coordinator = createWorkflowCoordinator({ store, executeStep,
      resolveWorkspace: async () => ({ ok: true, workspace: params.workspace }) });

    await expect(coordinator.run({ runId: params.runId,
      definition: { version: 1, inputs: [], defaults: params.execution, blocks: [params.step] },
      inputs: {}, executionTarget: { kind: 'detached_run' }, authorization: params.authorization,
    })).resolves.toEqual({ state: 'interrupted', reason: refusal.errorCode });
    expect(store.list().find(row => row.blockId === params.step.id)).toMatchObject({ lifecycle: 'failed',
      reason: refusal.errorCode, reasonMessage: refusal.error, failureCause: { nativeErrorReason: refusal.failureCause.nativeErrorReason } });
  });

  it('holds the same Workflow invocation on native setup observation until its original Run accepts input', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const scm = createGitWorkflowWorkspaceTestDependencies();
    const location = await scm.inspectLocation({ candidatePath: process.cwd() });
    const params = baseParams({ execution: { agentTarget: CLAUDE_TARGET, permissionMode: 'default', conversation: { kind: 'fresh' } },
      workspace: { machineId: 'machine-1', directory: process.cwd(),
        checkoutRootPath: location?.inspection.rootPath ?? process.cwd() } });
    let release!: () => void;
    const consent = new Promise<void>(resolve => { release = resolve; });
    let localInputId = '';
    let starts = 0;
    const executeStep = createWorkflowDetachedExecutionRunStepExecutor({ workDepth: 0, buildActionContext,
      resolveSharedRunConversation: async () => null, resolveProducerConversation: async () => null,
      actionExecutor: { execute: async (actionId, value, context) => {
        if (actionId === 'execution.run.start') {
          starts++;
          localInputId = String(requireActionInput(value).localInputId);
          const sink = readExecutionRunWorkflowObservationSink(context?.executionRunWorkflowObservationSink);
          if (!sink) throw new Error('Missing production Workflow observation binding');
          await sink.beforeInputAdmission?.();
          await sink.commit({ kind: 'project_setup', runId: 'native', localInputId,
            operation: { version: 1, operationId: 'original-startup', revision: 2, actionId: 'execution.run.start',
              scope: { accountId: 'requester', machineId: 'machine-1' }, state: 'running', title: 'Run',
              cancellation: 'supported', createdAt: 1, startedAt: 1,
              setupReview: { kind: 'pendingApproval', code: 'project_setup_consent_required', reviewedEffectDigest: 'setup',
                reviewedEffect: { commands: [] } },
              domainRef: { kind: 'projectCommand', purpose: 'setup', serverId: 'home', machineId: 'machine-1',
                workspaceRefId: 'workspace', cwd: params.workspace.directory } } });
          await consent;
          await sink.commit({ kind: 'input_accepted', runId: 'native', localInputId, acceptedAtMs: Date.now() });
          return { ok: true, result: { runId: 'native', callId: 'call', sidechainId: 'side' } };
        }
        if (actionId === 'execution.run.get') return { ok: true, result: completedRun('native', localInputId, { done: true }) };
        throw new Error(`Unexpected Action ${actionId}`);
      } },
    });
    const coordinator = createWorkflowCoordinator({ store, executeStep,
      resolveWorkspace: createCoordinatorWorkspaceResolver({ store, projectWorkspace: params.workspace,
        scm }) });
    const running = coordinator.run({ runId: params.runId, definition: { version: 1, inputs: [], defaults: params.execution,
      blocks: [params.step] }, inputs: {}, executionTarget: { kind: 'detached_run' }, authorization: params.authorization });
    void running.catch(() => undefined);
    try {
      await expect.poll(() => store.list().find(row => row.blockId === params.step.id)?.lifecycle).toBe('needs_attention');
      const held = store.list().find(row => row.blockId === params.step.id);
      expect(held).toMatchObject({ reason: 'project_setup_consent_required', attempt: 0,
        workspace: { descriptor: { machineId: 'machine-1' } }, execution: { kind: 'action',
          input: { runId: 'native' }, awaitedOperations: [{ operationId: 'original-startup', machineId: 'machine-1' }] } });
      expect(held?.review).toBeUndefined();
      release();
      await expect(running).resolves.toMatchObject({ state: 'succeeded' });
      expect(store.list().find(row => row.blockId === params.step.id)).toMatchObject({ recordId: held?.recordId,
        lifecycle: 'completed', execution: { kind: 'detached_run', runId: 'native', localInputId } });
      expect(starts).toBe(1);
    } finally { release(); await running; }
  });

  it.each(['working', 'waiting'] as const)('gives slow preparation the full observation budget after late native acceptance (%s)', async mode => {
    vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(1_000);
    try {
      const store = createInMemoryWorkflowCoordinatorStore();
      let sink: ExecutionRunWorkflowObservationSink | null;
      let observationSink: ExecutionRunWorkflowObservationSink | null;
      let localInputId = '';
      let enteredObservation!: () => void;
      const observing = new Promise<void>((resolve) => { enteredObservation = resolve; });
      const params = baseParams();
      const authored: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: params.execution,
        blocks: [{ ...params.step, timeoutMs: 500, result: { kind: 'text' } }] };
      const executeStep = createWorkflowDetachedExecutionRunStepExecutor({ workDepth: 0, buildActionContext,
        resolveSharedRunConversation: async () => null, resolveProducerConversation: async () => null,
        actionExecutor: { execute: async (actionId, value, context) => {
          if (actionId === 'execution.run.start') {
            localInputId = String(requireActionInput(value).localInputId);
            sink = readExecutionRunWorkflowObservationSink(context?.executionRunWorkflowObservationSink);
            return { ok: true, result: { runId: 'native', callId: 'call', sidechainId: 'side' } };
          }
          if (actionId === 'execution.run.get') {
            observationSink = readExecutionRunWorkflowObservationSink(context?.executionRunWorkflowObservationSink);
            enteredObservation();
            return await new Promise<{ ok: false; errorCode: 'cancelled'; error: string }>((resolve) => {
              const settle = () => resolve({ ok: false, errorCode: 'cancelled', error: 'observation ended' });
              if (context?.signal?.aborted) settle();
              else context?.signal?.addEventListener('abort', settle, { once: true });
            });
          }
          throw new Error(`unexpected ${actionId}`);
        } },
      });
      const coordinator = createWorkflowCoordinator({ store, executeStep,
        resolveWorkspace: async () => ({ ok: true, workspace: params.workspace }),
        prepareStep: async () => { await vi.advanceTimersByTimeAsync(8_000); return {}; },
      });
      let settled = false;
      const running = coordinator.run({ runId: params.runId, definition: authored, inputs: {},
        executionTarget: params.executionTarget, authorization: params.authorization });
      void running.then(() => { settled = true; });
      await observing;
      expect(store.list().find((row) => row.blockId === params.step.id)?.observationDeadline).toBeUndefined();
      await sink!.commit({ kind: 'input_accepted', runId: 'native', localInputId, acceptedAtMs: 9_000 });
      expect(store.list().find((row) => row.blockId === params.step.id)?.observationDeadline)
        .toEqual({ kind: 'at', expiresAt: new Date(9_500).toISOString() });
      if (mode === 'waiting') {
        await vi.advanceTimersByTimeAsync(125);
        await observationSink!?.onInputAttention?.(true);
        expect(store.list().find((row) => row.blockId === params.step.id)?.observationDeadline)
          .toEqual({ kind: 'waiting_for_person', remainingMs: 375 });
        await vi.advanceTimersByTimeAsync(90_000);
        expect(settled).toBe(false);
        await observationSink!?.onInputAttention?.(false);
      }
      await vi.advanceTimersByTimeAsync(mode === 'waiting' ? 374 : 499);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect((await running).state).toBe('interrupted');
      expect(store.list().find((row) => row.blockId === params.step.id)?.reason).toBe('workflow_step_timeout');
    } finally { vi.useRealTimers(); }
  });

  it('persists detached Generate acceptance and expires the same deadline across rejoin', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(9_000);
    try {
      const store = createInMemoryWorkflowCoordinatorStore();
      const params = baseParams();
      const key = workflowInvocationKey({ runId: params.runId, blockId: params.step.id, scope: [], attempt: 0 });
      await store.ensureIntent({ key, recordId: 'held-row', runId: params.runId, blockKind: 'step', blockId: params.step.id,
        memberOrdinal: '0', path: { blockId: params.step.id, scope: [] }, attempt: 0, acceptedAtMs: 1, lifecycle: 'pending' });
      await store.commitFact({ key, lifecycle: 'waiting_for_review', result: 'prior',
        observationDeadline: { kind: 'at', expiresAt: new Date(500).toISOString() },
        execution: { kind: 'detached_run', runId: 'native', localInputId: 'prior-input',
          runtimeSelection: projectWorkflowRetainedRuntimeSelectionV1(params.execution) },
        workspace: { descriptor: params.workspace },
        review: { decision: { kind: 'generate', requestedFromContentRevision: '0' } } });
      const actions: string[] = [];
      const executeStep = createWorkflowDetachedExecutionRunStepExecutor({ workDepth: 0, buildActionContext,
        resolveSharedRunConversation: async () => null, resolveProducerConversation: async () => null,
        actionExecutor: { execute: async (actionId, value, context) => {
          actions.push(actionId);
          if (actionId === 'execution.run.send') {
            const sink = readExecutionRunWorkflowObservationSink(context?.executionRunWorkflowObservationSink);
            if (!sink) throw new Error('Expected workflow observation sink');
            await sink.commit({ kind: 'input_accepted', runId: 'native',
              localInputId: String(requireActionInput(value).localInputId), acceptedAtMs: 9_000 });
            return { ok: true, result: {} };
          }
          if (actionId === 'execution.run.get') throw new WorkflowRuntimeInterruption();
          throw new Error(`unexpected ${actionId}`);
        } },
      });
      const deps = { store, executeStep, resolveWorkspace: async () => ({ ok: true as const, workspace: params.workspace }) };
      const run = { runId: params.runId, definition: { version: 1 as const, inputs: [], defaults: params.execution,
        blocks: [{ ...params.step, timeoutMs: 500, pauseForReview: true, result: { kind: 'text' as const } }] },
        inputs: {}, executionTarget: params.executionTarget, authorization: params.authorization };
      await expect(createWorkflowCoordinator(deps).run(run)).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
      const generation = store.list().find((row) => row.blockId === params.step.id && row.attempt === 1)!;
      expect(generation.observationDeadline).toEqual({ kind: 'at', expiresAt: new Date(9_500).toISOString() });
      vi.setSystemTime(9_501);
      await createWorkflowCoordinator(deps).run(run);
      expect(actions).toEqual(['execution.run.send', 'execution.run.get']);
      expect(store.read(generation.key)).toMatchObject({ reason: 'workflow_step_timeout',
        observationDeadline: { kind: 'at', expiresAt: new Date(9_500).toISOString() } });
      expect(store.read(key)?.result).toBe('prior');
    } finally { vi.useRealTimers(); }
  });

  it('stops a late accepted native identity without the aborted signal even when reporting fails', async () => {
    const controller = new AbortController();
    const reportFailed = new Error('report_failed');
    const stops: string[] = [];
    let localInputId = '';
    const execute = createWorkflowDetachedExecutionRunStepExecutor({
      workDepth: 0, buildActionContext, resolveSharedRunConversation: async () => null, resolveProducerConversation: async () => null,
      actionExecutor: { execute: async (actionId, value, context) => {
        const input = requireActionInput(value);
        if (actionId === 'execution.run.start') {
          localInputId = String(input.localInputId);
          controller.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);
          return { ok: true, result: { runId: 'late-native', callId: 'call', sidechainId: 'side' } };
        }
        expect(context?.signal).toBeUndefined();
        if (actionId === 'execution.run.get') return { ok: true, result: stops.length === 0
          ? activeRun('late-native', localInputId) : completedRun('late-native', localInputId, 'done') };
        if (actionId === 'execution.run.stop') { stops.push(String(input.runId)); return { ok: true, result: {} }; }
        throw new Error(`unexpected ${actionId}`);
      } },
    });
    await expect(execute(baseParams({ signal: controller.signal, onInputAccepted: async () => { throw reportFailed; } })))
      .rejects.toBe(reportFailed);
    expect(stops).toEqual(['late-native']);
  });

  it('rechecks native resume-start admission after the send reports a missing retained run', async () => {
    let closed = false;
    const effects: string[] = [];
    const pauseWon = new Error('pause_won');
    const params = baseParams({
      execution: { ...baseParams().execution, profileId: 'profile' },
      beforeInputAdmission: async () => { if (closed) throw pauseWon; },
    });
    const execute = createWorkflowDetachedExecutionRunStepExecutor({
      actionExecutor: { execute: async (actionId, _input, context) => {
        if (actionId === 'execution.run.send') {
          effects.push(actionId);
          closed = true;
          return { ok: false, errorCode: 'execution_run_not_found', error: 'gone' };
        }
        await readExecutionRunWorkflowObservationSink(context?.executionRunWorkflowObservationSink)?.beforeInputAdmission?.();
        effects.push(actionId);
        throw new Error('fallback must not start');
      } },
      workDepth: 0, buildActionContext,
      resolveSharedRunConversation: async () => ({ runId: 'gone', machineId: 'machine-1', directory: '/repo',
        runtimeSelection: projectWorkflowRetainedRuntimeSelectionV1(params.execution),
        providerResumeIdentity: { kind: 'provider_session.v1', backendTarget: { kind: 'backend', backendId: 'claude' }, providerSessionId: 'resume' },
      }),
      resolveProducerConversation: async () => null,
    });
    await expect(execute(params)).rejects.toBe(pauseWon);
    expect(effects).toEqual(['execution.run.send']);
  });

  it('fences native start after asynchronous conversation preparation', async () => {
    let closed = false;
    const effects: string[] = [];
    const pauseWon = new Error('pause_won');
    const params = baseParams({
      execution: { ...baseParams().execution, profileId: 'profile' },
      beforeInputAdmission: async () => { if (closed) throw pauseWon; },
    });
    const prepared = await prepareWorkflowDetachedExecutionRunStep({
      actionExecutor: { execute: vi.fn() }, workDepth: 0, buildActionContext,
      resolveSharedRunConversation: async () => null, resolveProducerConversation: async () => null,
    }, params);
    closed = true;
    const gate = createWorkflowDetachedExecutionRunStepExecutor({
      actionExecutor: { execute: async (actionId, _input, context) => {
        await readExecutionRunWorkflowObservationSink(context?.executionRunWorkflowObservationSink)?.beforeInputAdmission?.();
        effects.push(actionId);
        throw new Error('input must not start');
      } },
      workDepth: 0, buildActionContext, resolveSharedRunConversation: async () => null, resolveProducerConversation: async () => null,
    });
    await expect(gate({ ...params, preparedStep: prepared })).rejects.toBe(pauseWon);
    expect(effects).toEqual([]);
  });
  it('same-conversation recovery preserves the previous native run and provider witness ahead of a shared decoy', async () => {
    const base = baseParams();
    const runtimeSelection = projectWorkflowRetainedRuntimeSelectionV1(base.execution);
    const providerResumeIdentity = {
      kind: 'provider_session.v1' as const,
      backendTarget: { kind: 'builtInAgent' as const, agentId: 'claude' as const },
      providerSessionId: 'provider-original',
    };
    const prepared = await prepareWorkflowDetachedExecutionRunStep({
      actionExecutor: { execute: vi.fn() }, workDepth: 0, buildActionContext,
      resolveSharedRunConversation: async () => ({ runId: 'decoy', machineId: 'machine-1', directory: '/repo', runtimeSelection }),
      resolveProducerConversation: async () => null,
    }, {
      ...base,
      invocation: { ...base.invocation, recovery: { conversation: 'same_conversation', input: { kind: 'original' } } },
      recoveryPreviousExecution: { kind: 'detached_run', runId: 'original', localInputId: 'old-input', runtimeSelection, providerResumeIdentity },
      recoveryPreviousWorkspace: base.workspace,
    } as never);
    expect(prepared.retainedConversation).toMatchObject({ runId: 'original', providerResumeIdentity, directory: '/repo' });
  });

  it('observes a current admitted input before consulting fresh selection or unsupported launch configuration', async () => {
    const actions: string[] = [];
    const deps = {
      actionExecutor: { execute: async (actionId) => {
        actions.push(actionId);
        return { ok: true, result: completedRun('exact-native', 'exact-input', 'original-result') };
      } },
      workDepth: 0, buildActionContext,
      resolveSharedRunConversation: async () => null,
      resolveProducerConversation: async () => null,
    } satisfies Parameters<typeof createWorkflowDetachedExecutionRunStepExecutor>[0];
    const execute = createWorkflowDetachedExecutionRunStepExecutor(deps);
    const params = baseParams({
      invocation: { ...baseParams().invocation, execution: { kind: 'detached_run', runId: 'exact-native', localInputId: 'exact-input' } },
      execution: { ...baseParams().execution, conversation: { kind: 'fresh' }, terminal: { mode: 'integrated' } },
    });
    const evaluatePermission = vi.spyOn(permissionPrivilege, 'assertNonEscalatingPermissionMode');
    try {
      const preparedStep = await prepareWorkflowDetachedExecutionRunStep(deps, params);
      await expect(execute({ ...params, preparedStep })).resolves.toMatchObject({ kind: 'completed', result: 'original-result' });
      expect(evaluatePermission).toHaveBeenCalledTimes(0);
    } finally {
      evaluatePermission.mockRestore();
    }
    expect(actions).toEqual(['execution.run.get']);
  });

  it.each(['defaults', 'step choices'] as const)('fresh-agent recovery uses %s in a new detached conversation', async source => {
    const base = baseParams();
    const runtimeSelection = projectWorkflowRetainedRuntimeSelectionV1({ ...base.execution, modelSelection: {
      ...base.execution.modelSelection, ref: { ...base.execution.modelSelection.ref, modelId: 'original-model' },
    } });
    const resolveSharedRunConversation = vi.fn(async () => ({ runId: 'decoy', machineId: 'machine-1', directory: '/repo', runtimeSelection }));
    const execution = source === 'step choices' ? base.execution
      : { ...base.execution, modelSelection: undefined, connectedServices: undefined };
    const prepared = await prepareWorkflowDetachedExecutionRunStep({
      actionExecutor: { execute: vi.fn() }, workDepth: 0, buildActionContext,
      resolveSharedRunConversation, resolveProducerConversation: async () => null,
    }, {
      ...base,
      execution,
      invocation: { ...base.invocation, recovery: { conversation: 'fresh_agent', input: { kind: 'original' } } },
      recoveryPreviousExecution: { kind: 'detached_run', runId: 'original', localInputId: 'old-input', runtimeSelection },
      recoveryPreviousWorkspace: base.workspace,
    } as never);
    expect(prepared.retainedConversation).toBeNull();
    expect(prepared.runtimeSelection.modelSelection).toEqual(execution.modelSelection);
    expect(prepared.runtimeSelection.connectedServices).toEqual(execution.connectedServices);
    expect(resolveSharedRunConversation).not.toHaveBeenCalled();
  });

  it('rejects a broader step permission than the immutable Run ceiling before any native mutation', async () => {
    const actionExecutor = { execute: vi.fn() };
    const execute = createWorkflowDetachedExecutionRunStepExecutor({
      actionExecutor,
      workDepth: 0, buildActionContext,
      resolveSharedRunConversation: vi.fn(),
      resolveProducerConversation: vi.fn(),
    });

    await expect(execute(baseParams({
      authorization: { admittedPermissionCeiling: 'read-only', principal: { kind: 'host' } },
      execution: { ...baseParams().execution, permissionMode: 'safe-yolo' },
    }) as never)).resolves.toEqual({
      kind: 'failed', code: 'workflow_permission_escalation_denied',
    });
    expect(actionExecutor.execute).not.toHaveBeenCalled();
  });

  it.each(['prepared', 'unprepared'] as const)('evaluates the Workflow permission ceiling once for a fresh %s step', async (path) => {
    let localInputId = '';
    const actionExecutor = {
      execute: vi.fn(async (actionId: string, value: unknown) => {
        const input = requireActionInput(value);
        if (actionId === 'execution.run.start') {
          localInputId = String(input.localInputId);
          return { ok: true as const, result: { runId: 'run-native-1', callId: 'call-1', sidechainId: 'sidechain-1' } };
        }
        if (actionId === 'execution.run.get') {
          return { ok: true as const, result: completedRun('run-native-1', localInputId, 'done') };
        }
        throw new Error(`unexpected action ${actionId}`);
      }),
    };
    const deps = {
      actionExecutor,
      workDepth: 0, buildActionContext,
      resolveSharedRunConversation: async () => null,
      resolveProducerConversation: async () => null,
    } satisfies Parameters<typeof createWorkflowDetachedExecutionRunStepExecutor>[0];
    const execute = createWorkflowDetachedExecutionRunStepExecutor(deps);
    const params = baseParams({
      execution: { ...baseParams().execution, permissionMode: undefined },
      authorization: { admittedPermissionCeiling: 'safe-yolo', principal: { kind: 'host' } },
    });
    const evaluatePermission = vi.spyOn(permissionPrivilege, 'assertNonEscalatingPermissionMode');
    try {
      const preparedStep = path === 'prepared'
        ? await prepareWorkflowDetachedExecutionRunStep(deps, params)
        : undefined;
      await expect(execute({ ...params, preparedStep })).resolves.toMatchObject({ kind: 'completed' });
      expect(actionExecutor.execute.mock.calls[0]?.[1]).toMatchObject({ permissionMode: 'default' });
      expect(evaluatePermission).toHaveBeenCalledTimes(1);
    } finally {
      evaluatePermission.mockRestore();
    }
  });

  it.each(['shared_run', 'fresh'] as const)('starts a resumable %s native Agent Run with exact selections and commits correspondence before observation', async (conversation) => {
    const events: string[] = [];
    let localInputId = '';
    let accepted: Parameters<WorkflowStepExecutor>[0]['invocation']['execution'];
    const actionExecutor = {
      execute: vi.fn(async (actionId: string, value: unknown) => {
        const input = requireActionInput(value);
        if (actionId === 'execution.run.start') {
          localInputId = String(input.localInputId);
          return { ok: true as const, result: { runId: 'run-native-1', callId: 'call-1', sidechainId: 'sidechain-1' } };
        }
        if (actionId === 'execution.run.get') {
          events.push('observe');
          return { ok: true as const, result: completedRun('run-native-1', localInputId, { changed: true }) };
        }
        if (actionId === 'execution.run.send') {
          expect(input.runId).toBe('run-native-1');
          expect(input.localInputId).not.toBe(localInputId);
          localInputId = String(input.localInputId);
          return { ok: true as const, result: { ok: true } };
        }
        throw new Error(`unexpected action ${actionId}`);
      }),
    };
    const execute = createWorkflowDetachedExecutionRunStepExecutor({
      actionExecutor,
      workDepth: 0, buildActionContext: () => ({
        ...buildActionContext(),
        surface: 'ui',
        authority: 'present_user',
        actionCaller: { kind: 'host' },
      }),
      resolveSharedRunConversation: async () => null,
      resolveProducerConversation: async () => null,
    });
    const params = baseParams({
      execution: { ...baseParams().execution, conversation: { kind: conversation },
        allowedTools: ['mcp__wilson-brief__*'], unlistedTools: 'deny' },
      onInputAccepted: async (correspondence: NonNullable<Parameters<WorkflowStepExecutor>[0]['invocation']['execution']>) => {
        accepted = correspondence;
        events.push('commit');
        localInputId = String((correspondence as { localInputId?: unknown }).localInputId);
        expect(correspondence).toEqual({
          kind: 'detached_run', runId: 'run-native-1', localInputId,
          runtimeSelection: projectWorkflowRetainedRuntimeSelectionV1(params.execution),
        });
      },
    });

    await expect(execute(params as never)).resolves.toEqual({
      kind: 'completed', result: { changed: true }, resultEncoding: 'typed',
    });
    expect(events).toEqual(['commit', 'observe']);
    expect(actionExecutor.execute).toHaveBeenNthCalledWith(1, 'execution.run.start', expect.objectContaining({
      sessionId: null,
      intent: 'agent',
      backendTarget: CLAUDE_TARGET,
      instructions: 'Implement it',
      cwd: '/repo',
      permissionMode: 'safe-yolo',
      allowedTools: ['mcp__wilson-brief__*'],
      unlistedTools: 'deny',
      retentionPolicy: 'resumable',
      runClass: 'long_lived',
      ioMode: 'request_response',
      localInputId,
      resultContract: { kind: 'json', schema: { type: 'object' } },
      modelId: 'sonnet',
      modelSelection: expect.objectContaining({ modelId: 'sonnet' }),
      sessionConfigOptionOverrides: {
        v: 1,
        updatedAt: 1,
        overrides: { effort: { value: 'high', updatedAt: 1 } },
      },
      capabilitySelection: { mcp: expect.objectContaining({ forceIncludeServerIds: ['repo'] }) },
      connectedServices: { v: 2, bindingsByServiceId: {} },
      acpSessionModeId: 'plan',
      runtimeDescriptorV1: {
        v: 1,
        agentId: 'happier.agent.claude/claude',
        agent: { backendMode: 'acp' },
      },
    }), expect.objectContaining({
      surface: 'ui',
      agentStartWorkDepth: 1,
      authority: 'present_user',
      actionCaller: {
        kind: 'workflowRun',
        runId: 'workflow-1',
        authorization: { admittedPermissionCeiling: 'safe-yolo', principal: { kind: 'host' } },
      },
      executionRunTargetMachineId: 'machine-1',
    }));
    if (conversation === 'fresh') {
      await expect(execute(baseParams({
        execution: params.execution,
        invocation: { ...params.invocation, logicalInvocationRecordId: 'generation-1',
          recovery: { conversation: 'same_conversation', input: { kind: 'original' } } },
        recoveryPreviousExecution: accepted,
        recoveryPreviousWorkspace: params.workspace,
        onInputAccepted: params.onInputAccepted,
      }) as never)).resolves.toMatchObject({ kind: 'completed' });
      expect(actionExecutor.execute.mock.calls.filter(([id]) => id === 'execution.run.start')).toHaveLength(1);
      expect(actionExecutor.execute.mock.calls.filter(([id]) => id === 'execution.run.send')).toHaveLength(1);
    }
  });

  it("starts its own Agent for a person whose Settings can't be read here, until their App says the Agent may not", async () => {
    let localInputId = '';
    const executionRunStart = vi.fn<NonNullable<ActionExecutorDeps['executionRunStart']>>(async (_sessionId, value: unknown) => {
      localInputId = String(requireActionInput(value).localInputId);
      return { runId: 'run-withheld', callId: 'call-withheld', sidechainId: 'sidechain-withheld' };
    });
    const credentials: StoredCredentials = { token: `header.${Buffer.from(JSON.stringify({ sub: 'withheld-step-person' })).toString('base64url')}.signature`, encryption: null };
    const operation = createInvocationSavedSecretOperationContextV1({ credentials, serverHttpBaseUrl: 'https://home.invalid',
      snapshot: createWithheldRequesterAccountSettings(credentials, 1), settingsWithheld: true, isCurrent: async () => true });
    const createExecutor = (held: StoredCredentials) => createCliActionExecutorHarness({ token: credentials.token, credentials: held, sessionId: 'cli',
      runtimeActionMachineId: 'machine-1', mode: 'plain', ctx: null, serverId: 'home', serverHttpBaseUrl: 'https://home.invalid', savedSecretOperationContext: operation,
      actionsSettingsProvider: createSnapshotActionSettingsProvider(() => operation.readSnapshot()!, operation) }, {
      executionRunStart,
      executionRunGet: async () => completedRun('run-withheld', localInputId, 'done'),
      executionRunCheckProtocolV2: async () => ({ ok: true, exactMachineId: 'machine-1' }),
      resolveAgentStartContext: async () => null,
    }).executor;
    const createStep = (actionExecutor: ReturnType<typeof createExecutor>) => createWorkflowDetachedExecutionRunStepExecutor({ actionExecutor,
      buildActionContext: () => buildActionContext(), workDepth: 2, resolveRoleInstructions: () => 'Read the notes.',
      resolveSharedRunConversation: async () => null, resolveProducerConversation: async () => null });
    const actionExecutor = createExecutor(credentials);
    const step = createStep(actionExecutor);
    const result = await step(baseParams());
    expect(result, JSON.stringify(result)).toMatchObject({ kind: 'completed' });

    // A saved start holds their choices itself.
    const saved = bindHeldWorkflowRun({ ...credentials }, { runId: 'workflow-1', birth: { runDataKey: '', dataEncryptionKey: '',
      launchFacts: { policy: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, workDepthLimit: 3, allowLists: DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1,
        actionChoices: ActionsSettingsV1Schema.parse({ v: 1, actions: { 'execution.run.start': { enabled: false }, 'action.spec.search': { enabled: false } } }) } } });
    expect(await createStep(createExecutor(saved))(baseParams())).toMatchObject({ kind: 'failed', code: 'action_disabled' });
    // Its Agent gets the same answer for an Action that no step names. Unknown choices leave this one on.
    for (const [held, outcome] of [[saved, { ok: false, errorCode: 'action_disabled' }], [credentials, { ok: true }]] as const) {
      expect(await createExecutor(held).execute('action.spec.search', { query: 'title' }, { surface: 'agent', authority: 'account_automation' })).toMatchObject(outcome);
    }

    expect(await actionExecutor.execute('execution.run.start', { sessionId: null, intent: 'agent', instructions: 'More work.', cwd: '/repo',
      backendTarget: { kind: 'agent', identity: { pluginId: 'acme.step', localId: 'agent' } }, permissionMode: 'default',
      retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response' }, buildActionContext()))
      .toMatchObject({ ok: false, errorCode: 'action_disabled' });

    // Their App sent what they chose. An Off for Agents stops the step here as on their own computer.
    rememberRequesterActionChoices('withheld-step-person', { settingsVersion: 2, settings: ActionsSettingsV1Schema.parse({
      v: 1, actions: { 'execution.run.start': { disabledSurfaces: ['agent'] } },
    }) });
    await operation.replaceAccountSettings(createWithheldRequesterAccountSettings(credentials, 2));
    expect(await step(baseParams())).toMatchObject({ kind: 'failed', code: 'action_disabled' });
    expect(executionRunStart).toHaveBeenCalledTimes(1);
  });

  it.skipIf(process.platform === 'win32').each(['background Run', 'Workflow step'] as const)('opens the trailing-space workspace for a %s', async entry => {
    const root = await mkdtemp(join(tmpdir(), 'happier-run-workspace-'));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    const directory = join(root, 'notes ');
    const marker = 'Contents of the trailing-space workspace';
    await mkdir(directory);
    await writeFile(join(directory, 'workspace.txt'), marker);

    let localInputId = '';
    let admittedDirectory: unknown;
    const actionExecutor = createActionExecutor({
      executionRunStart: async (_sessionId, value) => {
        const input = requireActionInput(value);
        admittedDirectory = input.cwd;
        localInputId = String(input.localInputId);
        return { runId: 'run-workspace', callId: 'call-workspace', sidechainId: 'sidechain-workspace' };
      },
      executionRunGet: async () => completedRun('run-workspace', localInputId, 'done'),
      executionRunCheckProtocolV2: async () => ({ ok: true, exactMachineId: 'machine-1' }),
    });

    if (entry === 'Workflow step') {
      const execute = createWorkflowDetachedExecutionRunStepExecutor({
        actionExecutor, buildActionContext, workDepth: 2,
        resolveRoleInstructions: () => 'Read the workspace file',
        resolveSharedRunConversation: async () => null,
        resolveProducerConversation: async () => null,
      });
      const result = await execute(baseParams({ workspace: { machineId: 'machine-1', directory, checkoutRootPath: directory } }));
      expect(result, JSON.stringify(result)).toMatchObject({ kind: 'completed' });
    } else {
      const input = bindExecutionRunStartCliInput(ExecutionRunStartCliInputSchema.parse({
        sessionId: null, cwd: directory, intent: 'agent', agent: 'claude', instructions: 'Read the workspace file',
        permissionMode: 'read-only', retention: 'resumable', runClass: 'long_lived', ioMode: 'request_response',
      }));
      const result = await actionExecutor.execute('execution.run.start', input, {
        surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' }, executionRunTargetMachineId: 'machine-1',
      });
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
    }
    expect(admittedDirectory).toBe(directory);
    await expect(readFile(join(String(admittedDirectory), 'workspace.txt'), 'utf8')).resolves.toBe(marker);
  });

  it.each([
    { retained: false, source: 'v1', targetKey: undefined },
    { retained: true, source: 'native', targetKey: undefined },
    { retained: false, source: 'account_provider_connection', targetKey: undefined },
    { retained: true, source: 'account_provider_connection', targetKey: 'agent:claude' },
    { retained: true, source: 'account_provider_connection', targetKey: 'agent:codex' },
    { retained: true, source: 'team_resource', targetKey: undefined },
  ] as const)('preserves Workflow model selection ($source, frozen=$retained, legacy target=$targetKey)', async ({ retained, source, targetKey }) => {
    let localInputId = '';
    // Native daemon transport is the boundary; the Action executor remains real.
    const executionRunStart = vi.fn<NonNullable<ActionExecutorDeps['executionRunStart']>>(async (_sessionId, value, options) => {
      await readExecutionRunWorkflowObservationSink(options?.workflowObservationSink)?.beforeInputAdmission?.();
      localInputId = String(requireActionInput(value).localInputId);
      return { runId: 'run-profile', callId: 'call-profile', sidechainId: 'sidechain-profile' };
    });
    const actionExecutor = createActionExecutor({ executionRunStart,
      executionRunGet: async () => completedRun('run-profile', localInputId, 'done'),
      executionRunCheckProtocolV2: async () => ({ ok: true, exactMachineId: 'machine-1' }),
      // A second per-step admission would refuse: the accepted leaf does not ask
      // mutable caller policy to approve the same model again.
      resolveAgentStartContext: async () => null,
    } as unknown as ActionExecutorDeps);
    const execute = createWorkflowDetachedExecutionRunStepExecutor({
      actionExecutor,
      buildActionContext: () => ({ ...buildActionContext(), sessionAgentSpawnPolicyV1: { v: 1, allowModelOverride: false },
        agentStartWorkspaceWrites: 'deny',
        agentStartContext: { caller: { kind: 'originless', runId: 'workflow-1', runDepth: 1 },
          baseline: { machineId: 'machine-1', directory: '/repo' }, roles: {}, ledSubtreeSessionIds: [],
          workDepthLimit: 4, callerPermissionCeiling: 'default', callerLimits: { workspaceWrites: 'ask' } },
      }),
      workDepth: 2,
      resolveRoleInstructions: () => 'Frozen reviewer instructions',
      resolveSharedRunConversation: async () => null,
      resolveProducerConversation: async () => null,
    });

    const frozenText = 'Original role\n\n<happier_forge_evidence v="1">Original PR comment</happier_forge_evidence>';
    const projectContext = ProjectSessionDefaultsContextSelectionV1Schema.parse({
      projectRef: { serverId: 'project-home', projectKey: 'project-1' },
      sourceRef: { serverId: 'source-home', sourceId: 'source-1' },
    });
    const beforeInputAdmission = vi.fn(async (_renderedText?: string) => {});
    const legacyRef = baseParams().execution.modelSelection.ref;
    const { providerConnectionId: _providerConnectionId, ...nativeRef } = legacyRef;
    const teamRef = { ...nativeRef, resourceId: 'team-resource', teamId: 'team-1',
      expectedResourceRevision: 1, deliveryMode: 'brokered' as const };
    const modelSelection = source === 'v1' ? baseParams().execution.modelSelection
      : { v: 2, updatedAt: 1, ref: source === 'native' ? { ...nativeRef, source }
        : source === 'account_provider_connection' ? { ...nativeRef, source, providerConnectionId: 'provider-1',
            agentTargetKey: targetKey ?? nativeRef.agentTargetKey }
          : { ...teamRef, source } };
    const result = await execute(baseParams({
      execution: { ...baseParams().execution, modelSelection, profileId: 'launch-profile-1', projectContext, workspaceWrites: 'ask' },
      beforeInputAdmission,
      ...(retained ? { input: { ...baseParams().input, renderedText: frozenText } } : {}),
    }));
    if (targetKey === 'agent:codex') {
      expect(result).toMatchObject({ kind: 'failed', code: 'invalid_parameters' });
      expect(executionRunStart).not.toHaveBeenCalled();
      return;
    }
    expect(result, JSON.stringify(result)).toMatchObject({ kind: 'completed' });
    expect(executionRunStart).toHaveBeenCalledWith(null, expect.objectContaining({
      projectContext, workspaceWrites: 'deny',
      instructions: retained ? frozenText : expect.stringContaining('Frozen reviewer instructions'),
      ...(source === 'team_resource'
        ? { teamCredentialModel: { kind: 'team_credential_provider_model', ...teamRef } }
        : { modelSelection: { ...legacyRef, providerConnectionId: source === 'account_provider_connection' ? 'provider-1' : null } }),
      sessionConfigOptionOverrides: baseParams().execution.sessionConfigOptionOverrides,
    }), expect.objectContaining({ workDepth: 3, workspaceWrites: 'deny', exactMachineId: 'machine-1',
      actionCaller: { kind: 'workflowRun', runId: 'workflow-1', authorization: baseParams().authorization },
    }));
    const start = requireActionInput(executionRunStart.mock.calls[0]![1]);
    expect(beforeInputAdmission).toHaveBeenCalledWith(start.instructions);
    expect(start).not.toHaveProperty('profileId');
    expect(start).not.toHaveProperty('profileSourceCustody');
    if (source === 'v1') {
      // Malformed qualified context is refused at the same real Action boundary before native transport.
      const startInput = { ...start, sessionId: null };
      expect(ExecutionRunStartActionRequestSchema.safeParse(startInput).success).toBe(true);
      await expect(actionExecutor.execute('execution.run.start', {
        ...startInput,
        projectContext: { sourceRef: { sourceId: 'source-1' } },
      }, buildActionContext())).resolves.toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
    }
    await expect(execute(baseParams({ authorization: { admittedPermissionCeiling: 'read-only', principal: { kind: 'host' } } })))
      .resolves.toMatchObject({ kind: 'failed', code: 'workflow_permission_escalation_denied' });
    expect(executionRunStart).toHaveBeenCalledOnce();
  });

  it.each(['explicit model', 'named pool', 'saved pool'] as const)(
    'refuses a signed guest Workflow native Run with a Team %s before opening a Run',
    async choice => {
      const service = { pluginId: 'happier.agent.claude', localId: 'anthropic' };
      const agentTargetKey = buildBackendTargetKeyV2(CLAUDE_TARGET);
      const pool = { v: 2 as const, bindingsByServiceId: {
        'happier.agent.claude/anthropic': { source: 'connected' as const, selection: 'group' as const, groupId: 'lender-pool' },
      } };
      const team = {
        agentTargetKey, teamId: 'lender-team', resourceId: 'lender-model', expectedResourceRevision: 7,
        modelId: 'lender-sonnet', deliveryMode: 'brokered' as const,
      };
      const installed: StoredCredentials = {
        token: `header.${Buffer.from(JSON.stringify({ sub: 'custodian' })).toString('base64url')}.signature`,
        encryption: null,
      };
      const credentials = bindPressedRestrictedStartToCredentials(installed, 'workflow-1', 'guest', null, undefined, {
        defaultsByAgentTargetKey: { [agentTargetKey]: pool },
        pools: [{ service, groupId: 'lender-pool', poolName: 'Lender Pool',
          models: [{ agentTargetKey, selection: { kind: 'team_credential_provider_model', ...team } }] }],
        accounts: [],
      });
      // Only the native Run transport is replaced. The Action and the Workflow step use their normal admission.
      const executionRunStart = vi.fn<NonNullable<ActionExecutorDeps['executionRunStart']>>(async () => ({
        runId: 'unexpected-run', callId: 'call', sidechainId: 'side',
      }));
      const actionExecutor = createActionExecutor({
        executionRunStart,
        executionRunCheckProtocolV2: async () => ({ ok: true, exactMachineId: 'machine-1' }),
        executionRunGet: async () => null,
      });
      const execute = createWorkflowDetachedExecutionRunStepExecutor({
        actionExecutor, workDepth: 0,
        buildActionContext: () => ({ ...buildActionContext(), machineAdmission: {
          actorAccountId: 'guest', custodianAccountId: 'custodian', machineId: 'machine-1',
          installationId: 'installation-1', role: 'use', encryptionMode: 'plain',
        } }),
        startHost: { machineId: 'machine-1', installation: undefined,
          serverHttpBaseUrl: 'https://home.invalid', credentials },
        resolveSharedRunConversation: async () => null,
        resolveProducerConversation: async () => null,
      });
      const result = await execute(baseParams({
        execution: {
          agentTarget: CLAUDE_TARGET, permissionMode: 'default', conversation: { kind: 'fresh' },
          ...(choice === 'explicit model'
            ? { modelSelection: { v: 2, updatedAt: 1, ref: { source: 'team_resource', ...team } } }
            : choice === 'named pool' ? { connectedServices: pool } : {}),
        },
      }));
      expect(result).toMatchObject({
        kind: 'failed', code: 'team_credential_provider_binding_unavailable',
        message: expect.stringContaining(choice === 'explicit model' ? team.modelId : 'Lender Pool'),
      });
      expect(executionRunStart).not.toHaveBeenCalled();
    },
  );

  it.each([
    { mode: 'plain', delivery: 'brokered', choice: 'explicit model' },
    { mode: 'plain', delivery: 'brokered', choice: 'named pool' },
    { mode: 'plain', delivery: 'direct', choice: 'explicit model' },
    { mode: 'plain', delivery: 'direct', choice: 'named pool' },
    { mode: 'e2ee', delivery: 'brokered', choice: 'explicit model' },
    { mode: 'e2ee', delivery: 'brokered', choice: 'named pool' },
    { mode: 'e2ee', delivery: 'direct', choice: 'explicit model' },
    { mode: 'plain', delivery: 'direct', choice: 'opened model' },
    { mode: 'e2ee', delivery: 'direct', choice: 'opened model' },
    { mode: 'plain', delivery: 'direct', choice: 'another opened model' },
  ] as const)('opens a $delivery Team model ($choice) for the step of a guest who left no sign-in only where the Home signs the step ($mode)', async ({ mode, delivery, choice }) => {
    const service = { pluginId: 'happier.agent.claude', localId: 'anthropic' };
    const agentTargetKey = buildBackendTargetKeyV2(CLAUDE_TARGET);
    const pool = { v: 2 as const, bindingsByServiceId: {
      'happier.agent.claude/anthropic': { source: 'connected' as const, selection: 'group' as const, groupId: 'lender-pool' },
    } };
    const team = { agentTargetKey, teamId: 'lender-team', resourceId: 'lender-model', expectedResourceRevision: 7,
      modelId: 'lender-sonnet', deliveryMode: delivery };
    const teamModel = { kind: 'team_credential_provider_model' as const, ...team };
    const opened = choice === 'opened model' || choice === 'another opened model';
    const signIns = { defaultsByAgentTargetKey: {}, accounts: [],
      ...(opened ? { teamModels: [{ selection: { ...teamModel, deliveryMode: 'direct' as const,
        modelId: choice === 'opened model' ? team.modelId : 'lender-opus' }, payload: {
        v: 1 as const, domain: 'happier.team-credential-direct-material' as const, homeServerIdentityId: 'home', teamId: team.teamId,
        resourceId: team.resourceId, resourceRevision: 7, recipientAccountId: 'guest', sourceVersion: 'source',
        sourceMember: { kind: 'provider_credential_slot' as const, connectionId: ProviderConnectionIdSchema.parse('connection'), credentialSlotId: 'apiKey' },
        material: { kind: 'provider_api_key' as const, value: 'fixture-key', runtimeBinding: {
          provider: { identity: { pluginId: 'acme.models', localId: 'models' }, definitionRevision: 1 }, endpoints: [] } } } }] } : {}),
      pools: [{ service, groupId: 'lender-pool', poolName: 'Lender Pool', models: [{ agentTargetKey, selection: teamModel }] }] };
    const installed: StoredCredentials = {
      token: `header.${Buffer.from(JSON.stringify({ sub: 'custodian' })).toString('base64url')}.signature`, encryption: null,
    };
    const credentials = mode === 'plain'
      ? bindPressedRestrictedStartToCredentials(installed, 'workflow-1', 'guest', null, undefined, signIns)
      : bindHeldWorkflowRun(installed, { runId: 'workflow-1', requesterAccountId: 'guest', birth: {
        runDataKey: '', dataEncryptionKey: '', signIns,
        launchFacts: { policy: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, workDepthLimit: 3, allowLists: DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1 },
      } });
    const reads = { homeDomainAction: vi.fn(), brokerAuthority: { accountId: 'guest', open: vi.fn() } };
    const openStepTeamModelReads = vi.fn<NonNullable<Parameters<typeof createWorkflowDetachedExecutionRunStepExecutor>[0]['openStepTeamModelReads']>>(async () => reads);
    const started: unknown[] = [];
    let localInputId = '';
    const actionExecutor = createActionExecutor({
      // The native Run opens the model through the step it belongs to.
      executionRunStart: async (_sessionId, request, context) => {
        localInputId = String(request.localInputId);
        const sink = readExecutionRunWorkflowObservationSink(context?.workflowObservationSink);
        started.push({ model: request.teamCredentialModel, reads: await sink?.openTeamModelReads?.(teamModel) });
        return { runId: 'native', callId: 'call', sidechainId: 'side' };
      },
      executionRunCheckProtocolV2: async () => ({ ok: true, exactMachineId: 'machine-1' }),
      executionRunGet: async () => completedRun('native', localInputId, { done: true }),
    });
    const execute = createWorkflowDetachedExecutionRunStepExecutor({ actionExecutor, workDepth: 0, openStepTeamModelReads,
      buildActionContext: () => ({ ...buildActionContext(), machineAdmission: {
        actorAccountId: 'guest', custodianAccountId: 'custodian', machineId: 'machine-1',
        installationId: 'installation-1', role: 'use', encryptionMode: mode,
      } }),
      startHost: { machineId: 'machine-1', installation: undefined, serverHttpBaseUrl: 'https://home.invalid', credentials },
      resolveSharedRunConversation: async () => null, resolveProducerConversation: async () => null });
    const result = await execute(baseParams({ invocationRecordId: 'step-record', execution: {
      agentTarget: CLAUDE_TARGET, permissionMode: 'default', conversation: { kind: 'fresh' },
      ...(choice === 'named pool' ? { connectedServices: pool }
        : { modelSelection: { v: 2, updatedAt: 1, ref: { source: 'team_resource', ...team } } }),
    } }));
    if (delivery === 'direct' && choice !== 'opened model') {
      expect(result).toMatchObject({ kind: 'failed', code: 'team_credential_provider_binding_unavailable' });
      expect(started).toEqual([]);
      expect(openStepTeamModelReads).not.toHaveBeenCalled();
      return;
    }
    expect(result, JSON.stringify(result)).toMatchObject({ kind: 'completed', result: { done: true } });
    expect(started).toEqual([{ model: teamModel, reads }]);
    expect(openStepTeamModelReads).toHaveBeenCalledExactlyOnceWith(teamModel, expect.objectContaining({
      workflowSessionInput: expect.objectContaining({ purpose: 'invocation', runId: 'workflow-1', invocationRecordId: 'step-record' }) }));
  });

  it.each([
    'shared', 'personal', 'same own pool', 'own to own', 'encrypted scheduled owner without a sealed grant', 'Full guest personal reopen', 'Full guest missing the current grant', 'native secondary pool becomes empty', 'installed owner reopens its recorded payer', 'own to shared', 'shared to own', 'lent Agent default', 'own single account', 'restricted shared Pool', 'direct Plain guest model', 'direct E2EE owner', 'direct keyless E2EE guest',
  ] as const)(
    'uses or refuses the current %s selection at a Workflow native Run step', async current => {
    const installedReopen = current === 'installed owner reopens its recorded payer';
    const installedOwner = installedReopen;
    const scheduledOwner = current === 'encrypted scheduled owner without a sealed grant' || installedReopen;
    const missingGrant = current === 'Full guest missing the current grant';
    const guestReopen = current === 'Full guest personal reopen' || missingGrant;
    const movesPersonalPool = current === 'own to own' || scheduledOwner || guestReopen;
    const continues = scheduledOwner || guestReopen || current === 'same own pool' || current === 'own to own'
      || current === 'own to shared' || current === 'shared to own' || current === 'lent Agent default'
      || current === 'own single account';
    const personal = current === 'personal' || continues && current !== 'shared to own';
    const secondaryPool = current === 'native secondary pool becomes empty';
    const ownMachine = scheduledOwner || secondaryPool || current === 'direct E2EE owner' || current === 'own to own';
    const usesAgentDefault = current === 'lent Agent default';
    const liveSend = current === 'same own pool';
    const plainGuest = current === 'direct Plain guest model';
    const encryptionMode = plainGuest ? 'plain' : 'e2ee';
    const restricted = current === 'restricted shared Pool';
    const explicitPool = current === 'shared' || restricted || continues && current !== 'own single account' && !usesAgentDefault;
    const direct = !personal && !explicitPool;
    const agentTarget = secondaryPool
      ? { kind: 'agent' as const, identity: { pluginId: 'happier.agent.opencode', localId: 'opencode' } }
      : personal ? CLAUDE_TARGET
      : { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } };
    const service = personal || secondaryPool ? { pluginId: 'happier.agent.claude', localId: 'anthropic' }
      : { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
    const serviceId = `${service.pluginId}/${service.localId}`;
    const agentTargetKey = buildBackendTargetKeyV2(agentTarget);
    const groupId = 'native-work';
    const accountId = 'my-account';
    const secondAccountId = 'other-account';
    let activePersonalAccount = personal || secondaryPool ? accountId : null;
    let poolIsEmpty = false;
    let originalAccountUnavailable = false;
    const profile = { v: 2 as const, bindingsByServiceId: {
      [serviceId]: { source: 'connected' as const, selection: 'profile' as const, profileId: accountId },
    } };
    const poolName = 'Native Work';
    const binding = { service, groupId };
    const pool = { v: 2 as const, bindingsByServiceId: {
      [serviceId]: { source: 'connected' as const, selection: 'group' as const, groupId },
    } };
    const teamModel = {
      kind: 'team_credential_provider_model' as const, agentTargetKey, teamId: 'lender-team', resourceId: 'lender-model',
      expectedResourceRevision: 7, modelId: 'lender-sonnet', deliveryMode: direct ? 'direct' as const : 'brokered' as const,
    };
    const replacementModel = {
      ...teamModel, resourceId: 'other-lender-model', expectedResourceRevision: 8, modelId: 'replacement-model',
    };
    let activeModel = teamModel;
    let withdrawn = false;
    const poolReads: string[] = [];
    const requesterAccountId = ownMachine ? 'native-pool-owner' : 'native-pool-guest';
    const machineId = 'machine-1';
    const installationId = 'installation-1';
    const serverId = 'native-pool-home';
    const requester: StoredCredentials = {
      token: `header.${Buffer.from(JSON.stringify({
        sub: requesterAccountId,
        ...(restricted ? {
          sid: 'workflow-requester-sign-in',
          provenance: { v: 1, kind: 'restricted_machine', authority: 'account_automation' },
          restrictedMachine: { v: 1, homeId: serverId, machineId, installationId },
        } : {}),
      })).toString('base64url')}.signature`,
      encryption: ownMachine ? { type: 'legacy', secret: new Uint8Array(32).fill(23) } : null,
    };
    const readOwnCurrentness = createAccountEncryptionCurrentnessRequestFixture(requester);
    const credentials = plainGuest || installedOwner ? requester : bindHeldWorkflowRun(requester, { runId: 'workflow-1', requesterAccountId, birth: {
      runDataKey: '', dataEncryptionKey: '',
      launchFacts: { policy: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, workDepthLimit: 3, allowLists: DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1 },
      signIns: { defaultsByAgentTargetKey: { [agentTargetKey]: pool },
        pools: [personal || restricted ? { ...binding, poolName, models: [{ agentTargetKey, selection: teamModel }] } : { ...binding, accountId }],
        // The account grants are already sealed for this installation by other steps that name them.
        accounts: [accountId, ...(movesPersonalPool && !scheduledOwner && !missingGrant ? [secondAccountId] : [])].map(grantedAccountId => ({
          account: { service, accountId: grantedAccountId },
          content: {
            kind: 'connectedService', authenticationModeId: 'oauth', credentialRevision: `csr_${'0'.repeat(22)}`,
            payload: { v: 1, values: { accessToken: 'example-token', expiresAtMs: String(Date.now() + 60_000) } },
          },
        })),
      },
    } });
    const serverHttpBaseUrl = 'https://native-pool.invalid';
    const features = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      features: {}, capabilities: { serverIdentity: { serverIdentityId: serverId } },
    }), { status: 200 }));
    bindApiSessionSocketMock(vi.mocked(io), createApiSessionSocketStub());
    onTestFinished(() => { features.mockRestore(); vi.mocked(io).mockRestore(); });
    const homeCatalog = vi.spyOn(axios, 'request').mockImplementation(async config => {
      expect(config.url).toBe(`${serverHttpBaseUrl}${TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1}`);
      expect(config.headers?.Authorization ?? config.headers?.authorization).toBe(`Bearer ${credentials.token}`);
      const request = TeamCredentialResourceDiscoverInputV1Schema.parse(config.data);
      expect(request).toMatchObject({ teamIds: [activeModel.teamId], resourceIds: [activeModel.resourceId], executionMachineId: machineId });
      const applications = request.applications ?? (request.application ? [request.application] : []);
      const protocol = personal ? 'anthropic' : 'openai-responses';
      const application = applications.find(application => !('kind' in application) && application.protocol === protocol);
      if (!application) throw new Error(`Requester did not ask for a ${protocol} Provider application`);
      const resources = withdrawn ? [] : [{
        id: activeModel.resourceId, teamId: activeModel.teamId, displayName: null, sourceOwnerDisplayName: 'Lender',
        resourceRevision: activeModel.expectedResourceRevision, connectedServiceSelections: [],
        readiness: { kind: 'available' }, recoveryAction: null, mayBroker: !direct, mayReceiveDirect: direct,
        directMaterialState: direct ? 'current' : 'never_delivered', sessionUsePolicy: 'personal_allowed',
        sourcePresentation: { kind: 'connected_service', service }, providerModels: [{ selection: activeModel,
          application, descriptor: { id: activeModel.modelId, name: activeModel.modelId },
          sourceRevision: 'fixture-catalog', availability: 'available',
        }],
      }];
      return { status: 200, data: TeamCredentialResourceDiscoveryPageV1Schema.parse({
        resources, nextCursor: null, failures: [],
        ...(applications.length > 1 ? { applicationPages: applications.map(query => ({
          resources: query === application ? resources : [], nextCursor: null,
        })) } : {}),
      }) };
    });
    onTestFinished(() => homeCatalog.mockRestore());
    const currentGroup = () => QualifiedConnectedAccountGroupResponseV4Schema.parse({ group: {
      v: 1, ref: binding, incarnation: 'native-work-incarnation', displayName: poolName, policy: { v: 2 },
      activeConnectedAccountId: activePersonalAccount,
      ...(!activePersonalAccount && !poolIsEmpty ? { activeTeamCredentialMemberKey: 'shared' } : {}),
      generation: 2, runtimeStateRevision: 2, state: { v: 1 }, createdAt: 1, updatedAt: 2,
      members: poolIsEmpty ? [] : [{ v: 1, connectedAccountId: accountId, state: { v: 1 }, priority: 1, enabled: true, createdAt: 1, updatedAt: 1 },
        { v: 1, connectedAccountId: secondAccountId, state: { v: 1 }, priority: 3, enabled: true, createdAt: 1, updatedAt: 1 },
        { v: 1, memberKey: 'shared', teamCredential: { teamId: activeModel.teamId, resourceId: activeModel.resourceId },
          state: { v: 1 }, priority: 2, enabled: true, createdAt: 1, updatedAt: 1 }],
    } });
    const home = vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
      expect(new URL(url).origin).toBe(serverHttpBaseUrl);
      expect(config?.headers?.Authorization ?? config?.headers?.authorization).toBe(`Bearer ${credentials.token}`);
      const path = new URL(url).pathname;
      if (path === '/v1/account/profile') return { status: 200, data: { id: requesterAccountId } };
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: encryptionMode, updatedAt: 1 } };
      if (path === '/v2/account/settings') return { status: 200, data: encryptionMode === 'plain'
        ? { content: { t: 'plain', v: {} }, version: 1 } : { content: null, version: 0 } };
      if (path === '/v1/account/encryption/currentness') {
        if (ownMachine) return readOwnCurrentness();
        return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: encryptionMode,
          contentKeyFingerprint: encryptionMode === 'plain' ? null : '00'.repeat(32) }) };
      }
      if (path !== '/v4/connect/qualified/group') throw new Error(`Unexpected Home GET ${path}`);
      poolReads.push(activePersonalAccount ?? activeModel.resourceId);
      return { status: 200, data: currentGroup() };
    });
    onTestFinished(() => home.mockRestore());
    const transport = createWorkflowRunMachineTransport({
      runId: 'workflow-1', credentials, requesterWorkAttributionV1: { serverId, accountId: requesterAccountId, machineId, installationId },
      machineAdmission: { actorAccountId: requesterAccountId, custodianAccountId: ownMachine ? requesterAccountId : 'custodian',
        machineId, installationId, role: ownMachine ? 'manage' : 'use', encryptionMode },
      boundary: { serverId, serverHttpBaseUrl, getObservedServerIdentityId: () => serverId, happyHomeDir: tmpdir() },
      isCurrent: async () => true,
      transport: { machineId, invoke: async () => { throw new Error('Requester bootstrap uses the admitted Home'); } },
    });
    onTestFinished(() => transport.dispose());
    const requesterContext = await transport.resolveActionRequesterContext().catch((error: unknown) => {
      throw new Error(`The requester bootstrap failed after ${home.mock.calls.map(([url]) => url).join(', ')}`, { cause: error });
    });
    expect(requesterContext?.requesterSessionBootstrap?.attribution.accountId).toBe(requesterAccountId);

    const providerResumeIdentity = {
      kind: 'provider_session.v1' as const,
      backendTarget: { kind: 'backend' as const, backendId: personal ? 'claude' : 'codex', sourceKind: 'built_in' as const },
      providerSessionId: 'held-workflow-provider-conversation',
    };
    const nativeRequests: unknown[] = [];
    const nativeAccounts: Array<string | undefined> = [];
    const setupHeld = Promise.withResolvers<string>();
    const releaseSetup = Promise.withResolvers<void>();
    const ready = Promise.withResolvers<void>();
    onTestFinished(() => { releaseSetup.resolve(); });
    let localInputId = '';
    let runId = '';
    const executionRunStart: NonNullable<ActionExecutorDeps['executionRunStart']> = async (_sessionId, request, context) => {
      expect(context?.requesterWorkAttributionV1?.accountId).toBe(installedOwner ? undefined : requesterAccountId);
      const binding = movesPersonalPool || originalAccountUnavailable
        ? ConnectedServiceBindingsV2Schema.parse(request.connectedServices).bindingsByServiceId[serviceId]
        : undefined;
      if (originalAccountUnavailable && binding?.source === 'connected'
        && binding.selection === 'profile' && binding.profileId === accountId) {
        throw createActionExecuteFailureError({
          ok: false, errorCode: 'connected_service_credential_reconnect_required',
          error: 'Reconnect the selected account to continue', effectAttempted: false,
        });
      }
      nativeRequests.push(request);
      if (movesPersonalPool) {
        const member = binding?.source === 'connected' && binding.selection === 'group'
          ? readActiveConnectedAccountPoolMemberV4(currentGroup().group) : null;
        nativeAccounts.push(binding?.source === 'connected' && binding.selection === 'profile'
          ? binding.profileId : member?.kind === 'personal' ? member.accountId : undefined);
      }
      localInputId = String(request.localInputId);
      runId = deriveExecutionRunIdFromActionRequestId(String(context?.actionRequestId));
      if (installedReopen) {
        const sink = readExecutionRunWorkflowObservationSink(context?.workflowObservationSink);
        if (!sink) throw new Error('Expected the Workflow observation sink');
        const payer = nativeAccounts.at(-1);
        if (!payer) throw new Error('Expected the native Run to select an account');
        await sink.commit({ kind: 'input_accepted', runId, localInputId, acceptedAtMs: 1,
          appliedConnectedServices: { v: 2, bindingsByServiceId: { [serviceId]: binding?.source === 'connected' && binding.selection === 'group'
            ? { source: 'connected', selection: 'group', groupId, appliedProfileId: payer }
            : { source: 'connected', selection: 'profile', profileId: payer } } } });
      }
      if (current === 'shared' && nativeRequests.length === 1) {
        const sink = readExecutionRunWorkflowObservationSink(context?.workflowObservationSink);
        if (!sink) throw new Error('Expected the Workflow observation sink');
        await sink.commit({ kind: 'project_setup', runId, localInputId,
          operation: { version: 1, operationId: 'original-setup', revision: 2, actionId: 'execution.run.start',
            scope: { accountId: requesterAccountId, machineId }, state: 'running', title: 'Run',
            cancellation: 'supported', createdAt: 1, startedAt: 1,
            setupReview: { kind: 'pendingApproval', code: 'project_setup_consent_required', reviewedEffectDigest: 'setup',
              reviewedEffect: { commands: [] } },
            domainRef: { kind: 'projectCommand', purpose: 'setup', serverId, machineId,
              workspaceRefId: 'workspace', cwd: '/repo' } } });
        await releaseSetup.promise;
        ready.resolve();
      }
      return { runId, callId: 'call', sidechainId: 'side' };
    };
    let storedExecution: string | undefined;
    const readStoredExecution = () => {
      if (!storedExecution) throw new Error('Expected the accepted Execution Run correspondence');
      const execution = WorkflowProgressEnvelopeV1Schema.parse(JSON.parse(storedExecution)).execution;
      if (execution?.kind !== 'detached_run') throw new Error('Expected a detached Run');
      return execution;
    };
    const createExecutor = () => createWorkflowDetachedExecutionRunStepExecutor({
      actionExecutor: createActionExecutor({
        executionRunStart,
        executionRunCheckProtocolV2: async () => ({ ok: true, exactMachineId: machineId }),
        detachedExecutionRunSend: async (_sessionId, request) => {
          if (!liveSend) return { ok: false, errorCode: 'execution_run_not_found', error: 'gone' };
          expect(request.runId).toBe(runId);
          localInputId = String(request.localInputId);
          return { ok: true };
        },
        executionRunGet: async () => {
          const completed = completedRun(runId, localInputId, { done: true });
          if (personal && !continues) return completed;
          if (current === 'shared') await ready.promise;
          return { run: { ...completed.run, backendTarget: { kind: 'builtInAgent', agentId: personal ? 'claude' : 'codex' },
            ...(current === 'shared' || continues ? { resumeHandle: providerResumeIdentity } : {}) } };
        },
      }),
      workDepth: 0,
      buildActionContext: () => installedOwner ? buildActionContext() : ({
        ...buildActionContext(), ...requesterContext,
        requesterWorkAttributionV1: requesterContext?.requesterSessionBootstrap?.attribution }),
      startHost: { machineId, installation: undefined, serverHttpBaseUrl, credentials },
      resolveSharedRunConversation: async () => null,
      resolveProducerConversation: async () => {
        if (!storedExecution) return null;
        const execution = readStoredExecution();
        return { ...execution, machineId, directory: '/repo' };
      },
    });
    const noFallback = { v: 2 as const, bindingsByServiceId: {} };
    const { kind: _kind, ...teamModelRef } = teamModel;
    const startingModel = { v: 2 as const, updatedAt: 1,
      ref: { source: 'native' as const, agentTargetKey, modelId: teamModel.modelId } };
    const automationCause = scheduledOwner ? AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'schedule',
      triggerId: 'schedule-1', triggerRevision: 1, occurredAt: 1, evidence: { scheduledFor: 1 }, occurrenceKey: 'A'.repeat(43) }) : undefined;
    const first = baseParams({
      ...(automationCause ? { automationCause } : {}),
      execution: { agentTarget, permissionMode: 'default', conversation: { kind: 'fresh' },
        ...(explicitPool ? { connectedServices: pool } : {}),
        ...(continues ? { modelSelection: startingModel,
          ...(!usesAgentDefault ? { connectedServices: current === 'own single account' ? profile : pool } : {}),
        } : {}),
        ...(plainGuest ? { connectedServices: noFallback, modelSelection: { v: 2, updatedAt: 1,
          ref: { source: 'team_resource', ...teamModelRef } } } : {}) },
    });
    if (secondaryPool) {
      const step = { ...first, execution: { ...first.execution, connectedServices: { v: 2 as const, bindingsByServiceId: {
        ...pool.bindingsByServiceId,
        'happier.agent.codex/openai-codex': { source: 'connected' as const, selection: 'profile' as const, profileId: 'primary-openai' },
      } }, modelSelection: { ...startingModel, ref: { ...startingModel.ref, modelId: 'openai/gpt-5.4' } } } };
      await expect(createExecutor()(step)).resolves.toMatchObject({ kind: 'completed' });
      expect(nativeRequests).toHaveLength(1);
      activePersonalAccount = null;
      poolIsEmpty = true;
      const result = await createExecutor()({ ...step,
        invocation: { ...step.invocation, logicalInvocationRecordId: 'after-pool-emptied' } });
      expect(result).toMatchObject({ kind: 'failed', code: 'no_eligible_member', message: expect.stringContaining(poolName) });
      expect(nativeRequests).toHaveLength(1);
      return;
    }
    if (continues) {
      const save = (params: ReturnType<typeof baseParams>) => async (execution: Parameters<Parameters<WorkflowStepExecutor>[0]['onInputAccepted']>[0]) => {
        storedExecution = JSON.stringify({ ...params.invocation, execution });
      };
      const record = (params: ReturnType<typeof baseParams>) => ({
        onInputAccepted: save(params),
        onExecutionObservation: async ({ execution }: Parameters<NonNullable<Parameters<WorkflowStepExecutor>[0]['onExecutionObservation']>>[0]) => {
          if (execution?.kind === 'detached_run') await save(params)(execution);
        },
      });
      const exec = createExecutor();
      await expect(exec({ ...first, ...record(first) })).resolves.toMatchObject({ kind: 'completed' });
      const previous = readStoredExecution();
      expect(previous.providerResumeIdentity).toEqual(providerResumeIdentity);
      expect(nativeRequests[0]).toMatchObject(personal
        ? { connectedServices: installedReopen ? pool : profile, modelId: startingModel.ref.modelId }
        : { teamCredentialModel: teamModel, modelId: teamModel.modelId });
      if (movesPersonalPool) activePersonalAccount = secondAccountId;
      if (current === 'own to shared') activePersonalAccount = null;
      if (current === 'shared to own') activePersonalAccount = accountId;

      const next = baseParams({
        ...(automationCause ? { automationCause } : {}),
        invocation: { ...first.invocation, logicalInvocationRecordId: 'continue-invocation' },
        execution: { agentTarget, permissionMode: 'default',
          ...(!usesAgentDefault ? { connectedServices: current === 'own single account' ? profile : pool } : {}),
          ...(current === 'shared to own' || usesAgentDefault ? { modelSelection: startingModel } : {}),
          conversation: { kind: 'from_step', producer: { blockId: first.step.id, scope: { kind: 'current' } } } },
      });
      if (scheduledOwner || missingGrant) {
        const retry = baseParams({
          ...(automationCause ? { automationCause } : {}),
          execution: next.execution,
          invocation: { ...next.invocation, attempt: '1', logicalInvocationRecordId: 'same-conversation-retry',
            recovery: { conversation: 'same_conversation', input: { kind: 'original' } } },
          recoveryPreviousExecution: previous, recoveryPreviousWorkspace: next.workspace,
        });
        await expect(createExecutor()(retry)).resolves.toMatchObject({ kind: 'completed' });
        expect(nativeAccounts).toEqual([accountId, accountId]);
        expect(nativeRequests[1]).toMatchObject({ connectedServices: profile, resumeHandle: providerResumeIdentity });
        if (installedReopen) {
          expect(previous.runtimeSelection?.connectedServices).toMatchObject({ bindingsByServiceId: {
            [serviceId]: { selection: 'group', groupId, appliedProfileId: accountId },
          } });
          await expect(createExecutor()({ ...retry,
            invocation: { ...retry.invocation, logicalInvocationRecordId: 'legacy-payer-missing' },
            recoveryPreviousExecution: { ...previous, runtimeSelection: { ...previous.runtimeSelection, connectedServices: pool } },
          })).resolves.toMatchObject({ kind: 'needs_attention', code: 'continuation_unavailable' });
          expect(nativeAccounts).toEqual([accountId, accountId]);
          await expect(createExecutor()({ ...retry, invocation: { ...retry.invocation, logicalInvocationRecordId: 'fresh-payer',
            recovery: { conversation: 'fresh_agent', input: { kind: 'original' } },
          } })).resolves.toMatchObject({ kind: 'completed' });
          expect(nativeAccounts).toEqual([accountId, accountId, secondAccountId]);
          return;
        }
        if (scheduledOwner) {
          originalAccountUnavailable = true;
          await expect(createExecutor()({ ...retry, invocation: { ...retry.invocation, logicalInvocationRecordId: 'unavailable-original-payer' } }))
            .resolves.toMatchObject({ kind: 'failed', code: 'connected_service_credential_reconnect_required' });
          expect(nativeAccounts).toEqual([accountId, accountId]);
          originalAccountUnavailable = false;
        }
        nativeAccounts.pop();
        nativeRequests.pop();
      }
      const readsBeforeContinuing = [...poolReads];
      if (current === 'shared to own') {
        await expect(createExecutor()({ ...next, execution: { ...next.execution, modelSelection: {
          ...startingModel, ref: { ...startingModel.ref, modelId: replacementModel.modelId },
        } } })).resolves.toMatchObject({ kind: 'needs_attention', code: 'workflow_conversation_unavailable' });
        expect(nativeRequests).toHaveLength(1);
      }
      const continueExecution = liveSend ? exec : createExecutor();
      const result = await continueExecution({ ...next, ...record(next) });
      if (missingGrant) {
        expect(result).toMatchObject({ kind: 'failed', code: 'connected_account_not_lendable' });
        await expect(createExecutor()({ ...next,
          invocation: { ...next.invocation, attempt: '1', logicalInvocationRecordId: 'fresh-retry',
            recovery: { conversation: 'fresh_agent', input: { kind: 'original' } } },
          execution: { ...next.execution, modelSelection: startingModel },
          recoveryPreviousExecution: previous, recoveryPreviousWorkspace: next.workspace,
        })).resolves.toMatchObject({ kind: 'failed', code: 'connected_account_not_lendable' });
        expect(nativeAccounts).toEqual([accountId]);
        expect(nativeRequests).toHaveLength(1);
        return;
      }
      expect(result, JSON.stringify({ result, retained: previous.runtimeSelection,
        requested: projectWorkflowRetainedRuntimeSelectionV1(next.execution), poolReads })).toMatchObject({ kind: 'completed' });
      const continued = readStoredExecution();
      if (guestReopen || scheduledOwner) {
        expect(nativeAccounts).toEqual([accountId, secondAccountId]);
        expect(nativeRequests[1]).toMatchObject({ modelId: startingModel.ref.modelId, resumeHandle: providerResumeIdentity });
        expect(continued.runtimeSelection?.connectedServices?.bindingsByServiceId[serviceId]).toMatchObject({
          source: 'connected', selection: 'group', groupId, appliedProfileId: secondAccountId,
        });
        expect(poolReads).toEqual([...readsBeforeContinuing, secondAccountId]);
        return;
      }
      if (liveSend || !movesPersonalPool && current !== 'own to shared') {
        expect(continued.runtimeSelection).toEqual(previous.runtimeSelection);
      }
      if (liveSend) {
        expect(continued.runId).toBe(previous.runId);
        expect(nativeRequests).toHaveLength(1);
        expect(poolReads).toEqual(readsBeforeContinuing);
        return;
      }
      const selectedProfile = movesPersonalPool ? { ...profile, bindingsByServiceId: {
        [serviceId]: { ...profile.bindingsByServiceId[serviceId], profileId: secondAccountId },
      } } : profile;
      const resumedStart = personal && current !== 'own to shared'
        ? { connectedServices: selectedProfile, modelId: startingModel.ref.modelId, resumeHandle: providerResumeIdentity }
        : { teamCredentialModel: teamModel, modelId: teamModel.modelId, resumeHandle: providerResumeIdentity };
      expect(nativeRequests[1]).toMatchObject(resumedStart);
      if (current === 'own to own') expect(nativeAccounts).toEqual([accountId, secondAccountId]);

      await expect(createExecutor()({ ...next, invocation: { ...next.invocation, attempt: '1', logicalInvocationRecordId: 'retry-invocation',
        recovery: { conversation: 'same_conversation', input: { kind: 'original' } } },
      recoveryPreviousExecution: continued, recoveryPreviousWorkspace: next.workspace })).resolves.toMatchObject({ kind: 'completed' });
      expect(nativeRequests[2]).toMatchObject(resumedStart);
      const reopenReads = movesPersonalPool ? [secondAccountId]
        : current === 'own to shared' ? [teamModel.resourceId] : usesAgentDefault ? [accountId] : [];
      expect(poolReads).toEqual([...readsBeforeContinuing, ...reopenReads]);
      if (current === 'own to own') {
        await expect(createExecutor()({ ...next,
          invocation: { ...next.invocation, attempt: '1', logicalInvocationRecordId: 'fresh-retry',
            recovery: { conversation: 'fresh_agent', input: { kind: 'original' } } },
          execution: { ...next.execution, modelSelection: startingModel },
          recoveryPreviousExecution: previous, recoveryPreviousWorkspace: next.workspace,
        })).resolves.toMatchObject({ kind: 'completed' });
        expect(nativeAccounts.at(-1)).toBe(secondAccountId);
        expect(nativeRequests.at(-1)).toMatchObject({ modelId: startingModel.ref.modelId, connectedServices: {
          v: 2, bindingsByServiceId: { [serviceId]: { source: 'connected', selection: 'profile', profileId: secondAccountId } },
        } });
        expect(poolReads.at(-1)).toBe(secondAccountId);
        expect(nativeRequests.at(-1)).not.toHaveProperty('resumeHandle');
      }
      return;
    }
    if (personal) {
      await expect(createExecutor()(first)).resolves.toMatchObject({ kind: 'completed', result: { done: true } });
      expect(nativeRequests).toEqual([expect.objectContaining({ connectedServices: { v: 2, bindingsByServiceId: {
        [serviceId]: { source: 'connected', selection: 'profile', profileId: accountId },
      } } })]);
      return;
    }
    if (restricted || current === 'direct keyless E2EE guest') {
      await expect(createExecutor()(first)).resolves.toMatchObject({
        kind: 'failed', code: 'team_credential_provider_binding_unavailable', message: expect.stringContaining(poolName),
      });
      expect(nativeRequests).toEqual([]);
      if (restricted) expect(poolReads).toEqual([]);
      return;
    }
    if (direct) {
      const result = await createExecutor()(first);
      expect(result, JSON.stringify(result)).toMatchObject({ kind: 'completed', result: { done: true } });
      expect(nativeRequests).toEqual([expect.objectContaining({ teamCredentialModel: teamModel, connectedServices: noFallback })]);
      expect(poolReads).toEqual(plainGuest ? [] : [teamModel.resourceId]);
      return;
    }
    const exactSelection = {
      modelSelection: { v: 2, ref: { source: 'team_resource', resourceId: teamModel.resourceId, modelId: teamModel.modelId } },
      connectedServices: pool,
    };
    const firstClaim = new AbortController();
    const running = createExecutor()({
      ...first, signal: firstClaim.signal,
      onExecutionObservation: async observation => {
        if (observation.execution.kind === 'action') {
          setupHeld.resolve(JSON.stringify({ ...first.invocation, execution: observation.execution }));
        }
      },
    });
    const checkpoint = await Promise.race([setupHeld.promise, running.then(result => {
      expect(result).toMatchObject({ kind: 'completed', result: { done: true } });
      throw new Error('Missing native setup observation before the original Run started');
    })]);
    const setup = WorkflowProgressEnvelopeV1Schema.parse(JSON.parse(checkpoint)).execution;
    expect(setup).toMatchObject({ kind: 'action', input: { runId, runtimeSelection: exactSelection } });
    expect(nativeRequests[0]).toMatchObject({ teamCredentialModel: teamModel, modelId: teamModel.modelId, connectedServices: noFallback });
    activeModel = replacementModel;
    firstClaim.abort();
    const replacement = createExecutor();
    let storedProgress: string | undefined;
    const reclaimed = replacement({
      ...first, invocation: { ...first.invocation, execution: setup },
      onExecutionObservation: async observation => {
        if (observation.execution.kind === 'detached_run') {
          storedProgress = JSON.stringify({ ...first.invocation, execution: observation.execution });
        }
      },
    });
    releaseSetup.resolve();
    const reclaimedResult = await reclaimed;
    expect(reclaimedResult, JSON.stringify(reclaimedResult)).toMatchObject({ kind: 'completed' });
    await expect(running).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
    if (!storedProgress) throw new Error('Native launch did not publish Workflow Progress');
    const previous = WorkflowProgressEnvelopeV1Schema.parse(JSON.parse(storedProgress)).execution;
    expect(previous).toMatchObject({ kind: 'detached_run', providerResumeIdentity, runtimeSelection: exactSelection });
    await expect(createExecutor()({ ...first, invocation: { ...first.invocation, execution: previous } }))
      .resolves.toMatchObject({ kind: 'completed' });
    expect(nativeRequests).toHaveLength(1);
    await expect(replacement(baseParams({
      invocation: { ...first.invocation, attempt: '1', logicalInvocationRecordId: 'recovery-invocation',
        recovery: { conversation: 'same_conversation', input: { kind: 'original' } } },
      execution: first.execution,
      recoveryPreviousExecution: previous,
      recoveryPreviousWorkspace: first.workspace,
    }))).resolves.toMatchObject({ kind: 'completed' });
    expect(nativeRequests[1]).toMatchObject({
      teamCredentialModel: teamModel, modelId: teamModel.modelId,
      connectedServices: noFallback, resumeHandle: providerResumeIdentity,
    });
    expect(poolReads).toEqual([teamModel.resourceId]);

    const distinct = { ...first, invocation: { ...first.invocation, logicalInvocationRecordId: 'later-step' } };
    await expect(replacement(distinct)).resolves.toMatchObject({ kind: 'completed' });
    expect(nativeRequests[2]).toMatchObject({ teamCredentialModel: replacementModel, connectedServices: noFallback });
    expect(poolReads).toEqual([teamModel.resourceId, replacementModel.resourceId]);

    const freshRetry = baseParams({
      invocation: { ...first.invocation, attempt: '1', logicalInvocationRecordId: 'fresh-shared-retry',
        recovery: { conversation: 'fresh_agent', input: { kind: 'original' } } },
      execution: first.execution,
      recoveryPreviousExecution: previous, recoveryPreviousWorkspace: first.workspace,
    });
    await expect(replacement(freshRetry)).resolves.toMatchObject({ kind: 'completed' });
    expect(nativeRequests[3]).toMatchObject({ teamCredentialModel: replacementModel, connectedServices: noFallback });
    expect(nativeRequests[3]).not.toHaveProperty('resumeHandle');
    expect(poolReads).toEqual([teamModel.resourceId, replacementModel.resourceId, replacementModel.resourceId]);

    withdrawn = true;
    await expect(replacement({ ...first, invocation: { ...first.invocation, logicalInvocationRecordId: 'after-withdrawal' } }))
      .resolves.toMatchObject({ kind: 'failed', code: teamCredentialRefusalCodeV1('access_removed'), message: expect.stringContaining(poolName) });
    await expect(replacement({ ...freshRetry, invocation: { ...freshRetry.invocation, logicalInvocationRecordId: 'fresh-retry-after-withdrawal' } }))
      .resolves.toMatchObject({ kind: 'failed', code: teamCredentialRefusalCodeV1('access_removed'), message: expect.stringContaining(poolName) });
    expect(nativeRequests).toHaveLength(4);
  });

  it('keeps omitted, explicit-null, and equal-default Run selections distinct at Action admission', async () => {
    const starts: Record<string, unknown>[] = [];
    const actionExecutor = { execute: vi.fn(async (actionId: string, value: unknown) => {
      const input = requireActionInput(value);
      if (actionId !== 'execution.run.start') throw new Error(`unexpected action ${actionId}`);
      starts.push(input);
      return {
        ok: false as const,
        errorCode: 'execution_run_failed',
        error: 'execution_run_failed',
        details: { runCreation: 'noRunCreated' },
      };
    }) };
    const execute = createWorkflowDetachedExecutionRunStepExecutor({
      actionExecutor,
      workDepth: 0, buildActionContext,
      resolveSharedRunConversation: async () => null,
      resolveProducerConversation: async () => null,
    });
    const authored = baseParams().execution;
    const { runtimeDescriptorV1: _runtimeDescriptorV1, ...withoutRuntimeDescriptor } = authored;

    await execute(baseParams({ execution: { ...authored, runtimeDescriptorV1: null } }) as never);
    await execute(baseParams({ execution: withoutRuntimeDescriptor }) as never);
    await execute(baseParams({ execution: { ...withoutRuntimeDescriptor, permissionMode: 'default' } }) as never);

    expect(starts[0]).toHaveProperty('runtimeDescriptorV1', null);
    expect(starts[1]).not.toHaveProperty('runtimeDescriptorV1');
    expect(starts[2]).toHaveProperty('permissionMode', 'default');
  });

  it('starts a background Run with the step\'s saved-secret bindings and launch Profile', async () => {
    const starts: Record<string, unknown>[] = [];
    const actionExecutor = { execute: vi.fn(async (actionId: string, value: unknown) => {
      if (actionId !== 'execution.run.start') throw new Error(`unexpected action ${actionId}`);
      starts.push(requireActionInput(value));
      return { ok: false as const, errorCode: 'execution_run_failed', error: 'execution_run_failed',
        details: { runCreation: 'noRunCreated' } };
    }) };
    const execute = createWorkflowDetachedExecutionRunStepExecutor({ actionExecutor, workDepth: 0, buildActionContext,
      resolveSharedRunConversation: async () => null, resolveProducerConversation: async () => null });
    const secretReferenceOverlay = { v: 1 as const, bindings: { OPENAI_API_KEY: { ref: 'happier:shared-secret:v1:shared-1', revision: 7 } } };
    await execute(baseParams({ execution: { ...baseParams().execution, profileId: 'chosen-profile', secretReferenceOverlay } }) as never);
    expect(starts).toEqual([expect.objectContaining({ launchProfileId: 'chosen-profile', secretReferenceOverlay })]);
  });

  it.each(['service', 'saved default'] as const)('refuses a shared key chosen by %s before starting a Workflow Run', async choice => {
    const shared = { v: 2 as const, bindingsByServiceId: {
      'happier.agent.claude/anthropic': { source: 'team_resource' as const, resourceId: 'shared-key', deliveryMode: 'brokered' as const },
    } };
    const credentials: StoredCredentials = {
      token: `header.${Buffer.from(JSON.stringify({ sub: 'guest' })).toString('base64url')}.signature`, encryption: null,
    };
    Object.defineProperty(credentials, 'heldWorkflowRun', { value: { runId: 'workflow-1', birth: { signIns: {
      defaultsByAgentTargetKey: choice === 'saved default' ? { [buildBackendTargetKeyV2(CLAUDE_TARGET)]: shared } : {},
      pools: [], accounts: [],
    } } } });
    const start = vi.fn(async () => { throw new Error('Workflow started without its shared key'); });
    const execute = createWorkflowDetachedExecutionRunStepExecutor({ workDepth: 0, buildActionContext,
      actionExecutor: { execute: start },
      startHost: { machineId: 'machine-1', installation: { installationId: 'installation-1', privateKey: tweetnacl.sign.keyPair().secretKey },
        serverHttpBaseUrl: 'https://home.example', credentials },
      resolveSharedRunConversation: async () => null, resolveProducerConversation: async () => null });
    const { connectedServices: _none, ...execution } = baseParams().execution;
    await expect(execute(baseParams({ execution: { ...execution, ...(choice === 'service' ? { connectedServices: shared } : {}) } }) as never))
      .resolves.toMatchObject({ kind: 'failed', code: 'connected_account_not_lendable' });
    expect(start).not.toHaveBeenCalled();
  });

  it('starts an encrypted guest\'s background Agent with the accounts the Run holds, and stops at one it does not', async () => {
    const starts: Record<string, unknown>[] = [];
    const service = { pluginId: 'happier.agent.claude', localId: 'anthropic' };
    const pick = (profileId: string) => ({ v: 2 as const, bindingsByServiceId: {
      'happier.agent.claude/anthropic': { source: 'connected' as const, selection: 'profile' as const, profileId } } });
    const credentials: StoredCredentials = { token: `header.${Buffer.from(JSON.stringify({ sub: 'guest' })).toString('base64url')}.signature`, encryption: null };
    Object.defineProperty(credentials, 'heldWorkflowRun', { value: { runId: 'workflow-1', birth: { signIns: {
      defaultsByAgentTargetKey: { [buildBackendTargetKeyV2(CLAUDE_TARGET)]: pick('usual') },
      pools: [{ service, groupId: 'pool', accountId: 'work' }], accounts: [{ account: { service, accountId: 'renewed' },
        content: { refusal: 'hosted_worker_use_not_allowed', label: 'My key' } }, ...['usual', 'work'].map(accountId => ({ account: { service, accountId }, content: { kind: 'connectedService',
        authenticationModeId: 'api-key', credentialRevision: `csr_${'a'.repeat(22)}`, payload: { v: 1, values: { apiKey: 'fixture' } } } }))] } } } });
    const execute = createWorkflowDetachedExecutionRunStepExecutor({ workDepth: 0, buildActionContext,
      actionExecutor: { execute: async (_actionId, value) => {
        starts.push(requireActionInput(value));
        return { ok: false as const, errorCode: 'execution_run_failed', error: 'execution_run_failed', details: { runCreation: 'noRunCreated' } };
      } },
      startHost: { machineId: 'machine-1', installation: { installationId: 'installation-1', privateKey: tweetnacl.sign.keyPair().secretKey },
        serverHttpBaseUrl: 'https://home.example', credentials },
      resolveSharedRunConversation: async () => null, resolveProducerConversation: async () => null });
    const { connectedServices: _none, ...unchosen } = baseParams().execution;
    const start = async (chosen: Record<string, unknown>) => await execute(baseParams({ execution: { ...unchosen, ...chosen } }) as never);

    // The step names no account: the guest's own default goes along, as for a Session step.
    await start({});
    await start({ connectedServices: pick('work') });
    // A Pool goes along as the account it used when the Run started.
    await start({ connectedServices: { v: 2, bindingsByServiceId: { 'happier.agent.claude/anthropic': { source: 'connected', selection: 'group', groupId: 'pool' } } } });
    expect(starts.map(request => request.connectedServices)).toEqual([pick('usual'), pick('work'), pick('work')]);
    // An account the guest's device didn't lend: nothing starts, and the reason stays readable.
    expect(await start({ connectedServices: pick('other') })).toMatchObject({ kind: 'failed', code: 'connected_account_not_lendable' });
    // An account that may no longer be used is named.
    expect(await start({ connectedServices: pick('renewed') })).toMatchObject({ kind: 'failed', code: 'hosted_worker_use_not_allowed',
      message: 'Connected account: My key' });
    // Nor does it start on a Provider the guest's device didn't lend.
    expect(await start({ modelSelection: { v: 1, updatedAt: 1, ref: { agentTargetKey: buildBackendTargetKeyV2(CLAUDE_TARGET), providerConnectionId: 'mine', modelId: 'model-a' } } }))
      .toMatchObject({ kind: 'failed', code: 'placement_cannot_use_provider' });
    expect(starts).toHaveLength(3);
  });

  it('starts Workflow steps with the Preset revision opened by each admission', async () => {
    const params = baseParams();
    const profileId = 'chosen-profile';
    const target = { kind: 'detached_run' as const };
    const definition = WorkflowDefinitionV1Schema.parse({
      version: 1, defaults: { agentTarget: CLAUDE_TARGET, profileId },
      blocks: [{ ...params.step, execution: { conversation: { kind: 'fresh' } } }],
    });
    let localInputId = '';
    const starts: unknown[] = [];
    const actionExecutor = createActionExecutor({
      executionRunStart: async (_sessionId, request) => {
        localInputId = String(request.localInputId);
        starts.push({ id: request.launchProfileId, revision: request.launchProfileRevision });
        return { runId: 'native', callId: 'call', sidechainId: 'side' };
      },
      executionRunCheckProtocolV2: async () => ({ ok: true, exactMachineId: params.workspace.machineId }),
      executionRunGet: async () => completedRun('native', localInputId, { done: true }),
    });
    const execute = createWorkflowDetachedExecutionRunStepExecutor({ actionExecutor, workDepth: 0,
      buildActionContext: execution => ({ ...buildWorkflowActionContext(execution), serverId: 'home', runtimeAccountId: 'owner' }),
      resolveSharedRunConversation: async () => null, resolveProducerConversation: async () => null });
    for (const profileRecordRevision of [2, 3]) {
      const accepted = await materializeWorkflowAcceptedSnapshotV1({
        definition, admission: { kind: 'user' },
        context: { source: { kind: 'inline' }, inputs: {}, machineId: params.workspace.machineId,
          executionTarget: target, workspaceTarget: { project: params.workspace }, authorization: { principal: { kind: 'host' } } },
        effects: { resolveTargetAvailability: async () => true,
          readLaunchProfile: async id => id === profileId
            ? { ...LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id, name: 'Saved', createdAt: 1, updatedAt: 1 }), profileRecordRevision } : null },
      });
      if (!accepted.ok) throw new Error(JSON.stringify(accepted));
      const leaf = accepted.snapshot.materializedLeaves[0]!;
      const result = await execute(baseParams({ execution: { ...leaf.selection, conversation: { kind: 'fresh' } } }));
      expect(result, JSON.stringify(result)).toMatchObject({ kind: 'completed', result: { done: true } });
    }
    expect(starts).toEqual([{ id: profileId, revision: { record: 2 } }, { id: profileId, revision: { record: 3 } }]);
  });

  it('starts the step of a Workflow another person ran with what the Workflow bound to it', async () => {
    let localInputId = '';
    const starts: unknown[] = [];
    // The real Action decides. Only the native Run transport is replaced.
    const actionExecutor = createActionExecutor({
      executionRunStart: async (_sessionId, request) => {
        localInputId = String(request.localInputId);
        starts.push(request.secretReferenceOverlay);
        return { runId: 'native', callId: 'call', sidechainId: 'side' };
      },
      executionRunCheckProtocolV2: async () => ({ ok: true, exactMachineId: 'machine-1' }),
      executionRunGet: async () => completedRun('native', localInputId, { done: true }),
    });
    const execute = createWorkflowDetachedExecutionRunStepExecutor({ actionExecutor, workDepth: 0,
      buildActionContext: execution => ({ ...buildWorkflowActionContext(execution), serverId: 'home', runtimeAccountId: 'owner' }),
      resolveSharedRunConversation: async () => null, resolveProducerConversation: async () => null });
    const secretReferenceOverlay = { v: 1 as const, bindings: { OPENAI_API_KEY: { ref: 'happier:shared-secret:v1:shared-1', revision: 7 } } };
    const result = await execute(baseParams({
      origin: { kind: 'direct', originSessionId: 'origin', actionRequestAttributionV1: { requestRef: 'request',
        requester: { serverId: 'home', accountId: 'guest' }, persona: { serverId: 'home', sessionId: 'origin' }, origin: null } },
      execution: { agentTarget: CLAUDE_TARGET, permissionMode: 'default', secretReferenceOverlay, conversation: { kind: 'fresh' } },
    }));
    expect(result, JSON.stringify(result)).toMatchObject({ kind: 'completed', result: { done: true } });
    expect(starts).toEqual([secretReferenceOverlay]);
  });

  it('refuses to open the origin Session as a detached Run conversation', async () => {
    const actionExecutor = { execute: vi.fn() };
    const execute = createWorkflowDetachedExecutionRunStepExecutor({
      actionExecutor,
      workDepth: 0, buildActionContext,
      resolveSharedRunConversation: async () => null,
      resolveProducerConversation: async () => null,
    });

    await expect(execute(baseParams({ execution: { ...baseParams().execution,
      conversation: { kind: 'origin_session' },
    } }))).resolves.toEqual({ kind: 'needs_attention', code: 'workflow_conversation_unavailable' });
    expect(actionExecutor.execute).not.toHaveBeenCalled();
  });

  it('carries saved Composer references and portable attachments into a fresh native Run input', async () => {
    const reference = {
      kind: 'happier.file', ref: 'file:src/index.ts', token: '@src/index.ts', label: 'index.ts',
    };
    const attachment = {
      v: 1 as const,
      instanceId: 'review-1',
      attachment: { pluginId: 'acme.review', localId: 'comment' },
      key: 'comment-1',
      value: { reviewId: 'r1' },
      presentation: { label: 'Review', typeLabel: 'Comment' },
    };
    let localInputId = '';
    const actionExecutor = {
      execute: vi.fn(async (actionId: string, value: unknown) => {
        const input = requireActionInput(value);
        if (actionId === 'execution.run.start') {
          localInputId = String(input.localInputId);
          return { ok: true as const, result: { runId: 'run-native-1', callId: 'call-1', sidechainId: 'sidechain-1' } };
        }
        if (actionId === 'execution.run.get') {
          return { ok: true as const, result: completedRun('run-native-1', localInputId, 'done') };
        }
        throw new Error(`unexpected action ${actionId}`);
      }),
    };
    const execute = createWorkflowDetachedExecutionRunStepExecutor({
      actionExecutor,
      workDepth: 0, buildActionContext,
      resolveSharedRunConversation: async () => null,
      resolveProducerConversation: async () => null,
    });

    await expect(execute(baseParams({
      step: {
        ...baseParams().step,
        document: { text: 'Review @src/index.ts', references: [reference], attachments: [attachment] },
      },
      input: {
        text: 'Review @src/index.ts', references: [reference], attachments: [attachment], values: [],
      },
    }) as never)).resolves.toMatchObject({ kind: 'completed' });

    expect(actionExecutor.execute.mock.calls[0]?.[1]).toMatchObject({
      structuredInput: { v: 1, mentions: [reference], composerAttachments: [attachment] },
    });
  });

  it.each([
    { name: 'a valid token', home: { status: 200, data: { ok: true } }, rejoin: false, outcome: { kind: 'completed' }, asked: 1, calls: 'own' },
    { name: 'a valid limited token', home: { status: 200, data: { ok: true } }, rejoin: false, limited: true, outcome: { kind: 'completed' }, asked: 1, calls: 'own' },
    { name: 'a valid token of an encrypted Account', home: { status: 200, data: { ok: true } }, rejoin: false, mode: 'e2ee',
      outcome: { kind: 'completed' }, asked: 1, calls: 'own' },
    { name: 'a token revoked before the step', home: { status: 401, data: { error: 'invalid_token' } }, rejoin: false,
      outcome: { kind: 'failed', code: 'credential_scope_denied', message: 'This API token is no longer valid.' }, asked: 1, calls: 'none' },
    { name: 'a token revoked after its Run started', home: { status: 401, data: { error: 'invalid_token' } }, rejoin: true,
      outcome: { kind: 'completed' }, asked: 0, calls: 'own' },
  ] as const)('decides who carries a background Run for $name', async ({ home, rejoin, outcome, asked, calls, ...account }) => {
    const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'signed-token-run-root', binding: {
      serverIdentityId: 'server-identity-1', accountId: 'person-1', principalId: 'person-1', credentialId: 'token-1',
      grant: 'limited' in account ? { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ['workflow.run.start'] } } : API_TOKEN_FULL_GRANT_V1,
      custodianAccountId: 'person-1', machineId: 'machine-1', installationId: 'installation-1', actionId: 'workflow.run.start', requestId: 'run-request',
      requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: 'machine-1' }, admittedMachineRole: 'manage' } });
    const verify = vi.spyOn(axios, 'post').mockResolvedValue(home);
    const readAccount = vi.spyOn(axios, 'get').mockImplementation(async url => {
      if (new URL(String(url)).pathname !== '/v1/account/encryption/currentness') throw new Error(`unexpected request ${String(url)}`);
      return { status: 200, data: createAccountEncryptionCurrentnessFixture('mode' in account ? { mode: account.mode } : {}) };
    });
    try {
      const contexts: RpcActionExecutorContext[] = [];
      let localInputId = 'input-existing';
      const execute = createWorkflowDetachedExecutionRunStepExecutor({
        actionExecutor: { execute: async (actionId, input, context) => {
          contexts.push(context!);
          if (actionId === 'execution.run.start') {
            localInputId = String(requireActionInput(input).localInputId);
            return { ok: true, result: { runId: 'run-existing', callId: 'call', sidechainId: 'sidechain' } };
          }
          return { ok: true, result: completedRun('run-existing', localInputId, 'done') };
        } },
        workDepth: 0, buildActionContext: execution => buildWorkflowActionContext(execution),
        startHost: { machineId: 'machine-1', installation: { installationId: 'installation-1', privateKey: tweetnacl.sign.keyPair().secretKey },
          serverHttpBaseUrl: 'https://home.example', credentials: { token: `header.${Buffer.from(JSON.stringify({ sub: 'person-1' })).toString('base64url')}.signature`, encryption: null } },
        resolveSharedRunConversation: async () => null, resolveProducerConversation: async () => null,
      });
      const base = baseParams();
      expect(await execute(baseParams({
        execution: { agentTarget: CLAUDE_TARGET, permissionMode: 'default', conversation: { kind: 'fresh' } },
        authorization: { admittedPermissionCeiling: 'safe-yolo', externalActionExecutionAuthorization: root,
          principal: { kind: 'api', accountId: 'person-1', principalId: 'person-1', credentialId: 'token-1' } },
        ...(rejoin ? { invocation: { ...base.invocation, execution: { kind: 'detached_run', runId: 'run-existing', localInputId } } } : {}),
      }) as never)).toMatchObject(outcome);
      expect(verify).toHaveBeenCalledTimes(asked);
      expect(contexts.length > 0).toBe(calls === 'own');
      for (const context of contexts) {
        expect(context).not.toHaveProperty('externalActionExecutionAuthorization');
        expect(context).not.toHaveProperty('externalActionCredential');
        expect(JSON.stringify(context.actionCaller)).not.toContain('signed-token-run-root');
        // The Run still names the token as its starter.
        expect(context.actionCaller).toMatchObject({ kind: 'workflowRun', authorization: { principal: { kind: 'api', credentialId: 'token-1' } } });
      }
    } finally { verify.mockRestore(); readAccount.mockRestore(); }
  });

  it('reobserves durable detached correspondence without starting, resuming, or replaying input', async () => {
    const actionExecutor = {
      execute: vi.fn(async (actionId: string) => actionId === 'execution.run.get'
        ? { ok: true as const, result: completedRun('run-existing', 'input-existing', 'retained') }
        : (() => { throw new Error(`unexpected action ${actionId}`); })()),
    };
    const execute = createWorkflowDetachedExecutionRunStepExecutor({
      actionExecutor,
      workDepth: 0,
      buildActionContext,
      resolveSharedRunConversation: vi.fn(),
      resolveProducerConversation: vi.fn(),
    });
    const params = baseParams({
      invocation: {
        ...baseParams().invocation,
        execution: {
          kind: 'detached_run', runId: 'run-existing', localInputId: 'input-existing',
        },
      },
    });

    await expect(execute(params as never)).resolves.toEqual({ kind: 'completed', result: 'retained', resultEncoding: 'typed' });
    expect(actionExecutor.execute).toHaveBeenCalledTimes(1);
    expect(actionExecutor.execute).toHaveBeenCalledWith(
      'execution.run.get',
      { sessionId: null, runId: 'run-existing', includeStructured: false, waitForInputId: 'input-existing' },
      expect.objectContaining({ executionRunTargetMachineId: 'machine-1' }),
    );
  });

  it.each(['native backend', 'resume backend'] as const)('rejects a reclaimed resume witness with a foreign %s', async mismatch => {
    const providerResumeIdentity = { kind: 'provider_session.v1' as const,
      backendTarget: { kind: 'backend' as const, backendId: 'codex', sourceKind: 'built_in' as const },
      providerSessionId: 'late-provider-session' };
    const response = completedRun('run-existing', 'input-existing', 'retained');
    const onExecutionObservation = vi.fn(async () => undefined);
    const execute = createWorkflowDetachedExecutionRunStepExecutor({
      actionExecutor: { execute: async () => ({ ok: true, result: { run: { ...response.run,
        backendTarget: { kind: 'builtInAgent', agentId: mismatch === 'native backend' ? 'codex' : 'claude' },
        resumeHandle: providerResumeIdentity,
      } } }) },
      workDepth: 0, buildActionContext,
      resolveSharedRunConversation: async () => null,
      resolveProducerConversation: async () => null,
    });
    await expect(execute(baseParams({ onExecutionObservation, invocation: {
      ...baseParams().invocation,
      execution: { kind: 'detached_run', runId: 'run-existing', localInputId: 'input-existing' },
    } }) as never)).rejects.toThrow('workflow_invocation_fact_conflict');
    expect(onExecutionObservation).not.toHaveBeenCalled();
  });

  it('ends only Workflow observation at the authored deadline without stopping the active Run', async () => {
    vi.useFakeTimers();
    try {
      const actionExecutor = {
        execute: vi.fn(async (actionId: string, _input: unknown, context?: RpcActionExecutorContext) => {
          if (actionId !== 'execution.run.get') throw new Error(`unexpected action ${actionId}`);
          return await new Promise<{ ok: false; errorCode: 'cancelled'; error: string }>((resolve) => {
            const settle = () => resolve({ ok: false, errorCode: 'cancelled', error: 'observation ended' });
            if (context?.signal?.aborted) settle();
            else context?.signal?.addEventListener('abort', settle, { once: true });
          });
        }),
      };
      const execute = createWorkflowDetachedExecutionRunStepExecutor({
        actionExecutor,
        workDepth: 0, buildActionContext,
        resolveSharedRunConversation: vi.fn(),
        resolveProducerConversation: vi.fn(),
      });
      const params = baseParams({
        invocation: {
          ...baseParams().invocation,
          observationDeadline: { kind: 'at', expiresAt: new Date(Date.now() + 100).toISOString() },
          execution: {
            kind: 'detached_run', runId: 'run-existing', localInputId: 'input-existing',
          },
        },
      });

      const result = execute(params as never);
      await vi.advanceTimersByTimeAsync(100);

      await expect(result).resolves.toEqual({ kind: 'needs_attention', code: 'workflow_step_timeout' });
      expect(actionExecutor.execute.mock.calls.map(([actionId]) => actionId)).toEqual(['execution.run.get']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('continues the shared retained Run with the next exact native input identity', async () => {
    let localInputId = '';
    const providerResumeIdentity = {
      kind: 'provider_session.v1' as const,
      backendTarget: { kind: 'backend' as const, backendId: 'claude', sourceKind: 'built_in' as const },
      providerSessionId: 'provider-session-1',
    };
    const sent: ReturnType<typeof ExecutionRunSendRequestSchema.parse>[] = [];
    const actionExecutor = createActionExecutor({
      executionRunCheckProtocolV2: async () => ({ ok: true, exactMachineId: 'machine-1' }),
      // Capture the lower request at the Machine transport. The actual step
      // producer, strict public Action schema and dispatch stay in the test.
      detachedExecutionRunSend: async (_sessionId, request) => {
        sent.push(ExecutionRunSendRequestSchema.parse(request));
        localInputId = request.localInputId ?? '';
        return { ok: true };
      },
      executionRunGet: async () => completedRun('run-shared', localInputId, 'second turn'),
    });
    const execute = createWorkflowDetachedExecutionRunStepExecutor({
      actionExecutor,
      workDepth: 0, buildActionContext: () => ({ ...buildActionContext(),
        actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'execution.run.send': ['agent'] } }) }),
      resolveSharedRunConversation: async () => ({
        runId: 'run-shared',
        machineId: 'machine-1',
        directory: 'C:\\Users\\Alice\\repo',
        runtimeSelection: projectWorkflowRetainedRuntimeSelectionV1(baseParams().execution),
        providerResumeIdentity,
      }),
      resolveProducerConversation: async () => null,
    });
    const reference = {
      kind: 'happier.file', ref: 'file:src/index.ts', token: '@src/index.ts', label: 'index.ts',
    };
    const attachment = {
      v: 1 as const,
      instanceId: 'review-1',
      attachment: { pluginId: 'acme.review', localId: 'comment' },
      key: 'comment-1', value: { reviewId: 'r1' },
      presentation: { label: 'Review', typeLabel: 'Comment' },
    };
    const onInputAccepted = vi.fn(async () => undefined);
    const params = baseParams({
      onInputAccepted,
      workspace: {
        machineId: 'machine-1',
        directory: 'c:/users/alice/repo',
        checkoutRootPath: 'c:/users/alice/repo',
      },
      input: {
        text: 'Implement it', references: [reference], attachments: [attachment], values: [],
      },
    });

    await expect(execute(params as never)).resolves.toEqual({ kind: 'completed', result: 'second turn', resultEncoding: 'typed' });
    expect(sent).toEqual([{
      runId: 'run-shared',
      message: 'Implement it',
      delivery: 'prompt',
      resume: true,
      localInputId,
      resultContract: { kind: 'json', schema: { type: 'object' } },
      structuredInput: { v: 1, mentions: [reference], composerAttachments: [attachment] },
    }]);
    expect(onInputAccepted).toHaveBeenCalledWith(expect.objectContaining({
      runId: 'run-shared',
      providerResumeIdentity,
    }));
  });

  it('continues only the retained Team conversation after pool rotation', async () => {
    let localInputId = '';
    const agentTargetKey = buildBackendTargetKeyV2(CLAUDE_TARGET);
    const retainedTeamModel = {
      agentTargetKey,
      teamId: 'team-lender',
      resourceId: 'resource-before-rotation',
      expectedResourceRevision: 1,
      modelId: 'model-before-rotation',
      deliveryMode: 'brokered' as const,
    };
    const replacementTeamModel = {
      ...retainedTeamModel,
      resourceId: 'resource-after-rotation',
      expectedResourceRevision: 2,
      modelId: 'model-after-rotation',
    };
    const pool = { v: 2 as const, bindingsByServiceId: {
      'happier.agent.claude/anthropic': { source: 'connected' as const, selection: 'group' as const, groupId: 'native-work' },
    } };
    let retainedRuntimeSelection = projectWorkflowRetainedRuntimeSelectionV1({
      ...baseParams().execution,
      connectedServices: pool,
      modelSelection: { v: 2, updatedAt: 1, ref: { source: 'team_resource', ...retainedTeamModel } },
    });
    const sent: ReturnType<typeof ExecutionRunSendRequestSchema.parse>[] = [];
    const actionExecutor = createActionExecutor({
      executionRunCheckProtocolV2: async () => ({ ok: true, exactMachineId: 'machine-1' }),
      detachedExecutionRunSend: async (_sessionId, request) => {
        sent.push(ExecutionRunSendRequestSchema.parse(request));
        localInputId = request.localInputId ?? '';
        return { ok: true };
      },
      executionRunGet: async () => completedRun('retained-team-run', localInputId, 'continued'),
    });
    const execute = createWorkflowDetachedExecutionRunStepExecutor({
      actionExecutor,
      workDepth: 0,
      buildActionContext: () => ({ ...buildActionContext(),
        actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: {
          'execution.run.send': ['agent'],
        } }),
      }),
      resolveSharedRunConversation: async () => ({
        runId: 'retained-team-run', machineId: 'machine-1', directory: '/repo',
        runtimeSelection: retainedRuntimeSelection,
      }),
      resolveProducerConversation: async () => ({
        runId: 'retained-team-run', machineId: 'machine-1', directory: '/repo',
        runtimeSelection: retainedRuntimeSelection,
      }),
    });

    const rotated = baseParams({
      execution: {
        ...baseParams().execution,
        conversation: { kind: 'from_step', producer: {
          blockId: 'previous-step', scope: { kind: 'outer', levels: 1 },
        } },
        // The same pool is named without choosing a model of its own. Its
        // current member is allowed to move while the retained conversation
        // keeps the model and account that were admitted for it.
        connectedServices: pool,
        modelSelection: undefined,
      },
    });
    await expect(execute(rotated as never)).resolves.toMatchObject({ kind: 'completed', result: 'continued' });
    await expect(execute(baseParams({
      invocation: { ...baseParams().invocation, attempt: '1', logicalInvocationRecordId: 'invocation-2' },
      execution: { ...rotated.execution, conversation: { kind: 'from_step', producer: {
        blockId: 'previous-step', scope: { kind: 'outer', levels: 1 },
      } } },
    }) as never)).resolves.toMatchObject({ kind: 'completed', result: 'continued' });
    await expect(execute(baseParams({
      invocation: { ...baseParams().invocation, attempt: '2', logicalInvocationRecordId: 'invocation-3' },
      execution: { ...rotated.execution, conversation: { kind: 'from_step', producer: {
        blockId: 'previous-step', scope: { kind: 'outer', levels: 1 },
      } } },
    }) as never)).resolves.toMatchObject({ kind: 'completed', result: 'continued' });
    const refusals = [
      { name: 'another approval profile', execution: { ...rotated.execution, approvalProfileId: 'other-profile' } },
      { name: 'wider permission mode', execution: { ...rotated.execution, permissionMode: 'yolo' as const } },
      { name: 'another Agent', execution: { ...rotated.execution,
        agentTarget: { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } } },
      { name: 'another explicit model', execution: { ...rotated.execution,
        modelSelection: { v: 2 as const, updatedAt: 2, ref: { source: 'team_resource' as const, ...replacementTeamModel } } } },
      { name: 'another account', execution: { ...rotated.execution,
        connectedServices: { v: 2 as const, bindingsByServiceId: {
          'happier.agent.claude/anthropic': { source: 'connected' as const, selection: 'profile' as const, profileId: 'other-account' },
        } } } },
      { name: 'narrower permission mode', execution: { ...rotated.execution, permissionMode: 'read-only' as const } },
    ];
    for (const refusal of refusals) {
      await expect(execute(baseParams({
        authorization: { admittedPermissionCeiling: 'yolo', principal: { kind: 'host' } },
        execution: { ...refusal.execution, conversation: { kind: 'from_step', producer: {
          blockId: 'previous-step', scope: { kind: 'outer', levels: 1 },
        } } },
      }) as never), refusal.name).resolves.toMatchObject({
        kind: 'needs_attention', code: 'workflow_conversation_unavailable',
      });
    }
    await expect(execute(baseParams({
      execution: { ...rotated.execution, approvalProfileId: 'other-profile', conversation: { kind: 'shared_run' } },
    }) as never)).resolves.toMatchObject({ kind: 'needs_attention', code: 'workflow_conversation_unavailable' });
    const connectedServices = { v: 2 as const, bindingsByServiceId: {} };
    retainedRuntimeSelection = { ...retainedRuntimeSelection, connectedServices };
    await expect(execute(baseParams({
      execution: { ...rotated.execution, connectedServices, conversation: { kind: 'shared_run' } },
    }) as never)).resolves.toMatchObject({ kind: 'needs_attention', code: 'workflow_conversation_unavailable' });
    expect(sent).toHaveLength(3);
    expect(sent).toEqual([
      expect.objectContaining({ runId: 'retained-team-run' }),
      expect.objectContaining({ runId: 'retained-team-run' }),
      expect.objectContaining({ runId: 'retained-team-run' }),
    ]);
  });

  it('resumes the provider conversation for only the next authored input when the retained host Run is gone', async () => {
    let localInputId = '';
    const providerResumeIdentity = {
      kind: 'provider_session.v1' as const,
      backendTarget: { kind: 'backend' as const, backendId: 'claude', sourceKind: 'built_in' as const },
      providerSessionId: 'provider-session-1',
    };
    const actionExecutor = {
      execute: vi.fn(async (actionId: string, value: unknown) => {
        const input = requireActionInput(value);
        if (actionId === 'execution.run.send') {
          return { ok: false as const, errorCode: 'execution_run_not_found', error: 'gone' };
        }
        if (actionId === 'execution.run.start') {
          localInputId = String(input.localInputId);
          return { ok: true as const, result: { runId: 'run-resumed', callId: 'call-2', sidechainId: 'side-2' } };
        }
        if (actionId === 'execution.run.get') {
          return { ok: true as const, result: completedRun('run-resumed', localInputId, 'resumed turn') };
        }
        throw new Error(`unexpected action ${actionId}`);
      }),
    };
    const execute = createWorkflowDetachedExecutionRunStepExecutor({
      actionExecutor,
      workDepth: 0, buildActionContext,
      resolveSharedRunConversation: async () => ({
        runId: 'run-old',
        machineId: 'machine-1',
        directory: '/repo',
        runtimeSelection: projectWorkflowRetainedRuntimeSelectionV1(baseParams().execution),
        providerResumeIdentity,
      }),
      resolveProducerConversation: async () => null,
    });
    const onInputAccepted = vi.fn(async () => undefined);

    await expect(execute(baseParams({
      onInputAccepted,
      onExecutionObservation: vi.fn(async () => undefined),
    }) as never)).resolves.toEqual({
      kind: 'completed', result: 'resumed turn', resultEncoding: 'typed',
    });
    expect(actionExecutor.execute).toHaveBeenNthCalledWith(2, 'execution.run.start', expect.objectContaining({
      instructions: 'Implement it',
      localInputId,
      resumeHandle: providerResumeIdentity,
    }), expect.objectContaining({
      actionRequestId: `${localInputId}:execution-run-start`,
      executionRunWorkflowObservationSink: expect.any(Object),
    }));
    expect(onInputAccepted).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'detached_run',
      runId: 'run-resumed',
      providerResumeIdentity,
    }));
  });

  it('reopens a lost Workflow Run using admitted choices after the current selection changes', async () => {
    let localInputId = '';
    let runId = '';
    const providerResumeIdentity = {
      kind: 'provider_session.v1' as const,
      backendTarget: { kind: 'backend' as const, backendId: 'claude', sourceKind: 'built_in' as const },
      providerSessionId: 'retained-provider-conversation',
    };
    const nativeRequests: unknown[] = [];
    const executionRunStart: NonNullable<ActionExecutorDeps['executionRunStart']> = async (_sessionId, request, context) => {
      nativeRequests.push(request);
      localInputId = String(request.localInputId);
      runId = deriveExecutionRunIdFromActionRequestId(String(context?.actionRequestId));
      // The native runtime is the boundary. Publish its resume identity to
      // the real Workflow observation sink and reopen the resulting Progress.
      const sink = readExecutionRunWorkflowObservationSink(context?.workflowObservationSink);
      if (!sink) throw new Error('Expected the Workflow observation sink');
      await sink.commit({ kind: 'provider_resume_identity', runId, localInputId, providerResumeIdentity });
      return { runId, callId: 'call', sidechainId: 'side' };
    };
    const execute = createWorkflowDetachedExecutionRunStepExecutor({
      actionExecutor: createActionExecutor({
        executionRunStart,
        executionRunCheckProtocolV2: async () => ({ ok: true, exactMachineId: 'machine-1' }),
        detachedExecutionRunSend: async () => ({ ok: false, errorCode: 'execution_run_not_found', error: 'gone' }),
        executionRunGet: async () => completedRun(runId, localInputId, { done: true }),
      }),
      workDepth: 0,
      buildActionContext: execution => ({
        ...buildWorkflowActionContext(execution),
        actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: {
          'execution.run.start': ['agent'], 'execution.run.send': ['agent'],
        } }),
      }),
      resolveSharedRunConversation: async () => null,
      resolveProducerConversation: async () => null,
    });
    const first = baseParams();
    const firstExecution = { ...first.execution, conversation: { kind: 'fresh' as const },
      permissionMode: 'read-only' as const, approvalProfileId: null,
      codingPromptBehaviorOverrides: { planStepsGuidance: false } };
    let storedProgress: string | undefined;
    const original = baseParams({ execution: firstExecution, onExecutionObservation: async (observation: Parameters<NonNullable<Parameters<WorkflowStepExecutor>[0]['onExecutionObservation']>>[0]) => {
      if (observation.execution.kind === 'detached_run') {
        storedProgress = JSON.stringify({ ...first.invocation, execution: observation.execution });
      }
    } });
    await expect(execute(original)).resolves.toMatchObject({ kind: 'completed' });
    if (!storedProgress) throw new Error('Native launch did not publish Workflow Progress');
    const previous = WorkflowProgressEnvelopeV1Schema.parse(JSON.parse(storedProgress)).execution;
    expect(previous).toMatchObject({ kind: 'detached_run', providerResumeIdentity, runtimeSelection: {
      approvalProfileId: null, codingPromptBehaviorOverrides: { planStepsGuidance: false },
    } });

    await expect(execute(baseParams({
      invocation: { ...first.invocation, attempt: '1', logicalInvocationRecordId: 'recovery-invocation',
        recovery: { conversation: 'same_conversation', input: { kind: 'original' } } },
      execution: { ...first.execution, approvalProfileId: 'builtin:full-trust',
        codingPromptBehaviorOverrides: { planStepsGuidance: true },
        modelSelection: { ...first.execution.modelSelection, ref: { ...first.execution.modelSelection.ref, modelId: 'edited-model' } } },
      recoveryPreviousExecution: previous,
      recoveryPreviousWorkspace: first.workspace,
    }))).resolves.toMatchObject({ kind: 'completed' });
    expect(nativeRequests).toHaveLength(2);
    expect(nativeRequests[1]).toMatchObject({
      resumeHandle: providerResumeIdentity,
      modelId: 'sonnet', approvalProfileId: null, codingPromptBehaviorOverrides: { planStepsGuidance: false },
    });
  });

  it('fails closed when a vanished retained Run has no matching provider resume identity', async () => {
    const actionExecutor = {
      execute: vi.fn(async (actionId: string) => {
        if (actionId === 'execution.run.send') {
          return { ok: false as const, errorCode: 'execution_run_not_found', error: 'gone' };
        }
        throw new Error(`unexpected action ${actionId}`);
      }),
    };
    for (const providerResumeIdentity of [
      undefined,
      {
        kind: 'provider_session.v1' as const,
        backendTarget: { kind: 'backend' as const, backendId: 'codex', sourceKind: 'built_in' as const },
        providerSessionId: 'other-provider-session',
      },
    ]) {
      const execute = createWorkflowDetachedExecutionRunStepExecutor({
        actionExecutor,
        workDepth: 0, buildActionContext,
        resolveSharedRunConversation: async () => ({
          runId: 'run-old', machineId: 'machine-1', directory: '/repo',
          runtimeSelection: projectWorkflowRetainedRuntimeSelectionV1(baseParams().execution),
          ...(providerResumeIdentity ? { providerResumeIdentity } : {}),
        }),
        resolveProducerConversation: async () => null,
      });

      await expect(execute(baseParams() as never)).resolves.toEqual({
        kind: 'needs_attention', code: 'continuation_unavailable',
      });
    }
    expect(actionExecutor.execute).toHaveBeenCalledTimes(2);
  });

  it('retains the coordinator-prepared exact Run without redirecting after workspace selection', async () => {
    let localInputId = '';
    let currentSharedRunId = 'run-before-gate';
    let dispatchedRunId = '';
    const resolveSharedRunConversation = async () => ({
      runId: currentSharedRunId, machineId: 'machine-1', directory: '/repo',
      runtimeSelection: projectWorkflowRetainedRuntimeSelectionV1(baseParams().execution),
    });
    const deps = {
      workDepth: 0, buildActionContext,
      resolveSharedRunConversation,
      resolveProducerConversation: vi.fn(async () => null),
      actionExecutor: {
        execute: vi.fn(async (actionId: string, value: unknown) => {
          const input = requireActionInput(value);
          if (actionId === 'execution.run.send') {
            localInputId = String(input.localInputId);
            dispatchedRunId = String(input.runId);
            return { ok: true as const, result: { ok: true } };
          }
          if (actionId === 'execution.run.get') {
            return { ok: true as const, result: completedRun(dispatchedRunId, localInputId, 'done') };
          }
          throw new Error(`unexpected action ${actionId}`);
        }),
      },
    };
    const params = baseParams();
    const preparedStep = await prepareWorkflowDetachedExecutionRunStep(deps, params as never);
    // The coordinator already holds the owner gate while preparing. A later
    // callback answer cannot redirect this prepared input to another target.
    currentSharedRunId = 'run-after-gate';
    const execute = createWorkflowDetachedExecutionRunStepExecutor(deps);

    await expect(execute({ ...params, preparedStep } as never)).resolves.toMatchObject({
      kind: 'completed', result: 'done',
    });
    expect(dispatchedRunId).toBe('run-before-gate');
  });

  it('fails closed before retained Run reuse when its effective runtime witness is absent or changed', async () => {
    const actionExecutor = { execute: vi.fn() };
    const requested = baseParams().execution;
    for (const runtimeSelection of [
      undefined,
      projectWorkflowRetainedRuntimeSelectionV1({ ...requested, profileId: 'different-profile' }),
    ]) {
      const execute = createWorkflowDetachedExecutionRunStepExecutor({
        actionExecutor,
        workDepth: 0, buildActionContext,
        resolveSharedRunConversation: async () => ({
          runId: 'run-shared', machineId: 'machine-1', directory: '/repo',
          ...(runtimeSelection ? { runtimeSelection } : {}),
        }),
        resolveProducerConversation: async () => null,
      });

      await expect(execute(baseParams() as never)).resolves.toEqual({
        kind: 'needs_attention', code: 'workflow_conversation_unavailable',
      });
    }
    expect(actionExecutor.execute).not.toHaveBeenCalled();
  });

  it('does not equate a Windows home sibling prefix when retaining a detached conversation', async () => {
    const actionExecutor = { execute: vi.fn() };
    const execute = createWorkflowDetachedExecutionRunStepExecutor({
      actionExecutor, workDepth: 0, buildActionContext,
      resolveSharedRunConversation: async () => ({
        runId: 'run-shared', machineId: 'machine-1', directory: 'C:\\Users\\Alice2\\repo',
      }),
      resolveProducerConversation: async () => null,
    });

    await expect(execute(baseParams({
      workspace: {
        machineId: 'machine-1', directory: 'c:/users/alice/repo',
        checkoutRootPath: 'c:/users/alice/repo',
      },
    }) as never)).resolves.toEqual({
      kind: 'needs_attention', code: 'workflow_conversation_unavailable',
    });
    expect(actionExecutor.execute).not.toHaveBeenCalled();
  });

  it('settles cancellation through the canonical stop owner and reports uncertainty when stop custody is unknown', async () => {
    const requestId = 'stop-invocation';
    const failureCause = { phase: 'execution.run.stop', errorClass: 'Error',
      errorCode: 'execution_run_target_unavailable', httpStatus: 503 } as const;
    const controller = new AbortController();
    const actionExecutor = {
      execute: vi.fn(async (actionId: string, value: unknown, context?: RpcActionExecutorContext) => {
        const input = requireActionInput(value);
        if (actionId === 'execution.run.get') {
          controller.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);
          return { ok: true as const, result: activeRun('run-existing', 'input-existing') };
        }
        if (actionId === 'execution.run.stop') {
          expect(input).toEqual({ sessionId: null, runId: 'run-existing' });
          expect(context?.signal).toBeUndefined();
          return { ok: false as const, errorCode: 'execution_run_failed', error: 'custody unknown', requestId, failureCause };
        }
        throw new Error(`unexpected action ${actionId}`);
      }),
    };
    const execute = createWorkflowDetachedExecutionRunStepExecutor({
      actionExecutor,
      workDepth: 0, buildActionContext,
      resolveSharedRunConversation: vi.fn(),
      resolveProducerConversation: vi.fn(),
    });
    const params = baseParams({
      signal: controller.signal,
      invocation: {
        ...baseParams().invocation,
        execution: {
          kind: 'detached_run', runId: 'run-existing', localInputId: 'input-existing',
        },
      },
    });

    await expect(execute(params as never)).resolves.toEqual({
      kind: 'outcome_uncertain', code: 'execution_run_failed', failureCause: { ...failureCause, requestId },
    });
    expect(actionExecutor.execute.mock.calls.map(([actionId]) => actionId))
      .toEqual(['execution.run.get', 'execution.run.stop', 'execution.run.get']);
  });

  it.each(['pending', 'refused'] as const)('leaves successful Stop unresolved when the exact Get is %s', async (read) => {
    const requestId = 'read-after-stop';
    const failureCause = { phase: 'execution.run.get', errorClass: 'Error',
      errorCode: 'execution_run_target_unavailable', httpStatus: 503 } as const;
    const controller = new AbortController();
    const actionExecutor = {
      execute: vi.fn(async (actionId: string, _input: unknown, context?: RpcActionExecutorContext) => {
        if (actionId === 'execution.run.get') {
          if (controller.signal.aborted && read === 'refused') {
            return { ok: false as const, errorCode: 'execution_run_target_unavailable', error: 'read refused', requestId, failureCause };
          }
          controller.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);
          // The host projection still reports the exact input active after
          // stop acceptance: no definitive fact, so custody stays unresolved.
          return { ok: true as const, result: activeRun('run-existing', 'input-existing') };
        }
        if (actionId === 'execution.run.stop') {
          expect(context?.signal).toBeUndefined();
          return { ok: true as const, result: { status: 'stopped' } };
        }
        throw new Error(`unexpected action ${actionId}`);
      }),
    };
    const execute = createWorkflowDetachedExecutionRunStepExecutor({
      actionExecutor,
      workDepth: 0, buildActionContext,
      resolveSharedRunConversation: vi.fn(),
      resolveProducerConversation: vi.fn(),
    });

    await expect(execute(baseParams({
      signal: controller.signal,
      invocation: {
        ...baseParams().invocation,
        execution: {
          kind: 'detached_run', runId: 'run-existing', localInputId: 'input-existing',
        },
      },
    }) as never)).resolves.toEqual({
      kind: 'outcome_uncertain',
      ...(read === 'pending' ? { code: 'workflow_outcome_unresolved' }
        : { code: 'execution_run_target_unavailable', failureCause: { ...failureCause, requestId } }),
    });
    expect(actionExecutor.execute.mock.calls.map(([actionId]) => actionId))
      .toEqual(['execution.run.get', 'execution.run.stop', 'execution.run.get']);
  });

  it.each(['cancelled', 'failed'] as const)('preserves the host’s exact %s input outcome after Stop', async (state) => {
    const failureCause = {
      phase: 'execution.run.send', errorClass: 'Error', errorCode: 'opencode_input_custody_unknown',
      httpStatus: null, requestId: 'original-accepted-send',
    };
    const controller = new AbortController();
    const actionExecutor = {
      execute: vi.fn(async (actionId: string, value: unknown, context?: RpcActionExecutorContext) => {
        const input = requireActionInput(value);
        if (actionId === 'execution.run.get' && controller.signal.aborted) {
          expect(input).toEqual({ sessionId: null, runId: 'run-existing', includeStructured: false });
          expect(context?.signal).toBeUndefined();
          return { ok: true as const, result: {
            run: {
              ...activeRun('run-existing', 'input-existing').run,
              status: state,
              inputTurns: {
                occurrenceId: 'occurrence-run-existing',
                last: {
                  turnId: 'turn-input-existing', inputIds: ['input-existing'], state,
                  ...(state === 'failed' ? { error: { code: 'execution_run_send_outcome_unknown', failureCause } } : {}),
                },
              },
            },
          } };
        }
        if (actionId === 'execution.run.get') {
          controller.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);
          return { ok: false as const, errorCode: 'cancelled', error: 'observation aborted' };
        }
        if (actionId === 'execution.run.stop') return { ok: true as const, result: { status: 'stopped' } };
        throw new Error(`unexpected action ${actionId}`);
      }),
    };
    const execute = createWorkflowDetachedExecutionRunStepExecutor({
      actionExecutor,
      workDepth: 0, buildActionContext,
      resolveSharedRunConversation: vi.fn(),
      resolveProducerConversation: vi.fn(),
    });

    await expect(execute(baseParams({
      signal: controller.signal,
      invocation: {
        ...baseParams().invocation,
        execution: { kind: 'detached_run', runId: 'run-existing', localInputId: 'input-existing' },
      },
    }) as never)).resolves.toEqual(state === 'cancelled'
      ? { kind: 'cancelled', code: 'execution_run_input_cancelled' }
      : { kind: 'outcome_uncertain', code: 'execution_run_send_outcome_unknown', failureCause });
    expect(actionExecutor.execute.mock.calls.map(([actionId]) => actionId))
      .toEqual(['execution.run.get', 'execution.run.stop', 'execution.run.get']);
  });

  it('reuses the exact completed result when cancellation loses the observation response of an already terminal turn', async () => {
    const controller = new AbortController();
    const actionExecutor = {
      execute: vi.fn(async (actionId: string) => {
        if (actionId === 'execution.run.get' && controller.signal.aborted) {
          return { ok: true as const, result: completedRun('run-existing', 'input-existing', 'completed-before-stop') };
        }
        if (actionId === 'execution.run.get') {
          controller.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);
          return { ok: false as const, errorCode: 'cancelled', error: 'observation aborted' };
        }
        if (actionId === 'execution.run.stop') {
          return { ok: false as const, errorCode: 'execution_run_not_allowed', error: 'Not running' };
        }
        throw new Error(`unexpected action ${actionId}`);
      }),
    };
    const execute = createWorkflowDetachedExecutionRunStepExecutor({
      actionExecutor,
      workDepth: 0, buildActionContext,
      resolveSharedRunConversation: vi.fn(),
      resolveProducerConversation: vi.fn(),
    });

    await expect(execute(baseParams({
      signal: controller.signal,
      invocation: {
        ...baseParams().invocation,
        execution: { kind: 'detached_run', runId: 'run-existing', localInputId: 'input-existing' },
      },
    }) as never)).resolves.toEqual({
      kind: 'completed', result: 'completed-before-stop', resultEncoding: 'typed',
    });
    expect(actionExecutor.execute.mock.calls.map(([actionId]) => actionId))
      .toEqual(['execution.run.get', 'execution.run.stop', 'execution.run.get']);
  });

  it('leaves a surviving Run untouched when the claim is interrupted without a cancellation reason', async () => {
    const controller = new AbortController();
    const actionExecutor = {
      execute: vi.fn(async (actionId: string) => {
        if (actionId !== 'execution.run.get') throw new Error(`unexpected action ${actionId}`);
        controller.abort();
        return { ok: false as const, errorCode: 'cancelled', error: 'observation aborted' };
      }),
    };
    const execute = createWorkflowDetachedExecutionRunStepExecutor({
      actionExecutor,
      workDepth: 0, buildActionContext,
      resolveSharedRunConversation: vi.fn(),
      resolveProducerConversation: vi.fn(),
    });

    await expect(execute(baseParams({
      signal: controller.signal,
      invocation: {
        ...baseParams().invocation,
        execution: { kind: 'detached_run', runId: 'run-existing', localInputId: 'input-existing' },
      },
    }) as never)).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
    expect(actionExecutor.execute.mock.calls.map(([actionId]) => actionId)).toEqual(['execution.run.get']);
  });

  it('keeps exact terminal input evidence when cancellation races the observation response', async () => {
    const controller = new AbortController();
    const actionExecutor = {
      execute: vi.fn(async (actionId: string) => {
        if (actionId !== 'execution.run.get') throw new Error(`unexpected action ${actionId}`);
        controller.abort();
        return {
          ok: true as const,
          result: completedRun('run-existing', 'input-existing', 'completed-before-stop'),
        };
      }),
    };
    const execute = createWorkflowDetachedExecutionRunStepExecutor({
      actionExecutor,
      workDepth: 0, buildActionContext,
      resolveSharedRunConversation: vi.fn(),
      resolveProducerConversation: vi.fn(),
    });

    await expect(execute(baseParams({
      signal: controller.signal,
      invocation: {
        ...baseParams().invocation,
        execution: {
          kind: 'detached_run', runId: 'run-existing', localInputId: 'input-existing',
        },
      },
    }) as never)).resolves.toEqual({
      kind: 'completed', result: 'completed-before-stop', resultEncoding: 'typed',
    });
    expect(actionExecutor.execute).toHaveBeenCalledOnce();
  });

  it('enforces an empty tool inventory (allowedTools: [], unlistedTools: deny) when decisionMode/tools: [] is set', async () => {
    let localInputId = '';
    let capturedContract: ExecutionRunProfileResultContract | undefined;
    const actionExecutor = {
      execute: vi.fn(async (actionId: string, input: unknown) => {
        if (actionId === 'execution.run.start') {
          localInputId = String((input as { localInputId?: unknown }).localInputId ?? '');
          capturedContract = (input as { resultContract?: ExecutionRunProfileResultContract }).resultContract;
          return { ok: true as const, result: { runId: 'run-decision-1', callId: 'call-decision-1', sidechainId: 'sidechain-decision-1' } };
        }
        if (actionId === 'execution.run.get') {
          const decoded = decodeExecutionRunProfileResult('{"value":true}', capturedContract);
          if (!decoded.ok) throw new Error(`decode failed: ${decoded.reason}`);
          return { ok: true as const, result: completedRun('run-decision-1', localInputId, decoded.value) };
        }
        throw new Error(`unexpected action ${actionId}`);
      }),
    };
    const execute = createWorkflowDetachedExecutionRunStepExecutor({
      actionExecutor,
      workDepth: 0,
      buildActionContext,
      resolveSharedRunConversation: async () => null,
      resolveProducerConversation: async () => null,
    });
    const params = baseParams({
      step: {
        ...baseParams().step,
        decisionMode: { kind: 'yesno' as const },
      },
      tools: [] as const,
      execution: {
        ...baseParams().execution,
        conversation: { kind: 'fresh' as const },
        allowedTools: ['Read', 'Bash'],
        unlistedTools: 'ask' as const,
      },
    });

    await expect(execute(params as never)).resolves.toMatchObject({
      kind: 'completed',
      result: { value: true },
      resultEncoding: 'typed',
    });
    expect(actionExecutor.execute).toHaveBeenNthCalledWith(1, 'execution.run.start', expect.objectContaining({
      allowedTools: [],
      unlistedTools: 'deny',
      resultContract: expect.objectContaining({ kind: 'json' }),
    }), expect.anything());
  });

  it('PINE-R3: advertises a structured decisionMode resultContract and decodes bare true, bare 9, and choice wrappers cleanly', async () => {
    const cases = [
      { mode: { kind: 'yesno' as const }, raw: 'true', expected: true },
      { mode: { kind: 'score' as const, min: 1, max: 10 }, raw: '9', expected: 9 },
      {
        mode: { kind: 'choice' as const, choices: ['urgent', 'normal', 'ignore'] },
        raw: '{"value":"urgent","reason":"due"}',
        expected: { value: 'urgent', reason: 'due' },
      },
    ];
    for (const testCase of cases) {
      let localInputId = '';
      let capturedContract: ExecutionRunProfileResultContract | undefined;
      const actionExecutor = {
        execute: vi.fn(async (actionId: string, input: unknown) => {
          if (actionId === 'execution.run.start') {
            localInputId = String((input as { localInputId?: unknown }).localInputId ?? '');
            capturedContract = (input as { resultContract?: ExecutionRunProfileResultContract }).resultContract;
            return { ok: true as const, result: { runId: 'run-dec', callId: 'call-dec', sidechainId: 'side-dec' } };
          }
          if (actionId === 'execution.run.get') {
            const decoded = decodeExecutionRunProfileResult(testCase.raw, capturedContract);
            if (!decoded.ok) throw new Error(`decode failed: ${decoded.reason}`);
            return { ok: true as const, result: completedRun('run-dec', localInputId, decoded.value) };
          }
          throw new Error(`unexpected action ${actionId}`);
        }),
      };
      const execute = createWorkflowDetachedExecutionRunStepExecutor({
        actionExecutor,
        workDepth: 0,
        buildActionContext,
        resolveSharedRunConversation: async () => null,
        resolveProducerConversation: async () => null,
      });
      const params = baseParams({
        step: {
          ...baseParams().step,
          result: { kind: 'text' as const },
          decisionMode: testCase.mode,
        },
        tools: [] as const,
      });
      const stepResult = await execute(params as never);
      expect(stepResult).toMatchObject({
        kind: 'completed',
        result: testCase.expected,
        resultEncoding: 'typed',
      });
      expect(actionExecutor.execute).toHaveBeenNthCalledWith(1, 'execution.run.start', expect.objectContaining({
        resultContract: expect.objectContaining({ kind: 'json' }),
      }), expect.anything());
    }
  });
});

describe('workflow step executor target dispatch', () => {
  it('selects one leaf only from the immutable Run execution target', async () => {
    const session = vi.fn(async () => ({ kind: 'completed' as const, result: 'session' }));
    const detachedRun = vi.fn(async () => ({ kind: 'completed' as const, result: 'detached' }));
    const execute = createWorkflowStepExecutorDispatcher({ session, detachedRun });
    const base = baseParams();

    await expect(execute({ ...base, executionTarget: { kind: 'session' }, execution: { agentTarget: CLAUDE_TARGET } } as never))
      .resolves.toMatchObject({ result: 'session' });
    await expect(execute({ ...base, executionTarget: { kind: 'detached_run' }, execution: { agentTarget: CLAUDE_TARGET } } as never))
      .resolves.toMatchObject({ result: 'detached' });
    expect(session).toHaveBeenCalledTimes(1);
    expect(detachedRun).toHaveBeenCalledTimes(1);
  });
});
