import { decodeStoredSessionMessages } from "@/storage/sessionMessageContent";
import type { SessionStoredMessageContentEnvelope } from '@happier-dev/protocol/sessions/messages/sessionStoredMessageContent';
import { isStoredJsonContentEnvelopeModeCompatible } from '@happier-dev/protocol/storage/storedJsonContentEnvelope';
import { db } from '@/storage/db';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import type { HomeSearchCanonicalMessage, HomeSearchCanonicalPageReader } from './homeSearchIndexer';

/**
 * Fast-path parser equivalent to `SessionStoredMessageContentSchema` for high-volume
 * canonical transcript pages, avoiding per-row Zod pipe + discriminated-union overhead
 * while preserving legacy bare-ciphertext and `{ ciphertext }` normalization.
 */
function parseStoredMessageContentEnvelope(value: unknown): SessionStoredMessageContentEnvelope | null {
    if (typeof value === 'string') {
        const ciphertext = value.trim();
        return ciphertext.length > 0 ? { t: 'encrypted', c: ciphertext } : null;
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const record = value as Record<string, unknown>;
    if (typeof record.ciphertext === 'string') {
        const ciphertext = record.ciphertext.trim();
        if (ciphertext.length > 0) return { t: 'encrypted', c: ciphertext };
    }
    if (record.t === 'plain') {
        return { t: 'plain', v: record.v };
    }
    if (record.t === 'encrypted' && typeof record.c === 'string' && record.c.length > 0) {
        return { t: 'encrypted', c: record.c };
    }
    return null;
}

/**
 * Canonical SessionMessage reader feeding Home search reconciliation.
 * Transcript rows remain the only source of truth; this reader never mutates them.
 */
export const readCanonicalSessionMessagesPage: HomeSearchCanonicalPageReader = async ({ sessionIds, afterId, limit }) => {
    const uniqueSessionIds = [...new Set(sessionIds)];
    if (uniqueSessionIds.length === 0) return { messages: [] };
    const pageTake = Math.max(1, Math.min(500, Math.trunc(limit)));
    const chunks = portableQueryChunks({
        values: uniqueSessionIds,
        bindingsPerValue: 1,
        fixedBindings: afterId ? 2 : 1,
    });
    const select = {
        contentBytes: true,
        id: true,
        sessionId: true,
        seq: true,
        messageRole: true,
        content: true,
        createdAt: true,
        updatedAt: true,
        session: { select: { encryptionMode: true } },
    } as const;
    const rawRows = chunks.length === 1
        ? await db.sessionMessage.findMany({
            where: { sessionId: { in: [...chunks[0]!] }, ...(afterId ? { id: { gt: afterId } } : {}) },
            select,
            orderBy: { id: 'asc' },
            take: pageTake,
        })
        : (await (async () => {
            const collected = [];
            for (const sessionIdChunk of chunks) {
                const chunkRows = await db.sessionMessage.findMany({
                    where: { sessionId: { in: [...sessionIdChunk] }, ...(afterId ? { id: { gt: afterId } } : {}) },
                    select,
                    orderBy: { id: 'asc' },
                    take: pageTake,
                });
                collected.push(...chunkRows);
            }
            collected.sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
            return collected.slice(0, pageTake);
        })());
    const rows = decodeStoredSessionMessages(rawRows);
    const messages: HomeSearchCanonicalMessage[] = [];
    for (let i = 0; i < rows.length; i += 1) {
        const row = rows[i]!;
        const sessionMode = row.session.encryptionMode;
        if (sessionMode !== 'plain' && sessionMode !== 'e2ee') continue;
        const content = parseStoredMessageContentEnvelope(row.content);
        if (!content || !isStoredJsonContentEnvelopeModeCompatible(sessionMode, content)) {
            continue;
        }
        messages.push({
            id: row.id,
            sessionId: row.sessionId,
            seq: row.seq,
            createdAtMs: row.createdAt.getTime(),
            updatedAtMs: row.updatedAt.getTime(),
            role: row.messageRole,
            content,
        });
    }
    const nextAfterId = rows.length === limit ? rows.at(-1)?.id : undefined;
    return { messages, ...(nextAfterId ? { nextAfterId } : {}) };
};
