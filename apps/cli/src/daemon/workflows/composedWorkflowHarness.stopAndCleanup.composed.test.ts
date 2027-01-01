import './composedWorkflowHarnessCases.composed.testkit';
import { accountId, createDirectRunKeyFixture, currentness, leafLabel, machineId, openRowProgress, projectDirectory, readSessionReadiness, retainedConversationDefaults, rowFor, sealDirectAccepted, sessionId, sessionInputBoundary, sessionReadiness, step, unexpectedWorkflowDefinitions, workflowDaemonProcess, writeSessionReadiness } from './composedWorkflowHarness.composed.testkit';
import { once } from 'node:events';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import axios from 'axios';
import { randomUUID } from 'node:crypto';
import { AutomationV3WorkerClaimResponseSchema, DEFAULT_AUTOMATION_V3_MAX_ACTIVE_RUNS_PER_MACHINE, WorkflowRunSummaryV1Schema, WorkflowActionOutputSchemasV1, sealWorkflowRunAcceptedEnvelopesV1, openWorkflowAcceptedSnapshotStoredEnvelopeV1, openWorkflowCheckpointStoredEnvelopeV1, parseWorkflowStoredContentEnvelopeV1, type WorkflowDefinitionV1 } from '@happier-dev/protocol';
import { ApiMachineClient } from '@/api/apiMachine';
import { createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { SESSION_PENDING_ENQUEUE_BY_MACHINE_EVENT_V1, SessionPendingEnqueueByMachineRequestV1Schema, SessionPendingEnqueueByMachineResponseV1Schema } from '@happier-dev/protocol/sessions/messages/sessionPendingMachineAdmissionV1';
import { buildSessionTurnsProjectionV1, SessionTurnsProjectionV1Schema } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';
import type { TranscriptRow } from '@/api/session/fetchEncryptedTranscriptWindow';
import type { TranscriptMessageLookupResult } from '@/api/session/transcriptMessageLookup';
import type { SessionTurnV1 } from '@happier-dev/protocol';
import { startAutomationWorker } from '@/daemon/automation/automationWorker';
import { startConnectedAutomationWorker } from '@/daemon/automation/automationWorker.testkit';
import { createWorkflowActionExecutor } from '@/session/actions/workflowActionExecutor';
import { createWorkflowRunActionOwner } from '@/session/actions/workflowRunActions';
import { WORKFLOW_CANCEL_REQUESTED_ABORT_REASON } from './coordinator';
import { createWorkflowInvocationRecoveryObserver } from './daemonRuntime';
import { createWorkflowRunRecoveryReader } from './recovery';
import { createWorkflowRunStorageTestkit, type WorkflowRunStorageTestkitOperation } from './workflowRunStorage.testkit';


it.each(['sequence', 'parallel', 'sequential items', 'parallel items', 'sequential fresh items'] as const)(
  'holds one person-stopped Workflow step in a %s until explicit Retry',
  async shape => {
    const directory = await projectDirectory();
    const runId = randomUUID();
    const from = (blockId: string) => ({ kind: 'result', producer: { blockId, scope: { kind: 'current' } }, path: [] } as const);
    const items = shape === 'sequential items' || shape === 'sequential fresh items' || shape === 'parallel items';
    const fresh = shape === 'sequential fresh items';
    const held = step('held', { retry: { maxAttempts: 2, allowSideEffects: true },
      ...(fresh ? { execution: { conversation: { kind: 'fresh' } } } : {}) });
    if (fresh) {
      let launches = 0;
      sessionReadiness.start = () => ({ type: 'success', sessionId: `fresh-item-${++launches}`, sessionCreationOutcome: {
        disposition: 'created', organizationPlacement: { folderId: null, tagIds: [] },
      } });
    }
    const blocks: WorkflowDefinitionV1['blocks'] = shape === 'sequence'
      ? [step('first'), { ...held, input: [from('first')] }, step('next', { input: [from('held')] })]
      : shape === 'parallel'
        ? [{ kind: 'parallel', id: 'group', failurePolicy: 'collect_outcomes',
          branches: [{ id: 'held-branch', blocks: [held] }, { id: 'healthy-branch', blocks: [step('healthy')] }] },
        step('next', { input: [from('group')] })]
        : [{ kind: 'loop', id: 'group', body: [held],
          repetition: { kind: 'items', items: { kind: 'literal', value: ['first', 'held', 'last'] },
            execution: shape === 'parallel items' ? 'parallel' : 'sequential',
            failurePolicy: 'collect_outcomes' } }, step('next', { input: [from('group')] })];
    const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: retainedConversationDefaults(), blocks };
    const acceptedEnvelope = await sealDirectAccepted({ runId, directory, definition });
    const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
    const context = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo' } as const;
    let access: 'view' | 'owner' = 'owner';
    const actionStorage = { ...storage, execute: async (operation: Parameters<typeof storage.execute>[0]) => {
      // A viewing Account can open the run's content. Only Home can authorize the write.
      if (operation.operation === 'invocations.recover' && access === 'view') {
        throw Object.assign(new Error('Forbidden'), { response: { status: 403, data: { error: 'run_access_denied' } } });
      }
      return storage.execute(operation);
    } };
    const owner = createWorkflowRunActionOwner({
      resolveAccountId: async () => accountId, storage: actionStorage, definitions: unexpectedWorkflowDefinitions(),
      resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
      observeRecovery: async () => ({ activity: 'not_active', canReattach: true, canContinueConversation: true }),
    });
    const claim = { runId, accountCurrentness: currentness, acceptedEnvelope };
    const boundary = sessionInputBoundary();
    const inputs = new Map<string, { label: string; destination: string }>();
    boundary.enqueue.mockImplementation(async request => {
      const localId = request.localInputId ?? randomUUID();
      inputs.set(localId, { label: leafLabel(request.text), destination: request.sessionId });
      return { status: 'accepted', localId };
    });
    let count = 0;
    boundary.observe.mockImplementation(async request => {
      await request.onInputMaterialized?.(Date.now());
      const accepted = inputs.get(request.localId);
      if (!accepted) throw new Error('Coordinator observed an input it had not admitted');
      const stopped = accepted.label === 'held' && ++count === (items ? 2 : 1);
      return { ok: true, sessionId: accepted.destination, localId: request.localId,
        result: stopped ? { kind: 'cancelled' }
          : { kind: 'final_text', text: request.localId },
        ...(stopped ? { replyOutcome: { kind: 'cancelled', stoppedByPerson: true } as const } : {}) };
    });
    const coordinate = (attempt: number) => workflowDaemonProcess({ directory, storage, sessionInput: boundary })({
      ...claim, attempt, expectedRevision: storage.run().revision,
    });
    await expect(coordinate(0)).resolves.toMatchObject({ state: 'interrupted', reason: 'stopped_by_person' });
    const findRows = (label: string) => storage.rows().map(({ index }) => index)
      .filter(index => openRowProgress(storage, index).invocationPath.blockId === label);
    const heldRows = findRows('held');
    const interrupted = heldRows.find(row => row.lifecycle === 'needs_attention');
    if (!interrupted) throw new Error('Coordinator did not hold the stopped input');
    expect(openRowProgress(storage, interrupted).reason?.code).toBe('stopped_by_person');
    const healthy = shape === 'sequence' ? findRows('first') : shape === 'parallel' ? findRows('healthy')
      : heldRows.filter(row => row.id !== interrupted.id);
    expect(healthy.map(row => row.lifecycle)).toEqual(shape === 'parallel items' ? ['completed', 'completed'] : ['completed']);
    expect(findRows('next')).toHaveLength(0);
    const admissions = [...inputs];
    expect(admissions).toHaveLength(shape === 'parallel items' ? 3 : 2);
    if (fresh) {
      expect(new Set(admissions.map(([, input]) => input.destination)).size).toBe(2);
      return;
    }
    const details = WorkflowActionOutputSchemasV1['workflow.run.invocations.get'].parse(await owner.execute({
      actionId: 'workflow.run.invocations.get', input: { runId, invocationId: interrupted.id }, context,
    }));
    expect(details.invocation.recoveryAvailability?.reattach?.kind).not.toBe('available');
    const retry = details.invocation.recoveryAvailability?.retry;
    if (retry?.kind !== 'available') throw new Error('The stopped invocation must be retryable');
    const retryRequest = { actionId: 'workflow.run.invocations.retry', context, input: {
      runId, expectedRevision: storage.run().revision, invocation: { recordId: interrupted.id },
      causalInvocationIds: retry.causalInvocationIds, conversation: 'same_conversation', input: { kind: 'original' },
    } } as const;
    if (shape === 'sequence') {
      access = 'view';
      await expect(owner.execute(retryRequest)).rejects.toMatchObject({ message: 'run_access_denied' });
      access = 'owner';
    }
    await expect(owner.execute(retryRequest)).resolves.toMatchObject({ disposition: 'accepted', run: { state: 'queued' } });
    await storage.execute({ operation: 'transition', runId, parentAttempt: 1,
      expectedRevision: storage.run().revision, state: 'claimed', checkpointEnvelope: storage.checkpointEnvelope()! });
    const resumed = await coordinate(1);
    expect(resumed).toMatchObject({ state: 'succeeded' });
    expect(resumed).not.toMatchObject({ completedWithFailures: true });
    const resumedInputs = [...inputs].slice(admissions.length).map(([, input]) => input);
    expect(resumedInputs.map(input => input.label))
      .toEqual(shape === 'sequential items' ? ['held', 'held', 'next'] : ['held', 'next']);
    expect(resumedInputs.every(input => input.destination === sessionId)).toBe(true);
    for (const prior of healthy) {
      expect(findRows(openRowProgress(storage, prior).invocationPath.blockId).find(row => row.id === prior.id)?.lifecycle)
        .toBe('completed');
    }
  },
);

