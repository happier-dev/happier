import { afterEach, describe, expect, it, vi } from 'vitest';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID } from '@happier-dev/protocol/actions/approvalProfiles';
import {
  AutomationRunCauseSchema, openWorkflowProgressSnapshotV1, parseWorkflowStoredContentEnvelopeV1,
  sealWorkflowAcceptedSnapshotStoredEnvelopeV1, sealWorkflowCheckpointStoredEnvelopeV1,
  sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1,
} from '@happier-dev/protocol';
import { decideApprovalRequestTransition } from '@happier-dev/protocol/approvals/approvalRequestTransition';
import { ApprovalRequestV2Schema, type ApprovalRequestV2 } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { deriveWorkflowSessionInputLocalIdV2 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { materializeWorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { createCliActionExecutorHarness } from '@/session/actions/createCliActionExecutorHarness';
import {
  createWorkflowCoordinator, stopsWorkflowOwnedWork, WORKFLOW_CANCEL_REQUESTED_ABORT_REASON, WorkflowRuntimeInterruption,
  type WorkflowActionExecutor,
} from './coordinator';
import { createWorkflowInvocationRecoveryObserver } from './invocationRecoveryObserver';
import { DurableWorkflowCoordinatorStore } from './production';
import { createWorkflowRunRecoveryReader } from './recovery';
import { createWorkflowRunStorageTestkit } from './workflowRunStorage.testkit';
import { createCoordinatorWorkspaceResolver } from './resolveWorkflowWorkspace';
import { createProductionWorkflowConversationOwner, createWorkflowSessionStepExecutor } from './sessionStepExecutor';
import { buildWorkflowActionContext } from './workflowActionContext';
import { createInMemoryWorkflowCoordinatorStore } from './workflowCoordinator.testkit';

const workspace = { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' };
const claude = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } };
const attachment = { v: 1 as const, instanceId: 'attachment-1', attachment: { pluginId: 'happier.notes', localId: 'note' },
  key: 'note-1', value: { id: 'note-1' }, presentation: { label: 'Release notes', typeLabel: 'Note' } };
const mention = { kind: 'file', ref: 'file:src/deploy.ts', token: '@src/deploy.ts', label: 'src/deploy.ts' };

type Case = Readonly<{
  mode: 'default' | 'yolo' | 'safe-yolo';
  conversation?: 'existing_session' | 'origin_session';
  homeOrigin?: boolean;
  withAttachment?: boolean;
  profileId?: string | null;
  source?: 'trigger' | 'outside_start';
  stepProfileId?: string | null;
  permissionMode?: null;
  /** An earlier step opens the Session, with or without a text of its own; the written step continues it. */
  opener?: 'silent' | 'text';
  /** The Session's own record says which Run created it. */
  createdBy?: string;
  /** The stepped text changes between the question and the send. */
  roleInstructions?: () => string | undefined;
  /** A person pressed start, with the same choice to be asked. */
  startedByPerson?: boolean;
  runNow?: 'person' | 'agent' | 'automationOwner';
  asSuite?: boolean;
}>;

/** A Run a trigger started, whose one step writes into a Session the person already had. */
async function startedByTrigger({ mode, conversation = 'existing_session', profileId = EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID,
  source = 'trigger', stepProfileId, permissionMode, opener, createdBy, roleInstructions, startedByPerson, runNow, asSuite, homeOrigin, withAttachment = true }: Case) {
  const settings = ActionsSettingsV1Schema.parse({ v: 1 });
  const toSession = conversation === 'existing_session'
    ? { kind: 'existing_session' as const, sessionId: 'session-1', machineId: 'machine-1' } : { kind: 'origin_session' as const };
  const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: conversation === 'origin_session' ? {}
    : { agentTarget: claude }, blocks: [
      ...(opener ? [{ kind: 'step' as const, id: 'open', input: [], result: { kind: 'text' as const },
        ...(opener === 'silent' ? { inputMode: 'none' as const } : {}),
        document: { text: opener === 'silent' ? '' : 'Get ready', references: [], attachments: [] },
        execution: { conversation: toSession } }] : []),
      { kind: 'step', id: 'fix', input: [], result: { kind: 'text' },
    document: { text: 'Fix what the comment says in @src/deploy.ts', references: [mention], attachments: withAttachment ? [attachment] : [] },
    execution: { conversation: opener ? { kind: 'from_step', producer: { blockId: 'open', scope: { kind: 'current' } } } : toSession,
      ...(permissionMode === undefined ? {} : { permissionMode }),
      ...(stepProfileId === undefined ? {} : { approvalProfileId: stepProfileId }) } }] };
  const testRef = '00000000-0000-4000-8000-000000000001';
  const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition: asSuite
    ? { version: 1, purpose: 'suite', inputs: [], defaults: {}, blocks: [
      { kind: 'workflow', id: 'check', workflowRef: testRef, input: {} },
    ] } : definition, context: { source: { kind: 'inline' }, inputs: {},
    machineId: 'machine-1', executionTarget: { kind: 'session' }, workspaceTarget: { project: workspace },
    origin: { kind: 'direct', ...(conversation === 'origin_session' ? { originSessionId: 'session-1' } : {}),
      // Production names the Account whose trigger started the Run.
      ...(runNow === 'agent' ? { actionRequestAttributionV1: {
        requestRef: 'agent-turn', requester: { serverId: 'srv_home', accountId: 'account-1' },
        persona: { serverId: 'srv_home', sessionId: 'agent-session' }, origin: null,
      } } : { authenticatedStarterV1: { requestRef: 'run-1', requester: { serverId: 'srv_home', accountId: 'account-1' } } }),
      actionPolicy: { authority: 'account_automation', approvalProfileId: profileId, ...(runNow === 'person' || runNow === 'agent' ? { surface: 'cli' as const } : {}),
        approvalProfileSource: source } },
    authorization: { principal: { kind: 'host' } } },
  admission: { kind: 'user' }, effects: {
    resolveTargetAvailability: async () => true,
    ...(asSuite ? { readWorkflowDefinition: async () => ({ sourceKey: testRef, definition: { ...definition, purpose: 'test' as const } }) } : {}),
  } });
  if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));
  const runId = 'run-1';
  const accountId = 'account-1';
  const machineId = 'machine-1';
  const rootRecordId = 'suite-root';
  const binding = { v: 1, accountId, runId } as const;
  const encryption = { witness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
    runCrypto: { mode: 'plain' } } as const;
  const durable = asSuite ? createWorkflowRunStorageTestkit({ runId, accountId, machineId,
    state: 'claimed', origin: { kind: 'direct' },
    acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain', binding: { ...binding, purpose: 'accepted_snapshot' }, acceptedSnapshot: accepted.snapshot,
    })),
  }) : undefined;
  const checkpoint = { kind: 'happier.workflow-checkpoint.v1', rootRecordId, nextSequence: '1',
    frontier: { nextBlockOrdinal: 0, paused: false } } as const;
  if (durable) await durable.execute({
    operation: 'initialize', runId, expectedRevision: 0, parentAttempt: 0,
    accountCurrentness: encryption.witness, rootLifecycle: 'running',
    checkpointEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
      mode: 'plain', binding: { ...binding, purpose: 'checkpoint' }, checkpoint,
    })),
    rootInvocation: { id: rootRecordId, contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
      mode: 'plain', binding: { ...binding, purpose: 'invocation_progress', recordId: rootRecordId,
        sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0' },
      progress: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId: '$root', scope: [] },
        blockKind: 'root', attempt: '0', logicalInvocationRecordId: rootRecordId },
    })) },
  });
  const memory = createInMemoryWorkflowCoordinatorStore();
  const store = durable ? await DurableWorkflowCoordinatorStore.load({
    runId, accountId, machineId, rootRecordId, checkpoint, encryption, revision: durable.run().revision,
    parentAttempt: 0, storage: durable, authoredDefinition: accepted.snapshot.authoredDefinition,
    definition: accepted.snapshot.definition, frozenChildren: accepted.snapshot.frozenChildren,
  }) : memory;
  let stored: ApprovalRequestV2 | undefined;
  let questions = 0;
  let invocations = 0;
  const actionSends: unknown[] = [];
  const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: 'account-1' })).toString('base64url')}.signature`, encryption: null };
  const host = createCliActionExecutorHarness({ token: credentials.token, credentials, sessionId: 'workflow-host', mode: 'plain', ctx: null,
    serverId: 'server-1', serverIdentityId: 'srv_home', serverHttpBaseUrl: 'http://home.test',
    actionsSettingsProvider: { getActionsSettings: () => settings, getAccountSettings: () => null },
  }, {
    // Artifact storage and the Session transport are the boundaries; policy, approval and replay stay real.
    approvalsCreate: async ({ request }) => { questions++; stored = ApprovalRequestV2Schema.parse(request); return { artifactId: `question-${questions}` }; },
    approvalsGet: async () => stored ?? null,
    approvalsUpdate: async ({ request }) => {
      const transition = decideApprovalRequestTransition(stored!, request);
      if (transition.ok) stored = ApprovalRequestV2Schema.parse(request);
      return transition.ok ? { ok: true } : transition;
    },
    sessionSendMessage: async (input) => { actionSends.push(input); return { status: 'accepted', localId: 'sent-by-action' }; },
    // Home's own record of the receiving Session.
    readSessionMachineId: async () => 'machine-1',
    prepareApprovalExecutionOriginContext: async () => ({ serverIdentityId: 'srv_home', defaultSessionMachineId: 'machine-1' }),
    isApprovalExecutionOriginCurrent: async () => true,
  });
  const action: WorkflowActionExecutor = { executor: host.executor,
    buildContext: async execution => ({ ...buildWorkflowActionContext(execution), serverId: 'server-1', serverIdentityId: 'srv_home',
      runtimeAccountId: 'account-1', externalActionTarget: { kind: 'machine', machineId: 'machine-1',
        project: { machineId: 'machine-1', directory: '/repo' } } }),
    observeApproval: async ({ artifactId, actionRequestId, actionId, signal }) => await host.observeRecordedApprovalExecution({
      artifactId, signal, shouldWithdrawOnAbort: () => stopsWorkflowOwnedWork(signal),
      expectedOrigin: { actionId: actionId!, requestId: actionRequestId, accountId: 'account-1', serverIdentityId: 'srv_home', machineId: 'machine-1' },
      isCurrent: async () => !signal.aborted }),
    observeRun: async () => { throw new Error('No Run to observe'); } };
  const sent: Record<string, unknown>[] = [];
  const offered: string[] = [];
  const homeInputs: unknown[] = [];
  const homeTransport: Parameters<typeof createWorkflowSessionStepExecutor>[0]['homeOrigin'] = async (_runId, { input }) => {
    if (!input) return { kind: 'home', sessionId: 'session-1' };
    homeInputs.push(input);
    return { kind: 'input', sessionId: 'session-1', result: { status: 'accepted', localId: 'accepted-by-home' } };
  };
  const readSession = (sessionId: string) => ({ sessionId, machineId: 'machine-1', directory: '/repo', workDepth: 0, agentTarget: claude,
    ...(createdBy ? { origin: { kind: 'run_step' as const, runId: createdBy } } : {}),
    runtimeSnapshot: { permissionMode: { value: mode, updatedAt: 1 } } });
  const createCoordinator = () => {
    const conversations = createProductionWorkflowConversationOwner({ credentials, serverId: 'server-1', machineId: 'machine-1',
      ...(homeOrigin ? { homeOrigin: homeTransport } : {}),
      createFreshConversation: async () => { throw new Error('This step has its Session'); },
      resolveSharedRunConversation: async () => null, resolveProducerConversation: async () => readSession('session-1'),
      resolveExistingSessionConversation: async ({ sessionId }) => readSession(sessionId) });
    const executeStep = createWorkflowSessionStepExecutor({ credentials, workDepth: 0, action,
      ...(homeOrigin ? { homeOrigin: homeTransport } : {}),
      ...(roleInstructions ? { resolveRoleInstructions: roleInstructions } : {}),
      prepareConversation: async params => await conversations.prepare(params),
      materializeConversation: async () => ({ sessionId: 'session-1', machineAdmissionTransport: vi.fn() }),
      sessionInput: {
        enqueue: async request => { sent.push(request);
          return { status: 'accepted', localId: deriveWorkflowSessionInputLocalIdV2(request.workflow) }; },
        observe: async request => ({ ok: true, sessionId: request.sessionId, localId: request.localId,
          result: { kind: 'final_text', text: 'fixed' } }),
      } });
    return createWorkflowCoordinator({ store, action, allocateInvocationRecordId: () => `invocation-${++invocations}`,
      ...(durable ? { rootInvocationRecordId: rootRecordId } : {}),
      prepareStep: async params => ({ preparedStep: await conversations.prepare(params),
        conversationWorkspace: { machineId: 'machine-1', directory: '/repo' } }),
      resolveWorkspace: createCoordinatorWorkspaceResolver({ store, projectWorkspace: workspace, scm: {
        inspectLocation: async () => ({ inspection: { rootPath: '/repo' } }), verifyRecordedWorkspace: async () => 'available' } }),
      executeStep: async params => {
        const offer = params.onOriginInputOffered;
        return await executeStep({ ...params, ...(offer ? { onOriginInputOffered: async (correspondence, text) => {
          await offer(correspondence, text); offered.push(text ?? ''); } } : {}) });
      } });
  };
  const run = (signal: AbortSignal) => createCoordinator().run({ ...accepted.snapshot, runId, signal,
    ...(runNow ? { automationCause: AutomationRunCauseSchema.parse({ kind: 'manual', invokedAt: 1 }) }
      : startedByPerson ? {} : { automationCause: AutomationRunCauseSchema.parse({ kind: 'conversation', occurredAt: 1, occurrenceKey: 'A'.repeat(43) }) }),
    ...(conversation === 'origin_session' ? { originSessionId: 'session-1' } : {}) });
  const durableRows = () => (durable?.rows() ?? []).map(({ index, contentEnvelope, destinationEnvelopes }) => {
    const { id: recordId, sequence, parentRecordId, memberOrdinal, attempt } = index;
    const opened = openWorkflowProgressSnapshotV1({ mode: 'plain',
      binding: { ...binding, purpose: 'invocation_progress', recordId, sequence, parentRecordId, memberOrdinal, attempt },
      envelope: parseWorkflowStoredContentEnvelopeV1(contentEnvelope), destinationEnvelopes,
    });
    if (opened.kind !== 'available') throw new Error('Invalid stored progress');
    return { blockId: opened.content.invocationPath.blockId, lifecycle: index.lifecycle, reason: opened.content.reason?.code };
  });
  const recover = durable && createWorkflowRunRecoveryReader({ accountId, machineId,
    storage: { execute: async (operation, options) => operation.operation === 'recovery.list'
      ? { candidates: [{ run: durable.run(), parentAttempt: 0 }] } : durable.execute(operation, options) },
    resolveAccountEncryption: async () => ({ kind: 'available', witness: encryption.witness }),
    reconcileInvocation: createWorkflowInvocationRecoveryObserver({ credentials, machineId, actionExecutor: host.executor }),
  });
  return { run, sent, offered, homeInputs, actionSends, questions: () => questions, stored: () => stored,
    durable, durableRows, recover,
    row: () => memory.list().find(row => row.blockId === 'fix'),
    waits: async (blockId = 'fix') => await vi.waitFor(() => expect((durable ? durableRows() : memory.list()).find(row => row.blockId === blockId))
      .toMatchObject({ lifecycle: 'waiting_for_approval', reason: 'approval_required' }), 20_000),
    decide: async (decision: 'approve' | 'reject') => await host.executor.execute('approval.request.decide', { artifactId: `question-${questions}`, decision },
      { surface: 'ui', authority: 'present_user', serverId: 'server-1', serverIdentityId: 'srv_home', runtimeAccountId: 'account-1' }) };
}

describe('a step that writes strangers’ text into a Session that runs changes by itself', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    { destination: 'existing Machine Session', conversation: 'existing_session', homeOrigin: false, withAttachment: true },
    { destination: 'Machine origin Session', conversation: 'origin_session', homeOrigin: false, withAttachment: true },
    { destination: 'Home origin Session with a document attachment', conversation: 'origin_session', homeOrigin: true, withAttachment: true },
    { destination: 'Home origin Session without a document attachment', conversation: 'origin_session', homeOrigin: true, withAttachment: false },
  ] as const)('shows what will be sent and sends it once after approval ($destination)', async ({ conversation, homeOrigin, withAttachment }) => {
    const world = await startedByTrigger({ mode: 'yolo', conversation, homeOrigin, withAttachment });
    const running = world.run(new AbortController().signal);
    await world.waits();
    expect(world.sent).toEqual([]); expect(world.offered).toEqual([]); expect(world.homeInputs).toEqual([]);
    const shown = world.stored()?.actionArgs as { sessionId: string; message: string };
    expect(shown.sessionId).toBe('session-1');
    expect(shown.message).toContain('Fix what the comment says');
    expect(await world.decide('approve')).toMatchObject({ ok: true });
    expect(await running).toMatchObject({ state: 'succeeded' });
    expect(world.actionSends).toEqual([]);
    expect(world.questions()).toBe(1);
    if (conversation === 'origin_session') {
      expect(world.offered).toEqual([shown.message]);
      if (homeOrigin) expect(world.homeInputs).toEqual([{ invocationRecordId: expect.any(String), text: shown.message }]);
      expect(world.sent).toEqual([]);
    } else {
      expect(shown.message).toContain('Attached: Release notes');
      expect(shown.message).toContain('Mentioned: src/deploy.ts');
      expect(world.sent).toEqual([expect.objectContaining({ sessionId: 'session-1', mentions: [mention],
        attachments: [expect.objectContaining({ key: 'note-1' })], text: expect.not.stringContaining('Release notes') })]);
    }
  });

  it.each([
    ['the step holds an empty mode', { permissionMode: null }],
    ['an earlier step only opened the Session', { opener: 'silent' }],
    ['another Run created the Session', { opener: 'silent', createdBy: 'run-0' }],
  ] as const)('asks when %s', async (_name, input) => {
    const world = await startedByTrigger({ mode: 'yolo', ...input });
    const running = world.run(new AbortController().signal);
    await world.waits();
    expect(world.sent).toEqual([]);
    await world.decide('approve');
    expect(await running).toMatchObject({ state: 'succeeded' });
    expect(world.questions()).toBe(1); expect(world.sent).toHaveLength(1);
  });

  it.each(['agent', 'person', 'automationOwner'] as const)('uses the admitted Run now origin for the Session question (%s)', async runNow => {
    const world = await startedByTrigger({ mode: 'yolo', runNow });
    const running = world.run(new AbortController().signal);
    if (runNow !== 'person') {
      await Promise.race([world.waits(), running.then(result => {
        throw new Error(`Run now ended without a question: ${JSON.stringify({ result, sent: world.sent })}`);
      })]);
      expect(world.stored()?.status).toBe('open');
      await world.decide('approve');
    }
    await expect(running).resolves.toMatchObject({ state: 'succeeded' });
    if (runNow === 'person') expect(world.stored()).toBeUndefined();
  });

  it('asks for each text, also after an earlier step was allowed', async () => {
    const world = await startedByTrigger({ mode: 'yolo', opener: 'text' });
    const running = world.run(new AbortController().signal);
    await world.waits('open');
    await world.decide('approve');
    await world.waits();
    expect(world.sent).toHaveLength(1);
    expect(world.stored()?.actionArgs).toMatchObject({ message: expect.stringContaining('Fix what the comment says') });
    await world.decide('approve');
    expect(await running).toMatchObject({ state: 'succeeded' });
    expect(world.questions()).toBe(2); expect(world.sent).toHaveLength(2);
  });

  it('stops a suite while a test step is waiting for approval and closes the question', async () => {
    const world = await startedByTrigger({ mode: 'yolo', asSuite: true, startedByPerson: true });
    const stop = new AbortController();
    const running = world.run(stop.signal);
    await world.waits();

    if (!world.durable || !world.recover) throw new Error('Expected durable suite');
    await world.durable.execute({ operation: 'cancel', runId: 'run-1', expectedRevision: world.durable.run().revision });
    stop.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);

    expect(await running).toMatchObject({ state: 'cancelled' });
    expect(world.stored()?.status).toBe('canceled');
    await world.recover('control', undefined, 'run-1');

    expect(world.sent).toEqual([]);
    expect(world.durable.run()).toMatchObject({ state: 'cancelled', workflowCustodyState: 'settled' });
    const rows = world.durableRows();
    expect.soft(rows.find(row => row.blockId === 'check')?.lifecycle).toBe('cancelled');
    expect.soft(rows.find(row => row.blockId === 'fix')).toMatchObject({ lifecycle: 'cancelled', reason: 'cancelled' });
    expect.soft(rows.filter(row => row.lifecycle === 'failed')).toHaveLength(0);
  });

  it.each([
    { startedByPerson: false, ends: 'failed' },
    // The person can retry the step in the Run they started.
    { startedByPerson: true, ends: 'interrupted' },
  ])('ends the step with its refused outcome after a no (started by a person: $startedByPerson)', async ({ startedByPerson, ends }) => {
    const world = await startedByTrigger({ mode: 'yolo', startedByPerson });
    const running = world.run(new AbortController().signal);
    await world.waits();
    await world.decide('reject');
    expect(await running).toMatchObject({ state: ends, reason: 'approval_rejected' });
    expect(world.row()).toMatchObject({ lifecycle: 'failed', reason: 'approval_rejected' });
    expect(world.sent).toEqual([]); expect(world.actionSends).toEqual([]);
  });

  it.each([
    ['its Session asks before changes itself', { mode: 'default' }],
    ['the person chose Run by itself', { mode: 'yolo', profileId: null }],
    ['the step has its own choice', { mode: 'yolo', stepProfileId: null }],
    ['this Run created the Session itself', { mode: 'yolo', opener: 'silent', createdBy: 'run-1' }],
  ] as const)('sends without a question when %s', async (_name, input) => {
    const world = await startedByTrigger(input);
    expect(await world.run(new AbortController().signal)).toMatchObject({ state: 'succeeded' });
    expect(world.questions()).toBe(0);
    expect(world.sent).toHaveLength(1);
  });

  it.each(['existing_session', 'origin_session'] as const)('keeps the one question over a restart and sends after the yes (%s)', async conversation => {
    const world = await startedByTrigger({ mode: 'safe-yolo', conversation });
    const first = new AbortController();
    const running = world.run(first.signal).catch(error => error);
    await world.waits();
    first.abort();
    expect(await running).toBeInstanceOf(WorkflowRuntimeInterruption);
    const resumed = world.run(new AbortController().signal);
    await world.decide('approve');
    expect(await resumed).toMatchObject({ state: 'succeeded' });
    expect(world.questions()).toBe(1);
    expect([...world.sent, ...world.offered]).toHaveLength(1);
    expect(world.actionSends).toEqual([]);
  });

  it('never sends a text the person did not see', async () => {
    let instructions = 'Work carefully';
    // The origin offer keeps no rendered text while it waits, so a changed role shows here.
    const world = await startedByTrigger({ mode: 'yolo', conversation: 'origin_session', roleInstructions: () => instructions });
    const running = world.run(new AbortController().signal);
    await world.waits();
    instructions = 'Work fast';
    await world.decide('approve');
    expect(await running).toMatchObject({ state: 'failed', reason: 'approval_unavailable' });
    expect(world.row()).toMatchObject({ lifecycle: 'failed' });
    expect(world.offered).toEqual([]);
  });
});
