import type { AgentExecutionRunConversationEventV1, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import type { AgentRuntimeDiagnosticDataV1 } from '@happier-dev/protocol/runtime/agentRuntimeDiagnosticV1';
import type { RefusedRunTool } from '@/agent/executionRuns/policy/runScopedExecutionPermissionHandler';
import { createExecutionRunRefusedToolDiagnostic } from './errors';

/**
 * Some Agents end their turn at the first refused tool and say nothing. That turn did not do the work, though the
 * Agent reports it as complete. An empty answer alone is no failure: a task may rightly end with changed files only.
 */
export function createRefusedToolTurnEndReader(params: Readonly<{
    readRefusedTool: (() => RefusedRunTool | null) | undefined;
    readOnly: boolean;
}>): (event: AgentSessionRuntimeEvent | AgentExecutionRunConversationEventV1) => AgentRuntimeDiagnosticDataV1 | null {
    let answered = false;
    /** The refusal after which another tool still worked. */
    let passedRefusal: RefusedRunTool | null = null;
    return (event) => {
        switch (event.kind) {
            case 'message-delta':
                if (event.sidechainId === undefined && event.channel === 'assistant' && event.text.trim()) answered = true;
                return null;
            case 'transcript-message-committed':
                if (event.sidechainId === undefined && event.role === 'assistant' && event.text.trim()) answered = true;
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
                const endedOnRefusal = event.kind === 'turn-complete' && !answered && refused && refused !== passedRefusal;
                answered = false;
                passedRefusal = null;
                return endedOnRefusal
                    ? createExecutionRunRefusedToolDiagnostic({ name: refused.toolName, readOnly: params.readOnly }) : null;
            }
            default:
                return null;
        }
    };
}
