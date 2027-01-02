import { describe, expect, it, vi } from 'vitest';
import { renderSessionInputContextPromptV1, renderWorkerUpdatePromptBlockV1 } from '@happier-dev/protocol';
import { SessionFollowInputV1Schema } from '@happier-dev/protocol/sessions/follow/sessionFollowInputV1';
import { resolveSessionFollowSelectedDeliveryV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowPolicyV1';
import { projectSessionFollowFrontierFromSourceV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowFrontierV1';
import { SessionFollowSourceProjectionResponseV1Schema } from '@happier-dev/protocol/sessions/follow/sessionFollowSourceProjectionV1';
import { claimedPendingInputOriginal } from '@/api/types';
import type { ApiSessionClient } from '@/api/session/sessionClient';
import type { MaterializeNextPendingOptions } from '@/api/session/sessionClientPort';
import { readSessionInputCausalPermissionAuthorityV1, settleSessionInputRequestV1, withSessionInputAuthorityV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { ForegroundInputStop } from '@/agent/runtime/session/input/foregroundInputStop';
import { createSessionProviderInputConsumer } from '@/agent/runtime/session/input/sessionProviderInputConsumer';
import { createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { createProviderEnforcedPermissionHandler } from '@/agent/permissions/providerEnforced/createHandler';
import { createNativeAgentSessionOperations,
  type NativeAgentNewTurnAdmissionWitness } from '@/agent/runtime/registry/engineRegistry/nativeAgentSession';
import { createNativeAgentSessionEffectBoundaryError } from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionBoundaryError';
import { createRuntimeOverrideSynchronizers } from '@/agent/runtime/createRuntimeOverrideSynchronizers';
import { MessageQueue2 } from '@/agent/runtime/modeMessageQueue';
import { appendNextTurnContextToQueuedPrompt, canRetainCollectedSessionMessage, combinePermissionModeQueuedPrompts, normalizePermissionModeQueuedPromptLocalIds, type PermissionModeQueuedPrompt,
  type PermissionModeQueuedPromptMode } from '@/agent/runtime/permissions/queuedPrompt';
import { runPermissionModePromptLoop } from '@/agent/runtime/runPermissionModePromptLoop';
import { bindSessionProviderInputOutcome, createSessionProviderInputOutcomeBinding } from '@happier-dev/agent-session-host/providerInputOutcome';
import { MessageBuffer } from '@/ui/ink/messageBuffer';
import type { AgentSessionRuntime, AgentSessionRuntimeContext, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import { renderRunFollowNotice } from './sessionFollowNotice';
import { composeExecutionRunWorkerUpdateV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';
import { deriveExecutionRunWorkerUpdateLocalId } from '@/agent/runtime/bridges/executionRun/executionRunWorkerUpdate';
import { createSessionFollowContextReconciler } from './sessionFollowContextReconciler';
import { createSessionFollowSourceHydrator } from './sessionFollowSourceHydrator';
import { createSessionFollowSourceMaterialResolver } from './sessionFollowSourceMaterialResolver';
import { encryptSessionPayload } from '@/session/transport/encryption/sessionEncryptionContext';
import { normalizeInteractionTransientQuestionsV1, toStructuredQuestionPermissionInput } from '@happier-dev/protocol/plugins/interactions/transientV1';
import { deriveSessionInputActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';

async function runCollectedTurns(
  session: ApiSessionClient,
  queue: MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>,
  reconciler: ReturnType<typeof createSessionFollowContextReconciler>,
  pendingIds: readonly string[],
  turns: number,
  recovery?: Readonly<{
    inputConsumer: ReturnType<typeof createSessionProviderInputConsumer<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>>;
    signal: () => AbortSignal;
    endInputId: string;
    authorizeNewTurn?: (
      witness: NativeAgentNewTurnAdmissionWitness,
      stop: () => Promise<unknown>,
    ) => Promise<Readonly<{ status: 'admitted' }>>;
  }>,
) {
  let emitNative: ((event: AgentSessionRuntimeEvent) => void) | undefined;
  let sequence = 0;
  const sent: Array<{ text: string; inputIds: readonly string[] }> = [];
  // Only the external Agent and Session persistence/HTTP are boundaries.
  // Native correlation, prompt preparation, Follow selection and acceptance are real.
  const native: AgentSessionRuntime = {
    send: async request => {
      sent.push({ text: request.input.text, inputIds: request.inputIds });
      if (request.delivery.kind !== 'newTurn') throw new Error('Expected natural newTurn');
      const turnId = request.delivery.turnId;
      emitNative?.({ kind: 'input-accepted', sessionId: 'destination', inputIds: request.inputIds,
        delivery: request.delivery, sequence: ++sequence, emittedAtMs: 1 });
      emitNative?.({ kind: 'turn-start', sessionId: 'destination', turnId, startedBy: 'host', sequence: ++sequence, emittedAtMs: 1 });
      queueMicrotask(() => emitNative?.({ kind: 'turn-complete', sessionId: 'destination', turnId,
        sequence: ++sequence, emittedAtMs: 2 }));
      return { status: 'admitted' };
    },
    watch: handler => { emitNative = handler; return { dispose: () => { emitNative = undefined; } }; },
    dispose: async () => undefined,
  };
  const signal = new AbortController().signal;
  const authorizeNewTurn = recovery?.authorizeNewTurn;
  const runtime: ReturnType<typeof createNativeAgentSessionOperations> = createNativeAgentSessionOperations(native, 'destination', undefined, undefined, undefined,
    undefined, undefined, {
      // The selected newTurn-only external fixture consumes only cancellation.
      context: { signal } as AgentSessionRuntimeContext, cwd: '/tmp', connectedAccounts: [],
      capabilities: { open: ['create'], delivery: ['newTurn'], cancel: false },
      cancellation: { declared: false }, configuration: { declared: false }, compaction: { capability: null },
    }, undefined, [], undefined, undefined, authorizeNewTurn ? witness => authorizeNewTurn(witness, () => runtime.cancelTurn('user')) : undefined);
  const settled: string[] = [];
  const binding = createSessionProviderInputOutcomeBinding({
    getTarget: () => ({ sessionId: 'destination', hasPendingProviderInput: id => pendingIds.includes(id),
      observeProviderInputSettlement: async outcome => {
        if (outcome.kind !== 'accepted') return session.observeProviderInputSettlement(outcome);
        settled.push(outcome.localId);
        return undefined;
      } }),
  });
  const unbind = bindSessionProviderInputOutcome({ runtime, observe: binding.observeProviderInputOutcome, wakePendingMaterialization() {} });
  const permission = createProviderEnforcedPermissionHandler({ session, logPrefix: '[quiet Follow composition]' });
  const failures: unknown[] = [];
  const abort = new AbortController();
  const timeout = recovery ? undefined : setTimeout(() => abort.abort(), 1500);
  let done = false;
  try {
    await runPermissionModePromptLoop({ providerName: 'External Agent', agentMessageType: 'qwen',
      explicitPermissionMode: undefined, session, messageQueue: queue, permissionHandler: permission, runtime,
      createOverrideSynchronizer: isStarted => createRuntimeOverrideSynchronizers({
        agentTargetKey: 'agent:happier.agent.codex/codex', session, isStarted,
        runtime: {
          setSessionMode: modeId => runtime.updateSessionRuntimeConfig({ modeId }),
          setSessionConfigOption: (id, value) => runtime.updateSessionRuntimeConfig({ configOption: { id, value } }),
          setSessionModelSelection: async selection => { await runtime.updateSessionRuntimeConfig({ modelId: selection.modelId }); },
        },
      }),
      ...(recovery ? { inputConsumer: recovery.inputConsumer } : {}),
      messageBuffer: new MessageBuffer(), shouldExit: () => done || abort.signal.aborted,
      getAbortSignal: recovery?.signal ?? (() => abort.signal),
      keepAlive() {}, setThinking() {},
      sendReady() {
        done = recovery ? sent.at(-1)?.inputIds.includes(recovery.endInputId) ?? false : sent.length >= turns;
      },
      currentPermissionModeUpdatedAt: 0,
      setCurrentPermissionMode() {}, setCurrentPermissionModeUpdatedAt() {}, formatPromptErrorMessage: String,
      onPromptFailure: async error => {
        failures.push(error);
        if (recovery) return;
        done = true;
        // Release the fixture's real pending-turn wait after a pre-send
        // correlation refusal; do not mistake a cleanup timeout for RED.
        await runtime.resetOrDisposeRuntime();
      },
      prepareHostContext: input => reconciler(input),
      registerProviderAcceptedEffect: binding.registerProviderAcceptedEffect,
    });
    if (failures.length === 0 && sent.length === turns) {
      await vi.waitFor(() => expect(settled).toHaveLength(pendingIds.length));
    }
    return { failures, sent, settled };
  } finally {
    clearTimeout(timeout);
    unbind();
    binding.clearAcceptedEffects();
    await runtime.resetOrDisposeRuntime();
    await permission.reset();
  }
}

describe('Session Follow prompt composition through the canonical owner', () => {
  it.each(['plain', 'e2ee'] as const)('offers the exact %s worker question to its current handler with a complete actionable form', async mode => {
    const delivered = { transcriptSeq: 0, readyEventSeq: 0, agentStateVersion: 0, turn: null };
    const observed = { ...delivered, agentStateVersion: 1 };
    const requestId = 'worker-question';
    const delivery = SessionFollowInputV1Schema.parse({ v: 1, delivery: 'wake',
      original: { sourceSessionId: 'source', sourceRequests: { agentStateVersion: 1,
        requests: [{ requestId, createdAt: 3, turnId: 'question-turn', currentHandler: { kind: 'session', sessionId: 'destination' } }] } },
      requestEvents: [{ requestId, event: { kind: 'needs_you', type: 'decision', mode: 'wait', handling: 'manager' } }] });
    const session = createMutableApiSessionClientFixture({ sessionId: 'destination', overrides: {
      runSessionFollowSourceRequest: ({ request }) => request(),
      observePendingSessionFollow: async () => ({ ok: true, v: 1, sessionId: 'destination', publisherGeneration: '7',
        currentSourceSessionIds: ['source'], observations: [{ kind: 'admitted_input', localInputId: 'question-input',
          sourceSessionId: 'source', destinationSessionId: 'destination', delivered, observed, delivery, effectiveDelivery: delivery.delivery }] }),
    } });
    const ctx = { encryptionKey: new Uint8Array(32).fill(17), encryptionVariant: 'dataKey' as const };
    const material = createSessionFollowSourceMaterialResolver();
    if (mode === 'e2ee') material.installPreparedDataKey({ sourceSessionId: 'source', dataKey: ctx.encryptionKey });
    let sourceReads = 0;
    let handler = 'destination';
    let completed = false;
    const form = toStructuredQuestionPermissionInput(normalizeInteractionTransientQuestionsV1({ kind: 'questions', title: 'Release target', questions: [
      { id: 'region', prompt: 'Which region?', type: 'singleChoice', required: true, allowCustom: true,
        choices: [{ id: 'eu', label: 'Europe', description: 'Use the existing European deployment' }] },
      { id: 'reason', prompt: 'Explain the choice', type: 'text', required: true },
      ...Array.from({ length: 3 }, (_, index) => ({ id: `detail-${index}`, type: 'text' as const, required: true,
        prompt: `${'Long valid question context. '.repeat(100)}END_OF_QUESTION_${index}` })),
    ] }));
    const state = () => ({ requests: {
      [requestId]: { tool: 'AskUserQuestion', kind: 'user_action', arguments: form, createdAt: 3, turnId: 'question-turn',
        questionV1: { mode: 'wait', lasting: false, type: 'decision' }, currentHandler: { kind: 'session', sessionId: handler } },
      unrelated: { tool: 'AskUserQuestion', kind: 'user_action', arguments: { questions: [{ question: 'UNRELATED_PRIVATE_QUESTION' }] }, createdAt: 4 },
      approval: { tool: 'Bash', kind: 'permission', arguments: { command: 'PRIVATE_APPROVAL_BODY' }, createdAt: 5 },
    }, ...(completed ? { completedRequests: { [requestId]: { tool: 'AskUserQuestion', arguments: form, createdAt: 3,
      completedAt: 6, status: 'approved' } } } : {}) });
    const hydrateObservation = createSessionFollowSourceHydrator({ session, credentials: { token: 'token', encryption: null },
      sourceMaterialResolver: material, deps: { fetchRunnerSourceProjection: async () => {
        sourceReads++;
        return SessionFollowSourceProjectionResponseV1Schema.parse({ v: 1, source: {
          id: 'source', encryptionMode: mode, metadata: mode === 'plain' ? '{}' : encryptSessionPayload({ ctx, payload: {} }),
          archivedAt: null, createdAt: 1, updatedAt: 1, active: true, activeAt: 1, thinking: false, thinkingAt: null,
          latestTurnStatus: 'waiting', latestTurnId: 'question-turn', latestTurnStatusObservedAt: 1,
          latestReadyEventSeq: null, latestReadyEventAt: null, meaningfulActivityAt: null, agentStateVersion: 1,
          agentState: mode === 'plain' ? JSON.stringify(state()) : encryptSessionPayload({ ctx, payload: state() }),
        }, messages: [], hasMore: false });
      } } });
    const reconcile = createSessionFollowContextReconciler({ session, hydrateObservation, maxFollowContextUtf8Bytes: 32768 });
    const prepare = () => reconcile({ signal: new AbortController().signal,
      followDeliveries: [{ delivery, localInputId: 'question-input', userMessageSeq: 2 }] });
    try {
      const prepared = await prepare();
      expect(prepared?.representedFollowLocalInputIds).toEqual(['question-input']);
      const prompt = renderSessionInputContextPromptV1({ sessionFollowUpdates: prepared!.updates,
        workerUpdates: prepared!.workerUpdates, transformedUserText: 'Followed source changed. Read the original source context.' });
      for (const fact of [requestId, 'Which region?', 'Europe', 'Use the existing European deployment', 'Explain the choice',
        'currentHandler', 'destination', 'region', 'session.user_action.answer', 'pass_up', 'END_OF_QUESTION_2']) expect(prompt).toContain(fact);
      expect(prompt).not.toContain('UNRELATED_PRIVATE_QUESTION');
      expect(prompt).not.toContain('PRIVATE_APPROVAL_BODY');
      // Hydration and the existing final currentness check each open this exact
      // source once. The offer adds no request or corpus scan.
      expect(sourceReads).toBe(2);
      // A valid form can exceed WorkerUpdate's completion-summary allowance.
      // It must remain complete under the actual provider-context budget.
      expect(await reconcile({ signal: new AbortController().signal, maxFollowContextUtf8Bytes: 8192,
        followDeliveries: [{ delivery, localInputId: 'question-input', userMessageSeq: 2 }] })).toBeNull();
      handler = 'another-manager';
      expect(await prepared!.recheckAdmission(new AbortController().signal)).toBe(false);
      const other = await prepare();
      const otherPrompt = renderSessionInputContextPromptV1({ sessionFollowUpdates: other?.updates,
        workerUpdates: other?.workerUpdates, transformedUserText: '' });
      expect(otherPrompt).not.toContain('Which region?');
      completed = true;
      expect(await prepared!.recheckAdmission(new AbortController().signal)).toBe(false);
      const settled = await prepare();
      expect(settled).toMatchObject({ updates: [], withdrawnFollowLocalInputIds: ['question-input'] });
      expect(settled?.representedFollowLocalInputIds).toBeUndefined();
    } finally { material.dispose(); }
  });

  it('leaves the lead asleep while a person decides, and names the open permission only until it is answered', async () => {
    const now = Date.now();
    const zero = { transcriptSeq: 0, readyEventSeq: 0, agentStateVersion: 0, turn: null };
    let answered = false;
    const readSource = () => ({ id: 'source', encryptionMode: 'plain' as const, metadata: '{}', archivedAt: null, createdAt: now, updatedAt: now,
      active: true, activeAt: now, thinking: true, thinkingAt: now, latestTurnStatus: 'in_progress' as const,
      latestTurnId: 'worker-turn', latestTurnStatusObservedAt: now, latestReadyEventSeq: null, latestReadyEventAt: null,
      meaningfulActivityAt: now, pendingPermissionRequestCount: answered ? 0 : 1, pendingUserActionRequestCount: 0,
      agentStateVersion: answered ? 2 : 1,
      agentState: JSON.stringify(answered
        ? { requests: {}, completedRequests: { write: { tool: 'Write', arguments: {}, createdAt: 3, completedAt: 4, status: 'approved' } } }
        : { requests: { write: { tool: 'Write', kind: 'permission', arguments: { file_path: 'PRIVATE_FILE' }, createdAt: 3, turnId: 'worker-turn' } } }) });
    const event = { kind: 'needs_you', type: 'approval' } as const;
    const delivery = SessionFollowInputV1Schema.parse({ v: 1,
      delivery: resolveSessionFollowSelectedDeliveryV1({ policies: [{ preset: 'important' }], event, ownWorker: true }),
      original: { sourceSessionId: 'source', sourceRequests: { agentStateVersion: 1, requests: [{ requestId: 'write', createdAt: 3, turnId: 'worker-turn' }] } },
      requestEvents: [{ requestId: 'write', event }] });
    const session = createMutableApiSessionClientFixture({ sessionId: 'destination', overrides: {
      runSessionFollowSourceRequest: ({ request }) => request(),
      observePendingSessionFollow: async () => ({ ok: true, v: 1, sessionId: 'destination', publisherGeneration: '1',
        currentSourceSessionIds: ['source'], observations: [
          { sourceSessionId: 'source', destinationSessionId: 'destination', relation: 'manager', attachedAt: 1, policy: { preset: 'important' },
            delivered: zero, observed: projectSessionFollowFrontierFromSourceV1({ ...readSource(), seq: 0 }) },
          { kind: 'admitted_input', localInputId: 'permission-input', sourceSessionId: 'source', destinationSessionId: 'destination',
            delivered: zero, observed: { ...zero, agentStateVersion: 1 }, delivery, effectiveDelivery: delivery.delivery },
        ] }),
    } });
    const material = createSessionFollowSourceMaterialResolver();
    const reconcile = createSessionFollowContextReconciler({ session, maxFollowContextUtf8Bytes: 8192,
      hydrateObservation: createSessionFollowSourceHydrator({ session, credentials: { token: 'token', encryption: null },
        sourceMaterialResolver: material, deps: { fetchRunnerSourceProjection: async () =>
          SessionFollowSourceProjectionResponseV1Schema.parse({ v: 1, source: readSource(), messages: [], hasMore: false }) } }) });
    const signal = new AbortController().signal;
    const nextTurn = async () => {
      const prepared = await reconcile({ signal, followDeliveries: [{ delivery, localInputId: 'permission-input', userMessageSeq: 2 }] });
      return { prepared, prompt: renderSessionInputContextPromptV1({ sessionFollowUpdates: prepared?.updates,
        workerUpdates: prepared?.workerUpdates, transformedUserText: 'NEXT_INPUT' }) };
    };
    try {
      expect(await reconcile({ signal, deliveryIntent: 'wake' })).toBeNull();
      expect(delivery.delivery).toBe('next_turn');
      const open = await nextTurn();
      expect(open.prompt).toContain("Waiting for a person's permission.");
      expect(open.prompt).not.toContain('PRIVATE_FILE');
      answered = true;
      const later = await nextTurn();
      expect(later.prepared?.withdrawnFollowLocalInputIds).toEqual(['permission-input']);
      expect(later.prompt).not.toMatch(/permission|needs you/iu);
    } finally { material.dispose(); }
  });

  it.each(['goal_changed', 'message'] as const)('composes an admitted %s original and ACKs only its exact accepted input', async kind => {
    const delivered = { transcriptSeq: 0, readyEventSeq: 0, agentStateVersion: 0, turn: null };
    const observed = { ...delivered, transcriptSeq: 1 };
    const localInputId = 'admitted-original';
    const delivery = SessionFollowInputV1Schema.parse({ v: 1, delivery: kind === 'goal_changed' ? 'wake' : 'next_turn',
      original: { sourceSessionId: 'source', sourceMessage: { localId: 'source-original', seq: 1 } }, event: { kind } });
    const acknowledgeSessionFollow = vi.fn(async (_request: unknown) => ({
      ok: true as const, v: 1 as const, destinationSessionId: 'destination', sourceSessionId: 'source', delivered: observed,
    }));
    // Socket observation/ACK and source HTTP are boundaries; hydration,
    // selection, composition and acceptance custody execute their real owners.
    const session = createMutableApiSessionClientFixture({ sessionId: 'destination', overrides: {
      runSessionFollowSourceRequest: ({ request }) => request(),
      observePendingSessionFollow: async () => ({
        ok: true, v: 1, sessionId: 'destination', publisherGeneration: '7', currentSourceSessionIds: ['source'],
        observations: [{ kind: 'admitted_input', localInputId, sourceSessionId: 'source', destinationSessionId: 'destination',
          delivered, observed, delivery, effectiveDelivery: delivery.delivery }],
      }),
      acknowledgeSessionFollow,
      reconcileSessionInputForProviderDispatch: async () => 'admitted',
    } });
    const material = createSessionFollowSourceMaterialResolver();
    try {
      const hydrateObservation = createSessionFollowSourceHydrator({ session, credentials: { token: 'token', encryption: null },
        sourceMaterialResolver: material, deps: { fetchRunnerSourceProjection: async () =>
          SessionFollowSourceProjectionResponseV1Schema.parse({ v: 1,
            source: { id: 'source', encryptionMode: 'plain', metadata: '{}', archivedAt: null,
              createdAt: 1, updatedAt: 1, active: true, activeAt: 1, thinking: false, thinkingAt: null,
              latestTurnStatus: null, latestTurnStatusObservedAt: null, latestReadyEventSeq: null, latestReadyEventAt: null,
              meaningfulActivityAt: null, agentStateVersion: 0 },
            messages: [{ seq: 1, localId: 'direction-original', createdAt: 1, messageRole: 'agent', content: { t: 'plain', v: { role: 'agent',
              content: kind === 'goal_changed' ? { type: 'event', data: { type: 'goal-changed' } }
                : { type: 'codex', data: { type: 'message', message: 'Please review [Source](happier-ref:session:source)' } } } } }], hasMore: false,
          }),
        } });
      const reconciler = createSessionFollowContextReconciler({ session, hydrateObservation, maxFollowContextUtf8Bytes: 8192 });
      const prepared = await reconciler({ signal: new AbortController().signal,
        followDeliveries: [{ delivery, localInputId, userMessageSeq: 2 }] });
      expect(prepared?.representedFollowLocalInputIds).toEqual([localInputId]);
      expect(prepared?.wakeEventLocalId).toBeUndefined();
      expect(acknowledgeSessionFollow).not.toHaveBeenCalled();
      const prompt = renderSessionInputContextPromptV1({ sessionFollowUpdates: prepared!.updates,
        transformedUserText: 'ACTUAL_INPUT' });
      expect(prompt).toContain('<session_follow>');
      expect(prompt).toContain(kind === 'goal_changed' ? 'goal changed' : 'Please review');
      expect(prompt).not.toContain('happier-ref:');
      expect(prompt.endsWith('ACTUAL_INPUT')).toBe(true);
      prepared!.acknowledgeAccepted({ kind: 'admitted_input', localInputId: 'another-input', userMessageSeq: 2 });
      expect(acknowledgeSessionFollow).not.toHaveBeenCalled();
      if (kind === 'message') {
        session.__setMetadata(createTestMetadata({ permissionMode: 'default', permissionModeUpdatedAt: 0 }));
        const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(mode => mode.permissionMode,
          { batcher: combinePermissionModeQueuedPrompts, withContext: appendNextTurnContextToQueuedPrompt,
            canRetainCollectionContext: canRetainCollectedSessionMessage });
        const promptMode = { permissionMode: 'default' as const };
        const ownerCause = (requestRef: string) => deriveSessionInputActionRequestAttributionV1({ requestRef,
          persona: { serverId: 'home', sessionId: 'destination' }, messageRole: 'user', origin: null,
          inputAdmissionReceipt: { v: 1, issuer: 'authenticatedAccount', actorAccountId: 'owner', sessionRelationship: 'owner' } });
        const claimedOriginal = (localId: string) => ({
          [claimedPendingInputOriginal]: [{ localId, readOriginal: () => undefined }],
        });
        queue.pushIsolate({ ...claimedOriginal('design-input'), localId: 'design-input', userMessageSeq: 1, text: 'Design report', actionRequestAttributionV1: ownerCause('design-input'),
          inputProvenance: { v: 1, kind: 'happierSession', sourceSessionId: 'design-session', via: 'action' } }, promptMode);
        queue.pushIsolate({ ...claimedOriginal(localInputId), localId: localInputId, userMessageSeq: 2, text: 'Follow delivery',
          followDeliveries: [{ delivery, localInputId, userMessageSeq: 2 }] }, promptMode);
        const token = '[Source](happier-ref:session:source)';
        queue.pushIsolate({ ...claimedOriginal('natural-input'), text: `ACTUAL_INPUT ${token}`, localId: 'natural-input', userMessageSeq: 3, actionRequestAttributionV1: ownerCause('natural-input'),
          structuredInput: { v: 1, mentions: [{ kind: 'happier.session', ref: 'session:source', token, label: 'Source' }] },
          causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'read-only' },
        }, promptMode);
        // Model the sequence Home admitted on the preceding two claims at the queue boundary.
        expect(queue.retainCollectionContext(item => item.localId === 'design-input', item => item.localId === localInputId))
          .toBe(true);
        expect(queue.retainCollectionContext(item => item.localId === localInputId, item => item.localId === 'natural-input'))
          .toBe(true);
        const { failures, sent, settled } = await runCollectedTurns(session, queue, reconciler,
          ['design-input', localInputId, 'natural-input'], 1);
        expect(failures).toEqual([]);
        expect(sent).toHaveLength(1);
        expect(sent[0]?.inputIds).toEqual(['natural-input']);
        expect(sent[0]?.text).toMatch(/design-session[\s\S]*Design report[\s\S]*Please review[\s\S]*ACTUAL_INPUT @Session "Source"/);
        expect(sent[0]?.text.match(/Please review/g)).toHaveLength(1);
        expect(sent[0]?.text).not.toContain('happier-ref:');
        await vi.waitFor(() => expect(settled).toEqual(['design-input', localInputId, 'natural-input']));
      } else prepared!.acknowledgeAccepted({ kind: 'admitted_input', localInputId, userMessageSeq: 2 });
      await vi.waitFor(() => expect(acknowledgeSessionFollow).toHaveBeenCalledWith(expect.objectContaining({
        localInputId, sourceSessionId: 'source', expected: delivered, consumed: observed,
        acceptance: { kind: 'admitted_input', localInputId, userMessageSeq: 2 },
      })));
    } finally { material.dispose(); }
  });

  it.each(['withdrawn', 'over budget', 'route lost', 'short on room for a deliverable', 'reports only'] as const)(
    'opens a turn when a collected helper report is %s', async loss => {
      const shortOnRoom = loss === 'short on room for a deliverable';
      const reportsOnly = loss === 'reports only';
      const usesTwoTurns = shortOnRoom || loss === 'over budget' || reportsOnly;
      const observedWorkers = new Map<string, ReturnType<typeof composeExecutionRunWorkerUpdateV1>>();
      const deliveries = ['helper-a', 'helper-b', 'helper-c'].map((runId, index) => {
        const sessionId = `source-${index + 1}`;
        if (shortOnRoom || reportsOnly) observedWorkers.set(runId, composeExecutionRunWorkerUpdateV1({ runId, sessionId,
          status: 'succeeded', canInspect: true, result: `REPORT_${index + 1}${index === 1 ? 'x'.repeat(2500) : ''}`,
          deliverables: [{ kind: 'artifact', artifactId: `file-${index + 1}`, bodyVersion: index + 10 }],
        }));
        const original = shortOnRoom || reportsOnly
          ? { source: { kind: 'execution_run' as const, runId, sessionId }, terminalEventId: `end-${index + 1}` }
          : { source: { kind: 'workflow_run' as const, runId }, revision: 1 };
        return { localInputId: runId, userMessageSeq: index + 1,
          delivery: SessionFollowInputV1Schema.parse({ v: 1, delivery: 'wake', original, event: { kind: 'finished' } }) };
      });
      const missing = reportsOnly ? null : usesTwoTurns ? null : 'helper-b';
      const withdrawn: string[] = [];
      const returned: Array<{ localId: string; claimUpdatedAt: number | undefined }> = [];
      const acknowledged = new Set<string>();
      let queue: MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt> | undefined;
      const session = createMutableApiSessionClientFixture({ sessionId: 'destination', overrides: {
        observePendingSessionFollow: async () => ({ ok: true, v: 1, sessionId: 'destination', publisherGeneration: '1',
          currentSourceSessionIds: [], observations: deliveries.flatMap(follow =>
            acknowledged.has(follow.localInputId) || loss === 'route lost' && follow.localInputId === missing ? [] : [{
              kind: 'admitted_run_input' as const, destinationSessionId: 'destination', localInputId: follow.localInputId,
              delivery: follow.delivery, effectiveDelivery: 'wake' as const,
              ...(follow.localInputId === missing ? { disposition: 'withdrawn' as const } : {}),
              workerUpdate: observedWorkers.get(follow.localInputId),
            }]) }),
        withdrawSessionInputBeforeProviderDispatch: async ({ localId }) => { withdrawn.push(localId); return true; },
        returnInputForPreparation: async (localId, claimUpdatedAt) => {
          returned.push({ localId, claimUpdatedAt });
          const follow = deliveries.find(item => item.localInputId === localId);
          if (follow && queue) queue.push({ localId, userMessageSeq: follow.userMessageSeq, text: 'Follow delivery',
            pendingClaimUpdatedAt: claimUpdatedAt, followDeliveries: [follow],
            [claimedPendingInputOriginal]: [{ localId, readOriginal: () => undefined }],
          }, { permissionMode: 'default' });
          return true;
        },
        reconcileSessionInputForProviderDispatch: async ({ localId }) => {
          if (localId !== missing) return 'admitted';
          withdrawn.push(localId);
          return 'withdrawn';
        },
        acknowledgeSessionFollow: async request => {
          if ('localInputId' in request) acknowledged.add(request.localInputId);
          return { ok: true, v: 1, destinationSessionId: 'destination', localInputId: 'localInputId' in request ? request.localInputId : '',
            original: deliveries[0]!.delivery.original as never };
        },
      } });
      session.__setMetadata(createTestMetadata({ permissionMode: 'default', permissionModeUpdatedAt: 0 }));
      queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(mode => mode.permissionMode,
        { batcher: combinePermissionModeQueuedPrompts, withContext: appendNextTurnContextToQueuedPrompt,
          canRetainCollectionContext: canRetainCollectedSessionMessage });
      for (const follow of deliveries) queue.pushIsolate({
        localId: follow.localInputId, userMessageSeq: follow.userMessageSeq, text: 'Follow delivery',
        ...(reportsOnly ? { pendingClaimUpdatedAt: 100 + follow.userMessageSeq } : {}), followDeliveries: [follow],
        [claimedPendingInputOriginal]: [{ localId: follow.localInputId, readOriginal: () => undefined }],
      }, { permissionMode: 'default' });
      const ownerCause = (requestRef: string) => deriveSessionInputActionRequestAttributionV1({ requestRef,
        persona: { serverId: 'home', sessionId: 'destination' }, messageRole: 'user', origin: null,
        inputAdmissionReceipt: { v: 1, issuer: 'authenticatedAccount', actorAccountId: 'owner', sessionRelationship: 'owner' } });
      const human = 'human';
      if (usesTwoTurns && !reportsOnly) queue.pushIsolate({ localId: human, userMessageSeq: 4, text: 'Human opener', actionRequestAttributionV1: ownerCause(human),
        [claimedPendingInputOriginal]: [{ localId: human, readOriginal: () => undefined }],
      }, { permissionMode: 'default' });
      const queueIds = [...deliveries.map(follow => follow.localInputId), ...(usesTwoTurns && !reportsOnly ? [human] : [])];
      for (let index = 1; index < queueIds.length; index++) {
        expect(queue.retainCollectionContext(item => item.localId === queueIds[index - 1], item => item.localId === queueIds[index])).toBe(true);
      }
      const cost = (index: number) => {
        const delivery = deliveries[index]!;
        const update = observedWorkers.get(delivery.localInputId);
        return Buffer.byteLength(`${update ? `${renderWorkerUpdatePromptBlockV1({ ...update, result: '' })}\n\n` : ''}${renderRunFollowNotice(delivery.delivery)}\n`);
      };
      const reconciler = createSessionFollowContextReconciler({ session, hydrateObservation: async () => null,
        maxFollowContextUtf8Bytes: shortOnRoom || reportsOnly ? cost(0) + cost(1) + 128 : loss === 'over budget' ? 2 * cost(0) : 8192 });
      const firstRun = await runCollectedTurns(session, queue, reconciler,
        reportsOnly ? ['helper-c'] : queueIds.filter(id => id !== missing), reportsOnly ? 1 : usesTwoTurns ? 2 : 1);
      if (reportsOnly) expect(queue.retainCollectionContext(item => item.localId === 'helper-a', item => item.localId === 'helper-b')).toBe(true);
      const secondRun = reportsOnly ? await runCollectedTurns(session, queue, reconciler, ['helper-a', 'helper-b'], 1) : null;
      const failures = [...firstRun.failures, ...(secondRun?.failures ?? [])];
      const sent = [...firstRun.sent, ...(secondRun?.sent ?? [])];
      const settled = [...firstRun.settled, ...(secondRun?.settled ?? [])];
      expect(failures).toEqual([]);
      if (shortOnRoom) {
        const address = (artifactId: string, bodyVersion: number) => new RegExp(
          `deliverable=.*(?:${artifactId}.*${bodyVersion}|${bodyVersion}.*${artifactId})`);
        expect(sent[0]?.text).toMatch(address('file-1', 10));
        expect(sent[0]?.text).toMatch(address('file-2', 11));
        expect(sent[0]?.text).not.toContain('x'.repeat(2500));
        expect(sent[1]?.text).toMatch(address('file-3', 12));
      } else if (reportsOnly) {
        expect([...new Set(sent.flatMap(turn => [...turn.text.matchAll(/helper-[abc]/g)].map(match => match[0]))) ]).toEqual(['helper-c', 'helper-a', 'helper-b']);
        expect(returned).toEqual([{ localId: 'helper-a', claimUpdatedAt: 101 }, { localId: 'helper-b', claimUpdatedAt: 102 }]);
      } else expect(sent.flatMap(turn => [...turn.text.matchAll(/helper-[abc]/g)].map(match => match[0]))).toEqual(
        loss === 'over budget' ? ['helper-a', 'helper-b', 'helper-c'] : ['helper-a', 'helper-c']);
      expect(sent.map(turn => turn.inputIds)).toEqual(reportsOnly ? [['helper-c'], ['helper-b']] : usesTwoTurns ? [[human], ['helper-c']] : [['helper-c']]);
      expect(settled).toEqual(reportsOnly ? ['helper-c', 'helper-a', 'helper-b'] : usesTwoTurns ? ['helper-a', 'helper-b', human, 'helper-c'] : ['helper-a', 'helper-c']);
      expect(withdrawn).toEqual(missing ? [missing] : []);
    });

  it.each([
    'Follow withdrawal', 'Home withdrawal', 'missing Follow context', 'final Home refusal',
    'Stop during preparation',
  ] as const)('delivers both peers once and in order after %s', async exit => {
    const ids = ['design', 'tests', 'opener'] as const;
    const endInputId = 'after-exit';
    const observed = exit !== 'Home withdrawal' && exit !== 'missing Follow context';
    const follow = { localInputId: 'opener', userMessageSeq: 3, delivery: SessionFollowInputV1Schema.parse({
      v: 1, delivery: 'wake', original: { source: { kind: 'workflow_run', runId: 'opener-run' }, revision: 1 },
      event: { kind: 'finished' },
    }) };
    const mode = { permissionMode: 'default' } as const;
    const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(value => value.permissionMode,
      { batcher: combinePermissionModeQueuedPrompts, withContext: appendNextTurnContextToQueuedPrompt,
        canRetainCollectionContext: canRetainCollectedSessionMessage });
    let signal = new AbortController();
    let ending = false;
    const endFailedAttempt = () => {
      if (ending) return;
      ending = true;
      queue.pushIsolate({ localId: endInputId, text: 'Follow-up from the person' }, mode);
    };
    const claimed: string[] = [];
    const rejected: string[] = [];
    const withdrawn: string[] = [];
    const reconciled: Array<{ localId: string; exact: boolean }> = [];
    const predecessors: string[][] = [];
    const home = createMutableApiSessionClientFixture({ sessionId: 'destination', overrides: {
      observePendingSessionFollow: async request => {
        if (exit === 'Stop during preparation' && !ending && request?.inputLocalIds?.includes('opener')) {
          signal.abort(new ForegroundInputStop(true));
          signal = new AbortController();
          endFailedAttempt();
        }
        return { ok: true, v: 1, sessionId: 'destination', publisherGeneration: '1', currentSourceSessionIds: [],
          observations: observed ? [{ kind: 'admitted_run_input', destinationSessionId: 'destination', localInputId: 'opener',
            delivery: follow.delivery, effectiveDelivery: 'wake',
            ...(exit === 'Follow withdrawal' ? { disposition: 'withdrawn' as const } : {}) }] : [] };
      },
      withdrawSessionInputBeforeProviderDispatch: async ({ localId }) => {
        withdrawn.push(localId);
        endFailedAttempt();
        return true;
      },
      reconcileSessionInputForProviderDispatch: async ({ localId, claimedOriginal }) => {
        reconciled.push({ localId, exact: claimedOriginal !== undefined });
        if (localId !== 'opener') return 'admitted';
        if (exit !== 'missing Follow context') endFailedAttempt();
        return exit === 'Home withdrawal' || (exit === 'final Home refusal' && claimedOriginal) ? 'withdrawn' : 'admitted';
      },
      observeProviderInputSettlement: async outcome => {
        if (outcome.kind === 'rejected_before_effect') {
          rejected.push(outcome.localId);
          // Nothing else is queued before this: the collected peers themselves end the wait for the report.
          if (exit === 'missing Follow context') endFailedAttempt();
        }
        return true;
      },
    } });
    home.__setMetadata(createTestMetadata({ permissionMode: 'default', permissionModeUpdatedAt: 0 }));
    const inputConsumer = createSessionProviderInputConsumer({
      messageQueue: queue, readInputLocalIds: normalizePermissionModeQueuedPromptLocalIds,
      resolveSessionMessageCollectMinutes: () => 2, refreshBeforeQueuedBatch: false,
      session: { waitForMetadataUpdate: abort => home.waitForMetadataUpdate(abort),
        materializeNextPendingMessageSafely: async (options?: MaterializeNextPendingOptions) => {
          const index = claimed.length;
          const id = ids[index];
          if (!id) return { type: 'no_pending' };
          predecessors.push([...options?.collectedSessionMessageLocalIds ?? []]);
          claimed.push(id);
          const inputAdmissionReceipt = { v: 1, issuer: 'authenticatedMachine' } as const;
          const authority = settleSessionInputRequestV1({
            request: { v: 1, producer: 'sessionAction', permission: {}, sourceSession: {
              sourceSessionId: `${id}-sender`, sourceTurnId: `${id}-turn`, sourceInputId: `${id}-input`, via: 'action',
            } },
            currentSessionPermissionCeiling: 'default', inputAdmissionReceipt,
          });
          const prompt = {
            localId: id, userMessageSeq: index + 1, pendingClaimUpdatedAt: index + 1,
            text: index < 2 ? `[input:${id}]` : 'Read the Follow update',
            actionRequestAttributionV1: deriveSessionInputActionRequestAttributionV1({
              requestRef: id, persona: { serverId: 'home', sessionId: 'destination' }, messageRole: 'user',
              origin: null, inputAdmissionReceipt, inputAuthority: authority,
            }),
            causalPermissionAuthority: readSessionInputCausalPermissionAuthorityV1(
              withSessionInputAuthorityV1({}, authority), 'stored', inputAdmissionReceipt) ?? undefined,
            [claimedPendingInputOriginal]: [{ localId: id, readOriginal: () => undefined }],
            ...(id === 'opener' ? { followDeliveries: [follow] } : {}),
          };
          queue.pushIsolate(prompt, mode);
          const next = ids[index + 1];
          return { type: 'materialized', localId: id, seq: index + 1, updatedAt: index + 1, content: null,
            ...(next ? { collectionReleased: true as const, collectionSuccessorLocalId: next } : {}) };
        },
      },
    });
    const reconciler = createSessionFollowContextReconciler({ session: home, hydrateObservation: async () => null,
      maxFollowContextUtf8Bytes: 8192 });
    const { sent, failures } = await runCollectedTurns(home, queue, reconciler, ids, 0,
      { inputConsumer, signal: () => signal.signal, endInputId });
    expect(claimed).toEqual(ids);
    expect(predecessors).toEqual([[], ['design'], ['design', 'tests']]);
    expect(withdrawn).toEqual(exit === 'Follow withdrawal' ? ['opener'] : []);
    expect(reconciled.filter(input => input.localId === 'opener')).toEqual(exit === 'Follow withdrawal'
      ? [] : [{ localId: 'opener', exact: exit === 'final Home refusal' }]);
    expect(failures).toEqual([]);
    expect(sent.flatMap(turn => turn.inputIds)).toEqual(['design', 'tests', endInputId]);
    expect(sent.flatMap(turn => turn.text.match(/\[input:[^\]]+\]/g) ?? [])).toEqual(['[input:design]', '[input:tests]']);
    expect(rejected).toEqual(exit === 'Stop during preparation' || exit === 'missing Follow context' ? ['opener'] : []);
  });

  it.each([
    'control', 'peer withdrawn', 'peer refused', 'report withdrawn', 'report handed back', 'withdrawal unconfirmed',
    'native admission refused', 'Stop during native admission',
  ] as const)('keeps eligible collected inputs and settles refusals after %s', async exit => {
    const ids = ['design', 'tests', 'opener'] as const;
    const endInputId = 'after-exit';
    const report = exit.startsWith('report') || exit === 'withdrawal unconfirmed';
    const observed = exit === 'report withdrawn' || exit === 'withdrawal unconfirmed';
    const nativeAdmissionRefused = exit === 'native admission refused';
    const nativeAdmissionStopped = exit === 'Stop during native admission';
    const daemonUnavailable = createNativeAgentSessionEffectBoundaryError('authority_unavailable_before_effect');
    const gone = new Map<string, 'withdrawn' | 'rejected'>();
    if (exit === 'peer withdrawn' || exit === 'peer refused') {
      gone.set('design', exit === 'peer withdrawn' ? 'withdrawn' : 'rejected');
    }
    const follow = { localInputId: 'design', userMessageSeq: 1, delivery: SessionFollowInputV1Schema.parse({
      v: 1, delivery: 'wake', original: { source: { kind: 'workflow_run', runId: 'opener-run' }, revision: 1 },
      event: { kind: 'finished' },
    }) };
    const mode = { permissionMode: 'default' } as const;
    const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(value => value.permissionMode,
      { batcher: combinePermissionModeQueuedPrompts, withContext: appendNextTurnContextToQueuedPrompt,
        canRetainCollectionContext: canRetainCollectedSessionMessage });
    const signal = new AbortController();
    let ending = false;
    const endFailedAttempt = () => {
      if (ending) return;
      ending = true;
      queue.pushIsolate({ localId: endInputId, text: 'Follow-up from the person' }, mode);
    };
    const claimed: string[] = [];
    const rejected: string[] = [];
    const withdrawn: string[] = [];
    const reconciled: string[] = [];
    const stopped: string[] = [];
    const returned: string[] = [];
    const predecessors: string[][] = [];
    const home = createMutableApiSessionClientFixture({ sessionId: 'destination', overrides: {
      observePendingSessionFollow: async () => {
        return { ok: true, v: 1, sessionId: 'destination', publisherGeneration: '1', currentSourceSessionIds: [],
          observations: observed ? [{ kind: 'admitted_run_input', destinationSessionId: 'destination', localInputId: 'design',
            delivery: follow.delivery, effectiveDelivery: 'wake',
            disposition: 'withdrawn' as const }] : [] };
      },
      withdrawSessionInputBeforeProviderDispatch: async ({ localId }) => {
        withdrawn.push(localId);
        endFailedAttempt();
        if (exit === 'withdrawal unconfirmed' && withdrawn.length === 1) return false;
        gone.set(localId, 'withdrawn');
        return true;
      },
      returnInputForPreparation: async localId => {
        returned.push(localId);
        gone.set(localId, 'rejected');
        endFailedAttempt();
        return true;
      },
      reconcileSessionInputForProviderDispatch: async ({ localId }) => {
        reconciled.push(localId);
        endFailedAttempt();
        return gone.get(localId) ?? 'admitted';
      },
      observeProviderInputSettlement: async outcome => {
        if (outcome.kind === 'rejected_before_effect') {
          if (outcome.diagnostic?.code === 'input_stopped_before_read') stopped.push(outcome.localId);
          if (nativeAdmissionRefused && gone.has(outcome.localId)) return false;
          rejected.push(outcome.localId);
          if (nativeAdmissionRefused || nativeAdmissionStopped) gone.set(outcome.localId, 'rejected');
        }
        return true;
      },
    } });
    home.__setMetadata(createTestMetadata({ permissionMode: 'default', permissionModeUpdatedAt: 0 }));
    const inputConsumer = createSessionProviderInputConsumer({
      messageQueue: queue, readInputLocalIds: normalizePermissionModeQueuedPromptLocalIds,
      resolveSessionMessageCollectMinutes: () => 2, refreshBeforeQueuedBatch: false,
      session: { waitForMetadataUpdate: abort => home.waitForMetadataUpdate(abort),
        materializeNextPendingMessageSafely: async (options?: MaterializeNextPendingOptions) => {
          const index = claimed.length;
          const id = ids[index];
          if (!id) return { type: 'no_pending' };
          predecessors.push([...options?.collectedSessionMessageLocalIds ?? []]);
          claimed.push(id);
          const inputAdmissionReceipt = { v: 1, issuer: 'authenticatedMachine' } as const;
          const authority = settleSessionInputRequestV1({
            request: { v: 1, producer: 'sessionAction', permission: {}, sourceSession: {
              sourceSessionId: `${id}-sender`, sourceTurnId: `${id}-turn`, sourceInputId: `${id}-input`, via: 'action',
            } },
            currentSessionPermissionCeiling: 'default', inputAdmissionReceipt,
          });
          const prompt = {
            localId: id, userMessageSeq: index + 1, pendingClaimUpdatedAt: index + 1,
            text: `[input:${id}]`,
            actionRequestAttributionV1: deriveSessionInputActionRequestAttributionV1({
              requestRef: id, persona: { serverId: 'home', sessionId: 'destination' }, messageRole: 'user',
              origin: null, inputAdmissionReceipt, inputAuthority: authority,
            }),
            causalPermissionAuthority: readSessionInputCausalPermissionAuthorityV1(
              withSessionInputAuthorityV1({}, authority), 'stored', inputAdmissionReceipt) ?? undefined,
            [claimedPendingInputOriginal]: [{ localId: id, readOriginal: () => undefined }],
            ...(report && id === 'design' ? { followDeliveries: [follow] } : {}),
          };
          queue.pushIsolate(prompt, mode);
          const next = ids[index + 1];
          return { type: 'materialized', localId: id, seq: index + 1, updatedAt: index + 1, content: null,
            ...(next ? { collectionReleased: true as const, collectionSuccessorLocalId: next } : {}) };
        },
      },
    });
    const reconciler = createSessionFollowContextReconciler({ session: home, hydrateObservation: async () => null,
      maxFollowContextUtf8Bytes: 8192 });
    const { sent, failures } = await runCollectedTurns(home, queue, reconciler, ids, 0,
      { inputConsumer, signal: () => signal.signal, endInputId,
        ...(nativeAdmissionRefused || nativeAdmissionStopped ? { authorizeNewTurn: async ({ inputId }, stop) => {
          if (inputId === 'opener') {
            if (nativeAdmissionRefused) throw daemonUnavailable;
            await stop();
          }
          return { status: 'admitted' };
        } } : {}) });
    expect(claimed).toEqual(ids);
    expect(predecessors).toEqual([[], ['design'], ['design', 'tests']]);
    if (nativeAdmissionRefused || nativeAdmissionStopped) {
      expect(failures).toEqual(nativeAdmissionStopped ? [] : [daemonUnavailable]);
      if (nativeAdmissionStopped) expect(stopped).toEqual(rejected);
      expect(rejected).toEqual(ids);
      expect(sent.flatMap(turn => turn.inputIds)).toEqual([endInputId]);
      return;
    }
    expect(withdrawn).toEqual(exit === 'withdrawal unconfirmed' ? ['design', 'design'] : observed ? ['design'] : []);
    expect(returned).toEqual(exit === 'report handed back' ? ['design'] : []);
    expect(sent.flatMap(turn => turn.text.match(/\[input:[^\]]+\]/g) ?? [])).toEqual([
      ...(exit === 'control' ? ['[input:design]'] : []), '[input:tests]', '[input:opener]',
    ]);
    if (report) expect(reconciled).not.toContain('design');
    expect(rejected).toEqual(exit === 'peer refused' ? ['design'] : []);
    if (exit === 'peer refused') {
      expect(failures).toEqual([expect.objectContaining({ code: 'session_input_rejected' })]);
    } else {
      expect(failures).toEqual([]);
    }
  });
  it('renders one collected named Session report and one finished Run report beside one person message', async () => {
    const sessionTurn = { id: 'session-turn', status: 'completed' as const };
    const sessionDelivery = SessionFollowInputV1Schema.parse({ v: 1, delivery: 'wake',
      original: { sourceSessionId: 'helper-session', sourceTurn: sessionTurn }, event: { kind: 'finished' } });
    const runDelivery = SessionFollowInputV1Schema.parse({ v: 1, delivery: 'wake',
      original: { source: { kind: 'execution_run' as const, runId: 'helper-run', sessionId: 'helper-run-session' }, terminalEventId: 'run-end' },
      event: { kind: 'finished' } });
    const sessionObservation = {
      kind: 'admitted_input' as const, localInputId: 'helper-session', userMessageSeq: 1,
      sourceSessionId: 'helper-session', destinationSessionId: 'destination', relation: 'manager' as const,
      attachedAt: 1, policy: { preset: 'everything' as const }, delivered: { transcriptSeq: 0, readyEventSeq: 0,
        agentStateVersion: 0, turn: null }, observed: { transcriptSeq: 0, readyEventSeq: 0,
        agentStateVersion: 0, turn: sessionTurn }, delivery: sessionDelivery, effectiveDelivery: 'wake' as const,
    };
    const runUpdate = composeExecutionRunWorkerUpdateV1({ runId: 'helper-run', sessionId: 'helper-run-session',
      status: 'succeeded', canInspect: true, result: 'RUN_REPORT' });
    const sessionEnvelope = {
      v: 1 as const, kind: 'session_follow_update' as const,
      edge: { sourceSessionId: 'helper-session', destinationSessionId: 'destination' },
      reason: 'source_changed' as const, deliveryIntent: 'context_only' as const,
      observed: sessionObservation.observed,
      awareness: { v: 1 as const, sessionId: 'helper-session', title: 'Named Helper', lifecycle: 'ready' as const,
        runtime: 'idle' as const, freshness: 'live' as const,
        operational: { primary: 'ready' as const, reasons: ['ready' as const] }, encryption: 'plain' as const,
        availability: 'complete' as const }, recentMessages: [], truncated: false,
    };
    const acknowledged = new Set<string>();
    const session = createMutableApiSessionClientFixture({ sessionId: 'destination', overrides: {
      observePendingSessionFollow: async () => ({ ok: true, v: 1, sessionId: 'destination', publisherGeneration: '1',
        currentSourceSessionIds: ['helper-session'], observations: [
          ...(acknowledged.has('helper-session') ? [] : [sessionObservation]),
          ...(acknowledged.has('helper-run') ? [] : [{ kind: 'admitted_run_input' as const, destinationSessionId: 'destination',
            localInputId: 'helper-run', delivery: runDelivery, effectiveDelivery: 'wake' as const, workerUpdate: runUpdate }]),
        ] }),
      acknowledgeSessionFollow: async request => {
        if ('localInputId' in request) acknowledged.add(request.localInputId);
        if ('original' in request) {
          return { ok: true, v: 1, destinationSessionId: 'destination', localInputId: request.localInputId,
            original: request.original };
        }
        return { ok: true, v: 1, destinationSessionId: 'destination', sourceSessionId: request.sourceSessionId,
          delivered: request.consumed };
      },
    } });
    session.__setMetadata(createTestMetadata({ permissionMode: 'default', permissionModeUpdatedAt: 0 }));
    const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(mode => mode.permissionMode,
      { batcher: combinePermissionModeQueuedPrompts, withContext: appendNextTurnContextToQueuedPrompt,
        canRetainCollectionContext: canRetainCollectedSessionMessage });
    const claimed = (localId: string) => ({ [claimedPendingInputOriginal]: [{ localId, readOriginal: () => undefined }] });
    queue.pushIsolate({ ...claimed('helper-session'), localId: 'helper-session', userMessageSeq: 1, text: 'Session delivery',
      followDeliveries: [{ localInputId: 'helper-session', userMessageSeq: 1, delivery: sessionDelivery }] }, { permissionMode: 'default' });
    queue.pushIsolate({ ...claimed('helper-run'), localId: 'helper-run', userMessageSeq: 2, text: 'Run delivery',
      followDeliveries: [{ localInputId: 'helper-run', userMessageSeq: 2, delivery: runDelivery }] }, { permissionMode: 'default' });
    const human = 'PERSON_MESSAGE';
    queue.pushIsolate({ ...claimed('person'), localId: 'person', userMessageSeq: 3, text: human,
      actionRequestAttributionV1: deriveSessionInputActionRequestAttributionV1({ requestRef: 'person',
        persona: { serverId: 'home', sessionId: 'destination' }, messageRole: 'user', origin: null,
        inputAdmissionReceipt: { v: 1, issuer: 'authenticatedAccount', actorAccountId: 'owner', sessionRelationship: 'owner' } }) },
      { permissionMode: 'default' });
    expect(queue.retainCollectionContext(item => item.localId === 'helper-session', item => item.localId === 'helper-run')).toBe(true);
    expect(queue.retainCollectionContext(item => item.localId === 'helper-run', item => item.localId === 'person')).toBe(true);
    const reconciler = createSessionFollowContextReconciler({ session,
      hydrateObservation: async () => ({ ...sessionEnvelope,
        workerUpdate: { v: 1 as const, workerKind: 'session' as const, workerId: 'helper-session', ownerState: 'settled' as const,
          wake: 'finished' as const, headline: 'SESSION_REPORT', canInspect: true }, finishedAtMs: 10 }),
      maxFollowContextUtf8Bytes: 8192 });
    const runReportId = deriveExecutionRunWorkerUpdateLocalId('run-end');
    const preparedExecutionRunReports = new Map([[runReportId, { update: runUpdate, finishedAtMs: 20 }]]);
    const result = await runCollectedTurns(session, queue, input => reconciler({ ...input, preparedExecutionRunReports }),
      ['helper-session', 'helper-run', 'person'], 1);
    expect(result.failures).toEqual([]);
    expect(result.sent).toHaveLength(1);
    expect(result.sent[0]?.inputIds).toEqual(['person']);
    expect.soft(result.sent[0]?.text.match(/SESSION_REPORT/g)).toHaveLength(1);
    expect.soft(result.sent[0]?.text.match(/RUN_REPORT/g)).toHaveLength(1);
    expect(result.sent[0]?.text.match(/PERSON_MESSAGE/g)).toHaveLength(1);
    expect(result.sent[0]?.text).toContain('worker_name="Named Helper"');
    expect(result.settled).toEqual(['helper-session', 'helper-run', 'person']);
  });

  it('keeps uncollected reports after Stop in finish order', async () => {
    const reports = [
      { id: 'a-finished-second', text: 'SECOND_REPORT', finishedAtMs: 20 },
      { id: 'z-finished-first', text: 'FIRST_REPORT', finishedAtMs: 10 },
    ];
    const zeroFrontier = { transcriptSeq: 0, readyEventSeq: 0, agentStateVersion: 0, turn: null };
    const observations = reports.map(({ id }, index) => {
      const turn = { id: `turn-${id}`, status: 'completed' as const };
      const delivery = SessionFollowInputV1Schema.parse({ v: 1, delivery: 'wake',
        original: { sourceSessionId: id, sourceTurn: turn }, event: { kind: 'finished' } });
      return { kind: 'admitted_input' as const, localInputId: `input-${id}`, userMessageSeq: index + 1,
        sourceSessionId: id, destinationSessionId: 'destination', relation: 'manager' as const, attachedAt: 1,
        delivered: zeroFrontier, observed: { ...zeroFrontier, turn }, delivery, effectiveDelivery: 'wake' as const };
    });
    const session = createMutableApiSessionClientFixture({ sessionId: 'destination', overrides: {
      observePendingSessionFollow: async () => ({ ok: true, v: 1, sessionId: 'destination', publisherGeneration: '1',
        currentSourceSessionIds: reports.map(report => report.id), observations }),
    } });
    const reconciler = createSessionFollowContextReconciler({ session, maxFollowContextUtf8Bytes: 8192,
      hydrateObservation: async ({ observation }) => {
        const report = reports.find(candidate => candidate.id === observation.sourceSessionId);
        if (!report) return null;
        return {
          v: 1, kind: 'session_follow_update' as const,
          edge: { sourceSessionId: observation.sourceSessionId, destinationSessionId: 'destination' },
          reason: 'source_changed' as const, deliveryIntent: 'context_only' as const, observed: observation.observed,
          awareness: { v: 1 as const, sessionId: observation.sourceSessionId, title: observation.sourceSessionId,
            lifecycle: 'ready' as const, runtime: 'idle' as const, freshness: 'live' as const,
            operational: { primary: 'ready' as const, reasons: ['ready' as const] }, encryption: 'plain' as const,
            availability: 'complete' as const }, recentMessages: [], truncated: false,
          workerUpdate: { v: 1 as const, workerKind: 'session' as const, workerId: observation.sourceSessionId,
            ownerState: 'settled' as const, wake: 'finished' as const,
            headline: report.text, canInspect: true },
          finishedAtMs: report.finishedAtMs,
        };
      },
    });
    const followDeliveries = observations.map(({ localInputId, delivery }, index) => ({
      localInputId, delivery, userMessageSeq: 17 + index, quietFollowReport: true,
    }));
    const prepared = await reconciler({ signal: new AbortController().signal, followDeliveries });
    const prompt = renderSessionInputContextPromptV1({ transformedUserText: 'PERSON_AFTER_STOP',
      workerUpdates: prepared?.workerUpdates, userTextPlacement: 'beforeContext', orderHeldReportsByFinish: true });
    expect(prompt.match(/PERSON_AFTER_STOP|FIRST_REPORT|SECOND_REPORT/g))
      .toEqual(['PERSON_AFTER_STOP', 'FIRST_REPORT', 'SECOND_REPORT']);
  });

});
