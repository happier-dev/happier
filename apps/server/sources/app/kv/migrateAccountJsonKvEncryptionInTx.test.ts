import { describe, expect, it, vi } from "vitest";
import { AccountEncryptionMigrateTodosDirectiveSchema } from '@happier-dev/protocol/account/encryptionMigrate';
import { TODO_LABEL_CATALOG_KEY_V1 } from '@happier-dev/protocol/todos/todoLabelColoursV1';
import { readTaskAccountEncryptionInventoryInTx } from '@/app/todos/accountEncryptionMigration';

import {
    matchAccountJsonKvEncryptionMigrationPostStateInTx,
    migrateAccountJsonKvEncryptionInTx,
    AccountJsonKvEncryptionMigrationConflictError,
} from "./migrateAccountJsonKvEncryptionInTx";

describe("migrateAccountJsonKvEncryptionInTx", () => {
    // Prisma rows include the grant census even for unmanaged private Todos.
    const privateTaskRowMetadata = { id: 'task-index', _count: { grants: 0, keyEnvelopes: 0 } };
    it('requires the saved palette in both conversion inventories and committed replays', async () => {
        const key = TODO_LABEL_CATALOG_KEY_V1;
        const plain = { t: 'plain', v: { v: 1, colors: { bug: 'success' } } };
        const encrypted = { t: 'encrypted', c: 'retained-palette-ciphertext' };
        const bytes = (value: unknown) => Buffer.from(JSON.stringify(value));
        const row = { ...privateTaskRowMetadata, key, version: 3, value: bytes(plain) };
        // Apply the owner query's selector to a database containing only the palette.
        type Where = { key?: string | { startsWith?: string; in?: readonly string[] }; OR?: readonly Where[] };
        const tx = {
            userKVStore: { findMany: vi.fn(async ({ where }: { where: Where }) => {
                const matches = (filter: Where): boolean =>
                    (typeof filter.key === 'string' ? filter.key === key
                        : (!filter.key?.startsWith || key.startsWith(filter.key.startsWith))
                            && (!filter.key?.in || filter.key.in.includes(key)))
                    && (!filter.OR || filter.OR.some(matches));
                return matches(where) ? [row] : [];
            }) },
            discussion: { findMany: vi.fn(async () => []) },
        } as unknown as Parameters<typeof migrateAccountJsonKvEncryptionInTx>[0]['tx'];

        for (const [fromMode, toMode, source, target] of [
            ['plain', 'e2ee', plain, encrypted],
            ['e2ee', 'plain', encrypted, plain],
        ] as const) {
            row.value = bytes(source);
            const params = { tx, accountId: 'account-1', namespace: 'todo' as const, fromMode, toMode };
            await expect(readTaskAccountEncryptionInventoryInTx(tx, params.accountId)).resolves.toEqual({
                items: [{ key, version: row.version, value: row.value.toString('base64') }],
            });
            await expect(migrateAccountJsonKvEncryptionInTx({ ...params, directive: { action: 'assert_empty' } }))
                .resolves.toEqual({ status: 'not_empty' });
            const directive = AccountEncryptionMigrateTodosDirectiveSchema.parse({
                action: 'migrate', items: [{ key, expectedVersion: row.version, value: bytes(target).toString('base64') }],
            });
            row.version += 1;
            row.value = bytes(target);
            await expect(matchAccountJsonKvEncryptionMigrationPostStateInTx({ ...params, directive }))
                .resolves.toEqual({ status: 'matched' });
        }
    });

    it('requires every active workspace row while ignoring tombstones and matches exact replay without writes', async () => {
        const key = 'workspace:tabs:v1';
        const value = new TextEncoder().encode(JSON.stringify({ t: 'plain', v: { v: 1, tabsById: {}, order: [], pairs: [] } }));
        // Prisma is the boundary: exercise the real census and replay owners.
        const tx = { userKVStore: { findMany: vi.fn(async () => [
            { key, version: 5, value },
            { key: 'workspace:handoff-tabs:v1:deleted:window', version: 9, value: null },
        ]), update: vi.fn() } } as unknown as Parameters<typeof migrateAccountJsonKvEncryptionInTx>[0]['tx'];
        const params = { tx, accountId: 'account-1', namespace: 'workspace' as const, fromMode: 'e2ee' as const, toMode: 'plain' as const };
        await expect(migrateAccountJsonKvEncryptionInTx({ ...params, directive: { action: 'assert_empty' } })).resolves.toEqual({ status: 'not_empty' });
        await expect(migrateAccountJsonKvEncryptionInTx({ ...params, directive: { action: 'migrate', items: [] } })).resolves.toMatchObject({ status: 'migration_incomplete' });
        const item = { key, expectedVersion: 4, value: Buffer.from(value).toString('base64') };
        await expect(matchAccountJsonKvEncryptionMigrationPostStateInTx({ ...params, directive: { action: 'migrate', items: [item] } })).resolves.toEqual({ status: 'matched' });
        await expect(matchAccountJsonKvEncryptionMigrationPostStateInTx({ ...params, directive: { action: 'migrate', items: [{ ...item, expectedVersion: 3 }] } })).resolves.toEqual({ status: 'mismatch' });
        expect(tx.userKVStore.update).not.toHaveBeenCalled();
    });
    it("rejects a foreign or incomplete Todo inventory before mutation", async () => {
        const mutate = vi.fn();
        await expect(migrateAccountJsonKvEncryptionInTx({
            tx: {
                userKVStore: {
                    findMany: vi.fn(async () => [{
                        ...privateTaskRowMetadata,
                        key: "todo.index",
                        version: 2,
                        value: new TextEncoder().encode(
                            "released-ciphertext",
                        ),
                    }]),
                },
            } as any,
            accountId: "account-1",
            namespace: "todo",
            fromMode: "e2ee",
            toMode: "plain",
            directive: {
                action: "migrate",
                items: [{
                    key: "todo.other",
                    expectedVersion: 2,
                    value: "value",
                }],
            },
            mutate,
        })).resolves.toMatchObject({ status: "migration_incomplete" });
        expect(mutate).not.toHaveBeenCalled();
    });

    it("delegates an exact plain replacement to the canonical KV mutation owner", async () => {
        const plainValue = Buffer.from(
            JSON.stringify({ t: "plain", v: { undoneOrder: [] } }),
            "utf8",
        ).toString("base64");
        const mutate = vi.fn(async () => ({
            success: true as const,
            results: [{ key: "todo.index", version: 3 }],
        }));

        await expect(migrateAccountJsonKvEncryptionInTx({
            tx: {
                userKVStore: {
                    findMany: vi.fn(async () => [{
                        ...privateTaskRowMetadata,
                        key: "todo.index",
                        version: 2,
                        value: new TextEncoder().encode(
                            "released-ciphertext",
                        ),
                    }]),
                },
            } as any,
            accountId: "account-1",
            namespace: "todo",
            fromMode: "e2ee",
            toMode: "plain",
            directive: {
                action: "migrate",
                items: [{
                    key: "todo.index",
                    expectedVersion: 2,
                    value: plainValue,
                }],
            },
            mutate,
        })).resolves.toEqual({ status: "applied" });

        expect(mutate).toHaveBeenCalledWith([{
            key: "todo.index",
            version: 2,
            value: plainValue,
        }]);
    });

    it("refuses a transition inventory whose persisted Todo mode does not match fromMode", async () => {
        const plainValue = Buffer.from(
            JSON.stringify({ t: "plain", v: { undoneOrder: [] } }),
            "utf8",
        ).toString("base64");
        const mutate = vi.fn();

        await expect(migrateAccountJsonKvEncryptionInTx({
            tx: {
                userKVStore: {
                    findMany: vi.fn(async () => [{
                        ...privateTaskRowMetadata,
                        key: "todo.index",
                        version: 2,
                        value: Buffer.from(plainValue, "base64"),
                    }]),
                },
            } as any,
            accountId: "account-1",
            namespace: "todo",
            fromMode: "e2ee",
            toMode: "plain",
            directive: {
                action: "migrate",
                items: [{
                    key: "todo.index",
                    expectedVersion: 2,
                    value: plainValue,
                }],
            },
            mutate,
        })).resolves.toEqual({ status: "invalid_content" });
        expect(mutate).not.toHaveBeenCalled();
    });

    it("reports a stale Todo CAS as an Account migration conflict", async () => {
        const plainValue = Buffer.from(
            JSON.stringify({ t: "plain", v: { undoneOrder: [] } }),
            "utf8",
        ).toString("base64");
        const updateMany = vi.fn();

        await expect(migrateAccountJsonKvEncryptionInTx({
            tx: {
                userKVStore: {
                    findMany: vi.fn()
                    .mockResolvedValueOnce([{
                        ...privateTaskRowMetadata,
                        key: "todo.index",
                        version: 2,
                        value: new TextEncoder().encode("released-ciphertext"),
                    }])
                    .mockResolvedValueOnce([{
                        ...privateTaskRowMetadata,
                        key: "todo.index",
                        version: 3,
                        value: new TextEncoder().encode("concurrent-ciphertext"),
                    }]),
                    updateMany,
                },
            } as any,
            accountId: "account-1",
            namespace: "todo",
            fromMode: "e2ee",
            toMode: "plain",
            directive: {
                action: "migrate",
                items: [{
                    key: "todo.index",
                    expectedVersion: 2,
                    value: plainValue,
                }],
            },
        })).rejects.toBeInstanceOf(
            AccountJsonKvEncryptionMigrationConflictError,
        );
        expect(updateMany).not.toHaveBeenCalled();
    });

    it("matches exact decoded Todo post-state and rejects version/set drift read-only", async () => {
        const valueBytes = new TextEncoder().encode(
            JSON.stringify({ t: "plain", v: { undoneOrder: [] } }),
        );
        const item = {
            key: "todo.index",
            expectedVersion: 2,
            value: Buffer.from(valueBytes).toString("base64"),
        } as const;
        const findMany = vi.fn(async () => [{
            ...privateTaskRowMetadata,
            key: item.key,
            version: item.expectedVersion + 1,
            value: valueBytes,
        }]);
        const tx = {
            userKVStore: {
                findMany,
                update: vi.fn(),
            },
            accountChange: { upsert: vi.fn() },
        } as any;

        await expect(
            matchAccountJsonKvEncryptionMigrationPostStateInTx({
                tx,
                accountId: "account-1",
            namespace: "todo",
                toMode: "plain",
                directive: { action: "migrate", items: [item] },
            }),
        ).resolves.toEqual({ status: "matched" });

        findMany.mockResolvedValueOnce([{
            ...privateTaskRowMetadata,
            key: item.key,
            version: item.expectedVersion + 2,
            value: valueBytes,
        }]);
        await expect(
            matchAccountJsonKvEncryptionMigrationPostStateInTx({
                tx,
                accountId: "account-1",
            namespace: "todo",
                toMode: "plain",
                directive: { action: "migrate", items: [item] },
            }),
        ).resolves.toEqual({ status: "mismatch" });

        findMany.mockResolvedValueOnce([]);
        await expect(
            matchAccountJsonKvEncryptionMigrationPostStateInTx({
                tx,
                accountId: "account-1",
            namespace: "todo",
                toMode: "plain",
                directive: { action: "assert_empty" },
            }),
        ).resolves.toEqual({ status: "matched" });
        expect(tx.userKVStore.update).not.toHaveBeenCalled();
        expect(tx.accountChange.upsert).not.toHaveBeenCalled();
    });
});
