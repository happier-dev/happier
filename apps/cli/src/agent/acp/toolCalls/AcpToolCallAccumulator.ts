import { createAcpProviderCallKey, createAcpToolIdentity, createAcpTurnIdentity } from './identity';
import {
    claimAcpToolResultPublication,
    createMutableAcpToolCallRecord,
    isAcpToolTerminalStatus,
    mergeAcpToolObservation,
    snapshotAcpToolCall,
    snapshotAcpToolResult,
    type MutableAcpToolCallRecord,
} from './mergeToolCallUpdate';
import type {
    AcpToolAccumulatorEmission,
    AcpToolObservation,
    MergedAcpToolCall,
    TerminalizeAcpToolTurnInput,
} from './types';

type Tombstone = Readonly<{
    record: MutableAcpToolCallRecord;
    finalizedAtMs: number;
}>;

function setCallForTurn<T>(calls: Map<string, Map<string, T>>, providerCallKey: string, turnId: string, value: T): void {
    let callsByTurn = calls.get(providerCallKey);
    if (!callsByTurn) {
        callsByTurn = new Map();
        calls.set(providerCallKey, callsByTurn);
    }
    callsByTurn.set(turnId, value);
}

export class AcpToolCallAccumulator {
    // Late ACP updates carry no turn identity. Retain correlation for this runtime's
    // lifetime; reset/dispose retire it with the owning Session, never by age/count.
    private readonly active = new Map<string, Map<string, MutableAcpToolCallRecord>>();
    private readonly tombstones = new Map<string, Map<string, Tombstone>>();
    private activeCount = 0;
    private terminalCount = 0;
    private readonly closedTurns = new Set<string>();
    private disposed = false;

    get activeSize(): number {
        return this.activeCount;
    }

    get tombstoneSize(): number {
        return this.terminalCount;
    }

    get closedTurnSize(): number {
        return this.closedTurns.size;
    }

    observe(observation: AcpToolObservation): AcpToolAccumulatorEmission {
        this.assertActive();
        this.assertObservation(observation);
        const identity = createAcpToolIdentity(observation);
        const providerCallKey = createAcpProviderCallKey(observation);
        const tombstonesByTurn = this.tombstones.get(providerCallKey);
        const tombstone = tombstonesByTurn?.get(observation.turnId);
        const record = tombstone?.record ?? this.active.get(providerCallKey)?.get(observation.turnId);
        const allSidechainsTurnKey = createAcpTurnIdentity({
            sessionId: observation.sessionId,
            turnId: observation.turnId,
        });
        const exactSidechainTurnKey = createAcpTurnIdentity(observation);
        if (
            (this.closedTurns.has(allSidechainsTurnKey) || this.closedTurns.has(exactSidechainTurnKey))
            && record === undefined
        ) {
            return Object.freeze({ kind: 'ignored', reason: 'closed-beyond-tombstone' });
        }
        if (record && observation.revision <= record.revision) {
            return Object.freeze({ kind: 'ignored', reason: 'stale' });
        }

        if (record) {
            const changed = mergeAcpToolObservation(record, observation);
            if (!changed) {
                return Object.freeze({ kind: 'ignored', reason: 'duplicate' });
            }
            if (tombstonesByTurn && tombstone) {
                const result = snapshotAcpToolResult(record);
                const publishResult = claimAcpToolResultPublication(record, result);
                tombstonesByTurn.delete(observation.turnId);
                tombstonesByTurn.set(observation.turnId, Object.freeze({
                    record,
                    finalizedAtMs: Math.max(tombstone.finalizedAtMs, observation.observedAtMs),
                }));
                return Object.freeze({
                    kind: 'late-enrichment',
                    call: snapshotAcpToolCall(record),
                    result,
                    publishResult,
                    revision: observation.revision,
                });
            }
            return this.emitActiveRecord(providerCallKey, record);
        }

        const created = createMutableAcpToolCallRecord(observation, identity);
        mergeAcpToolObservation(created, observation);
        setCallForTurn(this.active, providerCallKey, observation.turnId, created);
        this.activeCount += 1;
        return this.emitActiveRecord(providerCallKey, created);
    }

    terminalizeTurn(input: TerminalizeAcpToolTurnInput): readonly AcpToolAccumulatorEmission[] {
        this.assertActive();
        const emissions: AcpToolAccumulatorEmission[] = [];
        const records = [...this.active.values()].flatMap((callsByTurn) => [...callsByTurn.values()])
            .filter((record) => record.sessionId === input.sessionId
                && record.turnId === input.turnId
                && (input.sidechainId === undefined || record.sidechainId === input.sidechainId));

        const retained = input.status === 'completed' && input.retainToolCallIds
            ? new Set(input.retainToolCallIds) : null;
        for (const record of records) {
            if (record.status === 'running' && retained?.has(record.toolCallId)) continue;
            const revision = Math.max(input.revision, record.revision + 1);
            const emission = this.observe({
                sessionId: record.sessionId,
                turnId: record.turnId,
                sidechainId: record.sidechainId,
                toolCallId: record.toolCallId,
                revision,
                observedAtMs: input.observedAtMs,
                source: 'terminalize_turn',
                patch: { status: input.status },
            });
            emissions.push(emission);
        }

        const turnKey = createAcpTurnIdentity({
            sessionId: input.sessionId,
            turnId: input.turnId,
            sidechainId: input.sidechainId,
        });
        this.closedTurns.add(turnKey);
        return Object.freeze(emissions);
    }

