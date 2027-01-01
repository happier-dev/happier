import {
    deriveAccountEncryptionCurrentnessFromRow,
    type AccountEncryptionInconsistencyReason,
} from "@/app/encryption/accountContentKeyAdmission";
import { acquireAccountEncryptionTransitionFenceInTx, type ReadyAccountEncryptionTransitionFence } from "@/app/encryption/accountEncryptionTransition";
import { readAccountScopedTargetWritesRejectionInTx, readAccountScopedWritesRejectionInTx, type AccountScopedWrite } from "@/app/encryption/accountScopedWritePolicy";
import { transactionResult, type TransactionResult, type Tx } from "@/storage/inTx";
import { getActivePrismaRuntime } from "@/storage/prisma";
import type { AccountChangePublication } from "@/app/changes/markAccountChanged";
import { pluginJsonValuesEqual } from '@happier-dev/protocol/plugins/contributions/jsonSchemaValues';
import { getDbProviderFromEnv } from '@/config/databaseProvider';
import { portableQueryChunks, portableQueryMaxChunkSize } from '@/storage/portableQueryChunks';

import {
    decodeAccountScopedKvJson,
    encodeAccountScopedKvJson,
} from "./accountScopedKv";
import {
    applyUserKvMutationsInTx,
    readUserKvMutationConflict,
    type UserKvMutation,
    type UserKvMutationApplication,
} from "./kvMutate";

/**
 * Every reserved Account-scoped KV row answers the same Account questions
 * before its own domain rules apply: does the Account exist, is its encryption
 * state currently consistent, does the stored envelope match the Account mode,
 * and does the caller hold the revision it claims. This module owns exactly
 * those, so a reserved domain contributes its envelope grammar, mode rule,
 * initial revision policy, and AccountChange hint.
 */
export type ReservedAccountScopedKvRowFailure =
    | Readonly<{ status: "account-not-found" }>
    | Readonly<{
        status: "account-inconsistent";
        reason: AccountEncryptionInconsistencyReason;
    }>
    | Readonly<{ status: "account-mode-mismatch" }>
    | Readonly<{ status: "invalid-stored-content" }>;

export type ReservedAccountScopedKvRowReadResult<TEnvelope> =
    | Readonly<{ status: "present"; revision: number; envelope: TEnvelope }>
    | Readonly<{ status: "absent" }>
    | Readonly<{ status: "deleted"; revision: number }>
    | ReservedAccountScopedKvRowFailure;

export type ReservedAccountScopedKvRowMutationResult =
    | Readonly<{ status: "updated"; revision: number; cursor: number }>
    | Readonly<{ status: "conflict"; revision: number }>
    | ReservedAccountScopedKvRowFailure;

export type ReservedAccountScopedKvRowsMutationResult =
    | Readonly<{ status: "updated"; rows: readonly Readonly<{ physicalKey: string; revision: number; cursor: number }>[] }>
    | Readonly<{ status: "conflict"; physicalKey: string; revision: number }>
    | ReservedAccountScopedKvRowFailure;

/** Public row owners project a late CAS refusal only after their outer inTx rolls back. */
export async function readReservedAccountScopedKvRowMutationConflict(error: unknown): Promise<
    Extract<ReservedAccountScopedKvRowMutationResult, { status: "conflict" }> | null
> {
    const conflict = await readUserKvMutationConflict(error);
    return conflict ? { status: "conflict", revision: conflict.version } : null;
}

type RowMutationSuccess = Extract<ReservedAccountScopedKvRowMutationResult, { status: "updated" }>;
export type ReservedAccountScopedKvRowMutationInTxResult =
    | Exclude<ReservedAccountScopedKvRowMutationResult, { status: "updated" }>
    | (Omit<RowMutationSuccess, "cursor"> & TransactionResult<RowMutationSuccess>);

type RowsMutationSuccess = Extract<ReservedAccountScopedKvRowsMutationResult, { status: "updated" }>;
export type ReservedAccountScopedKvRowsMutationInTxResult =
    | Exclude<ReservedAccountScopedKvRowsMutationResult, { status: "updated" }>
    | (Readonly<{ status: "updated"; rows: readonly Readonly<{ physicalKey: string; revision: number }>[] }>
        & TransactionResult<RowsMutationSuccess>);

/**
 * A reserved domain's own semantics. Both parsers return `null` for a value
 * the domain does not recognize; `assertEnvelopeForMode` throws for a value
 * whose representation does not belong to the Account's current mode.
 *
 * Stored and candidate grammars are separate because a domain may keep reading
 * an envelope it would no longer accept as a new write — an oversized
 * predecessor record stays recoverable while current writers hold the narrower
 * bound. Their outputs are independently typed: native optional members may be
 * undefined before JSON encoding, while stored JSON never contains undefined.
 */
export type ReservedAccountScopedKvRowDomain<TEnvelope, TCandidate = TEnvelope> = Readonly<{
    /** Names the domain in programming-error messages only. */
    label: string;
    /** Starting revision of a new row when the domain distinguishes it from its default snapshot. */
    initialRevision?: number;
    parseStoredEnvelope(value: unknown): TEnvelope | null;
    /** Restore retained facts from the owning KV row, never from another read or a new clock. */
    restoreStoredFacts?(envelope: TEnvelope, facts: Readonly<{ createdAt: Date }>): TEnvelope;
    /** Conversion needs a complete inventory even when the display reader permits partial content. */
    parseMigrationStoredEnvelope?(value: unknown): TEnvelope | null;
    parseCandidateEnvelope(value: unknown): TCandidate | null;
    assertEnvelopeForMode(envelope: TEnvelope | TCandidate, mode: "plain" | "e2ee"): void;
    readAccountScopedCiphertext?(envelope: TEnvelope | TCandidate): AccountScopedWrite | null;
}>;

