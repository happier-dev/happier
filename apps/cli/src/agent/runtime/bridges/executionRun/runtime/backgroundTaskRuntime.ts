import type { GenerateBackgroundTaskText } from '@/providers/broker/backgroundTaskRequest';
import type { DirectVoiceTurn } from '@/agent/voice/agent/directVoiceTurn';
import type { AgentInvocationTurnAdmissionWitness } from '@/plugins/runtime/invocation/services/types';
import type { ExecutionRunHostRuntime, ExecutionRunHostRuntimeMessageHandler } from '../executionRunHostRuntime';

/** A finite Provider response feeds the incumbent bounded Run result profile. */
export function createBackgroundTaskRuntime(
    runId: string,
    generate: GenerateBackgroundTaskText,
    streamDirectVoiceTurn?: DirectVoiceTurn,
): ExecutionRunHostRuntime {
    const lifetime = new AbortController();
    const listeners = new Set<ExecutionRunHostRuntimeMessageHandler>();
    let activeInput: Readonly<{
        controller: AbortController;
        witness: AgentInvocationTurnAdmissionWitness | null;
    }> | undefined;
    return {
        ...(streamDirectVoiceTurn ? {
            streamDirectVoiceTurn: Object.assign(
                (input: Parameters<DirectVoiceTurn>[0]) => streamDirectVoiceTurn({
                    ...input, signal: AbortSignal.any([lifetime.signal, input.signal]),
                }),
                {
                    imageDestination: streamDirectVoiceTurn.imageDestination,
                    commitInterruptedResults: streamDirectVoiceTurn.commitInterruptedResults,
                },
            ),
            canContinueAfterCancellation: async () => !lifetime.signal.aborted,
        } : {}),
        readResumeSupport: async () => false,
        provisionRuntime: async () => ({ runtimeId: runId }),
        getRuntimeLifetimeSignal: () => lifetime.signal,
        readActiveTurnAdmissionWitness: () => activeInput?.witness?.signal?.aborted ? null : activeInput?.witness ?? null,
        async deliverInput(_runtimeId, input, context) {
            const controller = streamDirectVoiceTurn ? new AbortController() : lifetime;
            const signal = AbortSignal.any([lifetime.signal, controller.signal]);
            const turn = {
                controller,
                witness: context?.turnId && context.localId ? {
                    turnId: context.turnId, inputId: context.localId,
                    userMessageSeq: null, userMessageSeqs: [], signal,
                } : null,
            };
            activeInput = turn;
            try {
                const text = await generate(input.text, signal);
                signal.throwIfAborted();
                for (const listener of listeners) listener({ type: 'model-output', fullText: text });
                return { status: 'admitted' };
            } finally {
                if (activeInput === turn) activeInput = undefined;
            }
        },
        subscribeMessages(listener) {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
        async cancel() {
            if (streamDirectVoiceTurn) activeInput?.controller.abort();
            else lifetime.abort();
        },
        async dispose() { lifetime.abort(); },
    };
}
