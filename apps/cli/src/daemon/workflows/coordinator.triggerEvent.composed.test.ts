import { describe, expect, it } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol/actions';
import { deriveWorkflowSessionInputLocalIdV2 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { createRecoveredWorkflowInvocationProgress } from '@happier-dev/protocol/actions/executor/workflowInvocationRecoveryProgress';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { materializeWorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import type { WorkflowActionLeafV1, WorkflowDefinitionV1, WorkflowValueReference } from '@happier-dev/protocol/workflows';
import { MENTION_KIND_V1 } from '@happier-dev/protocol/runtime/input/mentionRefV1';
import { formatInlineReferenceTokenV1 } from '@happier-dev/protocol/runtime/input/inlineReferenceTokenV1';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createWorkflowCoordinator, type WorkflowActionExecutor } from './coordinator';
import { prepareWorkflowMessageDeliveryObservation } from './invocationRecoveryObserver';
import { buildWorkflowActionContext } from './workflowActionContext';
import { createInMemoryWorkflowCoordinatorStore } from './workflowCoordinator.testkit';

const event = { pluginId: 'example.pull-requests', localId: 'opened' };
const reference = { kind: 'trigger_event', event, path: ['title'] } satisfies WorkflowValueReference;
const setting = { kind: 'input', name: 'configuration', path: ['notSet'] } satisfies WorkflowValueReference;
const workspace = { machineId: 'machine', directory: '/repo', checkoutRootPath: '/repo' };

async function runMessage(admission: 'event' | 'manual', binding: 'text' | 'whole' | 'optional' | 'configured' | 'configuredWhole' = 'text', nested = false,
  sendResult: unknown = { status: 'accepted', localId: 'event-message' }, continueOnFailure = false, handlerResult?: unknown,
  ownComputer?: Readonly<{
    send: (localId: string) => unknown;
    observeMessageDelivery: NonNullable<WorkflowActionExecutor['observeMessageDelivery']>;
  }>) {
  const mention = { kind: MENTION_KIND_V1.workflowInput, ref: 'workflowInput:0', label: 'Pull request title' };
  const token = { ...mention, token: formatInlineReferenceTokenV1(mention) };
  const leaf: WorkflowActionLeafV1 = { kind: 'action', id: 'message', actionId: 'session.message.send', input: {
    sessionId: { kind: 'literal', value: 'destination' }, reply: { kind: 'literal', value: 'none' },
    message: binding === 'whole' ? reference : binding === 'configuredWhole' ? setting : binding === 'optional' || binding === 'configured' ? { kind: 'literal', value: 'Review this pull request' }
      : { kind: 'text', document: { text: `PR: ${token.token}`, references: [token] }, input: [reference] },
    ...(binding === 'optional' ? { modelOverride: reference } : binding === 'configured' ? { modelOverride: setting } : {}),
  } };
  const followup = (id: string, message: string): WorkflowActionLeafV1 => ({ ...leaf, id, input: {
    ...leaf.input, message: { kind: 'literal', value: message },
  } });
  const blocks = continueOnFailure ? [
    { ...leaf, onFailure: { then: 'continue' as const, steps: [followup('recover', 'Failure handler')] } },
    followup('next', 'Next step'),
  ] : [leaf];
  const definition = { version: 1, defaults: {}, inputs: [{ name: 'configuration', valueType: 'json', required: false }], blocks } satisfies WorkflowDefinitionV1;
  const accepted = await materializeWorkflowAcceptedSnapshotV1({
    definition: nested ? { ...definition, blocks: [{ kind: 'workflow', id: 'nested', workflowRef: 'builtin:event-message', input: {} }] } : definition,
    context: { source: { kind: 'inline' }, inputs: { configuration: { other: true } }, machineId: workspace.machineId, executionTarget: { kind: 'session' },
      workspaceTarget: { project: workspace }, authorization: { principal: { kind: 'host' } } },
    admission: admission === 'event' ? { kind: 'trigger', workDepth: 0,
      eventOccurrence: { event, payload: { title: 'Fix the build', unrelated: 'private' } },
      admitLeaf: async () => { throw new Error('Message does not admit an Agent'); } } : { kind: 'user' },
    effects: { resolveTargetAvailability: async () => true,
      readWorkflowDefinition: async () => ({ definition, sourceKey: 'builtin:event-message' }),
      resolveSessionTarget: async sessionId => typeof sessionId === 'string'
        ? { address: { serverId: 'home', sessionId }, machineId: workspace.machineId } : null,
      readActionContract: async () => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec('session.message.send'))) },
  });
  if (!accepted.ok) return { result: { state: 'refused', error: accepted.error }, messages: [], store: createInMemoryWorkflowCoordinatorStore(), run: undefined };
  const messages: string[] = [];
  const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), sessionSendMessage: async request => {
    messages.push(request.message);
    if (ownComputer) {
      const input = request.context.workflowSessionInput;
      if (!input || request.context.executionRunTargetMachineId !== workspace.machineId
        || request.sessionId !== 'destination' || request.actionCaller?.kind !== 'workflowRun') {
        throw new Error('Expected the owner Workflow to send to its own Session on its own computer');
      }
      return ownComputer.send(deriveWorkflowSessionInputLocalIdV2(input));
    }
    return messages.length === 1 ? sendResult : handlerResult ?? sendResult;
  } });
  const store = createInMemoryWorkflowCoordinatorStore();
  const coordinator = createWorkflowCoordinator({ store,
    executeStep: async () => { throw new Error('Message does not run an Agent'); },
    resolveWorkspace: async () => ({ ok: true, workspace }),
    action: { executor, buildContext: async params => buildWorkflowActionContext(params),
      ...(ownComputer ? { observeMessageDelivery: ownComputer.observeMessageDelivery } : {}),
      observeRun: async () => { throw new Error('Message does not observe a Run'); } } });
  const run = () => coordinator.run({ ...accepted.snapshot, runId: `event-${admission}-${binding}` });
  return { result: await run(), messages, store, run };
}

