import { expect, it, vi } from 'vitest';

import { buildActionExecuteResultFromRecordedApprovalExecution, createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { ActionsSettingsV1Schema, type WorkflowDefinitionV1 } from '@happier-dev/protocol';
import { ApprovalRequestV2Schema, type ApprovalRequest } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { workflowRunRevisionRecordIdV1 } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { openWorkflowRunRevisionRecordV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';

import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { accountId, currentness, openRowProgress, sessionId, sessionInputBoundary, step } from './composedWorkflowHarness.composed.testkit';
import { omissionDefinition, startRunForOmissionRepair } from './composedWorkflowHarnessCases.composed.testkit';
import { WorkflowRuntimeInterruption } from './coordinator';
import { buildWorkflowActionContext, createWorkflowActionReplayPolicyReader } from './workflowActionContext';
import { createWorkflowActionAdmissionReader } from './workflowActionAdmission';
import { createWorkflowApprovedOperationReader } from './workflowApprovedOperation';

const person = { surface: 'ui', authority: 'present_user', serverId: 'server-1',
  serverIdentityId: 'server-1', runtimeAccountId: accountId, callerPermissionMode: 'safe-yolo' } as const;

it.each([
  { start: 'person', edit: 'settings' },
  { start: 'person', edit: 'stdin after restart' },
  { start: 'approved Agent', edit: 'settings' },
  { start: 'person', edit: 'settings with saved Ask' },
] as const)('asks for Agent edits to a Run started by $start ($edit)', async ({ start, edit }) => {
  const source = step('source');
  const command = (id: string, value: string) => ({
    kind: 'action', id, actionId: 'machines.command.run', input: {
      command: { kind: 'literal', value: 'printf fixture' },
      stdin: { kind: 'literal', value },
    },
  } as const);
  const target = command('changed', 'original');
  const untouched = command('untouched', 'untouched');
  const moved = command('moved', 'moved');
  const restored = command('restored', 'restored');
  const savedAsk = { kind: 'action', id: 'saved-ask', actionId: 'webhooks.call', input: {
    url: { kind: 'literal', value: 'https://example.test/workflow' },
    body: { kind: 'literal', value: 'saved' },
  } } as const;
  const added = { ...savedAsk, id: 'added', input: { ...savedAsk.input, body: { kind: 'literal', value: 'added' } } } as const;
  const original = omissionDefinition([source, target, untouched, moved, restored, savedAsk]);
  const edited = edit === 'stdin after restart' ? command('changed', 'agent input') : { ...target, timeoutMs: 120_000 };
  const reread = { ...restored, timeoutMs: 140_000 };
  const amended = omissionDefinition([source, edited, added, untouched, moved, { ...restored, timeoutMs: 130_000 }, savedAsk]);
  const ready = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const firstLifetime = new AbortController();
  const sessionInput = sessionInputBoundary({}, { onObserve: async (id, signal) => {
    if (id !== source.id) return;
    if (firstLifetime.signal.aborted) return;
    const stopped = Promise.withResolvers<void>();
    const abort = () => stopped.reject(signal?.reason);
    signal?.throwIfAborted();
    signal?.addEventListener('abort', abort, { once: true });
    ready.resolve();
    try { await Promise.race([release.promise, stopped.promise]); }
    finally { signal?.removeEventListener('abort', abort); }
  } });
  const approvals = new Map<string, ApprovalRequest>();
  const effects: unknown[] = [];
  const asked: unknown[] = [];
  let readReplay: ReturnType<typeof createWorkflowActionReplayPolicyReader>;
  let readApproved: ReturnType<typeof createWorkflowApprovedOperationReader>;
  const executor = createActionExecutor({
    ...createUnavailableActionTransportDeps(),
    readApprovedOperation: request => request.runId ? readApproved({ ...request, runId: request.runId }) : Promise.resolve(null),
    machineCommandRun: async (input, context) => {
      if (context.actionCaller?.kind === 'workflowRun' && input.stdin === (edit === 'stdin after restart' ? 'agent input' : 'original')
        && asked.includes(input.stdin)) {
        const replay = await readReplay(context);
        expect(replay?.actionCaller).toMatchObject({ kind: 'workflowRun' });
        expect(replay?.actionCaller).not.toHaveProperty('stepSavedByOwner');
      }
      effects.push(input.stdin);
      return { exitCode: 0, stdout: 'fixture', stderr: '' };
    },
    webhookCall: async input => { effects.push(input.body); return { status: 200, body: 'received' }; },
    approvalsCreate: async ({ request }) => {
      const artifactId = `ask-${approvals.size + 1}`;
      approvals.set(artifactId, ApprovalRequestV2Schema.parse(request));
      return { artifactId };
    },
    approvalsGet: async ({ artifactId }) => approvals.get(artifactId) ?? null,
    approvalsUpdate: async ({ artifactId, request }) => {
      approvals.set(artifactId, ApprovalRequestV2Schema.parse(request));
      return { ok: true };
    },
    isApprovalExecutionOriginCurrent: async () => true,
  });
  const resolvePolicy = async (execution: Parameters<typeof buildWorkflowActionContext>[0]) => ({
    ...buildWorkflowActionContext(execution), serverId: person.serverId, serverIdentityId: person.serverIdentityId,
    runtimeAccountId: accountId,
    ...(edit === 'settings with saved Ask' ? { actionsSettings: ActionsSettingsV1Schema.parse({
      v: 1, actions: { 'webhooks.call': { approvalRequiredSurfaces: ['agent'] } },
    }) } : {}),
  });
  const run = await startRunForOmissionRepair(original, { sessionInput, action: {
    executor, buildContext: resolvePolicy,
    observeApproval: async ({ artifactId, onApproved }) => {
      const approval = approvals.get(artifactId);
      expect(approval?.status).toBe('open');
      const operand = approval?.actionArgs as { stdin?: unknown; body?: unknown } | undefined;
      const value = operand?.stdin ?? operand?.body;
      asked.push(value);
      expect(effects).not.toContain(value);
      await onApproved?.();
      await expect(executor.execute('approval.request.decide', { artifactId, decision: 'approve' }, person))
        .resolves.toMatchObject({ ok: true });
      const recorded = buildActionExecuteResultFromRecordedApprovalExecution(approvals.get(artifactId)!);
      if (!recorded) throw new Error('Approval replay did not settle');
      return recorded;
    },
    observeRun: async () => { throw new Error('These Actions do not start a detached Run'); },
  } }, undefined, undefined, undefined, { starter: accountId, editor: accountId,
    ...(start === 'approved Agent' ? { approvedStart: { parent: { actionId: 'workflow.run.start', input: {} },
      approvedBy: { accountId }, steps: [{ actionId: target.actionId, input: { command: target.input.command.value, stdin: target.input.stdin.value } }],
    } } : {}), originSession: true });
  const admissionPorts = { storage: run.storage, nativeAccountId: accountId,
    resolveEncryption: async () => ({ kind: 'available' as const, witness: currentness }) };
  readReplay = createWorkflowActionReplayPolicyReader(createWorkflowActionAdmissionReader(admissionPorts), resolvePolicy);
  readApproved = createWorkflowApprovedOperationReader(admissionPorts);
  const agent = { ...person, surface: 'agent', authority: 'account_automation', defaultSessionId: sessionId,
    actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
    actionRequestAttributionV1: { requestRef: 'agent-edit', origin: null, persona: { serverId: person.serverId, sessionId },
      requester: { accountId, serverId: person.serverId } } } as const;
  const editRun = (expectedRevision: number, definition: WorkflowDefinitionV1, authoredByAgent = true) => run.owner.execute({
    actionId: 'workflow.run.update', input: { runId: run.runId, requestId: `edit-${expectedRevision}`, expectedRevision, definition },
    context: authoredByAgent ? agent : person,
  });
  const first = run.coordinate(0, firstLifetime.signal);
  let running = first;
  void first.then(() => ready.reject(new Error('Run ended before the edit')), ready.reject);
  try {
    await ready.promise;
    await expect(editRun(0, amended)).resolves.toEqual({ kind: 'accepted', revision: 1 });
    await expect(run.owner.execute({ actionId: 'workflow.run.get', context: agent,
      input: { runId: run.runId, includeEditableSteps: true, includeUsage: false } }))
      .resolves.toMatchObject({ editor: { kind: 'available',
        steps: expect.arrayContaining([expect.objectContaining({ blockId: target.id, literalInputNames: ['stdin'] })]) } });
    const selector = { recordId: workflowRunRevisionRecordIdV1(run.runId, accountId, 'edit-0') };
    const stored = await run.storage.execute({ operation: 'run-revisions.read', runId: run.runId, selector });
    expect.soft(openWorkflowRunRevisionRecordV1({ mode: 'plain', accountId, runId: run.runId, selector,
      revisionRecord: (stored as { revisionRecord?: unknown }).revisionRecord }))
      .toMatchObject({ kind: 'available', content: { agentEdited: true } });
    await expect(editRun(1, omissionDefinition([source, moved, edited, added, untouched, reread, savedAsk]), false))
      .resolves.toEqual({ kind: 'accepted', revision: 2 });
    if (edit === 'stdin after restart') {
      firstLifetime.abort(new WorkflowRuntimeInterruption());
      await expect(first).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
      await run.storage.execute({ operation: 'transition', runId: run.runId, parentAttempt: 1,
        expectedRevision: run.storage.run().revision, state: 'claimed', checkpointEnvelope: run.storage.checkpointEnvelope()! });
      running = run.coordinate(1);
    }
    release.resolve();
    const outcome = await running;
    expect(outcome, JSON.stringify({ outcome, asked, effects, failed: run.storage.rows().filter(({ index }) =>
      index.lifecycle === 'failed').map(({ index }) => openRowProgress(run.storage, index)) })).toMatchObject({ state: 'succeeded' });
    const changed = edit === 'stdin after restart' ? 'agent input' : 'original';
    expect(asked).toEqual([changed, 'added', ...(edit === 'settings with saved Ask' ? ['saved'] : [])]);
    expect(effects).toEqual(['moved', changed, 'added', 'untouched', 'restored', 'saved']);
  } finally {
    release.resolve();
    await Promise.allSettled([first, running]);
  }
});
