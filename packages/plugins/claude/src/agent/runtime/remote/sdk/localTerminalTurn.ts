import { classifyClaudeNativeHookLifecycle } from '../../../transcripts/nativeSemanticProjection.js';
import { readClaudeJsonlRowTimestampMs } from '../../../transcripts/jsonlReplaySuppression.js';
import { buildClaudeRuntimeIssue } from '../../issues/runtimeIssues.js';
import { ClaudeProviderEventSchema, type ClaudeProviderEvent } from '../../providerEvents.js';
import {
    mapClaudeHookEventToTerminalLifecycleObservation,
    mapClaudeTranscriptEventToTerminalLifecycleObservation,
} from '../../terminal/lifecycle.js';

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Reports a turn typed in Claude's own terminal as a provider-started turn, so the
 * host knows it is running. Claude has no hook for an interruption: that end comes
 * from the row it writes.
 */
export function createClaudeLocalTerminalTurn(params: Readonly<{
    nextTurnId: () => string;
    readSessionId: () => string;
    publish: (event: ClaudeProviderEvent) => void;
}>) {
    let active: Readonly<{ turnId: string; startedAtMs: number }> | null = null;

    const settle = (terminal: Readonly<Record<string, unknown>>): void => {
        if (!active) return;
        const { turnId } = active;
        active = null;
        params.publish(ClaudeProviderEventSchema.parse({
            sessionId: params.readSessionId(), emittedAtMs: Date.now(), turnId, ...terminal,
        }));
    };

    return {
        observeHook(payload: Readonly<Record<string, unknown>>): void {
            const eventName = payload.hook_event_name;
            if (typeof eventName !== 'string'
                || classifyClaudeNativeHookLifecycle({ eventName, payload, primaryAgentId: 'claude' }).sidechainAgentId) return;
            const observation = mapClaudeHookEventToTerminalLifecycleObservation({
                agentId: 'claude', eventName,
                ...(typeof payload.prompt === 'string' ? { promptText: payload.prompt } : {}),
            });
            if (observation?.type === 'prompt_submitted') {
                if (active) return;
                active = { turnId: params.nextTurnId(), startedAtMs: Date.now() };
                params.publish(ClaudeProviderEventSchema.parse({
                    sessionId: params.readSessionId(), emittedAtMs: active.startedAtMs,
                    kind: 'turn-start', turnId: active.turnId, startedBy: 'provider',
                }));
            } else if (observation?.type === 'completion_candidate') {
                settle({ kind: 'turn-complete' });
            } else if (observation?.type === 'turn_failed') {
                settle({ kind: 'turn-failed', issue: buildClaudeRuntimeIssue({ evidence: payload, occurredAt: Date.now() }) });
            }
        },
        observeTranscriptRow(row: unknown): void {
            // The follower also replays rows from before this turn.
            if (!active || !isRecord(row) || !((readClaudeJsonlRowTimestampMs(row) ?? 0) >= active.startedAtMs)) return;
            const content = isRecord(row.message) ? row.message.content : null;
            const text = Array.isArray(content) && isRecord(content[0]) ? content[0].text : content;
            if (typeof text === 'string' && mapClaudeTranscriptEventToTerminalLifecycleObservation({
                agentId: 'claude', kind: 'text', text,
            })?.type === 'turn_aborted') settle({ kind: 'turn-cancelled', reason: 'user_request' });
        },
        terminalEnded(): void {
            settle({ kind: 'turn-cancelled', reason: 'terminal_ended' });
        },
    };
}