describe('Event-admitted workflow values through the coordinator', () => {
  it.each(['event', 'manual'] as const)('renders Message values for %s admission', async admission => {
    const { result, messages } = await runMessage(admission);
    expect(result).toMatchObject({ state: 'succeeded' });
    expect(messages).toEqual([admission === 'event' ? 'PR: Fix the build' : 'PR: ']);
  });

  it('fails an absent required whole Message binding before any send', async () => {
    const { result, messages, store } = await runMessage('manual', 'whole');
    expect(result).toMatchObject({ state: 'failed', reason: 'invalid_input' });
    expect(messages).toEqual([]);
    expect(store.list().find(row => row.blockId === 'message')).toMatchObject({ lifecycle: 'failed', reason: 'invalid_input' });
  });
  it('omits an absent optional whole Message binding', async () => {
    const { result, messages } = await runMessage('manual', 'optional');
    expect(result).toMatchObject({ state: 'succeeded' });
    expect(messages).toEqual(['Review this pull request']);
  });
  it('omits an optional field whose part of a Workflow input was not set, and refuses a required one', async () => {
    const { result, messages } = await runMessage('manual', 'configured');
    expect(result, JSON.stringify(result)).toMatchObject({ state: 'succeeded' });
    expect(messages).toEqual(['Review this pull request']);
    const required = await runMessage('manual', 'configuredWhole');
    expect(required.result).toMatchObject({ state: 'refused', error: { code: 'invalid_input', blockId: 'message' } });
    expect(required.messages).toEqual([]);
  });
  it.each([
    { cause: 'machine_reach_denied', state: 'failed' },
    { cause: 'session_access_forbidden', state: 'interrupted' },
  ] as const)('settles a refused Message as a failed step carrying the input owner\'s typed cause ($cause)', async ({ cause, state }) => {
    const failureCause = { phase: 'session.input.machine_drive_reach', errorClass: 'HttpStatusError',
      errorCode: cause, httpStatus: 403 };
    const refusal = { status: 'rejected', code: 'session_input_unauthorized', failureCause };
    const { result, store } = await runMessage('manual', 'optional', false, refusal);
    // The Run's admitted Machine reach is frozen, so no recovery of this Run can pass a reach refusal.
    expect(result).toMatchObject({ state, reason: 'session_input_unauthorized' });
    expect(store.list().find(row => row.blockId === 'message')).toMatchObject({ lifecycle: 'failed',
      reason: 'session_input_unauthorized', failureCause, result: refusal });
  });
  const localId = 'event-message';
  const refusedStart = { status: 'failed', localId, code: 'resume_failed',
    admissionResult: { status: 'accepted', localId },
    errorDetail: { kind: 'launch_error', code: 'requester_session_custody_unavailable',
      message: 'The requester Session credential custody is unavailable.' } };
  it('fails a Run when the admitted Message was settled without delivery', async () => {
    const { result, messages, store } = await runMessage('manual', 'optional', false, refusedStart);
    expect(result).toMatchObject({ state: 'interrupted', reason: refusedStart.errorDetail.code });
    expect(store.list().find(row => row.blockId === 'message')).toMatchObject({ lifecycle: 'failed',
      reason: refusedStart.errorDetail.code, result: refusedStart });
    expect(messages).toEqual(['Review this pull request']);
  });

  it.each([
    { status: 'replied', localId, outcome: { kind: 'answer', text: 'Ready' } },
    { status: 'accepted', localId },
    { status: 'accepted', localId, startFailure: refusedStart.errorDetail },
    { status: 'failed', localId, code: 'session_input_turn_failed' },
    { status: 'held', localId, code: 'session_input_target_unavailable',
      failureCause: { phase: 'session.input.machine_drive_reach', errorCode: 'held_by_person', errorClass: 'Error', httpStatus: null } },
    { status: 'outcomeUnknown', localId, code: 'session_input_pending' },
    { status: 'outcomeUnknown', localId, code: 'session_input_pending',
      settlementResult: { status: 'failed', localId, code: 'session_input_turn_failed' } },
  ])('retains the send receipt and existing completion for $status', async receipt => {
    const { result, store } = await runMessage('manual', 'optional', false, receipt);
    expect(result).toMatchObject({ state: 'succeeded' });
    expect(store.list().find(row => row.blockId === 'message')).toMatchObject({ lifecycle: 'completed', result: receipt });
  });

  it('sends once on an explicit Retry of the failed attempt', async () => {
    const { result, messages, store, run } = await runMessage(
      'manual', 'optional', false, refusedStart, false, { status: 'accepted', localId },
    );
    expect(result).toMatchObject({ state: 'interrupted', reason: refusedStart.errorDetail.code });
    await expect(run?.()).resolves.toMatchObject({ state: 'interrupted', reason: refusedStart.errorDetail.code });
    expect(messages).toEqual(['Review this pull request']);
    const prior = store.list().find(row => row.blockId === 'message');
    if (!prior || !run) throw new Error('Expected the failed Message invocation');
    const retry = await store.admitReplacement({ kind: 'retry', prior, recordId: 'message-retry' });
    await expect(run()).resolves.toMatchObject({ state: 'succeeded' });
    await expect(run()).resolves.toMatchObject({ state: 'succeeded' });
    expect(store.read(retry.key)).toMatchObject({ lifecycle: 'completed', previousAttemptRecordId: prior.recordId });
    expect(messages).toEqual(['Review this pull request', 'Review this pull request']);
  });

  it.each([false, true])("retries the owner’s refused message under its existing Session input ID (another refusal: %s)", async refuseAgain => {
    const admitted: string[] = [];
    let repaired = false;
    const refusal = (localId: string) => ({
      status: 'failed' as const, localId, code: 'resume_failed' as const,
      admissionResult: { status: 'accepted' as const, localId },
      errorDetail: { kind: 'launch_error' as const, code: 'SESSION_DIRECTORY_MISSING', message: 'Session directory missing' },
    });
    const { result, store, run } = await runMessage('manual', 'optional', false, undefined, false, undefined, {
      send: localId => {
        admitted.push(localId);
        return repaired ? { status: 'accepted', localId } : refusal(localId);
      },
      observeMessageDelivery: (execution, signal) => prepareWorkflowMessageDeliveryObservation({
        credentials: { token: 'owner', encryption: null }, machineId: workspace.machineId, execution, signal,
        observeSession: async ({ localId, sessionId }) => ({
          ok: true, sessionId, localId, result: { kind: 'terminal_no_result', reason: 'missing_final_assistant_text' },
          ...(repaired ? {} : { blockedSend: { ok: false as const, message: 'Session directory missing',
            code: 'resume_failed' as const, settlementResult: refusal(localId) } }),
        }),
      }),
    });
    expect(result).toMatchObject({ state: 'interrupted' });
    let prior = store.list().find(row => row.blockId === 'message');
    const [originalId] = admitted;
    if (!prior || !run || !originalId) throw new Error('Expected the owner’s original input');
    expect(prior.result).toMatchObject(refusal(originalId));
    const retryOriginal = async (previous: NonNullable<typeof prior>, recordId: string) => {
      const bound = await store.readInvocationBindingRow(previous.recordId);
      if (!bound) throw new Error('Expected the prior Action progress');
      const progress = createRecoveredWorkflowInvocationProgress({
        prior: bound.progress, priorRecordId: previous.recordId, attempt: String(previous.attempt + 1),
        input: { kind: 'original' }, conversation: 'fresh_agent',
      });
      const { recovery: _recovery, ...row } = await store.admitReplacement({ kind: 'retry', prior: previous, recordId });
      const replacement = progress.recovery ? { ...row, recovery: progress.recovery } : row;
      store.records.set(replacement.key, replacement);
      return replacement;
    };
    if (refuseAgain) {
      const retry = await retryOriginal(prior, 'refused-again');
      await expect(run()).resolves.toMatchObject({ state: 'interrupted' });
      prior = store.read(retry.key);
      if (!prior) throw new Error('Expected the refused Retry');
      expect(prior.result).toMatchObject(refusal(originalId));
    }
    repaired = true;
    const recovered = await retryOriginal(prior, 'repaired');
    await expect(run()).resolves.toMatchObject({ state: 'succeeded' });
    expect(admitted).toEqual([originalId]);
    expect(store.read(recovered.key)?.result).toMatchObject({ status: 'accepted', localId: originalId });
  });

  it('takes the failure branch and continues with the next step', async () => {
    const handled = { status: 'accepted', localId };
    const { result, messages, store } = await runMessage('manual', 'optional', false, refusedStart, true, handled);
    expect(result).toMatchObject({ state: 'succeeded' });
    expect(store.list().find(row => row.blockId === 'message')).toMatchObject({ lifecycle: 'failed',
      reason: refusedStart.errorDetail.code, result: refusedStart });
    expect(messages).toEqual(['Review this pull request', 'Failure handler', 'Next step']);
  });

  it('settles a typed Machine reach Action failure as a failed Run with its rule unchanged', async () => {
    const details = { rule: { kind: 'own_machine' } };
    const { result, store } = await runMessage('manual', 'optional', false,
      { ok: false, errorCode: 'machine_reach_denied', error: 'machine_reach_denied', details, effectAttempted: false });
    expect(result).toMatchObject({ state: 'failed', reason: 'machine_reach_denied' });
    expect(store.list().find(row => row.blockId === 'message')).toMatchObject({ lifecycle: 'failed',
      reason: 'machine_reach_denied', result: details });
  });
  it('carries sealed Event values into a child Workflow frame', async () => {
    const { result, messages } = await runMessage('event', 'text', true);
    expect(result).toMatchObject({ state: 'succeeded' });
    expect(messages).toEqual(['PR: Fix the build']);
  });
});
