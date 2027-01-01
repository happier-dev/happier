import './composedWorkflowHarnessCases.composed.testkit';
import { accountId, agentTarget, createDirectRunKeyFixture, currentness, machineId, openRowProgress, projectDirectory, retainedConversationDefaults, rowFor, sealDirectAccepted, sessionId, sessionInputBoundary, step, unexpectedWorkflowDefinitions, workflowDaemonProcess } from './composedWorkflowHarness.composed.testkit';
import { describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { WORKFLOW_RUN_GET_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { computeActionInputApprovalDigestV1, DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, getActionSpec, ActionIdSchema, WorkflowRunSummaryV1Schema, openWorkflowAcceptedSnapshotStoredEnvelopeV1, parseWorkflowStoredContentEnvelopeV1, type WorkflowDefinitionV1 } from '@happier-dev/protocol';
import { deriveSessionInputActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { readSessionInputRequest, settleSessionInputRequestV2 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { deriveMachineSetupCombinedRunIdV1 } from '@happier-dev/protocol/workflows/workflowInvocationIdentityV1';
import { createMachineSetupEffectPlan } from '@happier-dev/cli-common/machineSetup';
import { createMachineUpdatesRolloutActionDeps } from '@/machines/setup/composeMachineUpdates';
import { createWorkflowApprovedOperationReader } from './workflowApprovedOperation';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { WorkflowRunStartRequestV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { buildWorkflowActionContext } from './daemonRuntime';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { ActionOperationSnapshotV1Schema } from '@happier-dev/protocol/actions/operations/v1';
import { createBlockingApprovalCoordinator } from '@happier-dev/protocol/actions/blockingApprovalCoordinator';
import { ApprovalRequestV2Schema, type ApprovalRequest } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { resolveApprovalRequesterConfirmationV1 } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { decideApprovalRequestTransition } from '@happier-dev/protocol/approvals/approvalRequestTransition';
import { createMcpServerActionExecuteV1 } from '@happier-dev/protocol/mcp/servers/serverActionsV1';
import { createDaemonApprovalExecutionOriginCurrentness } from '@/daemon/externalActions/daemonExternalActionTargetResolver';
import { SessionPendingEnqueueByMachineRequestV1Schema } from '@happier-dev/protocol/sessions/messages/sessionPendingMachineAdmissionV1';
import { executeClaimedRun } from '@/daemon/automation/automationRunExecutor';
import { dispatchActionFromRpc } from '@/rpc/handlers/_actionDispatchAdapter';
import { createWorkflowActionExecutor } from '@/session/actions/workflowActionExecutor';
import { createWorkflowRunActionOwner } from '@/session/actions/workflowRunActions';
import { createWorkflowOriginContextInputPort } from '@/agent/runtime/session/contextOnly/workflowOriginInput';
import { createWorkflowRunStorageTestkit } from './workflowRunStorage.testkit';


it.each(['starter', 'session-fallback', 'causal', 'agent', 'trigger', 'foreign'] as const)(
  'FIX247 binds the ordinary Workflow Action requester from accepted origin (%s)', async cause => {
    const runId = 'fix247-caller';
    const directory = await projectDirectory();
    const starter = { requestRef: 'fix247-start',
      requester: { serverId: 'home', accountId: cause === 'foreign' ? 'foreign-account' : accountId } };
    const causal = { requestRef: 'fix247-cause',
      requester: { serverId: 'home', accountId },
      persona: { serverId: 'home', sessionId }, origin: null };
    const hasStarter = cause === 'starter' || cause === 'session-fallback' || cause === 'causal' || cause === 'foreign';
    const acceptedEnvelope = await sealDirectAccepted({ runId, directory,
      deliverResult: cause === 'session-fallback',
      ...(hasStarter ? { authenticatedStarterV1: starter } : {}),
      ...(cause === 'causal' ? { actionRequestAttributionV1: causal } : {}),
      definition: { version: 1, inputs: [], defaults: retainedConversationDefaults(), blocks: [step(runId)] },
    });
    const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId },
      envelope: parseWorkflowStoredContentEnvelopeV1(acceptedEnvelope) });
    if (opened.kind !== 'available') throw new Error('fix247-accepted-snapshot-unavailable');
    const accepted = opened.content;
    expect(accepted.origin?.originSessionId).toBe(cause === 'session-fallback' ? sessionId : undefined);
    const context = { ...buildWorkflowActionContext({ ...accepted, runId }),
      serverId: 'home', runtimeAccountId: accountId };
    expect(context.authority).toBe('account_automation');
    expect(context.actionCaller).toMatchObject({ kind: 'workflowRun', runId,
      authorization: accepted.authorization });
    if (context.actionCaller?.kind !== 'workflowRun') throw new Error('fix247-caller-kind');
    expect(context.actionCaller.authenticatedStarterV1).toBe(cause === 'causal' ? undefined : accepted.origin?.authenticatedStarterV1);
    expect(Object.hasOwn(context.actionCaller, 'authenticatedStarterV1')).toBe(hasStarter && cause !== 'causal');
    expect(context.actionRequestAttributionV1).toEqual(cause === 'causal' ? causal : cause === 'session-fallback'
      ? { ...starter, persona: { serverId: starter.requester.serverId, sessionId }, origin: null } : undefined);
    // Exercise the real approval requester owner; authenticated execution/Run
    // ownership must never stand in for a missing or foreign starter.
    const admission = resolveApprovalRequesterConfirmationV1({
      context, actionId: 'discussion.post', input: {}, required: false,
    });
    expect(admission).toMatchObject(cause === 'starter' || cause === 'session-fallback' || cause === 'causal'
      ? { ok: true } : { ok: false, errorCode: 'approval_requester_unavailable' });
  },
);

describe('composed Workflow front door and claimed execution', () => {
  it.each([
    { firstFails: true, description: 'one update fails' },
    { firstFails: false, description: 'all updates succeed' },
  ])('reports the settled fleet update rollout when $description', async ({ firstFails }) => {
    const directory = await projectDirectory();
    const requestId = randomUUID();
    const actionId = 'machines.setup.updates.rollout';
    const target = (machineId: string) => ({
      homeId: 'server-1', machineId, scope: 'security' as const,
      plan: createMachineSetupEffectPlan({
        basis: { kind: 'updates', machineId, scope: 'security' }, steps: [], nativeFacts: [],
      }),
    });
    const input = {
      homeId: 'server-1', machineId, batches: [[target('first')], [target('second')]],
      failurePolicy: 'collect_outcomes' as const,
    };
    const runId = deriveMachineSetupCombinedRunIdV1({ actionId, homeId: input.homeId, accountId, requestId });
    // The Home boundary supplies the claim; admission still creates the accepted snapshot.
    const kit = createWorkflowRunStorageTestkit({ runId, machineId, state: 'claimed', origin: { kind: 'direct' } });
    const owner = createWorkflowRunActionOwner({
      resolveAccountId: async () => accountId, storage: kit,
      definitions: { get: async () => { throw new Error('unexpected_definition_read'); } },
      resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
      resolveMaterializationContext: async () => ({ effects: {
        resolveTargetAvailability: async () => true,
        readActionContract: async id => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))),
      } }),
      prepareWorkspace: async () => ({
        ok: true, workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory } },
      }),
    });
    const readApprovedOperation = createWorkflowApprovedOperationReader({
      storage: kit, nativeAccountId: accountId, resolveEncryption: async () => ({ witness: currentness }),
    });
    const attempted: string[] = [];
    const executor = createActionExecutor({
      ...createUnavailableActionTransportDeps(),
      readApprovedOperation: async request => request.runId
        ? readApprovedOperation({ ...request, runId: request.runId }) : null,
      // Only the native update transport and its terminal observation are simulated.
      machineSetupUpdatesApply: async ({ input }) => {
        attempted.push(input.machineId);
        return { status: 'accepted', operationId: `native-${input.machineId}`, machineId: input.machineId };
      },
    });
    const coordinate = workflowDaemonProcess({
      storage: kit, directory, action: {
        executor,
        buildContext: async execution => ({
          ...buildWorkflowActionContext(execution), serverId: input.homeId, serverIdentityId: input.homeId, runtimeAccountId: accountId,
        }),
        observeRun: async () => { throw new Error('Updates must observe their native operation'); },
        observeOperation: async ({ machineId, operationId }) => ActionOperationSnapshotV1Schema.parse({
          version: 1, title: 'Apply updates', actionId: 'machines.setup.updates.apply', operationId, revision: 2,
          scope: { accountId, machineId }, requestId: operationId, createdAt: 1, startedAt: 1, settledAt: 2,
          cancellation: 'supported',
          ...(firstFails && machineId === 'first'
            ? { state: 'failed', error: { errorCode: 'native_failed', error: 'Native update failed' } }
            : { state: 'succeeded', result: { operationId } }),
        }),
      },
    });
    const rollout = createMachineUpdatesRolloutActionDeps({
      orchestrationDirectory: directory, startCombined: owner.startCombined,
      waitForRun: async request => {
        const acceptedEnvelope = kit.acceptedEnvelope();
        if (!acceptedEnvelope) throw new Error('missing_rollout_admission');
        await coordinate({ runId, attempt: 0, expectedRevision: kit.run().revision,
          accountCurrentness: currentness, acceptedEnvelope });
        return owner.waitCombined(request);
      },
    });
    const outcome = await rollout.machineSetupUpdatesRollout!({ input, context: {
      surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
      callerPermissionMode: 'yolo', actionRequestId: requestId, serverId: input.homeId, runtimeAccountId: accountId,
      approvedActionReplay: { artifactId: 'rollout-review' }, presentUserApproval: {
        artifactId: 'rollout-review', actionId, requestId, decidingAccountId: accountId,
        inputDigest: computeActionInputApprovalDigestV1(actionId, input),
      },
      operationAcceptance: { actionId, operationId: 'rollout-operation', accept: () => {} },
    } });
    expect(attempted).toEqual(['first', 'second']);
    expect(rowFor(kit, 'update-1-0')).toMatchObject({ lifecycle: 'completed' });
    const first = rowFor(kit, 'update-0-0')!;
    if (firstFails) {
      expect(first.lifecycle).toBe('failed');
      expect(openRowProgress(kit, first).reason).toMatchObject({ code: 'native_failed' });
      expect(outcome).toMatchObject({ ok: false, errorCode: 'machine_setup_child_failed', details: { runId } });
    } else {
      expect(first.lifecycle).toBe('completed');
      expect(outcome).toEqual({ operationId: 'rollout-operation', runId });
    }
  });

  it.each(['workflow', 'test'] as const)('settles a personless %s Action refusal through the accepted context and coordinator', async purpose => {
    const runId = '17171717-1717-4717-8717-171717171718';
    const directory = await projectDirectory();
    const input = {
      discussionId: '41414141-4141-4141-8141-414141414165', localId: '41414141-4141-4141-8141-414141414166',
      content: { v: 1 as const, parts: [{ t: 'text' as const, text: 'Workflow output' }] }, mentionedSessionIds: [],
    };
    getActionSpec('discussion.post').inputSchema.parse(input);
    const acceptedEnvelope = await sealDirectAccepted({ runId, directory, deliverResult: true,
      definition: { version: 1, ...(purpose === 'test' ? { purpose } : {}), inputs: [], defaults: retainedConversationDefaults(), blocks: [{ kind: 'action',
        id: 'publish', actionId: 'discussion.post', input: Object.fromEntries(Object.entries(input)
          .map(([key, value]) => [key, { kind: 'literal', value }])) }] } });
    const kit = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
    const requests: unknown[] = [];
    const appends: unknown[] = [];
    const executor = createActionExecutor({
      ...createUnavailableActionTransportDeps(),
      // Artifact persistence and Discussion HTTP are the only replaced effect boundaries.
      approvalsCreate: async ({ request }) => { requests.push(ApprovalRequestV2Schema.parse(request)); return { artifactId: 'must-not-create' }; },
      discussionAction: async request => { appends.push(request); return {}; },
    });
    const result = await workflowDaemonProcess({ storage: kit, directory, action: {
      executor, buildContext: async execution => ({ ...buildWorkflowActionContext(execution),
        defaultSessionId: execution.originSessionId, serverId: 'server-1', runtimeAccountId: accountId }),
      observeRun: async () => { throw new Error('No native Run should start'); },
    } })({ runId, attempt: 0, expectedRevision: 0, accountCurrentness: currentness, acceptedEnvelope });
    expect(result).toMatchObject({ state: 'failed', ...(purpose === 'test' ? { reason: 'workflow_not_set_up' } : {}) });
    const leaf = rowFor(kit, 'publish');
    expect(leaf).toMatchObject({ lifecycle: 'failed' });
    expect(openRowProgress(kit, leaf!)).toMatchObject({ reason: { code: 'approval_requester_unavailable' } });
    expect(requests).toEqual([]);
    expect(appends).toEqual([]);
  });

  it.each(['cause', 'starter', 'autonomous'] as const)('carries the accepted %s through production Workflow wiring to protected machine admission', async cause => {
    const runId = '17171717-1717-4717-8717-171717171717';
    const directory = await projectDirectory();
    const attribution = { requestRef: 'accepted-input', requester: { serverId: 'home', accountId: 'bob' },
      persona: { serverId: 'home', sessionId: 'release-bot' }, origin: null };
    const acceptedEnvelope = await sealDirectAccepted({ runId, directory,
      ...(cause === 'cause' ? { actionRequestAttributionV1: attribution } : {}),
      ...(cause === 'starter' ? { authenticatedStarterV1: {
        requestRef: 'authenticated-start', requester: { serverId: 'home', accountId },
      } } : {}),
      definition: { version: 1, inputs: [], defaults: retainedConversationDefaults(), blocks: [step('work')] } });
    attribution.requester.accountId = 'carol';
    const kit = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
    const requests: unknown[] = [];
    const result = await workflowDaemonProcess({ storage: kit, directory, readActualConversation: true,
      machineAdmissionTransport: async request => {
        requests.push(SessionPendingEnqueueByMachineRequestV1Schema.parse(request));
        // The authenticated Machine transport is the genuine boundary. Refuse
        // input here so this admission test never needs a synthetic native turn.
        return { status: 'rejected', code: 'session_input_invalid' };
      },
    })({ runId, attempt: 0, expectedRevision: 0, accountCurrentness: currentness, acceptedEnvelope });
    expect(result).toMatchObject({ state: 'interrupted' });
    expect(requests).toHaveLength(1);
    const request = SessionPendingEnqueueByMachineRequestV1Schema.parse(requests[0]);
    if (request.content.t !== 'plain') throw new Error('Expected plain admitted input');
    const content = request.content.v;
    if (!content || typeof content !== 'object' || Array.isArray(content) || !('meta' in content) || !content.meta || typeof content.meta !== 'object'
      || Array.isArray(content.meta)) throw new Error('Expected produced input metadata');
    const input = readSessionInputRequest(content.meta);
    if (input?.v !== 2) throw new Error('Expected protected Workflow input');
    const inputAdmissionReceipt = { v: 1, issuer: 'authenticatedMachine' } as const;
    const inputAuthority = settleSessionInputRequestV2({ request: input, inputAdmissionReceipt,
      currentSessionPermissionCeiling: 'default' });
    const actual = deriveSessionInputActionRequestAttributionV1({ requestRef: request.localId,
      persona: { serverId: 'home', sessionId }, origin: null, messageRole: 'user', inputAdmissionReceipt, inputAuthority });
    expect(actual).toEqual(cause === 'cause' ? { ...attribution, requester: { serverId: 'home', accountId: 'bob' } }
      : cause === 'starter' ? { requestRef: 'authenticated-start', requester: { serverId: 'home', accountId },
        persona: { serverId: 'home', sessionId }, origin: null }
        : { requestRef: request.localId, requester: null, persona: { serverId: 'home', sessionId }, origin: null });
    if (cause === 'cause') return;
    let stored: ApprovalRequest | null = null;
    let cards = 0;
    let effects = 0;
    const coordinator = createBlockingApprovalCoordinator();
    const danger = createActionExecutor({
      ...createUnavailableActionTransportDeps(),
      // Only Artifact persistence, Home I/O and the MCP process are replaced.
      // Input settlement, approval admission, CAS decisions and replay stay real.
      approvalsCreate: async ({ request: proposed }) => { cards++; stored = ApprovalRequestV2Schema.parse(proposed); return { artifactId: 'workflow-starter-approval' }; },
      approvalsGet: async () => stored,
      approvalsUpdate: async ({ request: next }) => {
        if (!stored) throw new Error('Approval has not been created');
        const transition = decideApprovalRequestTransition(stored, next);
        if (!transition.ok) return transition;
        stored = ApprovalRequestV2Schema.parse(next);
        coordinator.notifyApprovalUpdated({ artifactId: 'workflow-starter-approval', request: stored });
        return { ok: true };
      },
      approvalsResolveBlockingDecision: args => coordinator.resolveBlockingDecision(args),
      approvalsWaitForDecision: async args => {
        const decision = coordinator.waitForDecision(args);
        const settled = await decision;
        return { ...settled, request: ApprovalRequestV2Schema.parse(settled.request) };
      },
      isApprovalExecutionOriginCurrent: createDaemonApprovalExecutionOriginCurrentness({ accountId, machineId, serverId: 'home',
        resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: 'home', machineId }),
        resolveTarget: async input => input.target ?? null, isAccountCurrent: async () => true,
        resolveCurrentSessionAgentSpawnPolicyV1: async () => DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
        listAccountApiTokens: async () => ({ tokens: [] }),
      }),
      mcpServerAction: createMcpServerActionExecuteV1({
        readCatalog: async () => { throw new Error('Unexpected catalog read'); },
        mutate: async () => { throw new Error('Unexpected catalog mutation'); },
        machine: async () => { effects++; return { ok: true, toolCount: 1, durationMs: 1 }; },
      }),
    });
    try {
      const pending = danger.execute('mcp.servers.test', { t: 'byId', serverId: 'configured-mcp', machineId, directory }, {
        surface: 'agent', authority: 'account_automation', serverId: 'home', serverIdentityId: 'home', runtimeAccountId: accountId,
        // Native/tool ingress supplies an Action invocation id independently of
        // the admitted person's requestRef; keep that boundary fact explicit.
        actionRequestId: `${request.localId}:mcp.servers.test:1`,
        defaultSessionId: sessionId, defaultSessionMachineId: machineId, actionCaller: { kind: 'host' },
        sessionAgentSpawnPolicyV1: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
        actionRequestAttributionV1: actual,
      });
      if (cause === 'autonomous') {
        expect(await pending).toMatchObject({ ok: false, errorCode: 'approval_requester_unavailable' });
        expect(cards).toBe(0);
      } else {
        expect(await pending).toMatchObject({ ok: true, result: {
          kind: 'approval_request_created', artifactId: 'workflow-starter-approval',
        } });
        expect(cards).toBe(1);
        expect(effects).toBe(0);
        expect(stored).toMatchObject({ executionOriginV1: { actionRequestAttributionV1: {
          requester: { serverId: 'home', accountId }, persona: { serverId: 'home', sessionId },
        } } });
        const approve = () => danger.execute('approval.request.decide', { artifactId: 'workflow-starter-approval', decision: 'approve' },
          { surface: 'ui', authority: 'present_user', serverId: 'home', runtimeAccountId: accountId });
        expect(await approve()).toMatchObject({ ok: true });
        expect(await approve()).toMatchObject({ ok: true });
        expect(cards).toBe(1);
        expect(effects).toBe(1);
      }
    } finally { coordinator.dispose(); }
  });

  it.each([
    { mode: 'plain', withdrawn: false, starterRunId: undefined },
    { mode: 'e2ee', withdrawn: false, starterRunId: undefined },
    { mode: 'e2ee', withdrawn: true, starterRunId: undefined },
    { mode: 'plain', withdrawn: false, starterRunId: 'original-guest-starter' },
  ] as const)('returns an approved guest Workflow to its original starter ($mode, withdrawn $withdrawn, Run $starterRunId)', async ({ mode, withdrawn, starterRunId }) => {
    const requesterId = 'guest-account';
    const runId = randomUUID();
    const directory = await projectDirectory();
    const { encryption, admissionCensus, homeId } = await createDirectRunKeyFixture(mode, 1, requesterId);
    const definitionId = randomUUID();
    const revision = { headerVersion: 1, bodyVersion: 1 };
    const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: retainedConversationDefaults(), blocks: [step('work')],
      finalOutput: { kind: 'result', producer: { blockId: 'work', scope: { kind: 'current' } }, path: [] } };
    const kit = createWorkflowRunStorageTestkit({ runId, machineId, accountId: requesterId,
      origin: { kind: 'direct', originSessionId: sessionId }, keyCensus: admissionCensus(runId) });
    const owner = createWorkflowRunActionOwner({ storage: kit,
      resolveAccountId: async () => requesterId,
      definitions: { get: async () => ({ definitionId, revision, definition, metadata: { title: 'Guest report' } }) },
      resolveEncryption: async () => encryption,
      resolveRunReportPolicy: async () => ({ preset: 'important' }),
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory } } }),
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
    });
    // The App's verified approval replay is this Action owner's input boundary.
    const approved = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo',
      defaultSessionId: sessionId, serverIdentityId: homeId, runtimeAccountId: requesterId,
      externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory } },
      actionRequestAttributionV1: { requestRef: 'original-guest-request', requester: { accountId: requesterId, serverId: homeId },
        persona: { serverId: homeId, sessionId }, origin: null },
      approvedActionReplay: { origin: { surface: 'agent', authority: 'account_automation', accountId: requesterId,
        caller: { kind: 'session', sessionId }, sessionId, ...(starterRunId ? {
          runId: starterRunId,
          sessionInputSource: { via: 'action', sourceSessionId: sessionId, sourceTurnId: 'original-guest-turn',
            requestLocalId: 'original-guest-request' },
        } : {}) } },
    } as const;
    await expect(owner.execute({ actionId: WORKFLOW_RUN_START_ACTION_ID_V1,
      input: { runId, source: { kind: 'saved', definitionId, revision } }, context: approved,
    })).resolves.toMatchObject({ admission: 'created' });
    expect(kit.calls.find(operation => operation.operation === 'admit')).toMatchObject({ origin: { originSessionId: sessionId } });
    const sessionCurrent = !withdrawn;
    await expect(workflowDaemonProcess({ directory, storage: kit, accountId: requesterId, encryption, sessionInput: sessionInputBoundary(),
      credentials: { token: 'guest-session-token', encryption: null },
    })({ runId, attempt: 0, expectedRevision: kit.run().revision, accountCurrentness: encryption.witness,
      acceptedEnvelope: kit.acceptedEnvelope()!,
    })).resolves.toMatchObject({ state: 'succeeded' });

    // The Home storage boundary serves the real committed envelope and honours its admission marker.
    const acknowledgements: number[] = [];
    const offeredRunReturns: unknown[] = [];
    const openGuestSession = () => createWorkflowOriginContextInputPort({ accountId: requesterId, originSessionId: sessionId, machineId,
      resolveEncryption: async () => encryption, isCurrent: async () => sessionCurrent,
      readOriginBinding: async () => sessionCurrent,
      deliverRunReturn: async offer => { offeredRunReturns.push(offer); return 'accepted'; },
      readDispatchFact: async () => 'not_dispatched', onDispatchedInput: () => undefined, onError: error => { throw error; },
      storage: { execute: async operation => {
        if (operation.operation === 'delivery.pull') {
          expect(operation.originSessionId).toBe(sessionId);
          const run = kit.run();
          const ack = acknowledgements.at(-1) ?? run.originDeliveryAckRevision;
          return { runs: ack !== null && ack < run.revision
            ? [{ run: { ...run, originDeliveryAckRevision: ack }, acceptedEnvelope: kit.acceptedEnvelope(), resultEnvelope: kit.resultEnvelope() }]
            : [], nextCursor: null };
        }
        if (operation.operation === 'delivery.ack') {
          expect(sessionCurrent).toBe(true);
          expect(operation.runId).toBe(runId);
          const revision = Number(operation.revision);
          acknowledgements.push(revision);
          return { acknowledgedRevision: revision };
        }
        return await kit.execute(operation);
      } },
    });
    const signal = new AbortController().signal;
    const port = openGuestSession();
    if (withdrawn) {
      expect(await port.take(signal)).toBeNull();
      expect(await port.prepareWorkerUpdates!({ signal, maxUtf8Bytes: 65536 })).toEqual([]);
      expect(acknowledgements).toEqual([]);
      await expect(owner.execute({ actionId: WORKFLOW_RUN_GET_ACTION_ID_V1, input: { runId }, context: approved }))
        .resolves.toMatchObject({ run: { state: 'succeeded' }, result: 'work' });
      return;
    }
    if (starterRunId) {
      expect(await port.take(signal)).toBeNull();
      expect(offeredRunReturns).toMatchObject([{ starter: { kind: 'execution_run', sessionId, runId: starterRunId,
        requestLocalId: 'original-guest-request' },
        actionRequestAttributionV1: { requester: { accountId: requesterId } },
        update: { workerId: runId, ownerState: 'succeeded' } }]);
      expect(acknowledgements).toEqual([kit.run().revision]);
      expect(await openGuestSession().take(signal)).toBeNull();
      expect(offeredRunReturns).toHaveLength(1);
      return;
    }
    expect(await port.take(signal)).toMatchObject({ kind: 'worker_update', update: { workerId: runId, ownerState: 'succeeded' } });
    const reports = await port.prepareWorkerUpdates!({ signal, maxUtf8Bytes: 65536 });
    expect(reports).toHaveLength(1);
    expect(acknowledgements).toEqual([]);
    reports[0]!.acknowledgeAccepted();
    expect(await port.take(signal)).toBeNull();
    expect(acknowledgements).toEqual([kit.run().revision]);
    expect(await openGuestSession().take(signal)).toBeNull();
  });

  it.each(['inline', 'saved', 'saved with newer Home answers'] as const)(
    'carries a direct RPC-admitted %s Workflow through execution and reopens the same durable result',
    async source => {
      const runId = '11111111-1111-4111-8111-111111111111';
      const directory = await projectDirectory();
      const definition: WorkflowDefinitionV1 = {
        version: 1,
        inputs: [],
        defaults: retainedConversationDefaults(),
        blocks: [step('work', { pauseForReview: true })],
        finalOutput: { kind: 'result', producer: { blockId: 'work', scope: { kind: 'current' } }, path: [] },
      };
      const kit = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' } });
      const definitionId = 'saved-workflow';
      const revision = { headerVersion: 1, bodyVersion: 1 };
      function addAnswerFields(value: unknown): unknown {
        if (Array.isArray(value)) return value.map(addAnswerFields);
        if (!value || typeof value !== 'object') return value;
        return Object.fromEntries([...Object.entries(value).map(([field, nested]) =>
          [field, ['keyCensus', 'ownerAccountCurrentness', 'pressedTeamPolicy'].includes(field) ? nested : addAnswerFields(nested)]),
        ['zzNewField', true]]);
      }
      const storage = source === 'saved with newer Home answers'
        ? { ...kit, execute: async (...args: Parameters<typeof kit.execute>) => addAnswerFields(await kit.execute(...args)) }
        : kit;
      const runOwner = createWorkflowRunActionOwner({
        resolveAccountId: async () => accountId,
        storage,
        definitions: { get: async () => ({ definitionId, revision, definition, metadata: { title: 'Saved check' } }) },
        resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
        // The exact Machine's inventory is an external boundary, not a
        // replacement for the admission owner's real materialization path.
        resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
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
      const actionExecutor = {
        execute: async (
          actionId: Parameters<typeof workflowActions>[0]['actionId'],
          input: unknown,
          context?: Parameters<typeof workflowActions>[0]['context'],
        ) => ({
          ok: true as const,
          // `createCliActionDeps.ts` is the canonical owner that resolves the
          // current Session's machine/directory into the Action context for
          // `workflow.run.start`; this composed executor reproduces only that
          // injection rather than a second target resolver.
          result: await workflowActions({
            actionId,
            input,
            context: { ...context, externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory } } },
          } as never),
        }),
      };

      await expect(dispatchActionFromRpc({
        actionId: WORKFLOW_RUN_START_ACTION_ID_V1,
        input: { runId, source: source === 'inline' ? { kind: 'inline', definition } : { kind: 'saved', definitionId, revision } },
        localActionContext: {
          surface: 'rpc', authority: 'account_automation', callerPermissionMode: 'safe-yolo',
          causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'safe-yolo' },
        },
        executor: actionExecutor as never,
      })).resolves.toMatchObject({ ok: true, result: { admission: 'created', run: { id: runId } } });
      const acceptedEnvelope = kit.acceptedEnvelope();
      expect(acceptedEnvelope).not.toBeNull();
      expect(openWorkflowAcceptedSnapshotStoredEnvelopeV1({
        mode: 'plain',
        binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId },
        envelope: parseWorkflowStoredContentEnvelopeV1(acceptedEnvelope!),
      })).toMatchObject({ kind: 'available', content: { origin: { kind: 'direct' }, source: { kind: source === 'inline' ? 'inline' : 'saved' } } });

      const sessionInput = sessionInputBoundary();
      const coordinate = workflowDaemonProcess({ storage, sessionInput, directory });
      const claimed = {
        protocol: 'v3',
        automation: null,
        accountCurrentness: currentness,
        run: {
          id: runId, automationId: null, attempt: 0, leaseExpiresAt: Date.now() + 120_000, revision: kit.run().revision, origin: { kind: 'direct' },
          workflowAcceptedSnapshotEnvelope: acceptedEnvelope!, triggerId: null,
        },
      } as never;
      const claimClient = { startRun: vi.fn(), heartbeatRun: vi.fn(async (request: { leaseDurationMs: number }) => Date.now() + request.leaseDurationMs), succeedRun: vi.fn(), failRun: vi.fn() };
      const executeClaim = async () => await executeClaimedRun({
        machineId, claimClient,
        heartbeatMs: 60_000, leaseDurationMs: 120_000, coordinateWorkflowRun: coordinate as never, claimed,
      });
      await executeClaim();
      const held = rowFor(kit, 'work')!;
      expect(WorkflowRunSummaryV1Schema.parse(kit.run())).toMatchObject({
        state: 'waiting_for_review', heldCount: 1, attentionRequired: true,
      });
      expect(WorkflowRunSummaryV1Schema.safeParse({ ...kit.run(), unknown: true }).success).toBe(false);
      await workflowActions({ actionId: 'workflow.run.invocations.complete_review',
        input: { runId, invocation: { recordId: held.id }, expectedContentRevision: held.contentRevision,
          mode: 'use_result', value: 'work' },
        context: { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo' } });
      expect(WorkflowRunSummaryV1Schema.parse(kit.run())).toMatchObject({ heldCount: 0, attentionRequired: false });
      // A lost claim response reclaims the same Run. The durable completed row
      // is observed, not replayed, so no second Session input is admitted.
      await executeClaim();

      const work = rowFor(kit, 'work');
      expect(work?.lifecycle).toBe('completed');
      expect(openRowProgress(kit, work!).result).toBe('work');
      expect(sessionInput.enqueue).toHaveBeenCalledOnce();
      expect(sessionInput.observe).toHaveBeenCalledOnce();
      expect(claimClient.startRun).not.toHaveBeenCalled();
      expect(kit.run()).toMatchObject({ state: 'succeeded', workflowCustodyState: 'settled' });
      await expect(dispatchActionFromRpc({
        actionId: WORKFLOW_RUN_GET_ACTION_ID_V1, input: { runId, includeUsage: false },
        localActionContext: { surface: 'rpc', authority: 'account_automation' },
        executor: actionExecutor as never,
      })).resolves.toMatchObject({ ok: true, result: { run: { id: runId, state: 'succeeded' }, result: 'work' } });
    },
  );
});

