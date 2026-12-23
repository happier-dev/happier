import { getTransactionContext, readPostgresTransactionSqlState, TransactionReplayRequiredError, type Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { formatPostgresTransactionApplicationName } from "@/storage/postgresApplicationName";
import { getDbProviderFromEnv } from "@/storage/prisma";
import { resolveDbSqlDialect } from "@/config/databaseProvider";
import type { DbProvider } from "@/storage/db";

export type AccountAdmissionIntent = "content" | "serializing" | "exclusive";

const admissionStrength = { content: 0, serializing: 1, exclusive: 2 } as const;

const admissionSymbol = Symbol("account-admission");
const attributionSymbol = Symbol("account-admission-attribution");
type AccountAdmission = { readonly strength: number; held: boolean };
type AdmissionContext = {
    [admissionSymbol]?: ReadonlyMap<string, AccountAdmission>;
    [attributionSymbol]?: boolean;
};

function assertManagedAdmissionAudience(
    tx: Tx, ids: readonly string[], strength: number, serializingAccountIds?: ReadonlySet<string>,
) {
    const strengthFor = (id: string) => serializingAccountIds?.has(id) ? admissionStrength.serializing : strength;
    const context = getTransactionContext(tx, { optional: true });
    // Unmanaged callers retain the primitive SQL contract. Read snapshots do
    // not participate in a managed write transaction's publication ordering.
    if (!context || context.readOnly) return;
    const owner = context as typeof context & AdmissionContext;
    const admitted = owner[admissionSymbol];
    if (!admitted) {
        return owner[admissionSymbol] = new Map(ids.map(id => [id, { strength: strengthFor(id), held: false }]));
    }
    if (ids.some(id => !admitted.has(id) || strengthFor(id) > admitted.get(id)!.strength)) {
        // The first batch must contain all prospective publication recipients.
        // Never acquire a newly discovered or stronger lock after domain work.
        throw new TransactionReplayRequiredError("transaction-account-audience-changed");
    }
    return admitted;
}

/** Verify queued recipients against the same entry cohort, without acquiring locks. */
export function assertAccountSessionOwnerMetadataAdmissionAudienceInTx(tx: Tx, accountIds: readonly string[]): void {
    // SQLite's single writer cannot form a row-lock audience cycle. Its Session
    // writers deliberately avoid the row-provider audience census.
    if (getDbProviderFromEnv(process.env, "postgres") === "sqlite") return;
    const context = getTransactionContext(tx, { optional: true });
    if (!context || context.readOnly) return;
    const admitted = (context as typeof context & AdmissionContext)[admissionSymbol];
    // Pure allocator consumers have no domain admission cohort to extend.
    if (admitted && accountIds.some(id => !admitted.has(id))) {
        throw new TransactionReplayRequiredError("transaction-account-audience-changed");
    }
}

/** Lock the complete terminal audience, reusing native locks held by entry admission. */
export async function acquireAccountSessionOwnerMetadataPublicationFencesInTx(tx: Tx, accountIds: readonly string[]): Promise<void> {
    const ids = [...new Set(accountIds)].sort();
    assertAccountSessionOwnerMetadataAdmissionAudienceInTx(tx, ids);
    if (ids.length === 0) return;
    const dialect = resolveDbSqlDialect(getDbProviderFromEnv(process.env, 'postgres'));
    if (dialect === 'postgres') {
        const context = getTransactionContext(tx, { optional: true });
        const admitted = (context as (typeof context & AdmissionContext))?.[admissionSymbol];
        // NO KEY UPDATE and UPDATE already exclude concurrent publication.
        // KEY SHARE deliberately permits it during domain work, so content
        // admission must still acquire the sorted terminal publication locks.
        if (admitted && ids.every(id => {
            const admission = admitted.get(id);
            return admission?.held && admission.strength >= admissionStrength.serializing;
        })) return;
        await tx.$queryRawUnsafe(
            'SELECT "id" FROM "Account" WHERE "id" = ANY($1::text[]) ORDER BY "id" FOR NO KEY UPDATE', ids,
        );
    } else if (dialect === 'mysql') {
        await tx.$queryRawUnsafe(
            `SELECT \`id\` FROM \`Account\` WHERE \`id\` IN (${ids.map(() => '?').join(', ')}) ORDER BY \`id\` FOR UPDATE`,
            ...ids,
        );
    }
}

export class AccountSessionOwnerMetadataFenceAccountNotFoundError extends Error {
    constructor(accountId: string) {
        super(
            `Account Session owner-metadata fence requires exactly one Account row for ${accountId}`,
        );
        this.name = "AccountSessionOwnerMetadataFenceAccountNotFoundError";
    }
}

function assertExactlyOneAccountRow(
    rowCount: number,
    accountId: string,
): void {
    if (rowCount === 0) {
        throw new AccountSessionOwnerMetadataFenceAccountNotFoundError(accountId);
    }
    if (rowCount !== 1) {
        throw new Error(
            `Account Session owner-metadata fence requires exactly one Account row for ${accountId}`,
        );
    }
}

/**
 * Admits ordinary content before resource locking, serializes aggregate writers
 * compatibly with content admission, or excludes content for Account authority
 * changes. PostgreSQL publication later takes NO KEY UPDATE; callers must choose
 * their strongest intent at entry rather than upgrading after domain work.
 *
 * PostgreSQL-compatible providers and MySQL lock the Account row directly. SQLite reserves
 * the database writer with a bound no-op column update so Prisma's `@updatedAt` behavior is
 * not invoked.
 */
export async function acquireAccountSessionOwnerMetadataFenceInTx(
    tx: Tx,
    accountId: string,
    intent: AccountAdmissionIntent,
    provider: DbProvider = getDbProviderFromEnv(process.env, "postgres"),
): Promise<void> {
    const ids = await acquireAccountSessionOwnerMetadataFencesInTx(tx, [accountId], intent, provider);
    assertExactlyOneAccountRow(ids.length, accountId);
}

function peekPostgresTransactionAttributionNameInTx(tx: Tx): string | null {
    const context = getTransactionContext(tx, { optional: true });
    const owner = context as (typeof context & AdmissionContext);
    if (!owner || owner.readOnly || owner[attributionSymbol]) return null;
    return formatPostgresTransactionApplicationName(owner.transactionClass, owner.requestId);
}

/**
 * Peeks the PostgreSQL transaction attribution name for a single-statement
 * entry fence CTE without marking it applied yet (so a mocked `$queryRawUnsafe`
 * fallback never suppresses attribution on the real path).
 */
export function readPendingPostgresTransactionAttributionNameInTx(tx: Tx): string | null {
    return peekPostgresTransactionAttributionNameInTx(tx);
}

/** Marks the transaction's local `application_name` attribution as applied after SQL execution. */
export function markPostgresTransactionAttributionAppliedInTx(tx: Tx): void {
    const context = getTransactionContext(tx, { optional: true });
    const owner = context as (typeof context & AdmissionContext);
    if (!owner || owner.readOnly) return;
    owner[attributionSymbol] = true;
}

function takePostgresTransactionAttributionNameInTx(tx: Tx): string | null {
    const applicationName = peekPostgresTransactionAttributionNameInTx(tx);
    if (applicationName === null) return null;
    markPostgresTransactionAttributionAppliedInTx(tx);
    return applicationName;
}

/** True when this managed transaction already established an Account admission cohort. */
export function hasManagedAccountAdmissionInTx(tx: Tx): boolean {
    const context = getTransactionContext(tx, { optional: true });
    if (!context || context.readOnly) return false;
    return (context as typeof context & AdmissionContext)[admissionSymbol] !== undefined;
}

/** Records Account locks acquired by an entry-level PostgreSQL combined audience+fence CTE. */
export function recordPostgresAccountAdmissionHeldInTx(
    tx: Tx,
    input: Readonly<{
        accountIds: readonly string[];
        presentAccountIds: readonly string[];
        intent: AccountAdmissionIntent;
    }>,
): void {
    const accountIds = [...new Set(input.accountIds)].sort();
    const present = input.presentAccountIds;
    if (new Set(present).size !== present.length) {
        throw new Error(`Account Session owner-metadata fence requires exactly one Account row for ${accountIds.join(", ")}`);
    }
    const admitted = assertManagedAdmissionAudience(tx, accountIds, admissionStrength[input.intent]);
    if (!admitted) return;
    for (const id of present) {
        const admission = admitted.get(id);
        if (admission) admission.held = true;
    }
}

function ensurePostgresTransactionAttributionInTx(tx: Tx): Promise<unknown> | null {
    const applicationName = takePostgresTransactionAttributionNameInTx(tx);
    if (applicationName === null) return null;
    // A utility SET leaves the first Serializable snapshot to the
    // Account lock. SELECT set_config (including inside DO) does not.
    // The formatter restricts every component to ASCII identity characters.
    return tx.$executeRawUnsafe(`SET LOCAL application_name = '${applicationName}'`);
}

export function postgresAccountLockMode(intent: AccountAdmissionIntent): "KEY SHARE" | "NO KEY UPDATE" | "UPDATE" {
    return intent === "content" ? "KEY SHARE" : intent === "serializing" ? "NO KEY UPDATE" : "UPDATE";
}

/**
 * Atomically lock sorted Accounts (with the caller's admission intent) and then
 * sorted Sessions (`FOR NO KEY UPDATE`) in one PostgreSQL round-trip.
 *
 * Deadlock-freedom invariant: `locked_accounts` is `MATERIALIZED`, appears as the
 * first `UNION ALL` branch, and also gates `locked_sessions` via an `InitPlan`
 * `COUNT(*)` barrier, guaranteeing PostgreSQL acquires EVERY `Account` row lock
 * in sorted `"id"` order BEFORE touching any `"Session"` row.
 */
export async function acquireAccountAndSessionFencesInTx(
    tx: Tx,
    input: Readonly<{
        accountIds: readonly string[];
        sessionIds: readonly string[];
        intent: AccountAdmissionIntent;
    }>,
    provider: DbProvider = getDbProviderFromEnv(process.env, "postgres"),
): Promise<readonly string[]> {
    const accountIds = [...new Set(input.accountIds)].sort();
    const sessionIds = [...new Set(input.sessionIds)].sort();
    const dialect = resolveDbSqlDialect(provider);
    if (dialect !== "postgres" || accountIds.length === 0 || sessionIds.length === 0) {
        const present = accountIds.length > 0
            ? await acquireAccountSessionOwnerMetadataFencesInTx(tx, accountIds, input.intent, provider)
            : [];
        if (sessionIds.length > 0) {
            if (dialect === "postgres") {
                await tx.$queryRawUnsafe(
                    'SELECT "id" FROM "Session" WHERE "id" = ANY($1::text[]) ORDER BY "id" FOR NO KEY UPDATE',
                    sessionIds,
                );
            } else if (dialect === "mysql") {
                await tx.$queryRawUnsafe(
                    `SELECT \`id\` FROM \`Session\` WHERE \`id\` IN (${sessionIds.map(() => "?").join(", ")}) ORDER BY \`id\` FOR UPDATE`,
                    ...sessionIds,
                );
            }
        }
        return present;
    }

    const admitted = assertManagedAdmissionAudience(tx, accountIds, admissionStrength[input.intent]);
    if (admitted && accountIds.every(id => admitted.get(id)?.held)) {
        await tx.$queryRawUnsafe(
            'SELECT "id" FROM "Session" WHERE "id" = ANY($1::text[]) ORDER BY "id" FOR NO KEY UPDATE',
            sessionIds,
        );
        return accountIds;
    }

    const applicationName = takePostgresTransactionAttributionNameInTx(tx);
    const mode = postgresAccountLockMode(input.intent);
    const rows = applicationName !== null
        ? await tx.$queryRawUnsafe<Array<{ id: string; kind: "account" | "session" }>>(
            `WITH tx_attr AS MATERIALIZED (SELECT set_config('application_name', $3, true) AS app_name), `
            + `locked_accounts AS MATERIALIZED (SELECT "id" FROM "Account" WHERE "id" = ANY($1::text[]) AND (SELECT app_name FROM tx_attr) IS NOT NULL ORDER BY "id" FOR ${mode}), `
            + `locked_sessions AS MATERIALIZED (SELECT "id" FROM "Session" WHERE "id" = ANY($2::text[]) AND (SELECT COUNT(*) FROM locked_accounts) >= 0 ORDER BY "id" FOR NO KEY UPDATE) `
            + `SELECT "id", 'account'::text AS kind FROM locked_accounts UNION ALL SELECT "id", 'session'::text AS kind FROM locked_sessions`,
            accountIds,
            sessionIds,
            applicationName,
        )
        : await tx.$queryRawUnsafe<Array<{ id: string; kind: "account" | "session" }>>(
            `WITH locked_accounts AS MATERIALIZED (SELECT "id" FROM "Account" WHERE "id" = ANY($1::text[]) ORDER BY "id" FOR ${mode}), `
            + `locked_sessions AS MATERIALIZED (SELECT "id" FROM "Session" WHERE "id" = ANY($2::text[]) AND (SELECT COUNT(*) FROM locked_accounts) >= 0 ORDER BY "id" FOR NO KEY UPDATE) `
            + `SELECT "id", 'account'::text AS kind FROM locked_accounts UNION ALL SELECT "id", 'session'::text AS kind FROM locked_sessions`,
            accountIds,
            sessionIds,
        );
    const present = rows.filter(row => row.kind === "account").map(row => row.id);
    if (new Set(present).size !== present.length) {
        throw new Error(`Account Session owner-metadata fence requires exactly one Account row for ${accountIds.join(", ")}`);
    }
    for (const id of present) {
        const admission = admitted?.get(id);
        if (admission) admission.held = true;
    }
    return present;
}

/** Admit a complete sorted audience; absent recipients are not publication targets. */
export async function acquireAccountSessionOwnerMetadataFencesInTx(
    tx: Tx,
    accountIds: readonly string[],
    intent: AccountAdmissionIntent,
    provider: DbProvider = getDbProviderFromEnv(process.env, "postgres"),
    serializingAccountIds?: ReadonlySet<string>,
    /** PostgreSQL: roll back and replay through inTx instead of waiting with a pooled connection. */
    replayWhenBusy = false,
): Promise<readonly string[]> {
    const ids = [...new Set(accountIds)].sort();
    if (ids.length === 0) return [];
    const dialect = resolveDbSqlDialect(provider);
    const serializing = dialect === "postgres" && intent === "exclusive" && serializingAccountIds?.size
        ? serializingAccountIds : undefined;
    const admitted = dialect !== "sqlite"
        ? assertManagedAdmissionAudience(tx, ids, admissionStrength[dialect === "mysql" ? "exclusive" : intent], serializing)
        : undefined;
    // Native row locks survive until the containing attempt ends. Nested
    // owners need no second SQL/budget refresh for an already-held cohort.
    // Missing rows and failed acquisitions must never count as held locks;
    // unmanaged/read-snapshot callers retain their primitive SQL behavior.
    if (admitted && ids.every(id => admitted.get(id)?.held)) return ids;

    if (dialect === "sqlite") {
        if (ids.length === 1) {
            const id = ids[0]!;
            const affectedRows = await tx.$executeRawUnsafe(
                'UPDATE "Account" SET "settingsVersion" = "settingsVersion" WHERE "id" = ?',
                id,
            );
            if (affectedRows === 0) return [];
            assertExactlyOneAccountRow(affectedRows, id);
            return [id];
        }
        const present: string[] = [];
        for (const chunk of portableQueryChunks({ values: ids, bindingsPerValue: 1 })) {
            const rows = await tx.$queryRawUnsafe<Array<{ id: string }>>(
                `UPDATE "Account" SET "settingsVersion" = "settingsVersion" WHERE "id" IN (${chunk.map(() => "?").join(", ")}) RETURNING "id"`,
                ...chunk,
            );
            for (const row of rows) present.push(row.id);
        }
        if (new Set(present).size !== present.length) {
            throw new Error(`Account Session owner-metadata fence requires exactly one Account row for ${ids.join(", ")}`);
        }
        return present.sort();
    }

    const mode = postgresAccountLockMode(intent);
    // MySQL has no compatible key-share/non-key-update pair. Its approved
    // admission contract retains the early exclusive fence for every intent.
    const query = dialect === "mysql"
        ? ids.length === 1
            ? "SELECT `id` FROM `Account` WHERE `id` = ? FOR UPDATE"
            : `SELECT \`id\` FROM \`Account\` WHERE \`id\` IN (${ids.map(() => "?").join(", ")}) ORDER BY \`id\` FOR UPDATE`
        : ids.length === 1
            ? `SELECT "id" FROM "Account" WHERE "id" = $1 FOR ${mode}`
            : `SELECT "id" FROM "Account" WHERE "id" = ANY($1::text[]) ORDER BY "id" FOR ${mode}`;
    if (dialect === "postgres") {
        const attribution = ensurePostgresTransactionAttributionInTx(tx);
        if (attribution) await attribution;
    }
    // Visit the one sorted cohort once. A recipient can require cursor writes
    // without requiring exclusion of its independent Session content writers.
    const lockAccounts = async (sql: string) => {
        try {
            return await tx.$queryRawUnsafe<Array<{ id: string }>>(
                sql, ...(dialect === "mysql" || ids.length === 1 ? ids : [ids]),
            );
        } catch (error) {
            if (replayWhenBusy && readPostgresTransactionSqlState(error) === "55P03") {
                throw new TransactionReplayRequiredError("transaction-account-busy");
            }
            throw error;
        }
    };
    const rows = serializing
        ? await tx.$queryRawUnsafe<Array<{ id: string }>>(
            `WITH candidates AS MATERIALIZED (
                SELECT "id" FROM "Account" WHERE "id" = ANY($1::text[]) ORDER BY "id"
            )
            SELECT COALESCE(authority."id", publication."id") AS "id"
            FROM candidates
            LEFT JOIN LATERAL (
                SELECT "id" FROM "Account" WHERE "id" = candidates."id"
                    AND NOT (candidates."id" = ANY($2::text[])) FOR UPDATE
            ) authority ON true
            LEFT JOIN LATERAL (
                SELECT "id" FROM "Account" WHERE "id" = candidates."id"
                    AND candidates."id" = ANY($2::text[]) FOR NO KEY UPDATE
            ) publication ON true
            WHERE authority."id" IS NOT NULL OR publication."id" IS NOT NULL`,
            ids, [...serializing],
        )
        : await lockAccounts(dialect === "postgres" && replayWhenBusy ? `${query} NOWAIT` : query);
    const present = rows.map(row => row.id);
    if (new Set(present).size !== present.length) {
        throw new Error(`Account Session owner-metadata fence requires exactly one Account row for ${ids.join(", ")}`);
    }
    for (const id of present) {
        const admission = admitted?.get(id);
        if (admission) admission.held = true;
    }
    return present;
}