/** Projects the opaque Account ciphertext from a reserved row's admitted JSON envelope. */
export function projectEncryptedReservedAccountScopedKvWrite(kind: Exclude<AccountScopedWrite['kind'], 'raw_kv'>) {
    return (envelope: Readonly<{ t: 'encrypted'; c: string }> | Readonly<{ t: 'plain' }>): AccountScopedWrite | null =>
        envelope.t === 'encrypted' ? { kind, ciphertext: envelope.c } : null;
}

type AccountScope =
    | Readonly<{ status: "ready"; mode: "plain" | "e2ee" }>
    | Readonly<{ status: "account-not-found" }>
    | Readonly<{
        status: "account-inconsistent";
        reason: AccountEncryptionInconsistencyReason;
    }>;

type AccountEncryptionRow = Parameters<typeof deriveAccountEncryptionCurrentnessFromRow>[0];
type ReservedKvReadRow = Readonly<{ version: number; value: Uint8Array | null; createdAt: Date }>;
type ReservedKvListRevision = Readonly<{ id: string; key: string; version: number; updatedAt: Date }>;
type ReservedKvReadInput<TEnvelope, TCandidate> = Readonly<{
    accountId: string;
    physicalKey: string;
    domain: ReservedAccountScopedKvRowDomain<TEnvelope, TCandidate>;
}>;

class ReservedAccountScopedKvRowError extends Error {
    constructor(readonly status: "account-mode-mismatch" | "invalid-stored-content") {
        super(status);
        this.name = "ReservedAccountScopedKvRowError";
    }
}

function decodeStoredEnvelope<TEnvelope, TCandidate>(
    value: Uint8Array,
    domain: ReservedAccountScopedKvRowDomain<TEnvelope, TCandidate>,
): TEnvelope | null {
    let decoded: unknown;
    try {
        decoded = decodeAccountScopedKvJson(value);
    } catch {
        // Malformed UTF-8 or JSON is stored content this owner cannot read.
        // A throw from the domain grammar itself is a defect, not a verdict,
        // and stays outside this catch so it is not reported as bad content.
        return null;
    }
    return domain.parseStoredEnvelope(decoded);
}

function envelopeMatchesMode<TEnvelope, TCandidate>(
    envelope: TEnvelope | TCandidate,
    mode: "plain" | "e2ee",
    domain: ReservedAccountScopedKvRowDomain<TEnvelope, TCandidate>,
): boolean {
    try {
        domain.assertEnvelopeForMode(envelope, mode);
        return true;
    } catch {
        return false;
    }
}

function normalizeExpectedRevision(
    expectedRevision: number | "absent",
    label: string,
): number {
    if (expectedRevision === "absent") return -1;
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
        throw new Error(`${label} expectedRevision must be a non-negative integer or absent`);
    }
    return expectedRevision;
}

async function resolveAccountScopeInTx(
    tx: Tx,
    accountId: string,
): Promise<AccountScope> {
    const account = await tx.account.findUnique({
        where: { id: accountId },
        select: {
            encryptionMode: true,
            publicKey: true,
            contentPublicKey: true,
            contentPublicKeySig: true,
        },
    });
    return resolveAccountScope(account);
}

function resolveAccountScope(account: AccountEncryptionRow | null): AccountScope {
    if (!account) return { status: "account-not-found" };
    const currentness = deriveAccountEncryptionCurrentnessFromRow(account);
    return currentness.status === "ready"
        ? { status: "ready", mode: currentness.currentness.encryptionMode }
        : { status: "account-inconsistent", reason: currentness.reason };
}

export async function readReservedAccountScopedKvRowInTx<TEnvelope, TCandidate = TEnvelope>(
    tx: Tx,
    input: ReservedKvReadInput<TEnvelope, TCandidate>,
): Promise<ReservedAccountScopedKvRowReadResult<TEnvelope>> {
    const scope = await resolveAccountScopeInTx(tx, input.accountId);
    if (scope.status !== "ready") return scope;

    return readReservedAccountScopedKvRowWithModeInTx(tx, { ...input, mode: scope.mode });
}

/** Reads one reserved KV row when the caller already holds the Account's admitted encryption mode. */
export async function readReservedAccountScopedKvRowWithModeInTx<TEnvelope, TCandidate = TEnvelope>(
    tx: Tx,
    input: ReservedKvReadInput<TEnvelope, TCandidate> & Readonly<{ mode: "plain" | "e2ee" }>,
): Promise<ReservedAccountScopedKvRowReadResult<TEnvelope>> {
    const row = await tx.userKVStore.findUnique({
        where: {
            accountId_key: { accountId: input.accountId, key: input.physicalKey },
        },
        select: { version: true, value: true, createdAt: true },
    });
    return projectReservedKvRead({ status: "ready", mode: input.mode }, row, input.domain);
}

/** Batch-reads reserved KV rows in one query per chunk when the caller already holds the Account's admitted mode. */
export async function readReservedAccountScopedKvRowsWithModeInTx<TEnvelope, TCandidate = TEnvelope>(
    tx: Tx,
    input: Readonly<{
        accountId: string;
        mode: "plain" | "e2ee";
        items: readonly Readonly<{
            physicalKey: string;
            domain: ReservedAccountScopedKvRowDomain<TEnvelope, TCandidate>;
        }>[];
    }>,
): Promise<Map<string, ReservedAccountScopedKvRowReadResult<TEnvelope>>> {
    const results = new Map<string, ReservedAccountScopedKvRowReadResult<TEnvelope>>();
    if (input.items.length === 0) return results;
    const domainByKey = new Map<string, ReservedAccountScopedKvRowDomain<TEnvelope, TCandidate>>();
    for (const item of input.items) {
        if (!domainByKey.has(item.physicalKey)) domainByKey.set(item.physicalKey, item.domain);
    }
    const storedByKey = new Map<string, ReservedKvReadRow>();
    for (const keys of portableQueryChunks({ values: [...domainByKey.keys()], bindingsPerValue: 1, fixedBindings: 2 })) {
        const rows = await tx.userKVStore.findMany({
            where: { accountId: input.accountId, key: { in: [...keys] } },
            select: { key: true, version: true, value: true, createdAt: true },
        });
        for (const row of rows) storedByKey.set(row.key, row);
    }
    const scope = { status: "ready" as const, mode: input.mode };
    for (const [physicalKey, domain] of domainByKey) {
        results.set(physicalKey, projectReservedKvRead(scope, storedByKey.get(physicalKey) ?? null, domain));
    }
    return results;
}

