import { BUNDLED_AGENT_DEFINITIONS_BY_ID } from '../generated/bundledAgentDefinitions.js';
import { resolveAgentIdFromSessionMetadata } from '../resolveAgentIdFromSessionMetadata.js';
import type { AgentStateRequestCoverageOptions } from '@happier-dev/protocol/plugins/contributions/agentSessionCapabilities';
export type { AgentStateRequestCoverageOptions } from '@happier-dev/protocol/plugins/contributions/agentSessionCapabilities';

export type AgentStateRequestCoverageRecord = Readonly<Record<string, unknown>>;

export const DEFAULT_AGENT_STATE_EQUIVALENT_REQUEST_COMPLETION_WINDOW_MS = 5_000;

export function resolveAgentStateRequestCoverageOptions(input: Readonly<{
    agentId?: string | null;
    metadata?: unknown;
}>): AgentStateRequestCoverageOptions | undefined {
    const agentId = input.agentId ?? resolveAgentIdFromSessionMetadata(input.metadata);
    return agentId ? BUNDLED_AGENT_DEFINITIONS_BY_ID[agentId]?.requestCoverage : undefined;
}

function readRecord(value: unknown): AgentStateRequestCoverageRecord | null {
    return value && typeof value === 'object' && !Array.isArray(value)
        ? value as AgentStateRequestCoverageRecord
        : null;
}

