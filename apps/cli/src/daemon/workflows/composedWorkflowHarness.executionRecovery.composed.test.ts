import { storageLosingFirstSettlement, fanOutDefinition, makeCheckWorkflowCallChain, negativeCheckRestartCases } from './composedWorkflowHarnessCases.composed.testkit';
import { accountId, agentTarget, authorization, configureNativeWorkflowAgent, createDirectRunKeyFixture, currentness, freshSessionRecords, installedNativeWorkflowFixture, leafLabel, machineId, openRowProgress, projectDirectory, readSessionReadiness, retainedConversationDefaults, rowFor, sealDirectAccepted, sessionId, sessionInputBoundary, step, unexpectedWorkflowDefinitions, workflowDaemonProcess, writeSessionReadiness } from './composedWorkflowHarness.composed.testkit';
import { type WorkflowRunUpdateResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { WorkflowRunRevisionSubmissionV1Schema, type WorkflowRunRevisionAdmittedSubmissionV1 } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { createFixtureConversationOpener } from '@/testkit/backends/createFixtureConversationOpener';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import axios from 'axios';
import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { buildSessionTurnsProjectionV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';
import * as machineRpc from '@/session/transport/rpc/machineRpc';
import { randomUUID } from 'node:crypto';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { getActionSpec, ActionIdSchema, WorkflowActionOutputSchemasV1, type WorkflowDefinitionV1, type WorkflowRunInvocationIndexV1, type WorkflowStep } from '@happier-dev/protocol';
import type { WaitForSessionInputReplyResult } from '@/session/services/sendSessionMessage';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { buildWorkflowActionContext } from './daemonRuntime';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { createWorkflowActionExecutor } from '@/session/actions/workflowActionExecutor';
import { createWorkflowRunActionOwner } from '@/session/actions/workflowRunActions';
import { definePlugin } from '@happier-dev/plugin-sdk';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { ExecutionRunGetResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { WorkflowRuntimeInterruption } from './coordinator';
import { createWorkflowInvocationRecoveryObserver } from './daemonRuntime';
import { createWorkflowRunRecoveryReader } from './recovery';
import { isWorkflowJsonObject } from './input';
import { observeWorkflowInvocationRecoveryEvidence } from './invocationRecoveryObserver';
import { readExecutionRunWorkflowObservationSink, type ExecutionRunWorkflowObservationSink } from '@/agent/runtime/bridges/executionRun/executionRunWorkflowObservation';
import { reloadConfiguration } from '@/configuration';
import { createWorkflowRunStorageTestkit, type WorkflowRunStorageTestkit, type WorkflowRunStorageTestkitOperation } from './workflowRunStorage.testkit';


it('retires the old Judge observation writer while reclaim preserves the late resume witness and continuation', async () => {
  const directory = await projectDirectory();
  const runId = '41414141-4141-4141-8141-414141414161';
  const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: retainedConversationDefaults(),
    blocks: [step('stage-one'), step('judge', { execution: { executionTarget: { kind: 'detached_run' },
      conversation: { kind: 'fresh' }, settings: { coordinationHelperQuietReport: { afterMinutes: 3 } } } }), step('judge-next', { execution: {
        executionTarget: { kind: 'detached_run' }, conversation: { kind: 'from_step', producer: { blockId: 'judge', scope: { kind: 'current' } } },
      } })] };
  const acceptedEnvelope = await sealDirectAccepted({ runId, definition, directory });
  const kit = createWorkflowRunStorageTestkit({ runId, machineId, state: 'claimed',
    origin: { kind: 'direct' }, acceptedEnvelope });
  const interrupted = new AbortController();
  let currentAttempt = 1;
  const conflict = () => Object.assign(new Error('currentness_conflict'), {
    response: { status: 409, data: { error: 'currentness_conflict' } },
  });
  // The HTTP/database boundary enforces the server's exact claimed-attempt
  // predicate, which the in-memory boundary does not model itself.
  const storage = { execute: async (operation: WorkflowRunStorageTestkitOperation) => {
    if ('parentAttempt' in operation && operation.parentAttempt !== currentAttempt) throw conflict();
    return kit.execute(operation);
  } };
  let sink: ExecutionRunWorkflowObservationSink | null = null;
  let localInputId = '';
  let starts = 0;
  const providerResumeIdentity = { kind: 'provider_session.v1' as const,
    backendTarget: { kind: 'backend' as const, backendId: 'claude', sourceKind: 'built_in' as const },
    providerSessionId: 'late-native-provider-session' };
  let continuedInputId = '';
  let observing!: () => void;
  const entered = new Promise<void>(resolve => { observing = resolve; });
  const sessionInput = sessionInputBoundary();
  const detachedRun: NonNullable<Parameters<typeof workflowDaemonProcess>[0]['detachedRun']> = {
    buildActionContext: () => ({ surface: 'agent', authority: 'account_automation' }),
    actionExecutor: { execute: async (actionId, value, context) => {
      if (actionId === 'execution.run.start') {
        starts++;
        if (starts === 2) {
          expect(value).toMatchObject({ resumeHandle: providerResumeIdentity, tellLeadWhenQuietAfterMs: 180_000 });
          expect(openRowProgress(kit, rowFor(kit, 'judge')!).execution)
            .toMatchObject({ providerResumeIdentity });
          continuedInputId = String((value as { localInputId: string }).localInputId);
          return { ok: true, result: { runId: 'judge-resumed', callId: 'next-call', sidechainId: 'next-side' } };
        }
        expect(rowFor(kit, 'stage-one')?.lifecycle).toBe('completed');
        localInputId = String((value as { localInputId: string }).localInputId);
        sink = readExecutionRunWorkflowObservationSink(context?.executionRunWorkflowObservationSink);
        if (!sink) throw new Error('Missing Judge observation writer');
        await sink.commit({ kind: 'input_accepted', runId: 'judge-native', localInputId, acceptedAtMs: 1 });
        return { ok: true, result: { runId: 'judge-native', callId: 'judge-call', sidechainId: 'judge-side' } };
      }
      if (actionId === 'execution.run.send') {
        expect(value).toMatchObject({ runId: 'judge-native', resume: true });
        return { ok: false, errorCode: 'execution_run_not_found', error: 'Host run is absent' };
      }
      if (actionId !== 'execution.run.get') throw new Error(`Unexpected Judge Action ${actionId}`);
      if (currentAttempt === 1) {
        observing();
        return await new Promise<never>((_resolve, reject) => {
          context?.signal?.addEventListener('abort', () => reject(new WorkflowRuntimeInterruption()), { once: true });
        });
      }
      // Native events outlive the first Workflow claim. A retired observer
      // must not turn a truthful storage refusal into a failed native input.
      await sink!.commit({ kind: 'usage', runId: 'judge-native', localInputId, usage: { outputTokens: 2 } });
      await sink!.commit({ kind: 'provider_resume_identity', runId: 'judge-native', localInputId,
        providerResumeIdentity });
      const resumed = (value as { runId: string }).runId === 'judge-resumed';
      return { ok: true, result: { run: {
        runId: resumed ? 'judge-resumed' : 'judge-native', callId: 'judge-call', sidechainId: 'judge-side', intent: 'agent',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, permissionMode: 'read_only',
        retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response', status: 'running', startedAtMs: 1,
        resumeHandle: providerResumeIdentity,
        inputTurns: { occurrenceId: 'judge-occurrence', last: { turnId: 'judge-turn', inputIds: [resumed ? continuedInputId : localInputId],
          state: 'completed', result: { kind: 'text', value: 'done' } } },
      } } };
    } },
  };
  const coordinate = workflowDaemonProcess({ directory, storage, sessionInput, detachedRun });
  const claim = { runId, attempt: 1, expectedRevision: 0, accountCurrentness: currentness, acceptedEnvelope };
  const first = coordinate({ ...claim, signal: interrupted.signal });
  void first.catch(() => undefined);
  try {
    await Promise.race([entered, first.then(() => { throw new Error('Judge did not enter native observation'); })]);
    const judge = rowFor(kit, 'judge')!;
    currentAttempt = 2;
    // A live writer's refusal remains visible; no retry or conflict swallowing.
    await expect(sink!.commit({ kind: 'usage', runId: 'judge-native', localInputId, usage: { outputTokens: 2 } }))
      .rejects.toMatchObject({ response: { status: 409, data: { error: 'currentness_conflict' } } });
    interrupted.abort(new WorkflowRuntimeInterruption());
    await expect(first).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
    await expect(sink!.commit({ kind: 'input_accepted', runId: 'judge-native', localInputId: 'foreign', acceptedAtMs: 1 }))
      .rejects.toThrow('workflow_invocation_fact_conflict');
    await expect(workflowDaemonProcess({ directory, storage, sessionInput, detachedRun })({ ...claim,
      attempt: 2, expectedRevision: kit.run().revision })).resolves.toMatchObject({ state: 'succeeded' });
    expect(rowFor(kit, 'judge')).toMatchObject({ id: judge.id, lifecycle: 'completed' });
    expect(openRowProgress(kit, rowFor(kit, 'judge')!).result).toBe('done');
    expect(openRowProgress(kit, rowFor(kit, 'judge')!).execution).toMatchObject({ providerResumeIdentity });
    expect(rowFor(kit, 'judge-next')?.lifecycle).toBe('completed');
    expect(kit.run()).toMatchObject({ state: 'succeeded', workflowCustodyState: 'settled' });
    expect(starts).toBe(2);
    expect(sessionInput.enqueue.mock.calls.map(([request]) => leafLabel(request.text))).toEqual(['stage-one']);
  } finally {
    interrupted.abort(new WorkflowRuntimeInterruption());
    await first.catch(() => undefined);
  }
});

it.each([null, 3])('retains the quiet choice (%s) and settles a detached Workflow danger refusal when its Agent swallows the tool error', async afterMinutes => {
  const native = await installedNativeWorkflowFixture();
  const { directory, machineId, accountId, credentials, executor } = native;
  const pluginId = 'acme.workflow-refusal';
  const runId = '41414141-4141-4141-8141-414141414164';
  const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {
    ...retainedConversationDefaults(), permissionMode: 'default',
    settings: { coordinationHelperQuietReport: { afterMinutes: 21 } },
    agentTarget: { kind: 'agent', identity: { pluginId, localId: 'default' } } },
    blocks: [step('danger', { execution: { executionTarget: { kind: 'detached_run' }, conversation: { kind: 'fresh' },
      settings: { coordinationHelperQuietReport: { afterMinutes } } } })] };
  const acceptedEnvelope = await sealDirectAccepted({ runId, definition, directory, machineId, accountId });
  const kit = createWorkflowRunStorageTestkit({ runId, machineId, accountId, state: 'claimed', origin: { kind: 'direct' }, acceptedEnvelope });
  let context: import('@happier-dev/plugin-sdk/agents/runtime').AgentExecutionRunRuntimeContextV1 | undefined;
  let opened!: () => void;
  const nativeOpened = new Promise<void>(resolve => { opened = resolve; });
  // Only the external native Agent implementation is substituted. It never
  // publishes completion after swallowing its tool error: the host must settle.
  const agentRuntime: import('@happier-dev/plugin-sdk/agents/runtime').AgentRuntime = { sessions: {
    open: createFixtureConversationOpener(async (_request, nativeContext) => {
      context = nativeContext;
      let listener: ((event: import('@happier-dev/plugin-sdk/agents/runtime').AgentExecutionRunConversationEventV1) => void) | undefined;
      return {
        async send(input) {
          listener?.({ kind: 'turn-start', turnId: input.delivery.turnId, startedBy: 'host' });
          return { status: 'admitted' };
        },
        async cancel(input) {
          listener?.({ kind: 'turn-cancelled', turnId: input.turnId, cause: input.reason });
          return { status: 'requested', turnId: input.turnId };
        },
        watch(next) { listener = next; opened(); return { dispose() { listener = undefined; } }; },
        async dispose() {},
      };
    }),
  } };
  const plugin = definePlugin({ id: pluginId, version: '1.0.0', entrypoints: { daemon: './daemon.mjs' },
    agents: {
    default: { declaration: { title: 'Workflow refusal fixture', runtime: { kind: 'custom' }, primary: 'sessions',
      capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true, workspaceWrites: 'deny', executionRunContext: { versions: [1] } } } },
      factory: async () => agentRuntime,
      sessionRunnerFactory: { module: './agent.mjs', export: 'createRuntime', runtimeApiVersion: 1 } },
  } });
  const { readCurrentContributionRegistry } = await import('@/agent/catalog/snapshot');
  const { resolveExecutablePluginRuntimeRegistry } = await import('@/plugins/runtime/resolveExecutablePluginRuntimeRegistry');
  const { createActionSettingsProvider } = await import('@/settings/actionsSettingsProvider');
  const baseline = readCurrentContributionRegistry();
  const admitted = await createAuthoredAdmittedPluginRuntimeFixture({ happyHomeDir: directory, controller: pluginReloadController,
    runtimeOptions: { scopedActionRuntime: { credentials, actionsSettingsProvider: createActionSettingsProvider() } },
    plugins: [{ manifest: plugin.manifest, files: {
      'agent.mjs': 'let create; export function configure(callback) { create = callback; } export function createRuntime() { return create(); }',
      'daemon.mjs': `import * as leaf from './agent.mjs';
        export function configure(callback) { leaf.configure(callback); return { activate }; }
        export function activate(api) { api.agents.register('default', leaf.createRuntime, {
          sessionRunnerFactory: { module: './agent.mjs', export: 'createRuntime', runtimeApiVersion: 1 } }); }`,
    }, instantiateCommittedModule(module) {
      return configureNativeWorkflowAgent(module, agentRuntime);
    } }] });
  onTestFinished(async () => {
    await admitted.dispose();
    await pluginReloadController.adoptPreparedRuntimeRegistry({
      registry: await resolveExecutablePluginRuntimeRegistry({ contributes: baseline, pluginIds: [] }),
      changedPluginIds: [pluginId], runningSessionDisposition: 'retainRunningSessions',
    });
    vi.unstubAllEnvs(); reloadConfiguration();
  });
  const abort = new AbortController();
  const pending = workflowDaemonProcess({ directory, machineId, accountId, credentials, storage: kit, detachedRun: { actionExecutor: executor,
    // The private daemon ingress authenticates this root before stamping detached work.
    buildActionContext: () => ({ surface: 'agent', authority: 'account_automation', authenticatedLocalRootCustody: native.localRootCustody }) } })({ runId, attempt: 1,
      expectedRevision: 0, accountCurrentness: currentness, acceptedEnvelope, signal: abort.signal });
  void pending.catch(() => undefined);
  try {
    await Promise.race([nativeOpened, pending.then(result => { throw new Error(`Workflow ended before native Action: ${JSON.stringify(result)}`); })]);
    expect(context?.session).toBeUndefined();
    await expect(context!.services.actions.execute('execution.run.permission.respond', {
      runId: 'other-run', requestId: 'other-permission', approved: true,
    })).rejects.toMatchObject({ code: 'approval_requester_unavailable' });
    await expect(pending).resolves.toMatchObject({ state: 'interrupted' });
    const leaf = rowFor(kit, 'danger');
    expect(leaf).toMatchObject({ lifecycle: 'failed' });
    expect(openRowProgress(kit, leaf!)).toMatchObject({ reason: { code: 'approval_requester_unavailable' } });
    const execution = openRowProgress(kit, leaf!).execution;
    if (execution?.kind !== 'detached_run') throw new Error('Missing the failed native input');
    const observed = ExecutionRunGetResponseSchema.parse(await native.rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_GET,
      { runId: execution.runId }, { rpcContext: native.rpcContext }));
    expect(observed.run).toMatchObject({ status: 'failed',
      error: { code: 'approval_requester_unavailable' }, inputTurns: { last: {
        state: 'failed', inputIds: [execution.localInputId],
      } } });
    const { readRetainedExecutionRunRecord } = await import('@/daemon/executionRunRegistry');
    const retained = await readRetainedExecutionRunRecord(execution.runId);
    expect(retained?.state.launch).toMatchObject({
      tellLeadWhenQuietAfterMs: afterMinutes === null ? null : afterMinutes * 60_000,
    });
    expect(kit.run()).toMatchObject({ state: 'interrupted' });
  } finally {
    abort.abort(new WorkflowRuntimeInterruption());
    const execution = rowFor(kit, 'danger') ? openRowProgress(kit, rowFor(kit, 'danger')!).execution : undefined;
    if (execution?.kind === 'detached_run') await native.rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_STOP,
      { runId: execution.runId }, { rpcContext: native.rpcContext });
    await pending.catch(() => undefined);
  }
});

