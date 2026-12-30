import { classifyClaudeNativeHookLifecycle, classifyClaudeNativeTranscriptRow } from '../../../transcripts/nativeSemanticProjection.js';
import { readClaudeJsonlRowTimestampMs } from '../../../transcripts/jsonlReplaySuppression.js';
import { buildClaudeJsonlProviderFactLocalIdFromParts } from '../../../transcripts/providerFactIdentity.js';
import { buildClaudeRuntimeIssue } from '../../issues/runtimeIssues.js';
import { ClaudeProviderEventSchema, type ClaudeHistoricalSourceEvent, type ClaudeProviderEvent } from '../../providerEvents.js';
import { createClaudeTypedTurnProof } from '../../terminal/typedTurn.js';
import { readAcceptanceEvidenceId } from '../../terminal/unified/lifecycleEvents.js';
import {
    mapClaudeHookEventToTerminalLifecycleObservation,
    mapClaudeTranscriptEventToTerminalLifecycleObservation,
} from '../../terminal/lifecycle.js';

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The message a person typed in Claude's own terminal. Claude marks those rows with a human
 * `origin`. A Claude started from inside another one leaves it out; its rows still name the
 * prompt and turn source, and a message read during a running turn says `humanTurn`.
 */
export function readClaudeTypedPrompt(row: unknown, sessionId: string): Extract<ClaudeHistoricalSourceEvent, { kind: 'transcript-user-text' }> | null {
    if (!isRecord(row)) return null;
    const attachment = isRecord(row.attachment) ? row.attachment : null;
    const origin = row.origin ?? attachment?.origin;
    const classification = classifyClaudeNativeTranscriptRow(row);
    const typed = isRecord(origin) ? origin.kind === 'human'
        : origin === undefined && (attachment ? attachment.humanTurn === true
            : row.promptSource === 'typed' && row.turnOrigin === 'human');
    if (!typed || classification.sidechain) return null;
    const { content } = classification;
    const text = attachment?.type === 'queued_command' ? attachment.prompt
        : content.kind === 'message' || content.kind === 'slash_command' ? content.text : null;
    const localId = buildClaudeJsonlProviderFactLocalIdFromParts({ type: String(row.type), id: String(row.uuid ?? '') });
    if (typeof text !== 'string' || !text.trim() || !localId) return null;
    return { kind: 'transcript-user-text', sessionId, text, localId,
        emittedAtMs: readClaudeJsonlRowTimestampMs(row) ?? Date.now() };
}

/**
 * Reports a turn typed in Claude's own terminal as a provider-started turn, so the
 * host knows it is running. Claude has no hook for an interruption: that end comes
 * from the row it writes.
 */
export function createClaudeLocalTerminalTurn(params: Readonly<{
    nextTurnId: () => string;
    readSessionId: () => string;
    readUsesConfiguredProvider: () => boolean;
    publish: (event: ClaudeProviderEvent) => void;
}>) {
    let active: Readonly<{ turnId: string; startedAtMs: number }> | null = null;

    const typedTurn = createClaudeTypedTurnProof(turnId => {
        if (active?.turnId !== turnId) return;
        params.publish(ClaudeProviderEventSchema.parse({ kind: 'turn-progress', sessionId: params.readSessionId(),
            emittedAtMs: Date.now(), turnId, typedInTerminal: true }));
    });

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
                typedTurn.opens(active.turnId, readAcceptanceEvidenceId({}, payload));
            } else if (observation?.type === 'completion_candidate') {
                settle({ kind: 'turn-complete' });
            } else if (observation?.type === 'turn_failed') {
                settle({ kind: 'turn-failed', issue: buildClaudeRuntimeIssue({
                    evidence: payload, occurredAt: readClaudeJsonlRowTimestampMs(payload), usesConfiguredProvider: params.readUsesConfiguredProvider(),
                }) });
            }
        },
        observeTranscriptRow(row: unknown): void {
            if (isRecord(row) && row.type === 'user' && readClaudeTypedPrompt(row, params.readSessionId())) {
                typedTurn.typed(row);
            }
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