it.each(['direct', 'child', 'bound engines', 'existing Session'] as const)(
  'checks where the Role will run at Workflow Start (%s)', async shape => {
    const directory = await projectDirectory();
    const runId = randomUUID();
    const definitionId = randomUUID();
    const childId = randomUUID();
    const revision = { headerVersion: 1, bodyVersion: 1 };
    const serverId = 'server-1';
    const address = { serverId, sessionId };
    const writesIntoSession = shape === 'existing Session';
    const execution = { roleId: writesIntoSession ? 'scout' : 'assistant',
      executionTarget: { kind: writesIntoSession ? 'session' as const : 'detached_run' as const },
      conversation: writesIntoSession ? retainedConversationDefaults().conversation : { kind: 'fresh' as const } };
    const check = step('check', { execution });
    const child: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {}, blocks: [check] };
    const definition: WorkflowDefinitionV1 = shape === 'child' ? { ...child, blocks: [
      { kind: 'workflow', id: 'member', workflowRef: childId, input: {} },
    ] } : shape === 'bound engines' ? {
      ...child, inputs: [{ name: 'engines', valueType: 'json', required: true }], blocks: [{
        kind: 'loop', id: 'panel', repetition: { kind: 'items', items: { kind: 'input', name: 'engines' },
          execution: 'parallel', failurePolicy: 'collect_outcomes' },
        body: [step('check', { execution: { executionTarget: { kind: 'detached_run' }, conversation: { kind: 'fresh' },
          engine: { kind: 'item', field: 'value' } } })],
      }],
    } : child;
    const { encryption, admissionCensus } = await createDirectRunKeyFixture('plain');
    const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, keyCensus: admissionCensus(runId) });
    const externalActionTarget = { kind: 'machine', machineId, project: { machineId, directory } } as const;
    const agentTargetKey = buildBackendTargetKeyV2(agentTarget);
    const owner = createWorkflowRunActionOwner({
      resolveAccountId: async () => accountId, storage,
      definitions: { get: async () => ({ definitionId, revision, definition, metadata: { title: 'Role launch check' } }) },
      resolveEncryption: async () => encryption,
      resolveMaterializationContext: async () => ({ effects: {
        resolveTargetAvailability: async () => true,
        readScheduledRoleManagedDefaults: async () => ({}),
        readRoleSelection: async () => ({ defaultEngine: { agentTargetKey } }),
        readWorkflowDefinition: async ref => ref.kind === 'artifact' && ref.artifactId === childId
          ? { definition: child, sourceKey: childId, definitionId: childId, revision } : null,
        resolveSessionTarget: async target => target === sessionId ? { address, machineId } : null,
        admitSessionAuthority: async target => target.address.sessionId === sessionId,
      } }),
      admitProjectWorkspace: async () => ({ ok: true, prepareWorkspace: async () => ({ ok: true,
        workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory } } }) }),
    });
    const admit = () => owner.execute({
      actionId: WORKFLOW_RUN_START_ACTION_ID_V1,
      input: WorkflowRunStartRequestV1Schema.parse({ runId, source: { kind: 'saved', definitionId, revision },
        ...(shape === 'bound engines' ? { inputs: { engines: [{ role: 'scout' }, { role: 'assistant' }] } } : {}) }),
      context: { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo',
        runtimeAccountId: accountId, serverId, serverIdentityId: serverId, externalActionTarget },
    });
    if (writesIntoSession) {
      await expect(admit()).resolves.toMatchObject({ admission: 'created' });
      const sessionInput = sessionInputBoundary();
      await expect(workflowDaemonProcess({ directory, storage, encryption, sessionInput })({
        runId, attempt: 0, expectedRevision: storage.run().revision, accountCurrentness: encryption.witness,
        acceptedEnvelope: storage.acceptedEnvelope()!,
      })).resolves.toMatchObject({ state: 'succeeded' });
      expect(sessionInput.enqueue).toHaveBeenCalledOnce();
      expect(sessionInput.enqueue.mock.calls[0]?.[0].text).toContain('role_id="scout"');
      expect(sessionInput.enqueue.mock.calls[0]?.[0].text).toContain('check');
      return;
    }
    await expect(admit()).rejects.toMatchObject({ code: 'role_runs_as_mismatch', effectAttempted: false,
      details: { blockId: 'check', roleId: 'assistant' } });
    expect(storage.acceptedEnvelope()).toBeNull();
  },
);
