import type {ReducerMessage, ReducerState} from '../reducer.js';
import {normalizeTranscriptSeq} from '../../messages/transcriptOrdering.js';
import {readSubAgentToolSidechainId} from '@happier-dev/protocol/tools/v2/subAgentFamilies';

type IndexedRow = {message: ReducerMessage; realID: string | null; localId: string | null; toolId: string | null; declaredSidechainId: string | null; ordinal: number};
export type TranscriptMetadataIndex = {
    byId: Map<string, Set<ReducerMessage>>;
    byLocalId: Map<string, Set<ReducerMessage>>;
    sidechainByMessageId: Map<string, string>;
    sidechainAssistantModels: Map<string, { modelId: string; seq?: number | null; createdAt: number }>;
    /** Sidechain tool-call owners keyed by `tool.id -> (messageId -> sidechainId)` for O(1) lookup. */
    sidechainToolsByToolId: Map<string, Map<string, string>>;
    parentsByDeclaredSidechainId: Map<string, Set<ReducerMessage>>;
    rows: Map<string, IndexedRow>;
    clearableMetadataRowIds: Set<string>;
    lastMainMessageId: string | null;
    completedRequestHistoryStartAt: number | null;
};

function remove(map: Map<string, Set<ReducerMessage>>, key: string | null, message: ReducerMessage) {
    if (!key) return;
    const rows = map.get(key);
    rows?.delete(message);
    if (rows?.size === 0) map.delete(key);
}

function add(map: Map<string, Set<ReducerMessage>>, key: string | null, message: ReducerMessage) {
    if (!key) return;
    let rows = map.get(key);
    if (!rows) map.set(key, rows = new Set());
    rows.add(message);
}

function removeSidechainTool(index: TranscriptMetadataIndex, toolId: string | null, messageId: string): void {
    if (!toolId) return;
    const owners = index.sidechainToolsByToolId.get(toolId);
    if (!owners) return;
    owners.delete(messageId);
    if (owners.size === 0) index.sidechainToolsByToolId.delete(toolId);
}

function addSidechainTool(index: TranscriptMetadataIndex, toolId: string | null, messageId: string, sidechainId: string): void {
    if (!toolId) return;
    let owners = index.sidechainToolsByToolId.get(toolId);
    if (!owners) {
        owners = new Map();
        index.sidechainToolsByToolId.set(toolId, owners);
    }
    owners.set(messageId, sidechainId);
}

export function syncClearableTranscriptMetadataRow(index: TranscriptMetadataIndex, message: ReducerMessage): void {
    if (message.followDeliveryProjection !== undefined || message.messageActionReference !== undefined) {
        index.clearableMetadataRowIds.add(message.id);
    } else {
        index.clearableMetadataRowIds.delete(message.id);
    }
}

/** Register a sidechain child immediately on insertion so same-batch tool results resolve in O(1). */
export function indexSidechainRow(index: TranscriptMetadataIndex, message: ReducerMessage, sidechainId: string): void {
    index.sidechainByMessageId.set(message.id, sidechainId);
    const toolId = typeof message.tool?.id === 'string' && message.tool.id.length > 0 ? message.tool.id : null;
    if (toolId) {
        addSidechainTool(index, toolId, message.id, sidechainId);
    }
}

/** Rows are append/upsert-only. Ordering coordinates may be filled or advanced,
 * never removed; retain the same seq/time/insertion-order tie break as Map traversal. */
export function indexTranscriptRow(index: TranscriptMetadataIndex, message: ReducerMessage): void {
    const previous = index.rows.get(message.id);
    const tool = message.tool;
    const nextToolId = typeof tool?.id === 'string' && tool.id.length > 0 ? tool.id : null;
    const declaredSidechainId = tool
        ? readSubAgentToolSidechainId({ input: tool.input, result: tool.result }, tool.name)
        : null;
    const sidechainId = index.sidechainByMessageId.get(message.id);
    if (sidechainId) {
        if (previous && previous.toolId !== nextToolId) {
            removeSidechainTool(index, previous.toolId, message.id);
        }
        if (nextToolId) {
            addSidechainTool(index, nextToolId, message.id, sidechainId);
        }
    }
    if (previous?.message !== message || previous.realID !== message.realID || previous.localId !== message.localId
        || previous.toolId !== nextToolId || previous.declaredSidechainId !== declaredSidechainId) {
        if (previous) {
            remove(index.byId, previous.realID, previous.message);
            remove(index.byLocalId, previous.localId, previous.message);
            remove(index.parentsByDeclaredSidechainId, previous.declaredSidechainId, previous.message);
        }
        add(index.byId, message.realID, message);
        add(index.byLocalId, message.localId, message);
        add(index.parentsByDeclaredSidechainId, declaredSidechainId, message);
        index.rows.set(message.id, {message, realID: message.realID, localId: message.localId, toolId: nextToolId, declaredSidechainId,
            ordinal: previous?.ordinal ?? index.rows.size});
    }
    syncClearableTranscriptMetadataRow(index, message);
    if (sidechainId !== undefined) return;
    const seq = normalizeTranscriptSeq(message.seq);
    if ((seq !== null || message.realID !== null) && Number.isFinite(message.createdAt)) {
        index.completedRequestHistoryStartAt = Math.min(index.completedRequestHistoryStartAt ?? message.createdAt, message.createdAt);
    }
    indexMainPosition(index, message, seq);
}

function indexMainPosition(index: TranscriptMetadataIndex, message: ReducerMessage, seq: number | null): void {
    const last = index.lastMainMessageId ? index.rows.get(index.lastMainMessageId) : undefined;
    const lastSeq = normalizeTranscriptSeq(last?.message.seq);
    const later = !last || (seq !== null && lastSeq === null)
        || (seq !== null && lastSeq !== null && seq > lastSeq)
        || (seq === lastSeq && (message.createdAt > last.message.createdAt
            || (message.createdAt === last.message.createdAt && index.rows.get(message.id)!.ordinal >= last.ordinal)));
    if (later) index.lastMainMessageId = message.id;
}

/** A permission row promoted into a sidechain no longer anchors the main stream. */
export function forgetMainTranscriptPosition(index: TranscriptMetadataIndex, messageId: string): void {
    if (index.lastMainMessageId !== messageId) return;
    index.lastMainMessageId = null;
    for (const [id, row] of index.rows) {
        if (!index.sidechainByMessageId.has(id)) indexMainPosition(index, row.message, normalizeTranscriptSeq(row.message.seq));
    }
}

/** Hydrated/legacy reducers pay one census. Ordinary applies update only changed rows. */
export function readTranscriptIndex(state: ReducerState): TranscriptMetadataIndex {
    if (state.transcriptMetadataIndex) return state.transcriptMetadataIndex;
    const index: TranscriptMetadataIndex = {byId: new Map(), byLocalId: new Map(), sidechainByMessageId: new Map(),
        sidechainAssistantModels: new Map(), sidechainToolsByToolId: new Map(),
        parentsByDeclaredSidechainId: new Map(), rows: new Map(),
        clearableMetadataRowIds: new Set(), lastMainMessageId: null, completedRequestHistoryStartAt: null};
    for (const [sidechainId, chain] of state.sidechains) {
        for (const row of chain) indexSidechainRow(index, row, sidechainId);
    }
    for (const row of state.messages.values()) indexTranscriptRow(index, row);
    for (const chain of state.sidechains.values()) {
        for (const row of chain) indexTranscriptRow(index, row);
    }
    state.transcriptMetadataIndex = index;
    return index;
}
