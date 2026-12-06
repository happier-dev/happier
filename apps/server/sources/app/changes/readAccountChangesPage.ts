import { inReadSnapshot, inTx, type Tx } from "@/storage/inTx";
import { getDbProviderFromEnv } from "@/config/databaseProvider";
import type { AccountStoredContentCompatibilityEvaluation } from "@/app/clientCompatibility/accountStoredContentCompatibility";
import { resolveSessionHostReferencesForAuthenticationInTx } from "@/app/session/pluginCollectionHostReferenceAdapter";
import type { SessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication";
import { listQueuedExecutionRunPendingTargetsForSessions } from "@/app/session/pending/pendingMessageService";
import { ChangeKindSchema, readAuthoritativeSessionDeletionChangeV1, type ChangesResponse } from '@happier-dev/protocol/changes';
import { isPairedProviderAccountUsageChangeV1 } from '@happier-dev/protocol/changes/providerAccountUsage';
import { projectAccountKvChangeHint } from './accountKvChangeHint';
import { PluginDomainDataCollectionChangeHintSchema } from '@happier-dev/protocol/changes/pluginDomain';

function isPendingStateChangeHint(value: unknown): value is Record<string, unknown> {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const hint = value as Record<string, unknown>;
    return typeof hint.pendingCount === "number"
        && Number.isSafeInteger(hint.pendingCount)
        && hint.pendingCount >= 0
        && typeof hint.pendingVersion === "number"
        && Number.isSafeInteger(hint.pendingVersion)
        && hint.pendingVersion >= 0;
}

function canProjectPendingExecutionRunTargets(value: unknown): boolean {
    if (value === null || value === undefined) return true;
    if (typeof value !== "object" || Array.isArray(value)) return false;
    const hint = value as Record<string, unknown>;
    return !(hint.v === 1 && hint.lifecycle === "deleted");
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
}>): Exclude<AccountChangesPageRead, Readonly<{ status: 'account-not-found' | 'cursor-gone' }>> {
    const { visibleRows, nextCursor, sessionAccessResolutions } = input;
    if (sessionAccessResolutions?.some(({ resolution }) => resolution.status === 'authentication_unavailable')) {
        return { status: 'authentication-unavailable' };
    }
    const unavailableSessionIds = new Set(sessionAccessResolutions?.flatMap(({ sessionId: id, resolution }) =>
        resolution.status === 'available' ? [] : [id]) ?? []);
    const sessionAccessWitness = sessionAccessResolutions !== undefined
        ? {
            v: 1 as const,
            throughCursor: nextCursor,
            entries: sessionAccessResolutions.map(({ sessionId: id, cursor, resolution }) => ({
                sessionId: id,
                cursor,
                status: resolution.status === 'available' ? 'available' as const : 'unavailable' as const,
            })),
        }
        : undefined;
    return { status: 'ok', page: {
        changes: visibleRows.map((row) => {
            const base = { cursor: row.cursor, kind: row.kind, entityId: row.entityId, changedAt: row.changedAt.getTime() };
            if (row.kind === 'session' && unavailableSessionIds.has(row.entityId.trim())) {
                // The access-loss event itself: only an authoritative deletion fact survives.
                const deletion = readAuthoritativeSessionDeletionChangeV1({ ...base, hint: row.hint ?? null });
                return { ...base, hint: deletion ? row.hint : null };
            }
            if (row.kind === 'pluginDomain') return { ...base, hint: projectCollectionChangeHint(row.hint, input.after) ?? null };
            if (row.kind === 'kv') return { ...base, hint: projectAccountKvChangeHint(row.hint, input.after) ?? null };
            return { ...base,
                hint: row.kind === 'session' && canProjectPendingExecutionRunTargets(row.hint)
                    ? {
                        ...(isPendingStateChangeHint(row.hint) || (row.hint && typeof row.hint === 'object' && !Array.isArray(row.hint))
                            ? row.hint
                            : {}),
                        pendingExecutionRunIds: input.pendingRunIdsBySessionId.get(row.entityId) ?? [],
                    }
                    : row.hint ?? null,
            };
        }),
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
export async function readAccountChangesPage(input: Readonly<{
    accountId: string;
    after: number;
    limit: number;
    /** Selected kinds (a selected read certifies every cursor through the Account snapshot). */
    kinds?: readonly string[];
    sessionId?: string;
    compatibility: AccountStoredContentCompatibilityEvaluation;
    readAuthentication: () => SessionAccessAuthentication;
}>): Promise<AccountChangesPageRead> {
    const { accountId: userId, after, limit, sessionId, compatibility } = input;
    const selectedKinds = input.kinds;
    // The same V4 declaration admits the additive change-feed response fields.
    // Released readers reject those fields and drain by the requested row count.
    const supportsFull = compatibility.supportsSessionAccessWitnessProtocol;
    const readThroughSnapshot = selectedKinds !== undefined || !supportsFull;
    // Fill a legacy page with visible rows so its length still signals exhaustion.
    const hiddenKinds = supportsFull ? [] : ChangeKindSchema.options.filter(kind => !isAccountChangeRowVisibleToCompatibility({ kind }, compatibility));
    const kindFilter = selectedKinds === undefined && hiddenKinds.length === 0 ? {} : { kind: {
        ...(selectedKinds === undefined ? {} : { in: [...selectedKinds] }),
        ...(hiddenKinds.length === 0 ? {} : { notIn: hiddenKinds }),
    } };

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
        pendingRunIdsBySessionId, sessionAccessResolutions });
}
