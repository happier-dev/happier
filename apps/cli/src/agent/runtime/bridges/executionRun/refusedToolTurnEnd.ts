import type { AgentExecutionRunConversationEventV1, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import type { AgentRuntimeDiagnosticDataV1 } from '@happier-dev/protocol/runtime/agentRuntimeDiagnosticV1';
import type { RefusedRunTool } from '@/agent/executionRuns/policy/runScopedExecutionPermissionHandler';
import { ACP_EMPTY_PROVIDER_RESPONSE } from '@/agent/acp/runtime/publicSession/diagnostic';
import { createExecutionRunRefusedToolDiagnostic } from './errors';

type RefusedToolTurnEnd = Readonly<{ kind: 'stopped_by_person' } | { kind: 'failed' | 'completed'; diagnostic: AgentRuntimeDiagnosticDataV1 }>;

/** Interpret an unanswered end in the context of the turn's last refused tool. */
export function createRefusedToolTurnEndReader(params: Readonly<{
    readRefusedTool: (() => RefusedRunTool | null) | undefined;
    readOnly: boolean;
    retained: boolean;
}>): (event: AgentSessionRuntimeEvent | AgentExecutionRunConversationEventV1) => RefusedToolTurnEnd | null {
    let answeredAfterRefusal: RefusedRunTool | null = null;
    const noteAssistantText = (text: string) => {
        if (!text.trim()) return;
        answeredAfterRefusal = params.readRefusedTool?.() ?? null;
    };
    /** The refusal after which another tool still worked. */
    let passedRefusal: RefusedRunTool | null = null;
    return (event) => {
        if ((event.kind === 'message-delta' || event.kind === 'transcript-message-committed')
            && event.phase === 'commentary') return null;
        switch (event.kind) {
            case 'message-delta':
                if (event.sidechainId === undefined && event.channel === 'assistant') noteAssistantText(event.text);
                return null;
            case 'transcript-message-committed':
                if (event.sidechainId === undefined && event.role === 'assistant') noteAssistantText(event.text);
                return null;
            case 'tool-result': {
                const refused = params.readRefusedTool?.() ?? null;
                if (refused && event.isError !== true && event.toolCallId !== refused.toolCallId) passedRefusal = refused;
                return null;
            }
            case 'turn-complete':
            case 'turn-failed':
            case 'turn-cancelled': {
                const refused = params.readRefusedTool?.() ?? null;
                const approvalUnavailable = refused?.reasonCode === 'execution_run_interaction_unavailable';
                const endedOnRefusal = refused && (approvalUnavailable || refused !== passedRefusal);
                const endedWithoutProviderFailure = event.kind === 'turn-complete'
                    || (event.kind === 'turn-failed' && event.diagnostic.code === ACP_EMPTY_PROVIDER_RESPONSE);
                const unanswered = refused !== answeredAfterRefusal;
                const stopped = endedOnRefusal && params.retained && refused.personRefused
                    && unanswered && (endedWithoutProviderFailure || event.kind === 'turn-cancelled');
                const providerStoppedOnRefusal = event.kind === 'turn-cancelled'
                    && (event.cause === 'providerCancelled' || event.cause === 'providerInterrupted')
                    && !refused?.personRefused && unanswered;
                const failed = endedOnRefusal && ((endedWithoutProviderFailure && unanswered) || providerStoppedOnRefusal);
                answeredAfterRefusal = null;
                passedRefusal = null;
                if (stopped) return { kind: 'stopped_by_person' };
                const completed = approvalUnavailable && !unanswered && event.kind === 'turn-complete';
                return refused && (failed || completed) ? { kind: failed ? 'failed' : 'completed',
                    diagnostic: createExecutionRunRefusedToolDiagnostic({
                        name: refused.toolName,
                        readOnly: params.readOnly,
                        ...(refused.reasonCode ? { reasonCode: refused.reasonCode } : {}),
                    }, completed) } : null;
            }
            default:
                return null;
        }
    };
}
