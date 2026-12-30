import { randomUUID } from "node:crypto";

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { runSessionSidechainMessageRetentionRule } from "@/app/retention/rules/sessionSidechainMessageRetentionRule";
import { db, initDbMysql, initDbPostgres } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { writeSessionTranscriptMessageInTx } from "@/app/session/sessionTranscriptWrite";

function resolveContractProvider(): "postgres" | "mysql" {
    const raw = (process.env.HAPPIER_DB_PROVIDER ?? process.env.HAPPY_DB_PROVIDER ?? "postgres")
        .toString()
        .trim()
        .toLowerCase();
    if (raw === "postgres" || raw === "postgresql") return "postgres";
    if (raw === "mysql") return "mysql";
    throw new Error(`Unsupported contract provider: ${raw}`);
}

/** Observe actual commits and interleave a real writer when a test needs one. */
function observeTransactions(hooks: {
    beforeFirst?: () => Promise<void>;
    afterCommit?: (transactionMs: number, index: number) => Promise<void> | void;
}): () => void {
    const original = db.$transaction;
    let transactions = 0;
    db.$transaction = (async (...args: Parameters<typeof original>) => {
        const index = transactions++;
        if (index === 0) await hooks.beforeFirst?.();
        const startedAt = performance.now();
        const result = await Reflect.apply(original, db, args);
        await hooks.afterCommit?.(performance.now() - startedAt, index);
        return result;
    }) as typeof original;
    return () => { db.$transaction = original; };
}

