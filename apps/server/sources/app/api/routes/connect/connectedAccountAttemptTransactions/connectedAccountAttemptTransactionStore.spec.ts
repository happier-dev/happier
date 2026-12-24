import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { installDbModuleMock } from "@/app/api/testkit/dbMocks";
import { initEncrypt } from "@/modules/encrypt";

const transaction = vi.fn();
// Database transaction boundary mock only; store logic runs unmocked.
installDbModuleMock({ db: { $transaction: transaction } });

const {
    createConnectedAccountAttemptTransaction,
    listPendingConnectedAccountAttemptTransactions,
} = await import("./connectedAccountAttemptTransactionStore");

describe("listPendingConnectedAccountAttemptTransactions cost contract", () => {
    beforeAll(async () => {
        process.env.HANDY_MASTER_SECRET = "test-master-secret-for-attempt-store-spec";
        await initEncrypt();
    });
    afterEach(() => {
        transaction.mockReset();
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
    });

    it("uses a RepeatableRead snapshot and parses each stored row once", async () => {
        vi.stubEnv("HAPPIER_DB_PROVIDER", "postgres");
        const stored = new Map<string, { key: string; value: string; expiresAt: Date }>();
        const isolationLevels: unknown[] = [];
        transaction.mockImplementation(async (callback, options) => {
            isolationLevels.push(options?.isolationLevel);
            return callback({
                $queryRaw: async () => [{ statement_timeout: "0" }],
                $executeRaw: async () => 0,
                $executeRawUnsafe: async () => 0,
                $queryRawUnsafe: async () => [{ id: "acct-1" }],
                account: {
                    findUnique: async () => ({
                        encryptionMode: "plain",
                        publicKey: null,
                        contentPublicKey: null,
                        contentPublicKeySig: null,
                    }),
                },
                repeatKey: {
                    create: async ({ data }: { data: { key: string; value: string; expiresAt: Date } }) => {
                        stored.set(data.key, data);
                        return data;
                    },
                    findUnique: async ({ where }: { where: { key: string } }) => stored.get(where.key) ?? null,
                    findMany: async () => [...stored.values()],
                },
            });
        });

        const nowMs = Date.now();
        for (const attemptId of ["attempt-1", "attempt-2"]) {
            const created = await createConnectedAccountAttemptTransaction({
                accountId: "acct-1",
                kind: "oauth",
                attemptId,
                content: { t: "plain", v: { state: "ok" } },
                expiresAtMs: nowMs + 60_000,
                nowMs,
                scope: {
                    machineId: "machine-a",
                    service: { pluginId: "acme.accounts", localId: "work" },
                    modeId: "oauth",
                    intent: "connect",
                    phase: "awaitingOAuth",
                    createdAtMs: nowMs,
                },
            });
            expect(created.status).toBe("ok");
        }

        isolationLevels.length = 0;
        const parseSpy = vi.spyOn(JSON, "parse");
        const result = await listPendingConnectedAccountAttemptTransactions({
            accountId: "acct-1",
            machineId: "machine-a",
            service: { pluginId: "acme.accounts", localId: "work" },
            nowMs,
        });

        expect(result.status).toBe("ok");
        if (result.status === "ok") {
            expect(result.attempts).toHaveLength(2);
        }
        const storedValues = new Set([...stored.values()].map(row => row.value));
        const outerRowParses = parseSpy.mock.calls.filter(([arg]) => typeof arg === "string" && storedValues.has(arg));
        expect(isolationLevels).toEqual(["RepeatableRead"]);
        expect(outerRowParses).toHaveLength(2);
    });
});
