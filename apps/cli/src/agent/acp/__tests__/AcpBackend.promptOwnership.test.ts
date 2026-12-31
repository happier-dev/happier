import { afterEach, describe, expect, it, vi } from 'vitest';

import { AcpBackend } from '../AcpBackend';
import { createAcpTestTransportHandler } from '../testkit/subprocessHarness';

describe('AcpBackend raw prompt ownership', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  function createPendingPromptBackend(params: Readonly<{
    cancel?: ReturnType<typeof vi.fn<() => Promise<void>>>;
  }> = {}) {
    vi.useFakeTimers();
    const firstReply = Promise.withResolvers<{ stopReason: 'end_turn' | 'cancelled' }>();
    const secondReply = Promise.withResolvers<{ stopReason: 'end_turn' | 'cancelled' }>();
    const prompt = vi.fn(() => new Promise<{ stopReason: string }>(() => {}))
      .mockImplementationOnce(() => firstReply.promise)
      .mockImplementationOnce(() => secondReply.promise);
    const cancel = params.cancel ?? vi.fn<() => Promise<void>>(async () => undefined);
    const close = vi.fn();
    const backend = new AcpBackend({
      agentName: 'test',
      cwd: process.cwd(),
      command: process.execPath,
      args: [],
      transportHandler: createAcpTestTransportHandler({
        idleTimeoutMs: 1,
        promptLivenessTimeoutMs: 1_000,
      }),
    });
    Reflect.set(backend, 'connection', {
      peer: { prompt, cancel },
      close,
      closed: Promise.resolve(),
    });
    Reflect.set(backend, 'acpSessionId', 'session-1');
    return { backend, prompt, cancel, close, firstReply, secondReply };
  }

  async function emitUpdate(
    backend: AcpBackend,
    sessionUpdate: 'agent_message_chunk' | 'user_message_chunk',
    text: string,
  ): Promise<void> {
    await emitNotification(backend, { sessionUpdate, content: { type: 'text', text } });
  }

  async function emitNotification(backend: AcpBackend, update: object): Promise<void> {
    const handleSessionUpdate = Reflect.get(backend, 'handleSessionUpdate');
    if (typeof handleSessionUpdate !== 'function') {
      throw new Error('AcpBackend test fixture could not reach handleSessionUpdate');
    }
    await handleSessionUpdate.call(backend, {
      sessionId: 'session-1',
      update,
    });
  }

  async function acceptPendingPrompt(
    backend: AcpBackend,
    kind: 'completed' | 'cancelled' = 'completed',
  ): Promise<void> {
    const firstPrompt = backend.sendPrompt('session-1', 'first');
    await Promise.resolve();
    await emitUpdate(backend, 'agent_message_chunk', 'first update');
    expect(backend.submitCompletionEvidence({ kind })).toBe(true);
    await expect(firstPrompt).resolves.toEqual({
      kind: 'accepted_by_correlated_provider_effect',
    });
  }

  it('rejects an overlapping send during an active turn', async () => {
    const { backend, prompt, firstReply } = createPendingPromptBackend();
    const first = backend.sendPrompt('session-1', 'first');
    await emitUpdate(backend, 'agent_message_chunk', 'first update');
    await vi.advanceTimersByTimeAsync(0);
    await first;

    await expect(backend.sendPrompt('session-1', 'must not overlap')).rejects.toThrow(
      'Previous ACP prompt request is still settling',
    );
    expect(prompt).toHaveBeenCalledOnce();
    firstReply.resolve({ stopReason: 'end_turn' });
  });

  it('waits for the prompt reply after the provider reports completion', async () => {
    const { backend, prompt, firstReply } = createPendingPromptBackend();
    await acceptPendingPrompt(backend);

    const successor = backend.sendPrompt('session-1', 'successor');
    await vi.advanceTimersByTimeAsync(0);
    expect(prompt).toHaveBeenCalledOnce();
    firstReply.resolve({ stopReason: 'end_turn' });
    await vi.advanceTimersByTimeAsync(0);
    expect(prompt).toHaveBeenCalledTimes(2);
    await emitUpdate(backend, 'user_message_chunk', 'successor');
    expect(backend.submitCompletionEvidence({ kind: 'completed' })).toBe(true);
    await expect(successor).resolves.toEqual({ kind: 'accepted_by_correlated_provider_effect' });
  });

  it('shows the whole next answer after Stop and ignores late words from the stopped turn', async () => {
    const { backend, prompt, firstReply } = createPendingPromptBackend();
    const shown: string[] = [];
    backend.onMessage(message => { if (message.type === 'model-output' && message.textDelta) shown.push(message.textDelta); });
    const first = backend.sendPrompt('session-1', 'first');
    await emitUpdate(backend, 'agent_message_chunk', 'first words');
    await vi.advanceTimersByTimeAsync(0);
    await first;
    const cancellation = backend.cancel('session-1');
    const successor = backend.sendPrompt('session-1', 'successor');
    await vi.advanceTimersByTimeAsync(0);
    expect(prompt).toHaveBeenCalledOnce();
    shown.length = 0;
    await emitUpdate(backend, 'agent_message_chunk', 'late words of the stopped answer');
    firstReply.resolve({ stopReason: 'cancelled' });
    await cancellation;

    await vi.advanceTimersByTimeAsync(0);
    expect(prompt).toHaveBeenCalledTimes(2);
    await emitUpdate(backend, 'agent_message_chunk', 'the whole ');
    await emitUpdate(backend, 'agent_message_chunk', 'answer');
    expect(backend.submitCompletionEvidence({ kind: 'completed' })).toBe(true);
    await successor;
    expect(shown.join('')).toBe('the whole answer');
  });

  it.each(['successor', 'cancelled reply'] as const)('shows the held answer and tools in order when the %s closes first', async (firstClose) => {
    const { backend, prompt, firstReply, secondReply } = createPendingPromptBackend();
    const shown: string[] = [];
    backend.onMessage(message => {
      if (message.type === 'model-output' && message.textDelta) shown.push(message.textDelta);
      // The ACP tool result also refreshes the projected call with its final state.
      if (message.type === 'tool-call' && !shown.includes(`tool-call ${message.callId}`)) shown.push(`tool-call ${message.callId}`);
      if (message.type === 'tool-result') shown.push(`tool-result ${message.callId}`);
    });
    const first = backend.sendPrompt('session-1', 'first');
    await emitUpdate(backend, 'agent_message_chunk', 'first words');
    expect(backend.submitCompletionEvidence({ kind: 'completed' })).toBe(true);
    await first;

    const cancellation = backend.cancel('session-1');
    const successor = backend.sendPrompt('session-1', 'successor');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(prompt).toHaveBeenCalledTimes(2);
    await emitUpdate(backend, 'agent_message_chunk', 'Checking');
    await emitNotification(backend, { sessionUpdate: 'tool_call', toolCallId: 'read', title: 'Read', status: 'in_progress' });
    await emitNotification(backend, { sessionUpdate: 'tool_call_update', toolCallId: 'read', status: 'completed', rawOutput: { text: 'Ready' } });
    await emitUpdate(backend, 'agent_message_chunk', 'Ready');
    expect(shown).toEqual(['first words']);
    const expected = ['first words', 'Checking', 'tool-call read', 'tool-result read', 'Ready'];
    if (firstClose === 'cancelled reply') {
      firstReply.resolve({ stopReason: 'cancelled' });
      await Promise.resolve();
      await emitUpdate(backend, 'agent_message_chunk', 'Still streaming');
      expected.push('Still streaming');
      expect(shown).toEqual(expected);
    }
    secondReply.resolve({ stopReason: 'end_turn' });
    await vi.advanceTimersByTimeAsync(0);
    expect(shown).toEqual(expected);

    if (firstClose === 'successor') {
      await emitUpdate(backend, 'agent_message_chunk', 'late stopped words');
      firstReply.resolve({ stopReason: 'cancelled' });
    }
    await vi.advanceTimersByTimeAsync(0);
    await cancellation;
    await successor;
    expect(shown).toEqual(expected);
  });

  it.each(['end_turn', 'error'] as const)('drops old words when the stopped reply ends with %s before the successor answer streams', async (result) => {
    const { backend, prompt, firstReply, secondReply } = createPendingPromptBackend();
    const shown: string[] = [];
    backend.onMessage(message => { if (message.type === 'model-output' && message.textDelta) shown.push(message.textDelta); });
    const first = backend.sendPrompt('session-1', 'first');
    await emitUpdate(backend, 'agent_message_chunk', 'first words');
    expect(backend.submitCompletionEvidence({ kind: 'completed' })).toBe(true);
    await first;

    const cancellation = backend.cancel('session-1');
    const successor = backend.sendPrompt('session-1', 'successor');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(prompt).toHaveBeenCalledTimes(2);
    await emitUpdate(backend, 'agent_message_chunk', 'late stopped words');
    expect(shown).toEqual(['first words']);
    if (result === 'end_turn') firstReply.resolve({ stopReason: result });
    else firstReply.reject(new Error('Stopped prompt failed'));
    await vi.advanceTimersByTimeAsync(0);
    await emitUpdate(backend, 'agent_message_chunk', 'successor ');
    expect(shown).toEqual(['first words', 'successor ']);
    await emitUpdate(backend, 'agent_message_chunk', 'answer');
    expect(shown).toEqual(['first words', 'successor ', 'answer']);
    secondReply.resolve({ stopReason: 'end_turn' });
    await vi.advanceTimersByTimeAsync(0);
    await cancellation;
    await successor;
    expect(shown).toEqual(['first words', 'successor ', 'answer']);
  });

  it('rejects new steers while cancellation is releasing raw prompt custody', async () => {
    let acknowledge!: () => void;
    const acknowledged = new Promise<void>(resolve => { acknowledge = resolve; });
    const { backend, prompt, firstReply } = createPendingPromptBackend({ cancel: vi.fn(async () => acknowledged) });
    const sending = backend.sendPrompt('session-1', 'denied tool turn');
    await Promise.resolve();
    let settled = false;
    const waiting = backend.waitForResponseComplete(null).catch(error => { settled = true; return error; });
    const cancelling = backend.cancel('session-1');
    await Promise.resolve();
    await Promise.resolve();
    expect(settled).toBe(false);
    const steering = backend.sendSteerPrompt('session-1', 'late steer');
    acknowledge();
    await vi.advanceTimersByTimeAsync(0);
    firstReply.resolve({ stopReason: 'cancelled' });
    await cancelling;
    await sending;
    expect(await waiting).toMatchObject({ name: 'AbortError' });
    expect(prompt).toHaveBeenCalledOnce();
    await expect(steering).resolves.toMatchObject({ kind: 'rejected_before_effect' });
    const successor = backend.sendPrompt('session-1', 'next allowed tool');
    await Promise.resolve();
    expect(prompt).toHaveBeenCalledTimes(2);
    await emitUpdate(backend, 'user_message_chunk', 'next allowed tool');
    expect(backend.submitCompletionEvidence({ kind: 'completed' })).toBe(true);
    await expect(successor).resolves.toEqual({ kind: 'accepted_by_correlated_provider_effect' });
  });

  it('sends the next prompt on the same connection at the deadline when Stop was written and the agent stays silent', async () => {
    const { backend, prompt, close, firstReply } = createPendingPromptBackend();
    const first = backend.sendPrompt('session-1', 'first');
    await emitUpdate(backend, 'agent_message_chunk', 'first update');
    await vi.advanceTimersByTimeAsync(0);
    await first;

    const cancellation = backend.cancel('session-1');
    const successor = backend.sendPrompt('session-1', 'successor');
    void successor.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(prompt).toHaveBeenCalledOnce();
    expect(close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await expect(cancellation).resolves.toBeUndefined();
    expect(close).not.toHaveBeenCalled();
    expect(prompt).toHaveBeenCalledTimes(2);

    firstReply.resolve({ stopReason: 'cancelled' });
    await vi.advanceTimersByTimeAsync(0);
    await expect(backend.sendPrompt('session-1', 'must not overlap')).rejects.toThrow(
      'Previous ACP prompt request is still settling',
    );
    await emitUpdate(backend, 'user_message_chunk', 'successor');
    expect(backend.submitCompletionEvidence({ kind: 'completed' })).toBe(true);
    await expect(successor).resolves.toEqual({ kind: 'accepted_by_correlated_provider_effect' });
  });

  it.each(['cancelled', 'completed'] as const)(
    'sends the next prompt on the same connection at the deadline after a provider reports %s without replying',
    async kind => {
      const { backend, prompt, close } = createPendingPromptBackend();
      await acceptPendingPrompt(backend, kind);

      const successor = backend.sendPrompt('session-1', 'successor');
      void successor.catch(() => undefined);
      await vi.advanceTimersByTimeAsync(4_999);
      expect(prompt).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(1);
      expect(close).not.toHaveBeenCalled();
      expect(prompt).toHaveBeenCalledTimes(2);

      await emitUpdate(backend, 'user_message_chunk', 'successor');
      expect(backend.submitCompletionEvidence({ kind: 'completed' })).toBe(true);
      await expect(successor).resolves.toEqual({ kind: 'accepted_by_correlated_provider_effect' });
    },
  );

  it('closes the connection at the existing Stop deadline when the notice cannot be written', async () => {
    const cancel = vi.fn(() => new Promise<never>(() => {}));
    const { backend, prompt, close } = createPendingPromptBackend({ cancel });
    await acceptPendingPrompt(backend);

    const cancellation = backend.cancel('session-1');
    await vi.advanceTimersByTimeAsync(4_999);
    expect(close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await expect(cancellation).resolves.toBeUndefined();
    expect(close).toHaveBeenCalledOnce();
    expect(prompt).toHaveBeenCalledOnce();
    await expect(backend.sendPrompt('session-1', 'detached stream')).rejects.toThrow('Session not started');
  });

  it('joins overlapping cancellations before admitting a successor turn', async () => {
    const { promise: acknowledgement, resolve: acknowledge } = Promise.withResolvers<void>();
    const cancel = vi.fn(async () => acknowledgement);
    const { backend, prompt, firstReply } = createPendingPromptBackend({ cancel });
    await acceptPendingPrompt(backend);

    const cancellations = [
      backend.cancel('session-1'),
      backend.cancel('session-1'),
    ];
    acknowledge();
    firstReply.resolve({ stopReason: 'cancelled' });
    await Promise.all(cancellations);
    expect(cancel).toHaveBeenCalledOnce();

    const statuses: string[] = [];
    backend.onMessage((message) => {
      if (message.type === 'status') statuses.push(message.status);
    });
    const successor = backend.sendPrompt('session-1', 'successor');
    await Promise.resolve();
    expect(prompt).toHaveBeenCalledTimes(2);
    expect(statuses).toEqual(['running']);

    await emitUpdate(backend, 'user_message_chunk', 'successor');
    expect(backend.submitCompletionEvidence({ kind: 'completed' })).toBe(true);
    await expect(successor).resolves.toEqual({
      kind: 'accepted_by_correlated_provider_effect',
    });
  });

  it('does not publish an old cancel acknowledgement over a replaced connection', async () => {
    let acknowledgeCancel!: () => void;
    const cancelAcknowledgement = new Promise<void>((resolve) => {
      acknowledgeCancel = resolve;
    });
    const cancel = vi.fn(async () => await cancelAcknowledgement);
    const { backend, firstReply } = createPendingPromptBackend({ cancel });
    await acceptPendingPrompt(backend);

    const statuses: string[] = [];
    backend.onMessage((message) => {
      if (message.type === 'status') statuses.push(message.status);
    });
    const cancellation = backend.cancel('session-1');
    Reflect.set(backend, 'connection', {
      peer: {
        prompt: vi.fn(() => new Promise<never>(() => {})),
        cancel: vi.fn(async () => undefined),
      },
      close: vi.fn(),
      closed: Promise.resolve(),
    });
    Reflect.set(backend, 'acpSessionId', 'session-2');

    acknowledgeCancel();
    firstReply.resolve({ stopReason: 'cancelled' });
    await cancellation;
    expect(statuses).toEqual([]);
  });
});