it('reclaims a pending Agent leaf after losing the reply to its persisted authored input', async () => {
  const directory = await projectDirectory();
  const runId = '41414141-4141-4141-8141-414141414141';
  const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: retainedConversationDefaults(),
    blocks: [step('first'), step('next')] };
  const acceptedEnvelope = await sealDirectAccepted({ runId, definition, directory });
  const kit = createWorkflowRunStorageTestkit({ runId, machineId, state: 'claimed',
    origin: { kind: 'direct' }, acceptedEnvelope });
  const sessionInput = sessionInputBoundary();
  let lostAdmissionReply = false;
  // Storage HTTP is the system boundary. Match the R41 durable state: the
  // first leaf's authored input is committed, but no workspace/input effect is.
  const storage = { execute: async (operation: WorkflowRunStorageTestkitOperation) => {
    const response = await kit.execute(operation);
    const first = rowFor(kit, 'first');
    if (!lostAdmissionReply && operation.operation === 'invocations.admit' && first
      && first.lifecycle === 'pending' && openRowProgress(kit, first).input !== undefined) {
      lostAdmissionReply = true;
      throw new WorkflowRuntimeInterruption();
    }
    return response;
  } };
  const claim = { runId, attempt: 1, expectedRevision: 0, accountCurrentness: currentness, acceptedEnvelope };
  await expect(workflowDaemonProcess({ storage, sessionInput, directory })(claim))
    .rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
  expect(lostAdmissionReply).toBe(true);
  const pending = rowFor(kit, 'first')!;
  expect(pending.lifecycle).toBe('pending');
  expect(openRowProgress(kit, pending)).toMatchObject({ input: { document: { text: 'first' } } });
  expect(openRowProgress(kit, pending)).not.toHaveProperty('execution');
  expect(sessionInput.enqueue).not.toHaveBeenCalled();

  // The server's existing expired-lease claim preserves sealed rows and
  // advances the parent attempt. Rebuild all daemon owners over those bytes.
  await kit.execute({ operation: 'transition', runId, expectedRevision: kit.run().revision,
    state: 'claimed', checkpointEnvelope: kit.checkpointEnvelope()! });
  await expect(workflowDaemonProcess({ storage: kit, sessionInput, directory })({ ...claim,
    attempt: 2, expectedRevision: kit.run().revision })).resolves.toMatchObject({ state: 'succeeded' });
  expect(kit.run()).toMatchObject({ state: 'succeeded', workflowCustodyState: 'settled' });
  expect(rowFor(kit, 'first')).toMatchObject({ id: pending.id, attempt: '0', lifecycle: 'completed' });
  expect(rowFor(kit, 'next')?.lifecycle).toBe('completed');
  expect(sessionInput.enqueue.mock.calls.map(([request]) => leafLabel(request.text))).toEqual(['first', 'next']);
});

