import { setImmediate as yieldToEventLoop } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod/mini';
import { z as zMini } from 'zod/mini';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { PluginContributionIdentityV1Schema } from '@happier-dev/protocol/plugins/contribution-identity';
import { ExternalSessionsSourceSchema } from '@happier-dev/protocol/sessions/external/sourceCatalog';
import { AgentExternalSessionAccountingObservationSchema, AgentExternalSessionAccountingCoverageSchema } from '@happier-dev/protocol/sessions/external/accounting';
import { UsageNativeSessionLinkSchema, UsageNativeSourceCoverageSequenceSchema } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { UsageSourceImportV1Schema } from '@happier-dev/protocol/usage/usageSources';
import type { DeviceLocalSecretStorage } from '@/daemon/deviceLocalSecretStorage';
import { openProtectedSqliteDatabaseSync, type SqliteDatabaseSync } from '@/daemon/persistence/sqliteSync';
import { asHostProtocolZod } from '@/plugins/runtime/protocolComposableZodAdapter';
import { logger } from '@/ui/logger';
import { readProtectedLocalStateFile, verifyProtectedLocalStatePath, writeProtectedLocalStateFileAtomic } from '@/utils/fs/protectedLocalState';
import { createServerHttpRequestBodyItemBudgetV1 } from '@happier-dev/protocol/server/http/requestBodyBoundsV1';
import type { UsageSourceDateRangeV1 } from '@happier-dev/protocol/usage/usageSources';
import { NATIVE_USAGE_UPLOAD_WINDOW_ROWS } from '../createUsageObservationPublisher';
import { createNativeUsageAccountingIdentityCache, nativeUsageLinkCandidates } from './nativeUsageAccountingIdentity';
import { AsyncLock } from '@happier-dev/agent-session-host/asyncLock';

export const NativeUsageCaptureAuthoritySchema = z.strictObject({
    serverId: z.string().check(z.minLength(1)), accountId: z.string().check(z.minLength(1)), machineId: z.string().check(z.minLength(1)),
});
export type NativeUsageCaptureAuthority = z.infer<typeof NativeUsageCaptureAuthoritySchema>;

