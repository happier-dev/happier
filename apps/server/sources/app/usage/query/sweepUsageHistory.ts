import type { Prisma } from '@prisma/client';
import type { UsageAnalyticsQueryRequest } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { setImmediate } from 'node:timers/promises';
import { resolveDbSqlDialect } from '@/config/databaseProvider';
import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { getDbProviderFromEnv, prismaRuntime } from '@/storage/prisma';
import { legacyUsageReportCanonicalOrder } from '../legacyUsageReportSchema';
import { nativeUsageCoverageKey, nativeUsageCoverageSourceParts, readCompleteNativeUsageCoverageKeys, readPartialNativeUsageSources } from '../nativeUsageSourceCoverage';
import { usageRetentionBoundaryScope } from '../usageRetentionBoundary';
import { TEAM_CREDENTIAL_ONLY_USAGE_SOURCES } from '../usageSourceClassifier';
import { usageEventSelect, usageReportSelect } from './loadUsageEventsForQuery';
import { assertUsageReaderOpen } from './projectUsageAnalyticsDemands';
import type { NativeUsageCoverageFacts } from './projectUsageCoverageEvidence';
import { usageAccountingSubjectKey, type ScopedUsageEventRow } from './resolveScopedUsageContributions';
import { createScopedUsageEventRowNormalizer, createScopedUsageEvidenceRowNormalizer, readKeyedUsageThread, readScopedUsageAccountingEvidence, type ScopedUsageEventDbRow } from './scopedUsageEventRow';
import type { UsageHistory } from './usageHistory';

/** Rows of one read. They are decoded in one step, and other requests wait for that long. */
const portionRows = 1_000;

const usageReplayIdentitySelect = { id: true, sessionId: true, observedAt: true, agentId: true, machineId: true, metadata: true } as const;
type ReplayIdentity = Prisma.UsageEventGetPayload<{ select: typeof usageReplayIdentitySelect }>;

type Span = Readonly<{ startMs: number; endMs: number }>;
/** Runs one read. Each one has its own short transaction, unless the caller holds one. */
export type UsageHistoryReads = <T>(read: (tx: Tx) => Promise<T>) => Promise<T>;

/** The periods of all queries, without overlap. */
function mergeSpans(queries: readonly UsageAnalyticsQueryRequest[]): Span[] {
    const spans: { startMs: number; endMs: number }[] = [];
    for (const { startMs, endMs } of queries.map(({ dateRange }) => ({ startMs: dateRange?.startMs ?? -Infinity, endMs: dateRange?.endMs ?? Infinity }))
        .sort((left, right) => left.startMs - right.startMs)) {
        const last = spans.at(-1);
        if (last && startMs <= last.endMs) last.endMs = Math.max(last.endMs, endMs);
        else if (startMs < endMs) spans.push({ startMs, endMs });
    }
    return spans;
}

/** What is before the end and in none of the spans. */
function gapsBetween(spans: readonly Span[]): Span[] {
    return spans.flatMap((span, index) => {
        const startMs = spans[index - 1]?.endMs ?? -Infinity;
        return startMs < span.startMs ? [{ startMs, endMs: span.startMs }] : [];
    });
}

const between = ({ startMs, endMs }: Span): Prisma.DateTimeFilter => ({
    ...(Number.isFinite(startMs) ? { gte: new Date(startMs) } : {}), ...(Number.isFinite(endMs) ? { lt: new Date(endMs) } : {}) });

/** The keys under which older rows of the conversations of a period are found. */
class Conversations {
    readonly sessions = new Set<string>();
    readonly natives = new Set<string>();
    readonly producers = new Set<string>();

    add(row: ScopedUsageEventRow): void {
        if (row.sessionId !== null) this.sessions.add(row.sessionId);
        this.addPeer(row);
    }

