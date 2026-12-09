import { isMemorySessionSearchHitV1, isMemoryExternalTranscriptSearchHitV1 } from '@happier-dev/protocol/memory/memorySearch';
import type { ConversationSearchHit, ConversationSearchResult } from './searchConversations';

function encodeKeyPart(value: string | null | undefined): string {
    if (value === undefined) return 'u';
    if (value === null) return 'n';
    return `s${value.length}:${value}`;
}

function tupleKey3(a: string | null | undefined, b: string | null | undefined, c: string | null | undefined): string {
    return `${encodeKeyPart(a)}|${encodeKeyPart(b)}|${encodeKeyPart(c)}`;
}

function tupleKey4(
    a: string | null | undefined,
    b: string | null | undefined,
    c: string | null | undefined,
    d: string | null | undefined,
): string {
    return `${encodeKeyPart(a)}|${encodeKeyPart(b)}|${encodeKeyPart(c)}|${encodeKeyPart(d)}`;
}

function tupleKey5(
    a: string | null | undefined,
    b: string | null | undefined,
    c: string | null | undefined,
    d: string | null | undefined,
    e: string | null | undefined,
): string {
    return `${encodeKeyPart(a)}|${encodeKeyPart(b)}|${encodeKeyPart(c)}|${encodeKeyPart(d)}|${encodeKeyPart(e)}`;
}

function hitTime(row: ConversationSearchHit): number {
    return row.mode === 'standard' ? row.candidate.updatedAtMs
        : 'createdAtToMs' in row.hit && typeof row.hit.createdAtToMs === 'number' ? row.hit.createdAtToMs : 0;
}

type NativeConversationIdentity = Readonly<{ id: string; sourceKey: string; agentId: string }>;

function nativeConversation(row: ConversationSearchHit): NativeConversationIdentity | null {
    if (row.mode === 'standard') {
        return {
            id: tupleKey3(row.machineId, row.agentId, row.candidate.remoteSessionId),
            sourceKey: row.sourceKey,
            agentId: row.agentId,
        };
    }
    if (isMemoryExternalTranscriptSearchHitV1(row.hit)) {
        return {
            id: tupleKey3(row.machineId, row.hit.source.agentId, row.hit.source.nativeSessionId),
            sourceKey: row.hit.source.sourceKey,
            agentId: row.hit.source.agentId,
        };
    }
    return null;
}

/** One native conversation belongs to the first configured source that returned it.
 * Keep the original row (including source/link data) for opening, and leave each
 * producer's continuation/coverage alone: its later pages may have unique hits.
 */
export function mergeConversationSearchHits(
    rows: readonly ConversationSearchHit[],
    sources: ConversationSearchResult['sources'] = [],
): ConversationSearchHit[] {
    if (rows.length === 0) return [];
    const sourceOrder = new Map<string, number>();
    for (let i = 0; i < sources.length; i += 1) {
        const source = sources[i]!;
        sourceOrder.set(tupleKey3(source.machineId, source.agentId, source.sourceKey), i);
    }

    const owners = new Map<string, Readonly<{ sourceKey: string; order: number }>>();
    const entries = new Array<{ row: ConversationSearchHit; time: number; identity: NativeConversationIdentity | null }>(rows.length);
    for (let i = 0; i < rows.length; i += 1) {
        const row = rows[i]!;
        const identity = nativeConversation(row);
        entries[i] = { row, time: hitTime(row), identity };
        if (!identity) continue;
        const order = sourceOrder.get(tupleKey3(row.machineId, identity.agentId, identity.sourceKey)) ?? Number.POSITIVE_INFINITY;
        const owner = owners.get(identity.id);
        if (!owner || order < owner.order) owners.set(identity.id, { sourceKey: identity.sourceKey, order });
    }

    entries.sort((a, b) => b.time - a.time);
    const sessions = new Set<string>();
    const native = new Set<string>();
    const merged: ConversationSearchHit[] = [];
    for (let i = 0; i < entries.length; i += 1) {
        const { row, identity } = entries[i]!;
        if (identity && owners.get(identity.id)?.sourceKey !== identity.sourceKey) continue;
        if (row.mode === 'indexed' && isMemorySessionSearchHitV1(row.hit)) {
            const id = row.hit.sessionId.trim();
            if (!id || sessions.has(id)) continue;
            sessions.add(id);
        } else if (row.mode === 'indexed' && isMemoryExternalTranscriptSearchHitV1(row.hit)) {
            const id = tupleKey5(row.machineId, row.hit.source.agentId, row.hit.source.sourceKey, row.hit.source.nativeSessionId, row.hit.sourceItemId);
            const indexedKey = `indexed:${id}`;
            if (native.has(indexedKey) || native.has(`scanned:${id}`)) continue;
            native.add(indexedKey);
        } else if (row.mode === 'standard') {
            if (row.candidate.linkedSessionId) {
                const sessionId = row.candidate.linkedSessionId.trim();
                if (sessions.has(sessionId)) continue;
                sessions.add(sessionId);
            }
            // A standard scan returns one hit per native candidate. A later
            // changed-file pass can select a different message in that candidate.
            const id = tupleKey4(row.machineId, row.agentId, row.sourceKey,
                row.candidate.candidateKey ?? row.candidate.remoteSessionId);
            const matchId = tupleKey5(row.machineId, row.agentId, row.sourceKey,
                row.candidate.remoteSessionId, row.candidate.match?.sourceItemId);
            const candidateKey = `candidate:${id}`;
            if (native.has(candidateKey) || native.has(`indexed:${matchId}`)) continue;
            native.add(candidateKey);
            native.add(`scanned:${matchId}`);
        }
        merged.push(row);
    }
    return merged;
}