/** Standalone singleton reads capture Account mode and the opaque row in one snapshot. */
export async function readReservedAccountScopedKvRowInSnapshot<TEnvelope, TCandidate = TEnvelope>(
    tx: Tx,
    input: ReservedKvReadInput<TEnvelope, TCandidate>,
): Promise<ReservedAccountScopedKvRowReadResult<TEnvelope>> {
    const prisma = getActivePrismaRuntime();
    const quote = getDbProviderFromEnv(process.env, "postgres") === "mysql" ? "`" : '"';
    const identifier = (name: string) => prisma.raw(`${quote}${name}${quote}`);
    const [row] = await tx.$queryRaw<Array<AccountEncryptionRow & (
        ReservedKvReadRow | Readonly<{ version: null; value: null; createdAt: null }>
    )>>(prisma.sql`
        SELECT a.${identifier("encryptionMode")}, a.${identifier("publicKey")},
            a.${identifier("contentPublicKey")}, a.${identifier("contentPublicKeySig")},
            kv.${identifier("version")}, kv.${identifier("value")}, kv.${identifier("createdAt")}
        FROM ${identifier("Account")} a
        LEFT JOIN ${identifier("UserKVStore")} kv
            ON kv.${identifier("accountId")} = a.${identifier("id")}
            AND kv.${identifier("key")} = ${input.physicalKey}
        WHERE a.${identifier("id")} = ${input.accountId}
    `);
    const scope = resolveAccountScope(row ?? null);
    if (scope.status !== "ready") return scope;
    return projectReservedKvRead(scope, row && row.version !== null ? row : null, input.domain);
}

async function readAccountAndExactReservedKvRows(tx: Tx, accountId: string, physicalKeys: readonly string[]) {
    const prisma = getActivePrismaRuntime();
    const quote = getDbProviderFromEnv(process.env, "postgres") === "mysql" ? "`" : '"';
    const identifier = (name: string) => prisma.raw(`${quote}${name}${quote}`);
    const joined = await tx.$queryRaw<Array<AccountEncryptionRow & Readonly<{
        kvKey: string | null;
        version: number | bigint | null;
        value: Uint8Array | null;
        createdAt: Date | number | string | bigint | null;
    }>>>(prisma.sql`
        SELECT a.${identifier("encryptionMode")}, a.${identifier("publicKey")},
            a.${identifier("contentPublicKey")}, a.${identifier("contentPublicKeySig")},
            kv.${identifier("key")} AS ${identifier("kvKey")},
            kv.${identifier("version")}, kv.${identifier("value")}, kv.${identifier("createdAt")}
        FROM ${identifier("Account")} a
        LEFT JOIN ${identifier("UserKVStore")} kv
            ON kv.${identifier("accountId")} = a.${identifier("id")}
            AND kv.${identifier("key")} IN (${prisma.join([...physicalKeys])})
        WHERE a.${identifier("id")} = ${accountId}
        ORDER BY kv.${identifier("key")} ASC
    `);
    const resolved = resolveAccountScope(joined[0] ?? null);
    if (resolved.status !== "ready") return resolved;
    const rows = joined.flatMap(row => {
        if (row.kvKey === null || row.version === null || row.createdAt === null) return [];
        const createdAt = row.createdAt instanceof Date
            ? row.createdAt
            : new Date(typeof row.createdAt === "bigint" ? Number(row.createdAt) : row.createdAt);
        return [{ key: row.kvKey, version: Number(row.version), value: row.value, createdAt }];
    });
    return { ...resolved, rows };
}

/** Capture selected reserved rows and their Account mode in the same statement. */
export async function captureExactReservedKvRowsInSnapshot(tx: Tx, accountId: string, physicalKeys: readonly string[]) {
    const captured = await readAccountAndExactReservedKvRows(tx, accountId, physicalKeys);
    const rows = new Map(captured.status === "ready" ? captured.rows.map(row => [row.key, row]) : []);
    return <TEnvelope, TCandidate = TEnvelope>(key: string, domain: ReservedAccountScopedKvRowDomain<TEnvelope, TCandidate>) =>
        captured.status === "ready" ? projectReservedKvRead(captured, rows.get(key) ?? null, domain) : captured;
}

function projectReservedKvRead<TEnvelope, TCandidate>(
    scope: Extract<AccountScope, { status: "ready" }>,
    row: ReservedKvReadRow | null,
    domain: ReservedAccountScopedKvRowDomain<TEnvelope, TCandidate>,
): ReservedAccountScopedKvRowReadResult<TEnvelope> {
    if (row === null) return { status: "absent" };
    if (row.value === null) return { status: "deleted", revision: row.version };

    const parsed = decodeStoredEnvelope(row.value, domain);
    if (parsed === null) return { status: "invalid-stored-content" };
    const envelope = domain.restoreStoredFacts?.(parsed, row) ?? parsed;
    if (!envelopeMatchesMode(envelope, scope.mode, domain)) {
        return { status: "account-mode-mismatch" };
    }
    return { status: "present", revision: row.version, envelope };
}

