import type { AgentSessionHostServices, AgentSessionRuntime, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import { publishAgentSessionInputCustody } from '@happier-dev/plugin-sdk/agents/runtime';

type EventInput<Event = AgentSessionRuntimeEvent> = Event extends AgentSessionRuntimeEvent
    ? Omit<Event, 'sequence' | 'sessionId' | 'emittedAtMs'> : never;

export function createFirstTurnAttachmentRuntime(
    { request, turn }: Parameters<NonNullable<AgentSessionHostServices['firstTurnAttachment']>>[0],
    signal: AbortSignal,
): AgentSessionRuntime {
    const lifetime = new AbortController();
    const listeners = new Set<(event: AgentSessionRuntimeEvent) => void>();
    let sequence = 0;
    const emit = (event: EventInput) => {
        const published = { ...event, sequence: ++sequence, sessionId: request.sessionId, emittedAtMs: Date.now() };
        for (const listener of listeners) listener(published);
    };
    return {
        nativeGoalControlsSupported: false,
        ...(request.runtimeDescriptorV1 ? { runtimeDescriptorV1: request.runtimeDescriptorV1 } : {}),
        watch(listener) {
            listeners.add(listener);
            return { dispose() { listeners.delete(listener); } };
        },
        dispose() {
            lifetime.abort();
            listeners.clear();
        },
        async send(input, options) {
            const turnSignal = AbortSignal.any([signal, lifetime.signal, ...(options?.signal ? [options.signal] : [])]);
            const { turnId } = input.delivery;
            if (turnSignal.aborted || input.delivery.kind === 'steer' || input.causalPermissionAuthority
                || input.input.structuredInput !== undefined || input.input.outputSchema !== undefined || !input.input.text.trim()) {
                const diagnostic = { code: 'provider_request_rejected', severity: 'error',
                    message: 'This transport requires an ordinary text follow-up under the original conversation policy.' } as const;
                publishAgentSessionInputCustody(input, { kind: 'rejected', diagnostic, retryable: false }, emit);
                return { status: 'rejected', diagnostic, retryable: false };
            }
            const unknown = { code: 'custody_unknown', severity: 'error',
                message: 'Check the original conversation before sending this follow-up again.' } as const;
            const result = await turn({ providerSessionId: request.providerSessionId, text: input.input.text, signal: turnSignal })
                .catch(() => ({ kind: 'unconfirmed' as const, diagnostic: unknown }));
            if (result.kind === 'refused') {
                publishAgentSessionInputCustody(input, { kind: 'rejected', diagnostic: result.diagnostic, retryable: false }, emit);
                return { status: 'rejected', diagnostic: result.diagnostic, retryable: false };
            }
            if (!('providerSessionId' in result) || result.providerSessionId !== request.providerSessionId) {
                publishAgentSessionInputCustody(input, { kind: 'unknown', diagnostic: 'providerSessionId' in result ? unknown : result.diagnostic }, emit);
                return { status: 'admitted' };
            }
            emit({ kind: 'provider-session-id', providerSessionId: result.providerSessionId });
            publishAgentSessionInputCustody(input, { kind: 'accepted' }, emit);
            emit({ kind: 'turn-start', startedBy: 'host', turnId });
            for (const [index, message] of result.messages.entries()) {
                emit({ kind: 'transcript-message-committed', role: 'assistant', turnId, messageId: `${turnId}:${index}`, text: message });
            }
            emit(result.kind === 'completed' ? { kind: 'turn-complete', turnId }
                : { kind: 'turn-failed', turnId, diagnostic: result.diagnostic });
            return { status: 'admitted' };
        },
    };
}
