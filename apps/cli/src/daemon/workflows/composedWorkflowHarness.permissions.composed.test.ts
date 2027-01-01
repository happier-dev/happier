import './composedWorkflowHarnessCases.composed.testkit';
import { accountId, agentTarget, authorization, configureNativeWorkflowAgent, currentness, installedNativeWorkflowFixture, leafLabel, machineId, openRowProgress, projectDirectory, retainedConversationDefaults, rowFor, sealDirectAccepted, sessionInputBoundary, step, unexpectedWorkflowDefinitions, workflowDaemonProcess } from './composedWorkflowHarness.composed.testkit';
import { CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1, emptyConnectedAccountCatalogRecordV1 } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import { WORKFLOW_RUN_STORAGE_HTTP_PATH } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { createFixtureConversationOpener } from '@/testkit/backends/createFixtureConversationOpener';
import { createTestWorkflowCoordinator as createWorkflowCoordinator } from './workflowCoordinator.testkit';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { ActionsSettingsV1Schema, getActionSpec, WorkflowActionOutputSchemasV1, type WorkflowDefinitionV1 } from '@happier-dev/protocol';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { SavedHttpHomeUnavailableError } from '@/api/client/savedHttpHomeAnswer';
import { deriveExecutionRunIdFromActionRequestId } from '@/agent/runtime/bridges/executionRun/startExecutionRun';
import { buildWorkflowActionContext } from './daemonRuntime';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { projectWorkflowPermissionRequests } from '../../../../../apps/ui/sources/components/workflows/run/workflowPermissionRequests';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { createWorkflowRunActionOwner } from '@/session/actions/workflowRunActions';
import { definePlugin } from '@happier-dev/plugin-sdk';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import type { RpcActionExecutor } from '@/rpc/handlers/_actionDispatchAdapter';
import { ExecutionRunGetResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { WORKFLOW_CANCEL_REQUESTED_ABORT_REASON, WorkflowRuntimeInterruption } from './coordinator';
import { createInMemoryWorkflowCoordinatorStore } from './workflowCoordinator.testkit';
import { readHeldWorkflowStepInteraction } from './heldStepInteraction';
import { isWorkflowJsonObject } from './input';
import { createWorkflowSessionStepExecutor } from './sessionStepExecutor';
import { observeWorkflowInvocationRecoveryEvidence } from './invocationRecoveryObserver';
import { reloadConfiguration } from '@/configuration';
import { createWorkflowRunStorageTestkit, type WorkflowRunStorageTestkitOperation } from './workflowRunStorage.testkit';


it.each(['before-native-admission', 'active', 'allowed'] as const)('persists a delayed native permission through the exact Workflow input after a reclaim or an Ask (%s)', async phase => {
  const native = await installedNativeWorkflowFixture();
  const { directory, machineId, accountId, credentials, executor } = native;
  const runId = '41414141-4141-4141-8141-414141414163';
  const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {
    ...retainedConversationDefaults(), permissionMode: 'default',
    agentTarget: { kind: 'agent', identity: { pluginId: 'acme.permission-reclaim', localId: 'default' } } },
    blocks: [step('judge', { execution: { executionTarget: { kind: 'detached_run' }, conversation: { kind: 'fresh' } } })] };
  const acceptedEnvelope = await sealDirectAccepted({ runId, definition, directory, machineId, accountId,
    authenticatedStarterV1: { requestRef: 'allowed-start', requester: { serverId: 'server-1', accountId } } });
  const kit = createWorkflowRunStorageTestkit({ runId, machineId, accountId, state: 'claimed', origin: { kind: 'direct' }, acceptedEnvelope });
  let currentAttempt = 1;
  let permissionPersisted!: (requestId: string) => void;
  const persistedPermission = new Promise<string>(resolve => { permissionPersisted = resolve; });
  const refusedWrites: Array<Readonly<{ operation: string; parentAttempt: number; currentAttempt: number }>> = [];
  const storage = { execute: async (operation: WorkflowRunStorageTestkitOperation) => {
    if ('parentAttempt' in operation && operation.parentAttempt !== currentAttempt) {
      refusedWrites.push({ operation: String(operation.operation), parentAttempt: Number(operation.parentAttempt), currentAttempt });
      throw Object.assign(new Error('currentness_conflict'), { response: { status: 409, data: { error: 'currentness_conflict' } } });
    }
    const result = await kit.execute(operation);
    const judge = rowFor(kit, 'judge');
    const interaction = judge ? openRowProgress(kit, judge).interaction : undefined;
    if ((currentAttempt === 2 || phase === 'allowed') && isWorkflowJsonObject(interaction) && isWorkflowJsonObject(interaction.requests)) {
      const requestId = Object.keys(interaction.requests)[0];
      if (requestId) permissionPersisted(requestId);
    }
    return result;
  } };
  let releaseProvision!: () => void;
  const provision = new Promise<void>(resolve => { releaseProvision = resolve; });
  let nativeContext: import('@happier-dev/plugin-sdk/agents/runtime').AgentExecutionRunRuntimeContextV1 | undefined;
  let nativeReady!: () => void;
  const nativeOpened = new Promise<void>(resolve => { nativeReady = resolve; });
  let finishNative!: () => void;
  let nativeOpens = 0;
  const agentRuntime: import('@happier-dev/plugin-sdk/agents/runtime').AgentRuntime = {
    sessions: {
      open: createFixtureConversationOpener(async (_request, context) => {
        nativeOpens++;
        await provision;
        nativeContext = context;
        let listener: ((event: import('@happier-dev/plugin-sdk/agents/runtime').AgentExecutionRunConversationEventV1) => void) | undefined;
        return {
          async send({ delivery, inputIds }) {
            const { turnId } = delivery;
            listener?.({ kind: 'input-accepted', inputIds, delivery });
            listener?.({ kind: 'turn-start', turnId, startedBy: 'host' });
            finishNative = () => {
              listener?.({ kind: 'message-delta', turnId, channel: 'assistant', text: 'done' });
              listener?.({ kind: 'turn-complete', turnId });
            };
            nativeReady();
            return { status: 'admitted' };
          },
          async cancel({ turnId, reason }) {
            listener?.({ kind: 'turn-cancelled', turnId, cause: reason });
            return { status: 'requested', turnId };
          },
          watch(next) { listener = next; return { dispose() { listener = undefined; } }; },
          async dispose() {},
        };
      }),
    },
  };
  const plugin = definePlugin({ id: 'acme.permission-reclaim', version: '1.0.0', entrypoints: { daemon: './daemon.mjs' }, agents: {
    default: { declaration: { title: 'Permission reclaim fixture', runtime: { kind: 'custom' }, primary: 'sessions',
      capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true, workspaceWrites: 'deny', executionRunContext: { versions: [1] } } } },
      factory: async () => agentRuntime,
      sessionRunnerFactory: { module: './agent.mjs', export: 'createRuntime', runtimeApiVersion: 1 } },
  } });
  const { readCurrentContributionRegistry } = await import('@/agent/catalog/snapshot');
  const { resolveExecutablePluginRuntimeRegistry } = await import('@/plugins/runtime/resolveExecutablePluginRuntimeRegistry');
  const baselineContributes = readCurrentContributionRegistry();
  const admitted = await createAuthoredAdmittedPluginRuntimeFixture({ happyHomeDir: directory, controller: pluginReloadController,
    plugins: [{ manifest: plugin.manifest,
    files: { 'agent.mjs': 'let create; export function configure(callback) { create = callback; } export function createRuntime() { return create(); }',
      'daemon.mjs': `import * as leaf from './agent.mjs';
        export function configure(callback) { leaf.configure(callback); return { activate }; }
        export function activate(api) { api.agents.register('default', leaf.createRuntime, {
          sessionRunnerFactory: { module: './agent.mjs', export: 'createRuntime', runtimeApiVersion: 1 } }); }` },
    // Physical registration and native factory stay real; only the external
    // public SDK Agent implementation and its loading lifetime are supplied.
    instantiateCommittedModule(module) {
      return configureNativeWorkflowAgent(module, agentRuntime);
    },
  }] });
  onTestFinished(async () => {
    await admitted.dispose();
    await pluginReloadController.adoptPreparedRuntimeRegistry({
      registry: await resolveExecutablePluginRuntimeRegistry({ contributes: baselineContributes, pluginIds: [] }),
      changedPluginIds: ['acme.permission-reclaim'], runningSessionDisposition: 'retainRunningSessions',
    });
  });
  expect(admitted.registry.pluginDiagnosticsByPluginId['acme.permission-reclaim'] ?? []).toEqual([]);
  let firstWaiting!: () => void;
  let reclaimedWaiting!: () => void;
  const firstObservation = new Promise<void>(resolve => { firstWaiting = resolve; });
  const reclaimedObservation = new Promise<void>(resolve => { reclaimedWaiting = resolve; });
  let waitCount = 0;
  let latestContext: Parameters<typeof executor.execute>[2];
  const detachedRun: NonNullable<Parameters<typeof workflowDaemonProcess>[0]['detachedRun']> = {
    // The private daemon ingress authenticates this root before stamping detached work.
    buildActionContext: () => ({ surface: 'agent', authority: 'account_automation', authenticatedLocalRootCustody: native.localRootCustody }),
    actionExecutor: { execute: (actionId, input, context) => {
      latestContext = context;
      const waiting = executor.execute(actionId, input, context);
      if (actionId === 'execution.run.get') {
        if (++waitCount === 1) firstWaiting();
        else reclaimedWaiting();
      }
      return waiting;
    } },
  };
  if (phase === 'allowed') {
    const { permissionAnswered } = await runAllowedFirstMessage();
    expect(permissionAnswered).toMatchObject({ kind: 'approval', status: 'approved' });
    expect(rowFor(kit, 'judge')).toMatchObject({ lifecycle: 'completed' });
    expect(nativeOpens).toBe(1);
    return;
  }
  /** The person allows the step's first message; the approval replay starts the Agent, which asks before the step looks. */
  async function runAllowedFirstMessage() {
    let approval: ReturnType<typeof ApprovalRequestV2Schema.parse> | undefined;
    let asking: Parameters<typeof executor.execute>[2];
    let permissionAnswered: unknown;
    // Artifact persistence and the installed Machine transport are the boundaries; asking, deciding and replaying are real.
    const owner = createActionExecutor({ ...createUnavailableActionTransportDeps(),
      approvalsCreate: async ({ request }) => { approval = ApprovalRequestV2Schema.parse(request); return { artifactId: 'first-message' }; },
      approvalsGet: async () => approval ?? null,
      approvalsUpdate: async ({ request }) => { approval = ApprovalRequestV2Schema.parse(request); return { ok: true }; },
      isApprovalExecutionOriginCurrent: async () => true,
      executionRunCheckProtocolV2: async () => ({ ok: true, exactMachineId: machineId }),
      executionRunStart: async (_sessionId, request, options) => {
        expect(options?.permissionRequestStore).toBeUndefined();
        const { executionRunPermissionRequestStore: _store, executionRunWorkflowObservationSink: _sink, ...replay } = asking!;
        const started = await executor.execute('execution.run.start', request, { ...replay, actionsSettings: undefined,
          ...readHeldWorkflowStepInteraction({ executionRunWorkflowRunId: options?.workflowRunId, actionRequestId: options?.actionRequestId }) });
        if (!started.ok) throw new Error(JSON.stringify(started));
        return started.result;
      } } as Parameters<typeof createActionExecutor>[0]);
    const runWorkflow = workflowDaemonProcess({ directory, machineId, accountId, credentials, storage,
      detachedRun: { buildActionContext: execution => ({ ...buildWorkflowActionContext(execution), serverId: 'server-1', runtimeAccountId: accountId,
          authenticatedLocalRootCustody: native.localRootCustody,
          actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, actions: { 'execution.run.start': { approvalRequiredSurfaces: ['agent'] } } }) }),
        actionExecutor: { execute: (actionId, input, context) => {
          if (actionId === 'execution.run.start') { asking = context; return owner.execute(actionId, input, context); }
          return actionId === 'approval.request.get' ? owner.execute(actionId, input, context) : executor.execute(actionId, input, context);
        } } },
      action: { executor: { execute: async () => { throw new Error('No Action step runs here'); } }, buildContext: () => { throw new Error('No Action step runs here'); },
        observeApproval: async ({ artifactId }) => {
          releaseProvision();
          expect(await owner.execute('approval.request.decide', { artifactId, decision: 'approve' }, { surface: 'ui', authority: 'present_user',
            serverId: 'server-1', runtimeAccountId: accountId, actionCaller: { kind: 'host' }, actionRequestId: 'allow' })).toMatchObject({ ok: true });
          await nativeOpened;
          const asked = nativeContext!.services.interactions.requestApproval({ kind: 'approval', title: 'Allow read-only inspection?',
            subject: { kind: 'tool', name: 'Bash', input: { command: 'pwd' } } });
          void asked.catch(() => undefined);
          const requestId = await Promise.race([persistedPermission, asked.then(result => {
            throw new Error(`The Agent's question never reached the person: ${JSON.stringify(result)}`);
          })]);
          // The Agent is still answering when the step goes on.
          void (async () => {
            const execution = await vi.waitFor(() => {
              const current = openRowProgress(kit, rowFor(kit, 'judge')!).execution;
              if (current?.kind !== 'detached_run') throw new Error('The step has not gone on yet');
              return current;
            });
            await native.rpc.invokeLocal(RPC_METHODS.DAEMON_EXECUTION_RUN_PERMISSION_RESPOND,
              { runId: execution.runId, requestId, approved: true }, { rpcContext: native.rpcContext });
            permissionAnswered = await asked;
            finishNative();
          })();
          return { ok: true, result: null };
        } } as never });
    await expect(runWorkflow({ runId, attempt: 1, expectedRevision: 0, accountCurrentness: currentness, acceptedEnvelope }))
      .resolves.toMatchObject({ state: 'succeeded' });
    return { permissionAnswered };
  }
  const interrupted = new AbortController();
  const claim = { runId, attempt: 1, expectedRevision: 0, accountCurrentness: currentness, acceptedEnvelope };
  const first = workflowDaemonProcess({ directory, machineId, accountId, credentials, storage, detachedRun })({ ...claim, signal: interrupted.signal });
  void first.catch(() => undefined);
  let reclaimed: ReturnType<ReturnType<typeof workflowDaemonProcess>> | undefined;
  const reclaimAbort = new AbortController();
  try {
    if (phase === 'active') releaseProvision();
    await Promise.race([firstObservation, first.then(result => {
      throw new Error(`Workflow settled before exact input observation: ${JSON.stringify(result)}`);
    })]);
    const judge = rowFor(kit, 'judge')!;
    const execution = openRowProgress(kit, judge).execution;
    if (execution?.kind !== 'detached_run') throw new Error('Missing exact detached input');
    const nativeRunId = execution.runId;
    if (phase === 'active') await Promise.race([nativeOpened, first.then(result => {
      throw new Error(`Workflow settled before the native turn started: ${JSON.stringify(result)}`);
    })]);
    currentAttempt = 2;
    interrupted.abort(new WorkflowRuntimeInterruption());
    await expect(first).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
    reclaimed = workflowDaemonProcess({ directory, machineId, accountId, credentials, storage, detachedRun })({ ...claim,
      attempt: 2, expectedRevision: kit.run().revision, signal: reclaimAbort.signal });
    void reclaimed.catch(() => undefined);
    await Promise.race([reclaimedObservation, reclaimed.then(result => {
      throw new Error(`Reclaimed Workflow settled before exact input observation: ${JSON.stringify(result)}`);
    })]);
    const context = latestContext;
    if (!context?.actionCaller || context.actionCaller.kind !== 'workflowRun') throw new Error('Missing current Workflow context');
    // Settled observations deliberately accept a rebind without changing a
    // native target. Scope-mismatch controls require an active native Run.
    expect(ExecutionRunGetResponseSchema.parse(await native.rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_GET,
      { runId: nativeRunId }, { rpcContext: native.rpcContext })).run.status).toBe('running');
    const { AgentStateRequestStore } = await import('@/agent/permissions/agentStateRequestStore');
    const foreignStore = new AgentStateRequestStore({ logPrefix: '[foreign invocation]', target: {
      scopeId: 'foreign-invocation', readState: () => ({}), updateState: () => { throw new Error('Foreign scope was mutated'); },
    } });
    for (const mismatch of [
      { inputId: 'foreign-input', context },
      { inputId: execution.localInputId, context: { ...context,
        actionCaller: { ...context.actionCaller, runId: 'foreign-workflow' } } },
      { inputId: execution.localInputId, context: { ...context, executionRunPermissionRequestStore: foreignStore } },
    ]) {
      await expect(executor.execute('execution.run.get', { sessionId: null, runId: nativeRunId,
        waitForInputId: mismatch.inputId }, mismatch.context)).resolves.toMatchObject({ ok: false,
        errorCode: 'execution_run_invalid_action_input' });
    }
    releaseProvision();
    await nativeOpened;
    const approval = nativeContext!.services.interactions.requestApproval({ kind: 'approval', title: 'Allow read-only inspection?',
      subject: { kind: 'tool', name: 'Bash', input: { command: 'pwd' } } });
    void approval.catch(() => undefined);
    const requestId = await Promise.race([persistedPermission, approval.then(result => {
      throw new Error(`Native interaction settled before its prompt persisted: ${JSON.stringify({ result, refusedWrites })}`);
    })]);
    expect(projectWorkflowPermissionRequests(openRowProgress(kit, rowFor(kit, 'judge')!)))
      .toMatchObject([{ requestId, tool: 'Bash' }]);
    const readRun = async (includeStructured: boolean) => ExecutionRunGetResponseSchema.parse(
      await native.rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_GET,
        { runId: nativeRunId, includeStructured }, { rpcContext: native.rpcContext }));
    expect(await readRun(false)).not.toHaveProperty('permissionOffers');
    expect((await readRun(true)).permissionOffers).toEqual([
      { requestId, tool: 'Bash', arguments: { command: 'pwd' }, createdAt: expect.any(Number) },
    ]);
    await expect(native.rpc.invokeLocal(RPC_METHODS.DAEMON_EXECUTION_RUN_PERMISSION_RESPOND,
      { runId: nativeRunId, requestId, approved: true }, { rpcContext: native.rpcContext })).resolves.toEqual({ ok: true });
    await expect(approval).resolves.toMatchObject({ kind: 'approval', status: 'approved' });
    expect(projectWorkflowPermissionRequests(openRowProgress(kit, rowFor(kit, 'judge')!))).toEqual([]);
    finishNative();
    await expect(reclaimed).resolves.toMatchObject({ state: 'succeeded' });
    expect(rowFor(kit, 'judge')).toMatchObject({ id: judge.id, lifecycle: 'completed' });
    expect(nativeOpens).toBe(1);
    expect(refusedWrites).toEqual([]);
  } finally {
    releaseProvision(); interrupted.abort(new WorkflowRuntimeInterruption()); reclaimAbort.abort(new WorkflowRuntimeInterruption());
    const execution = rowFor(kit, 'judge') ? openRowProgress(kit, rowFor(kit, 'judge')!).execution : undefined;
    if (execution?.kind === 'detached_run') await native.rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_STOP,
      { runId: execution.runId }, { rpcContext: native.rpcContext });
    await first.catch(() => undefined); await reclaimed?.catch(() => undefined);
    vi.unstubAllEnvs(); reloadConfiguration();
  }
});

