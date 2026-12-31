import { createNativeAgentSessionOperations } from '@happier-dev/agent-session-host/nativeSessionOperations';
import { normalizeHostProviderInputOutcome, type SessionProviderInputOutcome } from '@happier-dev/agent-session-host/providerInputOutcome';
import { RuntimeInputRejectionError, type RuntimeTurnPromptMeta } from '@happier-dev/agent-session-host/runtimeTurnOperations';
import type {
    AgentExecutionRunConversationEventV1,
    AgentExecutionRunConversationRuntimeV1,
    AgentExecutionRunConversationSendOptionsV1,
    AgentSessionInput,
    AgentSessionProviderBinding,
    AgentSessionRuntime,
    AgentSessionSendResult,
} from '@happier-dev/plugin-sdk/agents/runtime';
import type { NativeSessionOperations } from '@happier-dev/agent-session-host/nativeSessionOperationTypes';
import { executionRunPermissionIntentV1 } from '@happier-dev/protocol/actions/executionRunActionPermissionMode';

import { resolveExecutionRunInputAuthority } from '@/agent/executionRuns/policy/executionRunPermissionDecision';
import type { CreateCliExecutionRunBackendParams } from '@/agent/runtime/registry/engineRegistryTypes';
import { classifyPrimarySessionRuntimeIssue } from '@/agent/runtime/session/errors/classifyPrimarySessionRuntimeIssue';
import { logger } from '@/ui/logger';

type RunAuthorityOptions = Pick<CreateCliExecutionRunBackendParams,
    'actionRequestAttributionV1' | 'runtimeAccountId' | 'causalPermissionAuthority' | 'permissionMode' | 'start'>;

export function bindNativeRunSelfStartedTurns(
    operations: Pick<NativeSessionOperations, 'setSelfStartedTurnLimit'>,
    options: RunAuthorityOptions,
): void {
    if (options.start?.intent === 'voice_agent') return;
    const starter = options.actionRequestAttributionV1;
    const authority = starter?.requester ? resolveExecutionRunInputAuthority({
        permissionMode: options.permissionMode,
        ...(options.causalPermissionAuthority ? { causalPermissionAuthority: options.causalPermissionAuthority } : {}),
    }) : null;
    const starterTurn = authority?.ok ? {
        person: starter,
        causalPermissionAuthority: authority.causalPermissionAuthority,
        callerPermissionMode: executionRunPermissionIntentV1(authority.effectiveCallerPermissionMode),
    } : null;
    operations.setSelfStartedTurnLimit?.(startedBy => {
        if (starter && (!starter.requester || starter.fromAnotherPerson)) return null;
        if (startedBy && (!startedBy.requester || startedBy.fromAnotherPerson)) return null;
        const requester = startedBy?.requester;
        const owner = starter?.requester;
        const named = starter ?? startedBy;
        const sameRequester = requester && owner
            ? requester.serverId === owner.serverId && requester.accountId === owner.accountId
            : !named || (named.requester?.accountId === options.runtimeAccountId
                && named.requester?.serverId === named.persona.serverId);
        return sameRequester ? { person: startedBy } : null;
    }, undefined, (_turnId, event) =>
        event.startedBy === 'provider' && event.continuationId === undefined ? starterTurn : null);
}

export function createNativeAgentRunConversation(params: Readonly<{
    runId: string;
    providerConversationId?: string;
    providerBinding?: AgentSessionProviderBinding;
    signal: AbortSignal;
    runtime: AgentExecutionRunConversationRuntimeV1;
    supportsSteer?: boolean;
    authorityOptions: RunAuthorityOptions;
    keepPartialTurnResult: () => boolean;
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
        // The Run decided this when it opened; it has no active-input binding to ask later.
        inFlightSteerSupported: params.supportsSteer === true,
        watch(listener) {
            return runtime.watch(event => {
                if (event.kind === 'runtime-ended') {
                    runtimeEndedDuringTurn = operations.readActiveTurnId() !== null;
                }
                // The old SDK wire format calls its event routing key sessionId.
                // This stream has only a conversation identity scoped to this port.
                const { emittedAtMs = Date.now(), ...evidence } = event;
                listener({ ...evidence, emittedAtMs, sessionId: runId, sequence: sequence++ });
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
        initialProviderBinding: params.providerBinding,
        keepPartialTurnResult: params.keepPartialTurnResult,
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
    bindNativeRunSelfStartedTurns(operations, params.authorityOptions);
    operations.subscribeRuntimeEvents(event => {
        if (event.kind === 'turn-complete' || event.kind === 'turn-failed' || event.kind === 'turn-cancelled') return;
        const { sessionId: _sessionId, sequence: _sequence, ...evidence } = event;
        // As for a failed turn, this projection removed the account facts that let a pool try its next member.
        const refused = evidence.kind === 'input-rejected' ? dispatch?.outcome : undefined;
        params.publish(evidence.kind === 'input-rejected' && refused?.kind === 'rejected_before_effect'
            ? { ...evidence, diagnostic: refused.diagnostic } : evidence,
        evidence.kind === 'runtime-ended' && runtimeEndedDuringTurn);
    });
    operations.setOnPromptDeliveryOutcome(evidence => {
        if (!dispatch) return;
        const outcome = normalizeHostProviderInputOutcome(evidence);
        if (outcome && outcome.localId === dispatch.options.localInputId) dispatch.outcome = outcome;
    });

    return {
        readActiveTurnAdmissionWitness: operations.readActiveTurnAdmissionWitness,
        readActiveTurnId: operations.readActiveTurnId,
        isSendPendingForInput(inputId: string): boolean {
            return dispatch !== null && dispatch.options.localInputId === inputId && dispatch.result?.status !== 'admitted';
        },
        async send(input: AgentSessionInput, meta: RuntimeTurnPromptMeta, options: AgentExecutionRunConversationSendOptionsV1,
            delivery: 'newTurn' | 'steer' = 'newTurn'): Promise<AgentSessionSendResult> {
            if (dispatch) return {
                status: 'unavailable', diagnostic: { code: 'agent_runtime_turn_already_active', severity: 'warning' }, retryable: true,
            };
            const attempt: InputDispatch = { options: meta.localId ? { ...options, localInputId: meta.localId } : options };
            dispatch = attempt;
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
        async cancel(turnId?: string, onRequest?: () => boolean): Promise<boolean> {
            if (turnId === undefined) {
                await operations.cancelTurn();
                return true;
            }
            const result = await operations.cancelTurnById(turnId, onRequest);
            if (result === 'cancelled_before_start') params.publish({ kind: 'turn-cancelled', turnId, cause: 'user' });
            return result !== false;
        },
        dispose: () => operations.resetOrDisposeRuntime('runtime_recovery'),
    };
}
