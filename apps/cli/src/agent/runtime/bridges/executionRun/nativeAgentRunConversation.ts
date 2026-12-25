import { createNativeAgentSessionOperations } from '@happier-dev/agent-session-host/nativeSessionOperations';
import { normalizeHostProviderInputOutcome, type SessionProviderInputOutcome } from '@happier-dev/agent-session-host/providerInputOutcome';
import { RuntimeInputRejectionError, type RuntimeTurnPromptMeta } from '@happier-dev/agent-session-host/runtimeTurnOperations';
import type {
    AgentExecutionRunConversationEventV1,
    AgentExecutionRunConversationRuntimeV1,
    AgentExecutionRunConversationSendOptionsV1,
    AgentSessionInput,
    AgentSessionRuntime,
    AgentSessionSendResult,
} from '@happier-dev/plugin-sdk/agents/runtime';
import type { ActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';

import { classifyPrimarySessionRuntimeIssue } from '@/agent/runtime/session/errors/classifyPrimarySessionRuntimeIssue';
import { logger } from '@/ui/logger';

export function createNativeAgentRunConversation(params: Readonly<{
    runId: string;
    providerConversationId?: string;
    signal: AbortSignal;
    runtime: AgentExecutionRunConversationRuntimeV1;
    supportsSteer?: boolean;
    bounded: boolean;
    publish(event: AgentExecutionRunConversationEventV1, runtimeEndedDuringTurn?: boolean): void;
}>) {
    const { runId, runtime, signal } = params;
    let sequence = 0;
    let runtimeEndedDuringTurn = false;
    type InputDispatch = {
        options: AgentExecutionRunConversationSendOptionsV1;
        result?: AgentSessionSendResult;
        outcome?: SessionProviderInputOutcome;
    };
    let dispatch: InputDispatch | null = null;
    const session: AgentSessionRuntime = {
        get runtimeCapabilities() { return runtime.runtimeCapabilities; },
        watch(listener) {
            return runtime.watch(event => {
                if (event.kind === 'runtime-ended') {
                    runtimeEndedDuringTurn = operations.readActiveTurnAdmissionWitness?.() != null;
                }
                // The old SDK wire format calls its event routing key sessionId.
                // This stream has only a conversation identity scoped to this port.
                const { emittedAtMs = Date.now(), ...evidence } = event;
                if (evidence.kind === 'turn-complete') {
                    const { lengthStop, ...completion } = evidence;
                    const outcome = params.bounded && lengthStop
                        ? { ...completion, kind: 'turn-failed' as const, diagnostic: lengthStop }
                        : completion;
                    listener({ ...outcome, emittedAtMs, sessionId: runId, sequence: sequence++ });
                } else {
                    listener({ ...evidence, emittedAtMs, sessionId: runId, sequence: sequence++ });
                }
            });
        },
        async send(request) {
            const attempt = dispatch;
            if (!attempt) throw new Error('Native Run input has no admitted dispatch');
            const result = await runtime.send(request, { ...attempt.options, localInputId: request.inputIds[0] });
            const outcome: AgentSessionSendResult = result.status === 'admitted' ? { status: result.status } : {
                status: result.status,
                diagnostic: result.diagnostic ?? { code: 'agent_execution_run_input_rejected', severity: 'error' },
                retryable: false,
            };
            attempt.result = outcome;
            return outcome;
        },
        dispose: () => runtime.dispose(),
    };
    const cancel = runtime.cancel?.bind(runtime);
    const { operations } = createNativeAgentSessionOperations({
        host: {
            logger,
            classifyRuntimeIssue: event => classifyPrimarySessionRuntimeIssue({
                cause: 'session_error', error: event.diagnostic, occurredAt: event.emittedAtMs,
            }),
        },
        session,
        expectedSessionId: runId,
        expectedProviderSessionId: params.providerConversationId,
        conversation: {
            signal,
            delivery: params.supportsSteer ? ['newTurn', 'steer'] : ['newTurn'],
            cancellation: cancel ? {
                declared: true,
                async cancel(request) {
                    const result = await cancel(request, { signal });
                    return result.status === 'requested'
                        ? { status: result.status, turnId: result.turnId ?? request.turnId }
                        : { status: result.status, ...(result.diagnostic ? { diagnostic: result.diagnostic } : {}) };
                },
            } : { declared: false },
        },
        interactionLifecycle: {
            onTurnTerminal(event) {
                // Recovery consumes the classified provider evidence before public
                // session transcript projection removes host-private facts.
                params.publish(event);
            },
        },
    });
    operations.subscribeRuntimeEvents(event => {
        if (event.kind === 'turn-complete' || event.kind === 'turn-failed' || event.kind === 'turn-cancelled') return;
        const { sessionId: _sessionId, sequence: _sequence, ...evidence } = event;
        // As for a failed turn, this projection removed the account facts that let a pool try its next member.
        const refused = evidence.kind === 'input-rejected' ? dispatch?.outcome : undefined;
        params.publish(evidence.kind === 'input-rejected' && refused?.kind === 'rejected_before_effect'
            ? { ...evidence, diagnostic: refused.diagnostic } : evidence,
        evidence.kind === 'runtime-ended' && runtimeEndedDuringTurn);
    });
    /** Null for another person without an Account. */
    const senderOf = (from: ActionRequestAttributionV1 | undefined) => from?.fromAnotherPerson ? null : from?.requester?.accountId;
    let lastSender: string | null | undefined;
    // A Run works for one person. Input of anybody else leaves its self-started turns without anybody's rights.
    operations.setSelfStartedTurnLimit?.(startedBy =>
        senderOf(startedBy) === lastSender ? { person: startedBy } : null);
    operations.setOnPromptDeliveryOutcome(evidence => {
        if (!dispatch) return;
        const outcome = normalizeHostProviderInputOutcome(evidence);
        if (outcome && outcome.localId === dispatch.options.localInputId) dispatch.outcome = outcome;
    });

    return {
        readActiveTurnAdmissionWitness: operations.readActiveTurnAdmissionWitness,
        async send(input: AgentSessionInput, meta: RuntimeTurnPromptMeta, options: AgentExecutionRunConversationSendOptionsV1,
            delivery: 'newTurn' | 'steer' = 'newTurn'): Promise<AgentSessionSendResult> {
            if (delivery === 'steer' && !operations.readActiveTurnAdmissionWitness?.()) return {
                status: 'unsupported', diagnostic: { code: 'execution_run_steer_unsupported', severity: 'warning' }, retryable: false,
            };
            if (dispatch || (delivery === 'newTurn' && !operations.canStartNewTurn?.())) return {
                status: 'unavailable', diagnostic: { code: 'agent_runtime_turn_already_active', severity: 'warning' }, retryable: true,
            };
            const attempt: InputDispatch = { options: meta.localId ? { ...options, localInputId: meta.localId } : options };
            dispatch = attempt;
            lastSender = senderOf(meta.actionRequestAttributionV1);
            try {
                const promptMeta = {
                    ...meta,
                    ...(input.structuredInput === undefined ? {} : { structuredInput: input.structuredInput }),
                    ...(input.outputSchema === undefined ? {} : { outputSchema: input.outputSchema }),
                };
                if (delivery === 'steer') await operations.steerInFlightTurn(input.text, promptMeta);
                else await operations.sendTurnPrompt(input.text, promptMeta);
                return { status: 'admitted' };
            } catch (error) {
                if (delivery === 'steer') {
                    if (attempt.outcome?.kind === 'effect_may_have_occurred') throw error;
                    if (!attempt.result && attempt.outcome?.kind === 'rejected_before_effect') return {
                        status: 'rejected', diagnostic: attempt.outcome.diagnostic, retryable: attempt.outcome.retryable,
                    };
                }
                if (attempt.result && attempt.result.status !== 'admitted') return attempt.result;
                if (delivery === 'steer' && !attempt.outcome && error instanceof RuntimeInputRejectionError) return {
                    status: 'rejected', diagnostic: error.rejection.diagnostic, retryable: error.rejection.retryable,
                };
                throw error;
            } finally {
                dispatch = null;
            }
        },
        async cancel(inputIds?: readonly string[]): Promise<boolean> {
            // Stopping the whole Run also stops a turn the Agent started itself, which answers no input.
            if (inputIds && (inputIds.length !== 1 || inputIds[0] !== operations.readActiveTurnAdmissionWitness?.()?.inputId)) return false;
            await operations.cancelTurn();
            return true;
        },
        dispose: () => operations.resetOrDisposeRuntime('runtime_recovery'),
    };
}
