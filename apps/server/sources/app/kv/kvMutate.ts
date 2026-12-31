import { inTx, afterTx, type Tx } from "@/storage/inTx";
import { randomKeyNaked } from "@/utils/keys/randomKeyNaked";
import { eventRouter, buildKVBatchUpdateUpdate } from "@/app/events/eventRouter";
import * as privacyKit from "privacy-kit";
import { usesAccountScopedV2Writes } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { AccountScopedWritePolicyChangedError, readAccountScopedWritePolicyRejectionInTx } from '@/app/encryption/accountScopedWritePolicy';
import { classifyAccountJsonKvModeKey } from '@happier-dev/protocol/account/accountJsonKv';
import { acquireAccountChangePublicationLocksInTx, markAccountChanged } from "@/app/changes/markAccountChanged";
import {
    assertAccountJsonKvAccountEncryptionTransitionStoredContent,
    assertAccountJsonKvMutationStoredContent,
    classifyAndDecodeAccountJsonKvStoredContent,
    projectRawAccountJsonKvCiphertext,
    AccountJsonKvStoredContentModeMismatchError,
} from "./accountJsonKvStoredContent";
import { acquireAccountEncryptionTransitionFenceInTx } from "@/app/encryption/accountEncryptionTransition";
import { assertPublicGenericKvKey } from "./accountScopedKv";
import { getDbProviderFromEnv, isPrismaErrorCode } from "@/storage/prisma";
import { resolveDbSqlDialect } from "@/config/databaseProvider";
import { db } from "@/storage/db";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { storageSql } from "@/storage/storageSql";
import { assertUserKvKeyStorageAdmission } from "./userKvKeyStorage";
import { assertAccountJsonKvReadStoredContentMatchesAccount } from "./accountJsonKvStoredContentRead";
import { isTaskResourceKvKey, publishTaskKvMutationChangesInTx, readTaskKvMutationAudienceInTx } from "@/app/todos/taskChanges";

export interface KVMutation {
    key: string;
    value: string | null; // null = delete (sets value to null but keeps record)
    version: number; // Always required, use -1 for new keys
}

export type UserKvMutation = KVMutation & Readonly<{ initialVersion?: number | undefined }>;

export { AccountKvMutationRequestSchema as KvMutationRequestSchema } from '@happier-dev/protocol/account/accountJsonKv';

export interface KVMutateResult {
    success: boolean;
    results?: Array<{
        key: string;
        version: number;
    }>;
    errors?: Array<{
        key: string;
        error: 'version-mismatch';
        version: number;
        value: string | null;  // Current value (null if deleted)
    }>;
}

export type UserKvMutationApplication = Readonly<{
    success: true;
    results: Array<{ key: string; version: number }>;
    changes: Array<{ key: string; value: string | null; version: number }>;
}> | Readonly<{
    success: false;
    errors: NonNullable<KVMutateResult["errors"]>;
}>;

type UserKvRelatedWrite = Readonly<{
    accountId: string;
    key: string;
    write(): Promise<void>;
}>;

function compareUserKvWriteOrder(left: { key: string; accountId: string }, right: { key: string; accountId: string }): number {
    if (left.key !== right.key) return left.key < right.key ? -1 : 1;
    return left.accountId < right.accountId ? -1 : left.accountId > right.accountId ? 1 : 0;
}

type UserKvStoreRow = Readonly<{ key: string; version: number; value: Uint8Array | null }> | null;

export type UserKvMutationExpectedVersion = Readonly<{
    key: string;
    expectedVersion: number;
}>;

/** A late CAS refusal must escape inTx so an earlier batch write rolls back. */
export class UserKvMutationConflictError extends Error {
    constructor(
        readonly accountId: string,
        readonly key: string,
        readonly candidateKeys?: readonly string[],
        readonly expectedVersions?: readonly UserKvMutationExpectedVersion[],
    ) {
        super("UserKVStore mutation lost its expected revision");
        this.name = "UserKvMutationConflictError";
    }
}

