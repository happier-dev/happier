import { inReadSnapshot, inTx, type Tx } from "@/storage/inTx";
import { getDbProviderFromEnv, resolveDbSqlDialect } from "@/config/databaseProvider";
import type { AccountStoredContentCompatibilityEvaluation } from "@/app/clientCompatibility/accountStoredContentCompatibility";
import { resolveSessionHostReferencesForAuthenticationInTx } from "@/app/session/pluginCollectionHostReferenceAdapter";
import type { SessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication";
import { listQueuedExecutionRunPendingTargetsForSessions } from "@/app/session/pending/pendingMessageService";
import { readAuthoritativeSessionDeletionChangeV1, SessionDeletionChangeHintSchema, type ChangesResponse } from '@happier-dev/protocol/changes';
import { getResolvedLazyDefinitionValue } from '@happier-dev/protocol/lazyZodSchema';
import { ExecutionRunIdSchema, SessionIdSchema } from '@happier-dev/protocol/sessions/idsV1';
import { isPairedProviderAccountUsageChangeV1 } from '@happier-dev/protocol/changes/providerAccountUsage';
import { projectAccountSelfChangeHint } from './accountSelfChangeHint';
import { projectAccountKvChangeHint } from './accountKvChangeHint';
import { isSessionOrganizationRowChangeEntity, projectSessionOrganizationRowChangeHint } from './sessionOrganizationChangeHint';
import { PluginDomainDataCollectionChangeHintSchema } from '@happier-dev/protocol/changes/pluginDomain';
import { PROJECT_SOURCES_ACCOUNT_CHANGE_ENTITY_ID_V1, type ProjectSourceRowChangeHintV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { isProjectSourceRowChange, readStoredProjectSourceRowChange } from '@/app/projects/sources/projectSourceRowChange';
import type { TeamOperationAuthenticationContext } from '@/app/teams/actorContext';

function canProjectPendingExecutionRunTargets(value: unknown): boolean {
    if (value === null || value === undefined) return true;
    if (typeof value !== "object" || Array.isArray(value)) return false;
    return !('lifecycle' in value && value.lifecycle === 'deleted' && SessionDeletionChangeHintSchema.safeParse(value).success);
}

const EMPTY_PENDING_RUN_IDS: ReadonlyMap<string, readonly string[]> = new Map();

/** One committed AccountChange row as stored (the feed reads it; a publishing write returns it). */
export type AccountChangeRowFacts = Readonly<{ cursor: number; kind: string; entityId: string; changedAt: Date; hint: unknown }>;

/** Project the stored predecessor without widening the wire hint. */
function projectCollectionChangeHint(hint: unknown, after: number): unknown {
    if (!hint || typeof hint !== 'object' || Array.isArray(hint)
        || !('previousCollectionCursor' in hint)) return hint;
    const { previousCollectionCursor, ...latest } = hint;
    const parsed = PluginDomainDataCollectionChangeHintSchema.safeParse(latest);
    if (!parsed.success || !('rowIds' in parsed.data)) return null;
    if (typeof previousCollectionCursor === 'number' && after >= previousCollectionCursor) return parsed.data;

    // Coalescence may have replaced a full invalidation or other changed rows.
    const { rowIds: _rowIds, indexChanges: _indexChanges, ...scope } = parsed.data;
    return { ...scope, full: true };
}

type SessionAccessResolutionEntry = Readonly<{
    sessionId: string;
    cursor: number;
    resolution: Readonly<{ status: string }>;
}>;

const HIDDEN_CHANGE_KINDS_BY_MASK: readonly (readonly string[])[] = Object.freeze([
    Object.freeze([]),
    Object.freeze(['pluginDomain']),
    Object.freeze(['machinePool']),
    Object.freeze(['pluginDomain', 'machinePool']),
    Object.freeze(['savedSecretResource']),
    Object.freeze(['pluginDomain', 'savedSecretResource']),
    Object.freeze(['machinePool', 'savedSecretResource']),
    Object.freeze(['pluginDomain', 'machinePool', 'savedSecretResource']),
]);

/** O(1) zero-allocation hidden change kinds lookup matching `isAccountChangeRowVisibleToCompatibility`. */
export function resolveHiddenAccountChangeKinds(
    compatibility: AccountStoredContentCompatibilityEvaluation,
): readonly string[] {
    if (compatibility.supportsSessionAccessWitnessProtocol) return HIDDEN_CHANGE_KINDS_BY_MASK[0]!;
    const mask =
        (compatibility.supportsPluginDataProtocol ? 0 : 1)
        | (compatibility.supportsMachinePoolChangeProtocol ? 0 : 2)
        | (compatibility.supportsSavedSecretResourceChangeProtocol ? 0 : 4);
    return HIDDEN_CHANGE_KINDS_BY_MASK[mask]!;
}

let resolvedSessionIdSchema: typeof SessionIdSchema | undefined;
let resolvedExecutionRunIdSchema: typeof ExecutionRunIdSchema | undefined;

function unwrapLazySchema<T extends object>(schema: T): T {
    void (schema as { _zod?: unknown })._zod;
    return getResolvedLazyDefinitionValue(schema);
}

/** Kinds this peer's stored-content compatibility cannot consume are hidden. */
export function isAccountChangeRowVisibleToCompatibility(
    row: Pick<AccountChangeRowFacts, 'kind'>, compatibility: AccountStoredContentCompatibilityEvaluation,
): boolean {
    if (row.kind === 'pluginDomain') return compatibility.supportsPluginDataProtocol;
    if (row.kind === 'machinePool') return compatibility.supportsMachinePoolChangeProtocol;
    if (row.kind === 'savedSecretResource') return compatibility.supportsSavedSecretResourceChangeProtocol;
    return true;
}

/**
 * Account-wide facts of these rows, the same for every credential: queued execution-run ids per
 * changed Session (one read). The feed and the wake fan-out both read them here.
 */
export async function readAccountChangeRowsPendingRunIds(
    reader: Tx, accountId: string, rows: readonly AccountChangeRowFacts[],
): Promise<ReadonlyMap<string, string[]>> {
    const sessionIds = [...new Set(rows.flatMap(row =>
        row.kind === 'session' && canProjectPendingExecutionRunTargets(row.hint) ? [row.entityId] : []))];
    const pendingRunIdsBySessionId = new Map<string, string[]>();
    if (sessionIds.length === 0) return pendingRunIdsBySessionId;
    for (const target of await listQueuedExecutionRunPendingTargetsForSessions({ accountId, sessionIds, reader })) {
        const existing = pendingRunIdsBySessionId.get(target.sessionId);
        if (existing) existing.push(target.runId);
        else pendingRunIdsBySessionId.set(target.sessionId, [target.runId]);
    }
    return pendingRunIdsBySessionId;
}

/**
 * One credential's access to the Sessions these (already visible) rows name: the Session access
 * owner's batched decision, one read for the rows, not one per changed Session. Only the latest
 * cursor for an exact Session needs its canonical access fact; advisory kinds do not grant access.
 */
export async function readAccountChangeRowsSessionAccess(
    reader: Tx, accountId: string, visibleRows: readonly AccountChangeRowFacts[],
    authentication: () => SessionAccessAuthentication,
): Promise<readonly SessionAccessResolutionEntry[]> {
    const sessionChangeCursors = new Map<string, number>();
    for (const row of visibleRows) {
        const id = row.entityId.trim();
        if (row.kind === 'session' && id.length > 0) sessionChangeCursors.set(id, row.cursor);
    }
    if (sessionChangeCursors.size === 0) return [];
    const resolutions = await resolveSessionHostReferencesForAuthenticationInTx({
        tx: reader, accountId, targetIds: [...sessionChangeCursors.keys()], authentication: authentication(),
    });
    return [...sessionChangeCursors].map(([sessionId, cursor]) => ({ sessionId, cursor,
        resolution: resolutions.get(sessionId) ?? { status: 'unavailable' as const } }));
}

/** Read only current row facts that this credential may receive. */
export async function readAccountChangeRowsSourceChanges(
    tx: Tx,
    accountId: string,
    rows: readonly AccountChangeRowFacts[],
    authentication: TeamOperationAuthenticationContext,
    after: number,
): Promise<ReadonlyMap<number, ProjectSourceRowChangeHintV1>> {
    let contiguous = after;
    const changes = rows.flatMap(row => {
        // A catalog row can coalesce. A gap may conceal an earlier audience
        // change whose old Team is absent from the latest stored row.
        if (row.cursor === contiguous + 1) contiguous = row.cursor;
        const change = readStoredProjectSourceRowChange(row);
        return change && (change.kind === 'metadata' || contiguous === row.cursor) ? [{ ...change, cursor: row.cursor }] : [];
    });
    if (changes.length === 0) return new Map();
    const { readProjectSourceRowChangesInTx } = await import('@/app/projects/sources/projectSourceService');
    return readProjectSourceRowChangesInTx(tx, accountId, changes, authentication);
}

/**
 * Runs the change-feed reads on one admitted connection. Each statement must see newly committed
 * retention/access changes: READ COMMITTED preserves those fresh phases on PostgreSQL (a repeatable
 * snapshot would conceal the final changesFloor update). SQLite has no READ COMMITTED transaction,
 * so each phase is its own fresh snapshot; single-statement phases need no frame.
 */
export async function withAccountChangesReads<T>(
    run: (read: <R>(operation: (tx: Tx) => Promise<R>, singleStatement?: boolean) => Promise<R>) => Promise<T>,
): Promise<T> {
    return getDbProviderFromEnv(process.env, 'postgres') === 'sqlite'
        ? run((operation, singleStatement) => inReadSnapshot(operation, singleStatement ? { singleStatementRead: true } : undefined))
        // Reads return caller data, never a write's TransactionResult (the inReadSnapshot shape).
        : (await inTx(async tx => ({ value: await run(operation => operation(tx)) }), { readOnly: true, isolationLevel: 'ReadCommitted' })).value;
}

/**
 * Projects visible rows into the page one credential sees. A Team authentication refusal is per
 * Session: that Session's entry is unavailable (as the Session list omits it) and the rest of the
 * feed stays readable. An unavailable accepted method (Home outage, unreadable fact) is not a
 * refusal: access is indeterminate, and a witnessed `unavailable` would purge the Session and
 * advance the cursor past it, so that page is never acknowledged (`authentication-unavailable`).
 */
export function projectAccountChangesPage(input: Readonly<{
    visibleRows: readonly AccountChangeRowFacts[];
    after: number;
    nextCursor: number;
    /** More rows may follow `nextCursor`. Omitted on the released HTTP envelope. */
    full?: boolean;
    pendingRunIdsBySessionId: ReadonlyMap<string, readonly string[]>;
    /** Undefined when the peer does not consume the Session access witness. */
    sessionAccessResolutions: readonly SessionAccessResolutionEntry[] | undefined;
    sourceChanges?: ReadonlyMap<number, ProjectSourceRowChangeHintV1>;
}>): Exclude<AccountChangesPageRead, Readonly<{ status: 'account-not-found' | 'cursor-gone' }>> {
    const { visibleRows, nextCursor, sessionAccessResolutions } = input;
    let unavailableSessionIds: Set<string> | null = null;
    let sessionAccessWitness:
        | {
            v: 1;
            throughCursor: number;
            entries: Array<{ sessionId: string; cursor: number; status: 'available' | 'unavailable' }>;
        }
        | undefined;
    if (sessionAccessResolutions !== undefined) {
        const entries = new Array<{ sessionId: string; cursor: number; status: 'available' | 'unavailable' }>(
            sessionAccessResolutions.length,
        );
        for (let i = 0; i < sessionAccessResolutions.length; i += 1) {
            const entry = sessionAccessResolutions[i]!;
            const status = entry.resolution.status;
            if (status === 'authentication_unavailable') {
                return { status: 'authentication-unavailable' };
            }
            const available = status === 'available';
            if (!available) {
                (unavailableSessionIds ??= new Set<string>()).add(entry.sessionId);
            }
            entries[i] = {
                sessionId: entry.sessionId,
                cursor: entry.cursor,
                status: available ? 'available' : 'unavailable',
            };
        }
        sessionAccessWitness = { v: 1, throughCursor: nextCursor, entries };
    }
    const changes = new Array<ChangesResponse['changes'][number]>(visibleRows.length);
    for (let i = 0; i < visibleRows.length; i += 1) {
        const row = visibleRows[i]!;
        const changedAt = row.changedAt.getTime();
        const kind = row.kind;
        let entityId = row.entityId;
        let hint: unknown;
        if (isProjectSourceRowChange(row)) {
            entityId = PROJECT_SOURCES_ACCOUNT_CHANGE_ENTITY_ID_V1;
            hint = input.sourceChanges?.get(row.cursor) ?? null;
        } else if (kind === 'session') {
            if (unavailableSessionIds !== null && unavailableSessionIds.has(row.entityId.trim())) {
                // The access-loss event itself: only an authoritative deletion fact survives.
                const deletion = readAuthoritativeSessionDeletionChangeV1({
                    cursor: row.cursor,
                    kind,
                    entityId: row.entityId,
                    changedAt,
                    hint: row.hint ?? null,
                });
                hint = deletion ? row.hint : null;
            } else if (canProjectPendingExecutionRunTargets(row.hint)) {
                const pendingExecutionRunIds = input.pendingRunIdsBySessionId.get(row.entityId) ?? [];
                hint = row.hint !== null && typeof row.hint === 'object' && !Array.isArray(row.hint)
                    ? { ...(row.hint as Record<string, unknown>), pendingExecutionRunIds }
                    : { pendingExecutionRunIds };
            } else {
                hint = row.hint ?? null;
            }
        } else if (kind === 'pluginDomain') {
            hint = projectCollectionChangeHint(row.hint, input.after) ?? null;
        } else if (kind === 'kv') {
            hint = projectAccountKvChangeHint(row.hint, input.after) ?? null;
        } else if (kind === 'account' && row.entityId === 'self') {
            hint = projectAccountSelfChangeHint(row.hint, input.after) ?? null;
        } else if (isSessionOrganizationRowChangeEntity(kind, row.entityId)) {
            hint = projectSessionOrganizationRowChangeHint(row.hint, input.after) ?? null;
        } else {
            hint = row.hint ?? null;
        }
        changes[i] = { cursor: row.cursor, kind, entityId, changedAt, hint };
    }
    return { status: 'ok', page: {
        changes,
        nextCursor,
        ...(input.full === undefined ? {} : { full: input.full }),
        ...(sessionAccessWitness === undefined ? {} : { sessionAccessWitness }),
    } };
}

/**
 * The one page boundary for Account change rows in feed order (`cursor`, `kind`, `entityId`):
 * `GET /v2/changes` cuts the rows it read and the wake fan-out cuts the rows the write stored,
 * so a pushed page ends exactly where the feed read would.
 *
 * A V4 reader (`supportsFull`) is handed at least one row past the limit when more exist, so
 * `full` is exact, and is never acknowledged only the legacy/global half of a verified quota
 * pair: the pair is deferred together, or carried on a one-row page. A released reader is handed
 * at most `limit` rows and drains by row count, so it keeps its original row boundary and a page
 * of `limit` rows is full.
 */
export function cutAccountChangesPage<Row extends Readonly<{ kind: string; entityId: string; cursor: number; hint?: unknown }>>(
    sortedRows: readonly Row[], limit: number, options: Readonly<{ supportsFull: boolean }>,
): Readonly<{ rows: Row[]; full: boolean }> {
    if (!options.supportsFull) return { rows: sortedRows.slice(0, limit), full: sortedRows.length >= limit };
    const last = sortedRows[limit - 1];
    const next = sortedRows[limit];
    const splitQuotaPair = last && next && isPairedProviderAccountUsageChangeV1(last, next);
    return { rows: sortedRows.slice(0, splitQuotaPair ? limit === 1 ? 2 : limit - 1 : limit), full: sortedRows.length > limit };
}

export type AccountChangesPageRead =
    | Readonly<{ status: 'account-not-found' }>
    | Readonly<{ status: 'cursor-gone'; currentCursor: number; changesFloor: number;
        reason: 'cursor-in-future' | 'cursor-behind-floor' | 'cursor-behind-floor-after-rows' }>
    /** Access is indeterminate for this credential (Home outage, unreadable fact): never acknowledge. */
    | Readonly<{ status: 'authentication-unavailable' }>
    | Readonly<{ status: 'ok'; page: ChangesResponse }>;

/**
 * The one Account change-feed page owner: `GET /v2/changes` and the Account wake
 * fan-out read the page a credential may see through this function, so a pushed
 * page is exactly the page that credential would read.
 *
 * Visibility is decided here, per credential: stored-content compatibility hides
 * kinds the peer cannot consume, and the Session access owner resolves each
 * changed Session for this credential. A Session it cannot reach keeps its row
 * as the access-loss event (cursor, witness `unavailable`, and an authoritative
 * deletion fact when that is what happened) but carries none of the Session's
 * change facts.
 */
type PostgresAccountChangesPageRow = Readonly<{
    cursor: number;
    kind: string;
    entityId: string;
    changedAtIso: string;
    hint: unknown;
}>;

type PostgresPendingTargetRow = Readonly<{
    sessionId: string;
    runId: string;
}>;

type PostgresAccountChangesSnapshotRow = Readonly<{
    seq: number | bigint;
    changesFloor: number | bigint;
    rows: readonly PostgresAccountChangesPageRow[] | null;
    pendingTargets: readonly PostgresPendingTargetRow[] | null;
}>;

async function readAccountChangesSnapshotPostgres(input: Readonly<{
    accountId: string;
    after: number;
    readThroughSnapshot: boolean;
    sessionId: string | undefined;
    selectedKinds: readonly string[] | undefined;
    hiddenKinds: readonly string[];
    take: number;
}>): Promise<
    | Readonly<{
        status: 'ok';
        account: Readonly<{ seq: number; changesFloor: number }>;
        readRows: AccountChangeRowFacts[];
        pendingRunIdsBySessionId: ReadonlyMap<string, string[]>;
    }>
    | Readonly<{ status: 'account-not-found' }>
    | null
> {
    const result = await inReadSnapshot(
        tx => typeof tx.$queryRawUnsafe === 'function'
            ? tx.$queryRawUnsafe<PostgresAccountChangesSnapshotRow[]>(
                `WITH acct AS (
                    SELECT "seq", "changesFloor"
                    FROM "Account"
                    WHERE "id" = $1
                ),
                page AS (
                    SELECT c."cursor", c."kind", c."entityId", c."changedAt", c."hint"
                    FROM "AccountChange" c
                    CROSS JOIN acct
                    WHERE c."accountId" = $1
                      AND acct."seq" > $2::integer
                      AND acct."changesFloor" <= $2::integer
                      AND c."cursor" > $2::integer
                      AND (NOT $3::boolean OR c."cursor" <= acct."seq")
                      AND ($4::text IS NULL OR c."entityId" = $4::text)
                      AND ($5::text[] IS NULL OR c."kind" = ANY($5::text[]))
                      AND ($6::text[] IS NULL OR NOT (c."kind" = ANY($6::text[])))
                    ORDER BY c."cursor" ASC, c."kind" ASC, c."entityId" ASC
                    LIMIT $7::integer
                ),
                pending_targets AS (
                    SELECT p."sessionId", p."targetExecutionRunId", p."position"
                    FROM "SessionPendingMessage" p
                    INNER JOIN "Session" s ON s."id" = p."sessionId"
                    WHERE p."sessionId" IN (SELECT DISTINCT "entityId" FROM page WHERE "kind" = 'session')
                      AND s."accountId" = $1
                      AND p."status" = 'queued'
                      AND p."targetExecutionRunId" IS NOT NULL
                )
                SELECT
                    acct."seq",
                    acct."changesFloor",
                    COALESCE(
                        (SELECT jsonb_agg(
                            jsonb_build_object(
                                'cursor', page."cursor",
                                'kind', page."kind",
                                'entityId', page."entityId",
                                'changedAtIso', to_char(page."changedAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
                                'hint', page."hint"
                            )
                            ORDER BY page."cursor" ASC, page."kind" ASC, page."entityId" ASC
                        ) FROM page),
                        '[]'::jsonb
                    ) AS "rows",
                    COALESCE(
                        (SELECT jsonb_agg(
                            jsonb_build_object(
                                'sessionId', pt."sessionId",
                                'runId', pt."targetExecutionRunId"
                            )
                            ORDER BY pt."sessionId" ASC, pt."position" ASC
                        ) FROM pending_targets pt),
                        '[]'::jsonb
                    ) AS "pendingTargets"
                FROM acct`,
                input.accountId,
                input.after,
                input.readThroughSnapshot,
                input.sessionId ?? null,
                input.selectedKinds === undefined ? null : [...input.selectedKinds],
                input.hiddenKinds.length === 0 ? null : [...input.hiddenKinds],
                input.take,
            )
            : Promise.resolve(null),
        { singleStatementRead: true },
    );
    if (!Array.isArray(result)) return null;
    const snapshot = result[0];
    if (!snapshot) return { status: 'account-not-found' };
    const rawRows = Array.isArray(snapshot.rows) ? snapshot.rows : [];
    const readRows: AccountChangeRowFacts[] = rawRows.map(row => ({
        cursor: Number(row.cursor),
        kind: row.kind,
        entityId: row.entityId,
        changedAt: new Date(row.changedAtIso),
        hint: row.hint ?? null,
    }));
    const pendingRunIdsBySessionId = new Map<string, string[]>();
    const rawTargets = Array.isArray(snapshot.pendingTargets) ? snapshot.pendingTargets : [];
    if (rawTargets.length > 0) {
        const seen = new Set<string>();
        for (let i = 0; i < rawTargets.length; i += 1) {
            const target = rawTargets[i]!;
            const sessionSchema = resolvedSessionIdSchema ??= unwrapLazySchema(SessionIdSchema);
            const runSchema = resolvedExecutionRunIdSchema ??= unwrapLazySchema(ExecutionRunIdSchema);
            const parsedSession = sessionSchema.safeParse(target.sessionId);
            const parsedRun = runSchema.safeParse(target.runId);
            if (!parsedSession.success || !parsedRun.success) continue;
            const key = `${parsedSession.data}\u0000${parsedRun.data}`;
            if (seen.has(key)) continue;
            seen.add(key);
            const existing = pendingRunIdsBySessionId.get(parsedSession.data);
            if (existing) existing.push(parsedRun.data);
            else pendingRunIdsBySessionId.set(parsedSession.data, [parsedRun.data]);
        }
    }
    return {
        status: 'ok',
        account: { seq: Number(snapshot.seq), changesFloor: Number(snapshot.changesFloor) },
        readRows,
        pendingRunIdsBySessionId,
    };
}

export async function readAccountChangesPage(input: Readonly<{
    accountId: string;
    after: number;
    limit: number;
    /** Selected kinds (a selected read certifies every cursor through the Account snapshot). */
    kinds?: readonly string[];
    sessionId?: string;
    compatibility: AccountStoredContentCompatibilityEvaluation;
    readAuthentication: () => SessionAccessAuthentication;
    readSourceAuthentication?: () => TeamOperationAuthenticationContext;
}>): Promise<AccountChangesPageRead> {
    const { accountId: userId, after, limit, sessionId, compatibility } = input;
    const selectedKinds = input.kinds;
    // The same V4 declaration admits the additive change-feed response fields.
    // Released readers reject those fields and drain by the requested row count.
    const supportsFull = compatibility.supportsSessionAccessWitnessProtocol;
    const readThroughSnapshot = selectedKinds !== undefined || !supportsFull;
    const readSourceAuthentication = input.readSourceAuthentication;
    const readSourceChanges = (rows: readonly AccountChangeRowFacts[]) =>
        readSourceAuthentication && supportsFull && rows.some(isProjectSourceRowChange)
            ? inReadSnapshot(tx => readAccountChangeRowsSourceChanges(tx, userId, rows, readSourceAuthentication(), after))
            : undefined;
    // Fill a legacy page with visible rows so its length still signals exhaustion.
    const hiddenKinds = resolveHiddenAccountChangeKinds(compatibility);
    const kindFilter = selectedKinds === undefined && hiddenKinds.length === 0 ? {} : { kind: {
        ...(selectedKinds === undefined ? {} : { in: [...selectedKinds] }),
        ...(hiddenKinds.length === 0 ? {} : { notIn: [...hiddenKinds] }),
    } };

    // On PostgreSQL, one MVCC statement atomically captures Account.seq, Account.changesFloor,
    // AccountChange rows, and queued Execution Run targets with 0 interactive transactions and
    // no second Account floor re-read (retention advances changesFloor and deletes rows atomically).
    if (resolveDbSqlDialect(getDbProviderFromEnv(process.env, 'postgres')) === 'postgres') {
        const pgSnapshot = await readAccountChangesSnapshotPostgres({
            accountId: userId,
            after,
            readThroughSnapshot,
            sessionId,
            selectedKinds,
            hiddenKinds,
            take: supportsFull ? limit + 1 : limit,
        });
        if (pgSnapshot !== null) {
            if (pgSnapshot.status === 'account-not-found') return { status: 'account-not-found' } as const;
            const { account, readRows, pendingRunIdsBySessionId } = pgSnapshot;
            if (after > account.seq) {
                return { status: 'cursor-gone', currentCursor: account.seq, changesFloor: account.changesFloor, reason: 'cursor-in-future' } as const;
            }
            if (after < account.changesFloor) {
                return { status: 'cursor-gone', currentCursor: account.seq, changesFloor: account.changesFloor, reason: 'cursor-behind-floor' } as const;
            }
            if (after === account.seq) {
                return projectAccountChangesPage({
                    visibleRows: [],
                    after,
                    nextCursor: after,
                    ...(supportsFull ? { full: false } : {}),
                    pendingRunIdsBySessionId: EMPTY_PENDING_RUN_IDS,
                    sessionAccessResolutions: supportsFull ? [] : undefined,
                });
            }
            const { rows, full } = cutAccountChangesPage(readRows, limit, { supportsFull });
            const visibleRows = supportsFull ? rows.filter(row => isAccountChangeRowVisibleToCompatibility(row, compatibility)) : rows;
            const hasSessionAccessRows = visibleRows.some(
                row => row.kind === 'session' && row.entityId.trim().length > 0,
            );
            const sessionAccessResolutions = !compatibility.supportsSessionAccessWitnessProtocol
                ? undefined
                : hasSessionAccessRows
                    ? await inReadSnapshot(tx => readAccountChangeRowsSessionAccess(tx, userId, visibleRows, input.readAuthentication))
                    : [];
            const nextCursor = readThroughSnapshot && !full
                ? account.seq
                : rows.length > 0 ? rows[rows.length - 1]!.cursor : after;
            return projectAccountChangesPage({
                visibleRows,
                after,
                nextCursor,
                ...(supportsFull ? { full } : {}),
                pendingRunIdsBySessionId,
                sessionAccessResolutions,
                sourceChanges: await readSourceChanges(visibleRows),
            });
        }
    }

    const readSingle = <T>(operation: (tx: Tx) => Promise<T>): Promise<T> =>
        inReadSnapshot(operation, { singleStatementRead: true });

    const account = await readSingle(tx => tx.account.findUnique({
        where: { id: userId },
        select: { seq: true, changesFloor: true },
    }));
    if (!account) return { status: 'account-not-found' } as const;
    if (after > account.seq) {
        return { status: 'cursor-gone', currentCursor: account.seq, changesFloor: account.changesFloor, reason: 'cursor-in-future' } as const;
    }
    if (after < account.changesFloor) {
        return { status: 'cursor-gone', currentCursor: account.seq, changesFloor: account.changesFloor, reason: 'cursor-behind-floor' } as const;
    }
    // Linearizable caught-up fast path: at this committed Account snapshot,
    // every AccountChange row has cursor <= account.seq == after and
    // changesFloor <= after, so zero rows with cursor > after exist.
    if (after === account.seq) {
        return projectAccountChangesPage({
            visibleRows: [],
            after,
            nextCursor: after,
            ...(supportsFull ? { full: false } : {}),
            pendingRunIdsBySessionId: EMPTY_PENDING_RUN_IDS,
            sessionAccessResolutions: supportsFull ? [] : undefined,
        });
    }

    const readRows = await readSingle(tx => tx.accountChange.findMany({
        where: {
            accountId: userId,
            cursor: { gt: after, ...(readThroughSnapshot ? { lte: account.seq } : {}) },
            ...(sessionId === undefined ? {} : { entityId: sessionId }),
            ...kindFilter,
        },
        orderBy: [{ cursor: 'asc' }, { kind: 'asc' }, { entityId: 'asc' }],
        take: supportsFull ? limit + 1 : limit,
        select: { cursor: true, kind: true, entityId: true, changedAt: true, hint: true },
    }));
    const { rows, full } = cutAccountChangesPage(readRows, limit, { supportsFull });
    // Retention advances the floor and removes rows atomically. Keep
    // this second, fresh read after rows so a concurrent floor advance is never missed.
    const currentAccount = await readSingle(tx => tx.account.findUnique({
        where: { id: userId },
        select: { seq: true, changesFloor: true },
    }));
    if (currentAccount && after < currentAccount.changesFloor) {
        return { status: 'cursor-gone', currentCursor: currentAccount.seq, changesFloor: currentAccount.changesFloor, reason: 'cursor-behind-floor-after-rows' } as const;
    }
    const visibleRows = supportsFull ? rows.filter(row => isAccountChangeRowVisibleToCompatibility(row, compatibility)) : rows;
    const hasPendingRunEligibleSessionRows = visibleRows.some(
        row => row.kind === 'session' && canProjectPendingExecutionRunTargets(row.hint),
    );
    const hasSessionAccessRows = visibleRows.some(
        row => row.kind === 'session' && row.entityId.trim().length > 0,
    );
    const pendingRunIdsBySessionId = hasPendingRunEligibleSessionRows
        ? await readSingle(tx => readAccountChangeRowsPendingRunIds(tx, userId, visibleRows))
        : EMPTY_PENDING_RUN_IDS;
    const sessionAccessResolutions = !compatibility.supportsSessionAccessWitnessProtocol
        ? undefined
        : hasSessionAccessRows
            ? await inReadSnapshot(tx => readAccountChangeRowsSessionAccess(tx, userId, visibleRows, input.readAuthentication))
            : [];

    // V4 can continue after a short projected page using `full`. Legacy reads
    // and selected reads cover a captured Account snapshot. Once their read
    // exhausts matching rows, it can acknowledge through that snapshot, even
    // with a hidden tail. A full page acknowledges only its last returned row.
    const nextCursor = readThroughSnapshot && !full
        ? account.seq
        : rows.length > 0 ? rows[rows.length - 1]!.cursor : after;
    return projectAccountChangesPage({ visibleRows, after, nextCursor, ...(supportsFull ? { full } : {}),
        pendingRunIdsBySessionId, sessionAccessResolutions, sourceChanges: await readSourceChanges(visibleRows) });
}
