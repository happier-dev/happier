import { describe, expect, it, vi } from "vitest";
import * as privacyKit from "privacy-kit";
import {
    readTaskAccountEncryptionInventoryInTx,
    applyTaskAccountEncryptionMigrationKeysInTx,
    matchTaskAccountEncryptionMigrationKeysInTx,
} from "./accountEncryptionMigration";


// test-policy-boundary: Supply the generated Prisma sentinel for a synthetic transaction with no active database.
vi.mock("@/storage/prisma", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/storage/prisma")>();
    return { ...actual, getActivePrismaRuntime: () => actual.prismaRuntime };
});

const enc = new TextEncoder();
const plainTaskBytes = (id: string) =>
    enc.encode(JSON.stringify({ t: "plain", v: { id, title: `Task ${id}`, done: false, createdAt: 1, updatedAt: 1 } }));

describe("W80 Corridor 1 — Todos migration perf cost contracts", () => {
    it.each([2, 20])("batches the recipient census for %i managed Tasks", async (taskCount) => {
        const accountId = "acc-owner";
        const recipientId = "acc-peer";
        const rows = Array.from({ length: taskCount }, (_, i) => ({
            id: `kv-${i}`,
            accountId,
            key: `todo.task-${i}`,
            value: plainTaskBytes(`task-${i}`),
            version: 1,
            _count: { grants: 1, keyEnvelopes: 0 },
            account: { encryptionMode: "plain", firstName: "Owner", lastName: null, username: "owner" },
            grants: [{
                principalKind: "account",
                accessLevel: "edit",
                accountId: recipientId,
                account: { id: recipientId, status: "active" },
                teamId: null,
                team: null,
                teamGroupId: null,
                teamGroup: null,
            }],
            keyEnvelopes: [],
        }));

        const counts = {
            userKVFindMany: 0,
            userKVFindFirst: 0,
            accountFindMany: 0,
            envelopeFindMany: 0,
            grantFindMany: 0,
        };

        const tx = {
            simpleCache: {
                findUnique: vi.fn(async () => ({ value: "srv_todo_migration_cost" })),
            },
            userKVStore: {
                findMany: vi.fn(async () => {
                    counts.userKVFindMany += 1;
                    return rows;
                }),
                findFirst: vi.fn(async (args: any) => {
                    counts.userKVFindFirst += 1;
                    const key = args?.where?.key;
                    return rows.find((r) => r.key === key) ?? null;
                }),
            },
            discussion: {
                findMany: vi.fn(async () => []),
            },
            account: {
                findMany: vi.fn(async () => {
                    counts.accountFindMany += 1;
                    return [
                        { id: accountId, publicKey: "aa".repeat(32), contentPublicKey: null, contentPublicKeySig: null, encryptionMode: "plain" },
                        { id: recipientId, publicKey: "bb".repeat(32), contentPublicKey: null, contentPublicKeySig: null, encryptionMode: "plain" },
                    ];
                }),
            },
            taskKeyEnvelope: {
                findMany: vi.fn(async () => {
                    counts.envelopeFindMany += 1;
                    return [];
                }),
            },
            taskGrant: {
                findMany: vi.fn(async () => {
                    counts.grantFindMany += 1;
                    return rows.map(({ id }) => ({ taskId: id, accountId: recipientId, teamId: null, teamGroupId: null }));
                }),
            },
        } as any;

        const inventory = await readTaskAccountEncryptionInventoryInTx(tx, accountId);
        expect(inventory.items).toHaveLength(taskCount);
        expect(inventory.items.every((item) => item.resource !== undefined)).toBe(true);
        expect(inventory.items.every((item) => item.audience?.accountIds.join() === recipientId)).toBe(true);
        // Cost contract: O(1) batched queries, zero per-task findFirst/account/envelope N+1.
        expect(counts.userKVFindFirst).toBe(0);
        expect(counts.userKVFindMany).toBeLessThanOrEqual(2);
        // Account readiness and current recipient admission each read the batch once.
        expect(counts.accountFindMany).toBeLessThanOrEqual(2);
        expect(counts.envelopeFindMany).toBeLessThanOrEqual(1);
        expect(counts.grantFindMany).toBe(1);
        expect(tx.simpleCache.findUnique.mock.calls.length).toBeLessThanOrEqual(1);
    });

    it("batches task key envelope writes with createMany instead of N serial upserts", async () => {
        const upsertCalls: any[] = [];
        const createManyCalls: any[] = [];
        const tx = {
            taskKeyEnvelope: {
                deleteMany: vi.fn(async () => ({ count: 0 })),
                upsert: vi.fn(async (args: any) => { upsertCalls.push(args); return {}; }),
                createMany: vi.fn(async (args: any) => { createManyCalls.push(args); return { count: args.data.length }; }),
            },
            userKVStore: {
                findMany: vi.fn(async () => []),
                findUnique: vi.fn(async () => null),
            },
            accountChange: { upsert: vi.fn(async () => ({})) },
            account: { update: vi.fn(async () => ({ seq: 1 })) },
        } as any;
        const envelopes = Array.from({ length: 8 }, (_, i) => ({
            recipientAccountId: `acc-${i}`,
            encryptedDataKey: privacyKit.encodeBase64(new Uint8Array([1, 2, 3, i])),
            recipientContentPublicKeyFingerprint: `fp-${i}`,
        }));
        await applyTaskAccountEncryptionMigrationKeysInTx(
            tx,
            { id: "kv-1", key: "todo.t1", value: new Uint8Array(), version: 1, managed: true, hasDiscussion: false },
            envelopes,
        );
        expect(createManyCalls.length).toBe(1);
        expect(upsertCalls.length).toBe(0);
    });

    it("narrows select on matchTaskAccountEncryptionMigrationKeysInTx envelope lookup", async () => {
        const findManyCalls: any[] = [];
        const keyBytes = new Uint8Array([1, 2, 3, 4]);
        const tx = {
            taskKeyEnvelope: {
                findMany: vi.fn(async (args: any) => {
                    findManyCalls.push(args);
                    return [{ recipientAccountId: "acc-1", encryptedDataKey: keyBytes, recipientContentPublicKeyFingerprint: "fp-1" }];
                }),
            },
        } as any;
        const ok = await matchTaskAccountEncryptionMigrationKeysInTx(
            tx,
            { id: "kv-1", key: "todo.t1", value: new Uint8Array(), version: 1, managed: true, hasDiscussion: false },
            [{ recipientAccountId: "acc-1", encryptedDataKey: privacyKit.encodeBase64(keyBytes), recipientContentPublicKeyFingerprint: "fp-1" }],
        );
        expect(ok).toBe(true);
        expect(findManyCalls[0]?.select).toEqual({
            recipientAccountId: true,
            encryptedDataKey: true,
            recipientContentPublicKeyFingerprint: true,
        });
    });
});