/** Resolve only after the failed transaction has rolled back, including P2002. */
export async function readUserKvMutationConflict(error: unknown,
    validateCurrent?: (current: Readonly<{ key: string; value: Uint8Array | null; version: number }>) => Promise<void> | void,
): Promise<NonNullable<KVMutateResult["errors"]>[number] | null> {
    if (!(error instanceof UserKvMutationConflictError)) return null;
    if (error.expectedVersions && error.expectedVersions.length > 0) {
        const currentByKey = new Map<string, { key: string; version: number; value: Uint8Array | null }>();
        for (const chunk of portableQueryChunks({
            values: error.expectedVersions,
            bindingsPerValue: 1,
            fixedBindings: 102,
        })) {
            const rows = await db.userKVStore.findMany({
                where: { accountId: error.accountId, key: { in: chunk.map(entry => entry.key) } },
                select: { key: true, version: true, value: true },
            });
            for (const row of rows) currentByKey.set(row.key, row);
        }
        const mismatched = error.expectedVersions.find(
            entry => (currentByKey.get(entry.key)?.version ?? -1) !== entry.expectedVersion,
        );
        const conflictKey = mismatched?.key ?? error.key;
        const current = currentByKey.get(conflictKey) ?? null;
        if (current) await validateCurrent?.({ key: conflictKey, version: current.version, value: current.value });
        return {
            key: conflictKey,
            error: "version-mismatch",
            version: current?.version ?? -1,
            value: current?.value ? privacyKit.encodeBase64(current.value) : null,
        };
    }
    if (error.candidateKeys && error.candidateKeys.length > 1) {
        let current: { key: string; version: number; value: Uint8Array | null } | null = null;
        for (const chunk of portableQueryChunks({
            values: error.candidateKeys,
            bindingsPerValue: 1,
            fixedBindings: 102,
        })) {
            const row = await db.userKVStore.findFirst({
                where: { accountId: error.accountId, key: { in: [...chunk] } },
                orderBy: { key: "asc" },
                select: { key: true, version: true, value: true },
            });
            if (row && (!current || row.key < current.key)) current = row;
        }
        const conflictKey = current?.key ?? error.key;
        if (current) await validateCurrent?.({ key: conflictKey, version: current.version, value: current.value });
        return { key: conflictKey, error: "version-mismatch", version: current?.version ?? -1,
            value: current?.value ? privacyKit.encodeBase64(current.value) : null };
    }
    const current = await db.userKVStore.findUnique({ where: { accountId_key: {
        accountId: error.accountId, key: error.key,
    } }, select: { version: true, value: true } });
    if (current) await validateCurrent?.({ key: error.key, ...current });
    return { key: error.key, error: "version-mismatch", version: current?.version ?? -1,
        value: current?.value ? privacyKit.encodeBase64(current.value) : null };
}

/** Domain operations that read before writing an existing KV row share its DB lock. */
export async function acquireUserKvRowLockInTx(tx: Tx, input: Readonly<{ accountId: string; key: string }>): Promise<boolean> {
    const provider = resolveDbSqlDialect(getDbProviderFromEnv(process.env, "postgres"));
    if (provider === "sqlite") {
        return await tx.userKVStore.findUnique({ where: { accountId_key: input }, select: { id: true } }) !== null;
    }
    const rows = provider === "postgres"
        ? await tx.$queryRawUnsafe<Array<{ id: string }>>('SELECT "id" FROM "UserKVStore" WHERE "accountId" = $1 AND "key" = $2 FOR NO KEY UPDATE', input.accountId, input.key)
        : await tx.$queryRawUnsafe<Array<{ id: string }>>('SELECT `id` FROM `UserKVStore` WHERE `accountId` = ? AND `key` = ? FOR UPDATE', input.accountId, input.key);
    return rows.length > 0;
}

/**
 * The single UserKVStore CAS primitive. Domain owners may supply validation
 * that may return an admitted replacement value in base64. They may publish
 * their own content-free AccountChange after this succeeds, but
 * no owner gets a second row/version/tombstone implementation.
 */
