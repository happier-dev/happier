import { createNativeAgentInputRequest, createNativeAgentTurnInteraction } from '@happier-dev/agents';
import type { Disposable } from '../lifecycle.js';
import {
  createExecutionRunLifecycle,
  readPluginErrorDiagnostic,
  type AgentExecutionRunConversationEventV1,
  type AgentExecutionRunConversationRuntimeV1,
  type AgentExecutionRunOpenRequest,
  type AgentExecutionRunRuntime,
  type AgentExecutionRunSendResult,
} from '../agentRuntime/executionRun.js';

type FiniteConversationFixtureOptions<
  Event extends AgentExecutionRunConversationEventV1 = AgentExecutionRunConversationEventV1,
> = Readonly<{
  /** Opening is host-supplied. Only a create request carries an initial input. */
  request: AgentExecutionRunOpenRequest;
  open():
    | AgentExecutionRunConversationRuntimeV1<Event>
    | Promise<AgentExecutionRunConversationRuntimeV1<Event>>;
  readCheckpointId?: (event: Event) => string | null;
}>;

function createExecutionRunRuntimeFromConversation<Event extends AgentExecutionRunConversationEventV1>(
  options: Omit<FiniteConversationFixtureOptions<Event>, 'open'>,
  session: AgentExecutionRunConversationRuntimeV1<Event>,
): AgentExecutionRunRuntime {
  const interaction = createNativeAgentTurnInteraction(options.request.runId);
  let initialLocalInputId = options.request.kind === 'create' ? options.request.localInputId : undefined;
  let subscription: Disposable | null = null;
  const disposeAfterTerminal = (): void => {
    void Promise.resolve().then(async () => await lifecycle.runtime.dispose()).catch(() => {
      // The terminal Run fact remains authoritative when provider cleanup fails.
    });
  };
  const lifecycle = createExecutionRunLifecycle({
    runId: options.request.runId,
    async send({ emit }, input, sendOptions) {
      if (interaction.read()) return { status: 'unavailable' };
      const occurrence = interaction.begin(sendOptions?.localInputId ?? initialLocalInputId);
      initialLocalInputId = undefined;
      let result: AgentExecutionRunSendResult;
      try {
        const causalPermissionAuthority = sendOptions?.causalPermissionAuthority
          ?? options.request.causalPermissionAuthority;
        const request = createNativeAgentInputRequest(occurrence, input, { kind: 'newTurn', turnId: occurrence.turnId }, causalPermissionAuthority);
        result = await interaction.send(occurrence, () => session.send(request, sendOptions));
      } catch (error) {
        const diagnostic = readPluginErrorDiagnostic(error);
        emit({ kind: 'run-failed', ...(diagnostic === undefined ? {} : { diagnostic }) });
        try {
          await lifecycle.runtime.dispose();
        } catch {
          // Preserve the send failure after cleanup has been attempted.
        }
        throw error;
      }
      if (result.status === 'admitted') return { status: 'admitted' };
      emit({
        kind: 'run-failed',
        ...(result.diagnostic ? { diagnostic: result.diagnostic } : {}),
      });
      try {
        await lifecycle.runtime.dispose();
      } catch {
        // Preserve the provider rejection after cleanup has been attempted.
      }
      return { status: result.status, diagnostic: result.diagnostic };
    },
    async stop(_lifecycle, stopOptions) {
      const result = await interaction.cancel(async turnId => await session.cancel?.({ turnId, reason: 'user' }, stopOptions)
        ?? { status: 'unsupported' as const });
      if (result?.status === 'notRunning') {
        await lifecycle.runtime.dispose();
      }
      return { status: result?.status ?? 'notRunning' };
    },
    async dispose() {
      try {
        subscription?.dispose();
      } finally {
        await session.dispose();
      }
    },
  });
  subscription = session.watch((event) => {
    if (lifecycle.isTerminal()) return;
    if (event.kind === 'usage-observed') {
      if (event.turnId === undefined ? !interaction.read() : !interaction.observe(event)) return;
      const { sessionId: _sessionId, sequence: _sequence, emittedAtMs, ...usage } = event as
        Extract<Event, { kind: 'usage-observed' }> & { sessionId?: string; sequence?: number };
      lifecycle.emit(usage, emittedAtMs);
      return;
    }
    const checkpointId = options.readCheckpointId?.(event);
    if (checkpointId !== undefined && checkpointId !== null) {
      lifecycle.emit({ kind: 'checkpoint', checkpointId }, event.emittedAtMs);
      return;
    }
    const occurrence = interaction.observe(event);
    if (event.kind === 'runtime-ended') {
      lifecycle.emit({
        kind: 'run-failed',
        ...(event.diagnostic ? { diagnostic: event.diagnostic } : {}),
      }, event.emittedAtMs);
      disposeAfterTerminal();
      return;
    }
    if (!occurrence) return;
    if (
      event.kind === 'input-rejected'
      || event.kind === 'input-custody-unknown'
      || event.kind === 'input-delivery-failed'
    ) {
      lifecycle.emit({
        kind: 'run-failed',
        diagnostic: event.kind === 'input-rejected' ? event.diagnostic : event.issue,
      }, event.emittedAtMs);
      disposeAfterTerminal();
      return;
    }
    if (event.kind !== 'message-delta'
      && event.kind !== 'transcript-message-committed'
      && event.kind !== 'turn-progress'
      && event.kind !== 'turn-complete'
      && event.kind !== 'turn-failed'
      && event.kind !== 'turn-cancelled') {
      return;
    }
    if ((event.kind === 'message-delta' || event.kind === 'transcript-message-committed')
      && event.sidechainId !== undefined) return;
    switch (event.kind) {
      case 'message-delta':
        lifecycle.emit({ kind: 'output-delta', channel: event.channel, text: event.text,
          ...(event.messageId ? { messageId: event.messageId } : {}),
          ...(event.phase ? { phase: event.phase } : {}) }, event.emittedAtMs);
        return;
      case 'transcript-message-committed':
        if (event.role !== 'assistant') return;
        lifecycle.emit({ kind: 'output-message-committed', channel: 'assistant',
          messageId: event.messageId, text: event.text }, event.emittedAtMs);
        return;
      case 'turn-progress':
        lifecycle.emit({ kind: 'run-progress' }, event.emittedAtMs);
        return;
      case 'turn-complete':
        lifecycle.emit(event.lengthStop
          ? { kind: 'run-failed', diagnostic: event.lengthStop }
          : { kind: 'run-complete' }, event.emittedAtMs);
        disposeAfterTerminal();
        return;
      case 'turn-failed':
        lifecycle.emit({ kind: 'run-failed', diagnostic: event.diagnostic }, event.emittedAtMs);
        disposeAfterTerminal();
        return;
      case 'turn-cancelled':
        lifecycle.emit({
          kind: 'run-cancelled',
          ...(event.diagnostic ? { diagnostic: event.diagnostic } : {}),
        }, event.emittedAtMs);
        disposeAfterTerminal();
        return;
    }
  });
  return lifecycle.runtime;
}