it.each([
  'person stops the Run', 'person stops the turn', 'person stops the Run then the computer restarts',
  'person stops the turn then the computer restarts', 'agent stops the Run',
  'person stops the Run then stops the Workflow', 'person stops the Workflow then stops the Run',
  'person stops a mapped Run',
  'computer stops', 'Home disconnects', 'Home returns before Stop', 'Home withdraws access', 'Workflow record is deleted',
  'first input waits for Home', 'second input waits for Home', 'computer restarts while the second input waits for Home',
  'person stops while the second input waits for Home', 'connection is refused during second launch',
  'purpose Account is missing at second launch', 'purpose sign-in has ended at second launch',
  'purpose access has been withdrawn at second launch', 'purpose access is withdrawn during second launch wait',
] as const)('settles a detached Workflow step when the %s', async interruption => {
  const homeDisconnects = interruption === 'Home disconnects' || interruption === 'Home returns before Stop';
  const homeWithdrawsAccess = interruption === 'Home withdraws access';
  const workflowRecordIsDeleted = interruption === 'Workflow record is deleted';
  const homeRefuses = homeWithdrawsAccess || workflowRecordIsDeleted;
  const refusalStatus = interruption === 'purpose Account is missing at second launch' ? 404
    : interruption === 'purpose sign-in has ended at second launch' ? 401
    : interruption === 'purpose access has been withdrawn at second launch'
      || interruption === 'purpose access is withdrawn during second launch wait' ? 403 : undefined;
  const withdrawalDuringWait = interruption === 'purpose access is withdrawn during second launch wait';
  const refusedConnection = interruption === 'connection is refused during second launch';
  const launchOutage = interruption.endsWith('waits for Home') || refusedConnection || refusalStatus !== undefined;
  const inputsBeforeOutage = interruption === 'first input waits for Home' ? 0 : 1;
  const personStopsChild = interruption.startsWith('person stops') && !launchOutage;
  const agentStopsChild = interruption === 'agent stops the Run';
  const restartAfterStop = personStopsChild && interruption.endsWith('computer restarts');
  const stopWorkflow = personStopsChild && interruption.includes('stops the Workflow');
  const mapRows = interruption === 'person stops a mapped Run';
  const delivered: string[] = [];
  const rejectedCatalogRead = Promise.withResolvers<void>();
  let catalogOnline = !launchOutage;
  let gatewayReplies = 0;
  let refusalReplies = 0;
  const native = await installedNativeWorkflowFixture(launchOutage ? async url => {
    const purposePath = CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1 + '/purposes';
    if (new URL(url).pathname !== purposePath) return undefined;
    if (delivered.length >= inputsBeforeOutage) {
      if (refusalStatus !== undefined && (!withdrawalDuringWait || catalogOnline)) {
        refusalReplies++;
        const error = refusalStatus === 401 ? 'unauthorized' : refusalStatus === 403 ? 'forbidden' : 'account_not_found';
        return { status: refusalStatus, data: { error } };
      }
      if (!catalogOnline) {
        gatewayReplies++;
        rejectedCatalogRead.resolve();
        if (refusedConnection) throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
        return { status: 503, data: 'Gateway unavailable' };
      }
    }
    return { status: 200, data: { status: 'present', revision: 1,
      content: { t: 'plain', v: emptyConnectedAccountCatalogRecordV1('purposes') } } };
  } : undefined);
  const { directory, machineId, accountId, credentials, rpcContext } = native;
  const pluginId = 'acme.workflow-background-restart';
  const runId = randomUUID();
  const runStep = (id: string) => step(id, {
    execution: { executionTarget: { kind: 'detached_run' }, conversation: { kind: 'fresh' } },
  });
  const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {
    permissionMode: 'default', agentTarget: { kind: 'agent', identity: { pluginId, localId: 'default' } },
  }, blocks: mapRows ? [{
    kind: 'loop', id: 'group', body: [runStep('background')],
    repetition: { kind: 'items', items: { kind: 'literal', value: ['first', 'held', 'last'] },
      execution: 'parallel', failurePolicy: 'collect_outcomes' },
  }, {
    ...runStep('after'),
    input: [{ kind: 'result', producer: { blockId: 'group', scope: { kind: 'current' } }, path: [] }],
  }] : ['before', 'background', 'after'].map(runStep) };
  const acceptedEnvelope = await sealDirectAccepted({ runId, definition, directory, machineId, accountId });
  const kit = createWorkflowRunStorageTestkit({ runId, machineId, accountId, state: 'claimed', origin: { kind: 'direct' }, acceptedEnvelope });
  let homeUnavailableAt = 0;
  let homePhase: 'online' | 'unavailable' | 'refused' = 'online';
  const attempts = { firstUnavailableOperation: '', refused: false };
  const storage = { execute: async (operation: WorkflowRunStorageTestkitOperation) => {
    if (homePhase === 'unavailable') {
      attempts.firstUnavailableOperation ||= operation.operation;
      if (homeWithdrawsAccess) {
        throw new SavedHttpHomeUnavailableError({ status: 'auth_failed', statusCode: 403, errorMessage: 'Access withdrawn' });
      }
      if (workflowRecordIsDeleted) {
        throw Object.assign(new Error('Workflow record not found'), {
          isAxiosError: true,
          config: { method: 'post', url: `http://127.0.0.1${WORKFLOW_RUN_STORAGE_HTTP_PATH}` },
          response: { status: 404, data: { error: 'run_not_found' } },
        });
      }
      // A proxy in front of a restarting Home answers for it.
      if (interruption === 'Home returns before Stop') throw Object.assign(new Error('Bad gateway'), { response: { status: 502 } });
      throw new SavedHttpHomeUnavailableError({ status: 'retry_later', errorMessage: 'Home identity probe returned 503' });
    }
    if (homePhase === 'refused') {
      attempts.refused = true;
      throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
    }
    return await kit.execute(operation);
  } };
  const backgroundTurn: { finish?: () => void } = {};
  const backgroundStarted = Promise.withResolvers<void>();
  const agentRuntime: import('@happier-dev/plugin-sdk/agents/runtime').AgentRuntime = { sessions: {
    open: createFixtureConversationOpener(async () => {
      let listener: ((event: import('@happier-dev/plugin-sdk/agents/runtime').AgentExecutionRunConversationEventV1) => void) | undefined;
      return {
        async send({ delivery, inputIds }) {
          delivered.push(...inputIds);
          if (delivered.length === 2 && (homeDisconnects || homeRefuses)) {
            homeUnavailableAt = Date.now();
            homePhase = 'unavailable';
          }
          listener?.({ kind: 'input-accepted', inputIds, delivery });
          listener?.({ kind: 'turn-start', turnId: delivery.turnId, startedBy: 'host' });
          if (delivered.length === 2) {
            if (homeDisconnects || homeRefuses) listener?.({ kind: 'usage-observed', observationId: 'background-usage',
              turnId: delivery.turnId, source: 'provider', scope: 'turn_delta',
              tokens: { input: 8, output: 4, reasoning: null, cacheRead: null, cacheWrite: null, total: null } });
            backgroundTurn.finish = () => {
              listener?.({ kind: 'message-delta', turnId: delivery.turnId, channel: 'assistant', text: 'background answer' });
              listener?.({ kind: 'turn-complete', turnId: delivery.turnId });
            };
            backgroundStarted.resolve();
          }
          else {
            listener?.({ kind: 'message-delta', turnId: delivery.turnId, channel: 'assistant', text: 'done' });
            listener?.({ kind: 'turn-complete', turnId: delivery.turnId });
          }
          return { status: 'admitted' };
        },
        async cancel({ turnId, reason }) {
          listener?.({ kind: 'turn-cancelled', turnId, cause: reason });
          return { status: 'requested', turnId };
        },
        watch(next) { listener = next; return { dispose() { listener = undefined; } }; },
        async dispose() {},
      };
    }),
  } };
  const plugin = definePlugin({ id: pluginId, version: '1.0.0', entrypoints: { daemon: './daemon.mjs' }, agents: {
    default: { declaration: { title: 'Workflow background fixture', runtime: { kind: 'custom' }, primary: 'sessions',
      ...(launchOutage ? { connectedAccounts: [{ purpose: 'primary',
        service: { pluginId: 'happier.agent.claude', localId: 'claude-subscription' } }] } : {}),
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
  const coordinate = (actionExecutor: RpcActionExecutor) => workflowDaemonProcess({
    directory, machineId, accountId, credentials, storage,
    detachedRun: { actionExecutor,
      buildActionContext: () => ({ surface: 'agent', authority: 'account_automation', authenticatedLocalRootCustody: native.localRootCustody }) },
  });
  const claim = { runId, attempt: 1, expectedRevision: 0, accountCurrentness: currentness, acceptedEnvelope };
  const first = coordinate(native.executor)({ ...claim, signal: abort.signal });
  void first.catch(() => undefined);
  try {
    if (launchOutage) {
      const expectLaunchRefusal = async () => {
        await expect(first).resolves.toMatchObject({ state: 'interrupted' });
        const background = rowFor(kit, 'background')!;
        expect(background.lifecycle).toBe('failed');
        expect(openRowProgress(kit, background).reason?.code).toBe('connected_services_default_unavailable');
        expect(refusalReplies).toBe(1);
        expect(delivered).toHaveLength(1);
      };
      if (refusalStatus !== undefined && !withdrawalDuringWait) {
        await expectLaunchRefusal();
        expect(gatewayReplies).toBe(0);
        return;
      }
      await Promise.race([rejectedCatalogRead.promise, first.then(result => {
        throw new Error('Workflow settled without a catalog read: ' + result.state + ': '
          + kit.rows().map(({ index }) => openRowProgress(kit, index).reason?.code).join(','));
      })]);
      const row = rowFor(kit, inputsBeforeOutage === 0 ? 'before' : 'background')!;
      expect(row).toMatchObject({ lifecycle: 'pending' });
      expect(delivered).toHaveLength(inputsBeforeOutage);
      if (interruption === 'person stops while the second input waits for Home') {
        await expect(kit.execute({ operation: 'cancel', runId, expectedRevision: kit.run().revision }))
          .resolves.toMatchObject({ intent: 'cancel_requested' });
        abort.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);
        await expect(first).resolves.toMatchObject({ state: 'cancelled' });
        expect(delivered).toHaveLength(inputsBeforeOutage);
        return;
      }
      if (interruption === 'computer restarts while the second input waits for Home') {
        abort.abort(new WorkflowRuntimeInterruption());
        await expect(first).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
        await native.shutdown();
        catalogOnline = true;
        const resumed = coordinate(native.restart().executor)({ ...claim, attempt: 2, expectedRevision: kit.run().revision });
        void resumed.catch(() => undefined);
        await Promise.race([backgroundStarted.promise, resumed.then(result => { throw new Error('Reclaim settled early: ' + result.state); })]);
        backgroundTurn.finish?.();
        await expect(resumed).resolves.toMatchObject({ state: 'succeeded' });
        expect(delivered).toHaveLength(3);
        expect(new Set(delivered).size).toBe(3);
        return;
      }
      vi.setSystemTime(Date.now() + 120_000);
      catalogOnline = true;
      if (withdrawalDuringWait) {
        await expectLaunchRefusal();
        expect(gatewayReplies).toBeGreaterThan(0);
        return;
      }
    }
    await Promise.race([backgroundStarted.promise, first.then(result => {
      const reasons = kit.rows().map(({ index }) => openRowProgress(kit, index).reason?.code);
      throw new Error(`Workflow settled before the background input: ${result.state}: ${reasons.join(',')}`);
    })]);
    if (launchOutage) {
      backgroundTurn.finish?.();
      await expect(first).resolves.toMatchObject({ state: 'succeeded' });
      expect(delivered).toHaveLength(3);
      expect(new Set(delivered).size).toBe(3);
      return;
    }
    if (homeDisconnects || homeRefuses) {
      // The Agent has begun the turn. Its first progress write to Home
      // fails before the provider reports completion.
      await vi.waitFor(() => expect(attempts.firstUnavailableOperation).toBe('invocations.fact'));
      if (homeDisconnects) {
        vi.setSystemTime(homeUnavailableAt + 5_000);
        homePhase = 'refused';
      }
      const localInputId = delivered[1]!;
      const nativeRunId = deriveExecutionRunIdFromActionRequestId(`${localInputId}:execution-run-start`);
      const readNative = async () => ExecutionRunGetResponseSchema.parse(await native.rpc.invokeLocal(
        SESSION_RPC_METHODS.EXECUTION_RUN_GET, { runId: nativeRunId, includeStructured: false }, { rpcContext },
      ));
      if (interruption === 'Home returns before Stop') {
        abort.abort(new WorkflowRuntimeInterruption());
        await first.catch(() => undefined);
        vi.setSystemTime(homeUnavailableAt + 120_000);
        homePhase = 'online';

        const stop = new AbortController();
        const observing = Promise.withResolvers<void>();
        const resumedExecutor: RpcActionExecutor = { execute: async (actionId, input, context) => {
          if (actionId === 'execution.run.get' && typeof input === 'object' && input !== null
            && 'waitForInputId' in input && input.waitForInputId === localInputId) observing.resolve();
          return await native.executor.execute(actionId, input, context);
        } };
        const resumed = coordinate(resumedExecutor)({ ...claim, attempt: 2, expectedRevision: kit.run().revision, signal: stop.signal });
        void resumed.catch(() => undefined);
        try {
          await Promise.race([observing.promise, resumed.then(() => { throw new Error('Second claim did not observe the original input'); })]);
          await expect(kit.execute({ operation: 'cancel', runId, expectedRevision: kit.run().revision }))
            .resolves.toMatchObject({ intent: 'cancel_requested' });
          stop.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);
          await expect(resumed).resolves.toMatchObject({ state: 'cancelled' });
          expect((await readNative()).run.inputTurns?.last).toMatchObject({ state: 'cancelled', inputIds: [localInputId] });
          expect(delivered).toHaveLength(2);
          expect(rowFor(kit, 'after')).toBeUndefined();
        } finally {
          stop.abort(new WorkflowRuntimeInterruption());
          await resumed.catch(() => undefined);
        }
        return;
      }

      backgroundTurn.finish?.();
      delete backgroundTurn.finish;
      const retained = await vi.waitFor(async () => {
        const run = (await readNative()).run;
        expect(run.inputTurns?.last?.inputIds).toEqual([localInputId]);
        expect(run.inputTurns?.last?.state).not.toBe('active');
        return run;
      });
      if (homeRefuses) {
        expect(retained.inputTurns?.last).toMatchObject({ state: 'failed' });
        expect(rowFor(kit, 'after')).toBeUndefined();
        return;
      }
      // Complete the native turn during lost Home transport, then retire this
      // attempt just as the real worker does when its lease cannot be renewed.
      abort.abort(new WorkflowRuntimeInterruption());
      await first.catch(() => undefined);
      expect(attempts.refused).toBe(true);
      expect(rowFor(kit, 'before')).toMatchObject({ lifecycle: 'completed' });
      expect(rowFor(kit, 'after')).toBeUndefined();

      vi.setSystemTime(homeUnavailableAt + 120_000);
      homePhase = 'online';
      const recovered = await coordinate(native.executor)({ ...claim, attempt: 2, expectedRevision: kit.run().revision });
      const background = rowFor(kit, 'background')!;
      expect({ turn: retained.inputTurns?.last?.state, state: recovered.state, background: openRowProgress(kit, background).reason })
        .toEqual({ turn: 'completed', state: 'succeeded', background: undefined });
      expect(background).toMatchObject({ lifecycle: 'completed' });
      expect(openRowProgress(kit, background).result).toBe('background answer');
      expect(rowFor(kit, 'after')).toMatchObject({ lifecycle: 'completed' });
      expect(delivered).toHaveLength(3);
      expect(new Set(delivered).size).toBe(3);
      return;
    }
    const execution = await vi.waitFor(() => {
      const binding = kit.rows().map(({ index }) => openRowProgress(kit, index).execution)
        .find(execution => execution?.kind === 'detached_run' && execution.localInputId === delivered[1]);
      if (binding?.kind !== 'detached_run') throw new Error('Missing the exact background input');
      return binding;
    });
    if (personStopsChild || agentStopsChild) {
      const readRun = (rpc: typeof native.rpc, input: { runId: string; includeStructured: false }) =>
        rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_GET, input, { rpcContext });
      const getInput = { runId: execution.runId, includeStructured: false as const };
      const turnOnly = interruption.startsWith('person stops the turn');
      const stopParent = async () => {
        await expect(kit.execute({ operation: 'cancel', runId, expectedRevision: kit.run().revision }))
          .resolves.toMatchObject({ intent: 'cancel_requested' });
      };
      if (restartAfterStop) {
        abort.abort(new WorkflowRuntimeInterruption());
        await expect(first).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
      }
      if (stopWorkflow && interruption.startsWith('person stops the Workflow')) await stopParent();
      const active = ExecutionRunGetResponseSchema.parse(await readRun(native.rpc, getInput)).run.inputTurns;
      expect(active?.current).toMatchObject({ state: 'active', inputIds: [execution.localInputId] });
      const actionId = turnOnly ? 'execution.run.cancel_turn' : 'execution.run.stop';
      const method = getActionSpec(actionId).bindings?.rpcMethod;
      if (!method || !active?.current) throw new Error('Missing active Run stop route');
      const stopResult = await native.rpc.invokeLocal(method, {
        runId: execution.runId,
        ...(turnOnly ? { occurrenceId: active.occurrenceId, turnId: active.current.turnId } : {}),
      }, { rpcContext: agentStopsChild ? { ...rpcContext, callerAuthority: 'agent' } : rpcContext });
      expect(stopResult).toMatchObject({ ok: true });

      if (stopWorkflow) {
        if (interruption.startsWith('person stops the Run')) {
          await expect(first).resolves.toMatchObject({ state: 'interrupted' });
          await stopParent();
          await expect(coordinate(native.executor)({ ...claim, attempt: 2, expectedRevision: kit.run().revision }))
            .resolves.toMatchObject({ state: 'cancelled' });
        } else {
          abort.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);
          await expect(first).resolves.toMatchObject({ state: 'cancelled' });
        }
        expect(rowFor(kit, 'after')).toBeUndefined();
        return;
      }

      if (agentStopsChild) {
        await expect(first).resolves.toMatchObject({ state: 'cancelled' });
        expect(rowFor(kit, 'background')?.lifecycle).toBe('cancelled');
        expect(rowFor(kit, 'after')).toBeUndefined();
        return;
      }

      let consumer: Pick<typeof native, 'rpc' | 'executor'> = native;
      if (restartAfterStop) {
        await native.shutdown();
        consumer = native.restart();
        await expect(coordinate(consumer.executor)({ ...claim, attempt: 2, expectedRevision: kit.run().revision }))
          .resolves.toMatchObject({ state: 'interrupted', reason: 'stopped_by_person' });
      } else {
        await expect(first).resolves.toMatchObject({ state: 'interrupted', reason: 'stopped_by_person' });
      }
      const retained = ExecutionRunGetResponseSchema.parse(await readRun(consumer.rpc, getInput)).run;
      expect(retained.inputTurns?.last).toMatchObject({ state: 'cancelled', inputIds: [execution.localInputId], stoppedByPerson: true });
      const held = kit.rows().map(({ index }) => index).find(index => {
        if (index.lifecycle !== 'needs_attention') return false;
        const { execution: binding } = openRowProgress(kit, index);
        return binding?.kind === 'detached_run' && binding.localInputId === execution.localInputId;
      });
      if (!held) throw new Error('No stopped step to retry');
      expect(openRowProgress(kit, held).reason?.code).toBe('stopped_by_person');
      const finished = kit.rows().map(({ index }) => index).filter(index =>
        index.lifecycle === 'completed' && openRowProgress(kit, index).blockKind === 'step');
      expect(finished).toHaveLength(mapRows ? 2 : 1);
      expect(rowFor(kit, 'after')).toBeUndefined();
      expect(delivered).toHaveLength(mapRows ? 3 : 2);
      const owner = createWorkflowRunActionOwner({
        resolveAccountId: async () => accountId, storage: kit, definitions: unexpectedWorkflowDefinitions(),
        resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
        observeRecovery: ({ progress }) => observeWorkflowInvocationRecoveryEvidence({
          runId, credentials, machineId, progress, getRun: input => readRun(consumer.rpc, input),
        }),
      });
      const context = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo' } as const;
      const detail = WorkflowActionOutputSchemasV1['workflow.run.invocations.get'].parse(await owner.execute({
        actionId: 'workflow.run.invocations.get', context, input: { runId, invocationId: held.id },
      }));
      expect(detail.invocation.recoveryAvailability).toMatchObject({
        reattach: { kind: 'unavailable' }, retry: { kind: 'available' },
      });
      const availability = detail.invocation.recoveryAvailability;
      if (availability?.retry.kind !== 'available') throw new Error('Try again is unavailable');
      const { causalInvocationIds } = availability.retry;
      expect(causalInvocationIds).toContain(held.id);
      expect(finished.filter(row => causalInvocationIds.includes(row.id))).toEqual([]);
      const continueConversation = turnOnly && !restartAfterStop;
      expect(availability.continueSameConversation.kind)
        .toBe(continueConversation ? 'available' : 'unavailable');
      const retry = WorkflowActionOutputSchemasV1['workflow.run.invocations.retry'].parse(await owner.execute({
        actionId: 'workflow.run.invocations.retry', context, input: {
          runId, expectedRevision: kit.run().revision, invocation: { recordId: held.id },
          causalInvocationIds, conversation: continueConversation ? 'same_conversation' : 'fresh_agent',
          input: { kind: 'original' },
        },
      }));
      const attempt = restartAfterStop ? 3 : 2;
      expect(retry).toMatchObject({ disposition: 'accepted', invocation: { attempt: '1' } });
      await kit.execute({ operation: 'transition', runId, parentAttempt: attempt, expectedRevision: kit.run().revision,
        state: 'claimed', checkpointEnvelope: kit.checkpointEnvelope()! });
      await expect(coordinate(consumer.executor)({ ...claim, attempt, expectedRevision: kit.run().revision }))
        .resolves.toMatchObject({ state: 'succeeded' });
      const retried = kit.rowById(retry.invocation.id)?.index;
      expect(retried?.lifecycle).toBe('completed');
      if (!retried) throw new Error('No finished retry');
      const retryExecution = openRowProgress(kit, retried).execution;
      expect(retryExecution).toMatchObject({ kind: 'detached_run', localInputId: expect.any(String) });
      if (retryExecution?.kind !== 'detached_run') throw new Error('No retry input');
      expect(retryExecution.localInputId).not.toBe(execution.localInputId);
      if (continueConversation) expect(retryExecution.runId).toBe(execution.runId);
      else expect(retryExecution.runId).not.toBe(execution.runId);
      expect(rowFor(kit, 'after')?.lifecycle).toBe('completed');
      expect(delivered).toHaveLength(mapRows ? 5 : 4);
      expect(new Set(delivered).size).toBe(delivered.length);
      expect(finished.map(row => kit.rowById(row.id)?.index.lifecycle)).toEqual(finished.map(() => 'completed'));
      return;
    }
    expect(rowFor(kit, 'before')).toMatchObject({ lifecycle: 'completed' });
    expect(rowFor(kit, 'after')).toBeUndefined();
    abort.abort(new WorkflowRuntimeInterruption());
    await expect(first).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
    await native.shutdown();

    const restarted = native.restart();
    const getRun = (input: { runId: string; includeStructured: false }) =>
      restarted.rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_GET, input, { rpcContext });
    const retained = ExecutionRunGetResponseSchema.parse(await getRun({ runId: execution.runId, includeStructured: false }));
    expect(retained.run).toMatchObject({ status: 'failed', error: { code: 'execution_run_host_lost' },
      inputTurns: { last: { state: 'failed', inputIds: [execution.localInputId] } } });

    await expect(coordinate(restarted.executor)({ ...claim, attempt: 2, expectedRevision: kit.run().revision }))
      .resolves.toMatchObject({ state: 'interrupted' });
    const original = rowFor(kit, 'background')!;
    expect(original).toMatchObject({ lifecycle: 'failed' });
    expect(openRowProgress(kit, original)).toMatchObject({ reason: { code: 'execution_run_host_lost' } });
    expect(delivered).toHaveLength(2);
    expect(rowFor(kit, 'after')).toBeUndefined();

    const ownerDependencies = {
      resolveAccountId: async () => accountId, storage: kit,
      definitions: { get: async () => { throw new Error('Unexpected Workflow definition read'); } },
      resolveEncryption: async () => ({ kind: 'available' as const, witness: currentness }),
    };
    // These are the same Action contracts the App uses for its controls. An
    // Account-only detail can open while the native observation relay reconnects.
    const context = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo' } as const;
    const accountOwner = createWorkflowRunActionOwner(ownerDependencies);
    const detail = WorkflowActionOutputSchemasV1['workflow.run.invocations.get'].parse(await accountOwner.execute({
      actionId: 'workflow.run.invocations.get', context, input: { runId, invocationId: original.id },
    }));
    expect(detail.invocation.recoveryAvailability).toMatchObject({
      reattach: { kind: 'unavailable' }, continueSameConversation: { kind: 'unavailable' },
      retry: { kind: 'available', causalInvocationIds: [original.id] }, continueFreshAgent: { kind: 'available' },
    });
    expect(detail.invocation.progress.uncertainPriorEffects).toEqual({ activity: 'stopped' });
    const machineOwner = createWorkflowRunActionOwner({ ...ownerDependencies,
      observeRecovery: ({ progress }) => observeWorkflowInvocationRecoveryEvidence({ runId, credentials, machineId, progress, getRun }),
    });
    const retryInput = { runId, expectedRevision: kit.run().revision, invocation: { recordId: original.id },
      causalInvocationIds: [original.id], conversation: 'fresh_agent' as const, input: { kind: 'original' as const } };
    await expect(machineOwner.execute({ actionId: 'workflow.run.invocations.retry', context, input: retryInput }))
      .rejects.toMatchObject({ code: 'workflow_outcome_unresolved' });
    const retry = WorkflowActionOutputSchemasV1['workflow.run.invocations.retry'].parse(await machineOwner.execute({
      actionId: 'workflow.run.invocations.retry', context, input: { ...retryInput, acknowledgeUncertainPriorEffects: true },
    }));
    expect(retry).toMatchObject({ disposition: 'accepted', invocation: { attempt: '1' } });
    await kit.execute({ operation: 'transition', runId, parentAttempt: 3, expectedRevision: kit.run().revision,
      state: 'claimed', checkpointEnvelope: kit.checkpointEnvelope()! });
    await expect(coordinate(restarted.executor)({ ...claim, attempt: 3, expectedRevision: kit.run().revision }))
      .resolves.toMatchObject({ state: 'succeeded' });
    const replacement = kit.rowById(retry.invocation.id)!.index;
    const after = rowFor(kit, 'after')!;
    expect(replacement.lifecycle).toBe('completed');
    expect(after.lifecycle).toBe('completed');
    const before = openRowProgress(kit, rowFor(kit, 'before')!).execution;
    const retried = openRowProgress(kit, replacement).execution;
    const following = openRowProgress(kit, after).execution;
    if (before?.kind !== 'detached_run' || retried?.kind !== 'detached_run' || following?.kind !== 'detached_run') {
      throw new Error('Missing delivered background input correspondence');
    }
    expect(delivered).toEqual([before.localInputId, execution.localInputId, retried.localInputId, following.localInputId]);
  } finally {
    homePhase = 'online';
    backgroundTurn.finish?.();
    vi.useRealTimers();
    abort.abort(new WorkflowRuntimeInterruption());
    await first.catch(() => undefined);
  }
});