it('preserves JSON and If progress when reclaim finds an admitting reply with no input receipt', async () => {
  const channel = await createRequesterCurrentnessSocketHarness();
  onTestFinished(() => channel.close());
  const directory = await projectDirectory();
  const runId = '59595959-5959-4595-8595-595959595960';
  const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: retainedConversationDefaults(), blocks: [
    step('named-ready', { result: { kind: 'json', schema: { type: 'object', properties: { ready: { type: 'boolean' } },
      required: ['ready'], additionalProperties: false } } }),
    { kind: 'if', id: 'ready-branch', when: { kind: 'compare', operator: 'eq',
      left: { kind: 'result', producer: { blockId: 'named-ready', scope: { kind: 'current' } }, path: ['ready'] },
      right: { kind: 'literal', value: true } }, then: [step('if-reply')], otherwise: [step('wrong-branch')] },
    step('after-branch'),
  ] };
  const acceptedEnvelope = await sealDirectAccepted({ runId, definition, directory });
  const kit = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
  const firstInput = sessionInputBoundary({ 'named-ready': { kind: 'final_text', text: '{"ready":true}' } });
  const interrupted = new AbortController();
  let lost = false;
  const coordinate = workflowDaemonProcess({ directory, sessionInput: firstInput, storage: {
    execute: async (operation, options) => {
      const response = await kit.execute(operation, options);
      if (!lost && operation.operation === 'invocations.fact' && operation.lifecycle === 'admitting'
        && operation.invocationId === rowFor(kit, 'if-reply')?.id) {
        lost = true;
        interrupted.abort();
        throw new WorkflowRuntimeInterruption();
      }
      return response;
    },
  } });
  await expect(coordinate({ runId, attempt: 0, expectedRevision: 0, accountCurrentness: currentness,
    acceptedEnvelope, signal: interrupted.signal })).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
  const completed = rowFor(kit, 'named-ready')!;
  const admitting = rowFor(kit, 'if-reply')!;
  expect(completed.lifecycle).toBe('completed');
  expect(openRowProgress(kit, completed).result).toEqual({ ready: true });
  expect(admitting.lifecycle).toBe('admitting');
  expect(openRowProgress(kit, admitting)).not.toHaveProperty('execution');
  expect(firstInput.enqueue.mock.calls.map(([request]) => leafLabel(request.text))).toEqual(['named-ready']);

  vi.spyOn(axios, 'get').mockImplementation(async url => String(url).includes('/pending')
    ? { status: 200, data: { pending: [] } } : await readSessionReadiness(String(url)));
  const secondInput = sessionInputBoundary();
  const observe = secondInput.observe.getMockImplementation()!;
  // Home has no such input until this computer sends it.
  secondInput.observe.mockImplementation(async request => secondInput.enqueue.mock.calls.length > 0 ? await observe(request)
    : { ok: true, sessionId, localId: request.localId, result: { kind: 'pending' } } as never);
  const resumed = workflowDaemonProcess({ storage: kit, directory, sessionInput: secondInput });
  await expect(resumed({ runId, attempt: 0, expectedRevision: kit.run().revision,
    accountCurrentness: currentness, acceptedEnvelope })).resolves.toMatchObject({ state: 'succeeded' });
  expect(rowFor(kit, 'named-ready')).toMatchObject({ id: completed.id, lifecycle: 'completed', contentRevision: completed.contentRevision });
  expect(rowFor(kit, 'if-reply')).toMatchObject({ id: admitting.id, attempt: '0', lifecycle: 'completed' });
  expect(rowFor(kit, 'wrong-branch')).toBeUndefined();
  expect(secondInput.enqueue.mock.calls.map(([request]) => leafLabel(request.text))).toEqual(['if-reply', 'after-branch']);
});

describe('composed Workflow front door and claimed execution', () => {

  it.each(['a refusal', 'the Home being away'] as const)('settles a step for good before anything reached the Agent only for a fault that stays (%s)', async fault => {
    const runId = '18181818-1818-4818-8818-181818181818';
    const directory = await projectDirectory();
    const acceptedEnvelope = await sealDirectAccepted({ runId, directory, definition: { version: 1, inputs: [],
      defaults: { ...retainedConversationDefaults(), modelSelection: { v: 1, updatedAt: 1, ref: {
        agentTargetKey: `agent:${agentTarget.identity.pluginId}/${agentTarget.identity.localId}`, providerConnectionId: null,
        modelId: 'chosen-model' } } }, blocks: [step('work')] } });
    const kit = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
    // From the step's admission on, the Session no longer says which Agent it runs, so the chosen model can't be matched to it.
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      const sending = rowFor(kit, 'work')?.lifecycle === 'admitting';
      if (sending && fault === 'the Home being away') throw Object.assign(new Error('Home is away'), { code: 'ECONNREFUSED' });
      if (sending) freshSessionRecords.set(sessionId, createSessionRecordFixture({ id: sessionId,
        active: true, encryptionMode: 'plain', machineId, metadata: JSON.stringify({ machineId, path: directory }) }));
      return readSessionReadiness(url);
    });
    const coordinated = workflowDaemonProcess({ storage: kit, directory, readActualConversation: true,
      machineAdmissionTransport: async () => { throw new Error('Nothing may reach the Agent'); },
    })({ runId, attempt: 0, expectedRevision: 0, accountCurrentness: currentness, acceptedEnvelope });
    if (fault === 'the Home being away') {
      // Unsettled: the Run stays claimable and recovery takes it up again.
      await expect(coordinated).rejects.toMatchObject({ code: 'server_unreachable' });
      expect(rowFor(kit, 'work')?.lifecycle).toBe('admitting');
      return;
    }
    const result = await coordinated;
    expect(rowFor(kit, 'work')?.lifecycle).toBe('failed');
    expect(openRowProgress(kit, rowFor(kit, 'work')!).reason).toMatchObject({
      failureCause: { errorCode: 'model_selection_agent_target_unknown' } });
    // The same Run state as after any other failed step.
    expect(result).toMatchObject({ state: 'interrupted' });
  });

  it('settles a successful Run with no selected final output while origin delivery remains unacknowledged', async () => {
    const runId = '10101010-1010-4010-8010-101010101010';
    const directory = await projectDirectory();
    const definition: WorkflowDefinitionV1 = {
      version: 1, inputs: [], defaults: retainedConversationDefaults(), blocks: [step('work')],
    };
    const acceptedEnvelope = await sealDirectAccepted({ runId, definition, directory, deliverResult: true });
    const kit = createWorkflowRunStorageTestkit({
      runId, machineId, origin: { kind: 'direct', originSessionId: sessionId },
      acceptedEnvelope, originDeliveryAckRevision: 0,
    });
    const sessionInput = sessionInputBoundary();
    const coordinate = workflowDaemonProcess({ storage: kit, sessionInput, directory });

    await expect(coordinate({
      protocol: 'v3', automationId: null, runId, attempt: 0, expectedRevision: 0,
      accountCurrentness: currentness, acceptedSnapshotEnvelope: acceptedEnvelope,
    } as never)).resolves.toMatchObject({ state: 'succeeded' });

    expect(openRowProgress(kit, rowFor(kit, 'work')!).result).toBe('work');
    expect(kit.run()).toMatchObject({
      state: 'succeeded', workflowCustodyState: 'settled',
      originDeliveryAckRevision: 0,
    });
  });
});

it('keeps runtime backtest operands out of plaintext invocation history and agent inspection through Retry and Replay', async () => {
  const { WORKFLOW_ANOMALY_BACKTEST_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/actionIds');
  const directory = await projectDirectory();
  const day = 86_400_000;
  const to = 80 * day;
  const privateOperand = 'synthetic-runtime-reading-operand';
  const source = { action: { pluginId: 'example.dispatch-board', localId: 'read-series' },
    inputs: { connection: { password: privateOperand } }, measure: 'dispatched', unit: 'parcels', subject: 'east',
    granularity: 'day', rangeInput: 'window' };
  const definition: WorkflowDefinitionV1 = { version: 1, defaults: retainedConversationDefaults(),
    inputs: [{ name: 'selectedSource', valueType: 'json', required: true }], blocks: [
      { kind: 'action', id: 'backtest', actionId: WORKFLOW_ANOMALY_BACKTEST_ACTION_ID_V1, input: {
        source: { kind: 'input', name: 'selectedSource' }, previewTo: { kind: 'literal', value: to },
        kind: { kind: 'literal', value: 'threshold' }, seasonality: { kind: 'literal', value: 'none' },
        direction: { kind: 'literal', value: 'above' }, threshold: { kind: 'literal', value: 25 },
      } },
    ],
  };
  const originalId = randomUUID();
  const replayId = randomUUID();
  const artifactId = 'selected-source-workflow';
  const original = createWorkflowRunStorageTestkit({ runId: originalId, machineId, origin: { kind: 'direct' } });
  const replay = createWorkflowRunStorageTestkit({ runId: replayId, machineId, origin: { kind: 'direct' } });
  const storage = { execute: (operation: Parameters<WorkflowRunStorageTestkit['execute']>[0],
    options?: Parameters<WorkflowRunStorageTestkit['execute']>[1]) => {
    const runId = operation.operation === 'list' ? operation.request.runId : 'runId' in operation ? operation.runId : undefined;
    return (runId === replayId ? replay : original).execute(operation, options);
  } };
  const owner = createWorkflowRunActionOwner({
    resolveAccountId: async () => accountId, storage,
    definitions: { get: async () => ({ definitionId: artifactId, revision: { headerVersion: 1, bodyVersion: 1 },
      definition, metadata: { title: 'Selected-source reading' } }) },
    resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
    resolveMaterializationContext: async () => ({ effects: {
      resolveTargetAvailability: async () => true,
      readActionContract: async actionId => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(actionId)))),
    } }),
    observeRecovery: ({ run, progress }) => observeWorkflowInvocationRecoveryEvidence({
      runId: run.id, machineId, progress, credentials: { token: 'token', encryption: null },
      getRun: async () => { throw new Error('Backtest must not launch a separate Run'); },
    }),
    prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory } } }),
  });
  const person = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo',
    externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory } } } as const;
  const actions = createWorkflowActionExecutor({ isWorkflowFeatureEnabled: async () => true, definitions: unexpectedWorkflowDefinitions(), runs: owner });
  const operands: unknown[] = [];
  const executor = createActionExecutor({
    ...createUnavailableActionTransportDeps(), workflowAction: actions,
    // This is the backtest's one call to the external reading provider.
    invokeContributedAction: async request => {
      operands.push(request.input);
      if (operands.length === 1) return { ok: false, errorCode: 'action_failed', error: 'action_failed' };
      return { ok: true, result: { kind: 'series', measure: 'dispatched', unit: 'parcels', subject: 'east',
        period: { from: 44 * day, to }, series: { periods: [{ period: { from: to - day, to }, value: 40 }],
          provenance: { queryRef: 'east', completeness: { complete: true } } } } };
    },
  });
  const claim = (kit: WorkflowRunStorageTestkit, attempt: number) => ({
    runId: kit.run().id, attempt, expectedRevision: kit.run().revision,
    accountCurrentness: currentness, acceptedEnvelope: kit.acceptedEnvelope()!,
  });
  const execute = (kit: WorkflowRunStorageTestkit, attempt: number) => workflowDaemonProcess({
    directory, storage: kit, action: { executor,
      buildContext: async execution => ({ ...buildWorkflowActionContext(execution), serverId: 'server-1',
        runtimeAccountId: accountId, bypassApprovals: true, actionCaller: { kind: 'host' } }),
      observeRun: async () => { throw new Error('Backtest must not launch a separate Run'); },
    },
  })(claim(kit, attempt));

  const start = (runId: string, from?: string) => actions({
    actionId: 'workflow.run.start', context: person,
    input: { runId, source: { kind: 'inline', definition,
      ...(from ? { replay: { runId: from } } : { sourceArtifactId: artifactId }) },
      ...(from ? {} : { inputs: { selectedSource: source } }),
    },
  });
  const assertHistory = async (kit: WorkflowRunStorageTestkit, lifecycle: 'completed' | 'failed') => {
    const row = kit.rows().map(({ index }) => index).find(index =>
      index.lifecycle === lifecycle && openRowProgress(kit, index).invocationPath.blockId === 'backtest')!;
    expect(row.lifecycle).toBe(lifecycle);
    const progress = openRowProgress(kit, row);
    expect(progress.execution).toMatchObject({ kind: 'action', input: { source: { subject: 'east' } } });
    expect.soft(JSON.stringify(progress)).not.toContain(privateOperand);
    const inspected = await executor.execute('workflow.run.invocations.get', { runId: kit.run().id, invocationId: row.id },
      { surface: 'agent', authority: 'account_automation', runtimeAccountId: accountId,
        callerPermissionMode: 'safe-yolo', actionCaller: { kind: 'host' }, bypassApprovals: true });
    expect(inspected).toMatchObject({ ok: true, result: { invocation: { index: { id: row.id, lifecycle } } } });
    expect.soft(JSON.stringify(inspected)).not.toContain(privateOperand);
    return row;
  };
  await expect(start(originalId)).resolves.toMatchObject({ admission: 'created' });
  await expect(execute(original, 0)).resolves.toMatchObject({ state: 'interrupted' });
  const failed = await assertHistory(original, 'failed');
  await expect(start(replayId, originalId)).resolves.toMatchObject({ admission: 'created' });
  await expect(execute(replay, 0)).resolves.toMatchObject({ state: 'succeeded' });
  await assertHistory(replay, 'completed');

  const details = WorkflowActionOutputSchemasV1['workflow.run.invocations.get'].parse(await actions({
    actionId: 'workflow.run.invocations.get', input: { runId: originalId, invocationId: failed.id }, context: person,
  }));
  const retry = details.invocation.recoveryAvailability?.retry;
  expect(retry).toMatchObject({ kind: 'available' });
  if (retry?.kind !== 'available') throw new Error('Backtest could not be retried');
  await expect(actions({ actionId: 'workflow.run.invocations.retry', context: person,
    input: { runId: originalId, expectedRevision: original.run().revision, invocation: { recordId: failed.id },
      causalInvocationIds: retry.causalInvocationIds, conversation: 'fresh_agent', input: { kind: 'original' } },
  })).resolves.toMatchObject({ disposition: 'accepted' });
  // Supply the worker with its next Home claim after the real Retry mutation.
  await original.execute({ operation: 'transition', runId: originalId, parentAttempt: 1,
    expectedRevision: original.run().revision, state: 'claimed', checkpointEnvelope: original.checkpointEnvelope()! });
  await expect(execute(original, 1)).resolves.toMatchObject({ state: 'succeeded' });
  await assertHistory(original, 'completed');

  expect(operands).toEqual(Array.from({ length: 3 }, () => ({
    connection: { password: privateOperand }, window: { from: 44 * day, to },
  })));
});