export async function applyUserKvMutationsInTx(
    tx: Tx,
    ctx: { uid: string },
    mutations: readonly UserKvMutation[],
    validate?: (
        mutation: KVMutation,
        existing: UserKvStoreRow,
    ) => Promise<string | void> | string | void,
    relatedWrites: readonly UserKvRelatedWrite[] = [],
): Promise<UserKvMutationApplication> {
    const provider = getDbProviderFromEnv(process.env, "postgres");
    for (const mutation of mutations) {
        assertUserKvKeyStorageAdmission(mutation.key, provider);
    }
    const errors: NonNullable<KVMutateResult["errors"]> = [];
    const uniqueMutationKeys = [...new Set(mutations.map(mutation => mutation.key))];
    let admittedMutations: UserKvMutation[] | undefined;
    if (validate) {
        const existingByKey = new Map<string, NonNullable<UserKvStoreRow>>();
        // Admit the requested rows together; CAS below still arbitrates every write.
        for (const keys of portableQueryChunks({
            values: uniqueMutationKeys,
            bindingsPerValue: 1,
            fixedBindings: 2, // Account id and Prisma's offset bind.
        })) {
            const rows = await tx.userKVStore.findMany({
                where: { accountId: ctx.uid, key: { in: [...keys] } },
                select: { key: true, version: true, value: true },
            });
            for (const row of rows) existingByKey.set(row.key, row);
        }

        for (const [index, mutation] of mutations.entries()) {
            const existing = existingByKey.get(mutation.key) ?? null;
            const value = await validate(mutation, existing);
            if (typeof value === "string") {
                (admittedMutations ??= mutations.slice())[index] = { ...mutation, value };
            }

            const currentVersion = existing?.version ?? -1;
            if (currentVersion !== mutation.version) {
                errors.push({
                    key: mutation.key,
                    error: "version-mismatch",
                    version: currentVersion,
                    value: existing?.value
                        ? privacyKit.encodeBase64(existing.value)
                        : null,
                });
            }
        }
    } else {
        // Without value validation, happy-path CAS reads only (key, version),
        // keeping binary value blobs off the DB wire unless a conflict occurs.
        const versionByKey = new Map<string, number>();
        for (const keys of portableQueryChunks({
            values: uniqueMutationKeys,
            bindingsPerValue: 1,
            fixedBindings: 2, // Account id and Prisma's offset bind.
        })) {
            const rows = await tx.userKVStore.findMany({
                where: { accountId: ctx.uid, key: { in: [...keys] } },
                select: { key: true, version: true },
            });
            for (const row of rows) versionByKey.set(row.key, row.version);
        }

        const mismatchedMutations = mutations.filter(
            (mutation) => (versionByKey.get(mutation.key) ?? -1) !== mutation.version,
        );
        if (mismatchedMutations.length > 0) {
            const valueByKey = new Map<string, Uint8Array | null>();
            const mismatchedExistingKeys = [...new Set(
                mismatchedMutations
                    .filter((mutation) => versionByKey.has(mutation.key))
                    .map((mutation) => mutation.key),
            )];
            for (const keys of portableQueryChunks({
                values: mismatchedExistingKeys,
                bindingsPerValue: 1,
                fixedBindings: 2,
            })) {
                const rows = await tx.userKVStore.findMany({
                    where: { accountId: ctx.uid, key: { in: [...keys] } },
                    select: { key: true, value: true },
                });
                for (const row of rows) valueByKey.set(row.key, row.value);
            }
            for (const mutation of mismatchedMutations) {
                const currentVersion = versionByKey.get(mutation.key) ?? -1;
                const currentValue = valueByKey.get(mutation.key) ?? null;
                errors.push({
                    key: mutation.key,
                    error: "version-mismatch",
                    version: currentVersion,
                    value: currentValue
                        ? privacyKit.encodeBase64(currentValue)
                        : null,
                });
            }
        }
    }

    if (errors.length > 0) {
        return { success: false, errors };
    }

    const results: Array<{ key: string; version: number }> = [];
    const changes: Array<{ key: string; value: string | null; version: number }> = [];
    // Acquire write locks in one stable key order, preserving request order in
    // the result below. Independent Accounts/keys remain independent writers.
    const writeOrder = (admittedMutations ?? mutations).map((mutation, index) => ({ key: mutation.key, accountId: ctx.uid, mutation, index }))
        .sort(compareUserKvWriteOrder);
    const relatedWriteOrder = [...relatedWrites].sort(compareUserKvWriteOrder);
    let nextRelated = 0;
    const precedesNextRelated = (write: typeof writeOrder[number]) => {
        const next = relatedWriteOrder[nextRelated];
        return !next || compareUserKvWriteOrder(write, next) < 0;
    };
    const keyCounts = new Map<string, number>();
    for (const { mutation } of writeOrder) {
        keyCounts.set(mutation.key, (keyCounts.get(mutation.key) ?? 0) + 1);
    }
    const appliedVersionsByKey = new Map<string, number>();
    for (let cursor = 0; cursor < writeOrder.length; cursor++) {
        const current = writeOrder[cursor]!;
        const { mutation, index } = current;
        // A domain writer keeps its own admission and CAS but must acquire its row in this same order.
        while (!precedesNextRelated(current)) {
            await relatedWriteOrder[nextRelated++]!.write();
        }
        if (mutation.version === -1 && keyCounts.get(mutation.key) === 1) {
            let runEnd = cursor + 1;
            while (
                runEnd < writeOrder.length
                && writeOrder[runEnd]!.mutation.version === -1
                && keyCounts.get(writeOrder[runEnd]!.mutation.key) === 1
                && precedesNextRelated(writeOrder[runEnd]!)
            ) {
                runEnd++;
            }
            if (runEnd - cursor >= 2) {
                // Batch contiguous runs of distinct new-key inserts into O(1) SQL statements
                // while preserving strict writeOrder lock ordering across mixed batches.
                // Each UserKVStore insert binds at most 7 columns (id, accountId, key, value, version, createdAt, updatedAt).
                for (const chunk of portableQueryChunks({
                    values: writeOrder.slice(cursor, runEnd),
                    bindingsPerValue: 7,
                    fixedBindings: 0,
                })) {
                    await tx.userKVStore.createMany({
                        data: chunk.map(({ mutation: item }) => ({
                            accountId: ctx.uid,
                            key: item.key,
                            value: item.value
                                ? privacyKit.decodeBase64(item.value)
                                : null,
                            version: item.initialVersion ?? 0,
                        })),
                    }).catch((error: unknown) => {
                        if (isPrismaErrorCode(error, "P2002")) {
                            throw new UserKvMutationConflictError(
                                ctx.uid,
                                chunk[0]!.mutation.key,
                                chunk.map(({ mutation: item }) => item.key),
                            );
                        }
                        throw error;
                    });
                    for (const { mutation: item, index: itemIndex } of chunk) {
                        const version = item.initialVersion ?? 0;
                        appliedVersionsByKey.set(item.key, version);
                        results[itemIndex] = { key: item.key, version };
                        changes[itemIndex] = {
                            key: item.key,
                            value: item.value,
                            version,
                        };
                    }
                }
                cursor = runEnd - 1;
                continue;
            }
        }
        if (mutation.version !== -1 && keyCounts.get(mutation.key) === 1 && typeof tx.$executeRaw === "function") {
            let runEnd = cursor + 1;
            while (
                runEnd < writeOrder.length
                && writeOrder[runEnd]!.mutation.version !== -1
                && keyCounts.get(writeOrder[runEnd]!.mutation.key) === 1
                && precedesNextRelated(writeOrder[runEnd]!)
            ) {
                runEnd++;
            }
            if (runEnd - cursor >= 2) {
                // Batch contiguous runs of distinct existing-key CAS updates into portable
                // set-wise UPDATEs (SQLite + PostgreSQL + MySQL) bounded to <= 900 binds/query.
                const run = writeOrder.slice(cursor, runEnd);
                const { sql, identifier } = storageSql();
                const table = identifier("UserKVStore");
                const accountIdCol = identifier("accountId");
                const keyCol = identifier("key");
                const valueCol = identifier("value");
                const versionCol = identifier("version");
                const updatedAtCol = identifier("updatedAt");
                const now = new Date();
                const uniformVersion = run.every(
                    ({ mutation: item }) => item.version === run[0]!.mutation.version,
                );
                for (const chunk of portableQueryChunks({
                    values: run,
                    bindingsPerValue: uniformVersion ? 3 : 5,
                    fixedBindings: uniformVersion ? 102 : 101,
                })) {
                    const valueCases = sql.join(
                        chunk.map(({ mutation: item }) => {
                            const decoded = item.value ? privacyKit.decodeBase64(item.value) : null;
                            return decoded === null
                                ? sql.sql`WHEN ${item.key} THEN NULL`
                                : sql.sql`WHEN ${item.key} THEN ${decoded}`;
                        }),
                        " ",
                    );
                    const keyList = sql.join(chunk.map(({ mutation: item }) => sql.sql`${item.key}`));
                    const versionPredicate = uniformVersion
                        ? sql.sql`${versionCol} = ${chunk[0]!.mutation.version}`
                        : sql.sql`${versionCol} = CASE ${keyCol} ${sql.join(
                            chunk.map(({ mutation: item }) => sql.sql`WHEN ${item.key} THEN ${item.version}`),
                            " ",
                        )} ELSE -1 END`;
                    const updated = await tx.$executeRaw(sql.sql`
                        UPDATE ${table}
                        SET ${valueCol} = CASE ${keyCol} ${valueCases} ELSE ${valueCol} END,
                            ${versionCol} = ${versionCol} + 1,
                            ${updatedAtCol} = ${now}
                        WHERE ${accountIdCol} = ${ctx.uid}
                            AND ${keyCol} IN (${keyList})
                            AND ${versionPredicate}
                    `);
                    if (updated !== chunk.length) {
                        throw new UserKvMutationConflictError(
                            ctx.uid,
                            chunk[0]!.mutation.key,
                            chunk.map(({ mutation: item }) => item.key),
                            chunk.map(({ mutation: item }) => ({
                                key: item.key,
                                expectedVersion: item.version,
                            })),
                        );
                    }
                    for (const { mutation: item, index: itemIndex } of chunk) {
                        const nextVersion = item.version + 1;
                        appliedVersionsByKey.set(item.key, nextVersion);
                        results[itemIndex] = { key: item.key, version: nextVersion };
                        changes[itemIndex] = {
                            key: item.key,
                            value: item.value,
                            version: nextVersion,
                        };
                    }
                }
                cursor = runEnd - 1;
                continue;
            }
        }
        if (mutation.version === -1) {
            const result = await tx.userKVStore.create({
                data: {
                    accountId: ctx.uid,
                    key: mutation.key,
                    value: mutation.value
                        ? privacyKit.decodeBase64(mutation.value)
                        : null,
                    version: mutation.initialVersion ?? 0,
                },
            }).catch((error: unknown) => {
                // Repeating an absent key within one batch retains its existing
                // unique-constraint failure; only a genuine peer is a conflict.
                if (isPrismaErrorCode(error, "P2002") && !appliedVersionsByKey.has(mutation.key)) {
                    throw new UserKvMutationConflictError(ctx.uid, mutation.key);
                }
                throw error;
            });
            appliedVersionsByKey.set(mutation.key, result.version);
            results[index] = { key: mutation.key, version: result.version };
            changes[index] = {
                key: mutation.key,
                value: mutation.value,
                version: result.version,
            };
        } else {
            const result = await tx.userKVStore.updateMany({
                where: {
                    accountId: ctx.uid,
                    key: mutation.key,
                    version: appliedVersionsByKey.get(mutation.key) ?? mutation.version,
                },
                data: {
                    value: mutation.value
                        ? privacyKit.decodeBase64(mutation.value)
                        : null,
                    version: mutation.version + 1,
                },
            });
            if (result.count !== 1) throw new UserKvMutationConflictError(ctx.uid, mutation.key);
            appliedVersionsByKey.set(mutation.key, mutation.version + 1);
            results[index] = { key: mutation.key, version: mutation.version + 1 };
            changes[index] = {
                key: mutation.key,
                value: mutation.value,
                version: mutation.version + 1,
            };
        }
    }

    for (; nextRelated < relatedWriteOrder.length; nextRelated++) {
        await relatedWriteOrder[nextRelated]!.write();
    }
    return { success: true, results, changes };
}

