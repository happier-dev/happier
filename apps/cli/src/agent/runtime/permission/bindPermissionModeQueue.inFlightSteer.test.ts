import { describe, expect, it, vi } from 'vitest';

import { MessageQueue2 } from '@/agent/runtime/modeMessageQueue';
import { registerPermissionModeMessageQueueBinding } from './bindPermissionModeQueue';
import { describeProviderAccountSlashCommand } from '@/agent/runtime/providerAccountSlashCommands';
import type { PermissionModeQueuedPrompt } from '@/agent/runtime/permission/permissionModeQueuedPrompt';

function createSessionHarness() {
  let handler: ((message: any, info?: any) => void | Promise<void>) | null = null;
  let metadataSnapshot: any = null;
  const session = {
    onUserMessage: (fn: (message: any, info?: any) => void | Promise<void>) => {
      handler = fn;
    },
    getMetadataSnapshot: () => metadataSnapshot,
    refreshSessionSnapshotFromServerBestEffort: vi.fn(async () => {}),
    updateMetadata: vi.fn(async (updater: (m: any) => any) => {
      metadataSnapshot = updater(metadataSnapshot ?? {});
    }),
    blockPendingMessageDelivery: vi.fn(async () => true),
  };
  return {
    session,
    setMetadataSnapshot: (next: any) => {
      metadataSnapshot = next;
    },
    emitUserMessage: (message: any, info?: any) => {
      if (!handler) throw new Error('onUserMessage handler not registered');
      return handler(message, info);
    },
  };
}

function createQueue() {
  // MessageQueue2 already implements push + pushIsolateAndClear.
  const queue = new MessageQueue2<{ permissionMode: any }, PermissionModeQueuedPrompt>(
    (mode) => mode.permissionMode,
    { batcher: (messages) => messages[0]! },
  );
  const spyPush = vi.spyOn(queue, 'push');
  const spyIsolate = vi.spyOn(queue, 'pushIsolateAndClear');
  return { queue, spyPush, spyIsolate };
}

function waitForSteerWork() {
  return new Promise<void>((resolve) => setImmediate(resolve));
}