describe.each(['plain', 'e2ee'] as const)('composed exact result live/recovery parity (%s)', (mode) => {
  type Case = Readonly<{
    name: string;
    contract: WorkflowStep['result'];
    observed: Extract<WaitForSessionInputReplyResult, { ok: true }>['result'];
    valid: boolean;
    negativeCheck?: boolean;
    callers?: readonly WorkflowDefinitionV1['purpose'][];
    pauseForReview?: boolean;
  }>;
  const negativeAgentReply: Case['observed'] = {
    kind: 'final_text', text: '{"check":{"met":false,"expected":"The filter is listed","observed":"No filters"}}',
  };
  const negativeAgentContract = (title?: string): WorkflowStep['result'] => ({
    kind: 'json', schema: { ...(title ? { title } : {}), type: 'object', additionalProperties: false,
      required: ['check'], properties: { check: { type: 'object', additionalProperties: false, required: ['met', 'expected', 'observed'],
        properties: { met: { type: 'boolean' }, expected: { type: 'string' }, observed: { type: 'string' } } } } },
  });
  it.each<Case>([
    { name: 'explicit pass without text', contract: { kind: 'text' }, valid: true,
      observed: { kind: 'fulfilled', outcome: { kind: 'pass' } } },
    { name: 'missing text needs attention', contract: { kind: 'text' }, valid: false,
      observed: { kind: 'terminal_no_result', reason: 'missing_final_assistant_text', usage: { inputTokens: 8 } } },
    { name: 'typed terminal-no-result needs attention', contract: { kind: 'text' }, valid: false,
      observed: { kind: 'fulfilled', outcome: { kind: 'terminal_no_result' } } },
    { name: 'exact whitespace', contract: { kind: 'text' }, valid: true,
      observed: { kind: 'final_text', text: '  answer\n', usage: { inputTokens: 8 } } },
    { name: 'strict JSON', contract: { kind: 'json', schema: { type: 'object', required: ['answer'] } }, valid: true,
      observed: { kind: 'final_text', text: '{"answer":42}', usage: { inputTokens: 8 } } },
    ...[undefined, 'A copied check'].map((title): Case => ({
      name: `negative Agent check (${title ? 'renamed schema' : 'untitled schema'})`, negativeCheck: true, valid: false,
      contract: negativeAgentContract(title), observed: negativeAgentReply,
    })),
    ...negativeCheckRestartCases.map((fixture): Case => ({
      name: `negative Agent check (${fixture.path})`, negativeCheck: fixture.fails, valid: !fixture.fails,
      callers: fixture.callers, ...('pauseForReview' in fixture ? { pauseForReview: fixture.pauseForReview } : {}),
      contract: negativeAgentContract(), observed: negativeAgentReply,
    })),
    { name: 'invalid JSON', contract: { kind: 'json', schema: {} }, valid: false,
      observed: { kind: 'final_text', text: 'not JSON', usage: { inputTokens: 8 } } },
    { name: 'missing required decision', contract: { kind: 'decision', decisions: ['continue', 'stop'] }, valid: false,
      observed: { kind: 'fulfilled', outcome: { kind: 'pass' } } },
    { name: 'provider rejection', contract: { kind: 'text' }, valid: false,
      observed: { kind: 'failed', message: 'Provider rejected the required step input', usage: { inputTokens: 8 } } },
    ...[1_900_000_000_000, null].map(resetAtMs => ({ name: `usage-limit reset ${resetAtMs}`, contract: { kind: 'text' }, valid: false,
      observed: { kind: 'failed', message: 'Usage limit reached', runtimeIssueV1: {
        v: 1, scope: 'primary_session', status: 'failed', code: 'usage_limit', source: 'usage_limit', occurredAt: 100,
        usageLimit: { v: 1, resetAtMs, retryAfterMs: null, quotaScope: 'account', recoverability: 'wait' },
      } } } as const)),
  ])('$name commits the same exact fact before the successor can run', async ({ contract, observed, valid, negativeCheck, callers = [], pauseForReview }) => {
    const runId = '89898989-8989-4989-8989-898989898989';
    const directory = await projectDirectory();
    const { encryption, prepare } = await createDirectRunKeyFixture(mode);
    const { runCrypto, keyCensus } = await prepare(runId, 3);
    const definition: WorkflowDefinitionV1 = {
      version: 1, ...(negativeCheck && callers.length === 0 ? { purpose: 'test' as const } : {}), inputs: [], defaults: retainedConversationDefaults(),
      blocks: [step('first', { result: contract, ...(pauseForReview ? { pauseForReview } : {}) }), step('successor', {
        input: [{ kind: 'result', producer: { blockId: 'first', scope: { kind: 'current' } }, path: [] }],
      })],
    };
    const acceptedEnvelope = await sealDirectAccepted({ runId, directory, runCrypto, ...makeCheckWorkflowCallChain(definition, callers) });
    const makeKit = () => createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope, keyCensus });
    const claim = { runId, attempt: 0, expectedRevision: 0, accountCurrentness: encryption.witness, acceptedEnvelope };
    const state = negativeCheck ? 'failed' : valid ? 'succeeded' : 'interrupted';
    const ordinary = makeKit();
    const ordinaryBoundary = sessionInputBoundary({ first: observed });
    await expect(workflowDaemonProcess({ storage: ordinary, sessionInput: ordinaryBoundary, directory, encryption })(claim))
      .resolves.toMatchObject({ state });
    const ordinaryIndex = rowFor(ordinary, 'first', runCrypto)!;
    const ordinaryFact = openRowProgress(ordinary, ordinaryIndex, runCrypto);
    if (negativeCheck) {
      expect(ordinaryIndex.lifecycle).toBe('failed');
      expect(ordinaryFact).toMatchObject({
        result: { check: { met: false, expected: 'The filter is listed', observed: 'No filters' } },
        reason: { code: 'browser_check_not_met', message: 'No filters' },
      });
    }
    expect(ordinaryFact.replyOutcome).toEqual(observed.kind === 'fulfilled' ? observed.outcome : undefined);
    if (observed.kind === 'failed' && 'runtimeIssueV1' in observed) {
      expect(ordinaryIndex.lifecycle).toBe('needs_attention');
      expect(ordinaryFact.reason).toMatchObject({ code: 'usage_limit', runtimeIssueV1: observed.runtimeIssueV1 });
    } else {
      expect(ordinaryFact.reason ?? {}).not.toHaveProperty('runtimeIssueV1');
    }
    expect(Boolean(rowFor(ordinary, 'successor', runCrypto))).toBe(valid);

    const restarted = makeKit();
    const interruptedBoundary = sessionInputBoundary({}, {
      onObserve: async () => { throw new Error('simulated_daemon_loss_after_exact_enqueue'); },
    });
    await expect(workflowDaemonProcess({ storage: restarted, sessionInput: interruptedBoundary, directory, encryption })(claim))
      .rejects.toThrow('simulated_daemon_loss_after_exact_enqueue');
    const pendingIndex = rowFor(restarted, 'first', runCrypto)!;
    const pendingFact = openRowProgress(restarted, pendingIndex, runCrypto);
    expect(pendingIndex.lifecycle).toBe('running');
    expect(rowFor(restarted, 'successor', runCrypto)).toBeUndefined();

    const observer = createWorkflowInvocationRecoveryObserver({
      credentials: { token: 'token', encryption: null }, machineId,
      observeSession: async (request) => {
        if (pendingFact.execution?.kind !== 'session') throw new Error('missing_exact_session_correspondence');
        expect(request).toMatchObject({ sessionId: pendingFact.execution.sessionId, localId: pendingFact.execution.localInputId });
        return { ok: true, sessionId, localId: request.localId, result: observed };
      },
      cancelSession: async () => { throw new Error('nonterminal_parent_must_not_cancel'); },
      actionExecutor: { execute: async () => { throw new Error('session_correspondence_must_not_use_native'); } },
    });
    await createWorkflowRunRecoveryReader({
      accountId, machineId,
      storage: { execute: async (operation, options) => operation.operation === 'recovery.list'
        ? { candidates: [{ run: restarted.run(), parentAttempt: 0 }] } : restarted.execute(operation, options) },
      resolveAccountEncryption: async () => encryption, reconcileInvocation: observer,
    })('reconnect');
    const recoveredIndex = rowFor(restarted, 'first', runCrypto)!;
    const recoveredFact = openRowProgress(restarted, recoveredIndex, runCrypto);
    expect(recoveredIndex.id).toBe(pendingIndex.id);
    expect(recoveredIndex.lifecycle).toBe(ordinaryIndex.lifecycle);
    expect(recoveredFact.execution).toEqual(pendingFact.execution);
    expect(recoveredFact.review).toBeUndefined();
    expect({ result: recoveredFact.result, usage: recoveredFact.usage, reason: recoveredFact.reason, replyOutcome: recoveredFact.replyOutcome })
      .toEqual({ result: ordinaryFact.result, usage: ordinaryFact.usage, reason: ordinaryFact.reason, replyOutcome: ordinaryFact.replyOutcome });
    expect(rowFor(restarted, 'successor', runCrypto)).toBeUndefined();

    const replacementBoundary = sessionInputBoundary({ first: observed });
    await expect(workflowDaemonProcess({ storage: restarted, sessionInput: replacementBoundary, directory, encryption })({
      ...claim, expectedRevision: restarted.run().revision,
    })).resolves.toMatchObject({ state });
    expect(replacementBoundary.enqueue.mock.calls.map(([request]) => leafLabel(request.text)))
      .toEqual(valid ? ['successor'] : []);
    expect(Boolean(rowFor(restarted, 'successor', runCrypto))).toBe(valid);
  });
});