describe('a usage limit in a step', () => {
  const usageLimit = { kind: 'failed', message: 'Usage limit reached', runtimeIssueV1: {
    v: 1, scope: 'primary_session', status: 'failed', code: 'usage_limit', source: 'usage_limit', occurredAt: 100 } } as const;
  async function reachLimit(token: string) {
    const runId = '89898989-8989-4989-8989-898989898989';
    const directory = await projectDirectory();
    const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: retainedConversationDefaults(),
      blocks: [step('work'), step('successor')], alwaysAtEnd: [step('cleanup')] };
    const acceptedEnvelope = await sealDirectAccepted({ runId, definition, directory });
    const kit = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
    const sessionInput = sessionInputBoundary({ work: usageLimit });
    const result = await workflowDaemonProcess({ storage: kit, sessionInput, directory, credentials: { token, encryption: null } })({
      runId, attempt: 0, expectedRevision: 0, accountCurrentness: currentness, acceptedEnvelope });
    expect(openRowProgress(kit, rowFor(kit, 'work')!).reason).toMatchObject({ code: 'usage_limit', runtimeIssueV1: usageLimit.runtimeIssueV1 });
    return { kit, result, sent: () => sessionInput.enqueue.mock.calls.map(([request]) => leafLabel(request.text)) };
  }

  it('leaves the Run waiting for the person on their own computer', async () => {
    const { kit, result, sent } = await reachLimit('token');
    expect(result).toMatchObject({ state: 'interrupted', reason: 'usage_limit' });
    expect(kit.run()).toMatchObject({ state: 'interrupted', workflowCustodyState: 'pending' });
    expect(sent()).toEqual(['work']);
  });

  it('ends the Run on a Restricted computer, which no Continue reaches, after the steps for the end', async () => {
    const { kit, result, sent } = await reachLimit(`e30.${Buffer.from(JSON.stringify({ sub: accountId, sid: 'sign-in',
      provenance: { v: 1, kind: 'restricted_machine', authority: 'account_automation' },
      restrictedMachine: { v: 1, homeId: 'home', machineId, installationId: 'installation' } })).toString('base64url')}.signature`);
    expect(result).toMatchObject({ state: 'failed', reason: 'usage_limit' });
    expect(kit.run()).toMatchObject({ state: 'failed', workflowCustodyState: 'settled' });
    expect(rowFor(kit, 'work')?.lifecycle).toBe('failed');
    expect(sent()).toEqual(['work', 'cleanup']);
  });
});