    addPeer(row: Parameters<typeof readScopedUsageAccountingEvidence>[0]): boolean {
        const { accounting, subject } = readScopedUsageAccountingEvidence(row);
        if (accounting?.nativeSessionKey) this.producers.add(`key:${accounting.nativeSessionKey}`);
        else if (subject) this.natives.add(subject.nativeSessionKey);
        else if (accounting?.nativeSessionId) this.producers.add(`id:${accounting.nativeSessionId.replace(/[^a-zA-Z0-9]/g, '')}`);
        else return false;
        return true;
    }
}

/**
 * Reads the history that the queries need, in portions, so that a year of any size passes. No transaction stays open
 * between two portions. Rows that an import changes meanwhile can count in their old or their new form: an old day can
 * be a little behind until the next read. A row that is seen twice counts once. A released report that changes meanwhile
 * counts in its old or its new form.
 */
export async function sweepUsageHistory(reads: UsageHistoryReads, accountId: string, queries: readonly UsageAnalyticsQueryRequest[],
    history: UsageHistory, isReaderClosed?: () => boolean): Promise<NativeUsageCoverageFacts> {
    const spans = mergeSpans(queries);
    const gaps = gapsBetween(spans);
    const endMs = spans.at(-1)?.endMs ?? -Infinity;
    const base: Prisma.UsageEventWhereInput = { accountId, source: { notIn: [...TEAM_CREDENTIAL_ONLY_USAGE_SOURCES] } };
    const dialect = resolveDbSqlDialect(getDbProviderFromEnv(process.env, 'postgres'));
    const sessions = queries.length > 0 && queries.every(query => query.filters?.sessionIds?.length)
        ? new Set(queries.flatMap(query => query.filters!.sessionIds!)) : undefined;
    const conversations = new Conversations();
    const nativeSources = new Map<string, string>();
    const normalize = createScopedUsageEventRowNormalizer();
    const normalizeIdentity = createScopedUsageEvidenceRowNormalizer();

    const pause = async () => { await setImmediate(); assertUsageReaderOpen(isReaderClosed); };
    const toRow = (stored: ScopedUsageEventDbRow): ScopedUsageEventRow => {
        const row = normalize(stored);
        const { accounting, subject } = readScopedUsageAccountingEvidence(row);
        if (accounting?.path === 'native' && subject && history.acceptsCoverage(row)) {
            const source = JSON.stringify(nativeUsageCoverageSourceParts(subject));
            if (!nativeSources.has(source)) nativeSources.set(source, nativeUsageCoverageKey(accountId, subject));
        }
        return row;
    };
    const read = async (where: Prisma.UsageEventWhereInput, take?: number) => {
        const stored = await reads(tx => tx.usageEvent.findMany({ where: { AND: [base, where] }, select: usageEventSelect, orderBy: { observedAt: 'asc' }, take }));
        await pause();
        return stored.map(toRow);
    };
    const readByIds = async (ids: readonly string[]) => {
        if (dialect === 'postgres') return read({ id: { in: [...ids] } });
        const rows: ScopedUsageEventRow[] = [];
        for (const chunk of eventIdChunks(ids)) for (const row of await read({ id: { in: [...chunk] } })) rows.push(row);
        return rows.sort((left, right) => left.observedAt.getTime() - right.observedAt.getTime());
    };
    /** In the order of time. An instant always comes whole, because its rows have an order among themselves. */
    const sweep = async function* (span: Span, where: Prisma.UsageEventWhereInput = {}): AsyncGenerator<ScopedUsageEventRow[]> {
        let { startMs } = span;
        while (startMs < span.endMs) {
            let rows = await read({ AND: [where, { observedAt: between({ startMs, endMs: span.endMs }) }] }, portionRows);
            if (rows.length < portionRows) { if (rows.length) yield rows; return; }
            const lastMs = rows.at(-1)!.observedAt.getTime();
            if (rows[0]!.observedAt.getTime() === lastMs) {
                rows = await read({ AND: [where, { observedAt: new Date(lastMs) }] });
                startMs = lastMs + 1;
            } else {
                rows = rows.filter(row => row.observedAt.getTime() < lastMs);
                startMs = lastMs;
            }
            yield rows;
        }
    };

    type Report = Prisma.UsageReportGetPayload<{ select: typeof usageReportSelect }>;
    const visitReports = async (load: (tx: Tx) => Promise<Report[]>) => {
        const reports = await reads(load);
        await pause();
        history.addReports(reports.filter(report => report.updatedAt.getTime() < endMs));
        await pause();
        return reports.length === portionRows ? reports.at(-1)! : undefined;
    };
    const readReports = (where: Prisma.UsageReportWhereInput, orderBy: Prisma.UsageReportOrderByWithRelationInput[]) =>
        visitReports(tx => tx.usageReport.findMany({ where: { accountId, ...where }, orderBy, take: portionRows, select: usageReportSelect }));
    // In the order of the unique key, because any other order sorts all reports of the Account again for each portion.
    const bySession: Prisma.UsageReportOrderByWithRelationInput[] = [{ sessionId: 'asc' }, { key: 'asc' }];
    const sessionChunks = sessions ? eventIdChunks([...sessions]) : undefined;
    const nextSessionReports = (sessionId: string) => dialect === 'mysql'
        // MySQL can otherwise seek on the Session-only index and traverse other Accounts' rows.
        ? visitReports(tx => tx.$queryRaw<Report[]>(prismaRuntime.sql`SELECT id, \`key\`, sessionId, data, createdAt, updatedAt
            FROM \`UsageReport\` FORCE INDEX (UsageReport_accountId_sessionId_key_key)
            WHERE accountId = ${accountId} AND sessionId > ${sessionId} ORDER BY sessionId, \`key\` LIMIT ${portionRows}`))
        : readReports({ sessionId: { gt: sessionId } }, bySession);
    for (const chunk of sessionChunks ?? [undefined]) {
        const sessionRange = chunk ? { in: [...chunk] } : { not: null };
        for (let last = await readReports({ sessionId: sessionRange }, bySession); last;) {
            const { sessionId, key } = last;
            last = await readReports({ sessionId, key: { gt: key } }, bySession)
                ?? await (chunk ? readReports({ sessionId: { ...sessionRange, gt: sessionId! } }, bySession) : nextSessionReports(sessionId!));
        }
    }

    if (sessions && sessionChunks) {
        const peerSubjects = new Set<string>();
        const timeScope: Prisma.UsageEventWhereInput = Number.isFinite(endMs)
            ? { OR: [{ observedAt: { lt: new Date(endMs) } }, { scope: usageRetentionBoundaryScope }] } : {};
        const readIdentities = (where: Prisma.UsageEventWhereInput, take = portionRows) => reads(tx => tx.usageEvent.findMany({
            where: { AND: [base, timeScope, where] }, select: usageReplayIdentitySelect,
            orderBy: [{ observedAt: 'asc' }, { id: 'asc' }], take,
        }));
        const readIdentityPages = (where: Prisma.UsageEventWhereInput) => readUsageCursorPages<ReplayIdentity>((cursor, take) => readIdentities({
            AND: [where, cursor ? { OR: [{ observedAt: { gt: cursor.observedAt } }, { observedAt: cursor.observedAt, id: { gt: cursor.id } }] } : {}],
        }, take), isReaderClosed);
        if (sessionChunks.length === 1) {
            const where = { sessionId: { in: [...sessions] } };
            const hasPeers = await seedLinkedSessions([where]);
            if (!hasPeers) {
                for await (const rows of sweep({ startMs: -Infinity, endMs }, where)) {
                    history.add(rows);
                    await pause();
                }
                if (Number.isFinite(endMs)) history.add(await read({ ...where, scope: usageRetentionBoundaryScope, observedAt: { gte: new Date(endMs) } }));
                return coverage();
            }
        } else {
            await seedLinkedSessions(sessionChunks.map(chunk => ({ sessionId: { in: [...chunk] } })));
        }

        const readScoped = async function* () {
            if (dialect === 'postgres') {
                for await (const ids of readLinkedPostgresIds(reads, accountId, conversations, [{ startMs: -Infinity, endMs }], true)) {
                    const identities: ReplayIdentity[] = [];
                    for (const chunk of eventIdChunks(ids)) identities.push(...await readIdentities({ id: { in: [...chunk] } }));
                    yield readByIds(identities.filter(admits).map(({ id }) => id));
                }
            } else {
                for await (const identities of readIdentityPages({})) {
                    yield readByIds(identities.filter(admits).map(({ id }) => id));
                }
            }
        };
        for await (const rows of keepInstantsTogether(readScoped())) {
            history.add(rows);
            await pause();
        }
        return coverage();

        function admits(stored: ReplayIdentity): boolean {
            if (stored.sessionId !== null && sessions!.has(stored.sessionId)) return true;
            const row = normalizeIdentity(stored);
            return !readKeyedUsageThread(row) && peerSubjects.has(usageAccountingSubjectKey(row));
        }
        async function seedLinkedSessions(scopes: readonly Prisma.UsageEventWhereInput[]): Promise<boolean> {
            for (const sessionId of sessions!) conversations.sessions.add(sessionId);
            for (const scope of scopes) for await (const identities of readIdentityPages(scope)) {
                for (const stored of identities) {
                    const row = normalizeIdentity(stored);
                    if (readKeyedUsageThread(row) || !conversations.addPeer(row)) continue;
                    peerSubjects.add(usageAccountingSubjectKey(row));
                }
            }
            return peerSubjects.size > 0;
        }
    }

    // Select the next keys in composite-index order before sorting their reports.
    // PostgreSQL needs the Session column in the ordering even when it is NULL.
    const byKey = [...bySession, ...legacyUsageReportCanonicalOrder];
    let afterKey: string | undefined;
    while (true) {
        const keys = await reads(tx => tx.usageReport.findMany({
            select: { key: true }, where: { accountId, sessionId: null, key: afterKey === undefined ? undefined : { gt: afterKey } },
            orderBy: bySession, take: portionRows,
        }));
        await pause();
        if (!keys.length) break;
        const keyRange = { gte: keys[0]!.key, lte: keys.at(-1)!.key };
        const scope = { sessionId: null, key: keyRange };
        for (let last = await readReports(scope, byKey); last;) {
            const { id, key, createdAt, updatedAt } = last;
            last = await readReports({ ...scope, AND: [{ key: { gte: key } }],
                OR: [{ key: { gt: key } }, { updatedAt: { lt: updatedAt } },
                    { updatedAt, createdAt: { lt: createdAt } }, { updatedAt, createdAt, id: { lt: id } }] }, byKey);
        }
        if (keys.length < portionRows) break;
        afterKey = keyRange.lte;
    }

    for (const span of spans) for await (const rows of sweep(span)) {
        for (const row of rows) conversations.add(row);
        history.add(rows);
        await pause();
    }
    // Every released report has a place in the coverage, however old it is.
    for (const span of gaps) for await (const rows of sweep(span, { source: 'legacy_usage_report' })) history.add(rows);
    if (Number.isFinite(endMs)) history.add(await read({ scope: usageRetentionBoundaryScope, observedAt: { gte: new Date(endMs) } }));

    const inGaps = { OR: gaps.map(span => ({ observedAt: between(span) })) };
    const ofSessions = (sessionIds: ReadonlySet<string>) => portableQueryChunks({ values: [...sessionIds], bindingsPerValue: 1,
        fixedBindings: 8 + 2 * gaps.length + TEAM_CREDENTIAL_ONLY_USAGE_SOURCES.length }).map(chunk => ({ sessionId: { in: [...chunk] }, ...inGaps }));
    const released = history.releasedSessionIds();
    for (const where of ofSessions(released)) for (const span of gaps) for await (const rows of sweep(span, where)) {
        for (const row of rows) conversations.add(row);
        history.selectLinked(rows);
        await pause();
    }
    for (const sessionId of released) conversations.sessions.add(sessionId);

    const keepOlder = (rows: readonly ScopedUsageEventRow[]) => history.add(rows, row => row.source !== 'legacy_usage_report');
    if (gaps.length && dialect === 'postgres') {
        const olderBodies = async function* () {
            for await (const ids of readLinkedPostgresIds(reads, accountId, conversations, gaps)) {
                yield readByIds(ids);
            }
        };
        for await (const rows of keepInstantsTogether(olderBodies())) {
            keepOlder(await withPeers(rows, read));
            await pause();
        }
    } else if (gaps.length && (conversations.natives.size || conversations.producers.size)) {
        // The other databases cannot seek a conversation inside the metadata, so the older rows all pass by once.
        for (const span of gaps) for await (const rows of sweep(span)) { keepOlder(rows); await pause(); }
    } else if (gaps.length) {
        const older = [{ scope: usageRetentionBoundaryScope, ...inGaps }, ...ofSessions(conversations.sessions)];
        for (const where of older) for (const span of gaps) for await (const rows of sweep(span, where)) keepOlder(await withPeers(rows, read));
    }
    return coverage();

    async function coverage(): Promise<NativeUsageCoverageFacts> {
        const completeKeys = await reads(tx => readCompleteNativeUsageCoverageKeys(tx, accountId, new Set(nativeSources.values())));
        const partial = await reads(tx => readPartialNativeUsageSources(tx, accountId));
        return { accountId, completeKeys, partial };
    }
}

