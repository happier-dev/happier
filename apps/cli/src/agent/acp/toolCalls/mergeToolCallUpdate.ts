import { formatMcpToolWireNameV1 } from '@happier-dev/protocol/mcp/servers/tools/mcpToolIdentityV1';
import { createHash, type Hash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

import { splitAcpCommandContent } from './toolNameResolverInput';

import type {
    AcpToolIdentity,
    AcpToolLifecycleStatus,
    AcpToolMetadata,
    AcpToolObservation,
    MergedAcpToolCall,
    MergedAcpToolResult,
} from './types';

export type MutableAcpToolCallRecord = {
    identity: AcpToolIdentity;
    sessionId: string;
    turnId: string;
    sidechainId: string | null;
    toolCallId: string;
    revision: number;
    observedAtMs: number;
    status: AcpToolLifecycleStatus;
    semanticName?: string;
    name?: string;
    toolMetadata?: AcpToolMetadata;
    title?: string;
    kind?: string;
    rawInput?: unknown;
    hasRawInput: boolean;
    rawOutput?: unknown;
    hasRawOutput: boolean;
    content?: readonly unknown[];
    contentReportedWhilePending?: true;
    locations?: readonly unknown[];
    error?: unknown;
    hasError: boolean;
    payloadCompacted: boolean;
    rawInputDigest?: string;
    rawOutputDigest?: string;
    contentDigest?: string;
    locationsDigest?: string;
    errorDigest?: string;
    resultPublished: boolean;
    publishedResultOutputDigest?: string;
    publishedResultCommandContentDigest?: string;
    publishedResultIsError?: boolean;
    publishedResultToolName?: string;
};

const TERMINAL_STATUSES = new Set<AcpToolLifecycleStatus>(['completed', 'failed', 'cancelled']);
const GENERIC_TOOL_IDENTITIES = new Set(['', 'unknown', 'other', 'tool']);
const STATUS_RANK: Readonly<Record<AcpToolLifecycleStatus, number>> = {
    pending: 0,
    running: 1,
    completed: 2,
    failed: 2,
    cancelled: 2,
};

function hasOwn(value: object, key: PropertyKey): boolean {
    return Object.prototype.hasOwnProperty.call(value, key);
}

function isGenericToolIdentity(value: string): boolean {
    return GENERIC_TOOL_IDENTITIES.has(value.trim().toLowerCase());
}

function normalizeStatus(value: string | null | undefined): AcpToolLifecycleStatus | null {
    switch (value?.trim().toLowerCase()) {
        case 'pending':
        case 'waiting':
        case 'waiting_for_permission':
            return 'pending';
        case 'running':
        case 'in_progress':
        case 'in-progress':
            return 'running';
        case 'completed':
        case 'complete':
        case 'success':
        case 'succeeded':
            return 'completed';
        case 'failed':
        case 'error':
            return 'failed';
        case 'cancelled':
        case 'canceled':
            return 'cancelled';
        default:
            return null;
    }
}

export function isAcpToolTerminalStatus(status: AcpToolLifecycleStatus): status is Extract<
    AcpToolLifecycleStatus,
    'completed' | 'failed' | 'cancelled'
> {
    return TERMINAL_STATUSES.has(status);
}

export function createMutableAcpToolCallRecord(
    observation: AcpToolObservation,
    identity: AcpToolIdentity,
): MutableAcpToolCallRecord {
    return {
        identity,
        sessionId: observation.sessionId,
        turnId: observation.turnId,
        sidechainId: observation.sidechainId,
        toolCallId: observation.toolCallId,
        revision: 0,
        observedAtMs: observation.observedAtMs,
        status: 'pending',
        hasRawInput: false,
        hasRawOutput: false,
        hasError: false,
        payloadCompacted: false,
        resultPublished: false,
    };
}

function updatePayloadHash(hash: Hash, value: unknown, seen: Set<object>): void {
    if (value === undefined) { hash.update('u;'); return; }
    if (value === null) { hash.update('n;'); return; }
    if (typeof value === 'boolean') { hash.update(value ? 'b1;' : 'b0;'); return; }
    if (typeof value === 'number') {
        hash.update(Object.is(value, -0) ? 'd-0;' : `d${String(value)};`);
        return;
    }
    if (typeof value === 'string') {
        hash.update(`s${value.length}:`);
        hash.update(value);
        hash.update(';');
        return;
    }
    if (typeof value === 'bigint') { hash.update(`i${value.toString()};`); return; }
    if (typeof value !== 'object') { hash.update(`x${typeof value}:${String(value)};`); return; }
    if (seen.has(value as object)) { hash.update('c;'); return; }
    seen.add(value as object);
    try {
        if (Array.isArray(value)) {
            hash.update(`a${value.length}[`);
            for (let i = 0; i < value.length; i += 1) {
                updatePayloadHash(hash, value[i], seen);
            }
            hash.update('];');
            return;
        }
        if (ArrayBuffer.isView(value)) {
            hash.update(`v${value.constructor.name}:${value.byteLength}:`);
            hash.update(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
            hash.update(';');
            return;
        }
        if (value instanceof Date) {
            hash.update(`t${Number.isNaN(value.getTime()) ? 'NaN' : value.toISOString()};`);
            return;
        }
        if (value instanceof RegExp) {
            hash.update(`r${value.source}/${value.flags};`);
            return;
        }
        const record = value as Record<string, unknown>;
        const keys = Object.keys(record).sort();
        hash.update(`o${keys.length}{`);
        for (const key of keys) {
            hash.update(`k${key.length}:`);
            hash.update(key);
            hash.update('=');
            updatePayloadHash(hash, record[key], seen);
        }
        hash.update('};');
    } finally {
        seen.delete(value as object);
    }
}

function fingerprintAcpPayload(value: unknown): string {
    const hash = createHash('sha256');
    updatePayloadHash(hash, value, new Set());
    return hash.digest('hex');
}

/**
 * Releases heavy raw payloads retained on finalized tombstones while preserving
 * compact SHA-256 fingerprints so duplicate detection and late enrichment stay exact.
 */
export function compactAcpToolCallRecord(record: MutableAcpToolCallRecord): void {
    if (record.hasRawInput && record.rawInput !== undefined) {
        record.rawInputDigest = fingerprintAcpPayload(record.rawInput);
        record.rawInput = undefined;
    }
    if (record.hasRawOutput && record.rawOutput !== undefined) {
        record.rawOutputDigest = fingerprintAcpPayload(record.rawOutput);
        record.rawOutput = undefined;
    }
    if (record.content !== undefined) {
        record.contentDigest = fingerprintAcpPayload(record.content);
        record.content = undefined;
    }
    if (record.locations !== undefined) {
        record.locationsDigest = fingerprintAcpPayload(record.locations);
        record.locations = undefined;
    }
    if (record.hasError && record.error !== undefined) {
        record.errorDigest = fingerprintAcpPayload(record.error);
        record.error = undefined;
    }
    record.payloadCompacted = true;
}

function valuesEqual(left: unknown, right: unknown): boolean {
    if (Object.is(left, right)) return true;
    if (typeof left !== 'object' || left === null || typeof right !== 'object' || right === null) {
        return false;
    }
    return isDeepStrictEqual(left, right);
}

function assignIfChanged<T>(record: MutableAcpToolCallRecord, key: keyof MutableAcpToolCallRecord, value: T): boolean {
    if (valuesEqual(record[key], value)) {
        return false;
    }
    (record as Record<keyof MutableAcpToolCallRecord, unknown>)[key] = value;
    return true;
}

export function mergeAcpToolObservation(
    record: MutableAcpToolCallRecord,
    observation: AcpToolObservation,
): boolean {
    let changed = false;
    const patch = observation.patch;

    if (typeof patch.name === 'string' && patch.name.trim().length > 0) {
        changed = assignIfChanged(record, 'name', patch.name) || changed;
    }
    if (patch.toolMetadata !== undefined) {
        const mergedMetadata = Object.freeze({
            ...record.toolMetadata,
            ...patch.toolMetadata,
        });
        changed = assignIfChanged(record, 'toolMetadata', mergedMetadata) || changed;
    }

    if (
        record.name === undefined
        && record.toolMetadata?.mcp === undefined
        && observation.semanticName !== undefined
        && observation.semanticName !== null
        && observation.semanticName.trim().length > 0
    ) {
        const currentName = record.semanticName;
        if (currentName === undefined || isGenericToolIdentity(currentName) || !isGenericToolIdentity(observation.semanticName)) {
            changed = assignIfChanged(record, 'semanticName', observation.semanticName) || changed;
        }
    }
    if (hasOwn(patch, 'title') && patch.title !== undefined) {
        changed = assignIfChanged(record, 'title', patch.title ?? undefined) || changed;
    }
    if (hasOwn(patch, 'kind') && patch.kind !== undefined) {
        if (
            patch.kind === null
            || record.kind === undefined
            || isGenericToolIdentity(record.kind)
            || !isGenericToolIdentity(patch.kind)
        ) {
            changed = assignIfChanged(record, 'kind', patch.kind ?? undefined) || changed;
        }
    }
    if (hasOwn(patch, 'rawInput') && patch.rawInput !== undefined) {
        if (record.payloadCompacted && record.rawInput === undefined && record.rawInputDigest !== undefined) {
            if (fingerprintAcpPayload(patch.rawInput) !== record.rawInputDigest) {
                record.rawInput = patch.rawInput;
                record.rawInputDigest = undefined;
                changed = true;
            }
        } else {
            changed = assignIfChanged(record, 'rawInput', patch.rawInput) || changed;
            record.rawInputDigest = undefined;
        }
        changed = !record.hasRawInput || changed;
        record.hasRawInput = true;
    }
    const hasContentUpdate = hasOwn(patch, 'content') && patch.content !== undefined;
    const nextContent = patch.content ?? undefined;
    const emptyContent = nextContent?.length === 0;
    const hadPendingCommandContent = hasContentUpdate && record.contentReportedWhilePending
        && (emptyContent || patch.rawOutput === undefined)
        && splitAcpCommandContent(snapshotAcpToolCall(record)) !== null;
    // The legacy adapter can forward the empty content array itself as output.
    const rawOutput = hadPendingCommandContent && emptyContent && patch.rawOutput === nextContent
        ? undefined : patch.rawOutput;
    if (hasOwn(patch, 'rawOutput') && rawOutput !== undefined) {
        if (record.payloadCompacted && record.rawOutput === undefined && record.rawOutputDigest !== undefined) {
            if (fingerprintAcpPayload(rawOutput) !== record.rawOutputDigest) {
                record.rawOutput = rawOutput;
                record.rawOutputDigest = undefined;
                changed = true;
            }
        } else {
            changed = assignIfChanged(record, 'rawOutput', rawOutput) || changed;
            record.rawOutputDigest = undefined;
        }
        changed = !record.hasRawOutput || changed;
        record.hasRawOutput = true;
    } else if (hadPendingCommandContent && record.hasRawOutput && valuesEqual(record.rawOutput, record.content)) {
        record.hasRawOutput = false;
        record.rawOutput = undefined;
        record.rawOutputDigest = undefined;
        changed = true;
    }
    if (hasOwn(patch, 'error') && patch.error !== undefined) {
        if (record.payloadCompacted && record.error === undefined && record.errorDigest !== undefined) {
            if (fingerprintAcpPayload(patch.error) !== record.errorDigest) {
                record.error = patch.error;
                record.errorDigest = undefined;
                changed = true;
            }
        } else {
            changed = assignIfChanged(record, 'error', patch.error) || changed;
            record.errorDigest = undefined;
        }
        changed = !record.hasError || changed;
        record.hasError = true;
    }
    const nextStatus = normalizeStatus(patch.status);
    if (nextStatus !== null) {
        const currentIsTerminal = isAcpToolTerminalStatus(record.status);
        const nextIsTerminal = isAcpToolTerminalStatus(nextStatus);
        if ((currentIsTerminal && nextIsTerminal) || (!currentIsTerminal && STATUS_RANK[nextStatus] >= STATUS_RANK[record.status])) {
            changed = assignIfChanged(record, 'status', nextStatus) || changed;
        }
    }

    if (hasContentUpdate && !(hadPendingCommandContent && emptyContent)) {
        // An empty command update carries no new context to replace the pending description.
        changed = assignIfChanged(record, 'contentReportedWhilePending',
            nextContent !== undefined && record.status === 'pending' ? true : undefined) || changed;
        if (record.payloadCompacted && record.content === undefined && record.contentDigest !== undefined) {
            if (nextContent === undefined) {
                record.contentDigest = undefined;
                changed = true;
            } else if (fingerprintAcpPayload(nextContent) !== record.contentDigest) {
                record.content = Object.freeze([...nextContent]);
                record.contentDigest = undefined;
                changed = true;
            }
        } else if (!valuesEqual(record.content, nextContent)) {
            record.content = nextContent === undefined ? undefined : Object.freeze([...nextContent]);
            record.contentDigest = undefined;
            changed = true;
        }
    }
    if (hasOwn(patch, 'locations') && patch.locations !== undefined) {
        const nextLocations = patch.locations === null ? undefined : patch.locations;
        if (record.payloadCompacted && record.locations === undefined && record.locationsDigest !== undefined) {
            if (nextLocations === undefined) {
                record.locationsDigest = undefined;
                changed = true;
            } else if (fingerprintAcpPayload(nextLocations) !== record.locationsDigest) {
                record.locations = Object.freeze([...nextLocations]);
                record.locationsDigest = undefined;
                changed = true;
            }
        } else if (!valuesEqual(record.locations, nextLocations)) {
            record.locations = nextLocations === undefined ? undefined : Object.freeze([...nextLocations]);
            record.locationsDigest = undefined;
            changed = true;
        }
    }

    record.revision = observation.revision;
    record.observedAtMs = observation.observedAtMs;
    return changed;
}

function resolveToolName(record: MutableAcpToolCallRecord): string {
    const mcp = record.toolMetadata?.mcp;
    return mcp ? formatMcpToolWireNameV1(mcp.server, mcp.tool) : record.name ?? record.semanticName ?? record.kind ?? 'other';
}

export function snapshotAcpToolCall(record: MutableAcpToolCallRecord): MergedAcpToolCall {
    return Object.freeze({
        sessionId: record.sessionId,
        turnId: record.turnId,
        sidechainId: record.sidechainId,
        toolCallId: record.toolCallId,
        localId: record.identity.callLocalId,
        resultLocalId: record.identity.resultLocalId,
        toolName: resolveToolName(record),
        ...(record.name !== undefined ? { name: record.name } : {}),
        ...(record.toolMetadata !== undefined ? { toolMetadata: record.toolMetadata } : {}),
        ...(record.title !== undefined ? { title: record.title } : {}),
        ...(record.kind !== undefined ? { kind: record.kind } : {}),
        status: record.status,
        ...(record.hasRawInput && (!record.payloadCompacted || record.rawInput !== undefined) ? { rawInput: record.rawInput } : {}),
        ...(record.content !== undefined ? {
            content: record.content,
            ...(record.contentReportedWhilePending ? { contentReportedWhilePending: true as const } : {}),
        } : {}),
        ...(record.locations !== undefined ? { locations: record.locations } : {}),
        observedAtMs: record.observedAtMs,
    });
}

export function snapshotAcpToolResult(record: MutableAcpToolCallRecord, call: MergedAcpToolCall): MergedAcpToolResult | null {
    if (!isAcpToolTerminalStatus(record.status)) {
        return null;
    }
    const commandBlocks = splitAcpCommandContent(call);
    const rawOutputIsPendingContent = commandBlocks !== null && call.contentReportedWhilePending
        && valuesEqual(record.rawOutput, call.content);
    return Object.freeze({
        sessionId: record.sessionId,
        turnId: record.turnId,
        sidechainId: record.sidechainId,
        toolCallId: record.toolCallId,
        localId: record.identity.resultLocalId,
        callLocalId: record.identity.callLocalId,
        toolName: resolveToolName(record),
        status: record.status,
        ...(record.hasRawOutput && !rawOutputIsPendingContent && (!record.payloadCompacted || record.rawOutput !== undefined)
            ? { rawOutput: record.rawOutput } : {}),
        ...(record.hasError && (!record.payloadCompacted || record.error !== undefined) ? { error: record.error } : {}),
        ...(commandBlocks?.output.length ? { commandContent: commandBlocks.output } : {}),
        isError: record.status !== 'completed' || record.hasError,
        observedAtMs: record.observedAtMs,
    });
}

/**
 * Claims publication for the first result or a materially changed result projection. Runtime
 * consumers use the stable result local ID to revise one durable logical row.
 */
export function claimAcpToolResultPublication(
    record: MutableAcpToolCallRecord,
    result: MergedAcpToolResult | null,
): boolean {
    if (result === null) return false;
    const hasRawOutput = hasOwn(result, 'rawOutput');
    const hasError = !hasRawOutput && hasOwn(result, 'error');
    const outputDigest = hasRawOutput
        ? `o:${fingerprintAcpPayload(result.rawOutput)}`
        : hasError
            ? `e:${fingerprintAcpPayload(result.error)}`
            // Compaction also fingerprints an ACP fallback that was excluded from the result.
            : record.payloadCompacted && record.rawOutputDigest !== undefined
                && record.publishedResultOutputDigest === `o:${record.rawOutputDigest}`
                ? record.publishedResultOutputDigest
                : record.payloadCompacted && record.errorDigest !== undefined
                    ? `e:${record.errorDigest}`
                    : 'u:';
    const commandContentDigest = result.commandContent
        ? fingerprintAcpPayload(result.commandContent)
        : record.payloadCompacted && record.content === undefined && record.contentDigest !== undefined
            ? record.publishedResultCommandContentDigest
            : undefined;
    if (
        record.resultPublished
        && record.publishedResultIsError === result.isError
        && record.publishedResultToolName === result.toolName
        && record.publishedResultOutputDigest === outputDigest
        && record.publishedResultCommandContentDigest === commandContentDigest
    ) {
        return false;
    }
    record.resultPublished = true;
    record.publishedResultOutputDigest = outputDigest;
    record.publishedResultCommandContentDigest = commandContentDigest;
    record.publishedResultIsError = result.isError;
    record.publishedResultToolName = result.toolName;
    return true;
}