it.each([
  ['review', true], ['review', false], ['wait', true], ['wait', false],
] as const)('presents the parallel %s with a person-stopped sibling (Stop branch first: %s)', async (kind, stopFirst) => {
  const directory = await projectDirectory();
  const runId = randomUUID();
  const held = { id: 'held-branch', blocks: [step('held')] };
  const sibling = { id: 'sibling-branch', blocks: kind === 'review' ? [step('sibling', { pauseForReview: true })]
    : [{ kind: 'wait', id: 'sibling', document: { text: 'Continue', references: [], attachments: [] } } as const] };
  const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: retainedConversationDefaults(),
    blocks: [{ kind: 'parallel', id: 'group', failurePolicy: 'collect_outcomes',
      branches: stopFirst ? [held, sibling] : [sibling, held] }] };
  const acceptedEnvelope = await sealDirectAccepted({ runId, directory, definition });
  const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
  const sessionInput = sessionInputBoundary({ sibling: { kind: 'final_text', text: 'Ready to review' } });
  const observe = sessionInput.observe.getMockImplementation()!;
  sessionInput.observe.mockImplementation(async request => {
    if (request.localId !== 'held') return observe(request);
    await request.onInputMaterialized?.(Date.now());
    return { ok: true, sessionId, localId: request.localId, result: { kind: 'cancelled' },
      replyOutcome: { kind: 'cancelled', stoppedByPerson: true } };
  });
  await expect(workflowDaemonProcess({ directory, storage, sessionInput })({
    runId, attempt: 0, expectedRevision: storage.run().revision, accountCurrentness: currentness, acceptedEnvelope,
  })).resolves.toMatchObject({ state: 'waiting_for_review' });
  expect(rowFor(storage, 'held')).toMatchObject({ lifecycle: 'needs_attention' });
  expect(rowFor(storage, 'sibling')).toMatchObject({ lifecycle: 'waiting_for_review' });
});

it('holds a person-stopped cleanup step when the Workflow is running', async () => {
  const directory = await projectDirectory();
  const runId = randomUUID();
  const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: retainedConversationDefaults(),
    blocks: [step('work')], alwaysAtEnd: [step('cleanup'), step('next-cleanup')] };
  const acceptedEnvelope = await sealDirectAccepted({ runId, directory, definition });
  const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope, hasCleanup: true });
  const sessionInput = sessionInputBoundary();
  const observe = sessionInput.observe.getMockImplementation()!;
  sessionInput.observe.mockImplementation(async request => {
    if (request.localId !== 'cleanup') return observe(request);
    await request.onInputMaterialized?.(Date.now());
    return { ok: true, sessionId, localId: request.localId, result: { kind: 'cancelled' },
      replyOutcome: { kind: 'cancelled', stoppedByPerson: true } };
  });
  await expect(workflowDaemonProcess({ directory, storage, sessionInput })({
    runId, attempt: 0, expectedRevision: storage.run().revision, accountCurrentness: currentness, acceptedEnvelope,
  })).resolves.toMatchObject({ state: 'interrupted', reason: 'stopped_by_person' });
  expect(rowFor(storage, 'cleanup')).toMatchObject({ lifecycle: 'needs_attention' });
  expect(rowFor(storage, 'next-cleanup')).toBeUndefined();
});