type ReadRows = (where: Prisma.UsageEventWhereInput) => Promise<ScopedUsageEventRow[]>;

/** Rows of the same instant can move the places of ordered Runner rows, also when they are not needed themselves. */
async function withPeers(rows: ScopedUsageEventRow[], read: ReadRows): Promise<ScopedUsageEventRow[]> {
    const instants = new Set(rows.flatMap(row => {
        const { accounting } = readScopedUsageAccountingEvidence(row);
        return accounting?.path === 'runtime' && accounting.runtimeEventOrder ? [row.observedAt.getTime()] : [];
    }));
    if (!instants.size) return rows;
    const byId = new Map(rows.map(row => [row.id, row]));
    for (const times of portableQueryChunks({ values: [...instants], bindingsPerValue: 1, fixedBindings: 8 + TEAM_CREDENTIAL_ONLY_USAGE_SOURCES.length })) {
        for (const row of await read({ observedAt: { in: times.map(time => new Date(time)) } })) if (!byId.has(row.id)) byId.set(row.id, row);
    }
    return [...byId.values()].sort((left, right) => left.observedAt.getTime() - right.observedAt.getTime());
}

function eventIdChunks(ids: readonly string[]): readonly (readonly string[])[] {
    return portableQueryChunks({ values: ids, bindingsPerValue: 1, fixedBindings: 12 + TEAM_CREDENTIAL_ONLY_USAGE_SOURCES.length });
}