/**
 * Lists one reserved domain with the same Account and stored-envelope admission.
 * `complete` reports omitted corrupt content in this page; `nextCursor` reports
 * remaining physical rows. Without diagnostics, malformed content fails closed.
 */
export async function listReservedAccountScopedKvRowsInTx<TEnvelope, TCandidate = TEnvelope, TUnchanged = never>(
    tx: Tx,
    input: Readonly<{
        accountId: string;
        /** Caller already holds this Account's admitted mode in the same snapshot/tx. */
        mode?: "plain" | "e2ee";
        physicalPrefix: string;
        /** Singleton reserved keys must not admit ordinary keys sharing their prefix. */
        physicalKey?: string;
        /** A finite domain census admits only keys known to its current reader. */
        physicalKeys?: readonly string[];
        /** Narrow by canonical ASCII physical prefixes before opening unrelated envelopes. */
        physicalPrefixes?: readonly string[];
        excludedPhysicalKeySuffix?: string;
        domain: ReservedAccountScopedKvRowDomain<TEnvelope, TCandidate>;
        cursor?: string;
        limit?: number;
        diagnostics?: boolean;
        conditional?: Readonly<{
            current?: string;
            validator: (mode: 'plain' | 'e2ee', rows: readonly ReservedKvListRevision[]) => string;
            unchanged: (validator: string) => TUnchanged;
        }>;
    }>,
): Promise<Readonly<{
    status: "listed";
    mode: "plain" | "e2ee";
    rows: readonly Readonly<{ physicalKey: string; revision: number; envelope: TEnvelope | null }>[];
    nextCursor: string | null;
    complete: boolean;
    diagnostics: readonly Readonly<{ physicalKey: string; revision: number; reason: "invalid-stored-content" }>[];
    validator?: string;
}> | ReservedAccountScopedKvRowFailure | TUnchanged> {
    if (input.physicalKey !== undefined && !input.physicalKey.startsWith(input.physicalPrefix)) {
        throw new Error(`${input.domain.label} physical key must belong to the physical prefix`);
    }
    if (input.physicalKeys !== undefined && (input.physicalKey !== undefined
        || input.physicalKeys.some(key => !key.startsWith(input.physicalPrefix)))) {
        throw new Error(`${input.domain.label} physical keys must belong to the prefix without a singleton key`);
    }
    if (input.physicalPrefixes !== undefined && (input.physicalKey !== undefined || input.physicalKeys !== undefined
        || input.physicalPrefixes.some(prefix => !prefix.startsWith(input.physicalPrefix) || !/^[\x00-\x7f]+$/.test(prefix)))) {
        throw new Error(`${input.domain.label} physical prefixes must be ASCII within the domain without exact keys`);
    }
    if (input.cursor !== undefined && !input.cursor.startsWith(input.physicalPrefix)) {
        throw new Error(`${input.domain.label} cursor must belong to the physical prefix`);
    }
    if (input.limit !== undefined && (!Number.isSafeInteger(input.limit) || input.limit <= 0)) {
        throw new Error(`${input.domain.label} limit must be a positive integer`);
    }
    let scope: Extract<AccountScope, { status: "ready" }>;
    let storedRows: readonly Readonly<{ key: string; version: number; value: Uint8Array | null; createdAt: Date }>[];
    let validator: string | undefined;
    let hasMore = false;
    const uniquePhysicalKeys = input.physicalKeys === undefined ? undefined : [...new Set(input.physicalKeys)];
    const singleStatementKeys = uniquePhysicalKeys !== undefined
        && input.mode === undefined
        && uniquePhysicalKeys.length > 0
        && uniquePhysicalKeys.length <= portableQueryMaxChunkSize({ bindingsPerValue: 1, fixedBindings: 1 })
        && input.conditional === undefined
        && input.limit === undefined
        && input.cursor === undefined
        && input.excludedPhysicalKeySuffix === undefined;
    if (singleStatementKeys) {
        const resolved = await readAccountAndExactReservedKvRows(tx, input.accountId, uniquePhysicalKeys);
        if (resolved.status !== "ready") return resolved;
        scope = resolved;
        storedRows = resolved.rows;
    } else if (uniquePhysicalKeys !== undefined) {
        if (input.mode !== undefined) {
            scope = { status: "ready", mode: input.mode };
        } else {
            const resolved = await resolveAccountScopeInTx(tx, input.accountId);
            if (resolved.status !== "ready") return resolved;
            scope = resolved;
        }
        const candidateKeys = uniquePhysicalKeys
            .filter((key) =>
                (input.cursor === undefined || key > input.cursor)
                && (input.excludedPhysicalKeySuffix === undefined || !key.endsWith(input.excludedPhysicalKeySuffix)),
            )
            .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
        const revisionSelect = { id: true, key: true, version: true, updatedAt: true } as const;
        const contentSelect = { key: true, version: true, value: true, createdAt: true } as const;
        const conditional = input.conditional;
        if (conditional?.current !== undefined) {
            const revisions: Array<{ id: string; key: string; version: number; updatedAt: Date }> = [];
            for (const keyChunk of portableQueryChunks({ values: candidateKeys, bindingsPerValue: 1, fixedBindings: 3 })) {
                const remainingTake = input.limit === undefined ? undefined : input.limit - revisions.length;
                if (remainingTake !== undefined && remainingTake <= 0) break;
                const chunkRows = await tx.userKVStore.findMany({
                    where: { accountId: input.accountId, key: { in: [...keyChunk] } },
                    orderBy: { key: "asc" as const },
                    ...(remainingTake !== undefined ? { take: remainingTake } : {}),
                    select: revisionSelect,
                });
                revisions.push(...chunkRows);
            }
            const currentValidator = conditional.validator(scope.mode, revisions);
            if (currentValidator === conditional.current) return conditional.unchanged(currentValidator);
        }
        const collected: Array<{ key: string; version: number; value: Uint8Array | null; createdAt: Date; id?: string; updatedAt?: Date }> = [];
        const fetchLimit = input.limit === undefined ? undefined : input.limit + 1;
        for (const keyChunk of portableQueryChunks({ values: candidateKeys, bindingsPerValue: 1, fixedBindings: 3 })) {
            const remainingTake = fetchLimit === undefined ? undefined : fetchLimit - collected.length;
            if (remainingTake !== undefined && remainingTake <= 0) break;
            const chunkRows = conditional
                ? await tx.userKVStore.findMany({
                    where: { accountId: input.accountId, key: { in: [...keyChunk] } },
                    orderBy: { key: "asc" as const },
                    ...(remainingTake !== undefined ? { take: remainingTake } : {}),
                    select: { ...contentSelect, ...revisionSelect },
                })
                : await tx.userKVStore.findMany({
                    where: { accountId: input.accountId, key: { in: [...keyChunk] } },
                    orderBy: { key: "asc" as const },
                    ...(remainingTake !== undefined ? { take: remainingTake } : {}),
                    select: contentSelect,
                });
            collected.push(...chunkRows);
        }
        hasMore = input.limit !== undefined && collected.length > input.limit;
        const pageRows = hasMore ? collected.slice(0, input.limit) : collected;
        storedRows = pageRows;
        validator = conditional
            ? conditional.validator(scope.mode, pageRows as Array<{ id: string; key: string; version: number; updatedAt: Date }>)
            : undefined;
    } else {
        if (input.mode !== undefined) {
            scope = { status: "ready", mode: input.mode };
        } else {
            const resolved = await resolveAccountScopeInTx(tx, input.accountId);
            if (resolved.status !== "ready") return resolved;
            scope = resolved;
        }
        const keyScope = input.physicalKey !== undefined
            ? { equals: input.physicalKey }
            : { startsWith: input.physicalPrefix };
        const prefixes = input.physicalPrefixes === undefined ? {} : {
            OR: input.physicalPrefixes.map(prefix => ({ key: getDbProviderFromEnv(process.env, 'postgres') === 'sqlite'
                // SQLite LIKE has no default escape and ignores ASCII case. Its
                // binary key ordering gives an exact range for these ASCII prefixes.
                ? { gte: prefix, lt: prefix.slice(0, -1) + String.fromCharCode(prefix.charCodeAt(prefix.length - 1) + 1) }
                : { startsWith: prefix.replace(/[\\%_]/g, '\\$&') } })),
        };
        const baseQuery = {
            where: { accountId: input.accountId, ...prefixes, key: { ...keyScope,
                ...(input.excludedPhysicalKeySuffix === undefined ? {} : { not: { endsWith: input.excludedPhysicalKeySuffix } }),
                ...(input.cursor !== undefined ? { gt: input.cursor } : {}) } },
            orderBy: { key: "asc" as const },
        };
        const revisionSelect = { id: true, key: true, version: true, updatedAt: true } as const;
        if (input.conditional?.current !== undefined) {
            const revisions = await tx.userKVStore.findMany({
                ...baseQuery,
                ...(input.limit !== undefined ? { take: input.limit } : {}),
                select: revisionSelect,
            });
            const currentValidator = input.conditional.validator(scope.mode, revisions);
            if (currentValidator === input.conditional.current) return input.conditional.unchanged(currentValidator);
        }
        const contentSelect = { key: true, version: true, value: true, createdAt: true } as const;
        const conditional = input.conditional;
        const pageQuery = {
            ...baseQuery,
            ...(input.limit !== undefined ? { take: input.limit + 1 } : {}),
        };
        if (conditional) {
            const rawRows = await tx.userKVStore.findMany({ ...pageQuery, select: { ...contentSelect, ...revisionSelect } });
            hasMore = input.limit !== undefined && rawRows.length > input.limit;
            const pageRows = hasMore ? rawRows.slice(0, input.limit) : rawRows;
            storedRows = pageRows;
            validator = conditional.validator(scope.mode, pageRows);
        } else {
            const rawRows = await tx.userKVStore.findMany({ ...pageQuery, select: contentSelect });
            hasMore = input.limit !== undefined && rawRows.length > input.limit;
            storedRows = hasMore ? rawRows.slice(0, input.limit) : rawRows;
        }
    }
    const rows: Array<{ physicalKey: string; revision: number; envelope: TEnvelope | null }> = [];
    const diagnostics: Array<{ physicalKey: string; revision: number; reason: "invalid-stored-content" }> = [];
    for (const row of storedRows) {
        const parsed = row.value === null ? null : decodeStoredEnvelope(row.value, input.domain);
        const envelope = parsed === null ? null : input.domain.restoreStoredFacts?.(parsed, row) ?? parsed;
        if (row.value !== null && envelope === null) {
            diagnostics.push({ physicalKey: row.key, revision: row.version, reason: "invalid-stored-content" });
            continue;
        }
        if (envelope !== null && !envelopeMatchesMode(envelope, scope.mode, input.domain)) {
            return { status: "account-mode-mismatch" };
        }
        rows.push({ physicalKey: row.key, revision: row.version, envelope });
    }
    if (!input.diagnostics && diagnostics.length > 0) return { status: "invalid-stored-content" };
    const lastPhysicalKey = storedRows.at(-1)?.key;
    return { status: "listed", mode: scope.mode, rows, nextCursor: hasMore && lastPhysicalKey !== undefined ? lastPhysicalKey : null,
        complete: diagnostics.length === 0, diagnostics,
        ...(validator !== undefined ? { validator } : {}) };
}