describe('composed Session approvals and observation deadlines', () => {
  it('passes permission ceilings and authored timeouts through canonical Session owners', async () => {
    const workspace = { machineId, directory: '/repo', checkoutRootPath: '/repo' } as const;
    const executionTarget = { kind: 'session' } as const;
    // A broader step permission than the immutable admitted ceiling is
    // rejected by the canonical Session leaf before any Session mutation.
    const deniedPrepare = vi.fn();
    const deniedEnqueue = vi.fn();
    const denied = createWorkflowSessionStepExecutor({
      credentials: { token: 'token' } as never,

      prepareConversation: deniedPrepare,
      materializeConversation: vi.fn(),
      sessionInput: { enqueue: deniedEnqueue, observe: vi.fn(), cancel: vi.fn() },
    });
    await expect(denied({
      runId: 'run-approvals',
      step: {},
      invocation: { logicalInvocationRecordId: 'inv-1' },
      input: { text: 'work', references: [], attachments: [], values: [] },
      execution: { permissionMode: 'safe-yolo' },
      authorization: { admittedPermissionCeiling: 'read-only', principal: { kind: 'host' } },
      workspace,
      onInputAccepted: vi.fn(),
    } as never)).resolves.toEqual({ kind: 'failed', code: 'workflow_permission_escalation_denied' });
    expect(deniedPrepare).not.toHaveBeenCalled();
    expect(deniedEnqueue).not.toHaveBeenCalled();

    // Omitted timeoutMs means no authored observation deadline through the
    // real coordinator plus the real Session leaf. A present timeout persists
    // one absolute deadline. Neither path invents a numeric fallback.
    const store = createInMemoryWorkflowCoordinatorStore();
    const observedDeadlines: Array<unknown> = [];
    const enqueue = vi.fn(async () => ({ status: 'accepted' as const, localId: 'local-1' }));
    const observe = vi.fn(async (input: Parameters<typeof import('./stepExecution').observeWorkflowSessionInputResult>[0]) => {
      const acceptedAtMs = Date.now();
      await input.onInputMaterialized?.(acceptedAtMs);
      // An initial observation derives its deadline from the persisted input;
      // a reobservation receives the already frozen absolute deadline instead.
      observedDeadlines.push(input.deadlineMs ?? (input.timeoutAfterInputMs === undefined
        ? undefined : acceptedAtMs + input.timeoutAfterInputMs));
      return { ok: true as const, sessionId: 'session-1', localId: 'local-1', result: { kind: 'final_text' as const, text: 'done' } };
    });
    const sessionOwner = createWorkflowSessionStepExecutor({
      credentials: { token: 'token' } as never,

      prepareConversation: async () => ({ kind: 'workflow_session_conversation', existing: null }),
      materializeConversation: async () => ({ sessionId: 'session-1', machineAdmissionTransport: vi.fn() }),
      sessionInput: { enqueue: enqueue as never,
        observe: observe as never,
        cancel: vi.fn() as never,
      },
    });
    const coordinator = createWorkflowCoordinator({
      store,
      executeStep: sessionOwner,
      resolveWorkspace: async () => ({ ok: true as const, workspace }),
    });
    const definition = {
      version: 1 as const,
      inputs: [],
      defaults: { agentTarget },
      blocks: [
        step('no-timeout'),
        step('with-timeout', { timeoutMs: 60_000 }),
      ],
    };
    await expect(coordinator.run({ runId: 'run-deadlines', definition, inputs: {}, executionTarget, authorization }))
      .resolves.toMatchObject({ state: 'succeeded' });
    expect(enqueue).toHaveBeenCalledTimes(2);
    expect(observe).toHaveBeenCalledTimes(2);
    expect(observedDeadlines[0]).toBeUndefined();
    expect(typeof observedDeadlines[1]).toBe('number');
  });
});
