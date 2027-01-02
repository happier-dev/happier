import {
    SESSION_ALLOWED_ACTION_EVENT_LOCAL_ID_PREFIX,
} from '@happier-dev/protocol/sessions/messages/transcriptRawRecordV1';
import { SESSION_MESSAGES_PAGE_SIZE } from '@happier-dev/protocol/sessions/messages/sessionStoredMessageContent';
import type { AllowedActionCursorV1, AllowedActionPageV1, AllowedActionReadRowV1 } from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';
import { readSessionTranscriptRowsInTx } from '@/app/session/access/readSessionTranscriptRows';
import { createSessionDataKeyEnvelopeViewerSelect, projectViewerSessionDataKey } from '@/app/session/encryption/sessionDataKeyEnvelopePersistence';
import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { resolveSessionTranscriptPublicationCeiling } from '@/app/session/sessionTranscriptPublicationPolicy';
import { inReadSnapshot } from '@/storage/inTx';
import { decodeSessionMessageContentFromStorage, type StoredSessionMessageContent } from '@/storage/sessionMessageContent';
import { sqlTextSetSubquery, sqlTimestampParam, sqliteDateTimeMilliseconds, storageSql } from '@/storage/storageSql';

const PREFIX = SESSION_ALLOWED_ACTION_EVENT_LOCAL_ID_PREFIX;
// The event prefix ends in ASCII ':', whose successor bounds the binary range.
const PREFIX_END = PREFIX.slice(0, -1) + String.fromCharCode(PREFIX.charCodeAt(PREFIX.length - 1) + 1);

function readOpaqueEnvelope(row: StoredSessionMessageContent): unknown {
    try {
        return decodeSessionMessageContentFromStorage(row);
    } catch {
        return null;
    }
}

export function readSessionAllowedActionPage(input: Readonly<{
    accountId: string;
    authentication: SessionAccessAuthentication;
    sessionIds: readonly string[];
    before?: AllowedActionCursorV1;
    limit?: number;
}>): Promise<AllowedActionPageV1> {
    return inReadSnapshot(async tx => {
        const { rows, decisions } = await readSessionTranscriptRowsInTx(tx, input);
        const admittedByCeiling = new Map<number | null, string[]>();
        for (const [id, row] of rows) {
            if (decisions.get(id)?.status !== 'allowed') continue;
            const ceiling = resolveSessionTranscriptPublicationCeiling(row);
            const ids = admittedByCeiling.get(ceiling);
            if (ids) ids.push(id);
            else admittedByCeiling.set(ceiling, [id]);
        }
        if (admittedByCeiling.size === 0) return { rows: [], nextCursor: null };

        const { dialect, sql, identifier } = storageSql();
        const binary = (column: string) => {
            const name = identifier(column);
            if (dialect === 'mysql') return sql.sql`CAST(${name} AS BINARY)`;
            return sql.sql`${name} COLLATE ${sql.raw(dialect === 'postgres' ? '"C"' : 'BINARY')}`;
        };
        const id = binary('id');
        const localId = binary('localId');
        const createdAt = identifier('createdAt');
        const time = dialect === 'sqlite'
            ? sql.sql`CASE WHEN typeof(${createdAt}) IN ('integer', 'real') THEN ${createdAt} ELSE ${sqliteDateTimeMilliseconds(createdAt)} END`
            : createdAt;
        const publications = [...admittedByCeiling].map(([ceiling, ids]) => {
            const admitted = sql.sql`${identifier('sessionId')} IN (${sqlTextSetSubquery(dialect, ids, 'utf8mb4_unicode_ci')})`;
            return ceiling === null ? admitted : sql.sql`(${admitted} AND ${identifier('seq')} <= ${ceiling})`;
        });
        const before = input.before;
        const boundaryTime = before && sqlTimestampParam(sql, dialect, new Date(before.createdAtMs));
        const boundary = before && boundaryTime
            ? sql.sql`AND (${time} < ${boundaryTime} OR (${time} = ${boundaryTime} AND ${id} < ${before.rowId}))`
            : sql.empty;
        const limit = input.limit ?? SESSION_MESSAGES_PAGE_SIZE;
        const selected = await tx.$queryRaw<{ id: string }[]>(sql.sql`
            SELECT ${identifier('id')} FROM ${identifier('SessionMessage')}
            WHERE (${sql.join(publications, ' OR ')})
              AND ${binary('messageRole')} = ${'event'}
              AND ${localId} > ${PREFIX} AND ${localId} < ${PREFIX_END}
              ${boundary}
            ORDER BY ${time} DESC, ${id} DESC
            LIMIT ${limit + 1}
        `);
        const pageIds = selected.slice(0, limit).map(row => row.id);
        if (pageIds.length === 0) return { rows: [], nextCursor: null };

        // Selection never touches bodies. Transfer only the retained page in its original storage envelope.
        const stored = await tx.sessionMessage.findMany({
            where: { id: { in: pageIds } },
            select: { id: true, sessionId: true, seq: true, localId: true, createdAt: true, updatedAt: true,
                content: true, contentBytes: true, session: { select: createSessionDataKeyEnvelopeViewerSelect({ viewerAccountId: input.accountId }) } },
        });
        const byId = new Map(stored.map(row => [row.id, row]));
        const page: AllowedActionReadRowV1[] = [];
        for (const rowId of pageIds) {
            const row = byId.get(rowId);
            if (!row?.localId) continue;
            const { encryptionMode } = row.session;
            if (encryptionMode !== 'plain' && encryptionMode !== 'e2ee') continue;
            const decision = decisions.get(row.sessionId);
            const opening = encryptionMode === 'e2ee' && decision?.status === 'allowed' ? {
                viewerRole: decision.access.level === 'owner' ? 'owner' as const : 'recipient' as const,
                dataEncryptionKey: projectViewerSessionDataKey(row.session),
            } : undefined;
            page.push({ id: row.id, sessionId: row.sessionId, seq: row.seq, localId: row.localId, encryptionMode,
                ...(opening ? { opening } : {}),
                createdAt: row.createdAt.getTime(), updatedAt: row.updatedAt.getTime(), content: readOpaqueEnvelope(row) });
        }
        const last = byId.get(pageIds[pageIds.length - 1]!);
        return {
            rows: page,
            nextCursor: last && selected.length > limit ? { createdAtMs: last.createdAt.getTime(), rowId: last.id } : null,
        };
    });
}
