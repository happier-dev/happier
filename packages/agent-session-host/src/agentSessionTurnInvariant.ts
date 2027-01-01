import { isAsyncSubAgentLaunchToolResult } from '@happier-dev/protocol/tools/v2/subAgentFamilies';
import { createProviderContinuationContexts } from './providerContinuations.js';
import { isNativeAgentTurnTerminal } from '@happier-dev/agents';
import { isSessionScopedRuntimeTranscriptEvent } from './runtimeTranscriptScope.js';
import { parseAgentSessionRuntimeEventFast } from './agentSessionRuntimeEventStream.js';
import type { AgentSessionRuntimeEvent } from '@happier-dev/protocol/runtime';
import type { PluginDiagnosticData } from '@happier-dev/plugin-sdk';
import { carryHolderReplayRange } from './sessionHolderReplayPosition.js';

type AgentSessionTurnInvariantDiagnosticCode =
    | 'agent_runtime_event_invalid'
    | 'agent_runtime_event_session_mismatch'
    | 'agent_runtime_event_sequence_stale'
    | 'agent_runtime_event_after_runtime_end'
    | 'agent_runtime_provider_session_conflict'
    | 'agent_runtime_provider_continuation_invalid'
    | 'agent_runtime_turn_reused'
    | 'agent_runtime_turn_start_without_acceptance'
    | 'agent_runtime_turn_already_active'
    | 'agent_runtime_turn_unknown'
    | 'agent_runtime_turn_not_active'
    | 'agent_runtime_agent_turn_conflict'
    | 'agent_runtime_successor_predecessor_not_terminal'
    | 'agent_runtime_duplicate_terminal'
    | 'agent_runtime_rollback_boundary_terminal_conflict'
    | 'agent_runtime_delivery_turn_conflict';

export type AgentSessionTurnInvariantDiagnostic = PluginDiagnosticData & Readonly<{
    code: AgentSessionTurnInvariantDiagnosticCode;
    severity: 'error';
    details: Readonly<{
        eventKind: string;
        sequence: number | null;
        turnId?: string;
    }>;
}>;

export type AgentSessionTurnInvariantObservation<TProviderContext extends object = object> =
    | Readonly<{ status: 'accepted'; event: AgentSessionRuntimeEvent; providerContinuationContext?: TProviderContext }>
    | Readonly<{ status: 'ignored'; event: AgentSessionRuntimeEvent }>
    | Readonly<{ status: 'rejected'; diagnostic: AgentSessionTurnInvariantDiagnostic }>;

export type AgentSessionTurnInvariantSnapshot = Readonly<{
    activeTurnId: string | null;
    providerSessionId: string | null;
    runtimeEnded: boolean;
    knownTurnCount: number;
    pendingAcceptedTurnCount: number;
    lastAcceptedSequence: number | null;
}>;

export type AgentSessionTurnInvariant<TProviderContext extends object = object> = Readonly<{
    observe(event: unknown): AgentSessionTurnInvariantObservation<TProviderContext>;
    confirmStoppedTurn(request: Readonly<{
        turnId: string;
        cause: CancelledTurnEvent['cause'];
        emittedAtMs: number;
    }>): AgentSessionTurnInvariantObservation<TProviderContext> | null;
    fence(): void;
    /** The Agent runtime's own id of a turn: an adopted turn keeps its Session id here and its new one there. */
    toRuntimeTurnId(turnId: string): string;
    read(): AgentSessionTurnInvariantSnapshot;
}>;

type CancelledTurnEvent = Extract<AgentSessionRuntimeEvent, { kind: 'turn-cancelled' }>;

type KnownTurn = {
    agentTurnId: string | null;
    rollbackBoundaryObserved: boolean;
    pendingToolCallIds: Set<string>;
};

function diagnostic(
    code: AgentSessionTurnInvariantDiagnosticCode,
    event: Readonly<{ kind?: unknown; sequence?: unknown; turnId?: unknown }> | null,
): AgentSessionTurnInvariantDiagnostic {
    return Object.freeze({
        code,
        severity: 'error',
        details: Object.freeze({
            eventKind: typeof event?.kind === 'string' ? event.kind : 'invalid',
            sequence: typeof event?.sequence === 'number' ? event.sequence : null,
            ...(typeof event?.turnId === 'string' ? { turnId: event.turnId } : {}),
        }),
    });
}