/**
 * `null` content writes a versioned tombstone without disclosing prior
 * content. The Account encryption transition fence is acquired first so a
 * mutation and a mode flip cannot interleave, and the row already stored is
 * re-validated against the fenced mode inside the same compare-and-set.
 */
export async function mutateReservedAccountScopedKvRowInTx<TEnvelope, TCandidate = TEnvelope>(
    tx: Tx,
    input: Readonly<{
        accountId: string;
        physicalKey: string;
        expectedRevision: number | "absent";
        envelope: TCandidate | null;
        domain: ReservedAccountScopedKvRowDomain<TEnvelope, TCandidate>;
        /** Reuse an already-acquired Account encryption fence without skipping candidate schema parsing. */
        fence?: ReadyAccountEncryptionTransitionFence;
        /** The typed candidate was parsed by the owning boundary for this write. */
        admission?: Readonly<{
            fence: ReadyAccountEncryptionTransitionFence;
            validateStoredEnvelope?: (envelope: TEnvelope | null, revision: number | null) => boolean | Promise<boolean>;
        }>;
        markChanged: (params: Readonly<{ tx: Tx; revision: number }>) => Promise<AccountChangePublication>;
    }>,
): Promise<ReservedAccountScopedKvRowMutationInTxResult> {
    const result = await mutateReservedRows(tx, {
        accountId: input.accountId,
        mutations: [{ physicalKey: input.physicalKey, expectedRevision: input.expectedRevision,
            envelope: input.envelope, domain: input.domain }],
        fence: input.admission?.fence ?? input.fence,
        markChanged: input.markChanged,
    }, input.admission);
    if (result.status === "conflict") return { status: "conflict", revision: result.revision };
    if (result.status !== "updated") return result;
    const row = result.rows[0];
    if (!row) throw new Error(`${input.domain.label} mutation did not return a revision`);
    return Object.assign(transactionResult(() => {
        const resolved = result.resolveResult().rows[0];
        if (!resolved) throw new Error(`${input.domain.label} publication did not return a cursor`);
        return { status: "updated" as const, revision: row.revision, cursor: resolved.cursor };
    }), { status: "updated" as const, revision: row.revision });
}