/** Readers choose a cursor order. Usage owns the read size and yields before handing each page to accounting. */
export async function* readUsageCursorPages<Row>(read: (cursor: Row | undefined, take: number) => Promise<Row[]>,
    isReaderClosed?: () => boolean): AsyncGenerator<Row[]> {
    let cursor: Row | undefined;
    while (true) {
        assertUsageReaderOpen(isReaderClosed);
        const page = await read(cursor, portionRows);
        await setImmediate();
        assertUsageReaderOpen(isReaderClosed);
        if (page.length) yield page;
        if (page.length < portionRows) return;
        cursor = page.at(-1)!;
    }
}

/** Reassemble an instant across read pages before assigning its Runner the accounting order. */
async function* keepInstantsTogether(pages: AsyncIterable<ScopedUsageEventRow[]>): AsyncGenerator<ScopedUsageEventRow[]> {
    let pending: ScopedUsageEventRow[] = [];
    for await (const rows of pages) {
        const last = rows.at(-1)?.observedAt.getTime();
        if (last === undefined) continue;
        const earlier = rows.filter(row => row.observedAt.getTime() !== last);
        if (pending.length && pending[0]!.observedAt.getTime() !== last) {
            for (const row of earlier) pending.push(row);
            yield pending;
            pending = [];
        } else if (earlier.length) {
            yield earlier;
        }
        for (const row of rows) if (row.observedAt.getTime() === last) pending.push(row);
    }
    if (pending.length) yield pending;
}

