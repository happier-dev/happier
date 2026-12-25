import { describe, expect, it } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol/actions';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { materializeWorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import type { WorkflowActionLeafV1, WorkflowDefinitionV1, WorkflowValueReference } from '@happier-dev/protocol/workflows';
import { MENTION_KIND_V1 } from '@happier-dev/protocol/runtime/input/mentionRefV1';
import { formatInlineReferenceTokenV1 } from '@happier-dev/protocol/runtime/input/inlineReferenceTokenV1';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createWorkflowCoordinator } from './coordinator';
import { buildWorkflowActionContext } from './workflowActionContext';
import { createInMemoryWorkflowCoordinatorStore } from './workflowCoordinator.testkit';

const event = { pluginId: 'example.pull-requests', localId: 'opened' };
const reference = { kind: 'trigger_event', event, path: ['title'] } satisfies WorkflowValueReference;
const setting = { kind: 'input', name: 'configuration', path: ['notSet'] } satisfies WorkflowValueReference;
const workspace = { machineId: 'machine', directory: '/repo', checkoutRootPath: '/repo' };

async function runMessage(admission: 'event' | 'manual', binding: 'text' | 'whole' | 'optional' | 'configured' | 'configuredWhole' = 'text', nested = false,
  sendResult: unknown = { status: 'accepted', localId: 'event-message' }) {
  const mention = { kind: MENTION_KIND_V1.workflowInput, ref: 'workflowInput:0', label: 'Pull request title' };
  const token = { ...mention, token: formatInlineReferenceTokenV1(mention) };
  const leaf: WorkflowActionLeafV1 = { kind: 'action', id: 'message', actionId: 'session.message.send', input: {
    sessionId: { kind: 'literal', value: 'destination' }, reply: { kind: 'literal', value: 'none' },
    message: binding === 'whole' ? reference : binding === 'configuredWhole' ? setting : binding === 'optional' || binding === 'configured' ? { kind: 'literal', value: 'Review this pull request' }
      : { kind: 'text', document: { text: `PR: ${token.token}`, references: [token] }, input: [reference] },
    ...(binding === 'optional' ? { modelOverride: reference } : binding === 'configured' ? { modelOverride: setting } : {}),
  } };
  const definition = { version: 1, defaults: {}, inputs: [{ name: 'configuration', valueType: 'json', required: false }], blocks: [leaf] } satisfies WorkflowDefinitionV1;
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
  if (!accepted.ok) return { result: { state: 'refused', error: accepted.error }, messages: [], store: createInMemoryWorkflowCoordinatorStore() };
  const messages: string[] = [];
  const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), sessionSendMessage: async request => {
    messages.push(request.message);
    return sendResult;
  } });
  const store = createInMemoryWorkflowCoordinatorStore();
  const coordinator = createWorkflowCoordinator({ store,
    executeStep: async () => { throw new Error('Message does not run an Agent'); },
    resolveWorkspace: async () => ({ ok: true, workspace }),
    action: { executor, buildContext: async params => buildWorkflowActionContext(params),
      observeRun: async () => { throw new Error('Message does not observe a Run'); } } });
  const result = await coordinator.run({ ...accepted.snapshot, runId: `event-${admission}-${binding}` });
  return { result, messages, store };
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
