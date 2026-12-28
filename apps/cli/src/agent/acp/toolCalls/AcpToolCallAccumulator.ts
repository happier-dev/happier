import { createAcpProviderCallKey, createAcpToolIdentity, createAcpTurnIdentity } from './identity';
import {
    claimAcpToolResultPublication,
    compactAcpToolCallRecord,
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

type TurnActiveCounts = {
    total: number;
    bySidechain: Map<string | null, number>;
};

const EMPTY_ACTIVE_CALLS: readonly MergedAcpToolCall[] = Object.freeze([]);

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
    private readonly activeByTurn = new Map<string, Set<MutableAcpToolCallRecord>>();
    private readonly activeCountsBySession = new Map<string, Map<string, TurnActiveCounts>>();
    private readonly tombstones = new Map<string, Map<string, Tombstone>>();
    private readonly uncompactedTombstonesBySession = new Map<string, Map<string, Set<MutableAcpToolCallRecord>>>();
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

    observe(observation: AcpToolObservation, admission?: Readonly<{ retainedChild: boolean }>): AcpToolAccumulatorEmission {
        this.assertActive();
        this.assertObservation(observation);
        const providerCallKey = createAcpProviderCallKey(observation);
        const tombstonesByTurn = this.tombstones.get(providerCallKey);
        const tombstone = tombstonesByTurn?.get(observation.turnId);
        const record = tombstone?.record ?? this.active.get(providerCallKey)?.get(observation.turnId);

        if (record) {
            if (observation.revision <= record.revision) {
                return Object.freeze({ kind: 'ignored', reason: 'stale' });
            }
            const changed = mergeAcpToolObservation(record, observation);
            if (!changed) {
                return Object.freeze({ kind: 'ignored', reason: 'duplicate' });
            }
            if (tombstonesByTurn && tombstone) {
                const wasCompacted = record.payloadCompacted;
                const call = snapshotAcpToolCall(record);
                const result = snapshotAcpToolResult(record, call);
                const publishResult = claimAcpToolResultPublication(record, result);
                if (wasCompacted) {
                    compactAcpToolCallRecord(record);
                }
                tombstonesByTurn.delete(observation.turnId);
                tombstonesByTurn.set(observation.turnId, Object.freeze({
                    record,
                    finalizedAtMs: Math.max(tombstone.finalizedAtMs, observation.observedAtMs),
                }));
                return Object.freeze({
                    kind: 'late-enrichment',
                    call,
                    result,
                    publishResult,
                    revision: observation.revision,
                });
            }
            return this.emitActiveRecord(providerCallKey, record);
        }

        const identity = createAcpToolIdentity(observation);
        // A running native child has its own lifecycle within the closed parent turn.
        if (!admission?.retainedChild && this.closedTurns.size > 0) {
            const allSidechainsTurnKey = createAcpTurnIdentity({
                sessionId: observation.sessionId,
                turnId: observation.turnId,
            });
            if (
                this.closedTurns.has(allSidechainsTurnKey)
                || this.closedTurns.has(createAcpTurnIdentity(observation))
            ) {
                return Object.freeze({ kind: 'ignored', reason: 'closed-beyond-tombstone' });
            }
        }

        this.compactPriorTurnTombstones(observation.sessionId, observation.turnId);
        const created = createMutableAcpToolCallRecord(observation, identity);
        mergeAcpToolObservation(created, observation);
        this.indexActiveRecord(providerCallKey, created);
        return this.emitActiveRecord(providerCallKey, created);
    }

    terminalizeTurn(input: TerminalizeAcpToolTurnInput): readonly AcpToolAccumulatorEmission[] {
        this.assertActive();
        const emissions: AcpToolAccumulatorEmission[] = [];
        const turnRecords = this.activeByTurn.get(input.turnId);
        const records: MutableAcpToolCallRecord[] = [];
        if (turnRecords) {
            for (const record of turnRecords) {
                if (
                    record.sessionId === input.sessionId
                    && (input.sidechainId === undefined || record.sidechainId === input.sidechainId)
                ) {
                    records.push(record);
                }
            }
        }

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
        this.compactPriorTurnTombstones(input.sessionId, input.turnId);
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
        let newestRecord: MutableAcpToolCallRecord | null = null;
        let newestFinalizedAtMs = -Infinity;

        const tombstonesByTurn = this.tombstones.get(providerCallKey);
        if (tombstonesByTurn) {
            for (const entry of tombstonesByTurn.values()) {
                if (
                    newestRecord === null
                    || entry.finalizedAtMs > newestFinalizedAtMs
                    || (entry.finalizedAtMs === newestFinalizedAtMs && entry.record.revision > newestRecord.revision)
                ) {
                    newestRecord = entry.record;
                    newestFinalizedAtMs = entry.finalizedAtMs;
                }
            }
        }

        const activeByTurn = this.active.get(providerCallKey);
        if (activeByTurn) {
            for (const record of activeByTurn.values()) {
                if (
                    newestRecord === null
                    || record.observedAtMs > newestFinalizedAtMs
                    || (record.observedAtMs === newestFinalizedAtMs && record.revision > newestRecord.revision)
                ) {
                    newestRecord = record;
                    newestFinalizedAtMs = record.observedAtMs;
                }
            }
        }

        return newestRecord?.turnId ?? null;
    }

    countActiveCalls(input: Readonly<{
        sessionId: string;
        turnId: string;
        sidechainId?: string | null;
    }>): number {
        if (this.activeCount === 0) return 0;
        const turnCounts = this.activeCountsBySession.get(input.sessionId)?.get(input.turnId);
        if (!turnCounts) return 0;
        if (input.sidechainId === undefined) return turnCounts.total;
        return turnCounts.bySidechain.get(input.sidechainId) ?? 0;
    }

    listActiveCalls(input: Readonly<{
        sessionId: string;
        turnId: string;
        sidechainId?: string | null;
    }>): readonly MergedAcpToolCall[] {
        if (this.activeCount === 0) return EMPTY_ACTIVE_CALLS;
        const turnRecords = this.activeByTurn.get(input.turnId);
        if (!turnRecords || turnRecords.size === 0) return EMPTY_ACTIVE_CALLS;
        const snapshots: MergedAcpToolCall[] = [];
        for (const record of turnRecords) {
            if (
                record.sessionId === input.sessionId
                && (input.sidechainId === undefined || record.sidechainId === input.sidechainId)
            ) {
                snapshots.push(snapshotAcpToolCall(record));
            }
        }
        return snapshots.length === 0 ? EMPTY_ACTIVE_CALLS : Object.freeze(snapshots);
    }

    reset(): void {
        this.active.clear();
        this.activeByTurn.clear();
        this.activeCountsBySession.clear();
        this.tombstones.clear();
        this.uncompactedTombstonesBySession.clear();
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

    private indexActiveRecord(providerCallKey: string, record: MutableAcpToolCallRecord): void {
        setCallForTurn(this.active, providerCallKey, record.turnId, record);
        let byTurn = this.activeByTurn.get(record.turnId);
        if (!byTurn) {
            byTurn = new Set();
            this.activeByTurn.set(record.turnId, byTurn);
        }
        byTurn.add(record);

        let bySession = this.activeCountsBySession.get(record.sessionId);
        if (!bySession) {
            bySession = new Map();
            this.activeCountsBySession.set(record.sessionId, bySession);
        }
        let turnCounts = bySession.get(record.turnId);
        if (!turnCounts) {
            turnCounts = { total: 0, bySidechain: new Map() };
            bySession.set(record.turnId, turnCounts);
        }
        turnCounts.total += 1;
        turnCounts.bySidechain.set(record.sidechainId, (turnCounts.bySidechain.get(record.sidechainId) ?? 0) + 1);
        this.activeCount += 1;
    }

    private unindexActiveRecord(providerCallKey: string, record: MutableAcpToolCallRecord): void {
        const activeByTurn = this.active.get(providerCallKey);
        activeByTurn?.delete(record.turnId);
        if (activeByTurn?.size === 0) this.active.delete(providerCallKey);

        const turnRecords = this.activeByTurn.get(record.turnId);
        if (turnRecords) {
            turnRecords.delete(record);
            if (turnRecords.size === 0) this.activeByTurn.delete(record.turnId);
        }

        const bySession = this.activeCountsBySession.get(record.sessionId);
        const turnCounts = bySession?.get(record.turnId);
        if (bySession && turnCounts) {
            turnCounts.total -= 1;
            const nextSide = (turnCounts.bySidechain.get(record.sidechainId) ?? 1) - 1;
            if (nextSide <= 0) turnCounts.bySidechain.delete(record.sidechainId);
            else turnCounts.bySidechain.set(record.sidechainId, nextSide);
            if (turnCounts.total <= 0) {
                bySession.delete(record.turnId);
                if (bySession.size === 0) this.activeCountsBySession.delete(record.sessionId);
            }
        }

        this.activeCount -= 1;
    }

    private emitActiveRecord(providerCallKey: string, record: MutableAcpToolCallRecord): AcpToolAccumulatorEmission {
        if (!isAcpToolTerminalStatus(record.status)) {
            return Object.freeze({
                kind: 'progress',
                call: snapshotAcpToolCall(record),
                revision: record.revision,
            });
        }

        this.unindexActiveRecord(providerCallKey, record);
        const call = snapshotAcpToolCall(record);
        const result = snapshotAcpToolResult(record, call);
        const publishResult = claimAcpToolResultPublication(record, result);
        setCallForTurn(this.tombstones, providerCallKey, record.turnId, Object.freeze({
            record,
            finalizedAtMs: record.observedAtMs,
        }));
        this.trackUncompactedTombstone(record);
        this.terminalCount += 1;
        return Object.freeze({
            kind: 'terminal',
            call,
            result,
            publishResult,
            revision: record.revision,
        });
    }

    private trackUncompactedTombstone(record: MutableAcpToolCallRecord): void {
        let byTurn = this.uncompactedTombstonesBySession.get(record.sessionId);
        if (!byTurn) {
            byTurn = new Map();
            this.uncompactedTombstonesBySession.set(record.sessionId, byTurn);
        }
        let records = byTurn.get(record.turnId);
        if (!records) {
            records = new Set();
            byTurn.set(record.turnId, records);
        }
        records.add(record);
    }

    private compactPriorTurnTombstones(sessionId: string, currentTurnId: string): void {
        const byTurn = this.uncompactedTombstonesBySession.get(sessionId);
        if (!byTurn || byTurn.size === 0) return;
        for (const [priorTurnId, records] of byTurn.entries()) {
            if (priorTurnId === currentTurnId) continue;
            for (const record of records) {
                compactAcpToolCallRecord(record);
            }
            byTurn.delete(priorTurnId);
        }
        if (byTurn.size === 0) {
            this.uncompactedTombstonesBySession.delete(sessionId);
        }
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