describe('registerPermissionModeMessageQueueBinding (in-flight steer)', () => {
  it('preserves native command syntax and resolves selections without consuming replay context', async () => {
    const { session, emitUserMessage, setMetadataSnapshot } = createSessionHarness();
    const { queue } = createQueue();
    setMetadataSnapshot({ replaySeedV1: {
      v: 1, seedText: 'SEED', sourceSessionId: 'parent', sourceCutoffSeqInclusive: 3, createdAtMs: 123,
    } });
    const delivered: unknown[] = [];
    registerPermissionModeMessageQueueBinding({
      session,
      queue,
      getCurrentPermissionMode: () => 'default',
      setCurrentPermissionMode: () => {},
      inFlightSteer: {
        isTurnInFlight: () => true,
        supportsInFlightSteer: () => true,
        isProviderNativeCommand: async (text) => text.startsWith('/project'),
        listSkills: async () => ({ supported: true, skills: [{ id: 'review', name: 'review', path: '/skills/review/SKILL.md', origin: 'opencode_native' }] }),
        steerText: async (text, options, callbacks) => {
          delivered.push({ text, options });
          callbacks?.onProviderPromptAccepted?.();
        },
      },
    });
    await emitUserMessage({
      content: { text: '/project $review' }, localId: 'native-command-steer',
      meta: { happierStructuredInputV1: {
        v: 1, mentions: [{ kind: 'happier.skill', ref: 'skill:review', token: '$review', start: 9, end: 16 }],
      } },
    });
    expect(delivered).toEqual([{ text: '/project $review', options: expect.objectContaining({
      metadata: { happierStructuredInputV1: { v: 1, skillMentions: [expect.objectContaining({ name: 'review' })] } },
    }) }]);
    expect(session.getMetadataSnapshot().replaySeedV1.seedText).toBe('SEED');
  });

  it('resolves native skill references and preserves their metadata through in-flight dispatch', async () => {
    const { session, emitUserMessage } = createSessionHarness();
    const { queue } = createQueue();
    const delivered: unknown[] = [];
    registerPermissionModeMessageQueueBinding({
      session,
      queue,
      getCurrentPermissionMode: () => 'default',
      setCurrentPermissionMode: () => {},
      inFlightSteer: {
        isTurnInFlight: () => true,
        supportsInFlightSteer: () => true,
        listSkills: async () => ({ supported: true, skills: [{ id: 'review', name: 'review', path: '/skills/review/SKILL.md', origin: 'opencode_native' }] }),
        steerText: async (text, options) => {
          delivered.push({ text, options });
        },
      },
    });
    await emitUserMessage({
      content: { text: 'Use $review' },
      localId: 'native-skill-steer',
      meta: { happierStructuredInputV1: {
        v: 1,
        mentions: [{ kind: 'happier.skill', ref: 'skill:review', token: '$review', start: 4, end: 11 }],
      } },
    });
    expect(delivered).toEqual([{ text: 'Use $review', options: expect.objectContaining({
      localId: 'native-skill-steer',
      metadata: { happierStructuredInputV1: {
        v: 1,
        skillMentions: [expect.objectContaining({ name: 'review', path: '/skills/review/SKILL.md' })],
      } },
    }) }]);
    expect(queue.size()).toBe(0);
  });

  it('keeps an unresolved native selection queued instead of accepting a text-only steer', async () => {
    const { session, emitUserMessage } = createSessionHarness();
    const { queue } = createQueue();
    const delivered: string[] = [];
    const meta = { happierStructuredInputV1: {
      v: 1,
      mentions: [{ kind: 'happier.skill', ref: 'skill:removed', token: '$removed', start: 4, end: 12 }],
    } };
    registerPermissionModeMessageQueueBinding({
      session,
      queue,
      getCurrentPermissionMode: () => 'default',
      setCurrentPermissionMode: () => {},
      inFlightSteer: {
        isTurnInFlight: () => true,
        supportsInFlightSteer: () => true,
        listSkills: async () => ({ supported: true, skills: [] }),
        steerText: async (text) => { delivered.push(text); },
      },
    });
    await emitUserMessage({ content: { text: 'Use $removed' }, localId: 'unresolved-steer', meta });
    expect(delivered).toEqual([]);
    expect(await queue.waitForMessagesAndGetAsString()).toMatchObject({ message: { text: 'Use $removed' }, providerPromptMeta: meta });
  });

  it("queues the agent's own sign-in command for the prompt loop instead of steering it", async () => {
    const { session, emitUserMessage } = createSessionHarness();
    const { queue, spyPush } = createQueue();
    const steerText = vi.fn(async () => {});

    registerPermissionModeMessageQueueBinding({
      session,
      queue,
      getCurrentPermissionMode: () => 'default',
      setCurrentPermissionMode: () => {},
      inFlightSteer: {
        isTurnInFlight: () => true,
        supportsInFlightSteer: () => true,
        isLocallyAnsweredCommand: (text) => describeProviderAccountSlashCommand('agy', text, 'Antigravity') !== null,
        steerText,
      },
    });

    await emitUserMessage({ content: { text: '/logout' }, localId: 'logout', meta: {} });
    await waitForSteerWork();

    expect(steerText).not.toHaveBeenCalled();
    expect(spyPush).toHaveBeenCalledWith(expect.objectContaining({ text: '/logout' }), { permissionMode: 'default' }, expect.anything());
  });

  it('executes a claimed send action by queueing without steering an active turn', async () => {
    const { session, emitUserMessage } = createSessionHarness();
    const { queue, spyPush } = createQueue();
    const steerText = vi.fn(async () => {});

    registerPermissionModeMessageQueueBinding({
      session,
      queue,
      getCurrentPermissionMode: () => 'default',
      setCurrentPermissionMode: () => {},
      inFlightSteer: {
        isTurnInFlight: () => true,
        supportsInFlightSteer: () => true,
        steerText,
        cancelActiveTurn: vi.fn(async () => {}),
      },
    });

    await expect(Promise.resolve(emitUserMessage(
      { content: { text: 'send after the active turn' }, localId: 'pending-send', meta: {} },
      { seq: 10, providerAcceptancePending: true, pendingProviderAction: 'send' },
    ))).resolves.toBeUndefined();

    expect(steerText).not.toHaveBeenCalled();
    expect(spyPush).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'send after the active turn', localId: 'pending-send' }),
      { permissionMode: 'default' },
      {
        userMessageSeq: null,
        userMessageLocalId: 'pending-send',
        userMessageLocalIds: ['pending-send'],
        providerAcceptancePending: true,
        pendingProviderAction: 'send',
        providerPromptMeta: {},
      },
    );
  });

  it('re-enters after a claimed send is consumed and preserves the next claimed row identity', async () => {
    const { session, emitUserMessage } = createSessionHarness();
    const { queue } = createQueue();

    registerPermissionModeMessageQueueBinding({
      session,
      queue,
      getCurrentPermissionMode: () => 'default',
      setCurrentPermissionMode: () => {},
      inFlightSteer: {
        isTurnInFlight: () => false,
        supportsInFlightSteer: () => true,
        steerText: vi.fn(async () => {}),
        cancelActiveTurn: vi.fn(async () => {}),
      },
    });

    emitUserMessage(
      { content: { text: 'first claimed send' }, localId: 'pending-send-first', meta: {} },
      { seq: 10, providerAcceptancePending: true, pendingProviderAction: 'send' },
    );
    await expect(queue.waitForMessagesAndGetAsString()).resolves.toMatchObject({
      message: expect.objectContaining({ text: 'first claimed send', localId: 'pending-send-first' }),
      userMessageLocalIds: ['pending-send-first'],
      pendingProviderAction: 'send',
    });

    emitUserMessage(
      { content: { text: 'second claimed send' }, localId: 'pending-send-second', meta: {} },
      { seq: 11, providerAcceptancePending: true, pendingProviderAction: 'send' },
    );
    await expect(queue.waitForMessagesAndGetAsString()).resolves.toMatchObject({
      message: expect.objectContaining({ text: 'second claimed send', localId: 'pending-send-second' }),
      userMessageLocalIds: ['pending-send-second'],
      pendingProviderAction: 'send',
    });
  });

  it('blocks a claimed steer action when steering fails and never falls back to the queue', async () => {
    const { session, emitUserMessage } = createSessionHarness();
    const { queue, spyPush } = createQueue();
    const steerText = vi.fn(async () => {
      throw new Error('steer window closed');
    });

    registerPermissionModeMessageQueueBinding({
      session,
      queue,
      getCurrentPermissionMode: () => 'default',
      setCurrentPermissionMode: () => {},
      inFlightSteer: {
        isTurnInFlight: () => true,
        supportsInFlightSteer: () => true,
        steerText,
        cancelActiveTurn: vi.fn(async () => {}),
      },
    });

    emitUserMessage(
      { content: { text: 'must steer' }, localId: 'pending-steer', meta: {} },
      { seq: 11, providerAcceptancePending: true, pendingProviderAction: 'steer' },
    );
    await waitForSteerWork();
    await waitForSteerWork();

    expect(spyPush).not.toHaveBeenCalled();
    expect(session.blockPendingMessageDelivery).toHaveBeenCalledWith({
      localIds: ['pending-steer'],
      reason: 'steering_unavailable',
    });
  });

  it.each(['idle', 'unsupported', 'ended_before_dispatch', 'conditional_ended_before_dispatch'] as const)('queues a non-interrupting steer when live steering is unavailable (%s)', async (state) => {
    let active = state !== 'idle';
    const { session, emitUserMessage } = createSessionHarness();
    const { queue } = createQueue();
    const steerText = vi.fn(async () => {});

    registerPermissionModeMessageQueueBinding({
      session,
      queue,
      getCurrentPermissionMode: () => 'default',
      setCurrentPermissionMode: () => {},
      inFlightSteer: {
        isTurnInFlight: () => active,
        supportsInFlightSteer: () => state !== 'unsupported',
        steerText,
      },
    });

    emitUserMessage(
      { content: { text: 'non-interrupting steer' }, localId: 'pending-explicit-steer', meta: {} },
      { seq: 12, providerAcceptancePending: true, pendingProviderAction: 'steer',
        pendingRequestedAction: { v: 1, kind: state === 'conditional_ended_before_dispatch' ? 'steer_if_active' : 'steer_now' } },
    );
    if (state.endsWith('ended_before_dispatch')) active = false;
    await waitForSteerWork();

    expect(steerText).not.toHaveBeenCalled();
    if (state === 'conditional_ended_before_dispatch') {
      expect(queue.size()).toBe(0);
      expect(session.blockPendingMessageDelivery).toHaveBeenCalledWith({
        localIds: ['pending-explicit-steer'], reason: 'steering_unavailable', providerEffect: 'none',
      });
      return;
    }
    expect(queue.size()).toBe(1);
    const next = await queue.waitForMessagesAndGetAsString();
    expect(next).toMatchObject({
      message: { text: 'non-interrupting steer', localId: 'pending-explicit-steer' },
      userMessageLocalIds: ['pending-explicit-steer'],
      providerAcceptancePending: true,
      pendingProviderAction: 'send',
      pendingRequestedAction: { v: 1, kind: 'steer_now' },
    });
    expect(session.blockPendingMessageDelivery).not.toHaveBeenCalled();
  });

  it('executes a claimed interrupt_and_send action by cancelling before queueing the send', async () => {
    const { session, emitUserMessage } = createSessionHarness();
    const { queue, spyPush } = createQueue();
    const calls: string[] = [];
    let releaseCancel: () => void = () => {};
    const cancelGate = new Promise<void>((resolve) => { releaseCancel = resolve; });
    const cancelActiveTurn = vi.fn(async () => {
      calls.push('cancel');
      await cancelGate;
    });
    spyPush.mockImplementation(() => {
      calls.push('queue');
    });

    registerPermissionModeMessageQueueBinding({
      session,
      queue,
      getCurrentPermissionMode: () => 'default',
      setCurrentPermissionMode: () => {},
      inFlightSteer: {
        isTurnInFlight: () => true,
        supportsInFlightSteer: () => true,
        steerText: vi.fn(async () => {}),
        cancelActiveTurn,
      },
    });

    const delivery = Promise.resolve(emitUserMessage(
      { content: { text: 'replace active turn' }, localId: 'pending-interrupt', meta: {} },
      { seq: 12, providerAcceptancePending: true, pendingProviderAction: 'interrupt_and_send' },
    ));
    let deliverySettled = false;
    void delivery.then(() => { deliverySettled = true; });
    await waitForSteerWork();

    expect(deliverySettled).toBe(false);
    expect(calls).toEqual(['cancel']);
    expect(spyPush).not.toHaveBeenCalled();

    releaseCancel();
    await delivery;

    expect(calls).toEqual(['cancel', 'queue']);
    expect(spyPush).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'replace active turn', localId: 'pending-interrupt' }),
      { permissionMode: 'default' },
      expect.objectContaining({
        providerAcceptancePending: true,
        pendingProviderAction: 'send',
      }),
    );
  });

  it('blocks a claimed interrupt_and_send when cancellation fails without queueing or steering', async () => {
    const { session, emitUserMessage } = createSessionHarness();
    const { queue, spyPush } = createQueue();
    const steerText = vi.fn(async () => {});
    const cancelActiveTurn = vi.fn(async () => {
      throw new Error('turn cancellation failed');
    });

    registerPermissionModeMessageQueueBinding({
      session,
      queue,
      getCurrentPermissionMode: () => 'default',
      setCurrentPermissionMode: () => {},
      inFlightSteer: {
        isTurnInFlight: () => true,
        supportsInFlightSteer: () => true,
        steerText,
        cancelActiveTurn,
      },
    });

    emitUserMessage(
      { content: { text: 'replace active turn' }, localId: 'pending-interrupt-failed', meta: {} },
      { seq: 13, providerAcceptancePending: true, pendingProviderAction: 'interrupt_and_send' },
    );
    await waitForSteerWork();
    await waitForSteerWork();

    expect(cancelActiveTurn).toHaveBeenCalledTimes(1);
    expect(steerText).not.toHaveBeenCalled();
    expect(spyPush).not.toHaveBeenCalled();
    expect(session.blockPendingMessageDelivery).toHaveBeenCalledWith({
      localIds: ['pending-interrupt-failed'],
      reason: 'provider_rejected_before_acceptance',
    });
  });

  it('queues messages normally when no steer controller is provided', async () => {
    const { session, emitUserMessage } = createSessionHarness();
    const { queue, spyPush } = createQueue();

    registerPermissionModeMessageQueueBinding({
      session,
      queue,
      getCurrentPermissionMode: () => 'default',
      setCurrentPermissionMode: () => {},
    });

    emitUserMessage({ content: { text: 'hello' }, meta: {} });
    expect(spyPush).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'hello', localId: null }),
      { permissionMode: 'default' },
      { userMessageSeq: null, userMessageLocalId: null, userMessageLocalIds: null, providerPromptMeta: {} },
    );
  });

  it('steers a message during an in-flight turn and does not queue it when steer succeeds', async () => {
    const { session, emitUserMessage } = createSessionHarness();
    const { queue, spyPush } = createQueue();

    let releaseSteer: () => void = () => {};
    const steerGate = new Promise<void>((resolve) => { releaseSteer = resolve; });
    const steerText = vi.fn(async () => { await steerGate; });
    const isTurnInFlight = vi.fn(() => true);
    const supportsInFlightSteer = vi.fn(() => true);

    registerPermissionModeMessageQueueBinding({
      session,
      queue,
      getCurrentPermissionMode: () => 'default',
      setCurrentPermissionMode: () => {},
      inFlightSteer: {
        isTurnInFlight,
        supportsInFlightSteer,
        steerText,
      },
    } as any);

    const delivery = Promise.resolve(emitUserMessage({ content: { text: 'steer me' }, meta: {} }));
    let deliverySettled = false;
    void delivery.then(() => { deliverySettled = true; });
    await waitForSteerWork();

    expect(steerText).toHaveBeenCalledWith('steer me');
    expect(deliverySettled).toBe(false);
    expect(spyPush).not.toHaveBeenCalled();

    releaseSteer();
    await delivery;
    expect(deliverySettled).toBe(true);
  });

  it('steers the tagged execution-run notification text', async () => {
    const { session, emitUserMessage } = createSessionHarness();
    const { queue, spyPush, spyIsolate } = createQueue();
    const steerText = vi.fn(async () => {});

    registerPermissionModeMessageQueueBinding({
      session,
      queue,
      getCurrentPermissionMode: () => 'default',
      setCurrentPermissionMode: () => {},
      inFlightSteer: {
        isTurnInFlight: () => true,
        supportsInFlightSteer: () => true,
        steerText,
      },
    } as any);

    emitUserMessage(
      {
        content: {
          text: [
            '<happier_execution_run_notification>',
            'This is an automated background-run notification from Happier, not a user message.',
            'Run ID: run_1',
            'Status: succeeded',
            '',
            'Final result:',
            'Reviewed the change.',
            '</happier_execution_run_notification>',
          ].join('\n'),
        },
        localId: 'execution-run-completion',
        meta: {
          happierStructuredInputV1: {
            v: 1,
            executionRunCompletion: {
              v: 1,
              runId: 'run_1',
              status: 'succeeded',
              finishedAtMs: 42,
              canInspect: true,
              summary: 'Reviewed the change.',
            },
          },
        },
      },
      { seq: 11, providerAcceptancePending: true, pendingProviderAction: 'steer' },
    );
    await waitForSteerWork();

    expect(steerText).toHaveBeenCalledWith(
      [
        '<happier_execution_run_notification>',
        'This is an automated background-run notification from Happier, not a user message.',
        'Run ID: run_1',
        'Status: succeeded',
        '',
        'Final result:',
        'Reviewed the change.',
        '</happier_execution_run_notification>',
      ].join('\n'),
      expect.objectContaining({ localId: 'execution-run-completion', localIds: ['execution-run-completion'] }),
    );
    expect(spyPush).not.toHaveBeenCalled();
    expect(spyIsolate).not.toHaveBeenCalled();
  });

  it('carries localId and committed seq identity when steering in-flight', async () => {
    const { session, emitUserMessage } = createSessionHarness();
    const { queue, spyPush } = createQueue();

    (session as any).getCommittedUserMessageSeq = vi.fn((localId: string) => (localId === ' local-42\n' ? 42 : null));

    const steerText = vi.fn(async () => {});

    registerPermissionModeMessageQueueBinding({
      session: session as any,
      queue,
      getCurrentPermissionMode: () => 'default',
      setCurrentPermissionMode: () => {},
      inFlightSteer: {
        isTurnInFlight: () => true,
        supportsInFlightSteer: () => true,
        steerText,
      },
    } as any);

    emitUserMessage({ content: { text: 'steer with identity' }, localId: ' local-42\n', meta: {} });
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(steerText).toHaveBeenCalledWith('steer with identity', {
      localId: ' local-42\n',
      localIds: [' local-42\n'],
      userMessageSeq: 42,
      userMessageSeqs: [42],
    });
    expect(spyPush).not.toHaveBeenCalled();
  });

  it('prefixes replaySeedV1 when steering and consumes it only after exact provider acceptance', async () => {
    const { session, emitUserMessage, setMetadataSnapshot } = createSessionHarness();
    const { queue, spyPush } = createQueue();

    setMetadataSnapshot({
      replaySeedV1: {
        v: 1,
        seedText: 'SEED',
        sourceSessionId: 'sess_parent',
        sourceCutoffSeqInclusive: 3,
        createdAtMs: 123,
      },
    });

    let acceptProviderPrompt: (() => void) | undefined;
    const steerText = vi.fn(async (
      _text: string,
      _identity: unknown,
      callbacks?: { onProviderPromptAccepted?: () => void },
    ) => {
      acceptProviderPrompt = callbacks?.onProviderPromptAccepted;
    });

    registerPermissionModeMessageQueueBinding({
      session: session as any,
      queue,
      getCurrentPermissionMode: () => 'default',
      setCurrentPermissionMode: () => {},
      inFlightSteer: {
        isTurnInFlight: () => true,
        supportsInFlightSteer: () => true,
        steerText,
      },
    } as any);

    emitUserMessage({ content: { text: 'steer me' }, localId: 'local-1', meta: {} });
    await new Promise<void>((resolve) => setImmediate(resolve));
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(steerText).toHaveBeenCalledWith(
      'SEED\n\nsteer me',
      {
        localId: 'local-1',
        localIds: ['local-1'],
      },
      expect.objectContaining({ onProviderPromptAccepted: expect.any(Function) }),
    );
    expect(spyPush).not.toHaveBeenCalled();

    expect(session.getMetadataSnapshot()?.replaySeedV1?.seedText).toBe('SEED');

    acceptProviderPrompt?.();
    await vi.waitFor(() => {
      expect(session.getMetadataSnapshot()?.replaySeedV1?.seedText).toBe('');
    });
    const finalMeta = session.getMetadataSnapshot();
    expect(finalMeta?.replaySeedV1?.seedText).toBe('');
    expect(finalMeta?.replaySeedV1?.appliedToLocalId).toBe('local-1');
  });

  it('settles an accepted steer against its original Session after the queue binding moves', async () => {
    const first = createSessionHarness();
    const second = createSessionHarness();
    const { queue } = createQueue();
    first.setMetadataSnapshot({
      replaySeedV1: {
        v: 1,
        seedText: 'SEED',
        sourceSessionId: 'sess_parent',
        sourceCutoffSeqInclusive: 3,
        createdAtMs: 123,
      },
    });
    let acceptFirstPrompt: (() => void) | undefined;
    const binding = registerPermissionModeMessageQueueBinding({
      session: first.session as any,
      queue,
      getCurrentPermissionMode: () => 'default',
      setCurrentPermissionMode: () => {},
      inFlightSteer: {
        isTurnInFlight: () => true,
        supportsInFlightSteer: () => true,
        steerText: vi.fn(async (
          _text: string,
          _identity: unknown,
          callbacks?: { onProviderPromptAccepted?: () => void },
        ) => {
          acceptFirstPrompt = callbacks?.onProviderPromptAccepted;
        }),
      },
    } as any);

    first.emitUserMessage({ content: { text: 'steer me' }, localId: 'local-old-session', meta: {} });
    await vi.waitFor(() => expect(acceptFirstPrompt).toBeTypeOf('function'));

    binding.bindSession(second.session);
    acceptFirstPrompt?.();
    await vi.waitFor(() => {
      expect(first.session.getMetadataSnapshot()?.replaySeedV1?.seedText).toBe('');
    });
    expect(first.session.getMetadataSnapshot()?.replaySeedV1?.appliedToLocalId).toBe(
      'local-old-session',
    );
  });

  it('keeps delayed acceptance correlated to its steer and drains it before the following prompt', async () => {
    const { session, emitUserMessage, setMetadataSnapshot } = createSessionHarness();
    const { queue } = createQueue();

    setMetadataSnapshot({
      replaySeedV1: {
        v: 1,
        seedText: 'SEED',
        sourceSessionId: 'sess_parent',
        sourceCutoffSeqInclusive: 3,
        createdAtMs: 123,
      },
    });

    const acceptProviderPrompt: Array<(() => void) | undefined> = [];
    const steeredTexts: string[] = [];
    const steerText = vi.fn(async (
      text: string,
      _identity: unknown,
      callbacks?: { onProviderPromptAccepted?: () => void },
    ) => {
      steeredTexts.push(text);
      acceptProviderPrompt.push(callbacks?.onProviderPromptAccepted);
    });

    registerPermissionModeMessageQueueBinding({
      session: session as any,
      queue,
      getCurrentPermissionMode: () => 'default',
      setCurrentPermissionMode: () => {},
      inFlightSteer: {
        isTurnInFlight: () => true,
        supportsInFlightSteer: () => true,
        steerText,
      },
    } as any);

    emitUserMessage({ content: { text: 'first' }, localId: 'local-1', meta: {} });
    await vi.waitFor(() => expect(steeredTexts).toHaveLength(1));

    emitUserMessage({ content: { text: 'second' }, localId: 'local-2', meta: {} });
    await vi.waitFor(() => expect(steeredTexts).toHaveLength(2));

    // The first provider ACK may arrive after the transport has already accepted the second
    // steer. It must retire the first steer identity, never whichever settler was bound last.
    acceptProviderPrompt[0]?.();
    emitUserMessage({ content: { text: 'third' }, localId: 'local-3', meta: {} });

    await vi.waitFor(() => expect(steeredTexts).toHaveLength(3));
    expect(steeredTexts[0]).toBe('SEED\n\nfirst');
    expect(steeredTexts[1]).toBe('SEED\n\nsecond');
    expect(steeredTexts[2]).toBe('third');
    expect(session.getMetadataSnapshot()?.replaySeedV1).toMatchObject({
      seedText: '',
      appliedToLocalId: 'local-1',
    });
  });

  it('carries session references and sender provenance on steered text, not only on send', async () => {
    // The seam, not the block: this path hands `message.meta` to the prompt-finalization owner.
    // Without that, `@session` would work on send and silently vanish on an in-flight steer —
    // the exact asymmetry D-21's "identically on send and steer" exists to forbid.
    const { session, emitUserMessage } = createSessionHarness();
    const { queue, spyPush } = createQueue();
    const steerText = vi.fn(async (_text: string) => {});

    registerPermissionModeMessageQueueBinding({
      session: session as any,
      queue,
      getCurrentPermissionMode: () => 'default',
      setCurrentPermissionMode: () => {},
      inFlightSteer: {
        isTurnInFlight: () => true,
        supportsInFlightSteer: () => true,
        steerText,
      },
    } as any);

    emitUserMessage({
      content: { text: 'compare with @session:peer-abc123' },
      localId: 'local-1',
      meta: {
        happierProvenanceV1: { v: 1, kind: 'happierSession', sourceSessionId: 'sess-sender', via: 'mcp' },
        happierStructuredInputV1: {
          v: 1,
          mentions: [{
            kind: 'happier.session',
            ref: 'session:sess-referenced',
            token: '@session:peer-abc123',
            start: 13,
            end: 33,
          }],
        },
      },
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    await new Promise<void>((resolve) => setImmediate(resolve));

    const steered = steerText.mock.calls[0]?.[0] as unknown as string;
    expect(steered).toContain('compare with @session:peer-abc123');
    expect(steered).toContain('<happier_session_reference>');
    expect(steered).toContain('sess-referenced');
    expect(steered).toContain('source_session_id="sess-sender"');
    expect(steered).toContain('source_via="mcp"');
    expect(spyPush).not.toHaveBeenCalled();
  });

  it('falls back to queueing when steering fails', async () => {
    const { session, emitUserMessage } = createSessionHarness();
    const { queue, spyPush } = createQueue();

    const steerText = vi.fn(async () => {
      throw new Error('steer failed');
    });

    registerPermissionModeMessageQueueBinding({
      session,
      queue,
      getCurrentPermissionMode: () => 'default',
      setCurrentPermissionMode: () => {},
      inFlightSteer: {
        isTurnInFlight: () => true,
        supportsInFlightSteer: () => true,
        steerText,
      },
    } as any);

    emitUserMessage({ content: { text: 'queue me' }, meta: {} });
    await new Promise<void>((resolve) => setImmediate(resolve));
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(spyPush).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'queue me', localId: null }),
      { permissionMode: 'default' },
      { userMessageSeq: null, userMessageLocalId: null, userMessageLocalIds: null, providerPromptMeta: {} },
    );
  });

  it('preserves localId and committed seq identity when a steer falls back to the queue', async () => {
    const { session, emitUserMessage } = createSessionHarness();
    const { queue, spyPush } = createQueue();

    (session as any).getCommittedUserMessageSeq = vi.fn((localId: string) => (localId === 'local-43' ? 43 : null));

    const steerText = vi.fn(async () => {
      throw new Error('steer failed');
    });

    registerPermissionModeMessageQueueBinding({
      session: session as any,
      queue,
      getCurrentPermissionMode: () => 'default',
      setCurrentPermissionMode: () => {},
      inFlightSteer: {
        isTurnInFlight: () => true,
        supportsInFlightSteer: () => true,
        steerText,
      },
    } as any);

    emitUserMessage({ content: { text: 'queue with identity' }, localId: 'local-43', meta: {} });
    await new Promise<void>((resolve) => setImmediate(resolve));
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(spyPush).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'queue with identity', localId: 'local-43' }),
      { permissionMode: 'default' },
      { userMessageSeq: 43, userMessageLocalId: 'local-43', userMessageLocalIds: ['local-43'], providerPromptMeta: {} },
    );
  });

  it('does not leak unhandledRejection when fallback queueing throws', async () => {
    const unhandled: unknown[] = [];
    const onUnhandledRejection = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandledRejection);
    try {
      const { session, emitUserMessage } = createSessionHarness();
      const { queue, spyPush } = createQueue();

      spyPush.mockImplementation(() => {
        throw new Error('queue push failed');
      });

      const steerText = vi.fn(async () => {
        throw new Error('steer failed');
      });

      registerPermissionModeMessageQueueBinding({
        session,
        queue,
        getCurrentPermissionMode: () => 'default',
        setCurrentPermissionMode: () => {},
        inFlightSteer: {
          isTurnInFlight: () => true,
          supportsInFlightSteer: () => true,
          steerText,
        },
      } as any);

      emitUserMessage({ content: { text: 'fallback should not crash' }, meta: {} });
      await new Promise<void>((resolve) => setImmediate(resolve));
      await new Promise<void>((resolve) => setImmediate(resolve));

      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandledRejection);
    }
  });

  it('serializes steering so multiple in-flight messages do not overlap', async () => {
    const { session, emitUserMessage } = createSessionHarness();
    const { queue, spyPush } = createQueue();

    let currentInFlight = 0;
    let maxInFlight = 0;
    let resolveFirstGate: () => void = () => {
      throw new Error('firstGate resolver not initialized');
    };
    const firstGate = new Promise<void>((resolve) => {
      resolveFirstGate = () => resolve();
    });

    const steerText = vi.fn(async (text: string) => {
      currentInFlight += 1;
      maxInFlight = Math.max(maxInFlight, currentInFlight);
      try {
        if (text === 'first') {
          await firstGate;
        }
        await Promise.resolve();
      } finally {
        currentInFlight -= 1;
      }
    });

    registerPermissionModeMessageQueueBinding({
      session,
      queue,
      getCurrentPermissionMode: () => 'default',
      setCurrentPermissionMode: () => {},
      inFlightSteer: {
        isTurnInFlight: () => true,
        supportsInFlightSteer: () => true,
        steerText,
      },
    } as any);

    emitUserMessage({ content: { text: 'first' }, meta: {} });
    emitUserMessage({ content: { text: 'second' }, meta: {} });

    // Drain the microtask queue rather than counting a fixed number of ticks: prompt
    // finalization sits between the emit and `steerText`, so a tick budget silently
    // measures ZERO steers in flight and would pass even if serialization were removed.
    await waitForSteerWork();
    // The first steer is parked on `firstGate`, so a serialized implementation has
    // exactly one in flight and the second has not started.
    expect(maxInFlight).toBe(1);
    expect(steerText).toHaveBeenCalledTimes(1);

    resolveFirstGate();
    await waitForSteerWork();
    await waitForSteerWork();

    expect(steerText).toHaveBeenCalledTimes(2);
    expect(maxInFlight).toBe(1);
    expect(spyPush).not.toHaveBeenCalled();
  });

  it('drops queued old-session steer work after bindSession swaps sessions', async () => {
    const oldSession = createSessionHarness();
    const newSession = createSessionHarness();
    const { queue, spyPush } = createQueue();

    let agentState: any = {};
    (oldSession.session as any).updateAgentState = (updater: (current: any) => any) => {
      agentState = updater(agentState);
    };

    let resolveFirstSteer: () => void = () => {
      throw new Error('first steer resolver not initialized');
    };
    let resolveFirstStarted: () => void = () => {
      throw new Error('first started resolver not initialized');
    };
    const firstSteerGate = new Promise<void>((resolve) => {
      resolveFirstSteer = resolve;
    });
    const firstStarted = new Promise<void>((resolve) => {
      resolveFirstStarted = resolve;
    });

    const steerText = vi.fn(async (text: string) => {
      if (text === 'first') {
        resolveFirstStarted();
        await firstSteerGate;
      }
    });

    const binding = registerPermissionModeMessageQueueBinding({
      session: oldSession.session,
      queue,
      getCurrentPermissionMode: () => 'default',
      setCurrentPermissionMode: () => {},
      inFlightSteer: {
        isTurnInFlight: () => true,
        supportsInFlightSteer: () => true,
        steerText,
      },
    } as any);

    oldSession.emitUserMessage({ content: { text: 'first' }, meta: {} });
    oldSession.emitUserMessage({ content: { text: 'second stale' }, meta: {} });
    await firstStarted;

    binding.bindSession(newSession.session);
    resolveFirstSteer();
    await waitForSteerWork();
    await waitForSteerWork();

    expect(steerText).toHaveBeenCalledTimes(1);
    expect(steerText).toHaveBeenCalledWith('first');
    expect(spyPush).not.toHaveBeenCalled();
    expect(agentState.capabilities?.inFlightSteerUnavailableReason).toBeUndefined();
  });

  it('does not steer when the message changes permission mode (it must be queued)', async () => {
    const { session, emitUserMessage } = createSessionHarness();
    const { queue, spyPush } = createQueue();

    const steerText = vi.fn(async () => {});

    registerPermissionModeMessageQueueBinding({
      session,
      queue,
      getCurrentPermissionMode: () => 'default',
      setCurrentPermissionMode: () => {},
      inFlightSteer: {
        isTurnInFlight: () => true,
        supportsInFlightSteer: () => true,
        steerText,
      },
    } as any);

    emitUserMessage({ content: { text: 'mode change' }, meta: { permissionMode: 'read-only' } });
    await Promise.resolve();

    expect(steerText).not.toHaveBeenCalled();
    expect(spyPush).toHaveBeenCalledWith(
      {
        text: 'mode change',
        localId: null,
      },
      { permissionMode: 'read-only' },
      { userMessageSeq: null, userMessageLocalId: null, userMessageLocalIds: null, providerPromptMeta: { permissionMode: 'read-only' } },
    );
  });

  it('does not steer /clear (it must be isolated+clearing)', async () => {
    const { session, emitUserMessage } = createSessionHarness();
    const { queue, spyPush, spyIsolate } = createQueue();

    const steerText = vi.fn(async () => {});

    registerPermissionModeMessageQueueBinding({
      session,
      queue,
      getCurrentPermissionMode: () => 'default',
      setCurrentPermissionMode: () => {},
      inFlightSteer: {
        isTurnInFlight: () => true,
        supportsInFlightSteer: () => true,
        steerText,
      },
    } as any);

    emitUserMessage({ content: { text: '/clear' }, meta: {} });
    await Promise.resolve();

    expect(steerText).not.toHaveBeenCalled();
    expect(spyPush).not.toHaveBeenCalled();
    expect(spyIsolate).toHaveBeenCalledWith(
      expect.objectContaining({ text: '/clear', localId: null }),
      { permissionMode: 'default' },
      { userMessageSeq: null, userMessageLocalId: null, userMessageLocalIds: null, providerPromptMeta: {} },
    );
  });

  it('does not steer /compact (it must be handled by the main loop)', async () => {
    const { session, emitUserMessage } = createSessionHarness();
    const { queue, spyPush, spyIsolate } = createQueue();

    const steerText = vi.fn(async () => {});

    registerPermissionModeMessageQueueBinding({
      session,
      queue,
      getCurrentPermissionMode: () => 'default',
      setCurrentPermissionMode: () => {},
      inFlightSteer: {
        isTurnInFlight: () => true,
        supportsInFlightSteer: () => true,
        steerText,
      },
    } as any);

    emitUserMessage({ content: { text: '/compact' }, meta: {} });
    await Promise.resolve();

    expect(steerText).not.toHaveBeenCalled();
    expect(spyIsolate).not.toHaveBeenCalled();
    expect(spyPush).toHaveBeenCalledWith(
      expect.objectContaining({ text: '/compact', localId: null }),
      { permissionMode: 'default' },
      { userMessageSeq: null, userMessageLocalId: null, userMessageLocalIds: null, providerPromptMeta: {} },
    );
  });

  it('steers non-Happier slash prompts through the shared payload policy', async () => {
    const { session, emitUserMessage } = createSessionHarness();
    const { queue, spyPush } = createQueue();

    const steerText = vi.fn(async () => {});

    registerPermissionModeMessageQueueBinding({
      session,
      queue,
      getCurrentPermissionMode: () => 'default',
      setCurrentPermissionMode: () => {},
      inFlightSteer: {
        isTurnInFlight: () => true,
        supportsInFlightSteer: () => true,
        steerText,
      },
    } as any);

    emitUserMessage({ content: { text: '/model' }, meta: {} });
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(steerText).toHaveBeenCalledWith('/model');
    expect(spyPush).not.toHaveBeenCalled();
  });
});