const NativeUsagePendingObservationSchema = (<T extends z.ZodMiniObject>(schema: T) => zMini.core.clone(schema, { ...schema._zod.def, catchall: zMini.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(zMini.safeExtend(AgentExternalSessionAccountingObservationSchema, {
    projectKey: z.optional(z.string().check(z.minLength(1))),
    workspaceId: z.optional(z.string().check(z.minLength(1))),
    alternateSessionSourceFields: z.optional(z.array(z.nullable(AgentExternalSessionAccountingObservationSchema.shape.sessionSourceFields))),
}));
const NativeUsageThreadLinkSchema = z.nullable(asHostProtocolZod(UsageNativeSessionLinkSchema));

export const NativeUsageCaptureSourceSchema = z.strictObject({
    sourceId: z.string().check(z.minLength(1)),
    accountingSources: z.optional(z.array(z.string().check(z.trim(), z.minLength(1)))),
    agent: asHostProtocolZod(PluginContributionIdentityV1Schema),
    source: ExternalSessionsSourceSchema,
    sourceKey: z.string().check(z.minLength(1)),
    root: z.nullable(z.string()),
    rootKind: z.optional(z.enum(['default', 'configured', 'materialized', 'override'])),
    supported: z.boolean(),
    consented: z.boolean(),
    cursor: z.optional(z.string()),
    pending: z.array(NativeUsagePendingObservationSchema),
    threadLinks: z.optional(z.record(z.string(), NativeUsageThreadLinkSchema)),
    coverage: z.optional(AgentExternalSessionAccountingCoverageSchema),
    coverageSequence: z.optional(asHostProtocolZod(UsageNativeSourceCoverageSequenceSchema)),
    asOf: z.optional(z.number().check(z.int(), z.nonnegative())),
    error: z.optional(z.string()),
    latestImport: z.optional(asHostProtocolZod(UsageSourceImportV1Schema)),
});
export type LegacyNativeUsageCaptureSource = z.infer<typeof NativeUsageCaptureSourceSchema>;
export const NativeUsageCaptureStateSchema = z.strictObject({
    v: z.literal(1), authority: NativeUsageCaptureAuthoritySchema,
    sources: z.array(NativeUsageCaptureSourceSchema),
});
export type LegacyNativeUsageCaptureState = z.infer<typeof NativeUsageCaptureStateSchema>;
const StoredNativeUsageCaptureStateSchema = createStoredReadSchema(NativeUsageCaptureStateSchema);
const CaptureDatabaseMarkerSchema = z.strictObject({ v: z.literal(2), authority: NativeUsageCaptureAuthoritySchema });
const CaptureSourceMetadataSchema = z.omit(NativeUsageCaptureSourceSchema, { pending: true, threadLinks: true });
const PendingRecordSchema = z.strictObject({
    sourceKey: z.string(), externalKey: z.nullable(z.string()), row: NativeUsagePendingObservationSchema,
});
const LinkRecordSchema = z.strictObject({ sourceKey: z.string(), key: z.string(), value: NativeUsageThreadLinkSchema });
const CiphertextRowSchema = z.object({ ciphertext: z.string() });
const SourceRowSchema = z.extend(CiphertextRowSchema, { sourceKey: z.string(), position: z.int() });
const PendingRowSchema = z.extend(CiphertextRowSchema, { ordinal: z.int(), externalKey: z.nullable(z.string()) });
const LinkKeyRowSchema = z.object({ linkKey: z.string() });

export type NativeUsagePendingObservation = z.infer<typeof NativeUsagePendingObservationSchema>;
export type NativeUsageCaptureSource = Omit<LegacyNativeUsageCaptureSource, 'pending' | 'threadLinks'> & { pendingCount: number };
export type NativeUsageCaptureState = Omit<LegacyNativeUsageCaptureState, 'sources'> & { sources: NativeUsageCaptureSource[] };
export type NativeUsageThreadLink = z.infer<typeof NativeUsageThreadLinkSchema>;
type CaptureSourceMetadata = z.infer<typeof CaptureSourceMetadataSchema>;
type CaptureSnapshot = Readonly<{
    position: number;
    record: CaptureSourceMetadata;
    /** When this source was last written, by `performance.now()`. */
    writtenAt: number;
    /** The record says more than the file does. */
    waits: boolean;
}>;
export type NativeUsagePendingEntry = Readonly<{
    ordinal: number;
    externalKey: string | null;
    row: NativeUsagePendingObservation;
}>;
export type NativeUsagePendingWrite = Omit<NativeUsagePendingEntry, 'ordinal'> & { ordinal?: number };
type PendingChanges = Readonly<{
    sourceId: string;
    write?: readonly NativeUsagePendingWrite[];
    links?: ReadonlyMap<string, NativeUsageThreadLink>;
    remove?: ReadonlySet<number>;
    discard?: { range?: UsageSourceDateRangeV1; signal?: AbortSignal };
}>;
export type NativeUsageCaptureStore = Readonly<{
    load(): Promise<NativeUsageCaptureState>;
    save(state: NativeUsageCaptureState, changes?: PendingChanges): Promise<void>;
    /** Write how far each source was read where that is due, or all of it at once. */
    saveReadPositions(atOnce: boolean): Promise<void>;
    readPendingPage(sourceId: string, after?: number): Promise<NativeUsagePendingEntry[]>;
    findPending(sourceId: string, externalKeys: ReadonlySet<string>): Promise<ReadonlyMap<string, NativeUsagePendingEntry>>;
    hasLinks(sourceId: string): Promise<boolean>;
    findLinks(sourceId: string, keys: Iterable<string>): Promise<Map<string, NativeUsageThreadLink>>;
}>;

async function transaction<T>(db: SqliteDatabaseSync, run: () => T | Promise<T>): Promise<T> {
    db.exec('BEGIN');
    try {
        const result = await run();
        db.exec('COMMIT');
        return result;
    } catch (error) {
        try { db.exec('ROLLBACK'); } catch { /* Preserve the original storage error. */ }
        throw error;
    }
}

function prepareCaptureDatabase(db: SqliteDatabaseSync): void {
    db.exec(`
        PRAGMA auto_vacuum = FULL;
        CREATE TABLE IF NOT EXISTS capture_authority (id INTEGER PRIMARY KEY CHECK (id = 1), ciphertext TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS capture_sources (
            sourceKey TEXT PRIMARY KEY, position INTEGER NOT NULL, ciphertext TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS capture_pending (
            sourceKey TEXT NOT NULL REFERENCES capture_sources ON DELETE CASCADE,
            ordinal INTEGER NOT NULL, externalKey TEXT, ciphertext TEXT NOT NULL, PRIMARY KEY (sourceKey, ordinal)
        );
        CREATE INDEX IF NOT EXISTS capture_pending_external_key ON capture_pending (sourceKey, externalKey, ordinal);
        CREATE TABLE IF NOT EXISTS capture_pending_links (
            sourceKey TEXT NOT NULL, ordinal INTEGER NOT NULL, linkKey TEXT NOT NULL,
            PRIMARY KEY (sourceKey, ordinal, linkKey),
            FOREIGN KEY (sourceKey, ordinal) REFERENCES capture_pending ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS capture_pending_link_key ON capture_pending_links (sourceKey, linkKey);
        CREATE TABLE IF NOT EXISTS capture_links (
            sourceKey TEXT NOT NULL REFERENCES capture_sources ON DELETE CASCADE,
            linkKey TEXT NOT NULL, ciphertext TEXT NOT NULL, PRIMARY KEY (sourceKey, linkKey)
        );
    `);
}

function* captureImportPages<T>(items: readonly T[], envelope: unknown): Generator<T[]> {
    let offset = 0;
    while (offset < items.length) {
        const page: T[] = [];
        const budget = createServerHttpRequestBodyItemBudgetV1(envelope);
        while (offset < items.length && page.length < NATIVE_USAGE_UPLOAD_WINDOW_ROWS) {
            const item = items[offset]!;
            const fits = budget.tryAdmit(item);
            if (!fits && page.length) break;
            page.push(item);
            offset++;
            if (!fits) break;
        }
        yield page;
    }
}

/** Every save writes the whole position, over 100 MB for 50,000 logs, and each new reply moves it: once a minute would still
 * be 9 GB an hour. Only a crash loses the wait, and then the last ten minutes are read again. A source that goes quiet saves
 * it when anything wakes its collector after that; if nothing does, it stays unsaved until the daemon ends. */
const READ_POSITION_SAVE_INTERVAL_MS = 10 * 60_000;

/** The source only read on. A daemon that ends before this is saved reads the same records again, and the Home knows them.
 * Waiting rows are always saved, and so are the end of a longer read and everything a person decides. */
function onlyReadOn({ record: previous }: CaptureSnapshot, record: CaptureSourceMetadata): boolean {
    const withoutReading = ({ cursor: _cursor, asOf: _asOf, coverage: _coverage, coverageSequence: _sequence, error: _error, ...rest }: CaptureSourceMetadata) => rest;
    return record.consented && !(previous.coverage?.reason === 'reading' && record.coverage?.reason !== 'reading')
        && isDeepStrictEqual(withoutReading(previous), withoutReading(record));
}

export function createNativeUsageCaptureStore(input: Readonly<{
    path: string; authority: NativeUsageCaptureAuthority; storage: DeviceLocalSecretStorage;
}>): NativeUsageCaptureStore {
    const databasePath = `${input.path}.sqlite`;
    const lock = new AsyncLock();
    const marker = { v: 2, authority: input.authority } as const;
    let snapshots: ReadonlyMap<string, CaptureSnapshot> | undefined;
    const seal = (value: unknown) => input.storage.sealJson({ purpose: 'usage_accounting_capture', value });
    const open = (ciphertext: string) => {
        const value = input.storage.openJson({ purpose: 'usage_accounting_capture', ciphertext });
        if (value === null) throw new Error('Invalid sealed native accounting custody');
        return value;
    };
    const keyOf = (sourceId: string) => input.storage.deriveOpaqueIdentity({
        purpose: 'usage_accounting_identity',
        value: JSON.stringify(['capture_source', input.authority.serverId, input.authority.accountId, input.authority.machineId, sourceId]),
    });
    const linkKeyOf = (sourceKey: string, key: string) => input.storage.deriveOpaqueIdentity({
        purpose: 'usage_accounting_identity',
        value: JSON.stringify(['capture_link', sourceKey, key]),
    });

    function validateAuthority(authority: NativeUsageCaptureAuthority): void {
        if (authority.serverId !== input.authority.serverId || authority.accountId !== input.authority.accountId
            || authority.machineId !== input.authority.machineId) {
            throw new Error('Native accounting custody authority mismatch');
        }
    }

    async function withDatabase<T>(create: boolean, run: (db: SqliteDatabaseSync) => T | Promise<T>, missing?: () => T): Promise<T> {
        if (!create) {
            try {
                await verifyProtectedLocalStatePath(databasePath, 'file');
            } catch (error) {
                if (missing && (error as NodeJS.ErrnoException)?.code === 'ENOENT') return missing();
                throw error;
            }
        }
        const db = openProtectedSqliteDatabaseSync(databasePath);
        try {
            db.exec('PRAGMA foreign_keys = ON; PRAGMA synchronous = FULL; PRAGMA secure_delete = ON;');
            return await transaction(db, () => run(db));
        } finally {
            try { db.close(); }
            catch { logger.warnLocalFile('[USAGE] Native accounting custody database close failed'); }
        }
    }

    function validateDatabase(db: SqliteDatabaseSync): void {
        const { ciphertext } = CiphertextRowSchema.parse(db.prepare('SELECT ciphertext FROM capture_authority WHERE id = 1').get());
        validateAuthority(CaptureDatabaseMarkerSchema.parse(open(ciphertext)).authority);
    }

    function decodePending(sourceKey: string, raw: unknown): NativeUsagePendingEntry {
        const item = PendingRowSchema.parse(raw);
        const decoded = PendingRecordSchema.parse(open(item.ciphertext));
        if (decoded.sourceKey !== sourceKey || decoded.externalKey !== item.externalKey) {
            throw new Error('Native accounting pending source or identity mismatch');
        }
        return { ordinal: item.ordinal, externalKey: item.externalKey, row: decoded.row };
    }

    function readPage(db: SqliteDatabaseSync, sourceKey: string, after: number): NativeUsagePendingEntry[] {
        const select = db.prepare(`SELECT ordinal, externalKey, ciphertext FROM capture_pending
            WHERE sourceKey = ? AND ordinal > ? ORDER BY ordinal LIMIT ?`);
        const budget = createServerHttpRequestBodyItemBudgetV1({ events: [] });
        const result: NativeUsagePendingEntry[] = [];
        for (const raw of select.iterate(sourceKey, after, NATIVE_USAGE_UPLOAD_WINDOW_ROWS)) {
            const entry = decodePending(sourceKey, raw);
            if (!budget.tryAdmit(entry.row)) {
                if (!result.length) result.push(entry);
                break;
            }
            result.push(entry);
        }
        return result;
    }

    function pendingWriter(db: SqliteDatabaseSync, sourceKey: string, source: NativeUsageCaptureSource,
        identity = createNativeUsageAccountingIdentityCache(input)) {
        const write = db.prepare(`INSERT INTO capture_pending (sourceKey, ordinal, externalKey, ciphertext) VALUES (?, ?, ?, ?)
            ON CONFLICT(sourceKey, ordinal) DO UPDATE SET externalKey = excluded.externalKey, ciphertext = excluded.ciphertext`);
        const addLink = db.prepare('INSERT OR IGNORE INTO capture_pending_links (sourceKey, ordinal, linkKey) VALUES (?, ?, ?)');
        const deleteLinks = db.prepare('DELETE FROM capture_pending_links WHERE sourceKey = ? AND ordinal = ?');
        let tail = z.object({ ordinal: z.int() }).parse(db.prepare(`SELECT COALESCE(MAX(ordinal), 0) ordinal
            FROM capture_pending WHERE sourceKey = ?`).get(sourceKey)).ordinal;
        const opaqueLinkKeys = new Map<string, string>();
        return (entry: NativeUsagePendingWrite) => {
            const { row, externalKey } = entry;
            const ordinal = entry.ordinal ?? ++tail;
            write.run(sourceKey, ordinal, externalKey, seal(PendingRecordSchema.parse({ sourceKey, externalKey, row })));
            if (entry.ordinal !== undefined) deleteLinks.run(sourceKey, ordinal);
            const sessionKey = identity.nativeSessionKey(source.agent, source.sourceKey, row.nativeSessionId);
            if (sessionKey) for (const [key] of nativeUsageLinkCandidates(sessionKey, row)) {
                let opaque = opaqueLinkKeys.get(key);
                if (opaque === undefined) {
                    opaque = linkKeyOf(sourceKey, key);
                    opaqueLinkKeys.set(key, opaque);
                }
                addLink.run(sourceKey, ordinal, opaque);
            }
        };
    }

    function writeLinks(db: SqliteDatabaseSync, sourceKey: string, links: Iterable<[string, NativeUsageThreadLink]>): void {
        const write = db.prepare('INSERT OR REPLACE INTO capture_links (sourceKey, linkKey, ciphertext) VALUES (?, ?, ?)');
        for (const [key, value] of links) {
            write.run(sourceKey, linkKeyOf(sourceKey, key), seal(LinkRecordSchema.parse({ sourceKey, key, value })));
        }
    }

    async function applyPendingChanges(db: SqliteDatabaseSync, source: NativeUsageCaptureSource, changes: PendingChanges): Promise<void> {
        const sourceKey = keyOf(source.sourceId);
        const touched = new Set<string>();
        const linksAtRow = db.prepare(`SELECT link.linkKey
            FROM capture_pending_links AS pending JOIN capture_links AS link USING (sourceKey, linkKey)
            WHERE pending.sourceKey = ? AND pending.ordinal = ?`);
        const rememberLinks = (ordinal: number) => {
            for (const raw of linksAtRow.iterate(sourceKey, ordinal)) {
                touched.add(LinkKeyRowSchema.parse(raw).linkKey);
            }
        };
        const retireTouchedLinks = () => {
            if (!touched.size) return;
            const hasPending = db.prepare('SELECT 1 FROM capture_pending_links WHERE sourceKey = ? AND linkKey = ? LIMIT 1');
            const removeLink = db.prepare('DELETE FROM capture_links WHERE sourceKey = ? AND linkKey = ?');
            for (const linkKey of touched) {
                if (hasPending.get(sourceKey, linkKey) == null) removeLink.run(sourceKey, linkKey);
            }
            touched.clear();
        };
        if (changes.write?.length) {
            const write = pendingWriter(db, sourceKey, source);
            for (const entry of changes.write) {
                if (entry.ordinal !== undefined) rememberLinks(entry.ordinal);
                write(entry);
            }
        }
        const remove = db.prepare('DELETE FROM capture_pending WHERE sourceKey = ? AND ordinal = ?');
        for (const ordinal of changes.remove ?? []) {
            if (source.pendingCount > 0) rememberLinks(ordinal);
            remove.run(sourceKey, ordinal);
        }
        const discard = changes.discard;
        if (discard) {
            if (!discard.range) {
                db.prepare('DELETE FROM capture_pending WHERE sourceKey = ?').run(sourceKey);
                source.pendingCount = 0;
            } else {
                let after = 0;
                for (;;) {
                    discard.signal?.throwIfAborted();
                    const page = readPage(db, sourceKey, after);
                    if (!page.length) break;
                    for (const { ordinal, row } of page) {
                        if ((discard.range.startMs === undefined || row.observedAt >= discard.range.startMs)
                            && (discard.range.endMs === undefined || row.observedAt <= discard.range.endMs)) {
                            rememberLinks(ordinal);
                            remove.run(sourceKey, ordinal);
                            source.pendingCount--;
                        }
                        after = ordinal;
                    }
                    retireTouchedLinks();
                    await yieldToEventLoop();
                }
            }
        }
        if (source.pendingCount === 0 && (changes.remove?.size || discard)) {
            db.prepare('DELETE FROM capture_links WHERE sourceKey = ?').run(sourceKey);
            return;
        }
        retireTouchedLinks();
        if (changes.links?.size) writeLinks(db, sourceKey, changes.links);
    }

    function writeMetadata(db: SqliteDatabaseSync, sources: readonly (CaptureSourceMetadata & { pendingCount?: number })[],
        prior: ReadonlyMap<string, CaptureSnapshot>, mayWait = true): ReadonlyMap<string, CaptureSnapshot> {
        const writeSource = db.prepare(`INSERT INTO capture_sources (sourceKey, position, ciphertext) VALUES (?, ?, ?)
            ON CONFLICT(sourceKey) DO UPDATE SET position = excluded.position, ciphertext = excluded.ciphertext`);
        const removeSource = db.prepare('DELETE FROM capture_sources WHERE sourceKey = ?');
        const next = new Map<string, CaptureSnapshot>();
        for (const [position, { pendingCount: _count, ...source }] of sources.entries()) {
            const record = CaptureSourceMetadataSchema.parse(source);
            const sourceKey = keyOf(record.sourceId);
            if (next.has(sourceKey)) throw new Error('Duplicate native accounting source');
            const previous = prior.get(sourceKey);
            if (previous && !previous.waits && previous.position === position && isDeepStrictEqual(previous.record, record)) {
                next.set(sourceKey, previous);
                continue;
            }
            const now = performance.now();
            const waits = mayWait && previous?.position === position && now - previous.writtenAt < READ_POSITION_SAVE_INTERVAL_MS
                && onlyReadOn(previous, record);
            if (!waits) writeSource.run(sourceKey, position, seal(record));
            next.set(sourceKey, { position, record, writtenAt: waits ? previous.writtenAt : now, waits });
        }
        for (const sourceKey of prior.keys()) if (!next.has(sourceKey)) removeSource.run(sourceKey);
        return next;
    }

    function readState(db: SqliteDatabaseSync) {
        validateDatabase(db);
        const count = db.prepare('SELECT COUNT(*) AS pendingCount FROM capture_pending WHERE sourceKey = ?');
        const sources: NativeUsageCaptureSource[] = [];
        const read = new Map<string, CaptureSnapshot>();
        for (const row of db.prepare('SELECT sourceKey, position, ciphertext FROM capture_sources ORDER BY position').iterate()) {
            const { sourceKey, position, ciphertext } = SourceRowSchema.parse(row);
            const record = CaptureSourceMetadataSchema.parse(open(ciphertext));
            if (sourceKey !== keyOf(record.sourceId)) throw new Error('Native accounting custody source mismatch');
            const { pendingCount } = z.object({ pendingCount: z.int() }).parse(count.get(sourceKey));
            read.set(sourceKey, { position, record, writtenAt: Number.NEGATIVE_INFINITY, waits: false });
            sources.push({ ...record, pendingCount });
        }
        return { state: { v: 1, authority: input.authority, sources } satisfies NativeUsageCaptureState, read };
    }

    async function readDatabase(markerMissing = false): Promise<NativeUsageCaptureState> {
        const opened = await withDatabase(false, db => {
            // The first save creates the file before its transaction. A rollback leaves no schema.
            if (markerMissing && db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get() == null) return undefined;
            return readState(db);
        }, markerMissing ? () => undefined : undefined);
        if (!opened) {
            snapshots = undefined;
            return { v: 1, authority: input.authority, sources: [] };
        }
        const { state, read } = opened;
        if (markerMissing) await writeProtectedLocalStateFileAtomic(input.path, seal(marker));
        snapshots = read;
        return state;
    }

    async function initialize(state: NativeUsageCaptureState, legacy?: LegacyNativeUsageCaptureState): Promise<void> {
        const prepared = await withDatabase(true, async db => {
            // While v1 is still present, it owns the rows of an interrupted attempt.
            prepareCaptureDatabase(db);
            db.exec('DELETE FROM capture_sources; DELETE FROM capture_authority;');
            db.prepare('INSERT INTO capture_authority (id, ciphertext) VALUES (1, ?)').run(seal(marker));
            const metadata = writeMetadata(db, state.sources, new Map());
            for (const [index, { pending, threadLinks }] of (legacy?.sources ?? []).entries()) {
                const source = state.sources[index]!;
                const sourceKey = keyOf(source.sourceId);
                for (const page of captureImportPages(pending, { events: [] })) {
                    const identity = createNativeUsageAccountingIdentityCache(input);
                    const write = pendingWriter(db, sourceKey, source, identity);
                    for (const row of page) {
                        write({ externalKey: identity.externalKey(source.agent, source.sourceKey, row.nativeSessionId,
                            row.inferenceId ?? row.observation.key ?? undefined) ?? null, row });
                    }
                    await yieldToEventLoop();
                }
                if (threadLinks) for (const page of captureImportPages(Object.entries(threadLinks), { links: [] })) {
                    writeLinks(db, sourceKey, page);
                    await yieldToEventLoop();
                }
            }
            return metadata;
        });
        if (legacy) await withDatabase(false, validateDatabase);
        await writeProtectedLocalStateFileAtomic(input.path, seal(marker));
        snapshots = prepared;
    }

    async function load(): Promise<NativeUsageCaptureState> {
        let ciphertext: string;
        try {
            ciphertext = await readProtectedLocalStateFile(input.path);
        } catch (error) {
            if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error;
            // Failed marker verification can remove the published path after SQLite committed.
            return readDatabase(true);
        }
        const value = open(ciphertext);
        const installed = CaptureDatabaseMarkerSchema.safeParse(value);
        if (installed.success) {
            validateAuthority(installed.data.authority);
            return readDatabase();
        }
        const legacy = StoredNativeUsageCaptureStateSchema.parse(value);
        validateAuthority(legacy.authority);
        logger.info('[USAGE] Converting retained native accounting custody', { sealedBytes: ciphertext.length });
        const state = { v: 1, authority: input.authority, sources: legacy.sources.map(({ pending, threadLinks: _links, ...source }) =>
            ({ ...source, pendingCount: pending.length })) } satisfies NativeUsageCaptureState;
        await initialize(state, legacy);
        return state;
    }

    return {
        load() { return lock.inLock(load); },
        save(state, changes) {
            return lock.inLock(async () => {
                validateAuthority(state.authority);
                if (!snapshots) await load();
                const before = snapshots;
                if (!before) {
                    if (changes) throw new Error('Native accounting source was not installed');
                    return initialize(state);
                }
                snapshots = await withDatabase(false, async db => {
                    if (changes) {
                        const source = state.sources.find(candidate => candidate.sourceId === changes.sourceId);
                        if (!source) throw new Error('Native accounting source was not found');
                        await applyPendingChanges(db, source, changes);
                    }
                    return writeMetadata(db, state.sources, before);
                });
            });
        },
        saveReadPositions(atOnce) {
            return lock.inLock(async () => {
                const before = snapshots;
                const isDue = ({ waits, writtenAt }: CaptureSnapshot) => waits && (atOnce || performance.now() - writtenAt >= READ_POSITION_SAVE_INTERVAL_MS);
                if (!before || ![...before.values()].some(isDue)) return;
                snapshots = await withDatabase(false, db => writeMetadata(db, [...before.values()].map(({ record }) => record), before, !atOnce));
            });
        },
        readPendingPage(sourceId, after = 0) {
            return lock.inLock(() => withDatabase(false, db => readPage(db, keyOf(sourceId), after)));
        },
        findPending(sourceId, externalKeys) {
            if (!externalKeys.size) return Promise.resolve(new Map());
            return lock.inLock(() => withDatabase(false, db => {
                const sourceKey = keyOf(sourceId);
                const select = db.prepare(`SELECT ordinal, externalKey, ciphertext FROM capture_pending
                    WHERE sourceKey = ? AND externalKey = ? ORDER BY ordinal DESC LIMIT 1`);
                const result = new Map<string, NativeUsagePendingEntry>();
                for (const externalKey of externalKeys) {
                    const raw = select.get(sourceKey, externalKey);
                    if (raw != null) result.set(externalKey, decodePending(sourceKey, raw));
                }
                return result;
            }));
        },
        hasLinks(sourceId) {
            return lock.inLock(() => withDatabase(false, db =>
                db.prepare('SELECT 1 FROM capture_links WHERE sourceKey = ? LIMIT 1').get(keyOf(sourceId)) != null));
        },
        findLinks(sourceId, keys) {
            return lock.inLock(() => withDatabase(false, db => {
                const sourceKey = keyOf(sourceId);
                const select = db.prepare('SELECT ciphertext FROM capture_links WHERE sourceKey = ? AND linkKey = ?');
                const links = new Map<string, NativeUsageThreadLink>();
                for (const key of keys) {
                    const raw = select.get(sourceKey, linkKeyOf(sourceKey, key));
                    if (raw == null) continue;
                    const item = LinkRecordSchema.parse(open(CiphertextRowSchema.parse(raw).ciphertext));
                    if (item.sourceKey !== sourceKey || item.key !== key) throw new Error('Native accounting thread link custody mismatch');
                    links.set(key, item.value);
                }
                return links;
            }));
        },
    };
}