it.each(['chat first', 'Workflow first', 'after the step holds'] as const)('ends the Workflow when both Stops arrive: %s', async order => {
  const directory = await projectDirectory();
  const runId = randomUUID();
  const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: retainedConversationDefaults(),
    blocks: [step('held'), step('next')] };
  const acceptedEnvelope = await sealDirectAccepted({ runId, directory, definition });
  const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
  const context = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo' } as const;
  const owner = createWorkflowRunActionOwner({
    resolveAccountId: async () => accountId, storage, definitions: unexpectedWorkflowDefinitions(),
    resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
    observeRecovery: async () => ({ activity: 'not_active', canReattach: true, canContinueConversation: true }),
  });
  const observing = Promise.withResolvers<void>();
  const finishChatStop = Promise.withResolvers<void>();
  const allowObserverToSettle = Promise.withResolvers<void>();
  const chatStopped = Promise.withResolvers<void>();
  const sessionInput = sessionInputBoundary();
  sessionInput.observe.mockImplementation(async request => {
    await request.onInputMaterialized?.(Date.now());
    observing.resolve();
    await finishChatStop.promise;
    chatStopped.resolve();
    await allowObserverToSettle.promise;
    return { ok: true, sessionId, localId: request.localId, result: { kind: 'cancelled' },
      replyOutcome: { kind: 'cancelled', stoppedByPerson: true } };
  });
  const running = workflowDaemonProcess({ directory, storage, sessionInput })({
    runId, accountCurrentness: currentness, acceptedEnvelope, attempt: 0, expectedRevision: storage.run().revision,
  });
  try {
    await Promise.race([observing.promise, running.then(() => { throw new Error('Expected to observe the Session input'); })]);
    if (order !== 'Workflow first') {
      finishChatStop.resolve();
      await chatStopped.promise;
    }
    if (order === 'after the step holds') {
      allowObserverToSettle.resolve();
      await expect(running).resolves.toMatchObject({ state: 'interrupted', reason: 'stopped_by_person' });
    }
    await expect(owner.execute({ actionId: 'workflow.run.cancel', context, input: { runId,
      expectedRevision: storage.run().revision } })).resolves.toMatchObject({ intent: 'cancel_requested' });
  } finally {
    finishChatStop.resolve();
    allowObserverToSettle.resolve();
    await running;
  }
  if (order === 'after the step holds') {
    await createWorkflowRunRecoveryReader({ accountId, machineId,
      storage: { execute: async (operation, options) => operation.operation === 'recovery.list'
        ? { candidates: [{ run: storage.run(), parentAttempt: 0 }] } : storage.execute(operation, options) },
      resolveAccountEncryption: async () => ({ kind: 'available', witness: currentness }),
      reconcileInvocation: createWorkflowInvocationRecoveryObserver({ credentials: { token: 'token', encryption: null }, machineId,
        observeSession: sessionInput.observe,
        actionExecutor: { execute: async () => { throw new Error('Stopped chat needs no further native action'); } } }),
    })('reconnect');
  }
  expect(storage.run().state).toBe('cancelled');
  const held = rowFor(storage, 'held')!;
  expect(held.lifecycle).toBe('cancelled');
  expect(rowFor(storage, 'next')).toBeUndefined();
  const details = WorkflowActionOutputSchemasV1['workflow.run.invocations.get'].parse(await owner.execute({
    actionId: 'workflow.run.invocations.get', input: { runId, invocationId: held.id }, context,
  }));
  expect(details.invocation.recoveryAvailability?.retry?.kind).not.toBe('available');
});