function readString(value: unknown): string | null {
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function readNumber(value: unknown): number | null {
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function readAgentStateRequestCompletedAt(value: unknown): number {
    const record = readRecord(value);
    if (!record) return 0;
    return Math.max(readNumber(record.completedAt) ?? 0, readNumber(record.createdAt) ?? 0);
}

class NonJsonSerializableError extends Error {}

function isJsonOmittedValue(value: unknown): boolean {
    return value === undefined || typeof value === 'function' || typeof value === 'symbol';
}

function normalizeJsonPrimitive(value: unknown, inArray: boolean): unknown {
    if (typeof value === 'bigint') throw new NonJsonSerializableError();
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    if (isJsonOmittedValue(value)) return inArray ? null : undefined;
    return value;
}

function unwrapJsonToJson(value: unknown): unknown {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
        const record = value as Record<string, unknown>;
        if (hasOwnRecordKey(record, 'toJSON') && typeof record.toJSON === 'function') {
            return (record.toJSON as () => unknown).call(record);
        }
    }
    return value;
}

function areJsonNodesEquivalent(
    rawLeft: unknown,
    rawRight: unknown,
    inArray: boolean,
    seenLeft: Set<object>,
    seenRight: Set<object>,
): boolean {
    const left = normalizeJsonPrimitive(unwrapJsonToJson(rawLeft), inArray);
    const right = normalizeJsonPrimitive(unwrapJsonToJson(rawRight), inArray);

    const leftIsObject = left !== null && typeof left === 'object';
    const rightIsObject = right !== null && typeof right === 'object';

    if (!leftIsObject && !rightIsObject) {
        return left === right;
    }
    if (!leftIsObject || !rightIsObject) {
        return false;
    }

    const leftObj = left as object;
    const rightObj = right as object;
    if (seenLeft.has(leftObj) || seenRight.has(rightObj)) {
        throw new NonJsonSerializableError();
    }

    const leftIsArray = Array.isArray(leftObj);
    const rightIsArray = Array.isArray(rightObj);
    if (leftIsArray !== rightIsArray) {
        return false;
    }

    seenLeft.add(leftObj);
    seenRight.add(rightObj);
    try {
        if (leftIsArray) {
            const leftArr = leftObj as unknown[];
            const rightArr = rightObj as unknown[];
            if (leftArr.length !== rightArr.length) return false;
            for (let i = 0; i < leftArr.length; i += 1) {
                if (!areJsonNodesEquivalent(leftArr[i], rightArr[i], true, seenLeft, seenRight)) {
                    return false;
                }
            }
            return true;
        }

        const leftRec = leftObj as AgentStateRequestCoverageRecord;
        const rightRec = rightObj as AgentStateRequestCoverageRecord;
        let leftKeyCount = 0;
        for (const key in leftRec) {
            if (!hasOwnRecordKey(leftRec, key)) continue;
            const leftVal = leftRec[key];
            if (isJsonOmittedValue(leftVal)) continue;
            leftKeyCount += 1;
            if (!hasOwnRecordKey(rightRec, key)) return false;
            const rightVal = rightRec[key];
            if (isJsonOmittedValue(rightVal)) return false;
            if (!areJsonNodesEquivalent(leftVal, rightVal, false, seenLeft, seenRight)) {
                return false;
            }
        }

        let rightKeyCount = 0;
        for (const key in rightRec) {
            if (!hasOwnRecordKey(rightRec, key)) continue;
            if (!isJsonOmittedValue(rightRec[key])) rightKeyCount += 1;
        }
        return leftKeyCount === rightKeyCount;
    } finally {
        seenLeft.delete(leftObj);
        seenRight.delete(rightObj);
    }
}

function areJsonValuesEquivalent(left: unknown, right: unknown): boolean {
    try {
        return areJsonNodesEquivalent(left, right, false, new Set(), new Set());
    } catch {
        return false;
    }
}

function listIncludes(values: readonly string[] | undefined, value: string | null): boolean {
    return !!value && Array.isArray(values) && values.includes(value);
}

function hasEquivalentCompletionMetadata(
    completed: AgentStateRequestCoverageRecord,
    options: AgentStateRequestCoverageOptions,
): boolean {
    const statuses = options.equivalentCompletedStatuses;
    if (Array.isArray(statuses) && statuses.length > 0 && !listIncludes(statuses, readString(completed.status))) {
        return false;
    }

    const reasons = options.equivalentCompletedReasons;
    if (Array.isArray(reasons) && reasons.length > 0 && !listIncludes(reasons, readString(completed.reason))) {
        return false;
    }

    return true;
}

function hasTerminalCompletionStatus(completed: AgentStateRequestCoverageRecord): boolean {
    const status = readString(completed.status);
    return !!status && status !== 'pending';
}

function haveEquivalentOwners(
    request: AgentStateRequestCoverageRecord,
    completed: AgentStateRequestCoverageRecord,
): boolean {
    const requestOwner = readRecord(request.owner);
    const completedOwner = readRecord(completed.owner);
    return !(requestOwner || completedOwner) || areJsonValuesEquivalent(requestOwner, completedOwner);
}

function hasOwnRecordKey(record: AgentStateRequestCoverageRecord, key: string): boolean {
    return Object.prototype.hasOwnProperty.call(record, key);
}

function resolveEquivalentCompletionWindowMs(options: AgentStateRequestCoverageOptions): number {
    return typeof options.equivalentCompletionWindowMs === 'number'
        && Number.isFinite(options.equivalentCompletionWindowMs)
        && options.equivalentCompletionWindowMs >= 0
        ? options.equivalentCompletionWindowMs
        : DEFAULT_AGENT_STATE_EQUIVALENT_REQUEST_COMPLETION_WINDOW_MS;
}

function areEquivalentCrossIdRequests(params: Readonly<{
    request: AgentStateRequestCoverageRecord;
    completed: AgentStateRequestCoverageRecord;
    options: AgentStateRequestCoverageOptions;
}>): boolean {
    const source = readString(params.request.source);
    if (!listIncludes(params.options.equivalentSources, source)) return false;
    if (readString(params.completed.source) !== source) return false;
    if (!hasEquivalentCompletionMetadata(params.completed, params.options)) return false;

    const tool = readString(params.request.tool);
    if (!tool || readString(params.completed.tool) !== tool) return false;

    const requestKind = readString(params.request.kind);
    const completedKind = readString(params.completed.kind);
    if (requestKind && completedKind && requestKind !== completedKind) return false;

    // Check cheap O(1) timestamp window before deep payload / owner comparison.
    const requestCreatedAt = readNumber(params.request.createdAt);
    const completedAt = readAgentStateRequestCompletedAt(params.completed);
    if (requestCreatedAt === null || completedAt <= 0) return false;
    if (Math.abs(requestCreatedAt - completedAt) > resolveEquivalentCompletionWindowMs(params.options)) {
        return false;
    }

    if (!haveEquivalentOwners(params.request, params.completed)) return false;

    return areJsonValuesEquivalent(params.request.arguments, params.completed.arguments);
}

function areEquivalentSameIdRequests(params: Readonly<{
    request: AgentStateRequestCoverageRecord;
    completed: AgentStateRequestCoverageRecord;
    options: AgentStateRequestCoverageOptions;
}>): boolean {
    const source = readString(params.request.source);
    if (!listIncludes(params.options.equivalentSources, source)) return false;
    if (readString(params.completed.source) !== source) return false;
    if (!hasEquivalentCompletionMetadata(params.completed, params.options)) return false;

    const tool = readString(params.request.tool);
    if (!tool || readString(params.completed.tool) !== tool) return false;

    const requestKind = readString(params.request.kind);
    const completedKind = readString(params.completed.kind);
    if (requestKind && completedKind && requestKind !== completedKind) return false;

    const requestSource = readString(params.request.source);
    const completedSource = readString(params.completed.source);
    if ((requestSource || completedSource) && requestSource !== completedSource) return false;

    const requestCreatedAt = readNumber(params.request.createdAt);
    const completedAt = readAgentStateRequestCompletedAt(params.completed);
    if (requestCreatedAt === null || completedAt <= 0) return false;
    if (Math.abs(requestCreatedAt - completedAt) > resolveEquivalentCompletionWindowMs(params.options)) {
        return false;
    }

    if (!haveEquivalentOwners(params.request, params.completed)) return false;

    if (
        hasOwnRecordKey(params.completed, 'arguments')
        && !areJsonValuesEquivalent(params.request.arguments, params.completed.arguments)
    ) {
        return false;
    }

    return true;
}

function areSameIdTerminalCompletedRequests(params: Readonly<{
    request: AgentStateRequestCoverageRecord;
    completed: AgentStateRequestCoverageRecord;
}>): boolean {
    if (!hasTerminalCompletionStatus(params.completed)) return false;

    const tool = readString(params.request.tool);
    if (!tool || readString(params.completed.tool) !== tool) return false;

    const requestKind = readString(params.request.kind);
    const completedKind = readString(params.completed.kind);
    if (requestKind && completedKind && requestKind !== completedKind) return false;

    const requestSource = readString(params.request.source);
    const completedSource = readString(params.completed.source);
    if ((requestSource || completedSource) && requestSource !== completedSource) return false;

    const requestCreatedAt = readNumber(params.request.createdAt);
    const completedAt = readAgentStateRequestCompletedAt(params.completed);
    if (requestCreatedAt === null || completedAt <= 0 || completedAt < requestCreatedAt) return false;

    if (!haveEquivalentOwners(params.request, params.completed)) return false;

    return areJsonValuesEquivalent(params.request.arguments, params.completed.arguments);
}

export function isAgentStateRequestCoveredByCompletedRequests(params: Readonly<{
    requestId: string;
    request: unknown;
    completedRequests: Record<string, unknown> | null | undefined;
    options?: AgentStateRequestCoverageOptions;
}>): boolean {
    const request = readRecord(params.request);
    const completedRequests = params.completedRequests;
    if (!request || !completedRequests || typeof completedRequests !== 'object') return false;

    const sameIdCompleted = completedRequests[params.requestId];
    const sameIdCompletedRecord = readRecord(sameIdCompleted);
    const options = params.options ?? {};
    if (
        sameIdCompletedRecord
        && areSameIdTerminalCompletedRequests({ request, completed: sameIdCompletedRecord })
    ) {
        return true;
    }
    if (
        sameIdCompletedRecord
        && areEquivalentSameIdRequests({ request, completed: sameIdCompletedRecord, options })
    ) {
        return true;
    }

    if (!Array.isArray(options.equivalentSources) || options.equivalentSources.length === 0) {
        return false;
    }

    for (const completedId in completedRequests) {
        if (!hasOwnRecordKey(completedRequests, completedId) || completedId === params.requestId) continue;
        const completed = readRecord(completedRequests[completedId]);
        if (!completed) continue;
        if (areEquivalentCrossIdRequests({ request, completed, options })) {
            return true;
        }
    }

    return false;
}
