import { type AccountReleasedContentConversionRequestV1, type AccountEncryptionMigrateTodosDirective, type AccountEncryptionMigrateWorkspaceDirective } from '@happier-dev/protocol/account/encryptionMigrate';
import { type AccountJsonKvNamespace } from '@happier-dev/protocol/account/accountJsonKv';
import type { VerifiedOtherResourceRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import * as privacyKit from "privacy-kit";

import type { Tx } from "@/storage/inTx";
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { acquireAccountChangePublicationLocksInTx } from '@/app/changes/markAccountChanged';
import { acquireAccountEncryptionTransitionFenceInTx } from '@/app/encryption/accountEncryptionTransition';
import { readAccountScopedTargetWritesRejectionInTx, type AccountScopedWrite } from '@/app/encryption/accountScopedWritePolicy';
import { readTaskAccountEncryptionMigrationRowsInTx, validateTaskAccountEncryptionMigrationKeysInTx,
    applyTaskAccountEncryptionMigrationKeysInTx, matchTaskAccountEncryptionMigrationKeysInTx,
    type TaskAccountEncryptionMigrationRow } from '@/app/todos/accountEncryptionMigration';

import {
    kvMutateAccountJsonKvEncryptionTransitionInTx,
    applyUserKvMutationsInTx,
    type KVMutation,
    type KVMutateResult,
} from "./kvMutate";
import {
    accountJsonKvModeKeysWhere,
    assertAndClassifyAccountJsonKvStoredContentMatchesAccountMode,
    classifyAccountJsonKvStoredContent,
    projectRawAccountJsonKvCiphertext,
    type AccountJsonKvStoredContentClassificationWithDecoded,
} from "./accountJsonKvStoredContent";

type AccountJsonKvMigrationMutationOwner = (
    mutations: KVMutation[],
) => Promise<KVMutateResult>;

export class AccountJsonKvEncryptionMigrationConflictError extends Error {
    constructor(readonly check: string) {
        super("Account JSON KV encryption migration lost its version precondition");
        this.name = "AccountJsonKvEncryptionMigrationConflictError";
    }
}

export type AccountJsonKvEncryptionMigrationResult =
    | Readonly<{ status: "applied"; managedTasks?: ReadonlySet<string> }>
    | Readonly<{ status: "not_empty" }>
    | Readonly<{ status: "migration_incomplete"; check: string }>
    | Readonly<{ status: "invalid_content" }>;

export type AccountJsonKvEncryptionMigrationPostStateResult =
    | Readonly<{ status: "matched"; managedTasks?: ReadonlySet<string> }>
    | Readonly<{ status: "mismatch" }>;

type AccountJsonKvEncryptionMigrationRow = Readonly<{
    key: string;
    version: number;
    value: Uint8Array;
    task?: TaskAccountEncryptionMigrationRow;
}>;

async function readAccountJsonKvEncryptionMigrationRowsInTx(
    tx: Tx,
    accountId: string,
    namespace: AccountJsonKvNamespace,
): Promise<readonly AccountJsonKvEncryptionMigrationRow[]> {
    if (namespace === 'todo') {
        return (await readTaskAccountEncryptionMigrationRowsInTx(tx, accountId)).map(row => ({ ...row, task: row }));
    }
    const candidateRows = await tx.userKVStore.findMany({
        where: {
            accountId,
            ...accountJsonKvModeKeysWhere(namespace),
            value: { not: null },
        },
        select: { key: true, version: true, value: true },
    });
    const rows: AccountJsonKvEncryptionMigrationRow[] = [];
    for (const row of candidateRows) {
        if (
            row.value !== null
            && classifyAccountJsonKvStoredContent({
                key: row.key,
                value: row.value,
            }).domain === namespace
        ) {
            rows.push({
                key: row.key,
                version: row.version,
                value: row.value,
            });
        }
    }
    return rows;
}

function bytesEqual(
    left: Uint8Array,
    right: Uint8Array,
): boolean {
    return left.byteLength === right.byteLength
        && left.every((value, index) => value === right[index]);
}

function classifyModeMatchingValue(
    key: string,
    value: Uint8Array,
    mode: "plain" | "e2ee",
    taskResource = false,
): AccountJsonKvStoredContentClassificationWithDecoded | null {
    try {
        const classified = assertAndClassifyAccountJsonKvStoredContentMatchesAccountMode({
            key,
            value,
            accountMode: mode,
            ...(taskResource ? { usage: 'task_resource' as const } : {}),
        });
        const { classification } = classified;
        if (classification.domain === "generic") return null;
        if (taskResource && (classification.domain !== 'todo' || classification.keyKind !== 'item'
            || classification.representation !== (mode === 'e2ee' ? 'current_resource_encrypted' : 'current_plain'))) return null;
        return classified;
    } catch {
        return null;
    }
}

/**
 * Read-only exact Account JSON KV post-state matcher for Account-transition replay.
 */
export async function matchAccountJsonKvEncryptionMigrationPostStateInTx(
    params: Readonly<{
        tx: Tx;
        accountId: string;
        namespace: AccountJsonKvNamespace;
        toMode: "plain" | "e2ee";
        directive: AccountEncryptionMigrateTodosDirective | AccountEncryptionMigrateWorkspaceDirective;
    }>,
): Promise<AccountJsonKvEncryptionMigrationPostStateResult> {
    const rows =
        await readAccountJsonKvEncryptionMigrationRowsInTx(
            params.tx,
            params.accountId,
            params.namespace,
        );
    if (params.directive.action === "assert_empty") {
        return {
            status: rows.length === 0
                ? "matched"
                : "mismatch",
        };
    }
    const itemsByKey = new Map(
        params.directive.items.map((item) => [
            item.key,
            item,
        ] as const),
    );
    if (
        itemsByKey.size !== params.directive.items.length
        || itemsByKey.size !== rows.length
    ) {
        return { status: "mismatch" };
    }
    for (const row of rows) {
        const item = itemsByKey.get(row.key);
        if (!item) return { status: "mismatch" };
        const envelopes = 'recipientKeyEnvelopes' in item ? item.recipientKeyEnvelopes : undefined;
        if (row.task?.managed && !envelopes) return { status: 'mismatch' };
        if (envelopes && (!row.task || !await matchTaskAccountEncryptionMigrationKeysInTx(params.tx, row.task, envelopes))) return { status: 'mismatch' };
        let expectedValue: Uint8Array;
        try {
            expectedValue = privacyKit.decodeBase64(item.value);
        } catch {
            return { status: "mismatch" };
        }
        if (
            row.version !== item.expectedVersion + 1
            || !bytesEqual(row.value, expectedValue)
            || !classifyModeMatchingValue(
                row.key,
                expectedValue,
                params.toMode,
                envelopes !== undefined,
            )
        ) {
            return { status: "mismatch" };
        }
    }
    const managedTasks = new Set(rows.flatMap(row => row.task?.hasDiscussion ? [row.task.id] : []));
    return { status: "matched", ...(managedTasks.size ? { managedTasks } : {}) };
}

export function isReleasedEncryptedAccountJsonKv(row: Readonly<{ key: string; value: Uint8Array | null }> | null): boolean {
    if (!row?.value) return false;
    const stored = classifyAccountJsonKvStoredContent({ key: row.key, value: row.value });
    return stored.domain !== 'generic' && stored.representation === 'legacy_encrypted';
}

/** Store the owner's opened copies of released encrypted rows in the Plain form. A row that has moved on stays as it is. */
export async function convertReleasedAccountJsonKvToPlainInTx(tx: Tx, accountId: string,
    items: AccountReleasedContentConversionRequestV1['todos']): Promise<'applied' | 'account_not_plain'> {
    await acquireAccountChangePublicationLocksInTx(tx, [accountId], { includeSingleAccount: true });
    const fence = await acquireAccountEncryptionTransitionFenceInTx(tx, accountId, 'content');
    if (fence.status !== 'ready' || fence.account.currentness.encryptionMode !== 'plain') return 'account_not_plain';
    const pending = new Map<string, number>();
    for (const keys of portableQueryChunks({ values: items.map(item => item.key), bindingsPerValue: 1, fixedBindings: 2 })) {
        const rows = await tx.userKVStore.findMany({ where: { accountId, key: { in: [...keys] } }, select: { key: true, version: true, value: true } });
        for (const row of rows) if (isReleasedEncryptedAccountJsonKv(row)) pending.set(row.key, row.version);
    }
    const mutations = items.filter(item => pending.get(item.key) === item.expectedVersion
        && classifyModeMatchingValue(item.key, privacyKit.decodeBase64(item.value), 'plain') !== null)
        .map(item => ({ key: item.key, version: item.expectedVersion, value: item.value }));
    if (mutations.length > 0 && !(await kvMutateAccountJsonKvEncryptionTransitionInTx(tx, { uid: accountId }, mutations, 'e2ee', 'plain')).success) {
        throw new AccountJsonKvEncryptionMigrationConflictError("todos.managed-task-reset");
    }
    return 'applied';
}

export async function migrateAccountJsonKvEncryptionInTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    namespace: AccountJsonKvNamespace;
    fromMode: "plain" | "e2ee";
    toMode: "plain" | "e2ee";
    directive: AccountEncryptionMigrateTodosDirective | AccountEncryptionMigrateWorkspaceDirective;
    mutate?: AccountJsonKvMigrationMutationOwner;
    ownerContentPublicKeyFingerprint?: string | null;
    targetRecipient?: VerifiedOtherResourceRecipientV1;
}>): Promise<AccountJsonKvEncryptionMigrationResult> {
    const rows =
        await readAccountJsonKvEncryptionMigrationRowsInTx(
            params.tx,
            params.accountId,
            params.namespace,
        );
    if (params.directive.action === "assert_empty") {
        return rows.length === 0
            ? { status: "applied" }
            : { status: "not_empty" };
    }

    const itemsByKey = new Map(
        params.directive.items.map((item) => [item.key, item]),
    );
    if (
        itemsByKey.size !== params.directive.items.length
        || itemsByKey.size !== rows.length
    ) {
        return { status: "migration_incomplete", check: `${params.namespace}.census` };
    }
    const accountScopedWrites: AccountScopedWrite[] = [];
    for (const row of rows) {
        const item = itemsByKey.get(row.key);
        if (!item || item.expectedVersion !== row.version) {
            return { status: "migration_incomplete", check: `${params.namespace}.revision` };
        }
        const managed = row.task?.managed === true;
        const envelopes = 'recipientKeyEnvelopes' in item ? item.recipientKeyEnvelopes : undefined;
        if (!managed && envelopes !== undefined) return { status: 'invalid_content' };
        if (
            !classifyModeMatchingValue(
                row.key,
                row.value,
                params.fromMode,
                managed,
            )
        ) {
            return { status: "invalid_content" };
        }
        let targetValue: Uint8Array;
        try {
            targetValue = privacyKit.decodeBase64(item.value);
        } catch {
            return { status: "invalid_content" };
        }
        const target = classifyModeMatchingValue(item.key, targetValue, params.toMode, managed);
        if (!target) return { status: "invalid_content" };
        const ciphertext = projectRawAccountJsonKvCiphertext(target, targetValue);
        if (ciphertext !== null) accountScopedWrites.push({ kind: 'raw_kv', ciphertext });
        if (managed && row.task && !await validateTaskAccountEncryptionMigrationKeysInTx(params.tx, {
            accountId: params.accountId, row: row.task, toMode: params.toMode,
            ownerContentPublicKeyFingerprint: params.ownerContentPublicKeyFingerprint,
            targetRecipient: params.targetRecipient, recipientKeyEnvelopes: envelopes,
        })) return { status: 'migration_incomplete', check: "todos.managed-task-authority" };
    }
    if (await readAccountScopedTargetWritesRejectionInTx(params.tx, params.accountId, params.toMode, accountScopedWrites)) {
        return { status: 'invalid_content' };
    }

    const managedRows = rows.filter(row => row.task?.managed);
    const managedKeys = new Set(managedRows.map(row => row.key));
    const mutations = params.directive.items.filter(item => !managedKeys.has(item.key)).map((item) => ({
        key: item.key,
        version: item.expectedVersion,
        value: item.value,
    }));
    const result = mutations.length === 0 ? { success: true } : await (
        params.mutate
        ?? (async (values: KVMutation[]) =>
            await kvMutateAccountJsonKvEncryptionTransitionInTx(
                params.tx,
                { uid: params.accountId },
                values,
                params.fromMode,
                params.toMode,
            ))
    )(mutations);
    if (!result.success) {
        throw new AccountJsonKvEncryptionMigrationConflictError(`${params.namespace}.write-precondition`);
    }
    if (managedRows.length > 0) {
        const application = await applyUserKvMutationsInTx(params.tx, { uid: params.accountId }, managedRows.map(row => {
            const item = itemsByKey.get(row.key)!;
            return { key: item.key, version: item.expectedVersion, value: item.value };
        }));
        if (!application.success) throw new AccountJsonKvEncryptionMigrationConflictError("todos.managed-task-write");
        for (const row of managedRows) {
            const item = itemsByKey.get(row.key)!;
            const envelopes = 'recipientKeyEnvelopes' in item ? item.recipientKeyEnvelopes : undefined;
            await applyTaskAccountEncryptionMigrationKeysInTx(params.tx, row.task!, envelopes!);
        }
    }
    const managedTasks = new Set(managedRows.flatMap(row => row.task?.hasDiscussion ? [row.task.id] : []));
    return { status: "applied", ...(managedTasks.size ? { managedTasks } : {}) };
}
