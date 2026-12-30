import type { WorkflowRunHomeOriginInputV1 } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { describe, expect, it } from 'vitest';

import { MessageQueue2 } from '@/agent/runtime/modeMessageQueue';
import { createWorkflowStepWithdrawal } from '@/agent/runtime/session/contextOnly/workflowStepWithdrawal';
import { createSessionProviderInputConsumer } from '@/agent/runtime/session/input/sessionProviderInputConsumer';

import { createWorkflowSessionStepExecutor } from './sessionStepExecutor';
import { createInMemoryWorkflowCoordinatorStore, createTestWorkflowCoordinator } from './workflowCoordinator.testkit';

describe('origin Session input control', () => {
  it.each([
    ['pause_requested', 'before'],
    ['pause_requested', 'after'],
    ['cancel_requested', 'before'],
    ['cancel_requested', 'after'],
  ] as const)('settles %s at the real queue when control arrives %s dispatch', async (request, timing) => {
    const durable = createInMemoryWorkflowCoordinatorStore();
    let control: 'running' | typeof request = 'running';
    const store = { ...durable, readControl: async () => control };
    const workspace = { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' };
    const owner = createWorkflowStepWithdrawal({ reportWithdrawn: async () => undefined });
    const queue = new MessageQueue2<string, { text: string; localId: string }>((mode) => mode, {
      batcher: messages => messages[0]!,
    });
    let candidate: { text: string; localId: string } | undefined;
    const consumer = createSessionProviderInputConsumer({
      messageQueue: queue,
      session: { waitForMetadataUpdate: () => new Promise<boolean>(() => {}) },
      takeContextOnlyInput: async () => {
        const message = candidate;
        candidate = undefined;
        return message ? { message, mode: 'default', isolate: true, hash: message.localId } : null;
      },
    });
    const signal = new AbortController().signal;
    const offers: string[] = [];
    const submissions: string[] = [];
    const stops: string[] = [];
    let requestDelivered = false;
    const coordinator = createTestWorkflowCoordinator({
      store,
      resolveWorkspace: async () => ({ ok: true, workspace }),
      executeStep: createWorkflowSessionStepExecutor({
        credentials: { token: 'test', encryption: null },
        prepareConversation: async () => ({
          kind: 'workflow_session_conversation',
          inputPath: 'origin_session',
          existing: { sessionId: 'origin', machineId: workspace.machineId, directory: workspace.directory },
        }),
        materializeConversation: async () => ({
          sessionId: 'origin',
          machineAdmissionTransport: async () => { throw new Error('an origin input uses the Session queue'); },
        }),
        originSessionInput: {
          withdraw: async input => owner.withdrawWorkflowStepInput(input),
          cancelDispatched: async input => { stops.push(input.localInputId); },
        },
        sessionInput: {
          enqueue: async () => { throw new Error('an origin input uses the Session queue'); },
          observe: async ({ localId, sessionId, beforeInputObservation, onInputMaterialized }) => {
            const row = durable.list().find(row => row.execution?.kind === 'session' && row.execution.localInputId === localId);
            expect(row).toMatchObject({ lifecycle: 'admitting', execution: { sessionId, localInputId: localId } });
            offers.push(localId);
            const identity = { localInputId: localId };
            await owner.offerWorkflowStepInput(identity);
            candidate = { text: row!.input!.renderedText!, localId };
            const batch = await consumer.waitForNextInput({ abortSignal: signal });
            expect(batch?.message).toEqual({ text: 'workflow text', localId });
            const requestControl = async () => {
              if (requestDelivered) return;
              requestDelivered = true;
              control = request;
              await beforeInputObservation?.();
              queue.push({ text: 'person text', localId: 'person-input' }, 'default');
            };
            const result = await consumer.finalizeContextOnlyInput({
              batch: batch!,
              abortSignal: signal,
              recheck: async () => {
                if (timing === 'before') await requestControl();
                return !owner.isWithdrawn(identity);
              },
              commit: async () => {
                const published = owner.claimDispatch(identity, () => { submissions.push(localId); });
                if (published && timing === 'after') await requestControl();
                return published;
              },
            });
            if (result === 'withdrawn') return { ok: false, code: 'cancelled' };
            expect(result).toBe('committed');
            await onInputMaterialized?.(123);
            return stops.includes(localId)
              ? { ok: true, sessionId, localId, result: { kind: 'cancelled' } }
              : { ok: true, sessionId, localId, result: { kind: 'final_text', text: 'workflow result' } };
          },
        },
      }),
    });
    const run = {
      runId: 'origin-control',
      definition: {
        version: 1, inputs: [], defaults: {
          agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } },
        },
        blocks: [{ kind: 'step', id: 'work', document: { text: 'workflow text', references: [], attachments: [] },
          input: [], result: { kind: 'text' }, execution: { conversation: { kind: 'origin_session' } } }],
      },
      inputs: {}, executionTarget: { kind: 'session' }, authorization: {
        admittedPermissionCeiling: 'default', principal: { kind: 'host' },
      },
      originSessionId: 'origin',
    } satisfies Parameters<typeof coordinator.run>[0];

    const first = await coordinator.run(run);
    const original = offers[0]!;
    expect(original).toBeTruthy();
    expect((await consumer.waitForNextInput({ abortSignal: signal }))?.message).toEqual({ text: 'person text', localId: 'person-input' });
    expect(submissions).toEqual(timing === 'before' ? [] : [original]);
    expect(stops).toEqual(request === 'cancel_requested' && timing === 'after' ? [original] : []);
    if (request === 'cancel_requested') {
      expect(first.state).toBe('cancelled');
      expect(durable.list().find(row => row.blockId === 'work')).toMatchObject({ lifecycle: 'cancelled' });
      return;
    }
    expect(first.state).toBe(timing === 'before' ? 'paused' : 'succeeded');
    control = 'running';
    await expect(coordinator.run(run)).resolves.toMatchObject({ state: 'succeeded' });
    expect(offers).toEqual(timing === 'before' ? [original, original] : [original]);
    expect(submissions).toEqual([original]);
  });

  it.each([
    { end: 'before Home took it', firstPurpose: 'improve_fix' },
    { end: 'after Home answered it', firstPurpose: 'improve_fix' },
    { end: 'after Home answered it', firstPurpose: undefined },
  ] as const)('reuses the admitted purpose $firstPurpose when the daemon ended $end', async ({ end, firstPurpose }) => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const workspace = { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' };
    const sent: WorkflowRunHomeOriginInputV1[] = [];
    let ended = () => {};
    const firstDaemonEnded = new Promise<void>(resolve => { ended = resolve; });
    // Home keeps one input per step, however often this computer offers it.
    const homeInputs = new Map<string, string>();
    const daemon = (generation: 'first' | 'next') => createTestWorkflowCoordinator({
      store,
      resolveWorkspace: async () => ({ ok: true, workspace }),
      executeStep: createWorkflowSessionStepExecutor({
        credentials: { token: 'test', encryption: null },
        prepareConversation: async () => ({ kind: 'workflow_session_conversation', inputPath: 'origin_session', homeOriginSessionId: 'origin' }),
        materializeConversation: async () => { throw new Error('a Home Session is not opened here'); },
        homeOrigin: async (_runId, { input }) => {
          if (!input) return { kind: 'home', sessionId: 'origin' };
          sent.push(input);
          if (generation === 'first') {
            if (end === 'after Home answered it') homeInputs.set(input.invocationRecordId, input.text);
            ended();
            return await new Promise<never>(() => {});
          }
          homeInputs.set(input.invocationRecordId, input.text);
          return { kind: 'input', sessionId: 'origin', result: { status: 'accepted', localId: 'accepted-by-home' } };
        },
        sessionInput: {
          enqueue: async () => { throw new Error('Home sends its own input'); },
          observe: async ({ localId, sessionId, onInputMaterialized }) => {
            expect([...homeInputs.values()]).toEqual(['workflow text']);
            await onInputMaterialized?.(123);
            return { ok: true, sessionId, localId, result: { kind: 'final_text', text: 'workflow result' } };
          },
        },
      }),
    });
    const run = {
      runId: 'home-origin',
      definition: {
        version: 1, inputs: [], defaults: {
          agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } },
        },
        blocks: [{ kind: 'step', id: 'work', document: { text: 'workflow text', references: [], attachments: [] },
          input: [], result: { kind: 'text' }, execution: { conversation: { kind: 'origin_session' } } }],
      },
      inputs: {}, executionTarget: { kind: 'session' }, authorization: {
        admittedPermissionCeiling: 'default', principal: { kind: 'host' },
      },
      originSessionId: 'origin',
    } satisfies Parameters<ReturnType<typeof daemon>['run']>[0];

    const admittedOrigin = { kind: 'direct' as const, ...(firstPurpose ? { reviewCorrectionStepIds: ['work'] } : {}) };
    void daemon('first').run({ ...run, origin: admittedOrigin });
    await firstDaemonEnded;
    // Simulate opening a changed program. The durable first offer owns its purpose.
    const reloadedOrigin = { kind: 'direct' as const, ...(firstPurpose ? {} : { reviewCorrectionStepIds: ['work'] }) };
    await expect(daemon('next').run({ ...run, origin: reloadedOrigin })).resolves.toMatchObject({ state: 'succeeded' });
    expect(sent.map(input => input.turnPurpose)).toEqual([firstPurpose, firstPurpose]);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
    expect(homeInputs.size).toBe(1);
  });
});
