import { mkdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { MEMORY_SEARCH_FTS_TOKENIZER, segmentMemorySearchCjkRuns } from '@happier-dev/protocol/memory/memorySearchText';
import type { SessionTranscriptPublicationConstraint } from '@/app/session/sessionTranscriptPublicationPolicy';
import {
    openHomeSearchSqliteBinding,
    type HomeSearchSqliteDatabase,
    type HomeSearchSqliteStatement,
    type HomeSearchSqliteValue,
} from './homeSearchSqliteBinding';

export const HOME_SEARCH_SCHEMA_VERSION = 2;

export type HomeSearchMessage = Readonly<{
    id: string;
    sessionId: string;
    seq: number;
    createdAtMs: number;
    updatedAtMs?: number;
    role?: string | null;
    text: string;
}>;

export type HomeSearchHit = Readonly<{
    id: string;
    sessionId: string;
    seqFrom: number;
    seqTo: number;
    createdAtFromMs: number;
    createdAtToMs: number;
    role: string | null;
    text: string;
    snippet: string;
    score: number;
}>;

export type HomeSearchDb = Readonly<{
    path: string;
    upsert(message: HomeSearchMessage): void;
    upsertMany(messages: readonly HomeSearchMessage[]): void;
    remove(messageId: string): void;
    removeMany?(messageIds: readonly string[]): void;
    removeSession(sessionId: string): void;
    removeSessions?(sessionIds: readonly string[]): void;
    clear(): void;
    count(): number;
    search(input: Readonly<{
        query: string;
        sessionId?: string;
        sessionConstraints?: readonly SessionTranscriptPublicationConstraint[];
        /** Inclusive bounds of the message time. */
        createdAfterMs?: number;
        createdBeforeMs?: number;
        maxResults?: number;
    }>): HomeSearchHit[];
    close(): void;
}>;

function sanitizeStoredText(value: string): string {
    return String(value ?? '').replace(/\u0000/gu, '').trim();
}

function normalizeFtsText(value: string): string {
    return sanitizeStoredText(value).normalize('NFKC');
}

// Unicode61 has no word segmentation for scripts written without inter-word spaces, so a
// Chinese, Japanese, or Korean run becomes one giant token that no sub-word query can match.
// Overlapping unigrams and bigrams restore sub-run searchability;
// they are applied only to the derived FTS text, never to the stored message text.
const segmentCjkRuns = segmentMemorySearchCjkRuns;

type NormalizedSnippetTerm = Readonly<{
    normalized: string;
    hasAsciiPrefixTail: boolean;
}>;

const NON_ASCII_RE = /[^\x00-\x7F]/u;
const ASCII_PREFIX_TAIL_RE = /[A-Za-z0-9_*-]$/u;
const ASCII_TOKEN_CHAR_RE = /[A-Za-z0-9_$-]/u;

function buildFtsQuery(value: string): Readonly<{ match: string; snippetTerms: NormalizedSnippetTerm[] }> {
    const matchParts: string[] = [];
    const snippetTerms: NormalizedSnippetTerm[] = [];
    for (const rawTerm of normalizeFtsText(value).replace(/"/gu, ' ').split(/\s+/u)) {
        const prefix = rawTerm.endsWith('*');
        const displayTerm = rawTerm.replace(/\*+$/u, '');
        if (!displayTerm) continue;
        const normalized = displayTerm.normalize('NFKC').toLowerCase();
        if (normalized.length > 0) {
            snippetTerms.push({
                normalized,
                hasAsciiPrefixTail: ASCII_PREFIX_TAIL_RE.test(displayTerm),
            });
        }
        for (const token of segmentCjkRuns(displayTerm).split(/\s+/u).filter(Boolean)) {
            matchParts.push(`"${token.replace(/"/gu, '""')}"${prefix ? '*' : ''}`);
        }
    }
    return { match: matchParts.join(' AND '), snippetTerms };
}

const SNIPPET_WINDOW_CHARS = 160;
// A constrained Session consumes two bindings in the authorization CTE. Keep the same
// portable 999-variable boundary while reserving MATCH and LIMIT bindings.
export const HOME_SEARCH_SESSION_CONSTRAINT_BATCH_SIZE = 450;
// Tiny scopes stay inline in a VALUES CTE; larger scopes use the PK-indexed connection-local
// TEMP scope table so prepared statements stay bounded and consecutive keystrokes reuse it.
const HOME_SEARCH_INLINE_CONSTRAINT_LIMIT = 8;
// SQLite guarantees at least 999 host parameters. The canonical message table
// and rowid-aligned FTS inserts consume seven bindings per row, so 140 rows keep
// every bulk statement portable (140 * 7 = 980 <= 999).
const HOME_SEARCH_WRITE_BATCH_SIZE = 140;
// Single-column id/session_id IN (...) deletes stay comfortably inside SQLite's 999-parameter ceiling.
const HOME_SEARCH_ID_BATCH_SIZE = 900;

type HomeSearchSegmenter = Readonly<{
    segment(value: string): Iterable<Readonly<{ segment: string; index: number }>>;
}>;
type HomeSearchSegmenterConstructor = new (
    locale: string,
    options: Readonly<{ granularity: 'grapheme' }>,
) => HomeSearchSegmenter;

// The server's Node/Bun runtimes provide Segmenter, while the package's retained
// compiler lib predates its declaration. Keep that standard-library seam narrow.
const HomeSearchSegmenter = (Intl as typeof Intl & Readonly<{
    Segmenter: HomeSearchSegmenterConstructor;
}>).Segmenter;
const HOME_SEARCH_SNIPPET_SEGMENTER = new HomeSearchSegmenter('und', { granularity: 'grapheme' });

type NormalizedSnippetSegment = Readonly<{
    normalizedEnd: number;
    sourceStart: number;
    sourceEnd: number;
}>;

function normalizeSnippetText(text: string): Readonly<{
    text: string;
    segments: readonly NormalizedSnippetSegment[];
}> {
    let normalizedText = '';
    const segments: NormalizedSnippetSegment[] = [];
    for (const part of HOME_SEARCH_SNIPPET_SEGMENTER.segment(text)) {
        const normalizedPart = part.segment.normalize('NFKC').toLowerCase();
        if (!normalizedPart) continue;
        normalizedText += normalizedPart;
        segments.push({
            normalizedEnd: normalizedText.length,
            sourceStart: part.index,
            sourceEnd: part.index + part.segment.length,
        });
    }
    return { text: normalizedText, segments };
}

function snippetSegmentAt(
    segments: readonly NormalizedSnippetSegment[],
    normalizedOffset: number,
): NormalizedSnippetSegment | undefined {
    let low = 0;
    let high = segments.length;
    while (low < high) {
        const middle = Math.floor((low + high) / 2);
        if (segments[middle]!.normalizedEnd <= normalizedOffset) low = middle + 1;
        else high = middle;
    }
    return segments[low];
}

function moveByCodePoints(text: string, from: number, count: number): number {
    let index = from;
    if (count < 0) {
        for (let remaining = -count; remaining > 0 && index > 0; remaining -= 1) {
            index -= 1;
            const unit = text.charCodeAt(index);
            if (index > 0 && unit >= 0xDC00 && unit <= 0xDFFF) index -= 1;
        }
        return index;
    }
    for (let remaining = count; remaining > 0 && index < text.length; remaining -= 1) {
        const codePoint = text.codePointAt(index);
        index += codePoint !== undefined && codePoint > 0xFFFF ? 2 : 1;
    }
    return index;
}

/** Renders the user-visible snippet from the pristine message text so segmented index text never leaks into results. */
function buildSnippet(text: string, terms: readonly NormalizedSnippetTerm[]): string {
    // ASCII and NFKC-normalized strings whose lowercase form preserves UTF-16 length
    // map offsets 1-to-1 (no Unicode code point shrinks under toLowerCase), so no
    // whole-document grapheme map is needed.
    const hasNonAscii = NON_ASCII_RE.test(text);
    let normalized: ReturnType<typeof normalizeSnippetText> | null = null;
    let haystack: string;
    if (!hasNonAscii) {
        haystack = text.toLowerCase();
    } else {
        const lowered = text.toLowerCase();
        if (lowered.length === text.length && text.normalize('NFKC') === text) {
            haystack = lowered;
        } else {
            normalized = normalizeSnippetText(text);
            haystack = normalized.text;
        }
    }
    let matchStart = -1;
    let matchLength = 0;
    let matchedHasAsciiPrefixTail = false;
    for (const term of terms) {
        const normalizedTerm = term.normalized;
        const found = haystack.indexOf(normalizedTerm);
        if (found < 0 || !normalizedTerm.length) continue;
        const end = found + normalizedTerm.length;
        const sourceStart = normalized ? snippetSegmentAt(normalized.segments, found)?.sourceStart : found;
        const sourceEnd = normalized ? snippetSegmentAt(normalized.segments, end - 1)?.sourceEnd : end;
        if (sourceStart !== undefined && sourceEnd !== undefined && (matchStart < 0 || sourceStart < matchStart)) {
            matchStart = sourceStart;
            matchLength = sourceEnd - sourceStart;
            matchedHasAsciiPrefixTail = term.hasAsciiPrefixTail;
        }
    }
    if (matchStart < 0) {
        const end = moveByCodePoints(text, 0, SNIPPET_WINDOW_CHARS);
        return end < text.length ? `${text.slice(0, end)}…` : text;
    }
    // Extend ASCII prefix matches (gam* -> gamma) to the end of the token they started.
    if (matchedHasAsciiPrefixTail) {
        while (matchStart + matchLength < text.length && ASCII_TOKEN_CHAR_RE.test(text[matchStart + matchLength]!)) matchLength += 1;
    }
    const matchEnd = matchStart + matchLength;
    const start = moveByCodePoints(text, matchStart, -60);
    const end = moveByCodePoints(text, matchEnd, 100);
    return `${start > 0 ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`;
}

function boundedLimit(value: number | undefined): number {
    if (!Number.isFinite(value)) return 20;
    return Math.max(1, Math.min(100, Math.trunc(value as number)));
}

export function resolveHomeSearchDbPath(dataDir: string): string {
    return resolve(join(dataDir, 'derived', 'search.sqlite'));
}

export async function openHomeSearchDb(params: Readonly<{ dbPath?: string; dataDir?: string }>): Promise<HomeSearchDb> {
    if (!params.dbPath && !params.dataDir) throw new Error('Personal Home search database path is required');
    const path = resolve(params.dbPath ?? resolveHomeSearchDbPath(params.dataDir!));
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    let db: HomeSearchSqliteDatabase;
    try {
        db = await openHomeSearchSqliteBinding(path);
    } catch (error) {
        throw new Error(`Personal Home search index is unavailable: ${error instanceof Error ? error.message : String(error)}`);
    }
    try {
        db.exec('PRAGMA journal_mode = WAL;');
        db.exec('PRAGMA synchronous = NORMAL;');
        db.exec('PRAGMA temp_store = MEMORY;');
        db.exec('PRAGMA foreign_keys = ON;');
        db.exec(`
            CREATE TABLE IF NOT EXISTS home_search_meta (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS home_search_messages (
                id TEXT PRIMARY KEY,
                session_id TEXT NOT NULL,
                seq INTEGER NOT NULL,
                created_at_ms INTEGER NOT NULL,
                updated_at_ms INTEGER,
                role TEXT,
                text TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS home_search_messages_session_seq
                ON home_search_messages(session_id, seq);
            CREATE VIRTUAL TABLE IF NOT EXISTS home_search_fts USING fts5(
                id UNINDEXED,
                session_id UNINDEXED,
                seq UNINDEXED,
                created_at_ms UNINDEXED,
                role UNINDEXED,
                text,
                tokenize = '${MEMORY_SEARCH_FTS_TOKENIZER}'
            );
            CREATE TEMP TABLE IF NOT EXISTS home_search_scope (
                session_id TEXT PRIMARY KEY,
                maximum_seq INTEGER
            ) WITHOUT ROWID;
        `);
        const existingVersion = db.prepare('SELECT value FROM home_search_meta WHERE key = ?').get('schema_version') as { value?: string } | undefined;
        if (existingVersion?.value !== undefined && existingVersion.value !== String(HOME_SEARCH_SCHEMA_VERSION)) {
            throw new Error(`Unsupported Personal Home search schema version: ${existingVersion.value}`);
        }
        db.prepare('INSERT OR IGNORE INTO home_search_meta(key, value) VALUES (?, ?)').run(
            'schema_version',
            String(HOME_SEARCH_SCHEMA_VERSION),
        );
    } catch (error) {
        db.close();
        throw new Error(`Personal Home search index is unavailable: ${error instanceof Error ? error.message : String(error)}`);
    }

    const selectMessageRowId = db.prepare('SELECT rowid FROM home_search_messages WHERE id = ?');
    const upsert = db.prepare(`
        INSERT INTO home_search_messages(id, session_id, seq, created_at_ms, updated_at_ms, role, text)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
            session_id = excluded.session_id,
            seq = excluded.seq,
            created_at_ms = excluded.created_at_ms,
            updated_at_ms = excluded.updated_at_ms,
            role = excluded.role,
            text = excluded.text
        RETURNING rowid
    `);
    const deleteMessageByRowId = db.prepare('DELETE FROM home_search_messages WHERE rowid = ?');
    const deleteFtsByRowId = db.prepare('DELETE FROM home_search_fts WHERE rowid = ?');
    const insertFts = db.prepare(`
        INSERT INTO home_search_fts(rowid, id, session_id, seq, created_at_ms, role, text)
        VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    const deleteSessionFts = db.prepare(
        'DELETE FROM home_search_fts WHERE rowid IN (SELECT rowid FROM home_search_messages WHERE session_id = ?)',
    );
    const deleteSessionMessages = db.prepare('DELETE FROM home_search_messages WHERE session_id = ?');
    const countMessages = db.prepare('SELECT count(*) AS count FROM home_search_messages');
    const clearSearchScope = db.prepare('DELETE FROM home_search_scope');
    // Connection-local tracking of the last loaded TEMP scope so consecutive keystrokes with
    // identical visible session constraints execute zero SQLite scope writes.
    let loadedScopeConstraints: Map<string, number | null> | null = null;
    const hasSameLoadedScope = (next: ReadonlyMap<string, SessionTranscriptPublicationConstraint>): boolean => {
        if (loadedScopeConstraints === null || loadedScopeConstraints.size !== next.size) return false;
        for (const [sessionId, constraint] of next) {
            if (!loadedScopeConstraints.has(sessionId) || loadedScopeConstraints.get(sessionId) !== constraint.maximumSeq) {
                return false;
            }
        }
        return true;
    };

    type PreparedHomeSearchMessage = Readonly<{
        id: string;
        sessionId: string;
        seq: number;
        createdAtMs: number;
        updatedAtMs: number | null;
        role: string | null;
        text: string;
        ftsText: string;
    }>;
    const prepareMessage = (message: HomeSearchMessage): PreparedHomeSearchMessage | null => {
        const text = sanitizeStoredText(message.text);
        if (!message.id || !message.sessionId || !text) return null;
        return {
            id: message.id,
            sessionId: message.sessionId,
            seq: message.seq,
            createdAtMs: message.createdAtMs,
            updatedAtMs: message.updatedAtMs ?? null,
            role: message.role ?? null,
            text,
            ftsText: segmentCjkRuns(normalizeFtsText(text)),
        };
    };
    const writePreparedUpsert = (message: PreparedHomeSearchMessage) => {
        const existing = selectMessageRowId.get(message.id) as { rowid?: number | bigint } | undefined;
        if (existing?.rowid !== undefined) {
            deleteFtsByRowId.run(existing.rowid);
        }
        const upserted = upsert.get(
            message.id,
            message.sessionId,
            message.seq,
            message.createdAtMs,
            message.updatedAtMs,
            message.role,
            message.text,
        ) as { rowid: number | bigint };
        insertFts.run(
            upserted.rowid,
            message.id,
            message.sessionId,
            message.seq,
            message.createdAtMs,
            message.role,
            message.ftsText,
        );
    };
    const bulkStatements = new Map<number, Readonly<{
        selectExistingRowIds: HomeSearchSqliteStatement;
        upsert: HomeSearchSqliteStatement;
        insertFts: HomeSearchSqliteStatement;
    }>>();
    const statementsForBatchSize = (size: number) => {
        const existing = bulkStatements.get(size);
        if (existing) return existing;
        const placeholders = Array.from({ length: size }, () => '?').join(',');
        const statements = {
            selectExistingRowIds: db.prepare(`SELECT rowid FROM home_search_messages WHERE id IN (${placeholders})`),
            upsert: db.prepare(`
                INSERT INTO home_search_messages(id, session_id, seq, created_at_ms, updated_at_ms, role, text)
                VALUES ${Array.from({ length: size }, () => '(?, ?, ?, ?, ?, ?, ?)').join(',')}
                ON CONFLICT(id) DO UPDATE SET
                    session_id = excluded.session_id,
                    seq = excluded.seq,
                    created_at_ms = excluded.created_at_ms,
                    updated_at_ms = excluded.updated_at_ms,
                    role = excluded.role,
                    text = excluded.text
                RETURNING id, rowid
            `),
            insertFts: db.prepare(`
                INSERT INTO home_search_fts(rowid, id, session_id, seq, created_at_ms, role, text)
                VALUES ${Array.from({ length: size }, () => '(?, ?, ?, ?, ?, ?, ?)').join(',')}
            `),
        };
        bulkStatements.set(size, statements);
        return statements;
    };
    const deleteFtsByRowIdsStatements = new Map<number, HomeSearchSqliteStatement>();
    const deleteFtsByRowIdsStatement = (size: number): HomeSearchSqliteStatement => {
        const existing = deleteFtsByRowIdsStatements.get(size);
        if (existing) return existing;
        const statement = db.prepare(`DELETE FROM home_search_fts WHERE rowid IN (${Array.from({ length: size }, () => '?').join(',')})`);
        deleteFtsByRowIdsStatements.set(size, statement);
        return statement;
    };
    const deleteMessagesByIdStatements = new Map<number, Readonly<{
        deleteFts: HomeSearchSqliteStatement;
        deleteMessages: HomeSearchSqliteStatement;
    }>>();
    const deleteMessagesByIdStatement = (size: number) => {
        const existing = deleteMessagesByIdStatements.get(size);
        if (existing) return existing;
        const placeholders = Array.from({ length: size }, () => '?').join(',');
        const statements = {
            deleteFts: db.prepare(`DELETE FROM home_search_fts WHERE rowid IN (SELECT rowid FROM home_search_messages WHERE id IN (${placeholders}))`),
            deleteMessages: db.prepare(`DELETE FROM home_search_messages WHERE id IN (${placeholders})`),
        };
        deleteMessagesByIdStatements.set(size, statements);
        return statements;
    };
    const deleteSessionsStatements = new Map<number, Readonly<{
        deleteFts: HomeSearchSqliteStatement;
        deleteMessages: HomeSearchSqliteStatement;
    }>>();
    const deleteSessionsStatement = (size: number) => {
        const existing = deleteSessionsStatements.get(size);
        if (existing) return existing;
        const placeholders = Array.from({ length: size }, () => '?').join(',');
        const statements = {
            deleteFts: db.prepare(`DELETE FROM home_search_fts WHERE rowid IN (SELECT rowid FROM home_search_messages WHERE session_id IN (${placeholders}))`),
            deleteMessages: db.prepare(`DELETE FROM home_search_messages WHERE session_id IN (${placeholders})`),
        };
        deleteSessionsStatements.set(size, statements);
        return statements;
    };
    const insertScopeStatements = new Map<number, HomeSearchSqliteStatement>();
    const insertScopeStatement = (size: number): HomeSearchSqliteStatement => {
        const existing = insertScopeStatements.get(size);
        if (existing) return existing;
        const statement = db.prepare(`
            INSERT INTO home_search_scope(session_id, maximum_seq)
            VALUES ${Array.from({ length: size }, () => '(?, ?)').join(',')}
        `);
        insertScopeStatements.set(size, statement);
        return statement;
    };
    const scopedSearchStatements = new Map<number, HomeSearchSqliteStatement>();
    const scopedSearchStatement = (hasSessionId: boolean): HomeSearchSqliteStatement => {
        const shape = Number(hasSessionId);
        const existing = scopedSearchStatements.get(shape);
        if (existing) return existing;
        const statement = db.prepare(`
            SELECT f.id, f.session_id AS sessionId, f.seq, f.created_at_ms AS createdAtMs,
                f.role, m.text, bm25(home_search_fts) AS rank
            FROM home_search_fts f
            JOIN home_search_scope a ON a.session_id = f.session_id
            JOIN home_search_messages m ON m.rowid = f.rowid
            WHERE home_search_fts MATCH ?
            AND f.created_at_ms BETWEEN ? AND ?
            AND (a.maximum_seq IS NULL OR f.seq <= a.maximum_seq)
            ${hasSessionId ? 'AND f.session_id = ?' : ''}
            ORDER BY rank ASC, f.created_at_ms DESC, f.seq DESC, f.id ASC
            LIMIT ?
        `);
        scopedSearchStatements.set(shape, statement);
        return statement;
    };
    const searchStatements = new Map<number, HomeSearchSqliteStatement>();
    const searchStatement = (constraintCount: number, hasSessionId: boolean): HomeSearchSqliteStatement => {
        const shape = constraintCount * 2 + Number(hasSessionId);
        const existing = searchStatements.get(shape);
        if (existing) return existing;
        const authorizationCte = constraintCount > 0
            ? `WITH authorized_sessions(session_id, maximum_seq) AS (VALUES ${Array.from({ length: constraintCount }, () => '(?, ?)').join(',')})`
            : '';
        const statement = db.prepare(`
            ${authorizationCte}
            SELECT f.id, f.session_id AS sessionId, f.seq, f.created_at_ms AS createdAtMs,
                f.role, m.text, bm25(home_search_fts) AS rank
            FROM home_search_fts f
            ${constraintCount > 0 ? 'JOIN authorized_sessions a ON a.session_id = f.session_id' : ''}
            JOIN home_search_messages m ON m.rowid = f.rowid
            WHERE home_search_fts MATCH ?
            AND f.created_at_ms BETWEEN ? AND ?
            ${constraintCount > 0 ? 'AND (a.maximum_seq IS NULL OR f.seq <= a.maximum_seq)' : ''}
            ${hasSessionId ? 'AND f.session_id = ?' : ''}
            ORDER BY rank ASC, f.created_at_ms DESC, f.seq DESC, f.id ASC
            LIMIT ?
        `);
        searchStatements.set(shape, statement);
        return statement;
    };
    const inWriteTransaction = (write: () => void) => {
        db.exec('BEGIN IMMEDIATE');
        try {
            write();
            db.exec('COMMIT');
        } catch (error) {
            db.exec('ROLLBACK');
            throw error;
        }
    };

    const result: HomeSearchDb = {
        path,
        upsert(message) {
            const prepared = prepareMessage(message);
            if (prepared) inWriteTransaction(() => writePreparedUpsert(prepared));
        },
        upsertMany(messages) {
            if (messages.length === 0) return;
            const preparedById = new Map<string, PreparedHomeSearchMessage>();
            for (const message of messages) {
                const prepared = prepareMessage(message);
                if (!prepared) continue;
                // Preserve singular-upsert semantics when one page contains repeated edits:
                // only the last value for an id survives in both the canonical text table and FTS.
                preparedById.delete(prepared.id);
                preparedById.set(prepared.id, prepared);
            }
            const preparedMessages = [...preparedById.values()];
            if (preparedMessages.length === 0) return;
            inWriteTransaction(() => {
                for (let offset = 0; offset < preparedMessages.length; offset += HOME_SEARCH_WRITE_BATCH_SIZE) {
                    const batch = preparedMessages.slice(offset, offset + HOME_SEARCH_WRITE_BATCH_SIZE);
                    const statements = statementsForBatchSize(batch.length);
                    const existingRows = statements.selectExistingRowIds.all(
                        ...batch.map((message) => message.id),
                    ) as Array<{ rowid: number | bigint }>;
                    if (existingRows.length > 0) {
                        deleteFtsByRowIdsStatement(existingRows.length).run(...existingRows.map((row) => row.rowid));
                    }
                    const upsertedRows = statements.upsert.all(...batch.flatMap((message) => [
                        message.id,
                        message.sessionId,
                        message.seq,
                        message.createdAtMs,
                        message.updatedAtMs,
                        message.role,
                        message.text,
                    ])) as Array<{ id: string; rowid: number | bigint }>;
                    const rowIdById = new Map(upsertedRows.map((row) => [row.id, row.rowid]));
                    statements.insertFts.run(...batch.flatMap((message) => [
                        rowIdById.get(message.id)!,
                        message.id,
                        message.sessionId,
                        message.seq,
                        message.createdAtMs,
                        message.role,
                        message.ftsText,
                    ]));
                }
            });
        },
        remove(messageId) {
            if (!messageId) return;
            inWriteTransaction(() => {
                const existing = selectMessageRowId.get(messageId) as { rowid?: number | bigint } | undefined;
                if (existing?.rowid === undefined) return;
                deleteFtsByRowId.run(existing.rowid);
                deleteMessageByRowId.run(existing.rowid);
            });
        },
        removeMany(messageIds) {
            const uniqueIds = [...new Set(messageIds.filter(Boolean))];
            if (uniqueIds.length === 0) return;
            inWriteTransaction(() => {
                for (let offset = 0; offset < uniqueIds.length; offset += HOME_SEARCH_ID_BATCH_SIZE) {
                    const batch = uniqueIds.slice(offset, offset + HOME_SEARCH_ID_BATCH_SIZE);
                    const statements = deleteMessagesByIdStatement(batch.length);
                    statements.deleteFts.run(...batch);
                    statements.deleteMessages.run(...batch);
                }
            });
        },
        removeSession(sessionId) {
            if (!sessionId) return;
            inWriteTransaction(() => {
                deleteSessionFts.run(sessionId);
                deleteSessionMessages.run(sessionId);
            });
        },
        removeSessions(sessionIds) {
            const uniqueIds = [...new Set(sessionIds.filter(Boolean))];
            if (uniqueIds.length === 0) return;
            inWriteTransaction(() => {
                for (let offset = 0; offset < uniqueIds.length; offset += HOME_SEARCH_ID_BATCH_SIZE) {
                    const batch = uniqueIds.slice(offset, offset + HOME_SEARCH_ID_BATCH_SIZE);
                    const statements = deleteSessionsStatement(batch.length);
                    statements.deleteFts.run(...batch);
                    statements.deleteMessages.run(...batch);
                }
            });
        },
        clear() {
            loadedScopeConstraints = null;
            db.exec('BEGIN IMMEDIATE');
            try {
                db.exec('DELETE FROM home_search_messages; DELETE FROM home_search_fts;');
                db.exec('COMMIT');
            } catch (error) {
                db.exec('ROLLBACK');
                throw error;
            }
        },
        count() {
            const row = countMessages.get() as { count?: number } | undefined;
            return Number(row?.count ?? 0);
        },
        search(input) {
            const parsedQuery = buildFtsQuery(input.query);
            if (!parsedQuery.match) return [];
            const limit = boundedLimit(input.maxResults);
            const createdBetween = [input.createdAfterMs ?? 0, input.createdBeforeMs ?? Number.MAX_SAFE_INTEGER] as const;
            const queryBatch = (sessionConstraints?: readonly SessionTranscriptPublicationConstraint[]): Array<Record<string, unknown>> => {
                const args: HomeSearchSqliteValue[] = [];
                for (const constraint of sessionConstraints ?? []) {
                    args.push(constraint.sessionId, constraint.maximumSeq);
                }
                args.push(parsedQuery.match, ...createdBetween);
                if (input.sessionId) args.push(input.sessionId);
                args.push(limit);
                return searchStatement(sessionConstraints?.length ?? 0, Boolean(input.sessionId)).all(...args) as Array<Record<string, unknown>>;
            };

            let rows: Array<Record<string, unknown>>;
            if (input.sessionConstraints) {
                const constraintBySessionId = new Map<string, SessionTranscriptPublicationConstraint>();
                for (const constraint of input.sessionConstraints) {
                    if (!constraint.sessionId) continue;
                    const existing = constraintBySessionId.get(constraint.sessionId);
                    if (!existing) {
                        constraintBySessionId.set(constraint.sessionId, constraint);
                    } else if (existing.maximumSeq === null && constraint.maximumSeq !== null) {
                        constraintBySessionId.set(constraint.sessionId, constraint);
                    } else if (existing.maximumSeq !== null && constraint.maximumSeq !== null) {
                        constraintBySessionId.set(constraint.sessionId, {
                            sessionId: constraint.sessionId,
                            maximumSeq: Math.min(existing.maximumSeq, constraint.maximumSeq),
                        });
                    }
                }
                const constraints = [...constraintBySessionId.values()];
                if (constraints.length === 0) return [];
                if (constraints.length <= HOME_SEARCH_INLINE_CONSTRAINT_LIMIT) {
                    rows = queryBatch(constraints);
                } else {
                    // Populate the connection-local in-memory TEMP scope table in portable chunks
                    // only when the visible session constraints actually changed, then execute the
                    // single PK-indexed FTS5 MATCH statement.
                    if (!hasSameLoadedScope(constraintBySessionId)) {
                        loadedScopeConstraints = null;
                        clearSearchScope.run();
                        for (let offset = 0; offset < constraints.length; offset += HOME_SEARCH_SESSION_CONSTRAINT_BATCH_SIZE) {
                            const batch = constraints.slice(offset, offset + HOME_SEARCH_SESSION_CONSTRAINT_BATCH_SIZE);
                            const scopeArgs: HomeSearchSqliteValue[] = [];
                            for (const constraint of batch) {
                                scopeArgs.push(constraint.sessionId, constraint.maximumSeq);
                            }
                            insertScopeStatement(batch.length).run(...scopeArgs);
                        }
                        const snapshot = new Map<string, number | null>();
                        for (const constraint of constraints) snapshot.set(constraint.sessionId, constraint.maximumSeq);
                        loadedScopeConstraints = snapshot;
                    }
                    const args: HomeSearchSqliteValue[] = [parsedQuery.match, ...createdBetween];
                    if (input.sessionId) args.push(input.sessionId);
                    args.push(limit);
                    rows = scopedSearchStatement(Boolean(input.sessionId)).all(...args) as Array<Record<string, unknown>>;
                }
            } else {
                rows = queryBatch();
            }

            return rows.map((row) => {
                const rank = Number(row.rank);
                const score = Number.isFinite(rank) ? 1 / (1 + Math.exp(rank)) : 0;
                const seq = Number(row.seq);
                const createdAtMs = Number(row.createdAtMs);
                const text = String(row.text);
                return {
                    id: String(row.id),
                    sessionId: String(row.sessionId),
                    seqFrom: seq,
                    seqTo: seq,
                    createdAtFromMs: createdAtMs,
                    createdAtToMs: createdAtMs,
                    role: typeof row.role === 'string' ? row.role : null,
                    text,
                    snippet: buildSnippet(text, parsedQuery.snippetTerms),
                    score,
                } satisfies HomeSearchHit;
            });
        },
        close() {
            db.close();
        },
    };
    return result;
}