describe('registerPermissionModeMessageQueueBinding (in-flight config-delta apply, lane Q)', () => {
  it('applies the permission-mode delta in-flight then steers the text when the controller supports it', async () => {
    const { session, emitUserMessage } = createSessionHarness();
    const { queue, spyPush } = createQueue();

    const calls: string[] = [];
    const steerText = vi.fn(async () => {
      calls.push('steerText');
    });
    const applyConfigDeltaInFlight = vi.fn(async (delta: { permissionMode: string }) => {
      calls.push(`applyConfig:${delta.permissionMode}`);
      return { status: 'applied' } as const;
    });

    registerPermissionModeMessageQueueBinding({
      session,
      queue,
      getCurrentPermissionMode: () => 'default',
      setCurrentPermissionMode: () => {},
      inFlightSteer: {
        isTurnInFlight: () => true,
        supportsInFlightSteer: () => true,
        steerText,
        applyConfigDeltaInFlight,
      },
    } as any);

    emitUserMessage({ content: { text: 'mode change steer' }, meta: { permissionMode: 'read-only' } });
    await new Promise<void>((resolve) => setImmediate(resolve));
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(calls).toEqual(['applyConfig:read-only', 'steerText']);
    expect(steerText).toHaveBeenCalledWith('mode change steer', { metadata: { permissionMode: 'read-only' } });
    expect(spyPush).not.toHaveBeenCalled();
  });

  it('steers the text when the config apply reports scheduled_in_turn', async () => {
    const { session, emitUserMessage } = createSessionHarness();
    const { queue, spyPush } = createQueue();

    const steerText = vi.fn(async () => {});

    registerPermissionModeMessageQueueBinding({
      session,
      queue,
      getCurrentPermissionMode: () => 'default',
      setCurrentPermissionMode: () => {},
      inFlightSteer: {
        isTurnInFlight: () => true,
        supportsInFlightSteer: () => true,
        steerText,
        applyConfigDeltaInFlight: vi.fn(async () => ({ status: 'scheduled_in_turn' } as const)),
      },
    } as any);

    emitUserMessage({ content: { text: 'scheduled mode steer' }, meta: { permissionMode: 'read-only' } });
    await new Promise<void>((resolve) => setImmediate(resolve));
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(steerText).toHaveBeenCalledWith('scheduled mode steer', { metadata: { permissionMode: 'read-only' } });
    expect(spyPush).not.toHaveBeenCalled();
  });

  it('falls back to the queue (legacy behavior) when the config apply reports unsupported', async () => {
    const { session, emitUserMessage } = createSessionHarness();
    let agentState: any = {};
    (session as any).updateAgentState = (updater: (current: any) => any) => {
      agentState = updater(agentState);
    };
    const { queue, spyPush } = createQueue();

    const steerText = vi.fn(async () => {});

    registerPermissionModeMessageQueueBinding({
      session: session as any,
      queue,
      getCurrentPermissionMode: () => 'default',
      setCurrentPermissionMode: () => {},
      inFlightSteer: {
        isTurnInFlight: () => true,
        supportsInFlightSteer: () => true,
        steerText,
        applyConfigDeltaInFlight: vi.fn(async () => ({ status: 'unsupported', reason: 'no_window' } as const)),
      },
    } as any);

    emitUserMessage({ content: { text: 'mode change' }, meta: { permissionMode: 'read-only' } });
    await new Promise<void>((resolve) => setImmediate(resolve));
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(steerText).not.toHaveBeenCalled();
    expect(spyPush).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'mode change' }),
      { permissionMode: 'read-only' },
      { userMessageSeq: null, userMessageLocalId: null, userMessageLocalIds: null, providerPromptMeta: { permissionMode: 'read-only' } },
    );
    // Not a bounce: the steer was never accepted, so no unsafe_window corrective publish.
    expect(agentState.capabilities?.inFlightSteerUnavailableReason).toBeUndefined();
  });

  it('does not queue old-session config fallback after bindSession swaps sessions', async () => {
    const oldSession = createSessionHarness();
    const newSession = createSessionHarness();
    const { queue, spyPush } = createQueue();

    let agentState: any = {};
    (oldSession.session as any).updateAgentState = (updater: (current: any) => any) => {
      agentState = updater(agentState);
    };

    let resolveConfigApply: () => void = () => {
      throw new Error('config apply resolver not initialized');
    };
    let resolveConfigStarted: () => void = () => {
      throw new Error('config started resolver not initialized');
    };
    const configApplyGate = new Promise<void>((resolve) => {
      resolveConfigApply = resolve;
    });
    const configStarted = new Promise<void>((resolve) => {
      resolveConfigStarted = resolve;
    });

    const applyConfigDeltaInFlight = vi.fn(async () => {
      resolveConfigStarted();
      await configApplyGate;
      return { status: 'unsupported', reason: 'stale_after_rebind' } as const;
    });
    const steerText = vi.fn(async () => {});

    const binding = registerPermissionModeMessageQueueBinding({
      session: oldSession.session as any,
      queue,
      getCurrentPermissionMode: () => 'default',
      setCurrentPermissionMode: () => {},
      inFlightSteer: {
        isTurnInFlight: () => true,
        supportsInFlightSteer: () => true,
        steerText,
        applyConfigDeltaInFlight,
      },
    } as any);

    oldSession.emitUserMessage({ content: { text: 'mode stale' }, meta: { permissionMode: 'read-only' } });
    await configStarted;

    binding.bindSession(newSession.session);
    resolveConfigApply();
    await waitForSteerWork();
    await waitForSteerWork();

    expect(applyConfigDeltaInFlight).toHaveBeenCalledTimes(1);
    expect(steerText).not.toHaveBeenCalled();
    expect(spyPush).not.toHaveBeenCalled();
    expect(agentState.capabilities?.inFlightSteerUnavailableReason).toBeUndefined();
  });

  it('falls back to the queue when the config apply throws', async () => {
    const { session, emitUserMessage } = createSessionHarness();
    const { queue, spyPush } = createQueue();

    const steerText = vi.fn(async () => {});

    registerPermissionModeMessageQueueBinding({
      session,
      queue,
      getCurrentPermissionMode: () => 'default',
      setCurrentPermissionMode: () => {},
      inFlightSteer: {
        isTurnInFlight: () => true,
        supportsInFlightSteer: () => true,
        steerText,
        applyConfigDeltaInFlight: vi.fn(async () => {
          throw new Error('apply transport failed');
        }),
      },
    } as any);

    emitUserMessage({ content: { text: 'mode change' }, meta: { permissionMode: 'read-only' } });
    await new Promise<void>((resolve) => setImmediate(resolve));
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(steerText).not.toHaveBeenCalled();
    expect(spyPush).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'mode change' }),
      { permissionMode: 'read-only' },
      { userMessageSeq: null, userMessageLocalId: null, userMessageLocalIds: null, providerPromptMeta: { permissionMode: 'read-only' } },
    );
  });

  it('never routes special commands through the config-apply capability', async () => {
    const { session, emitUserMessage } = createSessionHarness();
    const { queue, spyIsolate } = createQueue();

    const steerText = vi.fn(async () => {});
    const applyConfigDeltaInFlight = vi.fn(async () => ({ status: 'applied' } as const));

    registerPermissionModeMessageQueueBinding({
      session,
      queue,
      getCurrentPermissionMode: () => 'default',
      setCurrentPermissionMode: () => {},
      inFlightSteer: {
        isTurnInFlight: () => true,
        supportsInFlightSteer: () => true,
        steerText,
        applyConfigDeltaInFlight,
      },
    } as any);

    emitUserMessage({ content: { text: '/clear' }, meta: { permissionMode: 'read-only' } });
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(applyConfigDeltaInFlight).not.toHaveBeenCalled();
    expect(steerText).not.toHaveBeenCalled();
    expect(spyIsolate).toHaveBeenCalled();
  });

  it('does not call the capability for messages without a mode change', async () => {
    const { session, emitUserMessage } = createSessionHarness();
    const { queue, spyPush } = createQueue();

    const steerText = vi.fn(async () => {});
    const applyConfigDeltaInFlight = vi.fn(async () => ({ status: 'applied' } as const));

    registerPermissionModeMessageQueueBinding({
      session,
      queue,
      getCurrentPermissionMode: () => 'default',
      setCurrentPermissionMode: () => {},
      inFlightSteer: {
        isTurnInFlight: () => true,
        supportsInFlightSteer: () => true,
        steerText,
        applyConfigDeltaInFlight,
      },
    } as any);

    emitUserMessage({ content: { text: 'plain steer' }, meta: {} });
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(applyConfigDeltaInFlight).not.toHaveBeenCalled();
    expect(steerText).toHaveBeenCalledWith('plain steer');
    expect(spyPush).not.toHaveBeenCalled();
  });
});