    peek(sessionId: string, turnId: string, sidechainId: string | null, toolCallId: string): MergedAcpToolCall | null {
        const providerCallKey = createAcpProviderCallKey({ sessionId, sidechainId, toolCallId });
        const record = this.active.get(providerCallKey)?.get(turnId) ?? this.tombstones.get(providerCallKey)?.get(turnId)?.record;
        return record ? snapshotAcpToolCall(record) : null;
    }

    /**
     * Finds the newest retained observation for an opaque provider call ID.
     *
     * ACP tool updates do not carry a turn ID. The runtime uses this retained lookup only
     * for `tool_call_update`, after preferring an active current-turn record, so a newly
     * created `tool_call` with a reused opaque ID always starts a fresh turn-scoped record.
     */
    findNewestRetainedTurnId(input: Readonly<{
        sessionId: string;
        sidechainId: string | null;
        toolCallId: string;
    }>): string | null {
        const providerCallKey = createAcpProviderCallKey(input);
        let newest: Tombstone | null = null;
        const matchingCalls = [this.tombstones.get(providerCallKey), this.active.get(providerCallKey)];
        for (const callsByTurn of matchingCalls) {
            if (!callsByTurn) continue;
            for (const entry of callsByTurn.values()) {
                const record = 'record' in entry ? entry.record : entry;
                const finalizedAtMs = 'record' in entry ? entry.finalizedAtMs : record.observedAtMs;
                if (newest === null || finalizedAtMs > newest.finalizedAtMs
                    || (finalizedAtMs === newest.finalizedAtMs && record.revision > newest.record.revision)) {
                    newest = { record, finalizedAtMs };
                }
            }
        }
        return newest?.record.turnId ?? null;
    }

    countActiveCalls(input: Readonly<{
        sessionId: string;
        turnId: string;
        sidechainId?: string | null;
    }>): number {
        if (this.activeCount === 0) return 0;
        let count = 0;
        for (const callsByTurn of this.active.values()) {
            const record = callsByTurn.get(input.turnId);
            if (
                record
                && record.sessionId === input.sessionId
                && (input.sidechainId === undefined || record.sidechainId === input.sidechainId)
            ) {
                count += 1;
            }
        }
        return count;
    }

    listActiveCalls(input: Readonly<{
        sessionId: string;
        turnId: string;
        sidechainId?: string | null;
    }>): readonly MergedAcpToolCall[] {
        if (this.activeCount === 0) return Object.freeze([]);
        return Object.freeze([...this.active.values()].flatMap((callsByTurn) => [...callsByTurn.values()])
            .filter((record) => record.sessionId === input.sessionId
                && record.turnId === input.turnId
                && (input.sidechainId === undefined || record.sidechainId === input.sidechainId))
            .map(snapshotAcpToolCall));
    }

    reset(): void {
        this.active.clear();
        this.tombstones.clear();
        this.closedTurns.clear();
        this.activeCount = 0;
        this.terminalCount = 0;
    }

    dispose(): void {
        if (this.disposed) {
            return;
        }
        this.reset();
        this.disposed = true;
    }

    private emitActiveRecord(providerCallKey: string, record: MutableAcpToolCallRecord): AcpToolAccumulatorEmission {
        if (!isAcpToolTerminalStatus(record.status)) {
            return Object.freeze({
                kind: 'progress',
                call: snapshotAcpToolCall(record),
                revision: record.revision,
            });
        }

        const activeByTurn = this.active.get(providerCallKey);
        activeByTurn?.delete(record.turnId);
        if (activeByTurn?.size === 0) this.active.delete(providerCallKey);
        this.activeCount -= 1;
        const result = snapshotAcpToolResult(record);
        const publishResult = claimAcpToolResultPublication(record, result);
        setCallForTurn(this.tombstones, providerCallKey, record.turnId, Object.freeze({
            record,
            finalizedAtMs: record.observedAtMs,
        }));
        this.terminalCount += 1;
        return Object.freeze({
            kind: 'terminal',
            call: snapshotAcpToolCall(record),
            result,
            publishResult,
            revision: record.revision,
        });
    }

    private assertActive(): void {
        if (this.disposed) {
            throw new Error('ACP tool accumulator is disposed');
        }
    }

    private assertObservation(observation: AcpToolObservation): void {
        if (!Number.isSafeInteger(observation.revision) || observation.revision < 0) {
            throw new Error('ACP tool observation revision must be a non-negative safe integer');
        }
        if (!Number.isFinite(observation.observedAtMs)) {
            throw new Error('ACP tool observation timestamp must be finite');
        }
    }
}