/** Check explicit resume on the first native identity, unless the Agent says the resumed conversation went on under it; later rekeys belong to the provider. */
export function readAgentSessionProviderIdentityConflict(input: Readonly<{
    expectedProviderSessionId?: string;
    providerSessionId: string | null;
    event: Extract<AgentSessionRuntimeEvent, { kind: 'provider-session-id' }>;
}>): AgentSessionTurnInvariantDiagnostic | null {
    return !input.providerSessionId
        && input.expectedProviderSessionId
        && input.event.providerSessionId !== input.expectedProviderSessionId
        && input.event.replacesProviderSessionId !== input.expectedProviderSessionId
        ? diagnostic('agent_runtime_provider_session_conflict', input.event)
        : null;
}

function readTurnId(event: AgentSessionRuntimeEvent): string | null {
    return 'turnId' in event && typeof event.turnId === 'string' ? event.turnId : null;
}

function readAgentTurnId(event: AgentSessionRuntimeEvent): string | null {
    return 'agentTurnId' in event && typeof event.agentTurnId === 'string'
        ? event.agentTurnId
        : null;
}

function isTurnScopedEvent(event: AgentSessionRuntimeEvent): boolean {
    if (isSessionScopedRuntimeTranscriptEvent(event)) return false;
    // Accounting may arrive after completion; its turn id attributes usage,
    // rather than asserting that the turn is still active.
    if (event.kind === 'transcript-message-committed'
        || event.kind === 'skill-usage'
        || event.kind === 'context-compaction') {
        return readTurnId(event) !== null;
    }
    return event.kind === 'turn-progress'
        || event.kind === 'turn-agent-id-observed'
        || event.kind === 'message-delta'
        || event.kind === 'tool-call'
        || event.kind === 'tool-progress'
        || event.kind === 'tool-result'
        || event.kind === 'file-edit'
        || event.kind === 'turn-rollback-boundary';
}