describe("session sidechain retention database contract", () => {
    const provider = resolveContractProvider();
    const expired = new Date("2025-01-01T00:00:00.000Z");
    const cutoff = new Date("2026-01-01T00:00:00.000Z");
    const arrivedDuringSweep = new Date("2027-01-01T00:00:00.000Z");
    let connected = false;
    let restoreTransaction: (() => void) | undefined;
    let previousStoragePolicy: string | undefined;

    beforeAll(async () => {
        if (!process.env.DATABASE_URL) throw new Error("Missing DATABASE_URL");
        previousStoragePolicy = process.env.HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY;
        process.env.HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY = "optional";
        if (provider === "mysql") await initDbMysql();
        else initDbPostgres();
        await db.$connect();
        connected = true;
    });

    afterEach(() => {
        restoreTransaction?.();
        restoreTransaction = undefined;
    });

    afterAll(async () => {
        if (previousStoragePolicy === undefined) {
            delete process.env.HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY;
        } else {
            process.env.HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY = previousStoragePolicy;
        }
        if (connected) await db.$disconnect();
    });

    async function seedSidechain(size: number, text = "expired") {
        const account = await db.account.create({
            data: { publicKey: `sidechain-retention-${randomUUID()}`, encryptionMode: "plain" },
            select: { id: true },
        });
        const session = await db.session.create({
            data: {
                tag: `sidechain-retention-${randomUUID()}`,
                accountId: account.id,
                metadata: "{}",
                encryptionMode: "plain",
                currentStorageState: "hosted",
                seq: size,
            },
            select: { id: true },
        });
        const cursor = { sessionId: session.id, sidechainId: `sidechain-${randomUUID()}` };
        for (let offset = 0; offset < size; offset += 500) {
            await db.sessionMessage.createMany({
                data: Array.from({ length: Math.min(500, size - offset) }, (_, index) => ({
                    ...cursor,
                    seq: offset + index + 1,
                    createdAt: expired,
                    content: { t: "plain" as const, v: { text } },
                })),
            });
        }
        return cursor;
    }

    function sweep(cursor: Awaited<ReturnType<typeof seedSidechain>>, limit: number, batchSize: number, dryRun = false) {
        return runSessionSidechainMessageRetentionRule({
            cutoff,
            batchSize,
            dryRun,
            maxDeletesPerRulePerRun: limit,
            maxCandidatesPerRulePerRun: 1,
            startCursor: { sessionId: cursor.sessionId, sidechainId: "" },
            persistCursor: false,
        });
    }

    function appendMessage(cursor: Awaited<ReturnType<typeof seedSidechain>>, seq: number) {
        return async () => {
            const result = await inTx(tx => writeSessionTranscriptMessageInTx(tx, {
                ...cursor,
                writeAuthority: "hosted",
                sessionEncryptionMode: "plain",
                storagePolicy: "optional",
                localId: "live-append",
                messageRole: "agent",
                createdAt: arrivedDuringSweep,
                content: { t: "plain", v: { text: "arrived-during-sweep" } },
            }), { isolationLevel: "ReadCommitted" });
            expect(result).toMatchObject({ ok: true, message: { seq } });
        };
    }

    it.each(["before", "after"] as const)("keeps the transcript coherent when the writer commits %s retention's decision", async order => {
        const cursor = await seedSidechain(3);
        const append = appendMessage(cursor, 4);
        restoreTransaction = observeTransactions(order === "before"
            ? { beforeFirst: append }
            : { afterCommit: async (_duration, index) => { if (index === 0) await append(); } });

        const result = await sweep(cursor, 10, 1);
        expect(result.deleted).toBe(order === "before" ? 0 : 3);
        const remaining = await db.sessionMessage.findMany({
            where: cursor,
            orderBy: { seq: "asc" },
            select: { seq: true },
        });
        expect(remaining.map(row => row.seq)).toEqual(order === "before" ? [1, 2, 3, 4] : [4]);
    });

    it("previews and deletes a large sidechain in bounded oldest-first portions", async () => {
        const size = 10_003;
        const limit = size - 1;
        const cursor = await seedSidechain(size, "x".repeat(1_000));
        await expect(sweep(cursor, limit, 500, true)).resolves.toMatchObject({ deleted: limit });
        await expect(db.sessionMessage.count({ where: cursor })).resolves.toBe(size);

        // The Docker contract owns this MySQL instance and its statement history.
        const measureDeletes = provider === "mysql" && Boolean(process.env.HAPPIER_DB_CONTRACT_CONTAINER_ID);
        if (measureDeletes) {
            await db.$executeRaw`UPDATE performance_schema.setup_consumers SET ENABLED = 'YES'
                WHERE NAME IN ('events_statements_current', 'events_statements_history_long')`;
            await db.$executeRaw`TRUNCATE TABLE performance_schema.events_statements_history_long`;
        }
        const remainingAfterCommit: number[] = [];
        const transactionMs: number[] = [];
        restoreTransaction = observeTransactions({ afterCommit: async duration => {
            transactionMs.push(duration);
            remainingAfterCommit.push(await db.sessionMessage.count({ where: cursor }));
        } });
        await expect(sweep(cursor, limit, 500)).resolves.toMatchObject({ deleted: limit, stopReason: "row_budget" });
        expect(remainingAfterCommit).toEqual(provider === "mysql" ? [5_003, 3, 1] : [3, 1]);
        await expect(db.sessionMessage.findMany({ where: cursor, select: { seq: true } })).resolves.toEqual([{ seq: size }]);
        if (measureDeletes) {
            const deletes = await db.$queryRaw<Array<{ examined: bigint; deleted: bigint }>>`
                SELECT ROWS_EXAMINED AS examined, ROWS_AFFECTED AS deleted
                FROM performance_schema.events_statements_history_long
                WHERE CURRENT_SCHEMA = DATABASE() AND ROWS_AFFECTED > 0`;
            expect(deletes.reduce((total, row) => total + Number(row.deleted), 0)).toBe(limit);
            // Compare total work so a chunk encountering deleted index entries can vary.
            expect(deletes.reduce((total, row) => total + Number(row.examined), 0)).toBeLessThanOrEqual(2 * limit);
        }
        console.info(`sidechain-retention ${provider} ${size} rows: longest transaction ${Math.max(...transactionMs).toFixed(1)} ms`);
    }, 60_000);

    it("keeps the remaining portion when a real writer appends between transactions", async () => {
        const size = 10_003;
        const cursor = await seedSidechain(size);
        const append = appendMessage(cursor, size + 1);
        restoreTransaction = observeTransactions({
            afterCommit: async (_duration, index) => { if (index === 0) await append(); },
        });

        const firstPortion = provider === "mysql" ? 5_000 : 10_000;
        await expect(sweep(cursor, 20_000, 500)).resolves.toMatchObject({ deleted: firstPortion });
        await expect(db.sessionMessage.findMany({
            where: cursor, orderBy: { seq: "asc" }, select: { seq: true },
        })).resolves.toEqual(Array.from({ length: size + 1 - firstPortion }, (_, index) => ({ seq: firstPortion + index + 1 })));
    }, 60_000);
});
