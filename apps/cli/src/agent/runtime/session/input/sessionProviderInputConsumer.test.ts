import { describe, expect, it, vi } from 'vitest';

import { HttpStatusError } from '@/api/client/httpStatusError';
import { claimedPendingInputOriginal, type Metadata, type UserMessage } from '@/api/types';
import type { MaterializeNextPendingOptions, RuntimeActivitySnapshotTail } from '@/api/session/sessionClientPort';
import { renderSessionInputProviderPrompt } from '@/agent/runtime/turns/prepareSessionInputForProviderDispatch';
import { createPermissionModeQueueState } from '@/agent/runtime/createPermissionModeQueueState';
import { createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import { MessageQueue2 } from '@/agent/runtime/modeMessageQueue';
import { registerPermissionModeMessageQueueBinding } from '@/agent/runtime/permissions/bindModeQueue';
import { combinePermissionModeQueuedPrompts, normalizePermissionModeQueuedPromptLocalIds } from '@/agent/runtime/permissions/queuedPrompt';
import type {
  PermissionModeQueuedPrompt,
  PermissionModeQueuedPromptMode,
} from '@/agent/runtime/permissions/queuedPrompt';
import { createDeferred } from '@/testkit/async/deferred';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { logger } from '@/ui/logger';
import { deriveSessionInputActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { withSessionMessageModelSelectionV1 } from '@happier-dev/protocol/providers/model-selection';
import { SESSION_MESSAGE_PROVENANCE_META_KEY } from '@happier-dev/protocol/sessions/messages/sessionMessageProvenanceV1';
import { settleSessionInputRequestV1, withSessionInputAuthorityV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { writeSessionPendingQueueHoldV1ToMetadata } from '@happier-dev/protocol';
import {
  createSessionProviderInputConsumer,
  PendingQueueMaterializationAuthError,
} from './sessionProviderInputConsumer';

describe('createSessionProviderInputConsumer', () => {
  it('dispatches through an unavailable secondary pool and resumes a held input after the applied pool changes', async () => {
    let activeService = 'openai';
    const consumer = createSessionProviderInputConsumer({
      messageQueue: new MessageQueue2<{ id: string }, string>(() => 'hash'),
      session: { waitForMetadataUpdate: () => new Promise<boolean>(() => {}) },
      appliesToProviderInput: ({ serviceId }) => serviceId === activeService,
    });
    await consumer.enforceProviderInputAdmission({
      kind: 'action_required', reason: 'group_unavailable', serviceId: 'anthropic', groupId: 'pool',
    });
    expect(consumer.readProviderInputAdmission()).toEqual({ kind: 'admitted' });
    const signal = new AbortController().signal;
    const dispatch = vi.fn(async () => 'sent');
    await expect(consumer.runProviderInputDispatch({ abortSignal: signal, dispatch }))
      .resolves.toEqual({ status: 'dispatched', value: 'sent' });

    activeService = 'anthropic';
    expect(consumer.readProviderInputAdmission()).toMatchObject({ reason: 'group_unavailable' });
    const held = consumer.runProviderInputDispatch({ abortSignal: signal, dispatch });
    expect(dispatch).toHaveBeenCalledTimes(1);
    activeService = 'openai';
    consumer.notifyInputReadinessChanged();
    await expect(held).resolves.toEqual({ status: 'dispatched', value: 'sent' });
    expect(dispatch).toHaveBeenCalledTimes(2);
  });

  it('wakes once at the Home collection deadline without polling or postponing it on arrival', async () => {
    vi.useFakeTimers();
    const timers = vi.spyOn(globalThis, 'setTimeout');
    const controller = new AbortController();
    const queue = new MessageQueue2<{ id: string }, string>(() => 'hash');
    const collectUntilMs = Date.now() + 120_000;
    const publishCollectionDeadline = vi.fn();
    const metadataWakes: Array<(updated: boolean) => void> = [];
    const materialize = vi.fn(async (_options?: MaterializeNextPendingOptions) => {
      const collectionWaitMs = collectUntilMs - Date.now();
      if (collectionWaitMs > 0) {
        return { type: 'deferred' as const, reason: 'collecting_session_messages' as const, collectUntilMs, collectionWaitMs };
      }
      queue.pushImmediate('the collected input', { id: 'mode' });
      return { type: 'materialized' as const, localId: 'collected', seq: 1, content: null };
    });
    const readPendingQueueState = vi.fn();
    const consumer = createSessionProviderInputConsumer({
      messageQueue: queue,
      resolveSessionMessageCollectMinutes: () => 2,
      session: {
        materializeNextPendingMessageSafely: materialize,
        publishCollectionDeadline,
        hasPendingProviderInput: () => true,
        readPendingQueueStateForLiveWork: readPendingQueueState,
        waitForMetadataUpdate: signal => new Promise<boolean>(resolve => {
          const finish = (updated: boolean) => {
            signal?.removeEventListener('abort', onAbort);
            resolve(updated);
          };
          const onAbort = () => finish(false);
          metadataWakes.push(finish);
          signal?.addEventListener('abort', onAbort, { once: true });
        }),
      },
    });
    const input = consumer.waitForNextInput({ abortSignal: controller.signal });
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(materialize).toHaveBeenCalledTimes(1);
      expect(materialize).toHaveBeenLastCalledWith(expect.objectContaining({ collectAfterMinutes: 2 }));
      expect(timers.mock.calls.flatMap(([, delay]) => delay === 120_000 || delay === 60_000 ? [delay] : [])).toEqual([120_000]);
      expect(publishCollectionDeadline.mock.calls).toEqual([[collectUntilMs]]);

      await vi.advanceTimersByTimeAsync(60_000);
      expect(materialize).toHaveBeenCalledTimes(1);
      expect(metadataWakes).toHaveLength(1);
      metadataWakes.shift()?.(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(materialize).toHaveBeenCalledTimes(2);
      expect(timers.mock.calls.flatMap(([, delay]) => delay === 120_000 || delay === 60_000 ? [delay] : [])).toEqual([120_000]);
      expect(publishCollectionDeadline.mock.calls).toEqual([[collectUntilMs]]);

      await vi.advanceTimersByTimeAsync(59_999);
      expect(materialize).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(materialize).toHaveBeenCalledTimes(3);
      await expect(input).resolves.toMatchObject({ message: 'the collected input' });
      expect(publishCollectionDeadline.mock.calls).toEqual([[collectUntilMs], [undefined]]);
      expect(readPendingQueueState).not.toHaveBeenCalled();
    } finally {
      controller.abort();
      await input.catch(() => undefined);
      timers.mockRestore();
      vi.useRealTimers();
    }
  });

  it('lets automatic work finish while peer inputs are collecting', async () => {
    const abort = new AbortController();
    const mode = { id: 'foreground' };
    const batch = { message: 'own Run finished', mode, isolate: true, hash: 'run' };
    const queue = new MessageQueue2<typeof mode, string>(() => 'mode');
    const consumer = createSessionProviderInputConsumer({
      messageQueue: queue,
      resolveSessionMessageCollectMinutes: () => 2,
      takeContextOnlyInput: async () => batch,
      session: {
        hasPendingProviderInput: () => true,
        waitForMetadataUpdate: () => new Promise<boolean>(() => {}),
        materializeNextPendingMessageSafely: async () => ({
          type: 'deferred', reason: 'collecting_session_messages',
          collectUntilMs: Date.now() + 120_000, collectionWaitMs: 120_000,
        }),
      },
    });
    try {
      const first = consumer.waitForNextInput({ abortSignal: abort.signal });
      // End the wait at the next event-loop turn if Pending wrongly blocks the Run.
      const stop = setImmediate(() => abort.abort());
      expect(await first).toEqual(batch);
      clearImmediate(stop);
      const committed = await consumer.finalizeContextOnlyInput({
        batch, abortSignal: abort.signal, recheck: async () => true, commit: async () => true,
      });
      expect(committed).toBe('committed');
    } finally { abort.abort(); }
  });

  it('clears the current countdown and claims messages on the metadata change to Off', async () => {
    const abort = new AbortController();
    const mode = { id: 'foreground' };
    const messageQueue = new MessageQueue2<typeof mode, string>(() => 'mode');
    const collectUntilMs = Date.now() + 120_000;
    const published: Array<number | undefined> = [];
    let minutes: number | null = 2;
    const changed = createDeferred<boolean>();
    const listening = createDeferred<void>();
    let waits = 0;
    const consumer = createSessionProviderInputConsumer({
      messageQueue,
      resolveSessionMessageCollectMinutes: () => minutes,
      session: {
        waitForMetadataUpdate: signal => {
          listening.resolve();
          if (waits++ === 0) return changed.promise;
          return new Promise<boolean>(resolve => signal?.addEventListener('abort', () => resolve(false), { once: true }));
        },
        publishCollectionDeadline: deadline => { published.push(deadline); },
        materializeNextPendingMessageSafely: async options => {
          if (options?.collectAfterMinutes) return {
            type: 'deferred', reason: 'collecting_session_messages',
            collectUntilMs, collectionWaitMs: 120_000,
          };
          messageQueue.pushImmediate('waiting peer report', mode);
          return { type: 'materialized', localId: 'original', seq: 1, content: null };
        },
      },
    });
    try {
      const turn = consumer.waitForNextInput({ abortSignal: abort.signal });
      await listening.promise;
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(published).toEqual([collectUntilMs]);
      minutes = null;
      changed.resolve(true);
      const stop = setImmediate(() => abort.abort());
      expect(await turn).toMatchObject({ message: 'waiting peer report' });
      clearImmediate(stop);
      expect(published).toEqual([collectUntilMs, undefined]);
    } finally { abort.abort(); }
  });

  it('delivers immediately if the saved Collect choice cannot be read', async () => {
    const abort = new AbortController();
    const mode = { id: 'foreground' };
    const messageQueue = new MessageQueue2<typeof mode, string>(() => 'mode');
    const materialize = vi.fn(async (_options?: MaterializeNextPendingOptions) => {
      messageQueue.pushImmediate('the first queued report', mode);
      return { type: 'materialized' as const, localId: 'original', seq: 1, content: null };
    });
    const consumer = createSessionProviderInputConsumer({
      messageQueue,
      resolveSessionMessageCollectMinutes: () => null,
      session: {
        waitForMetadataUpdate: () => new Promise<boolean>(() => {}),
        materializeNextPendingMessageSafely: materialize,
      },
    });
    try {
      expect(await consumer.waitForNextInput({ abortSignal: abort.signal })).toMatchObject({ message: 'the first queued report' });
      expect(materialize.mock.calls[0]?.[0]).not.toHaveProperty('collectAfterMinutes');
    } finally { abort.abort(); }
  });

  it.each([undefined, null])('clears a resumed collection deadline when collection is Off (%s)', async afterMinutes => {
    vi.useFakeTimers();
    const timers = vi.spyOn(globalThis, 'setTimeout');
    const queue = new MessageQueue2<{ id: string }, string>(() => 'hash');
    const abort = new AbortController();
    const collectUntilMs = Date.now() + 120_000;
    const publishCollectionDeadline = vi.fn();
    let inputCount = 0;
    const materialize = vi.fn(async (_options?: MaterializeNextPendingOptions) => {
      const localId = `pending-${++inputCount}`;
      queue.pushImmediate(localId, { id: 'mode' });
      return { type: 'materialized' as const, localId, seq: inputCount, content: null };
    });
    const consumer = createSessionProviderInputConsumer({
      messageQueue: queue,
      resolveSessionMessageCollectMinutes: () => afterMinutes ?? null,
      session: {
        materializeNextPendingMessageSafely: materialize,
        // The saved tuple can remain visible until its asynchronous clear is acknowledged.
        getAgentStateSnapshot: () => ({ collectUntilMs }),
        publishCollectionDeadline,
        waitForMetadataUpdate: async () => false,
      },
    });
    const wait = () => consumer.waitForNextInput({ abortSignal: abort.signal });
    try {
      await expect(wait()).resolves.toMatchObject({ message: 'pending-1' });
      consumer.releaseInputBatch();
      await expect(wait()).resolves.toMatchObject({ message: 'pending-2' });
      expect(materialize.mock.calls.map(([options]) => options?.collectAfterMinutes)).toEqual([undefined, undefined]);
      expect(timers.mock.calls.some(([, delay]) => delay === 120_000)).toBe(false);
      expect(publishCollectionDeadline.mock.calls).toEqual([[undefined]]);
    } finally {
      abort.abort();
      timers.mockRestore();
      vi.useRealTimers();
    }
  });

  it.each([
    { boundary: 'person model', count: 2 },
    { boundary: 'refused person', count: 2 },
    { boundary: 'compatible', count: 2 },
    { boundary: 'compatible', count: 3 },
    { boundary: 'compatible', count: 20 },
    { boundary: 'different permission', count: 3 },
    { boundary: 'native command', count: 3 },
  ] as const)('preserves $count ordered original claims at a $boundary collection boundary', async ({ boundary, count }) => {
    const splitPermission = boundary === 'different permission';
    const nativeCommand = boundary === 'native command';
    const refusedPerson = boundary === 'refused person';
    const hasPerson = refusedPerson || boundary === 'person model';
    const split = splitPermission || nativeCommand || refusedPerson;
    const ids = ['design', 'tests', 'release', ...Array.from({ length: Math.max(0, count - 3) }, (_, index) => `peer-${index + 4}`)].slice(0, count);
    const inputs = [...ids];
    const claims: string[] = [];
    const selectedModel = { source: 'native', agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'selected-model' } as const;
    const returned: string[] = [];
    const returnInputForPreparation = async (localId: string, claimUpdatedAt: number) => {
      expect(claimUpdatedAt).toBe(claims.length);
      returned.push(localId);
      inputs.unshift(localId);
      return true;
    };
    const retained: Array<Readonly<{ prior?: readonly string[]; exact?: string; minutes?: number | null }>> = [];
    let receive: ((message: UserMessage) => boolean | void) | undefined;
    const session = createMutableApiSessionClientFixture({
      sessionId: 'receiver',
      metadata: createTestMetadata({ permissionMode: 'default' }),
      overrides: { onUserMessage: handler => { receive = handler; } },
    });
    const { messageQueue } = createPermissionModeQueueState({
      session, agentTargetKey: 'agent:happier.agent.codex/codex', initialPermissionMode: 'default',
      inFlightSteer: { isTurnInFlight: () => false, supportsInFlightSteer: () => true,
        steerText: async () => {}, registerProviderAcceptedEffect: () => {},
        isProviderNativeCommand: text => text === '/vendor-command' },
    });
    const materialize = vi.fn(async (options?: MaterializeNextPendingOptions) => {
      const localId = inputs.shift();
      if (!localId) return { type: 'no_pending' as const };
      retained.push({ prior: options?.collectedSessionMessageLocalIds && [...options.collectedSessionMessageLocalIds],
        exact: options?.collectionExpectedLocalId, minutes: options?.collectAfterMinutes });
      claims.push(localId);
      const collectionSuccessorLocalId = inputs[0];
      const writtenByPerson = hasPerson && localId === 'tests';
      const inputAdmissionReceipt = writtenByPerson
        ? { v: 1 as const, issuer: 'authenticatedAccount' as const, actorAccountId: 'owner', sessionRelationship: 'owner' as const }
        : { v: 1 as const, issuer: 'authenticatedMachine' as const };
      const authority = settleSessionInputRequestV1({
        request: writtenByPerson
          ? { v: 1, producer: 'happierApp', permission: {} }
          : { v: 1, producer: 'sessionAction', permission: {},
            sourceSession: { sourceSessionId: `${localId}-sender`, sourceTurnId: `${localId}-turn`,
              sourceInputId: `${localId}-input`, via: 'action' } },
        currentSessionPermissionCeiling: splitPermission && localId !== 'design' ? 'read-only' : 'default',
        inputAdmissionReceipt,
      });
      if (!receive) throw new Error('Pending input binding missing');
      const message = {
        role: 'user' as const, localId, content: {
          type: 'text' as const, text: (nativeCommand || refusedPerson) && localId === 'tests' ? '/vendor-command' : `${localId} content`,
        },
        inputAdmissionReceipt,
        actionRequestAttributionV1: deriveSessionInputActionRequestAttributionV1({ requestRef: localId, messageRole: 'user', origin: null,
          persona: { serverId: 'home', sessionId: 'receiver' }, inputAdmissionReceipt, inputAuthority: authority }),
        meta: {
          ...withSessionInputAuthorityV1(writtenByPerson
            ? withSessionMessageModelSelectionV1({ appendSystemPrompt: 'selected instructions' },
              { v: 2, updatedAt: 1, ref: selectedModel })
            : {}, authority),
          ...(writtenByPerson ? {} : { [SESSION_MESSAGE_PROVENANCE_META_KEY]: {
            v: 1 as const, kind: 'happierSession' as const, sourceSessionId: `${localId}-sender`, via: 'action' as const,
          } }),
        },
        pendingProviderAction: 'send' as const, pendingRequestedAction: { v: 1, kind: 'enqueue' } as const,
        pendingSessionMessageCollection: true as const,
        [claimedPendingInputOriginal]: { localId, readOriginal: () => undefined },
      };
      receive(message);
      return { type: 'materialized' as const, localId, seq: claims.length, updatedAt: claims.length, content: null,
        ...(collectionSuccessorLocalId ? { collectionSuccessorLocalId, collectionReleased: true as const } : {}) };
    });
    const consumer = createSessionProviderInputConsumer({
      messageQueue, readInputLocalIds: normalizePermissionModeQueuedPromptLocalIds,
      resolveSessionMessageCollectMinutes: () => 2,
      session: { materializeNextPendingMessageSafely: materialize, waitForMetadataUpdate: async () => false,
        ...(hasPerson ? { returnInputForPreparation } : {}) },
    });
    const abort = new AbortController();
    const wait = () => consumer.waitForNextInput({ abortSignal: abort.signal });
    try {
      const first = await wait();
      expect(first?.message[claimedPendingInputOriginal]?.map(original => original.localId))
        .toEqual(split ? ['design'] : ids);
      expect(first?.mode.permissionMode).toBe('default');
      if (refusedPerson) {
        expect(returned).toEqual(['tests']);
        expect(inputs).toEqual(['tests']);
        consumer.releaseInputBatch();
        expect((await wait())?.message.localId).toBe('tests');
        return;
      }
      if (hasPerson) {
        expect(first?.mode).toMatchObject({ modelSelection: selectedModel, appendSystemPrompt: 'selected instructions' });
      }
      if (!split) {
        if (!first) throw new Error('Expected collected provider input');
        const prompt = renderSessionInputProviderPrompt({
          prompt: first.message, transformedUserText: first.message.text,
          providerNativeCommand: false, resolvedContext: { structuredInput: null, promptContext: { references: {} } },
        });
        expect(prompt).toMatch(new RegExp(ids.flatMap(id => hasPerson && id === 'tests' ? [`${id} content`] : [`${id}-sender`, `${id} content`]).join('[\\s\\S]*')));
      } else {
        consumer.releaseInputBatch();
        const second = await wait();
        expect(second?.mode.permissionMode).toBe(splitPermission ? 'read-only' : 'default');
        expect(second?.message[claimedPendingInputOriginal]?.map(original => original.localId))
          .toEqual(nativeCommand ? ['tests'] : ['tests', 'release']);
        if (nativeCommand) {
          expect(second?.message.text).toBe('/vendor-command');
          consumer.releaseInputBatch();
          const third = await wait();
          expect(third?.message[claimedPendingInputOriginal]?.map(original => original.localId)).toEqual(['release']);
        }
      }
      expect(claims).toEqual(ids);
      expect(retained).toEqual(ids.map((id, index) => index === 0
        ? { exact: undefined, prior: undefined, minutes: 2 }
        : { exact: id, prior: split ? [ids[index - 1]] : ids.slice(0, index), minutes: 0 }));
      expect(messageQueue.size()).toBe(0);
    } finally { abort.abort(); }
  });

  it.each(['already queued', 'arrives at Home'] as const)(
    'uses the Home countdown when person input %s during collection', async arrival => {
      vi.useFakeTimers();
      const controller = new AbortController();
      const queue = new MessageQueue2<{ id: string }, string>(() => 'mode');
      const deadline = Date.now() + 120_000;
      const publishCollectionDeadline = vi.fn();
      let personWaitingAtHome = false;
      let wakeHome: (() => void) | undefined;
      const consumer = createSessionProviderInputConsumer({
        messageQueue: queue, resolveSessionMessageCollectMinutes: () => 2,
        session: {
          publishCollectionDeadline,
          hasPendingProviderInput: () => true,
          waitForMetadataUpdate: signal => new Promise(resolve => {
            const onAbort = () => resolve(false);
            signal?.addEventListener('abort', onAbort, { once: true });
            wakeHome = () => {
              signal?.removeEventListener('abort', onAbort);
              resolve(true);
            };
          }),
          materializeNextPendingMessageSafely: async () => {
            if (personWaitingAtHome) {
              personWaitingAtHome = false;
              queue.pushImmediate('person', { id: 'mode' });
              return { type: 'materialized', localId: 'person', seq: 1, content: null, collectionReleased: true };
            }
            if (Date.now() < deadline) return { type: 'deferred', reason: 'collecting_session_messages',
              collectUntilMs: deadline, collectionWaitMs: deadline - Date.now() };
            queue.pushImmediate('collected peer', { id: 'mode' });
            return { type: 'materialized', localId: 'peer', seq: 2, content: null };
          },
        },
      });
      const wait = () => consumer.waitForNextInput({ abortSignal: controller.signal });
      const person = wait();
      try {
        await vi.advanceTimersByTimeAsync(60_000);
        expect(publishCollectionDeadline.mock.calls).toEqual([[deadline]]);
        if (arrival === 'already queued') {
          queue.pushImmediate('person', { id: 'mode' });
        } else {
          personWaitingAtHome = true;
          wakeHome?.();
        }
        await expect(person).resolves.toMatchObject({ message: 'person' });
        expect(publishCollectionDeadline.mock.calls).toEqual(arrival === 'already queued' ? [[deadline]] : [[deadline], [undefined]]);
        consumer.releaseInputBatch();
        await expect(consumer.finalizeContextOnlyInput({
          batch: { message: 'context-only event', mode: { id: 'mode' }, isolate: true, hash: 'context' },
          abortSignal: controller.signal, recheck: async () => true, commit: async () => true,
        })).resolves.toBe(arrival === 'already queued' ? 'committed' : 'deferred');
        if (arrival === 'already queued') {
          const peer = wait();
          await vi.advanceTimersByTimeAsync(60_000);
          await expect(peer).resolves.toMatchObject({ message: 'collected peer' });
          expect(publishCollectionDeadline.mock.calls).toEqual([[deadline], [undefined]]);
        }
      } finally {
        controller.abort();
        await person.catch(() => undefined);
        vi.useRealTimers();
      }
    });

  it('lets user input win during the final context-only recheck, retaining the taken item for its own later turn', async () => {
    const barrier = createDeferred<boolean>();
    const batch = { message: 'required workflow step', mode: { id: 'mode' }, isolate: true, hash: 'step-1' };
    const messageQueue = new MessageQueue2<{ id: string }, string>(() => 'hash');
    const events: string[] = [];
    const consumer = createSessionProviderInputConsumer({
      messageQueue,
      session: { waitForMetadataUpdate: () => new Promise<boolean>(() => {}) },
    });
    const commit = consumer.finalizeContextOnlyInput({
      batch,
      abortSignal: new AbortController().signal,
      recheck: () => barrier.promise,
      commit: async () => { events.push('step-1'); return true; },
    });
    messageQueue.pushImmediate('human wins', { id: 'mode' });
    barrier.resolve(true);
    await expect(commit).resolves.toBe('deferred');
    expect(events).toEqual([]);
    await expect(consumer.waitForNextInput({ abortSignal: new AbortController().signal }))
      .resolves.toMatchObject({ message: 'human wins' });
    await expect(consumer.waitForNextInput({ abortSignal: new AbortController().signal })).resolves.toEqual(batch);
    await expect(consumer.finalizeContextOnlyInput({
      batch, abortSignal: new AbortController().signal, recheck: async () => true,
      commit: async () => { events.push('step-1'); return true; },
    })).resolves.toBe('committed');
    expect(events).toEqual(['step-1']);
  });

  it('does not publish a context-only event when the final dispatch check declines', async () => {
    const consumer = createSessionProviderInputConsumer({
      messageQueue: new MessageQueue2<{ id: string }, string>(() => 'hash'),
      session: { waitForMetadataUpdate: () => new Promise<boolean>(() => {}) },
    });
    const events: string[] = [];
    await expect(consumer.finalizeContextOnlyInput({
      batch: { message: 'withdrawn', mode: { id: 'mode' }, isolate: true, hash: 'withdrawn' },
      abortSignal: new AbortController().signal, recheck: async () => false,
      commit: async () => { events.push('withdrawn'); return true; },
    })).resolves.toBe('withdrawn');
    expect(events).toEqual([]);
  });

  it('retains context-only input behind Pending input observed during the final recheck', async () => {
    const barrier = createDeferred<boolean>();
    let pending = false;
    const batch = { message: 'host context', mode: { id: 'mode' }, isolate: true, hash: 'wake' };
    const events: string[] = [];
    const queue = new MessageQueue2<{ id: string }, string>(() => 'hash');
    const consumer = createSessionProviderInputConsumer({
      messageQueue: queue,
      session: {
        waitForMetadataUpdate: () => new Promise<boolean>(() => {}),
        hasPendingProviderInput: () => pending,
        materializeNextPendingMessageSafely: async () => {
          if (!pending) return { type: 'no_pending' as const };
          pending = false;
          queue.pushImmediate('pending human input', { id: 'mode' });
          return { type: 'materialized' as const, localId: 'human', seq: 1, content: null };
        },
      },
    });
    const finalize = consumer.finalizeContextOnlyInput({
      batch, abortSignal: new AbortController().signal, recheck: () => barrier.promise,
      commit: async () => { events.push('wake'); return true; },
    });
    pending = true;
    barrier.resolve(true);
    await expect(finalize).resolves.toBe('deferred');
    expect(events).toEqual([]);
    await expect(consumer.waitForNextInput({ abortSignal: new AbortController().signal }))
      .resolves.toMatchObject({ message: 'pending human input' });
    await expect(consumer.waitForNextInput({ abortSignal: new AbortController().signal })).resolves.toEqual(batch);
  });

  it('admits host context-only input only after queued and Pending sources are empty', async () => {
    const contextBatch = { message: 'follow context', mode: { id: 'mode' }, isolate: true, hash: 'wake-1' };
    const takeContextOnlyInput = vi.fn(async () => contextBatch);
    const messageQueue = new MessageQueue2<{ id: string }, string>(() => 'hash');
    messageQueue.pushImmediate('direct human input', { id: 'mode' });
    const consumer = createSessionProviderInputConsumer({
      messageQueue,
      session: {
        materializeNextPendingMessageSafely: vi.fn(async () => ({ type: 'no_pending' as const })),
        waitForMetadataUpdate: () => new Promise<boolean>(() => {}),
      },
      takeContextOnlyInput,
    });
    await expect(consumer.waitForNextInput({ abortSignal: new AbortController().signal }))
      .resolves.toMatchObject({ message: 'direct human input' });
    expect(takeContextOnlyInput).not.toHaveBeenCalled();
    await expect(consumer.waitForNextInput({ abortSignal: new AbortController().signal }))
      .resolves.toEqual(contextBatch);
    expect(takeContextOnlyInput).toHaveBeenCalledTimes(1);
  });

  it.each(['queued', 'Pending'] as const)(
    'delivers arrived %s input while optional context is preparing and retains the single take', async (source) => {
      const started = createDeferred<void>();
      const prepared = createDeferred<void>();
      const contextBatch = { message: 'retained host context', mode: { id: 'mode' }, isolate: true, hash: 'wake-2' };
      const queue = new MessageQueue2<{ id: string }, string>(() => 'hash');
      const metadataWaiters = new Set<() => void>();
      let pending = false;
      const takeContextOnlyInput = vi.fn(async () => {
        started.resolve();
        await prepared.promise;
        return contextBatch;
      });
      const controller = new AbortController();
      const consumer = createSessionProviderInputConsumer({
        messageQueue: queue,
        session: {
          hasPendingProviderInput: () => pending,
          waitForMetadataUpdate: signal => new Promise<boolean>(resolve => {
            const finish = (changed: boolean) => {
              metadataWaiters.delete(wake);
              signal?.removeEventListener('abort', abort);
              resolve(changed);
            };
            const wake = () => finish(true);
            const abort = () => finish(false);
            metadataWaiters.add(wake);
            signal?.addEventListener('abort', abort, { once: true });
            if (signal?.aborted) abort();
          }),
          materializeNextPendingMessageSafely: async () => {
            if (!pending) return { type: 'no_pending' as const };
            pending = false;
            queue.pushImmediate('human input', { id: 'mode' });
            return { type: 'materialized' as const, localId: 'human', seq: 1, content: null };
          },
        },
        takeContextOnlyInput,
        // The source stays ready while its taken context is still preparing.
        waitForContextOnlyInputChange: async () => true,
      });
      let delivered: unknown;
      const input = consumer.waitForNextInput({ abortSignal: controller.signal }).then(batch => { delivered = batch; return batch; });
      try {
        await started.promise;
        if (source === 'queued') queue.pushImmediate('human input', { id: 'mode' });
        else {
          pending = true;
          for (const wake of [...metadataWaiters]) wake();
        }
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(delivered).toMatchObject({ message: 'human input' });
        expect(metadataWaiters.size).toBe(0);
        consumer.releaseInputBatch();
        const next = consumer.waitForNextInput({ abortSignal: controller.signal });
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(takeContextOnlyInput).toHaveBeenCalledTimes(1);
        prepared.resolve();
        await expect(next).resolves.toEqual(contextBatch);
      } finally {
        prepared.resolve();
        controller.abort();
        await input;
      }
    },
  );

  it('cancels a context-preparation wait without losing its late batch across admission changes', async () => {
    const started = createDeferred<void>();
    const prepared = createDeferred<void>();
    const batch = { message: 'retained after cancellation', mode: { id: 'mode' }, isolate: true, hash: 'wake-cancel' };
    const queue = new MessageQueue2<{ id: string }, string>(() => 'hash');
    const takeContextOnlyInput = vi.fn(async () => {
      started.resolve();
      await prepared.promise;
      return batch;
    });
    const consumer = createSessionProviderInputConsumer({
      messageQueue: queue,
      session: {
        waitForMetadataUpdate: () => new Promise<boolean>(() => {}),
        readPendingQueueStateForLiveWork: async () => ({ known: true, pendingCount: 0, pendingBlockedCount: 0, pendingVersion: 0 }),
      },
      takeContextOnlyInput,
    });
    const cancelled = new AbortController();
    const resumed = new AbortController();
    const first = consumer.waitForNextInput({ abortSignal: cancelled.signal });
    let next: ReturnType<typeof consumer.waitForNextInput> | undefined;
    try {
      await started.promise;
      cancelled.abort();
      let cancelledResult: unknown = 'still waiting';
      void first.then(result => { cancelledResult = result; });
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(cancelledResult).toBeNull();
      await expect(consumer.readLiveWork()).resolves.toMatchObject({ input: 'active' });
      await consumer.enforceProviderInputAdmission({
        kind: 'action_required', reason: 'group_unavailable', serviceId: 'service', groupId: 'group',
      });
      queue.pushImmediate('human after cancellation', { id: 'mode' });
      let delivered: unknown;
      next = consumer.waitForNextInput({ abortSignal: resumed.signal }).then(result => { delivered = result; return result; });
      prepared.resolve();
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(delivered).toBeUndefined();
      await consumer.clearProviderInputAdmission({ serviceId: 'service', groupId: 'group' });
      await expect(next).resolves.toMatchObject({ message: 'human after cancellation' });
      consumer.releaseInputBatch();
      await expect(consumer.waitForNextInput({ abortSignal: resumed.signal })).resolves.toEqual(batch);
      expect(takeContextOnlyInput).toHaveBeenCalledTimes(1);
      consumer.releaseInputBatch();
      await expect(consumer.readLiveWork()).resolves.toMatchObject({ input: 'settled' });
    } finally {
      prepared.resolve();
      cancelled.abort();
      resumed.abort();
      await first;
      await next;
    }
  });

  it('resumes deferred context-only custody when a generation hold clears in an idle session', async () => {
    const batch = { message: 'retained workflow report', mode: { id: 'mode' }, isolate: true, hash: 'report-1' };
    const takeContextOnlyInput = vi.fn<() => Promise<typeof batch | null>>(async () => null)
      .mockResolvedValueOnce(batch);
    const consumer = createSessionProviderInputConsumer({
      messageQueue: new MessageQueue2<{ id: string }, string>(() => 'hash'),
      session: { waitForMetadataUpdate: () => new Promise<boolean>(() => {}) },
      takeContextOnlyInput,
    });
    const abortController = new AbortController();
    const abortSignal = abortController.signal;
    let resumed: ReturnType<typeof consumer.waitForNextInput> | undefined;
    try {
      await expect(consumer.waitForNextInput({ abortSignal })).resolves.toEqual(batch);
      consumer.deferContextOnlyInput(batch);
      consumer.releaseInputBatch();

      const scope = { serviceId: 'service', groupId: 'group', epochId: 'generation-1' };
      await consumer.enforceProviderInputAdmission({ ...scope, kind: 'action_required', reason: 'generation_pending' });
      const waitingForAdmission = createDeferred<void>();
      const parkedAfterAdmission = createDeferred<'parked'>();
      resumed = consumer.waitForNextInput({
        abortSignal,
        beforeWaitingForInput: async () => {
          if (consumer.readProviderInputAdmission().kind === 'admitted') {
            parkedAfterAdmission.resolve('parked');
          } else {
            waitingForAdmission.resolve();
          }
        },
      });
      await waitingForAdmission.promise;
      await expect(consumer.clearProviderInputAdmission(scope)).resolves.toEqual({ status: 'cleared' });

      await expect(Promise.race([resumed, parkedAfterAdmission.promise])).resolves.toEqual(batch);
      expect(takeContextOnlyInput).toHaveBeenCalledTimes(1);
    } finally {
      abortController.abort();
      await resumed;
    }
  });

  it('preserves a late context preparation failure for the next wait after user input', async () => {
    const started = createDeferred<void>();
    const prepared = createDeferred<void>();
    const failure = new Error('context source unavailable');
    const queue = new MessageQueue2<{ id: string }, string>(() => 'hash');
    const takeContextOnlyInput = vi.fn(async () => {
      started.resolve();
      await prepared.promise;
      throw failure;
    });
    const consumer = createSessionProviderInputConsumer({
      messageQueue: queue,
      session: { waitForMetadataUpdate: () => new Promise<boolean>(() => {}) },
      takeContextOnlyInput,
    });
    const controller = new AbortController();
    const input = consumer.waitForNextInput({ abortSignal: controller.signal });
    try {
      await started.promise;
      queue.pushImmediate('human before context failure', { id: 'mode' });
      await expect(input).resolves.toMatchObject({ message: 'human before context failure' });
      prepared.resolve();
      await expect(consumer.waitForNextInput({ abortSignal: controller.signal })).rejects.toBe(failure);
      expect(takeContextOnlyInput).toHaveBeenCalledTimes(1);
    } finally {
      prepared.resolve();
      controller.abort();
      await input;
    }
  });

  it('arms the Pending wake before an active-turn pass and drains once for the wake without polling', async () => {
    const metadataWakes: Array<(updated: boolean) => void> = [];
    const materializeNextPendingMessageSafely = vi
      .fn()
      .mockResolvedValueOnce({ type: 'no_pending' as const })
      .mockResolvedValueOnce({
        type: 'materialized' as const,
        localId: 'active-turn-steer',
        seq: 12,
        content: null,
      });
    const consumer = createSessionProviderInputConsumer({
      messageQueue: new MessageQueue2<{ id: string }>(() => 'hash'),
      session: {
        materializeNextPendingMessageSafely,
        waitForMetadataUpdate: async (signal) => await new Promise<boolean>((resolve) => {
          const finish = (updated: boolean) => {
            signal?.removeEventListener('abort', onAbort);
            resolve(updated);
          };
          const onAbort = () => finish(false);
          metadataWakes.push(finish);
          signal?.addEventListener('abort', onAbort, { once: true });
        }),
      },
    });
    const abortController = new AbortController();
    const pump = (consumer as typeof consumer & {
      pumpPendingWhileActive: (opts: { abortSignal: AbortSignal; reason: string }) => Promise<void>;
    }).pumpPendingWhileActive({
      abortSignal: abortController.signal,
      reason: 'active-turn-test',
    });

    await vi.waitFor(() => expect(materializeNextPendingMessageSafely).toHaveBeenCalledTimes(1));
    expect(metadataWakes).toHaveLength(1);

    metadataWakes.shift()?.(true);
    await vi.waitFor(() => expect(materializeNextPendingMessageSafely).toHaveBeenCalledTimes(2));
    expect(metadataWakes).toHaveLength(1);

    abortController.abort();
    await expect(pump).resolves.toBeUndefined();
    expect(materializeNextPendingMessageSafely).toHaveBeenCalledTimes(2);
  });

  it('uses one bounded reconnect wake to run exactly one new unconditional active-turn pass', async () => {
    const metadataWakes: Array<(updated: boolean) => void> = [];
    const materializeNextPendingMessageSafely = vi.fn(async () => ({ type: 'no_pending' as const }));
    const waitForMetadataUpdate = vi.fn(async (signal?: AbortSignal) => await new Promise<boolean>((resolve) => {
      const finish = (updated: boolean) => {
        signal?.removeEventListener('abort', onAbort);
        resolve(updated);
      };
      const onAbort = () => finish(false);
      metadataWakes.push(finish);
      signal?.addEventListener('abort', onAbort, { once: true });
    }));
    const consumer = createSessionProviderInputConsumer({
      messageQueue: new MessageQueue2<{ id: string }>(() => 'hash'),
      session: { materializeNextPendingMessageSafely, waitForMetadataUpdate },
    });
    const abortController = new AbortController();
    const pump = consumer.pumpPendingWhileActive({
      abortSignal: abortController.signal,
      reason: 'active-turn-reconnect-test',
    });

    await vi.waitFor(() => expect(materializeNextPendingMessageSafely).toHaveBeenCalledTimes(1));
    metadataWakes.shift()?.(false);
    await vi.waitFor(() => expect(waitForMetadataUpdate).toHaveBeenCalledTimes(2));
    expect(materializeNextPendingMessageSafely).toHaveBeenCalledTimes(1);

    metadataWakes.shift()?.(true);
    await vi.waitFor(() => expect(materializeNextPendingMessageSafely).toHaveBeenCalledTimes(2));
    expect(waitForMetadataUpdate).toHaveBeenCalledTimes(3);

    abortController.abort();
    await expect(pump).resolves.toBeUndefined();
    expect(materializeNextPendingMessageSafely).toHaveBeenCalledTimes(2);
  });

  it('reruns an ordinary whole pass when admission closes and reopens after the final pass check', async () => {
    const queue = new MessageQueue2<{ id: string }>(() => 'hash');
    let pendingAvailable = false;
    const materializeNextPendingMessageSafely = vi.fn(async () => {
      if (!pendingAvailable) return { type: 'no_pending' as const };
      queue.pushImmediate('pending after admission change', { id: 'mode' });
      return {
        type: 'materialized' as const,
        localId: 'pending-after-admission-change',
        seq: 13,
        content: null,
      };
    });
    const consumer = createSessionProviderInputConsumer({
      messageQueue: queue,
      session: {
        materializeNextPendingMessageSafely,
        waitForMetadataUpdate: () => new Promise<boolean>(() => {}),
      },
    });
    const abortController = new AbortController();
    const waiting = consumer.waitForNextInput({ abortSignal: abortController.signal });

    try {
      await vi.waitFor(() => expect(materializeNextPendingMessageSafely).toHaveBeenCalledTimes(1));
      await new Promise<void>((resolve) => setImmediate(resolve));
      pendingAvailable = true;

      await consumer.enforceProviderInputAdmission(generationEpoch('ordinary-missed-wake'));
      await consumer.clearProviderInputAdmission({
        serviceId: 'openai-codex',
        groupId: 'primary',
        epochId: 'ordinary-missed-wake',
      });

      await vi.waitFor(
        () => expect(materializeNextPendingMessageSafely).toHaveBeenCalledTimes(2),
        { timeout: 250 },
      );
      await expect(waiting).resolves.toMatchObject({ message: 'pending after admission change' });
    } finally {
      abortController.abort();
      await waiting;
    }
  });

  it('reruns an active-turn whole pass when admission closes and reopens after the final pass check', async () => {
    let pendingAvailable = false;
    const materializeNextPendingMessageSafely = vi.fn(async () => {
      if (!pendingAvailable) return { type: 'no_pending' as const };
      pendingAvailable = false;
      return {
        type: 'materialized' as const,
        localId: 'active-turn-pending-after-admission-change',
        seq: 14,
        content: null,
      };
    });
    const consumer = createSessionProviderInputConsumer({
      messageQueue: new MessageQueue2<{ id: string }>(() => 'hash'),
      session: {
        materializeNextPendingMessageSafely,
        waitForMetadataUpdate: async (signal) => await new Promise<boolean>((resolve) => {
          if (signal?.aborted) {
            resolve(false);
            return;
          }
          signal?.addEventListener('abort', () => resolve(false), { once: true });
        }),
      },
    });
    const abortController = new AbortController();
    const pump = consumer.pumpPendingWhileActive({
      abortSignal: abortController.signal,
      reason: 'active-turn-admission-missed-wake',
    });

    try {
      await vi.waitFor(() => expect(materializeNextPendingMessageSafely).toHaveBeenCalledTimes(1));
      await new Promise<void>((resolve) => setImmediate(resolve));
      pendingAvailable = true;

      await consumer.enforceProviderInputAdmission(generationEpoch('active-turn-missed-wake'));
      await consumer.clearProviderInputAdmission({
        serviceId: 'openai-codex',
        groupId: 'primary',
        epochId: 'active-turn-missed-wake',
      });

      await vi.waitFor(
        () => expect(materializeNextPendingMessageSafely).toHaveBeenCalledTimes(2),
        { timeout: 250 },
      );
    } finally {
      abortController.abort();
      await pump;
    }
  });

  type TestMode = { id: string };

  const generationEpoch = (epochId: string) => ({
    kind: 'action_required' as const,
    reason: 'generation_pending' as const,
    serviceId: 'openai-codex',
    groupId: 'primary',
    epochId,
  });

  function createDrainConsumer(
    session: Parameters<typeof createSessionProviderInputConsumer<TestMode, string>>[0]['session'],
  ) {
    return createSessionProviderInputConsumer({
      messageQueue: new MessageQueue2<TestMode>(() => 'hash'),
      session,
    });
  }

  it('starts a late connected-group target closed until its exact epoch is adopted', async () => {
    const consumer = createSessionProviderInputConsumer({
      messageQueue: new MessageQueue2<TestMode>(() => 'hash'),
      session: {
        waitForMetadataUpdate: () => new Promise<boolean>(() => {}),
        materializeNextPendingMessageSafely: vi.fn(async () => ({ type: 'no_pending' as const })),
      },
    });
    const controller = new AbortController();
    await consumer.enforceProviderInputAdmission(generationEpoch('target:1'));
    const waiting = consumer.waitUntilProviderInputAdmitted({ abortSignal: controller.signal });
    expect(consumer.readProviderInputAdmission()).toMatchObject({ epochId: 'target:1' });
    await consumer.clearProviderInputAdmission({
      serviceId: 'openai-codex', groupId: 'primary', epochId: 'target:1',
    });
    await expect(waiting).resolves.toBe(true);
  });

  it('keeps a replacement revision closed against the prior revision proof', async () => {
    const consumer = createSessionProviderInputConsumer({
      messageQueue: new MessageQueue2<TestMode>(() => 'hash'),
      session: {
        waitForMetadataUpdate: () => new Promise<boolean>(() => {}),
        materializeNextPendingMessageSafely: vi.fn(async () => ({ type: 'no_pending' as const })),
      },
    });
    await consumer.enforceProviderInputAdmission(generationEpoch('target:1'));
    await consumer.clearProviderInputAdmission({ serviceId: 'openai-codex', groupId: 'primary', epochId: 'target:1' });
    await consumer.enforceProviderInputAdmission(generationEpoch('target:2'));

    await expect(consumer.clearProviderInputAdmission({
      serviceId: 'openai-codex', groupId: 'primary', epochId: 'target:1',
    })).resolves.toEqual({ status: 'not_matched' });
    expect(consumer.readProviderInputAdmission()).toMatchObject({ epochId: 'target:2' });
  });

  it('does not let an old in-flight completion open its replacement', async () => {
    const consumer = createSessionProviderInputConsumer({
      messageQueue: new MessageQueue2<TestMode>(() => 'hash'),
      session: {
        waitForMetadataUpdate: () => new Promise<boolean>(() => {}),
        materializeNextPendingMessageSafely: vi.fn(async () => ({ type: 'no_pending' as const })),
      },
    });
    await consumer.enforceProviderInputAdmission(generationEpoch('old'));
    const oldCompletion = Promise.resolve().then(async () => await consumer.clearProviderInputAdmission({
      serviceId: 'openai-codex', groupId: 'primary', epochId: 'old',
    }));
    await consumer.enforceProviderInputAdmission(generationEpoch('replacement'));

    await expect(oldCompletion).resolves.toEqual({ status: 'not_matched' });
    expect(consumer.readProviderInputAdmission()).toMatchObject({ epochId: 'replacement' });
  });

  it('aborts a released target waiter without opening the retained epoch', async () => {
    const consumer = createSessionProviderInputConsumer({
      messageQueue: new MessageQueue2<TestMode>(() => 'hash'),
      session: {
        waitForMetadataUpdate: () => new Promise<boolean>(() => {}),
        materializeNextPendingMessageSafely: vi.fn(async () => ({ type: 'no_pending' as const })),
      },
    });
    await consumer.enforceProviderInputAdmission(generationEpoch('released'));
    const controller = new AbortController();
    const waiting = consumer.waitUntilProviderInputAdmitted({ abortSignal: controller.signal });
    controller.abort();

    await expect(waiting).resolves.toBe(false);
    expect(consumer.readProviderInputAdmission()).toMatchObject({ epochId: 'released' });
  });

  it('stays closed when provider apply succeeds but durable adoption clear fails', async () => {
    const consumer = createSessionProviderInputConsumer({
      messageQueue: new MessageQueue2<TestMode>(() => 'hash'),
      session: {
        waitForMetadataUpdate: () => new Promise<boolean>(() => {}),
        materializeNextPendingMessageSafely: vi.fn(async () => ({ type: 'no_pending' as const })),
      },
    });
    await consumer.enforceProviderInputAdmission(generationEpoch('target:7'));
    const durableClear = vi.fn(async () => { throw new Error('disk unavailable'); });

    await expect(durableClear()).rejects.toThrow('disk unavailable');
    expect(consumer.readProviderInputAdmission()).toMatchObject({ epochId: 'target:7' });
  });

  it('does not reconstruct a pre-boot generation admission after daemon replacement', () => {
    const session = {
      waitForMetadataUpdate: () => new Promise<boolean>(() => {}),
      materializeNextPendingMessageSafely: vi.fn(async () => ({ type: 'no_pending' as const })),
    };
    const previous = createSessionProviderInputConsumer({
      messageQueue: new MessageQueue2<TestMode>(() => 'hash'),
      session,
    });
    expect(previous.readProviderInputAdmission()).toEqual({ kind: 'admitted' });

    const replacement = createSessionProviderInputConsumer({
      messageQueue: new MessageQueue2<TestMode>(() => 'hash'),
      session,
    });
    expect(replacement.readProviderInputAdmission()).toEqual({ kind: 'admitted' });
  });

  it('returns queued provider input exactly once only after exact-current adoption', async () => {
    const queue = new MessageQueue2<TestMode>(() => 'hash');
    queue.pushImmediate('hello', { id: 'mode' });
    const consumer = createSessionProviderInputConsumer({
      messageQueue: queue,
      session: {
        waitForMetadataUpdate: () => new Promise<boolean>(() => {}),
        materializeNextPendingMessageSafely: vi.fn(async () => ({ type: 'no_pending' as const })),
      },
    });
    await consumer.enforceProviderInputAdmission(generationEpoch('target:9'));
    const controller = new AbortController();
    const waiting = consumer.waitForNextInput({ abortSignal: controller.signal });
    const settled = vi.fn();
    void waiting.then(settled, settled);
    await Promise.resolve();
    expect(settled).not.toHaveBeenCalled();

    await consumer.clearProviderInputAdmission({ serviceId: 'openai-codex', groupId: 'primary', epochId: 'old' });
    await Promise.resolve();
    expect(settled).not.toHaveBeenCalled();
    await consumer.clearProviderInputAdmission({ serviceId: 'openai-codex', groupId: 'primary', epochId: 'target:9' });

    await expect(waiting).resolves.toMatchObject({ message: 'hello' });
    expect(queue.size()).toBe(0);
  });

  it('lets an ordinary provider dispatch that owns custody reach acceptance before enforcement returns', async () => {
    const consumer = createSessionProviderInputConsumer({
      messageQueue: new MessageQueue2<TestMode>(() => 'hash'),
      session: {
        waitForMetadataUpdate: () => new Promise<boolean>(() => {}),
        materializeNextPendingMessageSafely: vi.fn(async () => ({ type: 'no_pending' as const })),
      },
    });
    let releasePreparation: () => void = () => {};
    const preparationPaused = new Promise<void>((resolve) => {
      releasePreparation = resolve;
    });
    const providerAccepted = vi.fn();
    const abortController = new AbortController();

    const dispatch = consumer.runProviderInputDispatch({
      abortSignal: abortController.signal,
      dispatch: async () => {
        await preparationPaused;
        providerAccepted();
        return 'accepted' as const;
      },
    });
    await Promise.resolve();

    const enforcement = consumer.enforceProviderInputAdmission(generationEpoch('target:dispatch'));
    const enforcementSettled = vi.fn();
    void enforcement.then(enforcementSettled, enforcementSettled);
    await Promise.resolve();

    expect(providerAccepted).not.toHaveBeenCalled();
    expect(enforcementSettled).not.toHaveBeenCalled();

    releasePreparation();
    await expect(dispatch).resolves.toEqual({ status: 'dispatched', value: 'accepted' });
    await expect(enforcement).resolves.toMatchObject({ status: 'enforced' });
    expect(providerAccepted).toHaveBeenCalledTimes(1);
  });

  it('atomically transfers an exact transition admission into provider dispatch custody', async () => {
    const consumer = createSessionProviderInputConsumer({
      messageQueue: new MessageQueue2<TestMode>(() => 'hash'),
      session: {
        waitForMetadataUpdate: () => new Promise<boolean>(() => {}),
        materializeNextPendingMessageSafely: vi.fn(async () => ({ type: 'no_pending' as const })),
      },
    });
    await consumer.enforceProviderInputAdmission(
      generationEpoch('model-transition:prompt'),
    );

    const ordinaryDispatch = vi.fn(async () => {});
    const ordinary = consumer.runProviderInputDispatch({
      abortSignal: new AbortController().signal,
      dispatch: ordinaryDispatch,
    });
    const providerAccepted = createDeferred<void>();
    const selectedDispatch = vi.fn(async () => {
      await providerAccepted.promise;
    });
    const selected = consumer.runProviderInputDispatchFromAdmission({
      admission: generationEpoch('model-transition:prompt'),
      abortSignal: new AbortController().signal,
      dispatch: selectedDispatch,
    });
    await vi.waitFor(() =>
      expect(selectedDispatch).toHaveBeenCalledTimes(1));
    expect(ordinaryDispatch).not.toHaveBeenCalled();

    const successorFence = consumer.enforceProviderInputAdmission(
      generationEpoch('model-transition:successor'),
    );
    let successorFenceSettled = false;
    void successorFence.then(() => {
      successorFenceSettled = true;
    });
    await Promise.resolve();
    expect(successorFenceSettled).toBe(false);

    providerAccepted.resolve();
    await expect(selected).resolves.toMatchObject({ status: 'dispatched' });
    await expect(successorFence).resolves.toMatchObject({ status: 'enforced' });
    expect(ordinaryDispatch).not.toHaveBeenCalled();

    await consumer.clearProviderInputAdmission({
      serviceId: 'openai-codex',
      groupId: 'primary',
      epochId: 'model-transition:successor',
    });
    await expect(ordinary).resolves.toMatchObject({ status: 'dispatched' });
    expect(ordinaryDispatch).toHaveBeenCalledTimes(1);
  });

  it.each(['ordinary', 'transferred'] as const)('keeps %s dispatch custody across a replacement without waiting for itself', async (kind) => {
    const consumer = createSessionProviderInputConsumer({
      messageQueue: new MessageQueue2<TestMode>(() => 'hash'),
      session: { waitForMetadataUpdate: () => new Promise<boolean>(() => {}) },
    });
    const transition = generationEpoch('transition');
    const replacement = generationEpoch('replacement');
    if (kind === 'transferred') await consumer.enforceProviderInputAdmission(transition);
    const dispatch = async () => {
      await consumer.enforceProviderInputAdmission(replacement);
      expect(consumer.readProviderInputAdmission()).toEqual(replacement);
      await consumer.clearProviderInputAdmission({
        serviceId: replacement.serviceId, groupId: replacement.groupId, epochId: replacement.epochId,
      });
      return 'reply delivered';
    };
    const options = { abortSignal: new AbortController().signal, dispatch };
    const result = kind === 'transferred'
      ? consumer.runProviderInputDispatchFromAdmission({ ...options, admission: transition })
      : consumer.runProviderInputDispatch(options);
    await expect(result).resolves.toEqual({ status: 'dispatched', value: 'reply delivered' });
    expect(consumer.readProviderInputAdmission()).toEqual({ kind: 'admitted' });
  });

  it('waits for another dispatch while replacing under its own dispatch custody', async () => {
    const consumer = createSessionProviderInputConsumer({
      messageQueue: new MessageQueue2<TestMode>(() => 'hash'),
      session: { waitForMetadataUpdate: () => new Promise<boolean>(() => {}) },
    });
    const otherRelease = createDeferred<void>();
    const replacementEntered = createDeferred<void>();
    const events: string[] = [];
    const other = consumer.runProviderInputDispatch({
      abortSignal: new AbortController().signal,
      dispatch: async () => { await otherRelease.promise; events.push('other accepted'); },
    });
    const replacing = consumer.runProviderInputDispatch({
      abortSignal: new AbortController().signal,
      dispatch: async () => {
        const enforced = consumer.enforceProviderInputAdmission(generationEpoch('replacement'));
        replacementEntered.resolve();
        await enforced;
        events.push('replacement admitted');
      },
    });
    await replacementEntered.promise;
    expect(events).toEqual([]);
    otherRelease.resolve();
    await Promise.all([other, replacing]);
    expect(events).toEqual(['other accepted', 'replacement admitted']);
  });

  it('does not lend retired dispatch custody to a later asynchronous replacement', async () => {
    const consumer = createSessionProviderInputConsumer({
      messageQueue: new MessageQueue2<TestMode>(() => 'hash'),
      session: { waitForMetadataUpdate: () => new Promise<boolean>(() => {}) },
    });
    const beginReplacement = createDeferred<void>();
    const replacementEntered = createDeferred<void>();
    const otherRelease = createDeferred<void>();
    let replacement: Promise<unknown> | undefined;
    let enforced = false;
    await consumer.runProviderInputDispatch({
      abortSignal: new AbortController().signal,
      dispatch: async () => {
        replacement = (async () => {
          await beginReplacement.promise;
          const closing = consumer.enforceProviderInputAdmission(generationEpoch('later-replacement'));
          replacementEntered.resolve();
          await closing;
          enforced = true;
        })();
      },
    });
    const other = consumer.runProviderInputDispatch({
      abortSignal: new AbortController().signal,
      dispatch: async () => await otherRelease.promise,
    });
    beginReplacement.resolve();
    await replacementEntered.promise;
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(enforced).toBe(false);
    otherRelease.resolve();
    await Promise.all([replacement, other]);
    expect(enforced).toBe(true);
  });

  it('releases the exact transition admission when atomic transfer is cancelled or provider dispatch throws', async () => {
    const consumer = createSessionProviderInputConsumer({
      messageQueue: new MessageQueue2<TestMode>(() => 'hash'),
      session: {
        waitForMetadataUpdate: () => new Promise<boolean>(() => {}),
        materializeNextPendingMessageSafely: vi.fn(async () => ({ type: 'no_pending' as const })),
      },
    });
    const cancelledDispatch = vi.fn(async () => {});
    const cancelledController = new AbortController();
    await consumer.enforceProviderInputAdmission(
      generationEpoch('model-transition:cancelled'),
    );
    cancelledController.abort();

    await expect(
      consumer.runProviderInputDispatchFromAdmission({
        admission: generationEpoch('model-transition:cancelled'),
        abortSignal: cancelledController.signal,
        dispatch: cancelledDispatch,
      }),
    ).resolves.toEqual({ status: 'cancelled' });
    expect(cancelledDispatch).not.toHaveBeenCalled();
    expect(consumer.readProviderInputAdmission()).toEqual({
      kind: 'admitted',
    });

    await consumer.enforceProviderInputAdmission(
      generationEpoch('model-transition:error'),
    );
    await expect(
      consumer.runProviderInputDispatchFromAdmission({
        admission: generationEpoch('model-transition:error'),
        abortSignal: new AbortController().signal,
        dispatch: async () => {
          throw new Error('provider rejected before acceptance');
        },
      }),
    ).rejects.toThrow('provider rejected before acceptance');
    expect(consumer.readProviderInputAdmission()).toEqual({
      kind: 'admitted',
    });
  });

  it('holds ACP and Claude steer preparation behind exact-current clear and settles cancellation once', async () => {
    const consumer = createSessionProviderInputConsumer({
      messageQueue: new MessageQueue2<TestMode>(() => 'hash'),
      session: {
        waitForMetadataUpdate: () => new Promise<boolean>(() => {}),
        materializeNextPendingMessageSafely: vi.fn(async () => ({ type: 'no_pending' as const })),
      },
    });
    const providerCalls: string[] = [];
    const acpAbortController = new AbortController();
    const claudeAbortController = new AbortController();
    const cancelledAbortController = new AbortController();

    await consumer.enforceProviderInputAdmission(generationEpoch('target:steer'));
    const acpDispatch = consumer.runProviderInputDispatch({
      abortSignal: acpAbortController.signal,
      dispatch: async () => {
        providerCalls.push('acp');
        return 'acp' as const;
      },
    });
    const claudeDispatch = consumer.runProviderInputDispatch({
      abortSignal: claudeAbortController.signal,
      dispatch: async () => {
        providerCalls.push('claude');
        return 'claude' as const;
      },
    });
    const cancelledDispatch = consumer.runProviderInputDispatch({
      abortSignal: cancelledAbortController.signal,
      dispatch: async () => {
        providerCalls.push('cancelled');
      },
    });
    cancelledAbortController.abort();

    await expect(cancelledDispatch).resolves.toEqual({ status: 'cancelled' });
    await consumer.clearProviderInputAdmission({
      serviceId: 'openai-codex', groupId: 'primary', epochId: 'stale',
    });
    await Promise.resolve();
    expect(providerCalls).toEqual([]);

    await consumer.clearProviderInputAdmission({
      serviceId: 'openai-codex', groupId: 'primary', epochId: 'target:steer',
    });
    await expect(acpDispatch).resolves.toEqual({ status: 'dispatched', value: 'acp' });
    await expect(claudeDispatch).resolves.toEqual({ status: 'dispatched', value: 'claude' });
    expect(providerCalls).toEqual(['acp', 'claude']);
  });

  it('serializes overlapping waits without duplicating queued messages', async () => {
    const messageQueue = new MessageQueue2<TestMode>(() => 'hash');
    const firstAbortController = new AbortController();
    const secondAbortController = new AbortController();
    const materializeNextPendingMessageSafely = vi.fn(async () => ({ type: 'no_pending' as const }));

    const consumer = createSessionProviderInputConsumer({
      messageQueue,
      session: {
        waitForMetadataUpdate: () => new Promise<boolean>(() => {}),
        materializeNextPendingMessageSafely,
        popPendingMessage: vi.fn(async () => false),
        shouldAttemptPendingMaterialization: () => false,
      },
      reconcileWhenEmpty: 'skip',
    });

    const firstWait = consumer.waitForNextInput({ abortSignal: firstAbortController.signal });
    await Promise.resolve();
    await Promise.resolve();

    const secondWait = consumer.waitForNextInput({ abortSignal: secondAbortController.signal });
    const earlySecondOutcome = await Promise.race([
      secondWait.then(
        () => 'resolved',
        (error: unknown) => error instanceof Error ? error.message : String(error),
      ),
      new Promise<string>((resolve) => setTimeout(() => resolve('pending'), 10)),
    ]);

    try {
      expect(earlySecondOutcome).toBe('pending');

      messageQueue.pushImmediate('first', { id: 'mode' });
      await expect(firstWait).resolves.toMatchObject({ message: 'first' });

      messageQueue.pushImmediate('second', { id: 'mode' });
      await expect(secondWait).resolves.toMatchObject({ message: 'second' });
    } finally {
      firstAbortController.abort();
      secondAbortController.abort();
    }
  });

  it('lets a queued overlapping wait observe its own abort before the active wait completes', async () => {
    const messageQueue = new MessageQueue2<TestMode>(() => 'hash');
    const firstAbortController = new AbortController();
    const secondAbortController = new AbortController();

    const consumer = createSessionProviderInputConsumer({
      messageQueue,
      session: {
        waitForMetadataUpdate: () => new Promise<boolean>(() => {}),
        materializeNextPendingMessageSafely: vi.fn(async () => ({ type: 'no_pending' as const })),
        popPendingMessage: vi.fn(async () => false),
        shouldAttemptPendingMaterialization: () => false,
      },
      reconcileWhenEmpty: 'skip',
    });

    const firstWait = consumer.waitForNextInput({ abortSignal: firstAbortController.signal });
    await Promise.resolve();
    await Promise.resolve();

    const secondWait = consumer.waitForNextInput({ abortSignal: secondAbortController.signal });
    secondAbortController.abort();

    try {
      await expect(secondWait).resolves.toBeNull();
    } finally {
      firstAbortController.abort();
      await expect(firstWait).resolves.toBeNull();
    }
  });

  it('drains one pending message per wake by default', async () => {
    const materializeNextPendingMessageSafely = vi.fn(async () => ({
      type: 'materialized' as const,
      localId: 'local-1',
      seq: 1,
      content: null,
    }));

    const consumer = createDrainConsumer({
      waitForMetadataUpdate: async () => false,
      materializeNextPendingMessageSafely,
      popPendingMessage: vi.fn(async () => false),
    });

    await expect(consumer.drainPending({ reason: 'test-default-one' })).resolves.toEqual({
      materialized: 1,
      stoppedReason: 'materialized',
    });
    expect(materializeNextPendingMessageSafely).toHaveBeenCalledTimes(1);
  });

  function createBoundPendingPromptConsumer(
    queued = [
      { localId: 'pending-x', seq: 11, text: 'prompt X' },
      { localId: 'pending-y', seq: 12, text: 'prompt Y' },
    ],
    collectMinutes: number | null = null,
  ) {
    const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(
      (mode) => JSON.stringify(mode),
      {
        batcher: (messages) => {
          const [message] = messages;
          if (messages.length !== 1 || !message) {
            throw new Error('Pending prompts must retain one provider invocation per batch');
          }
          return message;
        },
      },
    );
    let metadata = createTestMetadata();
    let userMessageHandler: ((message: UserMessage) => boolean | void) | null = null;
    const pending = [...queued];
    const claims: typeof queued = [];
    const materializeNextPendingMessageSafely = vi.fn(async () => {
      const next = pending.shift();
      if (!next) return { type: 'no_pending' as const };
      claims.push(next);
      const message = {
        role: 'user' as const,
        content: { type: 'text' as const, text: next.text },
        localId: next.localId,
        meta: { permissionMode: 'default' },
        inputAdmissionReceipt: {
          v: 1 as const,
          issuer: 'authenticatedAccount' as const,
          actorAccountId: 'owner',
          sessionRelationship: 'owner' as const,
        },
        pendingProviderAction: 'send' as const,
      } as UserMessage & { pendingProviderAction: 'send' };
      if (!userMessageHandler) throw new Error('permission-mode queue binding was not registered');
      userMessageHandler(message);
      return {
        type: 'materialized' as const,
        localId: next.localId,
        seq: next.seq,
        content: null,
      };
    });
    const session = {
      sessionId: 'receiver',
      onUserMessage: (handler: (message: UserMessage) => boolean | void) => {
        userMessageHandler = handler;
      },
      updateMetadata: async (updater: (current: Metadata) => Metadata) => {
        metadata = updater(metadata);
      },
      getMetadataSnapshot: () => metadata,
      getCommittedUserMessageSeq: (localId: string) => claims.find(message => message.localId === localId)?.seq ?? null,
      hasCanonicalPendingDeliveryLocalId: (localId: string) => claims.some(message => message.localId === localId),
      waitForMetadataUpdate: async () => false,
      shouldAttemptPendingMaterialization: () => true,
      materializeNextPendingMessageSafely,
    };

    registerPermissionModeMessageQueueBinding({
      session,
      queue,
      getCurrentPermissionMode: () => 'default',
      setCurrentPermissionMode: () => {},
    });

    return {
      consumer: createSessionProviderInputConsumer({
        messageQueue: queue,
        resolveSessionMessageCollectMinutes: () => collectMinutes,
        session,
      }),
      materializeNextPendingMessageSafely,
      claims,
      queue,
    };
  }

  it('serializes concurrent drain wakes behind one locally queued pending prompt', async () => {
    const { consumer, materializeNextPendingMessageSafely, queue } = createBoundPendingPromptConsumer();

    await expect(Promise.all([
      consumer.drainPending({ reason: 'pump-concurrent-a' }),
      consumer.drainPending({ reason: 'pump-concurrent-b' }),
    ])).resolves.toEqual([
      { materialized: 1, stoppedReason: 'materialized' },
      { materialized: 0, stoppedReason: 'materialization_blocked' },
    ]);
    expect(materializeNextPendingMessageSafely).toHaveBeenCalledTimes(1);
    expect(queue.queue).toHaveLength(1);
    expect(queue.queue[0]?.message).toMatchObject({ text: 'prompt X', localId: 'pending-x' });
  });

  it('claims three prompts queued by the person before the first turn once each in order', async () => {
    const prompts = [
      { localId: 'first', seq: 11, text: 'first prompt' },
      { localId: 'second', seq: 12, text: 'second prompt' },
      { localId: 'third', seq: 13, text: 'third prompt' },
    ];
    const { consumer, claims } = createBoundPendingPromptConsumer(prompts, 2);
    const stop = new AbortController();
    try {
      await consumer.drainPending({ reason: 'startup', beforeFirstPrompt: true });
      for (const prompt of prompts) {
        const input = await consumer.waitForNextInput({ abortSignal: stop.signal });
        expect(input?.message).toMatchObject({
          localId: prompt.localId,
          text: prompt.text,
          userMessageSeq: prompt.seq,
        });
        await consumer.drainPending({ reason: 'active-turn-pump' });
        consumer.releaseInputBatch();
      }
      await expect(consumer.drainPending({ reason: 'after-last-turn' })).resolves.toEqual({
        materialized: 0,
        stoppedReason: 'no_pending',
      });
      expect(claims).toEqual(prompts);
    } finally {
      stop.abort();
    }
  });

  it('does not finish an admission close before an in-flight pending claim reaches local custody', async () => {
    const queue = new MessageQueue2<TestMode>(() => 'hash');
    let releaseMaterialization: () => void = () => {};
    const materializationPaused = new Promise<void>((resolve) => {
      releaseMaterialization = resolve;
    });
    let materializationStarted: () => void = () => {};
    const started = new Promise<void>((resolve) => {
      materializationStarted = resolve;
    });
    const consumer = createSessionProviderInputConsumer({
      messageQueue: queue,
      session: {
        waitForMetadataUpdate: async () => false,
        shouldAttemptPendingMaterialization: () => true,
        materializeNextPendingMessageSafely: async options => options!.runAdmittedMaterialization!(async () => {
          materializationStarted();
          await materializationPaused;
          queue.pushIsolateAndClear('claimed X', { id: 'mode' });
          return { type: 'materialized' as const, localId: 'pending-x', seq: 11, content: null };
        }),
      },
    });

    const drain = consumer.drainPending({ reason: 'claim-before-close' });
    await started;
    const close = consumer.enforceProviderInputAdmission(generationEpoch('replacement:claim'));
    const closeSettled = vi.fn();
    void close.then(closeSettled, closeSettled);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(closeSettled).not.toHaveBeenCalled();

    releaseMaterialization();
    await expect(drain).resolves.toEqual({ materialized: 1, stoppedReason: 'action_required' });
    await expect(close).resolves.toMatchObject({ status: 'enforced' });
    expect(queue.queue[0]?.message).toBe('claimed X');
  });

  it('closes admission across an already queued materialization turn', async () => {
    let releaseFirst: () => void = () => {};
    const firstPaused = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let observeFirst: () => void = () => {};
    const firstStarted = new Promise<void>((resolve) => {
      observeFirst = resolve;
    });
    const materializeNextPendingMessageSafely = vi.fn(async (options?: MaterializeNextPendingOptions) =>
      options!.runAdmittedMaterialization!(async () => {
        observeFirst();
        await firstPaused;
        return { type: 'no_pending' as const };
      }),
    );
    const consumer = createDrainConsumer({
      waitForMetadataUpdate: async () => false,
      shouldAttemptPendingMaterialization: () => true,
      materializeNextPendingMessageSafely,
    });

    const first = consumer.drainPending({ reason: 'first' });
    await firstStarted;
    const queued = consumer.drainPending({ reason: 'queued' });
    const close = consumer.enforceProviderInputAdmission(generationEpoch('replacement:queued'));
    const closeSettled = vi.fn();
    void close.then(closeSettled, closeSettled);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(closeSettled).not.toHaveBeenCalled();

    releaseFirst();
    await expect(first).resolves.toMatchObject({ materialized: 0 });
    await expect(queued).resolves.toEqual({ materialized: 0, stoppedReason: 'action_required' });
    await expect(close).resolves.toMatchObject({ status: 'enforced' });
    expect(materializeNextPendingMessageSafely).toHaveBeenCalledTimes(1);
  });

  it('allows a pending pump claim while an ordinary provider turn is active without local pending custody', async () => {
    const materializeNextPendingMessageSafely = vi.fn(async () => ({
      type: 'materialized' as const,
      localId: 'pending-steer',
      seq: 13,
      content: null,
    }));
    const consumer = createDrainConsumer({
      waitForMetadataUpdate: async () => false,
      shouldAttemptPendingMaterialization: () => true,
      materializeNextPendingMessageSafely,
    });
    let releaseProviderTurn: () => void = () => {};
    const providerTurnPaused = new Promise<void>((resolve) => {
      releaseProviderTurn = resolve;
    });
    const activeTurn = consumer.runProviderInputDispatch({
      abortSignal: new AbortController().signal,
      dispatch: async () => await providerTurnPaused,
    });
    await Promise.resolve();

    await expect(consumer.drainPending({ reason: 'active-turn-steer-pump' })).resolves.toEqual({
      materialized: 1,
      stoppedReason: 'materialized',
    });
    expect(materializeNextPendingMessageSafely).toHaveBeenCalledTimes(1);
    releaseProviderTurn();
    await expect(activeTurn).resolves.toMatchObject({ status: 'dispatched' });
  });

  it('returns queued input without touching pending materialization', async () => {
    type Mode = { id: string };
    const mode: Mode = { id: 'mode-1' };
    const queue = new MessageQueue2<Mode>(() => 'hash');
    queue.pushImmediate('hello', mode);
    const materialize = vi.fn(async () => ({ type: 'no_pending' as const }));

    const consumer = createSessionProviderInputConsumer({
      messageQueue: queue,
      session: {
        waitForMetadataUpdate: async () => false,
        materializeNextPendingMessageSafely: materialize,
        popPendingMessage: async () => false,
      },
    });

    await expect(consumer.waitForNextInput({ abortSignal: new AbortController().signal })).resolves.toMatchObject({
      message: 'hello',
      mode,
    });
    expect(materialize).not.toHaveBeenCalled();
  });

  it('refreshes metadata before returning an already queued input batch', async () => {
    type Mode = { id: string };
    const mode: Mode = { id: 'mode-1' };
    const queue = new MessageQueue2<Mode>(() => 'hash');
    const events: string[] = [];
    queue.pushImmediate('hello', mode);

    const consumer = createSessionProviderInputConsumer({
      messageQueue: queue,
      session: {
        waitForMetadataUpdate: async () => false,
        materializeNextPendingMessageSafely: vi.fn(async () => ({ type: 'no_pending' as const })),
        popPendingMessage: vi.fn(async () => false),
      },
      onMetadataUpdate: () => {
        events.push('metadata');
      },
    });

    const result = await consumer.waitForNextInput({ abortSignal: new AbortController().signal });
    events.push(`returned:${result?.message ?? 'null'}`);

    expect(events).toEqual(['metadata', 'returned:hello']);
  });

  it.each(['queued', 'materialized'] as const)(
    'retains the complete %s batch during metadata refresh and cancellation before draining later Pending input', async (source) => {
      const metadataStarted = createDeferred<void>();
      const metadataFinished = createDeferred<void>();
      const controller = new AbortController();
      const mode = { id: 'original-mode' };
      const message: PermissionModeQueuedPrompt = {
        text: 'original input', localId: 'original-local-id', localIds: ['original-local-id'],
        userMessageSeq: 41, userMessageSeqs: [41],
      };
      const queue = new MessageQueue2<TestMode, PermissionModeQueuedPrompt>(
        () => 'custody-hash', { batcher: combinePermissionModeQueuedPrompts },
      );
      let originalPending = source === 'materialized';
      if (source === 'queued') queue.pushIsolateAndClear(message, mode);
      const consumer = createSessionProviderInputConsumer({
        messageQueue: queue,
        session: {
          waitForMetadataUpdate: () => new Promise<boolean>(() => {}),
          materializeNextPendingMessageSafely: async () => {
            if (!originalPending) return { type: 'no_pending' as const };
            originalPending = false;
            queue.pushIsolateAndClear(message, mode);
            return { type: 'materialized' as const, localId: 'original-local-id', seq: 41, content: null };
          },
        },
        onMetadataUpdate: async () => {
          metadataStarted.resolve();
          await metadataFinished.promise;
        },
      });
      const waiting = consumer.waitForNextInput({ abortSignal: controller.signal });
      try {
        await metadataStarted.promise;
        await expect(consumer.drainPending({ reason: 'metadata-wait-custody' })).resolves.toEqual({
          materialized: 0, stoppedReason: 'materialization_blocked',
        });
        controller.abort();
        await expect(waiting).resolves.toBeNull();
        await expect(consumer.drainPending({ reason: 'cancelled-input-custody' })).resolves.toEqual({
          materialized: 0, stoppedReason: 'materialization_blocked',
        });
        const laterMessage: PermissionModeQueuedPrompt = { text: 'later input', localId: 'later-local-id' };
        queue.pushImmediate(laterMessage, { id: 'later-mode' });
        await expect(consumer.waitForNextInput({ abortSignal: new AbortController().signal })).resolves.toEqual({
          message, mode, isolate: true, hash: 'custody-hash',
        });
        metadataFinished.resolve();
        await expect(consumer.waitForNextInput({ abortSignal: new AbortController().signal }))
          .resolves.toMatchObject({ message: laterMessage, mode: { id: 'later-mode' } });
      } finally {
        controller.abort();
        metadataFinished.resolve();
        await waiting;
      }
    },
  );

  it('uses structured pending materialization without invoking the boolean compatibility surface', async () => {
    type Mode = { id: string };
    const mode: Mode = { id: 'mode-1' };
    const queue = new MessageQueue2<Mode>(() => 'hash');
    const popPendingMessage = vi.fn(async () => false);
    const materializeNextPendingMessageSafely = vi.fn(async (_options?: {
      deliveryTiming?: 'after_foreground_ready' | 'after_runtime_idle';
    }) => {
      queue.pushImmediate('from-pending', mode);
      return { type: 'materialized' as const, localId: 'local-1', seq: 1, content: null };
    });

    const consumer = createSessionProviderInputConsumer({
      messageQueue: queue,
      session: {
        waitForMetadataUpdate: async () => false,
        materializeNextPendingMessageSafely,
        popPendingMessage,
      },
    });

    const result = await consumer.waitForNextInput({ abortSignal: new AbortController().signal });

    expect(result?.message).toBe('from-pending');
    expect(materializeNextPendingMessageSafely).toHaveBeenCalledWith(expect.objectContaining({
      admissionSignal: expect.any(AbortSignal),
      reconcileWhenEmpty: 'throttled',
    }));
    expect(popPendingMessage).not.toHaveBeenCalled();
  });

  it('records text-free pending materialization decisions in the default session log', async () => {
    const abortController = new AbortController();
    const infoFileSpy = vi.spyOn(logger, 'infoFile').mockImplementation(() => {});
    const materializeNextPendingMessageSafely = vi.fn(async () => {
      abortController.abort();
      return {
        type: 'materialized' as const,
        localId: 'opaque-local-id',
        seq: 33,
        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'do not log this prompt' } } },
      };
    });
    const consumer = createSessionProviderInputConsumer({
      messageQueue: new MessageQueue2<{ id: string }, string>(() => 'hash'),
      session: {
        waitForMetadataUpdate: () => new Promise<boolean>(() => {}),
        materializeNextPendingMessageSafely,
      },
      reconcileWhenEmpty: 'skip',
      pendingQueueDeliveryTiming: 'after_runtime_idle',
    });

    try {
      await expect(consumer.waitForNextInput({ abortSignal: abortController.signal })).resolves.toBeNull();

      expect(infoFileSpy).toHaveBeenCalledWith('[pendingQueue] input consumer materialization decision', {
        deliveryTiming: 'after_runtime_idle',
        localId: 'opaque-local-id',
        reconcileWhenEmpty: 'skip',
        resultType: 'materialized',
        seq: 33,
        source: 'waitForNextInput',
      });
      expect(infoFileSpy.mock.calls).not.toEqual(expect.arrayContaining([
        expect.arrayContaining([
          expect.any(String),
          expect.objectContaining({ content: expect.anything() }),
        ]),
      ]));
    } finally {
      infoFileSpy.mockRestore();
    }
  });

  it.each(['queued_input_preparation', 'pending_handoff', 'pending_provider_custody', 'context_only'] as const)(
    'retains held %s input without phase timers', async (phase) => {
      vi.useFakeTimers();
      const info = vi.spyOn(logger, 'infoFile').mockImplementation(() => {});
      const held = createDeferred<void>();
      const queue = new MessageQueue2<{ id: string }, string>(() => 'hash');
      const mode = { id: 'default' };
      const batch = { message: 'accepted input', mode, isolate: true, hash: 'hash' };
      if (phase === 'queued_input_preparation') queue.pushImmediate(batch.message, mode);
      const consumer = createSessionProviderInputConsumer({
        messageQueue: queue,
        session: {
          waitForMetadataUpdate: () => new Promise<boolean>(() => {}),
          reconcilePendingProviderInputCustodyBeforeMaterialization: async () => {
            if (phase === 'pending_provider_custody') await held.promise;
            return true;
          },
          materializeNextPendingMessageSafely: async () => {
            if (phase === 'context_only') return { type: 'no_pending' as const };
            queue.pushImmediate(batch.message, mode);
            return { type: 'materialized' as const, localId: 'input', seq: null, content: null };
          },
        },
        ...(phase === 'context_only' ? { takeContextOnlyInput: async () => { await held.promise; return batch; } } : {}),
      });
      try {
        const input = consumer.waitForNextInput({
          abortSignal: new AbortController().signal,
          ...(phase === 'queued_input_preparation' ? { beforeCollectQueuedBatch: async () => { await held.promise; } } : {}),
          ...(phase === 'pending_handoff' ? { beforePendingMaterialize: async () => { await held.promise; return true; } } : {}),
        });
        await vi.advanceTimersByTimeAsync(0);
        expect(vi.getTimerCount()).toBe(0);
        await vi.advanceTimersByTimeAsync(30_000);
        held.resolve();
        await expect(input).resolves.toMatchObject({ message: batch.message });
        expect(info).not.toHaveBeenCalledWith('[pendingQueue] input consumer slow phase settled',
          expect.objectContaining({ phase }));
      } finally {
        held.resolve();
        info.mockRestore();
        vi.useRealTimers();
      }
    },
  );

  it('leaves materialization subphase waiting with its owner without phase timers', async () => {
    vi.useFakeTimers();
    const infoFileSpy = vi.spyOn(logger, 'infoFile').mockImplementation(() => {});
    try {
      const materialization = createDeferred<{
        type: 'no_pending';
      }>();
      const materializeNextPendingMessageSafely = vi.fn(async (options?: unknown) => {
        await new Promise<void>((resolve) => setTimeout(resolve, 10_000));
        const diagnostics = options as {
          onDiagnosticPhase?: (phase: 'materialize.server_claim') => void;
        } | undefined;
        diagnostics?.onDiagnosticPhase?.('materialize.server_claim');
        return await materialization.promise;
      });
      const consumer = createSessionProviderInputConsumer({
        messageQueue: new MessageQueue2(() => 'hash'),
        session: {
          waitForMetadataUpdate: async () => false,
          materializeNextPendingMessageSafely,
        },
      });

      const drain = consumer.drainPending({ reason: 'slow-phase-diagnostic-test' });
      await vi.advanceTimersByTimeAsync(0);
      expect(materializeNextPendingMessageSafely).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(10_000);
      await vi.advanceTimersByTimeAsync(29_999);
      expect(infoFileSpy).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(vi.getTimerCount()).toBe(0);

      materialization.resolve({ type: 'no_pending' });
      await expect(drain).resolves.toMatchObject({ materialized: 0 });
      expect(infoFileSpy).not.toHaveBeenCalledWith(
        '[pendingQueue] input consumer slow phase settled',
        expect.objectContaining({ phase: 'materialize.server_claim' }),
      );
    } finally {
      infoFileSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it('forwards runtime-idle pending delivery timing while waiting for provider input', async () => {
    type Mode = { id: string };
    const mode: Mode = { id: 'mode-1' };
    const queue = new MessageQueue2<Mode>(() => 'hash');
    const materializeNextPendingMessageSafely = vi.fn(async () => {
      queue.pushImmediate('from-runtime-idle-pending', mode);
      return { type: 'materialized' as const, localId: 'local-1', seq: 1, content: null };
    });

    const consumer = createSessionProviderInputConsumer({
      messageQueue: queue,
      session: {
        waitForMetadataUpdate: async () => false,
        materializeNextPendingMessageSafely,
        popPendingMessage: vi.fn(async () => false),
      },
      pendingQueueDeliveryTiming: 'after_runtime_idle',
    } as Parameters<typeof createSessionProviderInputConsumer<Mode, string>>[0] & { pendingQueueDeliveryTiming: 'after_runtime_idle' });

    const result = await consumer.waitForNextInput({ abortSignal: new AbortController().signal });

    expect(result?.message).toBe('from-runtime-idle-pending');
    expect(materializeNextPendingMessageSafely).toHaveBeenCalledWith(expect.objectContaining({
      admissionSignal: expect.any(AbortSignal),
      reconcileWhenEmpty: 'throttled',
      deliveryTiming: 'after_runtime_idle',
    }));
  });

  it('routes passive known-empty materialization through the safe policy without force reconciliation', async () => {
    type Mode = { id: string };
    const queue = new MessageQueue2<Mode>(() => 'hash');
    const reconcilePendingQueueState = vi.fn(async () => false);
    const materializeNextPendingMessageSafely = vi.fn(async () => {
      abortController.abort();
      return { type: 'no_pending' as const };
    });
    const abortController = new AbortController();

    const consumer = createSessionProviderInputConsumer({
      messageQueue: queue,
      session: {
        waitForMetadataUpdate: () => new Promise<boolean>(() => {}),
        materializeNextPendingMessageSafely,
        popPendingMessage: vi.fn(async () => false),
        shouldAttemptPendingMaterialization: () => false,
        reconcilePendingQueueState,
      },
      reconcileWhenEmpty: 'skip',
    });

    await expect(consumer.waitForNextInput({ abortSignal: abortController.signal })).resolves.toBeNull();

    expect(materializeNextPendingMessageSafely).toHaveBeenCalledWith(expect.objectContaining({
      admissionSignal: abortController.signal,
      reconcileWhenEmpty: 'skip',
    }));
    expect(reconcilePendingQueueState).not.toHaveBeenCalled();
  });

  it('does not poll or refresh metadata from the deprecated idle wake interval', async () => {
    vi.useFakeTimers();
    try {
      type Mode = { id: string };
      const queue = new MessageQueue2<Mode>(() => 'hash');
      const onMetadataUpdate = vi.fn();
      const waitForMetadataUpdate = vi.fn(() => new Promise<boolean>(() => {}));
      const abortController = new AbortController();

      const consumer = createSessionProviderInputConsumer({
        messageQueue: queue,
        session: {
          waitForMetadataUpdate,
          materializeNextPendingMessageSafely: vi.fn(async () => ({ type: 'no_pending' as const })),
          popPendingMessage: vi.fn(async () => false),
        },
        onMetadataUpdate,
        reconcileWhenEmpty: 'skip',
      });

      const pending = consumer.waitForNextInput({ abortSignal: abortController.signal });
      const settled = vi.fn();
      void pending.then(settled, settled);
      await vi.advanceTimersByTimeAsync(30_000);

      expect(settled).not.toHaveBeenCalled();
      expect(onMetadataUpdate).not.toHaveBeenCalled();
      queue.pushImmediate('canonical wake', { id: 'mode' });
      await expect(pending).resolves.toMatchObject({ message: 'canonical wake' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('arms the metadata wake before the complete materialization pass', async () => {
    type Mode = { id: string };
    const queue = new MessageQueue2<Mode>(() => 'hash');
    let resolveMetadataWake: ((value: boolean) => void) | null = null;
    const waitForMetadataUpdate = vi.fn(() => new Promise<boolean>((resolve) => {
      resolveMetadataWake = resolve;
    }));
    const materializeNextPendingMessageSafely = vi.fn(async () => {
      resolveMetadataWake?.(true);
      return { type: 'no_pending' as const };
    });
    const onMetadataUpdate = vi.fn(() => {
      queue.pushImmediate('arrived-during-pass', { id: 'mode' });
    });
    const consumer = createSessionProviderInputConsumer({
      messageQueue: queue,
      session: {
        waitForMetadataUpdate,
        materializeNextPendingMessageSafely,
        popPendingMessage: vi.fn(async () => false),
      },
      onMetadataUpdate,
      reconcileWhenEmpty: 'skip',
    });

    await expect(consumer.waitForNextInput({ abortSignal: new AbortController().signal }))
      .resolves.toMatchObject({ message: 'arrived-during-pass' });
    expect(waitForMetadataUpdate.mock.invocationCallOrder[0]).toBeLessThan(
      materializeNextPendingMessageSafely.mock.invocationCallOrder[0]!,
    );
    expect(onMetadataUpdate).toHaveBeenCalledTimes(1);
  });

  it('keeps waiting after a transient non-aborted metadata wake failure when idle polling is disabled', async () => {
    vi.useFakeTimers();
    try {
      type Mode = { id: string };
      const queue = new MessageQueue2<Mode>(() => 'hash');
      const abortController = new AbortController();
      const consumer = createSessionProviderInputConsumer({
        messageQueue: queue,
        session: {
          waitForMetadataUpdate: vi.fn(async () => false),
          materializeNextPendingMessageSafely: vi.fn(async () => ({ type: 'no_pending' as const })),
          popPendingMessage: vi.fn(async () => false),
        },
        reconcileWhenEmpty: 'skip',
      });

      const pending = consumer.waitForNextInput({ abortSignal: abortController.signal });
      const settled = vi.fn();
      void pending.then(settled, settled);

      await vi.advanceTimersByTimeAsync(0);
      expect(settled).not.toHaveBeenCalled();

      queue.pushImmediate('after reconnect', { id: 'mode' });
      await expect(pending).resolves.toMatchObject({ message: 'after reconnect' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps waiting after a rejected metadata wake when idle polling is disabled', async () => {
    vi.useFakeTimers();
    try {
      type Mode = { id: string };
      const queue = new MessageQueue2<Mode>(() => 'hash');
      const abortController = new AbortController();
      const consumer = createSessionProviderInputConsumer({
        messageQueue: queue,
        session: {
          waitForMetadataUpdate: vi
            .fn<() => Promise<boolean>>()
            .mockRejectedValueOnce(new Error('metadata stream disconnected'))
            .mockImplementation(() => new Promise<boolean>(() => {})),
          materializeNextPendingMessageSafely: vi.fn(async () => ({ type: 'no_pending' as const })),
          popPendingMessage: vi.fn(async () => false),
        },
        reconcileWhenEmpty: 'skip',
        metadataWaitRetryBackoffMs: 1,
      });

      const pending = consumer.waitForNextInput({ abortSignal: abortController.signal });
      const settled = vi.fn();
      void pending.then(settled, settled);

      await vi.advanceTimersByTimeAsync(1);
      expect(settled).not.toHaveBeenCalled();

      queue.pushImmediate('after rejected metadata wait', { id: 'mode' });
      await expect(pending).resolves.toMatchObject({ message: 'after rejected metadata wait' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps transient metadata wait failures internal and refreshes before returning the queued batch', async () => {
    vi.useFakeTimers();
    try {
      type Mode = { id: string };
      const queue = new MessageQueue2<Mode>(() => 'hash');
      const onMetadataUpdate = vi.fn();
      const abortController = new AbortController();
      const consumer = createSessionProviderInputConsumer({
        messageQueue: queue,
        session: {
          waitForMetadataUpdate: vi.fn(async () => false),
          materializeNextPendingMessageSafely: vi.fn(async () => ({ type: 'no_pending' as const })),
          popPendingMessage: vi.fn(async () => false),
        },
        onMetadataUpdate,
        reconcileWhenEmpty: 'skip',
      });

      const pending = consumer.waitForNextInput({ abortSignal: abortController.signal });
      const settled = vi.fn();
      void pending.then(settled, settled);

      await vi.advanceTimersByTimeAsync(250);
      expect(settled).not.toHaveBeenCalled();
      expect(onMetadataUpdate).not.toHaveBeenCalled();

      queue.pushImmediate('after retry', { id: 'mode' });
      await expect(pending).resolves.toMatchObject({ message: 'after retry' });
      expect(onMetadataUpdate).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejoins an ambiguously acknowledged materialization after its requested backoff without a new wake', async () => {
    vi.useFakeTimers();
    try {
      type Mode = { id: string };
      const queue = new MessageQueue2<Mode>(() => 'hash');
      const materializeNextPendingMessageSafely = vi
        .fn()
        .mockResolvedValueOnce({ type: 'retryable_transport' as const, retryAfterMs: 1_000 })
        .mockImplementationOnce(async () => {
          queue.pushImmediate('rejoined frozen claim', { id: 'mode' });
          return { type: 'materialized' as const, localId: 'rejoined-local', seq: 1, content: null };
        });
      const consumer = createSessionProviderInputConsumer({
        messageQueue: queue,
        session: {
          waitForMetadataUpdate: () => new Promise<boolean>(() => {}),
          materializeNextPendingMessageSafely,
        },
        reconcileWhenEmpty: 'skip',
      });

      const waiting = consumer.waitForNextInput({ abortSignal: new AbortController().signal });
      await vi.advanceTimersByTimeAsync(0);
      expect(materializeNextPendingMessageSafely).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(999);
      expect(materializeNextPendingMessageSafely).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(1);
      expect(materializeNextPendingMessageSafely).toHaveBeenCalledTimes(2);
      await expect(waiting).resolves.toMatchObject({ message: 'rejoined frozen claim' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('drains through structured materialization without invoking the boolean compatibility surface', async () => {
    const popPendingMessage = vi.fn(async () => {
      throw new Error('boolean compatibility materialization must not own durable retries');
    });
    const materializeNextPendingMessageSafely = vi
      .fn()
      .mockResolvedValueOnce({ type: 'materialized' as const, localId: 'local-1', seq: 1, content: null })
      .mockResolvedValueOnce({ type: 'no_pending' as const });

    const consumer = createDrainConsumer({
      waitForMetadataUpdate: async () => false,
      materializeNextPendingMessageSafely,
      popPendingMessage,
    });

    expect(consumer.drainPending).toEqual(expect.any(Function));
    await expect(consumer.drainPending({ reason: 'test-drain' })).resolves.toEqual({
      materialized: 1,
      stoppedReason: 'materialized',
    });
    expect(materializeNextPendingMessageSafely).toHaveBeenCalledWith(expect.objectContaining({
      admissionSignal: expect.any(AbortSignal),
      reconcileWhenEmpty: 'force',
      deliveryTiming: 'after_foreground_ready',
    }));
    expect(popPendingMessage).not.toHaveBeenCalled();
  });

  it('forwards runtime-idle pending delivery timing during pending drains', async () => {
    const materializeNextPendingMessageSafely = vi
      .fn()
      .mockResolvedValueOnce({ type: 'deferred' as const, reason: 'runtime_activity_active' as const });

    const consumer = createSessionProviderInputConsumer({
      messageQueue: new MessageQueue2(() => 'hash'),
      session: {
        waitForMetadataUpdate: async () => false,
        materializeNextPendingMessageSafely,
        popPendingMessage: vi.fn(async () => false),
        shouldAttemptPendingMaterialization: () => true,
      },
      pendingQueueDeliveryTiming: 'after_runtime_idle',
    } as Parameters<typeof createSessionProviderInputConsumer<never, never>>[0] & { pendingQueueDeliveryTiming: 'after_runtime_idle' });

    await expect(consumer.drainPending({ reason: 'test-runtime-idle-policy' })).resolves.toEqual({
      materialized: 0,
      stoppedReason: 'deferred',
    });
    expect(materializeNextPendingMessageSafely).toHaveBeenCalledWith(expect.objectContaining({
      admissionSignal: expect.any(AbortSignal),
      reconcileWhenEmpty: 'force',
      deliveryTiming: 'after_runtime_idle',
    }));
  });

  it('retries an ordinary runtime-idle claim with the exact applied Activity-tail revision', async () => {
    const materializeNextPendingMessageSafely = vi
      .fn()
      .mockResolvedValueOnce({ type: 'deferred' as const, reason: 'runtime_activity_unknown' as const })
      .mockResolvedValueOnce({ type: 'materialized' as const, localId: 'local-1', seq: null, content: null });
    const readRuntimeActivitySnapshotTail = vi.fn(() => ({
      sequence: 7,
      custody: null,
      settlement: {
        identity: { mutationKey: 'runtime-activity-snapshot:s1', admissionOrder: 7 },
        desiredValue: { state: 'idle' as const, activeCount: 0 },
        result: 'applied' as const,
        committedProjection: {
          state: 'idle' as const,
          activeCount: 0,
          observedAt: 100,
          revision: 42,
        },
        committedRevision: 42,
      },
    }));
    const waitForRuntimeActivitySnapshotTailChange = vi.fn();
    const consumer = createSessionProviderInputConsumer({
      messageQueue: new MessageQueue2(() => 'hash'),
      session: {
        waitForMetadataUpdate: async () => false,
        materializeNextPendingMessageSafely,
        shouldAttemptPendingMaterialization: () => true,
        readRuntimeActivitySnapshotTail,
        waitForRuntimeActivitySnapshotTailChange,
      },
      pendingQueueDeliveryTiming: 'after_runtime_idle',
    });

    await expect(consumer.drainPending({ reason: 'runtime-tail' })).resolves.toEqual({
      materialized: 1,
      stoppedReason: 'materialized',
    });
    expect(materializeNextPendingMessageSafely).toHaveBeenNthCalledWith(1, expect.objectContaining({
      admissionSignal: expect.any(AbortSignal),
      reconcileWhenEmpty: 'force',
      deliveryTiming: 'after_runtime_idle',
    }));
    expect(materializeNextPendingMessageSafely).toHaveBeenNthCalledWith(2, expect.objectContaining({
      admissionSignal: expect.any(AbortSignal),
      reconcileWhenEmpty: 'force',
      deliveryTiming: 'after_runtime_idle',
      expectedRuntimeActivityRevision: 42,
    }));
    expect(readRuntimeActivitySnapshotTail).toHaveBeenCalledTimes(1);
    expect(waitForRuntimeActivitySnapshotTailChange).not.toHaveBeenCalled();
  });

  it('waits for a pending Activity tail and retries only after its exact durable settlement', async () => {
    const materializeNextPendingMessageSafely = vi
      .fn()
      .mockResolvedValueOnce({ type: 'deferred' as const, reason: 'runtime_activity_unknown' as const })
      .mockResolvedValueOnce({ type: 'materialized' as const, localId: 'local-after-tail', seq: null, content: null });
    let tail: RuntimeActivitySnapshotTail = {
        sequence: 9,
        custody: {
          identity: { mutationKey: 'runtime-activity-snapshot:s1', admissionOrder: 9 },
          value: { state: 'idle' as const, activeCount: 0 },
        },
        settlement: null,
      };
    const readRuntimeActivitySnapshotTail = vi.fn(() => tail);
    const waitForRuntimeActivitySnapshotTailChange = vi.fn(async (sequence: number) => {
      expect(sequence).toBe(9);
      tail = {
        sequence: 10,
        custody: null,
        settlement: {
          identity: { mutationKey: 'runtime-activity-snapshot:s1', admissionOrder: 9 },
          desiredValue: { state: 'idle' as const, activeCount: 0 },
          result: 'unchanged' as const,
          committedProjection: {
            state: 'idle' as const,
            activeCount: 0,
            observedAt: 101,
            revision: 43,
          },
          committedRevision: 43,
        },
      };
      return true;
    });
    const consumer = createSessionProviderInputConsumer({
      messageQueue: new MessageQueue2(() => 'hash'),
      session: {
        waitForMetadataUpdate: async () => false,
        materializeNextPendingMessageSafely,
        shouldAttemptPendingMaterialization: () => true,
        readRuntimeActivitySnapshotTail,
        waitForRuntimeActivitySnapshotTailChange,
      },
      pendingQueueDeliveryTiming: 'after_runtime_idle',
    });

    await expect(consumer.drainPending({ reason: 'pending-runtime-tail' })).resolves.toMatchObject({
      materialized: 1,
    });
    expect(waitForRuntimeActivitySnapshotTailChange).toHaveBeenCalledTimes(1);
    expect(materializeNextPendingMessageSafely).toHaveBeenNthCalledWith(2, expect.objectContaining({
      admissionSignal: expect.any(AbortSignal),
      reconcileWhenEmpty: 'force',
      deliveryTiming: 'after_runtime_idle',
      expectedRuntimeActivityRevision: 43,
    }));
  });

  it.each([
    { name: 'missing settlement', tail: { sequence: 11, custody: null, settlement: null } },
    {
      name: 'malformed settlement',
      tail: {
        sequence: 12,
        custody: null,
        settlement: {
          identity: { mutationKey: 'runtime-activity-snapshot:s1', admissionOrder: 12 },
          desiredValue: { state: 'idle', activeCount: 0 },
          result: 'applied',
          committedProjection: {
            state: 'idle',
            activeCount: 0,
            observedAt: 102,
            revision: 44,
          },
          committedRevision: Number.NaN,
        },
      },
    },
  ])('fails closed without an exact retry for a $name Activity tail', async ({ tail }) => {
    const materializeNextPendingMessageSafely = vi
      .fn()
      .mockResolvedValueOnce({ type: 'deferred' as const, reason: 'runtime_activity_unknown' as const })
      .mockResolvedValueOnce({ type: 'materialized' as const, localId: 'must-not-materialize', seq: null, content: null });
    const waitForRuntimeActivitySnapshotTailChange = vi.fn();
    const consumer = createSessionProviderInputConsumer({
      messageQueue: new MessageQueue2(() => 'hash'),
      session: {
        waitForMetadataUpdate: async () => false,
        materializeNextPendingMessageSafely,
        shouldAttemptPendingMaterialization: () => true,
        readRuntimeActivitySnapshotTail: () => tail as never,
        waitForRuntimeActivitySnapshotTailChange,
      },
      pendingQueueDeliveryTiming: 'after_runtime_idle',
    });

    await expect(consumer.drainPending({ reason: 'invalid-runtime-tail' })).resolves.toEqual({
      materialized: 0,
      stoppedReason: 'deferred',
    });
    expect(materializeNextPendingMessageSafely).toHaveBeenCalledTimes(1);
    expect(waitForRuntimeActivitySnapshotTailChange).not.toHaveBeenCalled();
  });

  it('does not read or wait for Activity evidence when the server materializes an urgent or rejoined row', async () => {
    const materializeNextPendingMessageSafely = vi.fn(async () => ({
      type: 'materialized' as const,
      localId: 'urgent',
      seq: null,
      content: null,
    }));
    const readRuntimeActivitySnapshotTail = vi.fn();
    const waitForRuntimeActivitySnapshotTailChange = vi.fn();
    const consumer = createSessionProviderInputConsumer({
      messageQueue: new MessageQueue2(() => 'hash'),
      session: {
        waitForMetadataUpdate: async () => false,
        materializeNextPendingMessageSafely,
        shouldAttemptPendingMaterialization: () => true,
        readRuntimeActivitySnapshotTail,
        waitForRuntimeActivitySnapshotTailChange,
      },
      pendingQueueDeliveryTiming: 'after_runtime_idle',
    });

    await expect(consumer.drainPending({ reason: 'urgent-runtime-idle' })).resolves.toMatchObject({
      materialized: 1,
    });
    expect(materializeNextPendingMessageSafely).toHaveBeenCalledTimes(1);
    expect(readRuntimeActivitySnapshotTail).not.toHaveBeenCalled();
    expect(waitForRuntimeActivitySnapshotTailChange).not.toHaveBeenCalled();
  });

  it('rereads pending delivery timing only for later event-driven drain invocations', async () => {
    let timing: 'after_foreground_ready' | 'after_runtime_idle' = 'after_runtime_idle';
    const observedDeliveryTimings: Array<'after_foreground_ready' | 'after_runtime_idle' | undefined> = [];
    const materializeNextPendingMessageSafely = vi.fn(async (options?: {
      deliveryTiming?: 'after_foreground_ready' | 'after_runtime_idle';
    }) => {
      observedDeliveryTimings.push(options?.deliveryTiming);
      const call = materializeNextPendingMessageSafely.mock.calls.length;
      if (call === 1) return { type: 'retryable_transport' as const };
      return { type: 'materialized' as const, localId: 'local-1', seq: null, content: null };
    });
    const consumer = createSessionProviderInputConsumer({
      messageQueue: new MessageQueue2(() => 'hash'),
      session: {
        waitForMetadataUpdate: async () => false,
        materializeNextPendingMessageSafely,
        shouldAttemptPendingMaterialization: () => true,
      },
      resolvePendingQueueDeliveryTiming: () => timing,
    });

    await expect(consumer.drainPending({ reason: 'timing-reread' })).resolves.toEqual({
      materialized: 0,
      stoppedReason: 'error',
    });
    timing = 'after_foreground_ready';
    await expect(consumer.drainPending({ reason: 'timing-reread-later' })).resolves.toEqual({
      materialized: 1,
      stoppedReason: 'materialized',
    });
    expect(observedDeliveryTimings).toEqual([
      'after_runtime_idle',
      'after_foreground_ready',
    ]);
  });

  it('reconciles before stopping when materialization is disallowed during drain', async () => {
    const popPendingMessage = vi.fn(async () => true);
    const reconcilePendingQueueState = vi.fn(async () => false);

    const consumer = createDrainConsumer({
      popPendingMessage,
      shouldAttemptPendingMaterialization: () => false,
      reconcilePendingQueueState,
      waitForMetadataUpdate: async () => false,
    });

    await expect(consumer.drainPending({ reason: 'test-disallowed' })).resolves.toEqual({
      materialized: 0,
      stoppedReason: 'materialization_blocked',
    });
    expect(reconcilePendingQueueState).toHaveBeenCalledWith({ force: true });
    expect(popPendingMessage).not.toHaveBeenCalled();
  });

  it('reconciles one terminal-custody claim before materializing the later Pending row', async () => {
    let terminalCustodyBlocks = true;
    const reconcilePendingProviderInputCustodyBeforeMaterialization = vi.fn(async () => {
      terminalCustodyBlocks = false;
      return true;
    });
    const materializeNextPendingMessageSafely = vi.fn(async () => ({
      type: 'materialized' as const,
      localId: 'later-local',
      seq: null,
      content: null,
    }));
    const consumer = createDrainConsumer({
      waitForMetadataUpdate: async () => false,
      shouldAttemptPendingMaterialization: () => !terminalCustodyBlocks,
      reconcilePendingProviderInputCustodyBeforeMaterialization,
      materializeNextPendingMessageSafely,
    });

    await expect(consumer.drainPending({ reason: 'manual-handled-later-row' })).resolves.toEqual({
      materialized: 1,
      stoppedReason: 'materialized',
    });

    expect(reconcilePendingProviderInputCustodyBeforeMaterialization).toHaveBeenCalledTimes(1);
    expect(materializeNextPendingMessageSafely).toHaveBeenCalledTimes(1);
  });

  it('retains terminal custody and invokes no provider materialization when exact reconciliation fails closed', async () => {
    const reconcilePendingProviderInputCustodyBeforeMaterialization = vi.fn(async () => false);
    const materializeNextPendingMessageSafely = vi.fn(async () => ({
      type: 'materialized' as const,
      localId: 'must-not-materialize',
      seq: null,
      content: null,
    }));
    const consumer = createDrainConsumer({
      waitForMetadataUpdate: async () => false,
      shouldAttemptPendingMaterialization: () => false,
      reconcilePendingProviderInputCustodyBeforeMaterialization,
      materializeNextPendingMessageSafely,
    });

    await expect(consumer.drainPending({ reason: 'custody-status-network-failure' })).resolves.toEqual({
      materialized: 0,
      stoppedReason: 'materialization_blocked',
    });

    expect(reconcilePendingProviderInputCustodyBeforeMaterialization).toHaveBeenCalledTimes(1);
    expect(materializeNextPendingMessageSafely).not.toHaveBeenCalled();
  });

  it('blocks drain for a live pending-message edit even after its old metadata timestamp expires', async () => {
    const materializeNextPendingMessageSafely = vi.fn(async () => ({
      type: 'materialized' as const,
      localId: 'local-1',
      seq: 1,
      content: null,
    }));
    const popPendingMessage = vi.fn(async () => true);
    const metadataWithHold = writeSessionPendingQueueHoldV1ToMetadata(createTestMetadata(), {
      holdId: 'hold-1',
      localId: 'pending-1',
      updatedAtMs: 1,
      expiresAtMs: 2,
    });

    const consumer = createDrainConsumer({
      waitForMetadataUpdate: async () => false,
      materializeNextPendingMessageSafely,
      popPendingMessage,
      shouldAttemptPendingMaterialization: () => true,
      getMetadataSnapshot: () => metadataWithHold,
      getPendingMessageEditHoldIds: () => ['hold-1'],
    });

    await expect(consumer.drainPending({ reason: 'test-pending-edit-hold' })).resolves.toEqual({
      materialized: 0,
      stoppedReason: 'materialization_blocked',
    });
    expect(materializeNextPendingMessageSafely).not.toHaveBeenCalled();
    expect(popPendingMessage).not.toHaveBeenCalled();
  });

  it('keeps ordinary Pending available before any edit presence snapshot has arrived', async () => {
    const consumer = createDrainConsumer({
      getMetadataSnapshot: () => createTestMetadata(),
      getPendingMessageEditHoldIds: () => null,
      waitForMetadataUpdate: async () => false,
      materializeNextPendingMessageSafely: async () => ({ type: 'no_pending' as const }),
    });
    await expect(consumer.drainPending()).resolves.toEqual({ materialized: 0, stoppedReason: 'no_pending' });
  });

  it('blocks drain as soon as the editing declaration is live, before its metadata acquire arrives', async () => {
    const consumer = createDrainConsumer({
      getMetadataSnapshot: () => createTestMetadata(),
      getPendingMessageEditHoldIds: () => ['admitted-edit'],
      waitForMetadataUpdate: async () => false,
      materializeNextPendingMessageSafely: async () => ({ type: 'no_pending' as const }),
    });
    await expect(consumer.drainPending()).resolves.toEqual({ materialized: 0, stoppedReason: 'materialization_blocked' });
  });

  it('retains Pending input when the Session has a persisted explicit Stop hold', async () => {
    const materializeNextPendingMessageSafely = vi.fn(async () => ({
      type: 'materialized' as const, localId: 'return-update', seq: 1, content: null,
    }));
    const consumer = createDrainConsumer({
      waitForMetadataUpdate: async () => false,
      materializeNextPendingMessageSafely,
      shouldAttemptPendingMaterialization: () => true,
      getMetadataSnapshot: () => ({ ...createTestMetadata(), sessionExplicitStopV1: {
        v: 1, cause: 'explicit_stop', requestId: 'stop-1', requestedAtMs: 1,
      } }),
    });

    await expect(consumer.drainPending({ reason: 'active-host-pending-pump' })).resolves.toEqual({
      materialized: 0, stoppedReason: 'materialization_blocked',
    });
    expect(materializeNextPendingMessageSafely).not.toHaveBeenCalled();
  });

  it('does not turn a Stop-held Pending guard into a block on direct human input', async () => {
    const queue = new MessageQueue2<{ id: string }, string>(() => 'hash');
    queue.pushImmediate('human resumes', { id: 'mode' });
    const materializeNextPendingMessageSafely = vi.fn(async () => ({ type: 'no_pending' as const }));
    const consumer = createSessionProviderInputConsumer({
      messageQueue: queue,
      session: {
        waitForMetadataUpdate: () => new Promise<boolean>(() => {}),
        getMetadataSnapshot: () => ({ ...createTestMetadata(), sessionExplicitStopV1: {
          v: 1, cause: 'explicit_stop', requestId: 'stop-1', requestedAtMs: 1,
        } }),
        materializeNextPendingMessageSafely,
      },
    });

    await expect(consumer.waitForNextInput({ abortSignal: new AbortController().signal }))
      .resolves.toMatchObject({ message: 'human resumes' });
    expect(materializeNextPendingMessageSafely).not.toHaveBeenCalled();
  });

  it('returns an error result when drain reconciliation fails', async () => {
    const popPendingMessage = vi.fn(async () => true);
    const reconcilePendingQueueState = vi.fn(async () => {
      throw new Error('reconcile failed');
    });

    const consumer = createDrainConsumer({
      popPendingMessage,
      shouldAttemptPendingMaterialization: () => false,
      reconcilePendingQueueState,
      waitForMetadataUpdate: async () => false,
    });

    await expect(consumer.drainPending({ reason: 'test-reconcile-error' })).resolves.toEqual({
      materialized: 0,
      stoppedReason: 'error',
    });
    expect(reconcilePendingQueueState).toHaveBeenCalledWith({ force: true });
    expect(popPendingMessage).not.toHaveBeenCalled();
  });

  it('stops draining after terminal auth failure without throwing', async () => {
    const materializeNextPendingMessageSafely = vi.fn(async () => {
      throw new HttpStatusError(401, 'Authentication failed');
    });

    const consumer = createDrainConsumer({
      materializeNextPendingMessageSafely,
      waitForMetadataUpdate: async () => false,
    });

    await expect(consumer.drainPending({ reason: 'test-auth' })).resolves.toEqual({
      materialized: 0,
      stoppedReason: 'auth_failure',
    });
    expect(materializeNextPendingMessageSafely).toHaveBeenCalledTimes(1);
  });

  it('does not retry a typed transport result without another Pending wake', async () => {
    const materializeNextPendingMessageSafely = vi.fn(async () => ({ type: 'retryable_transport' as const }));
    const consumer = createSessionProviderInputConsumer({
      messageQueue: new MessageQueue2(() => 'hash'),
      session: {
        waitForMetadataUpdate: async () => false,
        materializeNextPendingMessageSafely,
      },
    });

    await expect(consumer.drainPending({ reason: 'typed-transport-exhaustion' })).resolves.toEqual({
      materialized: 0,
      stoppedReason: 'error',
    });
    expect(materializeNextPendingMessageSafely).toHaveBeenCalledTimes(1);
  });

});