export interface KVMutationStoredContentAdmission {
    readonly supportsCurrentProtocol: boolean;
}

const LEGACY_STORED_CONTENT_ADMISSION: KVMutationStoredContentAdmission = {
    supportsCurrentProtocol: false,
};

type KVMutationStoredContentPolicy =
    | Readonly<{
        kind: "regular";
        admission: KVMutationStoredContentAdmission;
        usage?: "task_plan";
    }>
    | Readonly<{
        kind: "account-json-kv-mode-transition";
        fromMode: "plain" | "e2ee";
        toMode: "plain" | "e2ee";
    }>;

/**
 * Atomically mutate multiple key-value pairs.
 * All mutations succeed or all fail.
 * Version is always required for all operations (use -1 for new keys).
 * Delete operations set value to null but keep the record with incremented version.
 * Sends a single bundled update notification for all changes.
 */
export async function kvMutate(
    ctx: { uid: string },
    mutations: KVMutation[],
    storedContentAdmission: KVMutationStoredContentAdmission =
        LEGACY_STORED_CONTENT_ADMISSION,
): Promise<KVMutateResult> {
    let result: KVMutateResult;
    let unreadConflicts: NonNullable<KVMutateResult["errors"]>;
    try {
        result = await inTx(tx => kvMutateInTx(tx, ctx, mutations, storedContentAdmission));
        if (!result.errors?.length) return result;

        // Owner tombstones bypass value admission to support older Apps. Their
        // stale versions must still follow the normal conflict snapshot read policy.
        const tombstoneKeys = new Set(mutations.filter(isTaskKvTombstone).map(mutation => mutation.key));
        unreadConflicts = result.errors.filter(conflict => tombstoneKeys.has(conflict.key));
    } catch (error) {
        const conflict = await readUserKvMutationConflict(error);
        if (!conflict) throw error;
        unreadConflicts = [conflict];
        result = { success: false, errors: unreadConflicts };
    }
    await assertAccountJsonKvReadStoredContentMatchesAccount(
        ctx.uid,
        unreadConflicts.flatMap(({ key, value }) => value === null ? [] : [{ key, value }]),
        storedContentAdmission.supportsCurrentProtocol,
    );
    return result;
}