describe('registerPermissionModeMessageQueueBinding (steer-bounce corrective publish, lane P)', () => {
  it('publishes unsafe_window to agentState when a steer the runner accepted bounces back to the queue', async () => {
    const { session, emitUserMessage } = createSessionHarness();
    let agentState: any = {};
    (session as any).updateAgentState = (updater: (current: any) => any) => {
      agentState = updater(agentState);
    };
    const { queue, spyPush } = createQueue();

    registerPermissionModeMessageQueueBinding({
      session: session as any,
      queue,
      getCurrentPermissionMode: () => 'default',
      setCurrentPermissionMode: () => {},
      inFlightSteer: {
        isTurnInFlight: () => true,
        supportsInFlightSteer: () => true,
        steerText: vi.fn(async () => {
          throw new Error('steer transport failed');
        }),
      },
    });

    emitUserMessage({ content: { text: 'steer me' }, meta: {} });
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(spyPush).toHaveBeenCalled();
    expect(agentState.capabilities?.inFlightSteerAvailable).toBe(false);
    expect(agentState.capabilities?.inFlightSteerUnavailableReason).toBe('unsafe_window');
    expect(typeof agentState.capabilities?.inFlightSteerStateAt).toBe('number');
  });

  it('does not mutate metadata, steer, queue, or bounce old replay-seed work after bindSession swaps sessions', async () => {
    const oldSession = createSessionHarness();
    const newSession = createSessionHarness();
    const { queue, spyPush } = createQueue();

    oldSession.setMetadataSnapshot({
      replaySeedV1: {
        v: 1,
        seedText: 'SEED',
        sourceSessionId: 'sess_parent',
        sourceCutoffSeqInclusive: 3,
        createdAtMs: 123,
      },
    });

    let agentState: any = {};
    (oldSession.session as any).updateAgentState = (updater: (current: any) => any) => {
      agentState = updater(agentState);
    };

    let resolveRefresh: () => void = () => {
      throw new Error('refresh resolver not initialized');
    };
    let resolveRefreshStarted: () => void = () => {
      throw new Error('refresh started resolver not initialized');
    };
    const refreshGate = new Promise<void>((resolve) => {
      resolveRefresh = resolve;
    });
    const refreshStarted = new Promise<void>((resolve) => {
      resolveRefreshStarted = resolve;
    });
    oldSession.session.refreshSessionSnapshotFromServerBestEffort = vi.fn(async () => {
      resolveRefreshStarted();
      await refreshGate;
    });

    const steerText = vi.fn(async () => {});
    const binding = registerPermissionModeMessageQueueBinding({
      session: oldSession.session as any,
      queue,
      getCurrentPermissionMode: () => 'default',
      setCurrentPermissionMode: () => {},
      inFlightSteer: {
        isTurnInFlight: () => true,
        supportsInFlightSteer: () => true,
        steerText,
      },
    } as any);

    oldSession.emitUserMessage({ content: { text: 'seed stale' }, localId: 'local-seed-stale', meta: {} });
    await refreshStarted;

    binding.bindSession(newSession.session);
    resolveRefresh();
    await waitForSteerWork();
    await waitForSteerWork();

    expect(steerText).not.toHaveBeenCalled();
    expect(spyPush).not.toHaveBeenCalled();
    expect(oldSession.session.updateMetadata).not.toHaveBeenCalled();
    expect(oldSession.session.getMetadataSnapshot()?.replaySeedV1?.seedText).toBe('SEED');
    expect(oldSession.session.getMetadataSnapshot()?.replaySeedV1?.appliedToLocalId).toBeUndefined();
    expect(agentState.capabilities?.inFlightSteerUnavailableReason).toBeUndefined();
  });

  it('queues or blocks conditional steer when inFlightSteer.canSteerPrompt returns false despite active turn', async () => {
    const { queue } = createQueue();
    const spyPush = vi.spyOn(queue, 'push');
    const { session, emitUserMessage } = createSessionHarness();
    const steerText = vi.fn(async () => {});

    registerPermissionModeMessageQueueBinding({
      session: session as any,
      queue,
      getCurrentPermissionMode: () => 'default',
      setCurrentPermissionMode: () => {},
      inFlightSteer: {
        isTurnInFlight: () => true,
        supportsInFlightSteer: () => true,
        canSteerPrompt: () => false,
        steerText,
      },
    } as any);

    emitUserMessage(
      { content: { text: 'conditional steer while permission open' }, localId: 'local-cond-1', meta: {} },
      { pendingProviderAction: 'steer', pendingRequestedAction: { v: 1, kind: 'steer_if_active' } },
    );
    await waitForSteerWork();

    expect(steerText).not.toHaveBeenCalled();
    expect(session.blockPendingMessageDelivery).toHaveBeenCalledWith({
      localIds: ['local-cond-1'],
      reason: 'steering_unavailable',
      providerEffect: 'none',
    });

    emitUserMessage({ content: { text: 'plain msg while permission open' }, localId: 'local-plain-1', meta: {} });
    await waitForSteerWork();
    expect(steerText).not.toHaveBeenCalled();
    expect(spyPush).toHaveBeenCalledTimes(1);
  });

  it('blocks claimed steers as delivery_outcome_uncertain without bounce unavailable when steerText throws ProviderPromptSubmissionUnconfirmedError', async () => {
    const { queue } = createQueue();
    const { session, emitUserMessage } = createSessionHarness();
    let agentState: any = {};
    (session as any).updateAgentState = vi.fn((updater: (s: any) => any) => {
      agentState = updater(agentState);
    });
    const { ProviderPromptSubmissionUnconfirmedError } = await import('@/agent/runtime/providerPromptSubmission');
    const steerText = vi.fn(async () => {
      throw new ProviderPromptSubmissionUnconfirmedError(new Error('500 internal error'));
    });

    registerPermissionModeMessageQueueBinding({
      session: session as any,
      queue,
      getCurrentPermissionMode: () => 'default',
      setCurrentPermissionMode: () => {},
      inFlightSteer: {
        isTurnInFlight: () => true,
        supportsInFlightSteer: () => true,
        canSteerPrompt: () => true,
        steerText,
      },
    } as any);

    emitUserMessage(
      { content: { text: 'steer with 500 timeout' }, localId: 'local-uncertain-claimed', meta: {} },
      { pendingProviderAction: 'steer', pendingRequestedAction: { v: 1, kind: 'steer_if_active' } },
    );
    await waitForSteerWork();

    expect(session.blockPendingMessageDelivery).toHaveBeenCalledWith({
      localIds: ['local-uncertain-claimed'],
      reason: 'delivery_outcome_uncertain',
    });
    expect(agentState.capabilities?.inFlightSteerUnavailableReason).toBeUndefined();
  });

  it('blocks conditional steer when the claimed turn token no longer matches the active turn token', async () => {
    const { queue } = createQueue();
    const { session, emitUserMessage } = createSessionHarness();
    const steerText = vi.fn(async () => {});
    const turn1 = { id: 'turn-1' };
    const turn2 = { id: 'turn-2' };

    registerPermissionModeMessageQueueBinding({
      session: session as any,
      queue,
      getCurrentPermissionMode: () => 'default',
      setCurrentPermissionMode: () => {},
      inFlightSteer: {
        isTurnInFlight: () => true,
        supportsInFlightSteer: () => true,
        canSteerPrompt: () => true,
        getActiveTurnToken: () => turn2,
        getClaimedSteerTurnToken: () => turn1,
        steerText,
      },
    } as any);

    emitUserMessage(
      { content: { text: 'steer from turn 1' }, localId: 'local-stale-turn-token', meta: {} },
      { pendingProviderAction: 'steer', pendingRequestedAction: { v: 1, kind: 'steer_if_active' } },
    );
    await waitForSteerWork();

    expect(steerText).not.toHaveBeenCalled();
    expect(session.blockPendingMessageDelivery).toHaveBeenCalledWith({
      localIds: ['local-stale-turn-token'],
      reason: 'steering_unavailable',
      providerEffect: 'none',
    });
  });

  it('defers native slash commands without bouncing unsafe_window when supportsNativeCommandInFlightSteer returns false', async () => {
    const { queue, spyPush } = createQueue();
    const { session, emitUserMessage } = createSessionHarness();
    let agentState: any = { capabilities: { inFlightSteerAvailable: true } };
    (session as any).updateAgentState = vi.fn((updater: (s: any) => any) => {
      agentState = updater(agentState);
    });
    const steerText = vi.fn(async () => {});

    registerPermissionModeMessageQueueBinding({
      session: session as any,
      queue,
      getCurrentPermissionMode: () => 'default',
      setCurrentPermissionMode: () => {},
      inFlightSteer: {
        isTurnInFlight: () => true,
        supportsInFlightSteer: () => true,
        canSteerPrompt: () => true,
        isProviderNativeCommand: async (text: string) => text.startsWith('/review'),
        supportsNativeCommandInFlightSteer: () => false,
        steerText,
      },
    } as any);

    // Conditional steer_if_active -> pre-effect steering_unavailable (demoted to enqueue by server), no bounce.
    emitUserMessage(
      { content: { text: '/review main' }, localId: 'local-cmd-cond', meta: {} },
      { pendingProviderAction: 'steer', pendingRequestedAction: { v: 1, kind: 'steer_if_active' } },
    );
    await waitForSteerWork();
    expect(steerText).not.toHaveBeenCalled();
    expect(session.blockPendingMessageDelivery).toHaveBeenCalledWith({
      localIds: ['local-cmd-cond'],
      reason: 'steering_unavailable',
      providerEffect: 'none',
    });
    expect(queue.size()).toBe(0);
    expect(agentState.capabilities?.inFlightSteerAvailable).toBe(true);

    // Explicit steer_now -> queued locally as send for turn boundary, no bounce.
    emitUserMessage(
      { content: { text: '/review now' }, localId: 'local-cmd-now', meta: {} },
      { pendingProviderAction: 'steer', pendingRequestedAction: { v: 1, kind: 'steer_now' } },
    );
    await waitForSteerWork();
    expect(steerText).not.toHaveBeenCalled();
    expect(spyPush).toHaveBeenCalledTimes(1);
    expect(queue.size()).toBe(1);
    const queued = await queue.waitForMessagesAndGetAsString();
    expect(queued).toMatchObject({
      message: { text: '/review now', localId: 'local-cmd-now' },
      userMessageLocalIds: ['local-cmd-now'],
      pendingProviderAction: 'send',
    });
    expect(agentState.capabilities?.inFlightSteerAvailable).toBe(true);

    // Ordinary text passes allowNativeCommandSteer: false into steerText so runtime enforces the same gate.
    emitUserMessage(
      { content: { text: 'ordinary steer' }, localId: 'local-ordinary-1', meta: {} },
      { pendingProviderAction: 'steer', pendingRequestedAction: { v: 1, kind: 'steer_if_active' } },
    );
    await waitForSteerWork();
    expect(steerText).toHaveBeenCalledWith('ordinary steer', expect.objectContaining({
      localId: 'local-ordinary-1',
      allowNativeCommandSteer: false,
    }));
  });

  it('passes providerEffect=none and avoids bouncing the new turn when a steer rejects due to a stale turn token', async () => {
    const { queue } = createQueue();
    const { session, emitUserMessage } = createSessionHarness();
    let agentState: any = { capabilities: { inFlightSteerAvailable: true } };
    let deferredStateUpdater: ((s: any) => any) | null = null;
    (session as any).updateAgentState = vi.fn((updater: (s: any) => any) => {
      deferredStateUpdater = updater;
      agentState = updater(agentState);
    });
    const { ProviderPromptSubmissionRejectedBeforeEffectError } = await import('@/agent/runtime/providerPromptSubmission');
    const turn1 = { id: 'turn-1' };
    const turn2 = { id: 'turn-2' };
    let activeTurn = turn1;
    const steerText = vi.fn(async () => {
      throw new ProviderPromptSubmissionRejectedBeforeEffectError(
        'provider_unavailable_before_acceptance',
        new Error('turn 1 rejected'),
      );
    });
    // Turn 2 starts while blockPendingMessageDelivery is awaiting: updater must not overwrite turn 2's available state.
    session.blockPendingMessageDelivery.mockImplementationOnce(async () => {
      activeTurn = turn2;
      return true;
    });

    registerPermissionModeMessageQueueBinding({
      session: session as any,
      queue,
      getCurrentPermissionMode: () => 'default',
      setCurrentPermissionMode: () => {},
      inFlightSteer: {
        isTurnInFlight: () => true,
        supportsInFlightSteer: () => true,
        canSteerPrompt: () => true,
        getActiveTurnToken: () => activeTurn,
        getClaimedSteerTurnToken: () => turn1,
        steerText,
      },
    } as any);

    emitUserMessage(
      { content: { text: 'late steer from turn 1' }, localId: 'local-stale-reject', meta: {} },
      { pendingProviderAction: 'steer', pendingRequestedAction: { v: 1, kind: 'steer_if_active' } },
    );
    await waitForSteerWork();

    expect(steerText).toHaveBeenCalledWith('late steer from turn 1', expect.objectContaining({
      localId: 'local-stale-reject',
      expectedTurnToken: turn1,
    }));
    expect(activeTurn).toBe(turn2);
    expect(session.blockPendingMessageDelivery).toHaveBeenCalledWith({
      localIds: ['local-stale-reject'],
      reason: 'steering_unavailable',
      providerEffect: 'none',
    });
    // Must not overwrite turn 2's available steer capability with false.
    expect(deferredStateUpdater).toBeNull();
    expect(agentState.capabilities?.inFlightSteerAvailable).toBe(true);
  });

  it('skips duplicate uncertain block when ProviderPromptSubmissionUnconfirmedError was already reported to the outcome observer', async () => {
    const { queue } = createQueue();
    const { session, emitUserMessage } = createSessionHarness();
    const { ProviderPromptSubmissionUnconfirmedError } = await import('@/agent/runtime/providerPromptSubmission');
    const steerText = vi.fn(async () => {
      throw new ProviderPromptSubmissionUnconfirmedError(new Error('500 error'), {
        reportedToOutcomeObserver: true,
      });
    });

    registerPermissionModeMessageQueueBinding({
      session: session as any,
      queue,
      getCurrentPermissionMode: () => 'default',
      setCurrentPermissionMode: () => {},
      inFlightSteer: {
        isTurnInFlight: () => true,
        supportsInFlightSteer: () => true,
        canSteerPrompt: () => true,
        steerText,
      },
    } as any);

    emitUserMessage(
      { content: { text: 'already reported uncertain' }, localId: 'local-reported-uncertain', meta: {} },
      { pendingProviderAction: 'steer', pendingRequestedAction: { v: 1, kind: 'steer_if_active' } },
    );
    await waitForSteerWork();

    expect(steerText).toHaveBeenCalledTimes(1);
    expect(session.blockPendingMessageDelivery).not.toHaveBeenCalled();
  });

  it('binds claimed interrupt_and_send to the claimed turn so it never cancels a successor turn, and enqueues directly if idle', async () => {
    const { queue } = createQueue();
    const { session, emitUserMessage } = createSessionHarness();
    const turn1 = { id: 'turn-1' };
    const turn2 = { id: 'turn-2' };
    let activeTurnToken: unknown = turn1;
    let claimedTurnToken: unknown = turn1;
    let releaseFirstSteer!: () => void;
    const cancelActiveTurn = vi.fn(async () => undefined);
    const steerText = vi.fn(async () => {
      await new Promise<void>((resolve) => {
        releaseFirstSteer = resolve;
      });
    });

    registerPermissionModeMessageQueueBinding({
      session: session as any,
      queue,
      getCurrentPermissionMode: () => 'default',
      setCurrentPermissionMode: () => {},
      inFlightSteer: {
        isTurnInFlight: () => activeTurnToken !== null,
        supportsInFlightSteer: () => true,
        canSteerPrompt: () => activeTurnToken !== null,
        getActiveTurnToken: () => activeTurnToken,
        getClaimedSteerTurnToken: () => claimedTurnToken,
        cancelActiveTurn,
        steerText,
      },
    } as any);

    // Hold steerSequence busy on turn 1 while an interrupt_and_send targeting turn 1 is queued behind it.
    emitUserMessage(
      { content: { text: 'steer turn 1' }, localId: 'local-hold-turn1', meta: {} },
      { pendingProviderAction: 'steer', pendingRequestedAction: { v: 1, kind: 'steer_if_active' } },
    );
    await vi.waitFor(() => expect(steerText).toHaveBeenCalledTimes(1));

    claimedTurnToken = turn1;
    emitUserMessage(
      { content: { text: 'interrupt turn 1' }, localId: 'local-interrupt-stale-turn1', meta: {} },
      { pendingProviderAction: 'interrupt_and_send' },
    );

    // Turn 1 finishes and Turn 2 starts before interrupt_and_send executes.
    activeTurnToken = turn2;
    releaseFirstSteer();
    await waitForSteerWork();

    expect(cancelActiveTurn).not.toHaveBeenCalled();
    expect(session.blockPendingMessageDelivery).toHaveBeenCalledWith({
      localIds: ['local-interrupt-stale-turn1'],
      reason: 'provider_rejected_before_acceptance',
    });
    expect(queue.size()).toBe(0);

    // If the targeted turn already ended and NO successor turn is active (activeTurnToken === null),
    // enqueue directly as 'send' without calling cancelActiveTurn.
    claimedTurnToken = turn2;
    activeTurnToken = null;
    emitUserMessage(
      { content: { text: 'send now after idle' }, localId: 'local-interrupt-already-idle', meta: {} },
      { pendingProviderAction: 'interrupt_and_send' },
    );
    await waitForSteerWork();

    expect(cancelActiveTurn).not.toHaveBeenCalled();
    expect(queue.size()).toBe(1);
  });

  it('captures dispatch turn token before prompt preparation for unclaimed steers so a prep failure after turn rollover does not poison turn 2', async () => {
    const { queue } = createQueue();
    const { session, emitUserMessage } = createSessionHarness();
    let agentState: Record<string, any> = {
      capabilities: { inFlightSteerAvailable: true, inFlightSteerUnavailableReason: null },
    };
    const turn1 = { id: 'turn-1' };
    const turn2 = { id: 'turn-2' };
    let activeTurnToken: unknown = turn1;
    const steerText = vi.fn(async () => undefined);
    const sessionWithPrep = {
      ...session,
      updateAgentState: vi.fn((updater: (current: Record<string, any>) => Record<string, any>) => {
        agentState = updater(agentState);
      }),
      getMetadataSnapshot: () => ({}),
    };

    registerPermissionModeMessageQueueBinding({
      session: sessionWithPrep as any,
      queue,
      getCurrentPermissionMode: () => 'default',
      setCurrentPermissionMode: () => {},
      inFlightSteer: {
        isTurnInFlight: () => true,
        supportsInFlightSteer: () => true,
        canSteerPrompt: () => true,
        getActiveTurnToken: () => activeTurnToken,
        isProviderNativeCommand: async () => {
          // Turn 1 ends and Turn 2 opens during prompt preparation before preparation throws.
          activeTurnToken = turn2;
          throw new Error('prompt preparation failed');
        },
        steerText,
      },
    } as any);

    emitUserMessage({ content: { text: 'unclaimed prep fail' }, localId: 'local-unclaimed-prep-fail', meta: {} });
    await waitForSteerWork();

    expect(steerText).not.toHaveBeenCalled();
    expect(queue.size()).toBe(1);
    expect(agentState.capabilities?.inFlightSteerAvailable).toBe(true);
    expect(agentState.capabilities?.inFlightSteerUnavailableReason).toBeNull();

    // Conversely, if preparation succeeds across Turn 2 -> Turn 3 rollover and steerText itself
    // dispatches into Turn 3 and bounces while Turn 3 is still active, unsafe_window MUST publish for Turn 3.
    const turn3 = { id: 'turn-3' };
    let prepCallCount = 0;
    const bounceSteerText = vi.fn(async () => {
      throw new Error('turn 3 unsafe window');
    });
    const { queue: queue2 } = createQueue();
    const { session: session2, emitUserMessage: emitUserMessage2 } = createSessionHarness();
    let agentState2: Record<string, any> = {
      capabilities: { inFlightSteerAvailable: true, inFlightSteerUnavailableReason: null },
    };
    let activeTurn2: unknown = turn2;
    registerPermissionModeMessageQueueBinding({
      session: {
        ...session2,
        updateAgentState: vi.fn((updater: (current: Record<string, any>) => Record<string, any>) => {
          agentState2 = updater(agentState2);
        }),
        getMetadataSnapshot: () => ({}),
      } as any,
      queue: queue2,
      getCurrentPermissionMode: () => 'default',
      setCurrentPermissionMode: () => {},
      inFlightSteer: {
        isTurnInFlight: () => true,
        supportsInFlightSteer: () => true,
        canSteerPrompt: () => true,
        getActiveTurnToken: () => activeTurn2,
        isProviderNativeCommand: async () => {
          prepCallCount += 1;
          activeTurn2 = turn3;
          return false;
        },
        steerText: bounceSteerText,
      },
    } as any);

    emitUserMessage2({ content: { text: 'unclaimed turn 3 bounce' }, localId: 'local-unclaimed-turn3-bounce', meta: {} });
    await waitForSteerWork();

    expect(prepCallCount).toBe(1);
    expect(bounceSteerText).toHaveBeenCalledTimes(1);
    expect(queue2.size()).toBe(1);
    expect(agentState2.capabilities?.inFlightSteerAvailable).toBe(false);
    expect(agentState2.capabilities?.inFlightSteerUnavailableReason).toBe('unsafe_window');
  });
});
