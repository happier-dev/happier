import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { performance } from "node:perf_hooks";

import { eventRouter } from "@/app/events/eventRouter";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";
import {
    applyUserKvMutationsInTx,
    kvMutate,
    readUserKvMutationConflict,
    UserKvMutationConflictError,
} from "./kvMutate";

describe("applyUserKvMutationsInTx batched CAS update cost & correctness (SQLite)", () => {
    let harness: LightSqliteHarness;
    const socketEmit = vi.fn<(event: string, payload: unknown) => void>();

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-kv-batch-cas-",
            initAuth: false,
            initEncrypt: false,
            initFiles: false,
            env: { HAPPIER_SQL_TELEMETRY: "1", HAPPIER_SQL_TELEMETRY_FINGERPRINTS: "1" },
        });
    }, 180_000);

    afterAll(async () => {
        eventRouter.clearIo();
        await harness?.close();
    });

    beforeEach(() => {
        harness.resetEnv();
        socketEmit.mockClear();
        eventRouter.setIo({ to: () => ({ emit: socketEmit }) } as unknown as Parameters<typeof eventRouter.setIo>[0]);
    });

    afterEach(async () => {
        eventRouter.clearIo();
        await harness.resetDbTables([
            () => db.accountChange.deleteMany(),
            () => db.userKVStore.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    it("batches N=200 distinct uniform-version and mixed-version CAS updates in <=8 SQL with binary/null/updatedAt fidelity", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const foreign = await db.account.create({ data: { encryptionMode: "plain" } });
        const count = 200;
        const keys = Array.from({ length: count }, (_, i) => `k.${String(i).padStart(4, "0")}`);
        const oldUpdatedAt = new Date(Date.now() - 60_000);

        await db.userKVStore.createMany({
            data: [
                ...keys.map((key, i) => ({
                    accountId: account.id,
                    key,
                    value: Buffer.from(`before-${i}`, "utf8"),
                    version: 0,
                    updatedAt: oldUpdatedAt,
                })),
                {
                    accountId: foreign.id,
                    key: keys[0]!,
                    value: Buffer.from("foreign-secret", "utf8"),
                    version: 0,
                    updatedAt: oldUpdatedAt,
                },
            ],
        });

        // 1. Uniform-version N=200 update in reversed request order, mixing binary non-UTF8 bytes and null tombstones.
        const uniformMutations = [...keys].reverse().map((key, idx) => ({
            key,
            value: idx % 5 === 0
                ? null
                : Buffer.from([0x00, 0xff, 0x7f, idx & 0xff, (idx >> 8) & 0xff]).toString("base64"),
            version: 0,
        }));

        const beforeUniform = Date.now();
        const t0 = performance.now();
        const uniformMeasured = await captureSqlTelemetry(() =>
            inTx(tx => applyUserKvMutationsInTx(tx, { uid: account.id }, uniformMutations)),
        );
        const uniformMs = performance.now() - t0;

        console.info("W37B_KV_UNIFORM_200", JSON.stringify({
            sql: uniformMeasured.summary?.sqlCount,
            orm: uniformMeasured.summary?.ormCount,
            tx: uniformMeasured.summary?.txCount,
            ms: Number(uniformMs.toFixed(2)),
        }));

        expect(uniformMeasured.result.success).toBe(true);
        if (uniformMeasured.result.success) {
            expect(uniformMeasured.result.results).toEqual(
                uniformMutations.map(m => ({ key: m.key, version: 1 })),
            );
            expect(uniformMeasured.result.changes).toEqual(
                uniformMutations.map(m => ({ key: m.key, value: m.value, version: 1 })),
            );
        }
        expect(uniformMeasured.summary?.sqlCount).toBeLessThanOrEqual(8);

        // Verify persisted bytes, nulls, versions, updatedAt, and foreign account isolation.
        const persistedUniform = await db.userKVStore.findMany({ where: { accountId: account.id } });
        const byKey = new Map(persistedUniform.map(row => [row.key, row]));
        expect(persistedUniform).toHaveLength(count);
        for (const mutation of uniformMutations) {
            const row = byKey.get(mutation.key)!;
            expect(row.version).toBe(1);
            expect(row.updatedAt.getTime()).toBeGreaterThanOrEqual(beforeUniform - 1_000);
            if (mutation.value === null) {
                expect(row.value).toBeNull();
            } else {
                expect(Buffer.from(row.value!)).toEqual(Buffer.from(mutation.value, "base64"));
            }
        }
        const foreignRow = await db.userKVStore.findUniqueOrThrow({
            where: { accountId_key: { accountId: foreign.id, key: keys[0]! } },
        });
        expect(foreignRow.version).toBe(0);
        expect(Buffer.from(foreignRow.value!).toString("utf8")).toBe("foreign-secret");

        // 2. Mixed-version N=200 update: give keys distinct starting versions (1, 2, 3, 4).
        for (let v = 2; v <= 4; v++) {
            const subset = keys.filter((_, i) => (i % 4) + 1 === v);
            await db.userKVStore.updateMany({
                where: { accountId: account.id, key: { in: subset } },
                data: { version: v },
            });
        }
        const mixedMutations = keys.map((key, i) => ({
            key,
            value: i % 3 === 0 ? null : Buffer.from(`mixed-${i}`, "utf8").toString("base64"),
            version: (i % 4) + 1,
        }));

        const t1 = performance.now();
        const mixedMeasured = await captureSqlTelemetry(() =>
            inTx(tx => applyUserKvMutationsInTx(tx, { uid: account.id }, mixedMutations)),
        );
        const mixedMs = performance.now() - t1;

        console.info("W37B_KV_MIXED_200", JSON.stringify({
            sql: mixedMeasured.summary?.sqlCount,
            orm: mixedMeasured.summary?.ormCount,
            tx: mixedMeasured.summary?.txCount,
            ms: Number(mixedMs.toFixed(2)),
        }));

        expect(mixedMeasured.result.success).toBe(true);
        if (mixedMeasured.result.success) {
            expect(mixedMeasured.result.results).toEqual(
                mixedMutations.map(m => ({ key: m.key, version: m.version + 1 })),
            );
        }
        expect(mixedMeasured.summary?.sqlCount).toBeLessThanOrEqual(8);

        // Also verify all-null delete chunk works portably.
        const allNullDeleteMutations = keys.slice(0, 10).map((key, i) => ({
            key,
            value: null,
            version: (i % 4) + 2,
        }));
        const allNullRes = await kvMutate({ uid: account.id }, allNullDeleteMutations);
        expect(allNullRes).toEqual({
            success: true,
            results: allNullDeleteMutations.map(m => ({ key: m.key, version: m.version + 1 })),
        });
        for (const mutation of allNullDeleteMutations) {
            const row = await db.userKVStore.findUniqueOrThrow({
                where: { accountId_key: { accountId: account.id, key: mutation.key } },
            });
            expect(row.value).toBeNull();
            expect(row.version).toBe(mutation.version + 1);
        }
    });

    it("preserves mixed create/update/duplicate-key batches and exact request ordering", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        await db.userKVStore.createMany({
            data: [
                { accountId: account.id, key: "b.existing-1", value: Buffer.from("e1"), version: 2 },
                { accountId: account.id, key: "c.existing-2", value: Buffer.from("e2"), version: 5 },
                { accountId: account.id, key: "d.dup", value: Buffer.from("dup0"), version: 3 },
                { accountId: account.id, key: "f.existing-3", value: Buffer.from("e3"), version: 1 },
            ],
        });

        const mutations = [
            { key: "d.dup", value: Buffer.from("dup-first").toString("base64"), version: 3 },
            { key: "e.new-2", value: Buffer.from("n2").toString("base64"), version: -1 },
            { key: "c.existing-2", value: null, version: 5 },
            { key: "a.new-1", value: Buffer.from("n1").toString("base64"), version: -1 },
            { key: "b.existing-1", value: Buffer.from("e1-next").toString("base64"), version: 2 },
            { key: "d.dup", value: Buffer.from("dup-last").toString("base64"), version: 3 },
            { key: "f.existing-3", value: Buffer.from("e3-next").toString("base64"), version: 1 },
        ];

        const outcome = await kvMutate({ uid: account.id }, mutations);
        expect(outcome).toEqual({
            success: true,
            results: [
                { key: "d.dup", version: 4 },
                { key: "e.new-2", version: 0 },
                { key: "c.existing-2", version: 6 },
                { key: "a.new-1", version: 0 },
                { key: "b.existing-1", version: 3 },
                { key: "d.dup", version: 4 },
                { key: "f.existing-3", version: 2 },
            ],
        });

        const dupRow = await db.userKVStore.findUniqueOrThrow({
            where: { accountId_key: { accountId: account.id, key: "d.dup" } },
        });
        expect(dupRow.version).toBe(4);
        expect(Buffer.from(dupRow.value!).toString("utf8")).toBe("dup-last");

        const deletedRow = await db.userKVStore.findUniqueOrThrow({
            where: { accountId_key: { accountId: account.id, key: "c.existing-2" } },
        });
        expect(deletedRow.version).toBe(6);
        expect(deletedRow.value).toBeNull();
    });

    it("rolls back the entire batch on late CAS conflict and reports the exact conflicting key", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const keys = Array.from({ length: 10 }, (_, i) => `race.${String(i).padStart(2, "0")}`);
        await db.userKVStore.createMany({
            data: keys.map(key => ({
                accountId: account.id,
                key,
                value: Buffer.from(`orig-${key}`, "utf8"),
                version: 1,
            })),
        });

        const targetKey = "race.06";
        const peerValue = Buffer.from("peer-winner", "utf8");
        let caughtError: unknown = null;

        // Mutate targetKey after pre-read (inside validate callback) to force a late CAS miss on the batched UPDATE.
        try {
            await inTx(tx => applyUserKvMutationsInTx(
                tx,
                { uid: account.id },
                keys.map(key => ({ key, value: Buffer.from(`mine-${key}`, "utf8").toString("base64"), version: 1 })),
                async (mutation) => {
                    if (mutation.key === targetKey) {
                        await tx.userKVStore.updateMany({
                            where: { accountId: account.id, key: targetKey },
                            data: { version: 2, value: peerValue },
                        });
                    }
                },
            ));
        } catch (error) {
            caughtError = error;
        }

        expect(caughtError).toBeInstanceOf(UserKvMutationConflictError);

        // Transaction rolled back completely: all 10 rows remain at version 1 with original values.
        const afterRollback = await db.userKVStore.findMany({ where: { accountId: account.id }, orderBy: { key: "asc" } });
        expect(afterRollback.every(row => row.version === 1 && Buffer.from(row.value!).toString("utf8") === `orig-${row.key}`)).toBe(true);

        // Now simulate the committed peer update to targetKey and verify readUserKvMutationConflict identifies race.06 (not race.00!).
        await db.userKVStore.updateMany({
            where: { accountId: account.id, key: targetKey },
            data: { version: 2, value: peerValue },
        });
        const validatedKeys: string[] = [];
        const resolved = await readUserKvMutationConflict(caughtError, current => {
            validatedKeys.push(current.key);
        });
        expect(resolved).toEqual({
            key: targetKey,
            error: "version-mismatch",
            version: 2,
            value: peerValue.toString("base64"),
        });
        expect(validatedKeys).toEqual([targetKey]);

        // Also verify when peer physically deleted targetKey: reports exact key with version -1, value null.
        await db.userKVStore.deleteMany({ where: { accountId: account.id, key: targetKey } });
        const deletedResolved = await readUserKvMutationConflict(caughtError);
        expect(deletedResolved).toEqual({
            key: targetKey,
            error: "version-mismatch",
            version: -1,
            value: null,
        });
    });
});