function isTaskKvTombstone(mutation: KVMutation): boolean {
    return mutation.value === null && isTaskResourceKvKey(mutation.key);
}

export async function kvMutateInTx(
    tx: Tx,
    ctx: { uid: string },
    mutations: KVMutation[],
    storedContentAdmission: KVMutationStoredContentAdmission =
        LEGACY_STORED_CONTENT_ADMISSION,
    relatedWrites?: readonly UserKvRelatedWrite[],
): Promise<KVMutateResult> {
    return await kvMutateWithStoredContentPolicyInTx(
        tx,
        ctx,
        mutations,
        {
            kind: "regular",
            admission: storedContentAdmission,
        },
        relatedWrites,
    );
}

export async function kvMutateTaskPlanInTx(
    tx: Tx,
    ctx: { uid: string },
    mutations: KVMutation[],
    relatedWrites: readonly UserKvRelatedWrite[],
): Promise<KVMutateResult> {
    return await kvMutateWithStoredContentPolicyInTx(tx, ctx, mutations, {
        kind: "regular", admission: { supportsCurrentProtocol: true }, usage: "task_plan",
    }, relatedWrites);
}

/**
 * Narrow Account-transition entry point. It permits only existing, exact Account JSON KV
 * rows to move to the declared target mode; row CAS, writes, AccountChange, and
 * socket publication remain owned by the same KV mutation implementation.
 */