describe('composed fresh-process reconstruction over durable rows', () => {

  it.each([
    {
      failurePolicy: 'collect_outcomes' as const,
      expected: { state: 'succeeded', completedWithFailures: true },
      terminalState: 'succeeded',
    },
    {
      failurePolicy: 'fail_stop' as const,
      expected: { state: 'interrupted', reason: 'session_input_failed' },
      terminalState: 'interrupted',
    },
  ])(
    'recomputes the same $failurePolicy outcome from persisted rows after the daemon is replaced',
    async ({ failurePolicy, expected, terminalState }) => {
      const runId = '33333333-3333-4333-8333-333333333333';
      const directory = await projectDirectory();
      const definition = fanOutDefinition(failurePolicy);
      const kit = createWorkflowRunStorageTestkit({
        runId, machineId, origin: { kind: 'direct' },
        acceptedEnvelope: await sealDirectAccepted({ runId, definition, directory }),
      });

      let markGoodObserving!: () => void;
      const goodObserving = new Promise<void>(resolve => { markGoodObserving = resolve; });
      const first = sessionInputBoundary({ bad: 'failed' }, {
        onObserve: async (label, signal) => {
          if (failurePolicy !== 'fail_stop') return;
          if (label === 'bad') await goodObserving;
          if (label === 'good') {
            if (!signal) throw new Error('Expected the branch cancellation signal');
            markGoodObserving();
            if (!signal.aborted) await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
            signal.throwIfAborted();
          }
        },
      });
      const lossy = storageLosingFirstSettlement(kit);
      const claim = {
        runId, attempt: 0, expectedRevision: kit.run().revision,
        accountCurrentness: currentness, acceptedEnvelope: kit.acceptedEnvelope()!,
      };
      await expect(workflowDaemonProcess({ storage: lossy, sessionInput: first, directory })(claim as never))
        .rejects.toThrowError('simulated_daemon_loss_before_settlement');
      expect(lossy.settlementWasLost()).toBe(true);
      expect(first.enqueue.mock.calls.map(([request]) => leafLabel(request.text)))
        .not.toContain('must-not-run');
      // Nothing about the outcome survives in this process: the parent never
      // settled and the next process starts with no materialized container.
      // Under `collect_outcomes` the container itself is durably settled, so
      // reconstruction must recompute its ordered outcomes without moving a
      // terminal row back to `running` — a transition the server's invocation
      // CAS refuses and the testkit reproduces.
      expect(kit.run().state).toBe('running');
      expect(rowFor(kit, 'fan')?.lifecycle)
        .toBe(failurePolicy === 'collect_outcomes' ? 'completed' : 'needs_attention');
      if (failurePolicy === 'fail_stop') {
        const closedSibling = kit.rows().find(({ index }) => index.parentRecordId === rowFor(kit, 'fan')?.id
          && index.memberOrdinal === '0');
        expect(closedSibling?.index.lifecycle).toBe('cancelled');
      }

      const second = sessionInputBoundary();
      const replacement = workflowDaemonProcess({ storage: kit, sessionInput: second, directory });
      await expect(replacement({ ...claim, expectedRevision: kit.run().revision } as never))
        .resolves.toMatchObject(expected);
      expect(second.enqueue).not.toHaveBeenCalled();
      expect(second.observe).not.toHaveBeenCalled();
      expect(kit.run().state).toBe(terminalState);
      expect(rowFor(kit, 'bad')?.lifecycle).toBe('failed');
      expect(rowFor(kit, 'must-not-run')).toBeUndefined();
    },
  );

  it('replaces the causal failure when retrying the cancelled sibling', async () => {
    const runId = randomUUID();
    const directory = await projectDirectory();
    const acceptedEnvelope = await sealDirectAccepted({ runId, directory, definition: fanOutDefinition('fail_stop') });
    const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
    const siblingStarted = Promise.withResolvers<void>();
    const sessionInput = sessionInputBoundary({ bad: 'failed', good: { kind: 'cancelled' } }, {
      onObserve: async (label, signal) => {
        if (label === 'bad') await siblingStarted.promise;
        if (label !== 'good') return;
        if (!signal) throw new Error('Expected the branch cancellation signal');
        siblingStarted.resolve();
        if (!signal.aborted) {
          await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
        }
      },
    });
    const coordinate = (attempt: number, input: typeof sessionInput) =>
      workflowDaemonProcess({ directory, storage, sessionInput: input })({
        runId, attempt, expectedRevision: storage.run().revision, accountCurrentness: currentness, acceptedEnvelope,
      });
    await expect(coordinate(0, sessionInput)).resolves.toMatchObject({ state: 'interrupted', reason: 'session_input_failed' });
    const sibling = rowFor(storage, 'good')!;
    const failure = rowFor(storage, 'bad')!;
    expect(sibling).toMatchObject({ lifecycle: 'cancelled' });
    expect(failure).toMatchObject({ lifecycle: 'failed' });

    const owner = createWorkflowRunActionOwner({
      resolveAccountId: async () => accountId, storage, definitions: unexpectedWorkflowDefinitions(),
      resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
      observeRecovery: async () => ({ activity: 'not_active', canReattach: false, canContinueConversation: true }),
    });
    const context = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo' } as const;
    const details = WorkflowActionOutputSchemasV1['workflow.run.invocations.get'].parse(await owner.execute({
      actionId: 'workflow.run.invocations.get', input: { runId, invocationId: sibling.id }, context,
    }));
    const retry = details.invocation.recoveryAvailability?.retry;
    if (retry?.kind !== 'available') throw new Error('Expected Retry for the cancelled sibling');
    expect(retry.causalInvocationIds).toEqual(expect.arrayContaining([sibling.id, failure.id]));
    await expect(owner.execute({ actionId: 'workflow.run.invocations.retry', context, input: {
      runId, expectedRevision: storage.run().revision, invocation: { recordId: sibling.id },
      causalInvocationIds: retry.causalInvocationIds, conversation: 'same_conversation', input: { kind: 'original' },
    } })).resolves.toMatchObject({ disposition: 'accepted', run: { state: 'queued' } });
    expect(storage.rowById(sibling.id)?.index.lifecycle).toBe('superseded');
    expect(storage.rowById(failure.id)?.index.lifecycle).toBe('superseded');

    await storage.execute({ operation: 'transition', runId, parentAttempt: 1,
      expectedRevision: storage.run().revision, state: 'claimed', checkpointEnvelope: storage.checkpointEnvelope()! });
    vi.mocked(axios.post).mockImplementation(async (url, body) => {
      const path = new URL(url, 'http://workflow-home.test').pathname;
      if (path === `/v2/sessions/${sessionId}/pending/good/withdraw` || path === `/v2/sessions/${sessionId}/pending/bad/withdraw`) {
        return { status: 200, data: { outcome: 'already_delivered' } };
      }
      return writeSessionReadiness(url, body);
    });
    vi.mocked(axios.get).mockImplementation(async url => {
      if (new URL(url, 'http://workflow-home.test').pathname === `/v2/sessions/${sessionId}/pending`) {
        return { status: 200, data: { pending: [] } };
      }
      return readSessionReadiness(url);
    });
    const replacement = sessionInputBoundary();
    await expect(coordinate(1, replacement)).resolves.toMatchObject({ state: 'succeeded' });
    const recovered = storage.rows().map(({ index }) => index).find(index =>
      openRowProgress(storage, index).previousAttemptRecordId === failure.id);
    expect(recovered).toMatchObject({ attempt: '1', lifecycle: 'completed' });
  });

  it.each([false, true])('keeps the tool refusal with the detached Workflow step (answered=%s)', async answered => {
    const runId = randomUUID();
    const directory = await projectDirectory();
    const answer = 'Draft checked separately.';
    const definition: WorkflowDefinitionV1 = {
      version: 1, inputs: [], defaults: retainedConversationDefaults(),
      blocks: [
        step('draft', {
          execution: {
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.opencode', localId: 'opencode' } },
            executionTarget: { kind: 'detached_run' }, conversation: { kind: 'fresh' },
          },
        }),
        step('publish', { input: [{ kind: 'result', producer: { blockId: 'draft', scope: { kind: 'current' } }, path: [] }] }),
      ],
    };
    const acceptedEnvelope = await sealDirectAccepted({ runId, definition, directory });
    const kit = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
    const sessionInput = sessionInputBoundary();
    const code = 'execution_run_interaction_unavailable';
    const message = 'Bash was refused. Nobody could be asked to approve it.';
    const detachedRun: NonNullable<Parameters<typeof workflowDaemonProcess>[0]['detachedRun']> = {
      buildActionContext: () => ({ surface: 'agent', authority: 'account_automation' }),
      actionExecutor: { execute: async (actionId, input) => {
        if (actionId === 'execution.run.start') {
          const { localInputId } = input as { localInputId: string };
          return { ok: true, result: { runId: localInputId, callId: 'call', sidechainId: 'sidechain' } };
        }
        if (actionId !== 'execution.run.get') throw new Error(`Unexpected detached Action ${actionId}`);
        const { runId: id } = input as { runId: string };
        return { ok: true, result: { run: {
          runId: id, callId: 'call', sidechainId: 'sidechain', intent: 'agent',
          backendTarget: { kind: 'builtInAgent', agentId: 'opencode' }, permissionMode: 'default',
          retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response', status: 'running', startedAtMs: 1,
          inputTurns: { occurrenceId: 'occurrence', last: {
            turnId: 'turn', inputIds: [id], state: answered ? 'completed' : 'failed',
            error: { code, message, refusedTool: { name: 'Bash', readOnly: false, reasonCode: code } },
            ...(answered ? { result: { kind: 'text', value: answer } } : {}),
          } },
        } } };
      } },
    };
    await workflowDaemonProcess({ directory, storage: kit, sessionInput, detachedRun })({
      runId, attempt: 0, expectedRevision: kit.run().revision, accountCurrentness: currentness, acceptedEnvelope,
    });
    const draft = rowFor(kit, 'draft')!;
    expect(draft.lifecycle).toBe(answered ? 'completed' : 'failed');
    const progress = openRowProgress(kit, draft);
    expect(progress.reason).toMatchObject({ code, message });
    if (answered) {
      expect(progress.result).toBe(answer);
      expect(rowFor(kit, 'publish')?.lifecycle).toBe('completed');
    } else {
      expect(progress).not.toHaveProperty('result');
      expect(rowFor(kit, 'publish')).toBeUndefined();
      expect(sessionInput.enqueue).not.toHaveBeenCalled();
    }
  });

  it.each([
    'parallel items', 'inner loop', 'inner group', 'parallel branch', 'failure handler', 'single step', 'resume', 'attention',
  ] as const)('settles only definitive provider failures caught above the body (%s)', async shape => {
    const runId = randomUUID();
    const directory = await projectDirectory();
    const providerIssue = {
      v: 1, code: 'opencode_provider_error', scope: 'primary_session', status: 'failed', source: 'agent_session_error',
      occurredAt: 2, agentId: 'opencode', failureCause: { phase: 'turn', failureReason: 'unknown', httpStatus: 500 },
    } as const;
    const quotaIssue = {
      v: 1, code: 'usage_limit', scope: 'primary_session', status: 'failed', source: 'usage_limit', occurredAt: 2,
      usageLimit: { v: 1, resetAtMs: null, retryAfterMs: null, quotaScope: 'account', recoverability: 'wait' },
    } as const;
    const draft = step('draft', {
      execution: {
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.opencode', localId: 'opencode' } },
        executionTarget: { kind: 'detached_run' }, conversation: { kind: 'fresh' },
      },
      result: { kind: 'json', schema: { type: 'object' } },
    });
    const innerLoop = { kind: 'loop', id: 'inner', repetition: {
      kind: 'count', count: { kind: 'literal', value: 1 },
    }, body: [draft] } as const;
    const innerGroup = { kind: 'group', id: 'inner', body: [draft] } as const;
    const body = [shape === 'inner group' ? innerGroup : shape === 'parallel items' ? draft : innerLoop, step('save')];
    const workflow = (blocks: WorkflowDefinitionV1['blocks']): WorkflowDefinitionV1 => ({
      version: 1, inputs: [], defaults: retainedConversationDefaults(), blocks,
    });
    const collector: WorkflowDefinitionV1['blocks'][number] = shape === 'parallel branch'
      ? { kind: 'parallel', id: 'variants', failurePolicy: 'collect_outcomes', branches: [
          { id: 'bad', blocks: body }, { id: 'good', blocks: [step('other')] },
        ] }
      : { kind: 'loop', id: 'variants', repetition: {
          kind: 'items', items: { kind: 'literal', value: shape === 'attention' ? [0, 1] : shape === 'parallel items' ? [0, 1, 2] : [0] },
          execution: shape === 'attention' ? 'sequential' : 'parallel', failurePolicy: 'collect_outcomes',
        }, body };
    const protectedBlock: WorkflowDefinitionV1['blocks'][number] = shape === 'failure handler'
      ? { kind: 'workflow', id: 'child', workflowRef: 'builtin:child', input: {}, onFailure: { then: 'continue', steps: [step('rescue')] } }
      : collector;
    const definition = workflow(shape === 'single step' ? [draft] : [protectedBlock, step('summary')]);
    const acceptedEnvelope = await sealDirectAccepted({ runId, definition, directory,
      ...(shape === 'failure handler' ? { readWorkflowDefinition: async () => ({ definition: workflow(body) }) } : {}),
    });
    const kit = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
    const sessionInput = sessionInputBoundary();
    const issued: string[] = [];
    const getRun = (id: string) => {
      const runtimeIssueV1 = shape === 'attention' && issued[1] === id ? quotaIssue : providerIssue;
      return {
        runId: id, callId: 'call', sidechainId: 'sidechain', intent: 'agent' as const,
        backendTarget: { kind: 'builtInAgent' as const, agentId: 'opencode' }, permissionMode: 'read_only' as const,
        retentionPolicy: 'resumable' as const, runClass: 'long_lived' as const, ioMode: 'request_response' as const,
        status: 'failed' as const, startedAtMs: 1, finishedAtMs: 2,
        inputTurns: { occurrenceId: 'occurrence', last: {
          turnId: 'turn', inputIds: [id], state: 'failed' as const,
          error: { code: runtimeIssueV1.code, message: 'Scripted panel failure', runtimeIssueV1 },
        } },
      };
    };
    const detachedRun: NonNullable<Parameters<typeof workflowDaemonProcess>[0]['detachedRun']> = {
      buildActionContext: () => ({ surface: 'agent', authority: 'account_automation' }),
      actionExecutor: { execute: async (actionId, input) => {
        if (actionId === 'execution.run.start') {
          const { localInputId } = input as { localInputId: string };
          issued.push(localInputId);
          return { ok: true, result: { runId: localInputId, callId: 'call', sidechainId: 'sidechain' } };
        }
        if (actionId !== 'execution.run.get') throw new Error(`Unexpected detached Action ${actionId}`);
        return { ok: true, result: { run: getRun((input as { runId: string }).runId) } };
      } },
    };
    const claim = { runId, attempt: 0, expectedRevision: kit.run().revision, accountCurrentness: currentness, acceptedEnvelope };
    const summary = { state: 'succeeded', completedWithFailures: true };
    if (shape === 'resume') {
      let disconnected = false;
      const severedStorage = { execute: async (...args: Parameters<typeof kit.execute>) => {
        if (disconnected) throw new Error('simulated_daemon_loss_after_item_failure');
        const [request] = args;
        const result = await kit.execute(...args);
        if (request.operation === 'invocations.fact' && request.lifecycle === 'failed') {
          const row = kit.rowById(request.invocationId);
          if (row && openRowProgress(kit, row.index).frame?.source.kind === 'item') {
            disconnected = true;
            throw new Error('simulated_daemon_loss_after_item_failure');
          }
        }
        return result;
      } };
      await expect(workflowDaemonProcess({ directory, storage: severedStorage, sessionInput, detachedRun })(claim))
        .rejects.toThrow('simulated_daemon_loss_after_item_failure');
      expect(kit.run()).toMatchObject({ state: 'running' });
      expect(rowFor(kit, 'variants')?.lifecycle).toBe('running');
      expect(rowFor(kit, 'summary')).toBeUndefined();
      await expect(workflowDaemonProcess({ directory, storage: kit, sessionInput, detachedRun })({
        ...claim, expectedRevision: kit.run().revision,
      })).resolves.toMatchObject(summary);
      expect(issued).toHaveLength(1);
    } else {
      await expect(workflowDaemonProcess({ directory, storage: kit, sessionInput, detachedRun })(claim))
        .resolves.toMatchObject(shape === 'single step' ? { state: 'interrupted', reason: providerIssue.code }
          : shape === 'attention' ? { state: 'interrupted', reason: quotaIssue.code } : summary);
    }

    const rows = kit.rows().map(({ index }) => ({ index, progress: openRowProgress(kit, index) }));
    const failures = rows.filter(({ progress }) => progress.reason?.code === providerIssue.code);
    const drafts = failures.filter(({ progress }) => progress.invocationPath.blockId === 'draft');
    expect(drafts).toHaveLength(shape === 'parallel items' ? 3 : 1);
    expect(drafts.every(({ index }) => index.lifecycle === 'failed')).toBe(true);
    if (shape === 'single step') {
      expect(kit.run()).toMatchObject({ state: 'interrupted', workflowCustodyState: 'pending' });
      return;
    }

    const expectedRows = shape === 'parallel items' ? ['item', 'item', 'item', 'step', 'step', 'step']
      : shape === 'inner group' ? ['group', 'item', 'step']
        : shape === 'parallel branch' ? ['branch', 'iteration', 'loop', 'step']
          : shape === 'failure handler' ? ['iteration', 'loop', 'step', 'workflow']
            : ['item', 'iteration', 'loop', 'step'];
    expect(failures.map(({ progress }) => progress.frame?.source.kind ?? progress.blockKind).sort()).toEqual(expectedRows);
    expect.soft(failures.filter(({ index }) => index.lifecycle !== 'failed').map(({ index, progress }) => ({
      path: progress.invocationPath, frame: progress.frame?.source.kind, lifecycle: index.lifecycle,
    }))).toEqual([]);
    expect(rowFor(kit, 'save')).toBeUndefined();
    if (shape === 'attention') {
      expect(kit.run()).toMatchObject({ state: 'interrupted', workflowCustodyState: 'pending' });
      const held = rows.find(({ progress }) => progress.blockKind === 'step' && progress.reason?.code === quotaIssue.code);
      expect(held?.index.lifecycle).toBe('needs_attention');
      expect(rows.filter(({ progress }) => progress.reason?.code === quotaIssue.code && progress.frame)
        .map(({ index }) => index.lifecycle)).toEqual(['needs_attention', 'needs_attention']);
      if (!held) throw new Error('missing quota-limited step');
      const owner = createWorkflowRunActionOwner({ resolveAccountId: async () => accountId, storage: kit,
        definitions: unexpectedWorkflowDefinitions(), resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
        observeRecovery: ({ progress }) => observeWorkflowInvocationRecoveryEvidence({ runId, progress, machineId,
          credentials: { token: 'token', encryption: null }, getRun: async ({ runId: id }) => ({ run: getRun(id) }),
        }),
      });
      const context = { surface: 'cli', authority: 'account_automation', callerPermissionMode: 'safe-yolo' } as const;
      const details = WorkflowActionOutputSchemasV1['workflow.run.invocations.get'].parse(await owner.execute({
        actionId: 'workflow.run.invocations.get', input: { runId, invocationId: held.index.id }, context,
      }));
      const retry = details.invocation.recoveryAvailability?.retry;
      expect(retry).toMatchObject({ kind: 'available', causalInvocationIds: expect.arrayContaining([held.index.id]) });
      if (retry?.kind !== 'available') throw new Error('quota-limited item must be retryable');
      expect(retry.causalInvocationIds.filter(id => failures.some(({ index }) => index.id === id))).toEqual([]);
      await expect(owner.execute({ actionId: 'workflow.run.invocations.retry', context, input: {
        runId, expectedRevision: kit.run().revision, invocation: { recordId: held.index.id },
        causalInvocationIds: retry.causalInvocationIds, conversation: 'fresh_agent', input: { kind: 'original' },
      } })).resolves.toMatchObject({ disposition: 'accepted', run: { state: 'queued' }, invocation: { attempt: '1' } });
      return;
    }
    if (shape === 'failure handler') expect(rowFor(kit, 'rescue')?.lifecycle).toBe('completed');
    if (shape === 'parallel branch') expect(rowFor(kit, 'other')?.lifecycle).toBe('completed');
    expect(rowFor(kit, 'summary')?.lifecycle).toBe('completed');
    expect(kit.run()).toMatchObject({ state: 'succeeded', workflowCustodyState: 'settled' });
  });

  it('offers the same Session after an item-selected Agent continues the preceding item', async () => {
    const runId = randomUUID();
    const directory = await projectDirectory();
    const engine = { kind: 'item', field: 'value' } as const;
    const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: { agentTarget }, roles: [
      { roleId: 'standing', name: 'Standing', runsAs: { kind: 'session' },
        engine: { agentTargetKey: buildBackendTargetKeyV2(agentTarget) }, instructions: roleInstructionsFromTextV1('Work') },
      { roleId: 'background', name: 'Background', runsAs: { kind: 'background_run', intent: 'task' },
        engine: { agentTargetKey: buildBackendTargetKeyV2({ kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } }) },
        instructions: roleInstructionsFromTextV1('Work') },
    ], blocks: [{ kind: 'loop', id: 'rounds',
      repetition: { kind: 'items', execution: 'sequential', failurePolicy: 'fail_stop',
        items: { kind: 'literal', value: [{ role: 'standing' }, { role: 'background' }] } },
      body: [
        step('continue', { execution: { conversation: { kind: 'from_step',
          producer: { blockId: 'produce', scope: { kind: 'previous_iteration', loopBlockId: 'rounds' } } } } }),
        step('produce', { execution: { engine, conversation: { kind: 'fresh' } } }),
      ],
    }] };
    const acceptedEnvelope = await sealDirectAccepted({ runId, directory, definition });
    const kit = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
    const sessionInput = sessionInputBoundary({ interrupted: 'failed' });
    let continuationCount = 0;
    sessionInput.enqueue.mockImplementation(async ({ text }) => ({
      status: 'accepted', localId: leafLabel(text) === 'continue' && ++continuationCount === 2 ? 'interrupted' : leafLabel(text),
    }));
    const credentials = { token: 'token', encryption: null };
    await workflowDaemonProcess({ directory, storage: kit, credentials, sessionInput,
      sessionStartup: async () => ({ sessionId }),
    })({ runId, attempt: 0, expectedRevision: 0, accountCurrentness: currentness, acceptedEnvelope });
    const interrupted = kit.rows().map(({ index }) => ({ index, progress: openRowProgress(kit, index) }))
      .find(({ progress }) => progress.execution?.kind === 'session' && progress.execution.localInputId === 'interrupted');
    expect(interrupted, JSON.stringify(kit.rows().map(({ index }) => {
      const progress = openRowProgress(kit, index);
      return [progress.invocationPath, index.lifecycle, progress.reason, progress.execution];
    }))).toMatchObject({ index: { lifecycle: 'failed' }, progress: { execution: { kind: 'session', sessionId } } });
    if (!interrupted) throw new Error('continued Session input did not reach the daemon');

    vi.mocked(axios.get).mockImplementation(async url => {
      const path = new URL(String(url), 'http://home.test').pathname;
      if (path.endsWith('/messages/by-local-id/interrupted')) return { status: 200, data: { message: {
        id: 'input', localId: 'interrupted', seq: 7, createdAt: 7, updatedAt: 7,
        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Work' } } },
      } } };
      if (path.endsWith('/turns')) return { status: 200, data: buildSessionTurnsProjectionV1({ sessionId, updatedAt: 12, turns: [{
        turnId: 'turn', status: 'cancelled', startedAt: 7, updatedAt: 12, terminalAt: 12,
        transcriptAnchors: { startUserMessageSeq: 7, userMessageSeqs: [7], startSeqInclusive: 7, endSeqInclusive: 12, finalAssistantMessageSeq: null },
      }] }) };
      if (path.endsWith('/messages')) return { status: 200, data: { hasMore: false, messages: [] } };
      if (path.endsWith('/pending')) return { status: 200, data: { pending: [], version: 0 } };
      return readSessionReadiness(String(url));
    });
    vi.spyOn(machineRpc, 'callExactMachineRpc').mockResolvedValue({ protocolVersion: 1,
      projection: { v: 2, generation: 1, agentsById: { claude: { id: 'claude',
        capabilities: { sessions: { open: ['resume'], delivery: ['newTurn'], cancel: true } } } } } });
    const offerInspections: unknown[] = [];
    const owner = createWorkflowRunActionOwner({ resolveAccountId: async () => accountId, storage: kit,
      definitions: unexpectedWorkflowDefinitions(), resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
      observeRecovery: ({ progress, readRetainedSessionSelection }) => observeWorkflowInvocationRecoveryEvidence({
        runId, machineId, credentials, progress, readRetainedSessionSelection,
        getRun: async () => { throw new Error('The previous item produced a Session'); },
        inspectContinuation: async (_machineId, input) => {
          offerInspections.push(input);
          return { status: 'answered', inspection: { type: 'available', protocolVersion: 1, sameSessionTransition: true } };
        },
      }),
    });
    await expect(owner.execute({ actionId: 'workflow.run.invocations.get',
      input: { runId, invocationId: interrupted.index.id }, context: { surface: 'ui', authority: 'present_user' },
    })).resolves.toMatchObject({ invocation: { recoveryAvailability: {
      continueFreshAgent: { kind: 'available' }, continueSameConversation: { kind: 'available' },
    } } });
    expect(offerInspections).toEqual([expect.objectContaining({ sessionId, selection: expect.objectContaining({ agentId: 'claude' }) })]);
  });

  it('rebinds a loop source and its durable frontier to persisted producer rows in a replacement process', async () => {
    const runId = '44444444-4444-4444-8444-444444444444';
    const directory = await projectDirectory();
    const definition: WorkflowDefinitionV1 = {
      version: 1,
      inputs: [],
      defaults: retainedConversationDefaults(),
      blocks: [
        step('seed', { result: { kind: 'json', schema: { type: 'number' } } }),
        {
          kind: 'loop',
          id: 'counted',
          repetition: {
            kind: 'count',
            count: { kind: 'result', producer: { blockId: 'seed', scope: { kind: 'current' } }, path: [] },
          },
          body: [step('work')],
        },
      ],
      finalOutput: { kind: 'result', producer: { blockId: 'counted', scope: { kind: 'current' } }, path: [] },
      observationFingerprint: { kind: 'result', producer: { blockId: 'seed', scope: { kind: 'current' } }, path: [] },
    };
    const kit = createWorkflowRunStorageTestkit({
      runId, machineId, origin: { kind: 'direct' },
      acceptedEnvelope: await sealDirectAccepted({ runId, definition, directory }),
    });
    const seeded = sessionInputBoundary();
    // `seed` declares a numeric result contract, so the Session leaf must
    // return the exact decodable text the loop count resolves from.
    seeded.observe.mockImplementation(async (request: Readonly<{ localId: string }>) => ({
      ok: true as const, sessionId, localId: request.localId,
      result: { kind: 'final_text' as const, text: request.localId === 'seed' ? '3' : request.localId },
    }));
    // Lose the daemon between the loop's three iterations: `seed` and the first
    // `work` are durable, the loop frontier has advanced, and nothing about
    // the resolved count or the previous iteration survives in memory.
    let settled = 0;
    let crashed = false;
    const lossy = {
      execute: async (operation: WorkflowRunStorageTestkitOperation, options?: Readonly<{ signal?: AbortSignal }>) => {
        if (String(operation.operation) === 'invocations.admit' && settled >= 2 && !crashed) {
          crashed = true;
          throw new Error('simulated_daemon_loss_mid_loop');
        }
        const result = await kit.execute(operation, options);
        if (String(operation.operation) === 'invocations.fact' && String(operation.lifecycle) === 'completed') settled += 1;
        return result;
      },
    };
    const claim = {
      runId, attempt: 0, expectedRevision: kit.run().revision,
      accountCurrentness: currentness, acceptedEnvelope: kit.acceptedEnvelope()!,
    };
    await expect(workflowDaemonProcess({ storage: lossy, sessionInput: seeded, directory })(claim as never))
      .rejects.toThrowError('simulated_daemon_loss_mid_loop');
    expect(seeded.enqueue.mock.calls.map(([request]) => leafLabel(request.text))).toEqual(['seed', 'work']);
    const loopRow = rowFor(kit, 'counted');
    expect(openRowProgress(kit, loopRow!).container).toMatchObject({
      kind: 'loop', mode: 'count', count: '3', nextMemberIndex: '1',
    });

    const replacement = sessionInputBoundary();
    const result = await workflowDaemonProcess({ storage: kit, sessionInput: replacement, directory })({
      ...claim, expectedRevision: kit.run().revision,
    });
    const { settledTerminalCustody, ...durableOutcome } = result;
    expect(settledTerminalCustody).toBe(true);
    const output = [{ work: 'work' }, { work: 'work' }, { work: 'work' }];
    expect(durableOutcome).toMatchObject({
      state: 'succeeded',
      finalOutput: output,
      finalResult: { result: { kind: 'json', value: output }, producerInvocation: { recordId: loopRow!.id } },
      observationFingerprint: 3,
    });
    // The replacement resolves the count from the persisted `seed` row rather
    // than a rescanned name, replays nothing, and runs only iteration one.
    expect(replacement.enqueue.mock.calls.map(([request]) => leafLabel(request.text))).toEqual(['work', 'work']);
    expect(kit.run().state).toBe('succeeded');

    const committed = await kit.execute({ operation: 'get', runId });
    const completedRestart = sessionInputBoundary();
    await expect(workflowDaemonProcess({ storage: kit, sessionInput: completedRestart, directory })({
      ...claim, expectedRevision: kit.run().revision,
    })).resolves.toEqual(durableOutcome);
    expect(completedRestart.enqueue).not.toHaveBeenCalled();
    await expect(kit.execute({ operation: 'get', runId })).resolves.toEqual(committed);
  });

  it('keeps evaluate-loop body edits open and reconstructs evaluator outcomes without replaying turns', async () => {
    const runId = '55555555-5555-4555-8555-555555555555';
    const directory = await projectDirectory();
    const definition: WorkflowDefinitionV1 = {
      version: 1,
      inputs: [],
      defaults: retainedConversationDefaults(),
      blocks: [{
        kind: 'loop', id: 'judged',
        repetition: {
          kind: 'evaluate', maxIterations: 3, history: 'all',
          evaluator: step('evaluate', {
            result: { kind: 'decision', decisions: ['continue', 'stop'] },
          }),
        },
        body: [step('body')],
      }],
    };
    const kit = createWorkflowRunStorageTestkit({
      runId, machineId, origin: { kind: 'direct' },
      acceptedEnvelope: await sealDirectAccepted({ runId, definition, directory }),
    });
    const first = sessionInputBoundary();
    let submitRevision: ((input: WorkflowRunRevisionAdmittedSubmissionV1) => Promise<WorkflowRunUpdateResultV1>) | undefined;
    const owner = createWorkflowRunActionOwner({
      resolveAccountId: async () => accountId, definitions: unexpectedWorkflowDefinitions(),
      resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
      storage: { ...kit, execute: async (...args: Parameters<typeof kit.execute>) => {
        const [operation] = args;
        if (operation.operation !== 'run-revisions.submit') return await kit.execute(...args);
        if (!submitRevision) throw new Error('Coordinator has not registered for Run edits');
        return await submitRevision({ ...WorkflowRunRevisionSubmissionV1Schema.parse({
          runId: operation.runId, requestId: operation.requestId, revisionRecord: operation.revisionRecord,
        }), editorAccountId: accountId, editedAtMs: 42 });
      } },
    });
    const context = { surface: 'ui', authority: 'present_user', callerPermissionMode: authorization.admittedPermissionCeiling,
      externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory } } } as const;
    const reviseBody = async () => {
      const { editor } = await owner.execute({
        actionId: 'workflow.run.get', input: { runId, includeEditableSteps: true, includeUsage: false }, context,
      });
      if (editor?.kind !== 'available') throw new Error(`Run editor is unavailable: ${editor?.reason ?? 'missing'}`);
      expect(editor.steps).toContainEqual(expect.objectContaining({
        blockId: 'body', remainingPieces: null, fields: expect.arrayContaining(['timeLimit']),
      }));
      const blocks = editor.definition.blocks.map(block => block.kind === 'loop' ? { ...block,
        body: block.body.map(member => member.kind === 'step' ? { ...member, timeoutMs: 10_000 } : member),
      } : block);
      await expect(owner.execute({ actionId: 'workflow.run.update', context,
        input: { runId, requestId: 'edit-next-body', expectedRevision: editor.revision, definition: { ...editor.definition, blocks } },
      })).resolves.toEqual({ kind: 'accepted', revision: 1 });
    };
    let bodyObservations = 0;
    first.observe.mockImplementation(async (request: Readonly<{ localId: string }>) => {
      if (request.localId === 'body') {
        bodyObservations += 1;
        if (bodyObservations === 2) await reviseBody();
        if (bodyObservations === 3) throw new Error('simulated_daemon_loss_before_third_evaluator');
        return {
          ok: true as const, sessionId, localId: request.localId,
          result: { kind: 'final_text' as const, text: 'body-result' },
        };
      }
      return {
        ok: true as const, sessionId, localId: request.localId,
        result: { kind: 'final_text' as const, text: JSON.stringify('continue') },
      };
    });
    const claim = {
      runId, attempt: 0, expectedRevision: kit.run().revision,
      accountCurrentness: currentness, acceptedEnvelope: kit.acceptedEnvelope()!,
    };
    await expect(workflowDaemonProcess({ storage: kit, sessionInput: first, directory })({
      ...claim, registerRunRevisionSubmission: submit => { submitRevision = submit; },
    })).rejects.toThrowError('simulated_daemon_loss_before_third_evaluator');

    const replacement = sessionInputBoundary();
    replacement.observe.mockImplementation(async (request: Readonly<{ localId: string }>) => ({
      ok: true as const, sessionId, localId: request.localId,
      result: {
        kind: 'final_text' as const,
        text: request.localId === 'evaluate' ? JSON.stringify('stop') : 'body-result',
      },
    }));
    await expect(workflowDaemonProcess({ storage: kit, sessionInput: replacement, directory })({
      ...claim, expectedRevision: kit.run().revision,
    } as never)).resolves.toMatchObject({ state: 'succeeded' });

    const evaluatorInputs = kit.rows()
      .map(({ index }) => openRowProgress(kit, index))
      .filter((progress) => progress.invocationPath.blockId === 'evaluate')
      .sort((left, right) => {
        const leftIndex = left.invocationPath.scope.find((part) => part.kind === 'iteration')?.index ?? 0;
        const rightIndex = right.invocationPath.scope.find((part) => part.kind === 'iteration')?.index ?? 0;
        return leftIndex - rightIndex;
      })
      .map((progress) => isWorkflowJsonObject(progress.input) && Array.isArray(progress.input.input)
        ? progress.input.input
        : []);
    expect(evaluatorInputs).toEqual([
      [],
      [{ kind: 'evaluation_history', evaluations: ['continue'] }],
      [{ kind: 'evaluation_history', evaluations: ['continue', 'continue'] }],
    ]);

    const completedRestart = sessionInputBoundary();
    await expect(workflowDaemonProcess({ storage: kit, sessionInput: completedRestart, directory })({
      ...claim, expectedRevision: kit.run().revision,
    } as never)).resolves.toMatchObject({ state: 'succeeded' });
    expect(completedRestart.enqueue).not.toHaveBeenCalled();
  });
});

