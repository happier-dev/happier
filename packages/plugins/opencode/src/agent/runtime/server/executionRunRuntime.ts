import type {
  AgentExecutionRunConversationEventV1,
  AgentExecutionRunConversationRuntimeV1,
  AgentSessionInputFilesService,
  AgentSessionSendRequest,
} from '@happier-dev/plugin-sdk/agents/runtime';
import {
  AgentInputImageUnavailableError,
  createAgentSessionPreAdmissionBuffer,
  createAgentSessionPreAdmissionOutput,
  publishAgentSessionInputCustody,
} from '@happier-dev/plugin-sdk/agents/runtime';

import type { OpenCodeRuntimeTurnOperations } from './operations.js';
import { asRecord, readNonBlankOpaqueIdentifier } from './openCodeParsing.js';
import { buildOpenCodeProviderErrorIssue, createOpenCodeRuntimeDiagnostic as diagnostic, projectOpenCodeTurnCancellationCause, projectOpenCodeRuntimeIssueDiagnostic } from './openCodeRuntimeEvents.js';
import type { OpenCodeRuntimeEvent } from './runtimeEvents.js';
import { buildOpenCodePromptParts, OpenCodePromptProjectionError } from './promptParts.js';
import { OpenCodePromptIdentityUnresolvedError } from './promptSubmissionError.js';


function readOutputLimitFailure(event: Extract<OpenCodeRuntimeEvent, { kind: 'turn-complete' }>) {
  if (!event.outputLimitReached) return {};
  return { lengthStop: projectOpenCodeRuntimeIssueDiagnostic(buildOpenCodeProviderErrorIssue({
    code: 'opencode_provider_session_error',
    error: new Error('OpenCode stopped at its output limit before the finite helper completed.'),
    occurredAt: event.emittedAtMs,
  })) };
}