it.each(['root', 'group'] as const)('runs Always once after Run Cancel reaches the real %s On Failure Session executor', async placement => {
  const channel = await createRequesterCurrentnessSocketHarness();
  onTestFinished(() => channel.close());
  const runId = 'c4545454-5454-4454-8454-545454545454';
  const directory = await projectDirectory();
  const work = step('work', { result: { kind: 'json', schema: { type: 'object' } } });
  const handlers = [step('failure'), step('failure-later')];
  const definition: WorkflowDefinitionV1 = placement === 'root'
    ? { version: 1, inputs: [], defaults: retainedConversationDefaults(),
      blocks: [work], onRunFailure: handlers, alwaysAtEnd: [step('cleanup')] }
    : { version: 1, inputs: [], defaults: retainedConversationDefaults(),
      blocks: [{ kind: 'group', id: 'group', body: [{ ...work, onFailure: { then: 'stop', steps: handlers } }], always: [step('cleanup')] }] };
  const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
    binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId },
    envelope: parseWorkflowStoredContentEnvelopeV1(await sealDirectAccepted({ runId, definition, directory })) });
  if (opened.kind !== 'available') throw new Error('Expected the admitted Workflow snapshot');
  const { acceptedEnvelope, hasCleanup } = sealWorkflowRunAcceptedEnvelopesV1({ mode: 'plain', accountId, runId,
    acceptedSnapshot: opened.content });
  const kit = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope, hasCleanup });
  const transcripts: TranscriptMessageLookupResult[] = [];
  const turns: SessionTurnV1[] = [];
  const admissions: string[] = [];
  const discarded: string[] = [];
  let failureLocalId: string | undefined;
  let failureObserved = () => {};
  const observingFailure = new Promise<void>(resolve => { failureObserved = resolve; });
  let claimed = false;
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    const parsed = new URL(String(url));
    if (parsed.pathname.endsWith('/v3/automations/worker/assignments')) return { data: { assignments: [],
      settings: { maxActiveRunsPerMachine: DEFAULT_AUTOMATION_V3_MAX_ACTIVE_RUNS_PER_MACHINE } } };
    if (parsed.pathname.endsWith('/v3/automations/worker/run-lifecycle')) return { data: { sources: [] } };
    if (parsed.pathname.endsWith(`/v1/sessions/${sessionId}/turns`)) return { status: 200,
      data: SessionTurnsProjectionV1Schema.parse(buildSessionTurnsProjectionV1({ sessionId, updatedAt: Date.now(), turns })) };
    if (parsed.pathname.endsWith('/reply')) return await readSessionReadiness(String(url));
    if (parsed.pathname.includes('/messages/by-local-id/')) {
      const localId = decodeURIComponent(parsed.pathname.split('/').at(-1)!);
      if (localId === failureLocalId) failureObserved();
      return { status: 200, data: { message: transcripts.find(row => row.localId === localId) ?? null } };
    }
    if (parsed.pathname.endsWith(`/v1/sessions/${sessionId}/messages`)) return { status: 200,
      data: { hasMore: false, messages: transcripts.filter(row => row.seq > Number(parsed.searchParams.get('afterSeq') ?? 0)) satisfies TranscriptRow[] } };
    if (parsed.pathname.endsWith(`/v2/sessions/${sessionId}/pending`)) return { status: 200,
      data: { pending: failureLocalId && !discarded.includes(failureLocalId)
        ? [{ localId: failureLocalId, status: 'queued', requestedAction: { v: 1, kind: 'send_now' } }] : [] } };
    return await readSessionReadiness(String(url));
  });
  vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
    if (String(url).endsWith('/discard')) {
      const localId = decodeURIComponent(new URL(String(url)).pathname.split('/').at(-2)!);
      expect(localId).toBe(failureLocalId);
      expect(body).toEqual({ reason: 'session_input_cancelled' });
      discarded.push(localId);
      return { status: 200, data: { ok: true } };
    }
    if (!String(url).endsWith('/v3/automations/runs/claim')) return await writeSessionReadiness(String(url), body);
    if (claimed) return { data: { run: null, automation: null, accountCurrentness: null } };
    claimed = true;
    return { data: AutomationV3WorkerClaimResponseSchema.parse({ run: { id: runId, automationId: null,
      attempt: 1, leaseExpiresAt: Date.now() + 120_000, revision: kit.run().revision,
      recipeKind: 'workflow-v2', triggerRetired: false, origin: { kind: 'direct' }, triggerId: null,
      workflowAcceptedSnapshotEnvelope: acceptedEnvelope }, automation: null, accountCurrentness: currentness }) };
  });
  const machine = new ApiMachineClient('token', { id: machineId, encryptionMode: 'plain', metadata: null,
    metadataVersion: 0, daemonState: null, daemonStateVersion: 0, dataEncryptionKey: 'plain' });
  Reflect.set(machine, 'socket', createApiSessionSocketStub({ connected: true, emitWithAck: (event, payload) => {
    if (event !== SESSION_PENDING_ENQUEUE_BY_MACHINE_EVENT_V1) throw new Error(`Unexpected Machine event: ${event}`);
    const request = SessionPendingEnqueueByMachineRequestV1Schema.parse(payload);
    if (request.content.t !== 'plain') throw new Error('Expected plaintext Session input');
    const record = request.content.v;
    if (!record || typeof record !== 'object' || Array.isArray(record) || !('content' in record)
      || !record.content || typeof record.content !== 'object' || Array.isArray(record.content)
      || !('text' in record.content) || typeof record.content.text !== 'string') throw new Error('Expected text Session input');
    const blockId = record.content.text.split('\n')[0];
    admissions.push(blockId);
    if (blockId === 'failure') {
      // A real admitted Pending input remains unmaterialized until Run Cancel
      // reaches cancelSessionInput and the HTTP Pending owner retires it.
      failureLocalId = request.localId;
    } else {
      const now = Date.now();
      const seq = transcripts.length + 1;
      transcripts.push({ id: `message-${seq}`, seq, localId: request.localId, sidechainId: null,
        createdAt: now, updatedAt: now, content: request.content });
      transcripts.push({ id: `message-${seq + 1}`, seq: seq + 1, localId: null, sidechainId: null,
        createdAt: now + 1, updatedAt: now + 1, content: { t: 'plain', v: { role: 'agent', content: { type: 'output', data: {
          type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: blockId === 'work' ? 'invalid JSON' : 'cleaned' }], stop_reason: 'end_turn' },
        } } } } });
      turns.push({ turnId: `turn-${seq}`, status: 'completed', startedAt: now, updatedAt: now + 1, terminalAt: now + 1,
        transcriptAnchors: { startUserMessageSeq: seq, userMessageSeqs: [seq], finalAssistantMessageSeq: seq + 1, endSeqInclusive: seq + 1 } });
    }
    return SessionPendingEnqueueByMachineResponseV1Schema.parse({ v: 1, result: { status: 'accepted', localId: request.localId } });
  } }));
  const processOptions = { storage: kit, directory, readActualConversation: true,
    machineAdmissionTransport: (request: Parameters<ApiMachineClient['enqueueSessionPendingByMachine']>[0],
      options: Parameters<ApiMachineClient['enqueueSessionPendingByMachine']>[1]) => machine.enqueueSessionPendingByMachine(request, options) };
  const worker = startConnectedAutomationWorker(startAutomationWorker, { token: 'token', credentials: { token: 'token', encryption: null }, machineId,
    coordinateWorkflowRun: workflowDaemonProcess(processOptions) });
  try {
    await worker.refreshAssignments();
    worker.handleServerUpdate({ id: 'queued', seq: 1, createdAt: 1, body: {
      t: 'automation-run-updated', runId, automationId: null, state: 'queued', scheduledAt: 1,
      startedAt: null, finishedAt: null, updatedAt: 1, machineId: null, targetMachineId: machineId,
    } });
    await observingFailure;
    expect(openRowProgress(kit, rowFor(kit, 'work')!)).toMatchObject({ reason: { code: 'invalid_result_contract' } });
    const owner = createWorkflowRunActionOwner({ resolveAccountId: async () => accountId, storage: kit,
      definitions: { get: async () => { throw new Error('unexpected_definition_read'); } },
      resolveEncryption: async () => ({ kind: 'available', witness: currentness }) });
    const actions = createWorkflowActionExecutor({ isWorkflowFeatureEnabled: async () => true,
      definitions: unexpectedWorkflowDefinitions(), runs: owner });
    const cancelled = WorkflowActionOutputSchemasV1['workflow.run.cancel'].parse(await actions({ actionId: 'workflow.run.cancel',
      input: { runId, expectedRevision: kit.run().revision },
      context: { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo' } }));
    if (cancelled.intent !== 'cancel_requested') throw new Error('Run Cancel did not request cancellation');
    // Deliver the persisted owner's intent across the genuine server-push boundary.
    worker.handleServerUpdate({ id: 'cancel', seq: 2, createdAt: 2, body: {
      t: 'automation-run-updated', runId, automationId: null, state: 'running', scheduledAt: 1,
      startedAt: 1, finishedAt: null, updatedAt: 2, machineId, targetMachineId: machineId,
      attempt: 1, workflowControl: cancelled.intent,
    } });
    await expect.poll(async () => (await worker.liveWorkProducer.read()).items.length).toBe(0);
    expect(kit.run(), JSON.stringify({ admissions, discarded,
      rows: kit.rows().map(row => openRowProgress(kit, row.index)) })).toMatchObject({ state: 'cancelled', workflowCustodyState: 'settled' });
    expect(admissions).toEqual(['work', 'failure', 'cleanup']);
    expect(discarded).toEqual([failureLocalId]);
    expect(rowFor(kit, 'failure')).toMatchObject({ lifecycle: 'cancelled' });
    expect(openRowProgress(kit, rowFor(kit, 'failure')!)).toMatchObject({ reason: { code: 'session_input_pending_retired' } });
    expect(rowFor(kit, 'cleanup')).toMatchObject({ lifecycle: 'completed' });
    expect(rowFor(kit, 'failure-later')).toBeUndefined();
    await workflowDaemonProcess(processOptions)({ runId, attempt: 1, expectedRevision: kit.run().revision,
      accountCurrentness: currentness, acceptedEnvelope });
    expect(admissions).toEqual(['work', 'failure', 'cleanup']);
  } finally { worker.stop(); await machine.shutdown(); }
});

describe('composed fresh-process reconstruction over durable rows', () => {
  it.each(['plain', 'e2ee'] as const)('continues the interrupted Group Always suffix and Run Always after stopping at a Wait (%s)', async mode => {
    const runId = 'c4545454-5454-4454-8454-545454545455';
    const directory = await projectDirectory();
    const { encryption, prepare } = await createDirectRunKeyFixture(mode);
    const { runCrypto, keyCensus } = await prepare(runId, 17);
    const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: retainedConversationDefaults(), blocks: [{
      kind: 'group', id: 'group', body: [step('work')], always: [
        { kind: 'wait', id: 'held', document: { text: 'Hold cleanup', references: [], attachments: [] } },
        step('group-cleanup'),
      ],
    }], onRunFailure: [step('must-not-run')], alwaysAtEnd: [step('run-cleanup')] };
    const acceptedEnvelope = await sealDirectAccepted({ runId, definition, directory, runCrypto });
    const kit = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope, keyCensus, hasCleanup: true });
    const restart = new AbortController();
    const sessionInput = sessionInputBoundary({ 'run-cleanup': 'failed' }, {
      onObserve: async label => {
        if (mode === 'e2ee' && label === 'run-cleanup' && !restart.signal.aborted) {
          restart.abort(new Error('daemon_restart'));
          restart.signal.throwIfAborted();
        }
      },
    });
    const claim = { runId, attempt: 0, expectedRevision: 0, accountCurrentness: encryption.witness, acceptedEnvelope };
    const process = { storage: kit, sessionInput, directory, encryption };
    const invocation = (id: string) => rowFor(kit, id, runCrypto);
    await expect(workflowDaemonProcess(process)(claim)).resolves.toMatchObject({ state: 'waiting_for_review' });
    const held = invocation('held')!;
    expect(held.lifecycle).toBe('waiting_for_review');

    // Home closes the review leaf and requeues the stopped Run for cleanup.
    kit.requestControl('cancel_requested');
    await kit.execute({ operation: 'transition', runId, parentAttempt: 1, expectedRevision: kit.run().revision,
      state: 'claimed', checkpointEnvelope: kit.checkpointEnvelope()! });
    const cleanupClaim = { ...claim, attempt: 1, expectedRevision: kit.run().revision };
    if (mode === 'e2ee') {
      await expect(workflowDaemonProcess(process)({ ...cleanupClaim, signal: restart.signal, storageSignal: restart.signal })).rejects.toThrow();
      expect(restart.signal.aborted).toBe(true);
      expect(invocation('group-cleanup')).toMatchObject({ lifecycle: 'completed' });
      expect(invocation('run-cleanup')).toMatchObject({ lifecycle: 'running' });
    }
    await workflowDaemonProcess(process)({ ...cleanupClaim, expectedRevision: kit.run().revision });

    expect(sessionInput.enqueue.mock.calls.map(([request]) => leafLabel(request.text)))
      .toEqual(['work', 'group-cleanup', 'run-cleanup']);
    expect(kit.run()).toMatchObject({ state: 'cancelled', workflowCustodyState: 'settled' });
    expect(kit.calls).toContainEqual(expect.objectContaining({ operation: 'transition', state: 'cancelled', errorCode: 'session_input_failed' }));
    expect(invocation('held')).toMatchObject({ id: held.id, lifecycle: 'cancelled' });
    expect(invocation('group-cleanup')).toMatchObject({ lifecycle: 'completed' });
    const failed = invocation('run-cleanup')!;
    expect(failed.lifecycle).toBe('failed');
    expect(openRowProgress(kit, failed, runCrypto)).toMatchObject({ reason: { code: 'session_input_failed' } });
  });

  it.each(['running', 'waiting_for_approval'] as const)('finishes Group and Run Always after Stop while a cleanup Agent input is %s', async lifecycle => {
    const runId = 'c4545454-5454-4454-8454-545454545456';
    const directory = await projectDirectory();
    const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: retainedConversationDefaults(), blocks: [{
      kind: 'group', id: 'group', body: [step('work')], always: [step('held'), step('group-cleanup')],
    }], onRunFailure: [step('must-not-run')], alwaysAtEnd: [step('run-cleanup')] };
    const acceptedEnvelope = await sealDirectAccepted({ runId, definition, directory });
    const kit = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope, hasCleanup: true });
    const sessionInput = sessionInputBoundary();
    const ordinaryReply = sessionInput.observe.getMockImplementation()!;
    const held = Promise.withResolvers<string>();
    const stop = new AbortController();
    const worker = new AbortController();
    const finishInput = new AbortController();
    onTestFinished(() => {
      worker.abort();
      finishInput.abort();
    });
    sessionInput.observe.mockImplementation(async request => {
      if (request.localId !== 'held') return await ordinaryReply(request);
      await request.onInputMaterialized?.(Date.now());
      if (lifecycle === 'waiting_for_approval') await request.onAttentionRequired?.('permission');
      held.resolve('held');
      try {
        request.signal?.throwIfAborted();
        if (!finishInput.signal.aborted) await once(finishInput.signal, 'abort', { signal: request.signal });
      } catch (error) {
        if (!request.signal?.aborted) throw error;
        return { ok: false, code: 'cancelled' };
      }
      return { ok: true, sessionId, localId: request.localId, result: { kind: 'final_text', text: 'Cleanup finished' } };
    });
    const running = workflowDaemonProcess({ storage: kit, sessionInput, directory })({ runId, attempt: 0,
      expectedRevision: 0, accountCurrentness: currentness, acceptedEnvelope, signal: stop.signal, storageSignal: worker.signal });
    expect(await Promise.race([held.promise, running])).toBe('held');
    expect(rowFor(kit, 'held')).toMatchObject({ lifecycle });

    await expect(kit.execute({ operation: 'cancel', runId, expectedRevision: kit.run().revision }))
      .resolves.toMatchObject({ intent: 'cancel_requested' });
    stop.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);
    // The admitted cleanup input settles independently of the Workflow Stop.
    finishInput.abort();
    await expect(running).resolves.toMatchObject({ state: 'cancelled' });
    expect(kit.run()).toMatchObject({ state: 'cancelled' });
    expect(sessionInput.cancel).not.toHaveBeenCalled();
    expect(rowFor(kit, 'held')).toMatchObject({ lifecycle: 'completed' });
    expect(rowFor(kit, 'group-cleanup')).toMatchObject({ lifecycle: 'completed' });
    expect(rowFor(kit, 'run-cleanup')).toMatchObject({ lifecycle: 'completed' });
    expect(sessionInput.enqueue.mock.calls.map(([request]) => leafLabel(request.text)))
      .toEqual(['work', 'held', 'group-cleanup', 'run-cleanup']);
  });

  it.each(['cancelled', 'completed', 'failed'] as const)('answers a hold, admits concurrent holds during confirmation, then Stops and settles running lanes (%s)', async terminal => {
    const runId = '91919191-9191-4191-8191-919191919191';
    const directory = await projectDirectory();
    const wait = (id: string) => ({ kind: 'wait' as const, id,
      document: { text: id, references: [], attachments: [] }, result: { kind: 'text' as const } });
    const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: retainedConversationDefaults(), blocks: [
      wait('scope'), { kind: 'parallel', id: 'lanes', maxConcurrent: 2, failurePolicy: 'collect_outcomes', branches: [
        { id: 'first', blocks: [wait('first-hold'), step('active')] },
        { id: 'second', blocks: [step('prelude'), wait('late-hold')] },
        { id: 'queued', blocks: [step('queued-must-not-admit')] },
      ] }, step('must-not-admit'),
    ] };
    const kit = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' },
      acceptedEnvelope: await sealDirectAccepted({ runId, definition, directory }) });
    const sessionInput = sessionInputBoundary();
    const claim = { runId, attempt: 0, expectedRevision: 0, accountCurrentness: currentness,
      acceptedEnvelope: kit.acceptedEnvelope()! };
    await expect(workflowDaemonProcess({ storage: kit, sessionInput, directory })(claim))
      .resolves.toMatchObject({ state: 'waiting_for_review' });
    const owner = createWorkflowRunActionOwner({ resolveAccountId: async () => accountId, storage: kit,
      definitions: { get: async () => { throw new Error('unexpected_definition_read'); } },
      resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
    });
    const actions = createWorkflowActionExecutor({ isWorkflowFeatureEnabled: async () => true,
      definitions: unexpectedWorkflowDefinitions(), runs: owner });
    const answer = async (id: string) => {
      const held = rowFor(kit, id)!;
      await actions({ actionId: 'workflow.run.invocations.complete_review', input: { runId,
        invocation: { recordId: held.id }, expectedContentRevision: held.contentRevision, mode: 'use_result', value: 'Accepted' },
        context: { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo' } });
    };
    await answer('scope');
    await kit.execute({ operation: 'transition', runId, parentAttempt: 1, expectedRevision: kit.run().revision,
      state: 'claimed', checkpointEnvelope: kit.checkpointEnvelope()! });
    const gate = () => {
      let resolve!: () => void;
      const promise = new Promise<void>(done => { resolve = done; });
      return { promise, resolve };
    };
    const preludeStarted = gate();
    const firstHoldEntered = gate();
    const releasePrelude = gate();
    const lateHoldEntered = gate();
    const confirmationStarted = gate();
    const releaseConfirmation = gate();
    const activeStarted = gate();
    const stopAccepted = gate();
    const physicallyStopped = gate();
    const controller = new AbortController();
    let refresh!: () => Promise<void>;
    let delayConfirmation = false;
    sessionInput.observe.mockImplementation(async request => {
      await request.onInputMaterialized?.(Date.now());
      if (request.localId === 'prelude') {
        preludeStarted.resolve(); await releasePrelude.promise;
        return { ok: true, sessionId, localId: request.localId, result: { kind: 'final_text', text: 'Ready' } };
      }
      activeStarted.resolve();
      if (request.signal) {
        await new Promise<void>(resolve => request.signal!.addEventListener('abort', () => resolve(), { once: true }));
        return { ok: false, code: 'cancelled' };
      }
      await physicallyStopped.promise;
      return { ok: true, sessionId, localId: request.localId, result: terminal === 'completed'
        ? { kind: 'final_text', text: 'Finished before stopping' }
        : terminal === 'failed' ? { kind: 'failed', message: 'Provider failed before stopping' }
          : { kind: 'cancelled', message: 'Provider stopped the turn' } };
    });
    sessionInput.cancel.mockImplementation(async () => { stopAccepted.resolve(); return { kind: 'turn_cancel_requested' }; });
    const coordinate = workflowDaemonProcess({ directory, sessionInput,
      onReviewEntered: async () => {
        if (rowFor(kit, 'first-hold')) firstHoldEntered.resolve();
        if (rowFor(kit, 'late-hold')) lateHoldEntered.resolve();
      },
      storage: { execute: async (operation, options) => {
        if (delayConfirmation && operation.operation === 'invocations.get' && operation.invocationId === rowFor(kit, 'first-hold')?.id) {
          delayConfirmation = false; confirmationStarted.resolve(); await releaseConfirmation.promise;
        }
        return kit.execute(operation, options);
      } },
    });
    const running = coordinate({ ...claim, attempt: 1, expectedRevision: kit.run().revision, signal: controller.signal,
      registerReviewHoldRefresh: callback => { refresh = callback; } });
    // Attach failure observation before opening the delayed network response.
    const settled = running.then(value => ({ value }), error => ({ error }));
    await preludeStarted.promise;
    await firstHoldEntered.promise;
    await new Promise<void>(resolve => setImmediate(resolve));
    delayConfirmation = true;
    const refreshing = refresh();
    const refreshed = refreshing.then(() => undefined, error => error);
    await confirmationStarted.promise;
    await answer('first-hold');
    releasePrelude.resolve();
    await lateHoldEntered.promise;
    await new Promise<void>(resolve => setImmediate(resolve));
    releaseConfirmation.resolve();
    expect(await refreshed).toBeUndefined();
    await activeStarted.promise;
    expect(kit.rows().some(row => row.index.lifecycle === 'waiting_for_capacity')).toBe(true);
    await expect(actions({ actionId: 'workflow.run.cancel', input: { runId, expectedRevision: kit.run().revision },
      context: { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo' } }))
      .resolves.toMatchObject({ intent: 'cancel_requested' });
    controller.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);
    await stopAccepted.promise;
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(kit.run()).toMatchObject({ state: 'running', workflowCustodyState: 'pending' });
    physicallyStopped.resolve();
    expect(await settled).toMatchObject({ value: { state: 'cancelled' } });
    expect(kit.rows().filter(row => row.index.lifecycle === 'cancel_requested').map(row => ({
      lifecycle: row.index.lifecycle, blockKind: openRowProgress(kit, row.index).blockKind,
      blockId: openRowProgress(kit, row.index).invocationPath.blockId,
      frame: openRowProgress(kit, row.index).frame,
    }))).toEqual([]);
    expect(WorkflowRunSummaryV1Schema.parse(kit.run())).toMatchObject({ state: 'cancelled', workflowCustodyState: 'settled',
      heldCount: 0, attentionRequired: false });
    expect(rowFor(kit, 'scope')?.lifecycle).toBe('completed');
    expect(rowFor(kit, 'first-hold')?.lifecycle).toBe('completed');
    expect(rowFor(kit, 'late-hold')?.lifecycle).toBe('cancelled');
    expect(rowFor(kit, 'active')?.lifecycle).toBe(terminal);
    expect(rowFor(kit, 'must-not-admit')).toBeUndefined();
    expect(rowFor(kit, 'queued-must-not-admit')).toBeUndefined();
  });

  it('parks a fail-stop parallel Run with an Agent result and a manual sibling both awaiting review', async () => {
    const runId = '714182e0-ebea-4935-8b0b-ffc3e8d7d72d';
    const directory = await projectDirectory();
    const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: retainedConversationDefaults(), blocks: [{
      kind: 'parallel', id: 'qa_holds', failurePolicy: 'fail_stop', branches: [
        { id: 'qa_use', blocks: [{
          kind: 'wait', id: 'qa_manual', document: { text: 'Provide the QA result', references: [], attachments: [] },
          result: { kind: 'text' },
        }] },
        { id: 'qa_generate', blocks: [step('qa_native', { pauseForReview: true })] },
      ],
    }] };
    const acceptedEnvelope = await sealDirectAccepted({ runId, definition, directory });
    const kit = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
    const sessionInput = sessionInputBoundary({ qa_native: { kind: 'final_text', text: 'QA_READY' } });

    await expect(workflowDaemonProcess({ storage: kit, sessionInput, directory })({
      runId, attempt: 0, expectedRevision: 0, accountCurrentness: currentness, acceptedEnvelope,
    })).resolves.toMatchObject({ state: 'waiting_for_review' });
    expect(kit.run()).toMatchObject({ state: 'waiting_for_review', heldCount: 2 });
    expect(rowFor(kit, 'qa_manual')).toMatchObject({ lifecycle: 'waiting_for_review' });
    const generated = rowFor(kit, 'qa_native')!;
    expect(generated).toMatchObject({ lifecycle: 'waiting_for_review' });
    expect(openRowProgress(kit, generated)).toMatchObject({ result: 'QA_READY' });
  });

  it('advances and settles a claimed Wait parent from its completed human leaf without an Agent input', async () => {
    const runId = '81818181-8181-4181-8181-818181818181';
    const directory = await projectDirectory();
    const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {}, blocks: [{
      kind: 'wait', id: 'confirm', document: { text: 'Confirm', references: [], attachments: [] },
      result: { kind: 'json', schema: { type: 'object', properties: { confirmed: { type: 'boolean' } },
        required: ['confirmed'], additionalProperties: false } },
    }] };
    const kit = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' },
      acceptedEnvelope: await sealDirectAccepted({ runId, definition, directory }) });
    const sessionInput = sessionInputBoundary();
    const claim = { runId, attempt: 0, expectedRevision: 0, accountCurrentness: currentness,
      acceptedEnvelope: kit.acceptedEnvelope()! };
    await expect(workflowDaemonProcess({ storage: kit, sessionInput, directory })(claim))
      .resolves.toMatchObject({ state: 'waiting_for_review' });
    const held = rowFor(kit, 'confirm')!;
    const runOwner = createWorkflowRunActionOwner({
      resolveAccountId: async () => accountId, storage: kit, definitions: { get: async () => { throw new Error('unexpected_definition_read'); } },
      resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
    });
    const actions = createWorkflowActionExecutor({ isWorkflowFeatureEnabled: async () => true,
      definitions: unexpectedWorkflowDefinitions(), runs: runOwner });
    await expect(actions({ actionId: 'workflow.run.invocations.complete_review',
      input: { runId, invocation: { recordId: held.id },
        expectedContentRevision: held.contentRevision, mode: 'use_result', value: { confirmed: true } },
      context: { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo' },
    })).resolves.toMatchObject({ disposition: 'completed', run: { state: 'queued' },
      invocation: { id: held.id, lifecycle: 'completed' } });
    expect(rowFor(kit, 'confirm')).toMatchObject({ id: held.id, lifecycle: 'completed' });
    expect(openRowProgress(kit, rowFor(kit, 'confirm')!).result).toEqual({ confirmed: true });
    // The claim service changes queued to claimed before handing the same
    // accepted snapshot to a replacement coordinator; this is storage state.
    await kit.execute({ operation: 'transition', runId, parentAttempt: 1,
      expectedRevision: kit.run().revision, state: 'claimed', checkpointEnvelope: kit.checkpointEnvelope()! });
    await expect(workflowDaemonProcess({ storage: kit, sessionInput, directory })({ ...claim,
      attempt: 1, expectedRevision: kit.run().revision })).resolves.toEqual({ state: 'succeeded', settledTerminalCustody: true });
    expect(kit.run()).toMatchObject({ state: 'succeeded', workflowCustodyState: 'settled' });
    expect(openRowProgress(kit, kit.rows().find(row => row.index.parentRecordId === null)!.index).stepProgress)
      .toMatchObject({ completed: 1, total: 1 });
    expect(openWorkflowCheckpointStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'checkpoint', accountId, runId },
      envelope: parseWorkflowStoredContentEnvelopeV1(kit.checkpointEnvelope()!),
    })).toMatchObject({ kind: 'available', content: { frontier: { nextBlockOrdinal: 1 }, nextSequence: '2' } });
    expect(sessionInput.enqueue).not.toHaveBeenCalled();
    expect(sessionInput.observe).not.toHaveBeenCalled();
  });
});