describe('composed off-page child attention discovery', () => {
  it('finds a nested attention row beyond the first page and opens its private progress at the Action host', async () => {
    const runId = '88888888-8888-4888-8888-888888888888';
    const directory = await projectDirectory();
    const definition: WorkflowDefinitionV1 = {
      version: 1,
      inputs: [],
      defaults: retainedConversationDefaults(),
      blocks: [
        step('opening'),
        {
          kind: 'parallel',
          id: 'fan',
          failurePolicy: 'collect_outcomes',
          branches: [{ id: 'stuck', blocks: [step('awaiting-human')] }],
        },
      ],
    };
    const kit = createWorkflowRunStorageTestkit({
      runId, machineId, origin: { kind: 'direct' },
      acceptedEnvelope: await sealDirectAccepted({ runId, definition, directory }),
      // One row per page, so the nested attention row cannot be on page one.
      invocationPageSize: 1,
    });
    const lossy = storageLosingFirstSettlement(kit);
    await expect(workflowDaemonProcess({
      storage: lossy,
      sessionInput: sessionInputBoundary({ 'awaiting-human': 'needs_attention' }),
      directory,
    })({
      runId, attempt: 0, expectedRevision: kit.run().revision,
      accountCurrentness: currentness, acceptedEnvelope: kit.acceptedEnvelope()!,
    } as never)).rejects.toThrowError('simulated_daemon_loss_before_settlement');
    // The parent never settled, so the actionable child row — not a parent
    // state — is the only attention signal available to an observer.
    expect(kit.run().state).toBe('running');

    const runOwner = createWorkflowRunActionOwner({
      resolveAccountId: async () => accountId,
      storage: kit,
      definitions: { get: vi.fn() },
      resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
      prepareWorkspace: async () => ({
        ok: true,
        workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory } },
      }),
    });
    const workflowActions = createWorkflowActionExecutor({
      isWorkflowFeatureEnabled: async () => true,
      definitions: unexpectedWorkflowDefinitions(),
      runs: runOwner,
    });
    const context = { surface: 'rpc' as const, authority: 'account_automation' as const };
    const invoke = async (actionId: string, input: unknown) => await workflowActions({ actionId, input, context } as never);

    type InvocationDetail = Readonly<{
      invocation: Readonly<{ progress: Readonly<{ invocationPath: Readonly<{ blockId: string; scope: readonly unknown[] }> }> }>;
    }>;
    let cursor: string | undefined;
    let pages = 0;
    let attentionPage = 0;
    let attention: InvocationDetail | undefined;
    do {
      const page = await invoke('workflow.run.invocations.list', {
        runId, lifecycles: ['waiting_for_approval', 'needs_attention', 'cancel_requested', 'outcome_uncertain'],
        ...(cursor ? { cursor } : {}),
      }) as Readonly<{ invocations: readonly WorkflowRunInvocationIndexV1[]; nextCursor?: string }>;
      pages += 1;
      for (const index of page.invocations) {
        // Exact private detail is opened only at the authorized Action host;
        // the server page carries structural index columns alone.
        const detail = await invoke('workflow.run.invocations.get', { runId, invocationId: index.id }) as InvocationDetail;
        if (detail.invocation.progress.invocationPath.blockId !== 'awaiting-human') continue;
        attention = detail;
        attentionPage = pages;
      }
      cursor = page.nextCursor;
    } while (cursor && !attention);
    expect(attention).toBeDefined();
    expect(attentionPage).toBeGreaterThan(1);
    expect(attention!.invocation.progress.invocationPath).toMatchObject({
      blockId: 'awaiting-human',
      scope: [{ kind: 'branch', blockId: 'fan', branchId: 'stuck' }],
    });

    // The server's indexed actionable predicate is owned and proven by
    // `workflowRunService.integration.spec.ts`; this asserts the composed CLI
    // path surfaces it instead of waiting out the caller's deadline.
    await expect(invoke('workflow.run.wait', { runId, timeoutSeconds: 1 }))
      .resolves.toMatchObject({ observation: 'needs_attention' });
  });
});