/** Scope-neutral projection of the one OpenCode provider conversation owner. */
export function createOpenCodeExecutionRunConversation(params: Readonly<{
  operations: OpenCodeRuntimeTurnOperations;
  executionRunId: string;
  inputFiles?: AgentSessionInputFilesService;
  disposeOperations(): Promise<void>;
}>): AgentExecutionRunConversationRuntimeV1 {
  const listeners = new Set<(event: AgentExecutionRunConversationEventV1) => void>();
  let activeTurnId: string | null = null;
  let providerIdentity: Extract<AgentExecutionRunConversationEventV1, { kind: 'provider-session-id' }> | null = null;
  let disposed = false;

  let pending: {
    request: AgentSessionSendRequest;
    output: ReturnType<typeof createAgentSessionPreAdmissionBuffer<AgentExecutionRunConversationEventV1>>;
  } | null = null;
  const publish = (event: AgentExecutionRunConversationEventV1): void => {
    if (disposed) return;
    const published = Object.freeze(event);
    for (const listener of Array.from(listeners)) listener(published);
  };
  const { emit, prepareReplay } = createAgentSessionPreAdmissionOutput(
    (event, emittedAtMs) => publish({ ...event, emittedAtMs }),
  );
  const publishTurnEvent = (event: AgentExecutionRunConversationEventV1): void => {
    const attempt = pending;
    const terminal = event.kind === 'turn-complete' || event.kind === 'turn-failed' || event.kind === 'turn-cancelled';
    if (attempt && (attempt.request.delivery.kind !== 'steer' || terminal)) {
      attempt.output.admit(event);
    } else {
      emit(event, event.emittedAtMs);
    }
  };
  const publishProviderIdentity = (emittedAtMs = Date.now()): void => {
    const next = params.operations.readSessionIdentity().sessionId;
    if (!next || next === providerIdentity?.providerSessionId) return;
    providerIdentity = { kind: 'provider-session-id', providerSessionId: next, emittedAtMs };
    publish(providerIdentity);
  };

  const unsubscribe = params.operations.subscribeRuntimeEvents((event) => {
    if (!('executionRunId' in event) || event.executionRunId !== params.executionRunId) return;
    publishProviderIdentity(event.emittedAtMs);
    if (event.kind === 'turn-start') {
      activeTurnId = event.turnId;
      publishTurnEvent({
        kind: 'turn-start', turnId: event.turnId, startedBy: 'host',
        ...(pending?.request.inputIds[0] ? { startingInputId: pending.request.inputIds[0] } : {}),
        emittedAtMs: event.emittedAtMs,
      });
      return;
    }
    if (event.kind === 'turn-progress') {
      publishTurnEvent({ kind: 'turn-progress', turnId: event.turnId, emittedAtMs: event.emittedAtMs,
        ...(event.retry ? { retry: event.retry } : {}) });
      return;
    }
    if (event.kind === 'usage-observed') {
      const { executionRunId: _executionRunId, ...usage } = event;
      publishTurnEvent(usage);
      return;
    }
    if (event.kind === 'transcript-agent-message-committed') {
      const body = asRecord(event.body);
      const text = typeof body?.message === 'string' ? body.message : '';
      const sidechainId = readNonBlankOpaqueIdentifier(body?.sidechainId);
      if (text && (body?.type === 'message' || body?.type === 'thinking')) {
        publishTurnEvent({
          kind: 'transcript-message-committed',
          ...(event.turnId ? { turnId: event.turnId } : {}),
          ...(sidechainId ? { sidechainId } : {}),
          messageId: event.localId,
          role: body.type === 'thinking' ? 'reasoning' : 'assistant',
          text,
          emittedAtMs: event.emittedAtMs,
        });
      }
      return;
    }
    if (event.kind === 'turn-complete') {
      activeTurnId = null;
      publishTurnEvent({ kind: 'turn-complete', turnId: event.turnId, emittedAtMs: event.emittedAtMs, ...readOutputLimitFailure(event) });
      return;
    }
    if (event.kind === 'turn-failed') {
      activeTurnId = null;
      // The send result carries a definite refusal. There is no provider turn for the Run to settle.
      if (event.issue.code === 'opencode_prompt_rejected') return;
      // The Run host retires the active input on its first terminal fact.
      if (event.unresolvedInputIds) {
        publish({ kind: 'input-custody-unknown', inputIds: event.unresolvedInputIds, emittedAtMs: event.emittedAtMs,
          issue: diagnostic('opencode_input_custody_unknown', event.issue.sanitizedPreview, event.issue) });
      }
      publishTurnEvent({
        kind: 'turn-failed',
        turnId: event.turnId,
        emittedAtMs: event.emittedAtMs,
        diagnostic: projectOpenCodeRuntimeIssueDiagnostic(event.issue),
      });
      return;
    }
    if (event.kind === 'turn-cancelled') {
      activeTurnId = null;
      publishTurnEvent({
        kind: 'turn-cancelled',
        turnId: event.turnId,
        cause: projectOpenCodeTurnCancellationCause(event.reason),
        emittedAtMs: event.emittedAtMs,
      });
    }
  });

  publishProviderIdentity();
  return {
    async send(request: AgentSessionSendRequest, options) {
      if (disposed) return { status: 'unavailable' };
      const { turnId } = request.delivery;
      const steer = request.delivery.kind === 'steer';
      const steerInFlightTurn = params.operations.steerInFlightTurn;
      if (steer && (!steerInFlightTurn || activeTurnId !== turnId)) {
        return { status: 'unsupported', diagnostic: diagnostic('steering_unavailable'), retryable: false };
      }
      if (!steer && activeTurnId) {
        return { status: 'unavailable', diagnostic: diagnostic('opencode_execution_run_busy') };
      }
      if (!request.input.text.trim() && request.input.structuredInput === undefined) {
        return { status: 'rejected', diagnostic: diagnostic('opencode_input_missing_text') };
      }
      if (options?.permissionIntent !== undefined) {
        const refusal = params.operations.readPermissionIntentChangeRefusal(options.permissionIntent);
        if (refusal) return { status: 'unsupported', diagnostic: refusal, retryable: false };
      }
      let owned: NonNullable<typeof pending> | undefined;
      try {
        const promptProjection = buildOpenCodePromptParts({
          text: request.input.text,
          structuredInput: request.input.structuredInput,
          ...(params.inputFiles ? { inputFiles: params.inputFiles } : {}),
          ...(options?.signal ? { signal: options.signal } : {}),
        });
        const promptParts = Array.isArray(promptProjection)
          ? promptProjection
          : await promptProjection;
        const meta = {
          localInputId: options?.localInputId ?? request.inputIds[0],
          localInputIds: request.inputIds,
          promptParts,
        };
        if (disposed || options?.signal?.aborted) return { status: 'unavailable' };
        if (steer && activeTurnId !== turnId) {
            return { status: 'unsupported', diagnostic: diagnostic('steering_unavailable'), retryable: false };
        }
        owned = {
          request,
          output: createAgentSessionPreAdmissionBuffer({ turnId, readEvent: event => event }),
        };
        pending = owned;
        if (steer && steerInFlightTurn) {
          await steerInFlightTurn(request.input.text, meta);
        } else {
          activeTurnId = turnId;
          params.operations.beginTurnLifecycle(turnId);
          await params.operations.sendTurnPrompt(request.input.text, meta);
        }
        publishProviderIdentity();
        const replay = prepareReplay(owned.output, event => emit(event, event.emittedAtMs));
        pending = null;
        publishAgentSessionInputCustody(request, { kind: 'accepted' }, publish, replay);
        return { status: 'admitted' };
      } catch (error) {
        if (owned && pending === owned) {
          pending = null;
          if (steer) prepareReplay(owned.output, event => emit(event, event.emittedAtMs))();
          else owned.output.dispose();
        }
        if (!steer && activeTurnId === turnId) activeTurnId = null;
        if (error instanceof AgentInputImageUnavailableError) {
          return error.toSendResult();
        }
        const identityUnproven = error instanceof OpenCodePromptIdentityUnresolvedError;
        return {
          status: identityUnproven ? 'unavailable' : 'rejected',
          ...(identityUnproven ? { retryable: false } : {}),
          diagnostic: diagnostic(
            identityUnproven
              ? 'opencode_input_custody_unknown'
              : error instanceof OpenCodePromptProjectionError
              ? error.code
              : 'opencode_input_rejected',
            error instanceof Error ? error.message : String(error),
            error,
          ),
        };
      }
    },
    async cancel(request) {
      if (!activeTurnId || activeTurnId !== request.turnId) return { status: 'notRunning' };
      try {
        await params.operations.cancelTurn();
        return { status: 'requested', turnId: request.turnId };
      } catch (error) {
        return {
          status: 'unavailable',
          diagnostic: diagnostic(
            'opencode_cancellation_unavailable',
            error instanceof Error ? error.message : String(error),
            error,
          ),
        };
      }
    },
    watch(listener) {
      if (!disposed) {
        if (providerIdentity) listener(providerIdentity);
        listeners.add(listener);
      }
      return { dispose: () => { listeners.delete(listener); } };
    },
    async dispose() {
      if (disposed) return;
      disposed = true;
      unsubscribe();
      listeners.clear();
      pending?.output.dispose();
      pending = null;
      await params.disposeOperations();
    },
  };
}