/**
 * Domains may differ across rows, but one fenced Account mode and the shared
 * UserKVStore CAS owner validate every candidate and stored row before writes.
 * The supplied domain grammar validates its own unknown candidate at admission.
 */
export function mutateReservedAccountScopedKvRowsInTx(
    tx: Tx,
    input: ReservedRowBatch<unknown, unknown>,
): Promise<ReservedAccountScopedKvRowsMutationInTxResult> {
    return mutateReservedRows(tx, input);
}

type ReservedRowBatch<TEnvelope, TCandidate> = Readonly<{
    accountId: string;
    fence?: ReadyAccountEncryptionTransitionFence;
    mutations: readonly Readonly<{
        physicalKey: string;
        expectedRevision: number | "absent";
        envelope: TCandidate | null;
        domain: ReservedAccountScopedKvRowDomain<TEnvelope, TCandidate>;
    }>[];
    markChanged: (params: Readonly<{ tx: Tx; physicalKey: string; revision: number }>) => Promise<AccountChangePublication | null>;
}>;

async function mutateReservedRows<TEnvelope, TCandidate>(
    tx: Tx,
    input: ReservedRowBatch<TEnvelope, TCandidate>,
    admission?: Readonly<{
        fence: ReadyAccountEncryptionTransitionFence;
        validateStoredEnvelope?: (envelope: TEnvelope | null, revision: number | null) => boolean | Promise<boolean>;
    }>,
): Promise<ReservedAccountScopedKvRowsMutationInTxResult> {
    input.fence?.assertOwner(tx, input.accountId);
    const fence = input.fence ?? await acquireAccountEncryptionTransitionFenceInTx(tx, input.accountId, "content");
    if (fence.status === "account_not_found") return { status: "account-not-found" };
    if (fence.status === "account_inconsistent") {
        return { status: "account-inconsistent", reason: fence.reason };
    }
    const mode = fence.account.currentness.encryptionMode;

    const mutations: UserKvMutation[] = [];
    const accountScopedWrites: AccountScopedWrite[] = [];
    const domains = new Map<string, ReservedAccountScopedKvRowDomain<TEnvelope, TCandidate>>();
    for (const candidate of input.mutations) {
        if (domains.has(candidate.physicalKey)) {
            throw new Error(`${candidate.domain.label} batch contains a duplicate physical key`);
        }
        domains.set(candidate.physicalKey, candidate.domain);
        const expectedRevision = normalizeExpectedRevision(candidate.expectedRevision, candidate.domain.label);
        const envelope = admission || candidate.envelope === null ? candidate.envelope : candidate.domain.parseCandidateEnvelope(candidate.envelope);
        if (candidate.envelope !== null && envelope === null) return { status: "invalid-stored-content" };
        if (envelope !== null && !envelopeMatchesMode(envelope, mode, candidate.domain)) {
            return { status: "account-mode-mismatch" };
        }
        const ciphertext = envelope === null ? null : candidate.domain.readAccountScopedCiphertext?.(envelope);
        if (ciphertext) accountScopedWrites.push(ciphertext);
        const value = envelope === null ? null : encodeAccountScopedKvJson(envelope);
        if (envelope !== null && value === null) return { status: "invalid-stored-content" };
        mutations.push({
            key: candidate.physicalKey,
            value,
            version: expectedRevision,
            initialVersion: candidate.domain.initialRevision,
        });
    }

    if (await readAccountScopedWritesRejectionInTx(tx, input.accountId, accountScopedWrites, fence)) {
        return { status: "invalid-stored-content" };
    }

    let application: UserKvMutationApplication;
    try {
        application = await applyUserKvMutationsInTx(
            tx,
            { uid: input.accountId },
            mutations,
            async (mutation, existing) => {
                const value = existing?.value ?? null;
                if (value === null && !admission?.validateStoredEnvelope) return;
                const domain = domains.get(mutation.key);
                if (!domain) throw new Error("Reserved Account row mutation is missing its domain");
                const stored = value === null ? null : decodeStoredEnvelope(value, domain);
                if (value !== null && stored === null) {
                    throw new ReservedAccountScopedKvRowError("invalid-stored-content");
                }
                if (stored !== null && !envelopeMatchesMode(stored, mode, domain)) {
                    throw new ReservedAccountScopedKvRowError("account-mode-mismatch");
                }
                if (admission?.validateStoredEnvelope && !(await admission.validateStoredEnvelope(stored, existing?.version ?? null))) {
                    throw new ReservedAccountScopedKvRowError("invalid-stored-content");
                }
            },
        );
    } catch (error) {
        if (error instanceof ReservedAccountScopedKvRowError) {
            return { status: error.status };
        }
        throw error;
    }
    if (!application.success) {
        const conflict = application.errors[0];
        if (!conflict) {
            throw new Error("Reserved Account row conflict is missing its current revision");
        }
        return { status: "conflict", physicalKey: conflict.key, revision: conflict.version };
    }

    const rows: Array<{ physicalKey: string; revision: number; publication: AccountChangePublication | null }> = [];
    for (const result of application.results) {
        const publication = await input.markChanged({ tx, physicalKey: result.key, revision: result.version });
        rows.push({ physicalKey: result.key, revision: result.version, publication });
    }
    return Object.assign(transactionResult(() => ({ status: "updated" as const,
        rows: rows.map(row => ({ physicalKey: row.physicalKey, revision: row.revision,
            cursor: row.publication?.resolveCursor() ?? 0 })) })), {
        status: "updated" as const,
        rows: rows.map(row => ({ physicalKey: row.physicalKey, revision: row.revision })),
    });
}