describe('composed control across admitted siblings', () => {
  it('closes a held native result while retaining a completed fail-stop sibling', async () => {
    const runId = '50505050-5050-4050-8050-505050505050';
    const directory = await projectDirectory();
    const definition: WorkflowDefinitionV1 = {
      version: 1,
      inputs: [],
      defaults: retainedConversationDefaults(),
      blocks: [{
        kind: 'parallel',
        id: 'fan',
        failurePolicy: 'fail_stop',
        branches: [
          { id: 'held', blocks: [step('held-turn', { pauseForReview: true }), step('must-not-start')] },
          { id: 'failure', blocks: [step('failed-turn')] },
          { id: 'completed', blocks: [step('completed-turn')] },
        ],
      }],
    };
    const kit = createWorkflowRunStorageTestkit({
      runId, machineId, origin: { kind: 'direct' },
      acceptedEnvelope: await sealDirectAccepted({ runId, definition, directory }),
    });

    const sessionInput = sessionInputBoundary({ 'failed-turn': 'failed' }, {
      onObserve: async (label) => {
        if (label !== 'failed-turn') return;
        await vi.waitFor(() => {
          expect(rowFor(kit, 'held-turn')?.lifecycle).toBe('waiting_for_review');
          expect(rowFor(kit, 'completed-turn')?.lifecycle).toBe('completed');
        });
      },
    });
    await expect(workflowDaemonProcess({ storage: kit, sessionInput, directory })({
      runId, attempt: 0, expectedRevision: kit.run().revision,
      accountCurrentness: currentness, acceptedEnvelope: kit.acceptedEnvelope()!,
    })).resolves.toMatchObject({ state: 'interrupted' });
    expect(rowFor(kit, 'failed-turn')?.lifecycle).toBe('failed');
    const held = rowFor(kit, 'held-turn')!;
    expect(held.lifecycle).toBe('cancelled');
    expect(openRowProgress(kit, held)).toMatchObject({ reason: { code: expect.stringMatching(/^container_fail_stop:/) } });
    expect(openRowProgress(kit, rowFor(kit, 'completed-turn')!)).toMatchObject({ result: 'completed-turn' });
    expect(rowFor(kit, 'must-not-start')).toBeUndefined();
  });

  it('drains an already admitted fail-stop sibling instead of aborting it when pause closes the next admission', async () => {
    const runId = '55555555-5555-4555-8555-555555555555';
    const directory = await projectDirectory();
    const definition: WorkflowDefinitionV1 = {
      version: 1,
      inputs: [],
      defaults: retainedConversationDefaults(),
      blocks: [{
        kind: 'parallel',
        id: 'fan',
        failurePolicy: 'fail_stop',
        branches: [
          { id: 'slow', blocks: [step('slow-1')] },
          { id: 'quick', blocks: [step('quick-1'), step('quick-2')] },
        ],
      }],
    };
    const kit = createWorkflowRunStorageTestkit({
      runId, machineId, origin: { kind: 'direct' },
      acceptedEnvelope: await sealDirectAccepted({ runId, definition, directory }),
    });

    let releaseSlow!: () => void;
    const slowSettles = new Promise<void>((resolve) => { releaseSlow = resolve; });
    let markSlowAdmitted!: () => void;
    const slowAdmitted = new Promise<void>((resolve) => { markSlowAdmitted = resolve; });
    let slowAborted = false;
    const sessionInput = sessionInputBoundary({}, {
      onObserve: async (label, signal) => {
        // Pause tests an already admitted sibling, not competing preparation.
        if (label === 'quick-1') await slowAdmitted;
        if (label !== 'slow-1') return;
        markSlowAdmitted();
        signal?.addEventListener('abort', () => { slowAborted = true; });
        await slowSettles;
      },
    });

    let pauseRequested = false;
    const storage = {
      execute: async (operation: WorkflowRunStorageTestkitOperation, options?: Readonly<{ signal?: AbortSignal }>) => {
        if (!pauseRequested && String(operation.operation) === 'invocations.fact' && String(operation.lifecycle) === 'completed') {
          // `quick-1` is the only leaf that can settle while `slow-1` is gated.
          pauseRequested = true;
          const committed = await kit.execute(operation, options);
          kit.requestControl('pause_requested');
          return committed;
        }
        const result = await kit.execute(operation, options);
        // Release the admitted sibling only once the coordinator has actually
        // observed the pause at the next admission boundary.
        if (pauseRequested && String(operation.operation) === 'get') setTimeout(releaseSlow, 0);
        return result;
      },
    };

    await expect(workflowDaemonProcess({ storage, sessionInput, directory })({
      runId, attempt: 0, expectedRevision: kit.run().revision,
      accountCurrentness: currentness, acceptedEnvelope: kit.acceptedEnvelope()!,
    } as never)).resolves.toMatchObject({ state: 'paused' });

    expect(slowAborted).toBe(false);
    expect(rowFor(kit, 'slow-1')?.lifecycle).toBe('completed');
    expect(rowFor(kit, 'quick-1')?.lifecycle).toBe('completed');
    expect(rowFor(kit, 'quick-2')).toBeUndefined();
    expect(kit.run().state).toBe('paused');
  });
});
