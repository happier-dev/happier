import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";

import { applyEnvValues, restoreEnv, snapshotEnv } from "@/testkit/env";

// Replace only the persistence boundary with a real, isolated PostgreSQL client.
const boundary = vi.hoisted(() => ({ client: null as PrismaClient | null }));
vi.mock("@/storage/db", () => ({ db: new Proxy({}, {
    get: (_target, key) => {
        const client = boundary.client!;
        const value = Reflect.get(client, key);
        return typeof value === "function" ? value.bind(client) : value;
    },
}) }));

const databaseUrl = process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL;

// Many writers bump the same Account.seq row inside Serializable transactions, as
// markAccountChanged does for every message, draft autosave and pending-queue write.
describe.skipIf(!databaseUrl)("inTx on PostgreSQL under contention on one Account row", () => {
    const schema = `intx_contention_${randomUUID().replaceAll("-", "")}`;
    const url = new URL(databaseUrl ?? "postgresql://localhost/unused");
    url.searchParams.set("schema", schema);
    url.searchParams.set("connection_limit", "10");
    const client = new PrismaClient({ datasources: { db: { url: url.toString() } } });
    const envSnapshot = snapshotEnv();
    const writers = 40;

    beforeAll(async () => {
        boundary.client = client;
        await client.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
        await client.$executeRawUnsafe(`CREATE TABLE "${schema}"."Account" (
            id text PRIMARY KEY, seq integer NOT NULL DEFAULT 0, "updatedAt" timestamp NOT NULL DEFAULT now())`);
    });
    afterEach(() => restoreEnv(envSnapshot));
    afterAll(async () => {
        await client.$executeRawUnsafe(`DROP SCHEMA "${schema}" CASCADE`);
        await client.$disconnect();
    });

    async function burst(accountId: string, options: { writeLaneKey?: string } = {}) {
        const { inTx } = await import("@/storage/inTx");
        let attempts = 0;
        await client.$executeRawUnsafe(`INSERT INTO "${schema}"."Account" (id) VALUES ('${accountId}')`);
        const results = await Promise.allSettled(Array.from({ length: writers }, () => inTx(async (tx) => {
            attempts += 1;
            await tx.account.findUnique({ where: { id: accountId }, select: { seq: true } });
            // Stand-in for the other statements of a message write and the database round trips.
            await new Promise((resolve) => setTimeout(resolve, 20));
            await tx.account.updateMany({ where: { id: accountId }, data: { seq: { increment: 1 } } });
        }, options)));
        const rows = await client.$queryRawUnsafe<Array<{ seq: number }>>(
            `SELECT seq FROM "${schema}"."Account" WHERE id = '${accountId}'`,
        );
        return {
            failures: results.filter((r) => r.status === "rejected").map((r) => (r as PromiseRejectedResult).reason),
            seq: rows[0]!.seq,
            attempts,
        };
    }

    it("reproduces P2034 failures when conflicting writers are not retried", async () => {
        applyEnvValues({
            HAPPIER_DB_PROVIDER: undefined,
            HAPPY_DB_PROVIDER: undefined,
            HAPPIER_DB_TX_MAX_RETRIES: "0",
            HAPPIER_DB_TX_SERIALIZE_CONFLICT_RETRIES: "0",
        });
        const { failures, seq } = await burst("acct-no-retry");
        expect(failures.length).toBeGreaterThan(0);
        expect(failures.every((e) => e?.code === "P2034")).toBe(true);
        expect(seq).toBe(writers - failures.length);
    });

    it("commits every write when conflict retries run alone behind the retry gate", async () => {
        applyEnvValues({
            HAPPIER_DB_PROVIDER: undefined,
            HAPPY_DB_PROVIDER: undefined,
            HAPPIER_DB_TX_MAX_RETRIES: "1",
            HAPPIER_DB_TX_SERIALIZE_CONFLICT_RETRIES: undefined,
        });
        const { failures, seq } = await burst("acct-gated");
        expect(failures).toEqual([]);
        expect(seq).toBe(writers);

        const { transactionRetryGate } = await import("@/storage/transactionRetryGate");
        expect(transactionRetryGate.activeCount).toBe(0);
        expect(transactionRetryGate.waitingCount).toBe(0);
    });

    it("keeps a conflict retry from losing to writers without a lane key that arrive during it", async () => {
        applyEnvValues({
            HAPPIER_DB_PROVIDER: undefined,
            HAPPY_DB_PROVIDER: undefined,
            HAPPIER_DB_TX_MAX_RETRIES: "1",
            HAPPIER_DB_TX_SERIALIZE_CONFLICT_RETRIES: undefined,
        });
        const { inTx } = await import("@/storage/inTx");
        const { noteAccountRowWrite } = await import("@/storage/transactionRetryGate");
        const accountId = "acct-stream";
        await client.$executeRawUnsafe(`INSERT INTO "${schema}"."Account" (id) VALUES ('${accountId}')`);
        // Writers without a lane key (as the KV store) keep arriving while earlier ones conflict and retry.
        const results = await Promise.allSettled(Array.from({ length: writers }, async (_, index) => {
            await new Promise((resolve) => setTimeout(resolve, index * 5));
            await inTx(async (tx) => {
                await tx.account.findUnique({ where: { id: accountId }, select: { seq: true } });
                await new Promise((resolve) => setTimeout(resolve, 20));
                // Stand-in for markAccountChanged.
                noteAccountRowWrite(accountId);
                await tx.account.updateMany({ where: { id: accountId }, data: { seq: { increment: 1 } } });
            });
        }));
        const failures = results.filter((r) => r.status === "rejected").map((r) => (r as PromiseRejectedResult).reason);
        expect(failures).toEqual([]);
    });

    it("runs writers that share a write lane one after another, so none of them loses a conflict", async () => {
        applyEnvValues({
            HAPPIER_DB_PROVIDER: undefined,
            HAPPY_DB_PROVIDER: undefined,
            HAPPIER_DB_TX_MAX_RETRIES: "1",
            HAPPIER_DB_TX_SERIALIZE_CONFLICT_RETRIES: undefined,
        });
        const { failures, seq, attempts } = await burst("acct-lane", { writeLaneKey: "account:acct-lane" });
        expect(failures).toEqual([]);
        expect(seq).toBe(writers);
        // Each transaction body ran once: no writer was rolled back and retried.
        expect(attempts).toBe(writers);
    });

    it("lets a nested inTx inside a real transaction skip the lane its outer transaction holds", async () => {
        applyEnvValues({
            HAPPIER_DB_PROVIDER: undefined,
            HAPPY_DB_PROVIDER: undefined,
            HAPPIER_DB_TX_SERIALIZE_CONFLICT_RETRIES: undefined,
            HAPPIER_DB_TX_RETRY_GATE_MAX_WAIT_MS: "5000",
        });
        const { inTx } = await import("@/storage/inTx");
        const { transactionWriteLanes } = await import("@/storage/transactionRetryGate");
        const acquire = vi.spyOn(transactionWriteLanes, "acquire");
        const nested = await inTx(async () => await inTx(
            async (tx) => await tx.account.count(),
            { writeLaneKey: "account:acct-nested" },
        ), { writeLaneKey: "account:acct-nested" });
        expect(typeof nested).toBe("number");
        // Only the outer call takes the lane; a nested call queued behind it would wait out the cap.
        expect(acquire).toHaveBeenCalledTimes(1);
        acquire.mockRestore();
    });
});
