import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ActionsSettingsV1Schema, createActionExecutor } from '@happier-dev/protocol';
import { definePlugin } from '@happier-dev/plugin-sdk';
import type { AgentExecutionRunConversationEventV1 } from '@happier-dev/plugin-sdk/agents/runtime';

import { SessionTeamCredentialBindingRejectedError } from '@/api/session/sessionCreationInitialAccess';
import { describeTeamCredentialBindingRejection } from '@/cli/commands/session/shared/teamCredentialRefusalText';
import { reloadConfiguration } from '@/configuration';
import type { WorkflowStepExecutor } from '@/daemon/workflows/coordinator';
import { createWorkflowDetachedExecutionRunStepExecutor } from '@/daemon/workflows/executionRunStepExecutor';
import { createInMemoryWorkflowCoordinatorStore } from '@/daemon/workflows/workflowCoordinator.testkit';
import { createWorkflowProducerBinding } from '@/daemon/workflows/workflowScopeBinding';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createExecutionRunRpcActionDeps } from '@/rpc/handlers/executionRuns/dispatchExecutionRunRpcAction';
import { createDirectCredentialWithdrawalError } from '@/session/services/sessionTeamCredentialLaunchError';
import { createTestExecutionRunHostRuntime } from './testkit/runtime';
import { createNativeAgentExecutionRunContextLeaseFactory, createNativeAgentExecutionRunHostRuntime } from './nativeAgentExecutionRun';

const runtimeFactoryMock = vi.hoisted(() => ({ createExecutionRunBridgeRuntime: vi.fn() }));
vi.mock('./createExecutionRunBridgeRuntime', () => ({
  createExecutionRunBridgeRuntime: runtimeFactoryMock.createExecutionRunBridgeRuntime,
}));

import { ExecutionRunHostBridge } from './ExecutionRunHostBridge';

let directory: string;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'happier-continued-step-'));
  vi.stubEnv('HAPPIER_HOME_DIR', directory);
  reloadConfiguration();
});
afterEach(() => {
  vi.unstubAllEnvs();
  reloadConfiguration();
  rmSync(directory, { recursive: true, force: true });
});

const code = 'session_team_credential_binding_rejected';

const refusals = [
  { kind: 'changed offer', refusal: new SessionTeamCredentialBindingRejectedError('resource_changed'), reason: 'resource_changed' },
  { kind: 'removed access', refusal: new SessionTeamCredentialBindingRejectedError('access_removed'), reason: 'access_removed' },
  { kind: 'withdrawn direct share', refusal: createDirectCredentialWithdrawalError('team'), reason: 'access_removed' },
] as const;