export type ReservedAccountScopedKvRowMigrationItem<TEnvelope> = Readonly<{
    physicalKey: string; revision: number; envelope: TEnvelope;
}>;
type ReservedRowMigrationParams<TEnvelope> = Readonly<{
    accountId: string; physicalPrefix: string; toMode: 'plain' | 'e2ee';
    physicalKey?: string;
    domain: ReservedAccountScopedKvRowDomain<TEnvelope>;
    items: readonly ReservedAccountScopedKvRowMigrationItem<TEnvelope>[];
    isPhysicalKey: (physicalKey: string) => boolean;
}>;

function migrationRowDomain<TEnvelope>(domain: ReservedAccountScopedKvRowDomain<TEnvelope>) {
    return { ...domain, parseStoredEnvelope: domain.parseMigrationStoredEnvelope ?? domain.parseStoredEnvelope };
}

function indexMigrationItems<TEnvelope>(input: ReservedRowMigrationParams<TEnvelope>) {
    const items = new Map<string, ReservedAccountScopedKvRowMigrationItem<TEnvelope>>();
    for (const item of input.items) {
        if (!input.isPhysicalKey(item.physicalKey) || !item.physicalKey.startsWith(input.physicalPrefix)
            || (input.physicalKey !== undefined && item.physicalKey !== input.physicalKey) || items.has(item.physicalKey)
            || !Number.isSafeInteger(item.revision) || item.revision < 0) return null;
        const envelope = input.domain.parseCandidateEnvelope(item.envelope);
        if (envelope === null || !envelopeMatchesMode(envelope, input.toMode, input.domain)) return null;
        items.set(item.physicalKey, { ...item, envelope });
    }
    return items;
}

/** The Account transition caller holds its fence and rolls back every refusal. */
export async function migrateReservedAccountScopedKvRowsForAccountModeInTx<TEnvelope>(
    tx: Tx, input: ReservedRowMigrationParams<TEnvelope> & Readonly<{
        markChanged: (input: Readonly<{ tx: Tx; physicalKey: string; revision: number }>) => Promise<AccountChangePublication>;
    }>,
): Promise<Readonly<{ status: 'applied'; rows: readonly ReservedAccountScopedKvRowMigrationItem<TEnvelope>[] }>
    | Readonly<{ status: 'migration_incomplete' }> | Readonly<{ status: 'invalid_content' }>> {
    const source = await listReservedAccountScopedKvRowsInTx(tx, { ...input, domain: migrationRowDomain(input.domain) });
    if (source.status !== 'listed' || !source.complete || source.nextCursor !== null) return { status: 'invalid_content' };
    if (source.rows.some(row => !input.isPhysicalKey(row.physicalKey))) return { status: 'invalid_content' };
    const rows = source.rows.filter(row => row.envelope !== null);
    const items = indexMigrationItems(input);
    if (!items) return { status: 'invalid_content' };
    if (items.size !== rows.length || rows.some(row => items.get(row.physicalKey)?.revision !== row.revision)) {
        return { status: 'migration_incomplete' };
    }
    if (rows.length === 0) return { status: 'applied', rows: [] };
    const accountScopedWrites = [...items.values()].flatMap(({ envelope }) => {
        const write = input.domain.readAccountScopedCiphertext?.(envelope);
        return write ? [write] : [];
    });
    if (await readAccountScopedTargetWritesRejectionInTx(tx, input.accountId, input.toMode, accountScopedWrites)) {
        return { status: 'invalid_content' };
    }
    const application = await applyUserKvMutationsInTx(tx, { uid: input.accountId }, rows.map(row => {
        const item = items.get(row.physicalKey)!;
        const value = encodeAccountScopedKvJson(item.envelope);
        if (value === null) throw new Error(`${input.domain.label} migration content cannot be encoded`);
        return { key: item.physicalKey, version: item.revision, value };
    }));
    if (!application.success) return { status: 'migration_incomplete' };
    const migrated: ReservedAccountScopedKvRowMigrationItem<TEnvelope>[] = [];
    for (const row of rows) {
        const item = items.get(row.physicalKey)!;
        const revision = item.revision + 1;
        await input.markChanged({ tx, physicalKey: item.physicalKey, revision });
        migrated.push({ ...item, revision });
    }
    return { status: 'applied', rows: migrated };
}