export async function kvMutateAccountJsonKvEncryptionTransitionInTx(
    tx: Tx,
    ctx: { uid: string },
    mutations: KVMutation[],
    fromMode: "plain" | "e2ee",
    toMode: "plain" | "e2ee",
): Promise<KVMutateResult> {
    return await kvMutateWithStoredContentPolicyInTx(
        tx,
        ctx,
        mutations,
        {
            kind: "account-json-kv-mode-transition",
            fromMode,
            toMode,
        },
    );
}

async function kvMutateWithStoredContentPolicyInTx(
    tx: Tx,
    ctx: { uid: string },
    mutations: KVMutation[],
    storedContentPolicy: KVMutationStoredContentPolicy,
    relatedWrites?: readonly UserKvRelatedWrite[],
): Promise<KVMutateResult> {
        const existingMutationKeys = Array.from(new Set(
            mutations.filter((mutation) => mutation.version !== -1).map((mutation) => mutation.key),
        ));
        if (storedContentPolicy.kind === "regular") {
            for (const mutation of mutations) {
                assertPublicGenericKvKey(mutation.key);
            }
            // Newly created keys (version === -1) have no grants yet; skip grant queries when absent.
            const audience = existingMutationKeys.length > 0
                ? await readTaskKvMutationAudienceInTx(tx, ctx.uid, existingMutationKeys)
                : [];
            // Account admission stabilizes mode and declares the complete task
            // publication cohort; row CAS still owns every key revision.
            await acquireAccountChangePublicationLocksInTx(tx, [ctx.uid, ...audience], { includeSingleAccount: true });
        }

        const isRawTaskTombstone = (mutation: KVMutation) =>
            storedContentPolicy.kind === "regular" && isTaskKvTombstone(mutation);
        const hasAccountJsonValues = mutations.some(
            (mutation) => classifyAccountJsonKvModeKey(mutation.key) !== null && !isRawTaskTombstone(mutation),
        );
        const needsAccountCurrentness = storedContentPolicy.kind === "regular" && hasAccountJsonValues;
        const fence = needsAccountCurrentness
            ? await acquireAccountEncryptionTransitionFenceInTx(tx, ctx.uid, "content")
            : null;
        if (fence !== null && fence.status !== "ready") {
            throw new AccountJsonKvStoredContentModeMismatchError();
        }
        const accountMode = fence?.status === "ready"
            ? fence.account.currentness.encryptionMode
            : null;

        const needsValueValidation = storedContentPolicy.kind === "account-json-kv-mode-transition" || hasAccountJsonValues;
        const application = await applyUserKvMutationsInTx(
            tx,
            ctx,
            mutations,
            needsValueValidation ? async (mutation, existing) => {
            if (
                storedContentPolicy.kind === "account-json-kv-mode-transition"
            ) {
                if (
                    classifyAccountJsonKvModeKey(mutation.key) === null
                    || existing?.value == null
                    || mutation.value === null
                    || mutation.version < 0
                ) {
                    throw new AccountJsonKvStoredContentModeMismatchError();
                }
                assertAccountJsonKvAccountEncryptionTransitionStoredContent({
                    key: mutation.key,
                    persistedValue: existing.value,
                    nextValue: privacyKit.decodeBase64(mutation.value),
                    fromMode: storedContentPolicy.fromMode,
                    toMode: storedContentPolicy.toMode,
                });
            } else {
                // A tombstone removes content regardless of the stored Task representation.
                if (isRawTaskTombstone(mutation) || classifyAccountJsonKvModeKey(mutation.key) === null) return;
                const nextValue = mutation.value === null ? null : privacyKit.decodeBase64(mutation.value);
                const classified = nextValue === null ? null
                    : classifyAndDecodeAccountJsonKvStoredContent({ key: mutation.key, value: nextValue });
                let replacingLegacyAccountCipherWithV2 = false;
                if (fence?.status === 'ready' && accountMode === 'e2ee' && nextValue !== null && classified !== null) {
                    const ciphertext = projectRawAccountJsonKvCiphertext(classified, nextValue);
                    if (ciphertext !== null) {
                        const rejection = await readAccountScopedWritePolicyRejectionInTx(tx, ctx.uid, fence, {
                            kind: 'raw_kv', ciphertext,
                        });
                        if (rejection) throw new AccountScopedWritePolicyChangedError(rejection.currentness);
                        replacingLegacyAccountCipherWithV2 = usesAccountScopedV2Writes(fence.account);
                    }
                }
                return assertAccountJsonKvMutationStoredContent({
                    key: mutation.key,
                    persistedValue: existing?.value ?? null,
                    nextValue,
                    accountMode,
                    ...storedContentPolicy.admission,
                    replacingLegacyAccountCipherWithV2,
                    usage: storedContentPolicy.usage,
                }, classified);
            }
            } : undefined,
            relatedWrites,
        );

        if (!application.success) {
            return { success: false, errors: application.errors };
        }

        const uniqueKeys = Array.from(new Set(mutations.map((m) => m.key)));
        if (storedContentPolicy.kind === "regular" && existingMutationKeys.length > 0) {
            const finalChanges = new Map(application.changes.map(change => [change.key, change.value]));
            const deletedKeys = new Set(existingMutationKeys.filter(key => finalChanges.get(key) === null && isTaskResourceKvKey(key)));
            await publishTaskKvMutationChangesInTx(tx, ctx.uid, existingMutationKeys, deletedKeys);
        }
        const cursor = await markAccountChanged(tx, {
            accountId: ctx.uid, kind: 'kv', entityId: 'self', hint: { keys: uniqueKeys },
        });

        // Send single bundled notification for all changes
        afterTx(tx, async () => {
            eventRouter.emitUpdate({
                userId: ctx.uid,
                payload: buildKVBatchUpdateUpdate(application.changes, cursor.resolveCursor(), randomKeyNaked(12)),
                recipientFilter: { type: 'user-scoped-only' }
            });
        });

        return { success: true, results: application.results };
}