it.each(refusals)('keeps why the shared model was refused when a step reopens its Run ($kind)', async ({ refusal, reason }) => {
  let publish: ((event: AgentExecutionRunConversationEventV1) => void) | undefined;
  let sent = 0;
  let refused = false;
  const openRun: NonNullable<Parameters<typeof createNativeAgentExecutionRunHostRuntime>[0]['openRun']> = async () => ({
    watch(listener) {
      publish = listener;
      listener({ kind: 'provider-session-id', providerSessionId: 'workflow-native-session' });
      return { dispose() { publish = undefined; } };
    },
    async send(input) {
      const { turnId } = input.delivery;
      publish?.({ kind: 'input-accepted', inputIds: input.inputIds, delivery: input.delivery });
      publish?.({ kind: 'turn-start', turnId, startedBy: 'host' });
      publish?.({ kind: 'message-delta', turnId, channel: 'assistant', text: JSON.stringify({ turn: ++sent }) });
      publish?.({ kind: 'turn-complete', turnId });
      return { status: 'admitted' };
    },
    async dispose() {},
  });
  const admitted = await createAuthoredAdmittedPluginRuntimeFixture({
    plugins: [{ manifest: definePlugin({ id: 'acme.steps', version: '1.0.0' }).manifest, files: {} }], coldStart: true });
  const lease = { pluginId: 'happier.agent.claude', pluginVersion: '1.0.0', agentId: 'happier.agent.claude/claude',
    localAgentId: 'claude', occurrenceId: 'continued-step', isCurrent: () => true };
  runtimeFactoryMock.createExecutionRunBridgeRuntime.mockImplementation(
    (options: Parameters<typeof createNativeAgentExecutionRunHostRuntime>[0]['options']) => {
      if (refused) throw refusal;
      const createExecutionRunContext = createNativeAgentExecutionRunContextLeaseFactory({
        lease, runId: options.runId!, controllerOccurrenceId: options.controllerOccurrenceId!,
        callId: options.callId!, sidechainId: options.sidechainId!, runtimeRegistry: admitted.registry, directory,
        machineId: 'machine-1', accountSettings: null, permissionMode: options.permissionMode, start: options.start ?? {},
      });
      return createNativeAgentExecutionRunHostRuntime({
        runtime: { sessions: { open() { throw new Error('Expected the retained conversation adapter'); } } },
        options, openRun, supportsResume: true, lease, createExecutionRunContext,
        resolveStructuredInputForDispatch: createExecutionRunContext.resolveStructuredInputForDispatch,
      });
    });
  const manager = new ExecutionRunHostBridge({ parentProvider: 'claude', cwd: directory, sendAcp: async () => {}, runtimeAccountId: 'owner' });
  const deps = createExecutionRunRpcActionDeps({
    manager, context: { sessionId: null, cwd: directory }, isExecutionRunsEnabled: () => true,
    policy: { boundedTimeoutMs: null, reviewBoundedTimeoutMs: null, maxTurns: null, allowIoModes: new Set(['streaming', 'request_response']) },
  });
  type Step = Parameters<WorkflowStepExecutor>[0];
  type Detached = Extract<Parameters<Step['onInputAccepted']>[0], { kind: 'detached_run' }>;
  const conversation: { basis?: Detached } = {};
  const workspace = { machineId: 'machine-1', directory, checkoutRootPath: directory };
  const execute = createWorkflowDetachedExecutionRunStepExecutor({
    actionExecutor: createActionExecutor(deps), workDepth: 0,
    buildActionContext: () => ({
      surface: 'agent', authority: 'account_automation', callerPermissionMode: 'read_only',
      requesterWorkAttributionV1: { accountId: 'owner', serverId: 'test-home', machineId: workspace.machineId, installationId: 'installation-1' },
      causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'read_only' },
      actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: {
        'execution.run.start': ['agent'], 'execution.run.send': ['agent'] } }),
    }),
    resolveSharedRunConversation: async () => conversation.basis ? { ...workspace, runId: conversation.basis.runId,
      runtimeSelection: conversation.basis.runtimeSelection, providerResumeIdentity: conversation.basis.providerResumeIdentity } : null,
    resolveProducerConversation: async () => null,
  });
  const runId = 'continued-step';
  const producerBinding = createWorkflowProducerBinding({
    runId, store: createInMemoryWorkflowCoordinatorStore(), frame: { blocks: [], scope: [] } });
  const runStep = (id: string) => execute({
    runId, workspace, producerBinding, executionTarget: { kind: 'detached_run' },
    execution: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
      permissionMode: 'read-only', conversation: { kind: 'shared_run' } },
    authorization: { admittedPermissionCeiling: 'read-only', principal: { kind: 'host' } },
    step: { kind: 'step', id, document: { text: id, references: [], attachments: [] }, input: [], result: { kind: 'json', schema: { type: 'object' } } },
    invocation: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId: id, scope: [] }, blockKind: 'step',
      attempt: '0', logicalInvocationRecordId: id },
    input: { text: id, references: [], attachments: [], values: [] },
    beforeInputAdmission: async () => {},
    onInputAccepted: async admission => { if (admission.kind === 'detached_run') conversation.basis = admission; },
    onExecutionObservation: async ({ execution }) => {
      if (execution.kind === 'detached_run' && execution.providerResumeIdentity) conversation.basis = execution;
    },
  });
  try {
    await expect(runStep('first')).resolves.toMatchObject({ kind: 'completed', result: { turn: 1 } });
    const keptRunId = conversation.basis!.runId;
    publish?.({ kind: 'runtime-ended', cause: 'processExited', retryable: true, diagnostic: { code: 'native_process_exited', severity: 'error' } });
    await vi.waitFor(() => expect(manager.stop(keptRunId)).resolves.toMatchObject({ ok: true }));
    refused = true;

    // What the Workflow stores for the step.
    await expect(runStep('second')).resolves.toMatchObject({ kind: 'failed', code,
      failureCause: { errorClass: 'Error', errorCode: code, nativeErrorReason: reason, httpStatus: null } });
    // A person's own follow-up reads the same refusal.
    const followUp = await manager.send(keptRunId, { message: 'Go on.', resume: true });
    expect(followUp).toMatchObject({ ok: false, errorCode: code, error: describeTeamCredentialBindingRejection(reason) });
    expect(sent).toBe(1);
  } finally {
    try { await manager.dispose(); }
    finally { await admitted.dispose(); }
  }
});

it.each(refusals)('answers a follow-up with why the shared model was refused for its first input ($kind)', async ({ refusal, reason }) => {
  let refused = false;
  runtimeFactoryMock.createExecutionRunBridgeRuntime.mockImplementation(() => createTestExecutionRunHostRuntime({
    sendPrompt: (_runtimeId, _prompt, actions) => {
      if (refused) throw refusal;
      actions.emit({ type: 'event', name: 'provider_session_id', payload: { sessionId: 'kept-conversation' } });
      actions.emit({ type: 'model-output', fullText: 'Done.' });
    },
    waitForTurnCompletion: async () => {},
  }).runtime);
  const manager = new ExecutionRunHostBridge({ parentProvider: 'claude', cwd: directory, sendAcp: async () => {} });
  try {
    const { runId } = await manager.start({ sessionId: null, intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      instructions: 'Start.', permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response' });
    await vi.waitFor(() => expect(manager.get(runId)).toMatchObject({ status: 'succeeded' }));
    refused = true;
    await expect(manager.send(runId, { message: 'Go on.', resume: true })).resolves.toMatchObject({
      ok: false, errorCode: code, error: describeTeamCredentialBindingRejection(reason),
      failureCause: { phase: 'execution.run.start', errorClass: 'Error', errorCode: code, nativeErrorReason: reason, httpStatus: null },
    });
  } finally {
    await manager.dispose();
  }
});