/**
 * Match UsageEvent_account_native_subject_idx, UsageEvent_account_producer_key_idx and UsageEvent_account_string_metadata_idx.
 * One search for all ids, delivered in portions in the order of time, with one look-up per conversation: for a list of
 * thousands of keys, or for the next portion in the order of time, PostgreSQL passes the whole older history instead.
 */
async function* readLinkedPostgresIds(reads: UsageHistoryReads, accountId: string, { sessions, natives, producers }: Conversations,
    spans: readonly Span[], sessionScoped = false): AsyncGenerator<string[]> {
    const { sql, join, raw, empty } = prismaRuntime;
    const at = (ms: number) => sql`CAST(${new Date(ms).toISOString()} AS timestamp)`;
    const dates = join(spans.map(({ startMs, endMs }) => sql`(TRUE
        ${Number.isFinite(endMs) ? sql`AND e."observedAt" < ${at(endMs)}` : empty}
        ${Number.isFinite(startMs) ? sql`AND e."observedAt" >= ${at(startMs)}` : empty})`), ' OR ');
    const boundary = sql`e."scope" = ${raw("'retention_boundary'")}`;
    const scope = sql`e."accountId" = ${accountId} AND e."source" NOT IN (${join([...TEAM_CREDENTIAL_ONLY_USAGE_SOURCES])})
        AND (${dates} ${sessionScoped ? sql`OR ${boundary}` : empty})`;
    const object = raw(`jsonb_typeof(e."metadata") = 'object'`);
    const producer = raw(`COALESCE('key:' || (e."metadata" #>> '{usageAccounting,nativeSessionKey}'),
        'id:' || regexp_replace(e."metadata" #>> '{usageAccounting,nativeSessionId}', '[^a-zA-Z0-9]', '', 'g'))`);
    const linkedTo = (keys: ReadonlySet<string>, predicate: Prisma.Sql) => sql`SELECT linked.* FROM unnest(CAST(${[...keys]} AS text[])) AS conversation(key)
        CROSS JOIN LATERAL (SELECT e."id", e."observedAt" FROM "UsageEvent" e WHERE ${scope} AND ${predicate} OFFSET 0) linked`;
    const every = (predicate: Prisma.Sql) => sql`SELECT e."id", e."observedAt" FROM "UsageEvent" e WHERE ${scope} AND ${predicate}`;
    const arms = [
        linkedTo(sessions, sql`e."sessionId" = conversation.key`),
        ...(natives.size ? [linkedTo(natives, sql`${object} AND (e."metadata" #>> '{accountingSubject,sourceRootKey}') IS NOT NULL
            AND (e."metadata" #>> '{accountingSubject,nativeSessionKey}') IS NOT NULL
            AND (e."metadata" #>> '{accountingSubject,nativeSessionKey}') = conversation.key`)] : []),
        ...(producers.size ? [linkedTo(producers, sql`${object} AND ((e."metadata" #>> '{usageAccounting,nativeSessionKey}') IS NOT NULL
            OR (e."metadata" #>> '{usageAccounting,nativeSessionId}') IS NOT NULL) AND ${producer} = conversation.key`)] : []),
        ...(!sessionScoped || natives.size || producers.size ? [every(raw(`jsonb_typeof(e."metadata") = 'string'`))] : []),
        ...(!sessionScoped ? [every(boundary)] : []),
    ];
    const portions = await reads(tx => tx.$queryRaw<{ ids: string[] }[]>(sql`SELECT array_agg("id" ORDER BY "observedAt", "id") AS "ids" FROM (
        SELECT "id", "observedAt", (row_number() OVER (ORDER BY "observedAt", "id") - 1) / ${raw(String(portionRows))} AS "portion"
        FROM (${join(arms, ' UNION ')}) linked) numbered GROUP BY "portion" ORDER BY "portion"`));
    for (const { ids } of portions) yield ids;
}