/**
 * Drives the provider boundary in tests that exercise finite native outputs.
 * Composed Run tests use the shared conversation owner through the CLI.
 */
export async function openFiniteConversationFixture<
  Event extends AgentExecutionRunConversationEventV1 = AgentExecutionRunConversationEventV1,
>(
  options: FiniteConversationFixtureOptions<Event>,
): Promise<AgentExecutionRunRuntime> {
  let conversation: AgentExecutionRunConversationRuntimeV1<Event> | null = null;
  let runtime: AgentExecutionRunRuntime | null = null;
  try {
    conversation = await options.open();
    runtime = createExecutionRunRuntimeFromConversation(options, conversation);
    if (options.request.kind === 'create') {
      const result = await runtime.send(options.request.input, {
        ...(options.request.localInputId ? { localInputId: options.request.localInputId } : {}),
        ...(options.request.resultContract ? { resultContract: options.request.resultContract } : {}),
        ...(options.request.causalPermissionAuthority
          ? { causalPermissionAuthority: options.request.causalPermissionAuthority }
          : {}),
      });
      if (result.status !== 'admitted') await runtime.dispose();
    }
    return runtime;
  } catch (error) {
    try {
      await (runtime?.dispose() ?? conversation?.dispose());
    } catch {
      // Preserve the opening or initial admission failure after cleanup.
    }
    throw error;
  }
}