/** Exact lost-response replay checks complete active coverage and never writes. */
export async function matchReservedAccountScopedKvRowsAccountMigrationPostStateInTx<TEnvelope>(
    tx: Tx, input: ReservedRowMigrationParams<TEnvelope>,
): Promise<Readonly<{ status: 'matched'; rows: readonly ReservedAccountScopedKvRowMigrationItem<TEnvelope>[] }>
    | Readonly<{ status: 'mismatch' }>> {
    const state = await listReservedAccountScopedKvRowsInTx(tx, { ...input, domain: migrationRowDomain(input.domain) });
    if (state.status !== 'listed' || !state.complete || state.nextCursor !== null) return { status: 'mismatch' };
    if (state.rows.some(row => !input.isPhysicalKey(row.physicalKey))) return { status: 'mismatch' };
    const rows = state.rows.filter(row => row.envelope !== null);
    const items = indexMigrationItems(input);
    if (!items || items.size !== rows.length || rows.some(row => {
        const item = items.get(row.physicalKey);
        return !item || row.revision !== item.revision + 1 || !pluginJsonValuesEqual(row.envelope, item.envelope);
    })) return { status: 'mismatch' };
    return { status: 'matched', rows: rows.map(row => ({ physicalKey: row.physicalKey, revision: row.revision, envelope: row.envelope! })) };
}

type ReservedSingletonMigrationParams<TEnvelope> = Readonly<{
    accountId: string;
    physicalKey: string;
    toMode: 'plain' | 'e2ee';
    domain: ReservedAccountScopedKvRowDomain<TEnvelope>;
    directive?: Readonly<{ expectedRevision: number; content: TEnvelope | null }>;
}>;

function singletonMigrationParams<TEnvelope>(input: ReservedSingletonMigrationParams<TEnvelope>): ReservedRowMigrationParams<TEnvelope> {
    return { ...input, physicalPrefix: input.physicalKey,
        isPhysicalKey: key => key === input.physicalKey,
        items: input.directive?.content != null ? [{ physicalKey: input.physicalKey,
            revision: input.directive.expectedRevision, envelope: input.directive.content }] : [] };
}

/** Singleton catalogs require explicit coverage of retained tombstones, which conversion leaves unchanged. */
export async function migrateReservedAccountScopedKvSingletonForAccountModeInTx<TEnvelope>(
    tx: Tx, input: ReservedSingletonMigrationParams<TEnvelope> & Readonly<{
        markChanged: (input: Readonly<{ tx: Tx; revision: number }>) => Promise<AccountChangePublication>;
    }>,
): Promise<Readonly<{ status: 'applied'; row: Readonly<{ revision: number; content: TEnvelope | null }> | null }>
    | Readonly<{ status: 'migration_incomplete' | 'invalid_content' }>> {
    const source = await readReservedAccountScopedKvRowInTx(tx, { ...input, domain: migrationRowDomain(input.domain) });
    if (source.status === 'absent') return input.directive === undefined
        ? { status: 'applied', row: null } : { status: 'migration_incomplete' };
    if (source.status === 'deleted') return input.directive?.content === null && input.directive.expectedRevision === source.revision
        ? { status: 'applied', row: { revision: source.revision, content: null } } : { status: 'migration_incomplete' };
    if (source.status !== 'present') return { status: 'invalid_content' };
    if (input.directive?.content == null) return { status: 'migration_incomplete' };
    const result = await migrateReservedAccountScopedKvRowsForAccountModeInTx(tx, { ...singletonMigrationParams(input), markChanged: input.markChanged });
    if (result.status !== 'applied') return result;
    const row = result.rows[0];
    if (!row) throw new Error(`${input.domain.label} singleton migration did not return its row`);
    return { status: 'applied', row: { revision: row.revision, content: row.envelope } };
}

/** Exact replay validates live content and revision, or the retained tombstone, without mutation or change hints. */
export async function matchReservedAccountScopedKvSingletonAccountMigrationPostStateInTx<TEnvelope>(
    tx: Tx, input: ReservedSingletonMigrationParams<TEnvelope>,
): Promise<Readonly<{ status: 'matched'; row: Readonly<{ revision: number; content: TEnvelope | null }> | null }>
    | Readonly<{ status: 'mismatch' }>> {
    const state = await readReservedAccountScopedKvRowInTx(tx, { ...input, domain: migrationRowDomain(input.domain) });
    if (state.status === 'absent') return input.directive === undefined
        ? { status: 'matched', row: null } : { status: 'mismatch' };
    if (state.status === 'deleted') return input.directive?.content === null && input.directive.expectedRevision === state.revision
        ? { status: 'matched', row: { revision: state.revision, content: null } } : { status: 'mismatch' };
    if (state.status !== 'present' || input.directive?.content == null) return { status: 'mismatch' };
    const result = await matchReservedAccountScopedKvRowsAccountMigrationPostStateInTx(tx, singletonMigrationParams(input));
    if (result.status !== 'matched') return result;
    const row = result.rows[0];
    if (!row) throw new Error(`${input.domain.label} singleton replay did not return its row`);
    return { status: 'matched', row: { revision: row.revision, content: row.envelope } };
}