export function createAgentSessionTurnInvariant<TProviderContext extends object = object>(params: Readonly<{
    sessionId: string;
    expectedProviderSessionId?: string;
    providerContinuations?: Readonly<{
        captureToolContext(turnId: string): TProviderContext | null;
    }>;
    /**
     * Runner respawn after a crash: the Session turn a previous runner admitted
     * and the adopted Agent is still answering (single use; null otherwise).
     * Every backend surfaces that answer as a provider-started turn, because
     * the new runtime never started it; this one owner maps that turn to the
     * admitted Session turn, so its completion settles the right turn.
     */
    takeAdoptedTurnId?: () => string | null;
}>): AgentSessionTurnInvariant<TProviderContext> {
    const providerContinuations = params.providerContinuations
        ? createProviderContinuationContexts(params.providerContinuations.captureToolContext)
        : null;
    const turns = new Map<string, KnownTurn>();
    // Retain only unresolved calls from terminal turns. This keeps late-result
    // admission O(1) per event and bounds retained state to genuinely pending
    // tool executions for the lifetime of this runtime; no timer or shorter
    // subordinate lifecycle budget is introduced.
    const terminalTurnsWithPendingToolCalls = new Map<string, KnownTurn>();
    const pendingAcceptedTurns = new Set<string>();
    let activeTurnId: string | null = null;
    let lastTerminalTurn: Readonly<{
        turnId: string;
        state: KnownTurn;
        lateRollbackBoundaryAllowed: boolean;
    }> | null = null;
    let providerSessionId: string | null = null;
    /**
     * The id is only half of what the runtime publishes. It knows its provider
     * session id as soon as the session opens and the path of that session's log
     * only once the conversation materializes, so the path can arrive only as a
     * SAME-ID republish. Deduping on the id alone suppressed exactly that event,
     * and the pair-aware metadata subscriber downstream never saw it.
     */
    let providerSessionNativeLogPath: string | null = null;
    let lastAcceptedSequence: number | null = null;
    let runtimeEnded = false;
    let adoptedTurnAlias: Readonly<{ from: string; to: string }> | null = null;
    const aliasAdoptedTurn = (event: AgentSessionRuntimeEvent): AgentSessionRuntimeEvent => {
        if (!adoptedTurnAlias && event.kind === 'turn-start' && event.startedBy === 'provider'
            && event.continuationId === undefined && event.causedByTurnId === undefined) {
            const to = params.takeAdoptedTurnId?.() ?? null;
            if (to) adoptedTurnAlias = { from: event.turnId, to };
        }
        if (!adoptedTurnAlias || !('turnId' in event) || event.turnId !== adoptedTurnAlias.from) return event;
        return { ...event, turnId: adoptedTurnAlias.to } as AgentSessionRuntimeEvent;
    };

    const reject = (
        code: AgentSessionTurnInvariantDiagnosticCode,
        event: AgentSessionRuntimeEvent,
    ): AgentSessionTurnInvariantObservation<TProviderContext> => ({ status: 'rejected', diagnostic: diagnostic(code, event) });

    const accept = (
        event: AgentSessionRuntimeEvent,
        providerContinuationContext?: TProviderContext,
    ): AgentSessionTurnInvariantObservation<TProviderContext> => {
        lastAcceptedSequence = event.sequence;
        return { status: 'accepted', event, ...(providerContinuationContext ? { providerContinuationContext } : {}) };
    };

    const ignore = (event: AgentSessionRuntimeEvent): AgentSessionTurnInvariantObservation<TProviderContext> => {
        lastAcceptedSequence = event.sequence;
        return { status: 'ignored', event };
    };

    const validateAgentTurnId = (
        turn: KnownTurn,
        event: AgentSessionRuntimeEvent,
    ): AgentSessionTurnInvariantObservation<TProviderContext> | null => {
        const observed = readAgentTurnId(event);
        if (!observed) return null;
        if (turn.agentTurnId && turn.agentTurnId !== observed) {
            return reject('agent_runtime_agent_turn_conflict', event);
        }
        return null;
    };

    const finishTurn = (event: Extract<AgentSessionRuntimeEvent, {
        kind: 'turn-complete' | 'turn-failed' | 'turn-cancelled';
    }>, turn: KnownTurn): void => {
        turns.delete(event.turnId);
        if (turn.pendingToolCallIds.size > 0) {
            terminalTurnsWithPendingToolCalls.set(event.turnId, turn);
        }
        lastTerminalTurn = Object.freeze({
            turnId: event.turnId,
            state: turn,
            // An admitted checkpoint does not change the terminal outcome.
            lateRollbackBoundaryAllowed: event.kind === 'turn-complete' || event.kind === 'turn-cancelled',
        });
        activeTurnId = null;
    };

    return Object.freeze({
        observe(input): AgentSessionTurnInvariantObservation<TProviderContext> {
            const parsed = parseAgentSessionRuntimeEventFast(input);
            if (!parsed.success) {
                const candidate = input && typeof input === 'object'
                    ? input as Readonly<{ kind?: unknown; sequence?: unknown; turnId?: unknown }>
                    : null;
                return { status: 'rejected', diagnostic: diagnostic('agent_runtime_event_invalid', candidate) };
            }
            const event = carryHolderReplayRange(input as object, aliasAdoptedTurn(parsed.data));
            if (event.sessionId !== params.sessionId) {
                return reject('agent_runtime_event_session_mismatch', event);
            }
            if (runtimeEnded) {
                return reject('agent_runtime_event_after_runtime_end', event);
            }
            if (lastAcceptedSequence !== null && event.sequence <= lastAcceptedSequence) {
                return reject('agent_runtime_event_sequence_stale', event);
            }

            if (event.kind === 'provider-session-id') {
                const conflict = readAgentSessionProviderIdentityConflict({
                    expectedProviderSessionId: params.expectedProviderSessionId,
                    providerSessionId, event,
                });
                if (conflict) return { status: 'rejected', diagnostic: conflict };
                // Dedupe on the matched PAIR, exactly as the metadata
                // subscriber downstream does. Same id AND same log path is a
                // genuine redundant republish; same id with a NEW path is the
                // one event that gives a successor Agent somewhere to read.
                const nativeSessionLogPath = event.nativeSessionLogPath ?? null;
                if (
                    providerSessionId === event.providerSessionId
                    && providerSessionNativeLogPath === nativeSessionLogPath
                ) {
                    return ignore(event);
                }
                providerSessionId = event.providerSessionId;
                providerSessionNativeLogPath = nativeSessionLogPath;
                return accept(event);
            }

            if (event.kind === 'provider-continuation-registered') {
                // An Agent that publishes no tool calls names one of its running turn here first.
                if (event.parentTurnId === activeTurnId) providerContinuations?.captureTool(event.parentTurnId, event.parentToolCallId);
                if (!providerContinuations?.register(event.continuationId, event.parentTurnId, event.parentToolCallId)) {
                    return reject('agent_runtime_provider_continuation_invalid', event);
                }
                return accept(event);
            }
            if (event.kind === 'provider-continuation-released') {
                if (!providerContinuations) return reject('agent_runtime_provider_continuation_invalid', event);
                providerContinuations.release(event.continuationId);
                return accept(event);
            }
            if (event.kind === 'provider-tool-contexts-released') {
                if (!providerContinuations) return reject('agent_runtime_provider_continuation_invalid', event);
                providerContinuations.releaseTools(event.parentTurnId, event.toolCallIds);
                return accept(event);
            }

            if (event.kind === 'input-accepted') {
                const turnId = event.delivery.turnId;
                // An Agent may read a steer only after the turn it was written into has ended.
                if (event.delivery.kind === 'steer') return accept(event);
                if (
                    turns.has(turnId)
                    || pendingAcceptedTurns.has(turnId)
                    || lastTerminalTurn?.turnId === turnId
                    || terminalTurnsWithPendingToolCalls.has(turnId)
                ) {
                    return reject('agent_runtime_turn_reused', event);
                }
                pendingAcceptedTurns.add(turnId);
                return accept(event);
            }

            if (event.kind === 'input-delivery-failed') {
                const turnId = event.delivery.turnId;
                pendingAcceptedTurns.delete(turnId);
                return accept(event);
            }

            if (event.kind === 'turn-start') {
                if (activeTurnId !== null) {
                    return reject('agent_runtime_turn_already_active', event);
                }
                if (
                    turns.has(event.turnId)
                    || lastTerminalTurn?.turnId === event.turnId
                    || terminalTurnsWithPendingToolCalls.has(event.turnId)
                ) {
                    return reject('agent_runtime_turn_reused', event);
                }
                if (event.startedBy === 'host' && !pendingAcceptedTurns.has(event.turnId)) {
                    return reject('agent_runtime_turn_start_without_acceptance', event);
                }
                if (event.startedBy === 'provider' && pendingAcceptedTurns.has(event.turnId)) {
                    return reject('agent_runtime_delivery_turn_conflict', event);
                }
                let providerContinuationContext: TProviderContext | undefined;
                if (event.continuationId !== undefined) {
                    // A cause the host doesn't know gives the turn no context, so no person's rights. Its answer still belongs to the Session.
                    providerContinuationContext = providerContinuations?.consume(event.continuationId, event.causedByTurnId) ?? undefined;
                } else if (event.causedByTurnId && event.causedByTurnId !== lastTerminalTurn?.turnId) {
                    return reject('agent_runtime_successor_predecessor_not_terminal', event);
                }
                pendingAcceptedTurns.delete(event.turnId);
                turns.set(event.turnId, {
                    agentTurnId: readAgentTurnId(event),
                    rollbackBoundaryObserved: false,
                    pendingToolCallIds: new Set(),
                });
                activeTurnId = event.turnId;
                return accept(event, providerContinuationContext);
            }

            if (isNativeAgentTurnTerminal(event)) {
                const turn = turns.get(event.turnId);
                if (!turn) {
                    return reject(
                        lastTerminalTurn?.turnId === event.turnId
                            ? 'agent_runtime_duplicate_terminal'
                            : 'agent_runtime_turn_unknown',
                        event,
                    );
                }
                if (activeTurnId !== event.turnId) return reject('agent_runtime_turn_not_active', event);
                const identityFailure = validateAgentTurnId(turn, event);
                if (identityFailure) return identityFailure;
                const observedAgentTurnId = readAgentTurnId(event);
                if (!turn.agentTurnId && observedAgentTurnId) turn.agentTurnId = observedAgentTurnId;
                finishTurn(event, turn);
                return accept(event);
            }

            if (event.kind === 'runtime-ended') {
                // Runtime loss is terminal evidence, even without a native turn
                // terminal. The turn lifecycle consumes it to publish exact failure.
                activeTurnId = null;
                turns.clear();
                pendingAcceptedTurns.clear();
                terminalTurnsWithPendingToolCalls.clear();
                runtimeEnded = true;
                providerContinuations?.clear();
                return accept(event);
            }

            if (isTurnScopedEvent(event)) {
                const turnId = readTurnId(event);
                if (!turnId) return reject('agent_runtime_turn_unknown', event);
                const terminalTurn = terminalTurnsWithPendingToolCalls.get(turnId);
                if (
                    event.kind === 'tool-result'
                    && terminalTurn?.pendingToolCallIds.has(event.toolCallId)
                ) {
                    const identityFailure = validateAgentTurnId(terminalTurn, event);
                    if (identityFailure) return identityFailure;
                    const observedAgentTurnId = readAgentTurnId(event);
                    if (!terminalTurn.agentTurnId && observedAgentTurnId) {
                        terminalTurn.agentTurnId = observedAgentTurnId;
                    }
                    if (event.isError || !isAsyncSubAgentLaunchToolResult(event.output)) {
                        terminalTurn.pendingToolCallIds.delete(event.toolCallId);
                    }
                    if (terminalTurn.pendingToolCallIds.size === 0) {
                        terminalTurnsWithPendingToolCalls.delete(turnId);
                    }
                    return accept(event);
                }
                if (lastTerminalTurn?.turnId === turnId) {
                    if (event.kind !== 'turn-rollback-boundary') {
                        return reject('agent_runtime_turn_not_active', event);
                    }
                    if (!lastTerminalTurn.lateRollbackBoundaryAllowed) {
                        return reject('agent_runtime_rollback_boundary_terminal_conflict', event);
                    }
                    const identityFailure = validateAgentTurnId(lastTerminalTurn.state, event);
                    if (identityFailure) return identityFailure;
                    if (lastTerminalTurn.state.rollbackBoundaryObserved) {
                        return reject('agent_runtime_turn_reused', event);
                    }
                    const observedAgentTurnId = readAgentTurnId(event);
                    if (!lastTerminalTurn.state.agentTurnId && observedAgentTurnId) {
                        lastTerminalTurn.state.agentTurnId = observedAgentTurnId;
                    }
                    lastTerminalTurn.state.rollbackBoundaryObserved = true;
                    return accept(event);
                }
                const turn = turns.get(turnId);
                if (!turn) return reject('agent_runtime_turn_unknown', event);
                if (activeTurnId !== turnId) return reject('agent_runtime_turn_not_active', event);
                // The Agent can go on with the running answer in a new native turn, for example after an account change.
                if (event.kind === 'turn-agent-id-observed') {
                    turn.agentTurnId = event.agentTurnId;
                    return accept(event);
                }
                const identityFailure = validateAgentTurnId(turn, event);
                if (identityFailure) return identityFailure;
                const observedAgentTurnId = readAgentTurnId(event);
                if (!turn.agentTurnId && observedAgentTurnId) turn.agentTurnId = observedAgentTurnId;
                if (event.kind === 'tool-call') {
                    turn.pendingToolCallIds.add(event.toolCallId);
                } else if (event.kind === 'tool-result' && (event.isError || !isAsyncSubAgentLaunchToolResult(event.output))) {
                    turn.pendingToolCallIds.delete(event.toolCallId);
                }
                if (event.kind === 'turn-rollback-boundary') {
                    if (turn.rollbackBoundaryObserved) {
                        return reject('agent_runtime_turn_reused', event);
                    }
                    turn.rollbackBoundaryObserved = true;
                }
                if (event.kind === 'tool-call') providerContinuations?.captureTool(turnId, event.toolCallId);
                return accept(event);
            }

            return accept(event);
        },

        confirmStoppedTurn({ turnId, cause, emittedAtMs }) {
            if (runtimeEnded || activeTurnId !== turnId) return null;
            const turn = turns.get(turnId);
            if (!turn) return null;
            const event: CancelledTurnEvent = {
                kind: 'turn-cancelled',
                sessionId: params.sessionId,
                turnId,
                ...(turn.agentTurnId !== null ? { agentTurnId: turn.agentTurnId } : {}),
                cause,
                emittedAtMs,
                // The command reply closes this turn at the last observed position.
                // It does not consume any sequence from the native event stream.
                sequence: lastAcceptedSequence ?? 0,
            };
            finishTurn(event, turn);
            return { status: 'accepted', event };
        },

        fence() {
            runtimeEnded = true;
            activeTurnId = null;
            turns.clear();
            pendingAcceptedTurns.clear();
            terminalTurnsWithPendingToolCalls.clear();
            providerContinuations?.clear();
        },

        toRuntimeTurnId: turnId => adoptedTurnAlias?.to === turnId ? adoptedTurnAlias.from : turnId,

        read() {
            return Object.freeze({
                activeTurnId,
                providerSessionId,
                runtimeEnded,
                knownTurnCount: turns.size,
                pendingAcceptedTurnCount: pendingAcceptedTurns.size,
                lastAcceptedSequence,
            });
        },
    });
}
