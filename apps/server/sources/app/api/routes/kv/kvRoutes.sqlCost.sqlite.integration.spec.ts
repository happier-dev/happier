import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as privacyKit from "privacy-kit";
import { CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION } from "@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1";

import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { captureAccountStoredContentCompatibilityForHttpRequest } from "@/app/clientCompatibility/accountStoredContentCompatibility";
import { eventRouter } from "@/app/events/eventRouter";
import { readUserKvMutationConflict, UserKvMutationConflictError } from "@/app/kv/kvMutate";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";
import { withAuthenticatedTestApp } from "../../testkit/sqliteFastify";
import { kvRoutes } from "./kvRoutes";

const CURRENT_HEADERS = {
    "x-happier-account-stored-content-protocol": String(CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION),
} as const;

function encodePlainEnvelope(value: unknown): string {
    return Buffer.from(JSON.stringify({ t: "plain", v: value }), "utf8").toString("base64");
}

describe("KV routes SQL & decode cost contracts (SQLite)", () => {
    let harness: LightSqliteHarness;
    const emitUpdate = vi.fn();

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-kv-sql-cost-",
            initAuth: false,
            initEncrypt: false,
            initFiles: false,
            env: { HAPPIER_SQL_TELEMETRY: "1" },
        });
    }, 180_000);

    afterAll(async () => {
        eventRouter.clearIo();
        await harness?.close();
    });

    beforeEach(() => {
        vi.clearAllMocks();
        eventRouter.setIo({ to: () => ({ emit: emitUpdate }) } as unknown as Parameters<typeof eventRouter.setIo>[0]);
    });

    afterEach(async () => {
        eventRouter.clearIo();
        await harness.resetDbTables([
            () => db.accountChange.deleteMany(),
            () => db.userKVStore.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    async function withKvApp(run: Parameters<typeof withAuthenticatedTestApp>[1]) {
        await withAuthenticatedTestApp((app) => {
            app.addHook("preHandler", async (request: Parameters<typeof captureAccountStoredContentCompatibilityForHttpRequest>[0]) => {
                captureAccountStoredContentCompatibilityForHttpRequest(request);
            });
            kvRoutes(app);
        }, run);
    }

    it("batches multi-key POST /v1/kv creates in O(1) SQL statements instead of N per-key INSERTs", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const keyCount = 50;
        const genericMutations = Array.from({ length: keyCount }, (_, i) => ({
            key: `generic.item-${String(i).padStart(3, "0")}`,
            value: Buffer.from(`val-${i}`, "utf8").toString("base64"),
            version: -1,
        }));
        const todoMutations = Array.from({ length: keyCount }, (_, i) => ({
            key: `todo.task-${String(i).padStart(3, "0")}`,
            value: encodePlainEnvelope({ id: `task-${i}`, title: `Task ${i}`, done: false }),
            version: -1,
        }));

        await withKvApp(async (app) => {
            const headers = { ...CURRENT_HEADERS, "x-test-user-id": account.id };

            // 1. 50 generic new keys -> batched into 1 createMany INSERT (not 50 per-key INSERTs).
            const genericWrite = await captureSqlTelemetry(() => app.inject({
                method: "POST",
                url: "/v1/kv",
                headers,
                payload: { mutations: genericMutations },
            }));
            expect(genericWrite.result.statusCode).toBe(200);
            expect(genericWrite.result.json()).toEqual({
                success: true,
                results: genericMutations.map(m => ({ key: m.key, version: 0 })),
            });
            expect(genericWrite.summary?.ormCount).toBeLessThanOrEqual(8);
            expect(genericWrite.summary?.sqlCount).toBeLessThanOrEqual(12);

            // 2. 50 new todo.* keys -> batched into 1 createMany INSERT AND 0 redundant grant scans.
            const todoWrite = await captureSqlTelemetry(() => app.inject({
                method: "POST",
                url: "/v1/kv",
                headers,
                payload: { mutations: todoMutations },
            }));
            expect(todoWrite.result.statusCode).toBe(200);
            expect(todoWrite.result.json()).toEqual({
                success: true,
                results: todoMutations.map(m => ({ key: m.key, version: 0 })),
            });
            expect(todoWrite.summary?.ormCount).toBeLessThanOrEqual(10);
            expect(todoWrite.summary?.sqlCount).toBeLessThanOrEqual(14);
        });
    });

    it("serves POST /v1/kv/bulk with 1 SQL for generic keys, 2 SQL for todo keys, 0 TX, and single base64 decode per todo key", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const genericKeys = Array.from({ length: 20 }, (_, i) => `generic.k-${i}`);
        const todoKeys = Array.from({ length: 20 }, (_, i) => `todo.t-${i}`);
        await db.userKVStore.createMany({
            data: [
                ...genericKeys.map(key => ({ accountId: account.id, key, value: Buffer.from("ok", "utf8"), version: 1 })),
                ...todoKeys.map(key => ({
                    accountId: account.id,
                    key,
                    value: Buffer.from(JSON.stringify({ t: "plain", v: { title: key } }), "utf8"),
                    version: 1,
                })),
            ],
        });

        await withKvApp(async (app) => {
            const headers = { ...CURRENT_HEADERS, "x-test-user-id": account.id };

            // Warm up read-snapshot connection.
            await app.inject({ method: "POST", url: "/v1/kv/bulk", headers, payload: { keys: [genericKeys[0]!] } });

            // 1. Generic keys (including duplicates) -> 1 SQL, 0 TX, deduplicated response.
            const genericRead = await captureSqlTelemetry(() => app.inject({
                method: "POST",
                url: "/v1/kv/bulk",
                headers,
                payload: { keys: [...genericKeys, genericKeys[0]!, genericKeys[1]!] },
            }));
            expect(genericRead.result.statusCode).toBe(200);
            expect(genericRead.result.json().values).toHaveLength(20);
            expect(genericRead.summary?.sqlCount).toBe(1);
            expect(genericRead.summary?.ormCount).toBe(1);
            expect(genericRead.summary?.txCount).toBe(0);

            // 2. Todo keys on current-protocol client -> 2 SQL, 0 TX, and only 1 decodeBase64 per key (not 2).
            const decodeSpy = vi.spyOn(privacyKit, "decodeBase64");
            try {
                const todoRead = await captureSqlTelemetry(() => app.inject({
                    method: "POST",
                    url: "/v1/kv/bulk",
                    headers,
                    payload: { keys: todoKeys },
                }));
                expect(todoRead.result.statusCode).toBe(200);
                expect(todoRead.result.json().values).toHaveLength(20);
                expect(todoRead.summary?.sqlCount).toBe(2);
                expect(todoRead.summary?.ormCount).toBe(2);
                expect(todoRead.summary?.txCount).toBe(0);
                expect(decodeSpy).toHaveBeenCalledTimes(20);
            } finally {
                decodeSpy.mockRestore();
            }

            // 3. Legacy client reading current-protocol todo keys -> 426 before Account lookup (1 SQL).
            const legacyRead = await captureSqlTelemetry(() => app.inject({
                method: "POST",
                url: "/v1/kv/bulk",
                headers: { "x-test-user-id": account.id },
                payload: { keys: [todoKeys[0]!] },
            }));
            expect(legacyRead.result.statusCode).toBe(426);
            expect(legacyRead.summary?.sqlCount).toBe(1);
            expect(legacyRead.summary?.txCount).toBe(0);
        });
    });

    it("rolls back a multi-key create batch on version-mismatch and resolves batch P2002 conflicts", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const keys = ["race.a", "race.b", "race.c"];
        const value = Buffer.from("v1", "utf8").toString("base64");
        const peerValue = Buffer.from("peer", "utf8");
        await db.userKVStore.create({
            data: { accountId: account.id, key: "race.b", value: peerValue, version: 3 },
        });

        await withKvApp(async (app) => {
            const headers = { ...CURRENT_HEADERS, "x-test-user-id": account.id };
            const conflict = await app.inject({
                method: "POST",
                url: "/v1/kv",
                headers,
                payload: { mutations: keys.map(key => ({ key, value, version: -1 })) },
            });
            expect(conflict.statusCode).toBe(409);
            expect(conflict.json()).toEqual({
                success: false,
                errors: [{ key: "race.b", error: "version-mismatch", version: 3, value: peerValue.toString("base64") }],
            });
            expect(await db.userKVStore.count({ where: { accountId: account.id } })).toBe(1);
        });

        // Late peer insert after pre-read (P2002 during createMany) resolves the exact conflicting key.
        const resolved = await readUserKvMutationConflict(
            new UserKvMutationConflictError(account.id, "race.a", keys),
        );
        expect(resolved).toEqual({
            key: "race.b",
            error: "version-mismatch",
            version: 3,
            value: peerValue.toString("base64"),
        });
    });
});
