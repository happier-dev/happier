import assert from 'node:assert/strict';

import {
  createExecutionRunHostBackendFromConversationRuntime,
  type AgentExecutionRunConversationEventV1,
  type AgentExecutionRunConversationRuntimeV1,
  type AgentExecutionRunEvent,
  type AgentExecutionRunOpenRequest,
  type AgentExecutionRunRuntimeContextV1,
  type AgentSessionExecutionRunRuntimeFactoryV1,
} from '../agentRuntime/executionRun.js';

export function openFiniteAgentConversation(
  factory: AgentSessionExecutionRunRuntimeFactoryV1,
  request: AgentExecutionRunOpenRequest,
  context: AgentExecutionRunRuntimeContextV1,
) {
  return createExecutionRunHostBackendFromConversationRuntime({
    request,
    openConversation: () => factory.openConversation(request, context),
    readCheckpointId: event => event.kind === 'provider-session-id' ? event.providerSessionId : null,
  });
}

/** Exercise finite result custody and retained follow-up through an admitted Agent conversation. */
export async function assertAgentExecutionRunConversationContract(
  openConversation: (
    request: AgentExecutionRunOpenRequest,
  ) => AgentExecutionRunConversationRuntimeV1 | Promise<AgentExecutionRunConversationRuntimeV1>,
  prepare: (kind: 'finite' | 'retained') => Readonly<{
    request: Extract<AgentExecutionRunOpenRequest, { kind: 'create' }>;
    signal: AbortSignal;
  }>,
  expectReply: (evidence: Readonly<{ kind: 'finite' | 'retained'; input: string; output: string }>) => void,
): Promise<void> {
  const finite = prepare('finite');
  const runtime = await createExecutionRunHostBackendFromConversationRuntime({
    request: finite.request,
    openConversation: () => openConversation(finite.request),
    readCheckpointId: event => event.kind === 'provider-session-id' ? event.providerSessionId : null,
  });
  const finiteEvents: AgentExecutionRunEvent[] = [];
  try {
    await until(finite.signal, runtime.watch.bind(runtime), event => {
      finiteEvents.push(event);
      if (event.kind === 'run-cancelled' || event.kind === 'run-failed') throw new Error(JSON.stringify(event));
      return event.kind === 'run-complete';
    });
    const deltas = finiteEvents.flatMap(event => event.kind === 'output-delta' && event.channel === 'assistant' ? [event.text] : []);
    const commits = finiteEvents.flatMap(event => event.kind === 'output-message-committed' ? [event.text] : []);
    expectReply({ kind: 'finite', input: finite.request.input.text, output: (commits.length ? commits : deltas).join('') });
    assert.equal((await runtime.send({ text: 'extra input' })).status, 'unavailable');
  } finally {
    await runtime.dispose();
    await runtime.waitForSettlement?.();
  }

  const retained = prepare('retained');
  const conversation = await openConversation(retained.request);
  try {
    for (const [turnId, input] of [['first', retained.request.input.text], ['follow-up', 'second input']] as const) {
      const events: AgentExecutionRunConversationEventV1[] = [];
      await until(retained.signal, conversation.watch.bind(conversation), event => {
        if (event.kind === 'runtime-ended') throw new Error(JSON.stringify(event));
        if (!('turnId' in event) || event.turnId !== turnId) return false;
        events.push(event);
        if (event.kind === 'turn-failed' || event.kind === 'turn-cancelled') throw new Error(JSON.stringify(event));
        return event.kind === 'turn-complete';
      }, async () => {
        const result = await conversation.send({
          input: { text: input }, inputIds: [turnId], delivery: { kind: 'newTurn', turnId },
        });
        assert.equal(result.status, 'admitted');
      });
      const deltas = events.flatMap(event => event.kind === 'message-delta' && event.channel === 'assistant' ? [event.text] : []);
      const commits = events.flatMap(event => event.kind === 'transcript-message-committed' && event.role === 'assistant' ? [event.text] : []);
      expectReply({ kind: 'retained', input, output: (commits.length ? commits : deltas).join('') });
    }
  } finally {
    await conversation.dispose();
  }
}

async function until<Event>(
  signal: AbortSignal,
  watch: (listener: (event: Event) => void) => { dispose(): void | Promise<void> },
  accepts: (event: Event) => boolean,
  send?: () => Promise<void>,
): Promise<void> {
  signal.throwIfAborted();
  let subscription: ReturnType<typeof watch> | undefined;
  let abort: (() => void) | undefined;
  const event = new Promise<void>((resolve, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    subscription = watch(value => {
      try {
        if (accepts(value)) resolve();
      } catch (error) {
        reject(error);
      }
    });
  });
  try {
    await Promise.all([event, send?.()]);
  } finally {
    if (abort) signal.removeEventListener('abort', abort);
    await subscription?.dispose();
  }
}
