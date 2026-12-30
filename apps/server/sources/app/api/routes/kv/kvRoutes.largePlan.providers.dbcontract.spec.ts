import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION } from "@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1";
import { parsePlanOutputV1 } from "@happier-dev/protocol/messages/structured/planOutputV1";
import { SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1 } from "@happier-dev/protocol/server/http/requestBodyBoundsV1";
import { createTodoItemV1 } from "@happier-dev/protocol/todos/todoSessionLinkV1";

import { eventRouter } from "@/app/events/eventRouter";
import { db, getDbProviderFromEnv, initDbMysql, initDbPostgres } from "@/storage/db";
import type { Tx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";
import { withAuthenticatedTestApp } from "../../testkit/sqliteFastify";
import { kvRoutes } from "./kvRoutes";

const provider = getDbProviderFromEnv(process.env, "postgres");
const orderKey = "todo.index";
const inOrder = (rows: ReadonlyArray<{ id: string }>) => rows.map(row => row.id);
const sealPlain = (v: unknown) => Buffer.from(JSON.stringify({ t: "plain", v })).toString("base64");

// Model the Task graph at the wire boundary, independent of how the client
// assigns IDs. The writer has separate coverage for the one-request contract.
function planRows(id: string) {
    const plan = parsePlanOutputV1({
        runRef: { runId: id, callId: "plan", backendId: "codex" },
        generatedAtMs: 1,
        summary: "A job with six phases",
        sections: [],
        milestones: Array.from({ length: 6 }, (_, index) => ({ title: `Phase ${index + 1}` })),
        tasks: Array.from({ length: 250 }, (_, index) => ({
            id: `step-${String(index).padStart(3, "0")}`,
            title: `Implement and verify step ${index + 1}`,
            details: "Check the acceptance criteria and record the result for the next dependent task.",
        })),
    });
    if (!plan?.tasks || !plan.milestones) throw new Error("Large plan fixture must pass the structured parser");
    const job = createTodoItemV1({ id, title: plan.summary, group: true }, 1);
    const phases = plan.milestones.map((phase, index) => createTodoItemV1({
        id: `${id}-phase-${index}`, title: phase.title, parentId: job.id, group: true,
    }, 1));
    const children = plan.tasks.map((task, index) => createTodoItemV1({
        id: `${id}-${task.id}`, title: task.title, notes: task.details, parentId: phases[index % phases.length]!.id,
    }, 1));
    return [job, ...phases, ...children];
}

async function failSecondInsert<T>(request: () => Promise<T>): Promise<{ response: T; insertedBeforeFailure: number }> {
    const transaction = db.$transaction;
    let insertAttempts = 0;
    let insertedBeforeFailure = 0;
    db.$transaction = new Proxy(transaction, { apply(target, receiver, args: unknown[]) {
        const callback = args[0];
        if (typeof callback !== "function") return Reflect.apply(target, receiver, args);
        const instrument = (tx: Tx) => callback(new Proxy(tx, { get(inner, property, innerReceiver) {
            if (property !== "userKVStore") return Reflect.get(inner, property, innerReceiver);
            return new Proxy(inner.userKVStore, { get(delegate, method, delegateReceiver) {
                if (method !== "createMany") return Reflect.get(delegate, method, delegateReceiver);
                return async (query: Parameters<Tx["userKVStore"]["createMany"]>[0]) => {
                    if (++insertAttempts === 2) throw new Error("Injected failure in the second KV insert chunk");
                    const result = await delegate.createMany(query);
                    insertedBeforeFailure += result.count;
                    return result;
                };
            } });
        } }));
        return Reflect.apply(target, receiver, [instrument, ...args.slice(1)]);
    } });
    try {
        return { response: await request(), insertedBeforeFailure };
    } finally {
        db.$transaction = transaction;
    }
}

describe.skipIf(provider !== "postgres" && provider !== "mysql" && provider !== "sqlite")("large Task graph over POST /v1/kv", () => {
    let sqlite: LightSqliteHarness | undefined;
    let accountId: string | undefined;

    beforeAll(async () => {
        vi.stubEnv("HAPPIER_SQL_TELEMETRY", "1");
        vi.stubEnv("HAPPIER_SQL_TELEMETRY_FINGERPRINTS", "1");
        if (provider === "sqlite") {
            sqlite = await createLightSqliteHarness({ tempDirPrefix: "happier-large-plan-", initAuth: false, initEncrypt: false, initFiles: false });
        } else {
            const databaseUrl = provider === "mysql" ? process.env.HAPPIER_TEST_MYSQL_DATABASE_URL : process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL;
            if (!databaseUrl || process.env.DATABASE_URL !== databaseUrl) throw new Error("Run with the disposable native DB-contract harness");
            if (provider === "mysql") await initDbMysql();
            else initDbPostgres();
            await db.$connect();
        }
        accountId = (await db.account.create({ data: { encryptionMode: "plain" } })).id;
    }, 180_000);

    afterAll(async () => {
        eventRouter.clearIo();
        try {
            if (sqlite) await sqlite.close();
            else if (accountId) {
                await db.account.delete({ where: { id: accountId } });
                await db.$disconnect();
            }
        } finally {
            vi.unstubAllEnvs();
        }
    });

    it("rolls back a cold mid-write failure, retries all 258 keys, and updates existing order in a second 258-key Save", async () => {
        if (!accountId) throw new Error("Account fixture was not created");
        const where = { accountId };
        const emit = vi.fn<(event: string, payload: unknown) => void>();
        eventRouter.setIo({ to: () => ({ emit }) } as unknown as Parameters<typeof eventRouter.setIo>[0]);
        await withAuthenticatedTestApp(kvRoutes, async app => {
            const headers = { "x-test-user-id": accountId,
                "x-happier-account-stored-content-protocol": String(CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION) };
            const save = (mutations: ReadonlyArray<{ key: string; value: string; version: number }>) =>
                app.inject({ method: "POST", url: "/v1/kv", headers, payload: { mutations } });
            const mutationsFor = (rows: ReturnType<typeof planRows>, order: string[], orderVersion: number) => [
                ...rows.map(row => ({ key: `todo.${row.id}`, value: sealPlain(row), version: -1 })),
                { key: orderKey, value: sealPlain({ undoneOrder: order, completedOrder: [] }), version: orderVersion },
            ];
            const first = planRows("first-job");
            const firstMutations = mutationsFor(first, inOrder(first), -1);
            const failed = await failSecondInsert(() => save(firstMutations));
            expect(failed.response.statusCode, failed.response.body).toBe(500);
            expect(failed.insertedBeforeFailure).toBeGreaterThan(0);
            expect(failed.insertedBeforeFailure).toBeLessThan(258);
            expect(await db.userKVStore.count({ where })).toBe(0);
            expect(await db.accountChange.count({ where })).toBe(0);
            expect((await db.account.findUniqueOrThrow({ where: { id: accountId } })).seq).toBe(0);
            expect(emit).not.toHaveBeenCalled();

            const second = planRows("second-job");
            const repeatedMutations = mutationsFor(second, [...inOrder(first), ...inOrder(second)], 0);
            for (const [label, mutations, expectedGroups] of [
                ["cold", firstMutations, { preflight: 1, inserts: 2, updates: 0 }],
                ["existing order", repeatedMutations, { preflight: 1, inserts: 2, updates: 1 }],
            ] as const) {
                expect(mutations).toHaveLength(258);
                const bytes = Buffer.byteLength(JSON.stringify({ mutations }));
                expect(bytes).toBeLessThan(SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1);
                const { result, summary } = await captureSqlTelemetry(() => save(mutations));
                expect(result.statusCode, result.body).toBe(200);
                expect(result.json()).toEqual({ success: true, results: mutations.map(({ key, version }) => ({ key, version: version + 1 })) });
                const statements = summary?.sqlFingerprints?.filter(statement => statement.table === "UserKVStore") ?? [];
                const count = (verb: string) => statements.filter(statement => statement.verb === verb)
                    .reduce((total, statement) => total + statement.count, 0);
                const groups = { preflight: count("SELECT"), inserts: count("INSERT"), updates: count("UPDATE") };
                console.info("Large Task Save", { provider, label, keys: mutations.length, bytes, ...groups });
                expect(groups).toEqual(expectedGroups);
                const durableRows = await db.userKVStore.findMany({ where: { ...where, key: { in: mutations.map(row => row.key) } } });
                const durableByKey = new Map(durableRows.map(({ key, value, version }) => [key, { value: Buffer.from(value!).toString("base64"), version }]));
                expect(durableByKey).toEqual(new Map(mutations.map(({ key, value, version }) => [key, { value, version: version + 1 }])));
            }
            expect(await db.userKVStore.count({ where })).toBe(515);
            expect(await db.accountChange.count({ where: { ...where, kind: "kv" } })).toBe(1);
        }, { bodyLimit: SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1 });
    });

    it("refuses a repeated key during request validation before considering its stale revision", async () => {
        if (!accountId) throw new Error("Account fixture was not created");
        const where = { id: accountId };
        const before = await db.account.findUniqueOrThrow({ where });
        const beforeCount = await db.userKVStore.count({ where: { accountId } });
        const task = createTodoItemV1({ id: "duplicate", title: "Repeated step" }, 1);
        const mutation = { key: `todo.${task.id}`, version: 99, value: sealPlain(task) };
        await withAuthenticatedTestApp(kvRoutes, async app => {
            const response = await app.inject({
                method: "POST",
                url: "/v1/kv",
                headers: { "x-test-user-id": accountId!, "x-happier-account-stored-content-protocol": String(CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION) },
                payload: { mutations: [mutation, mutation] },
            });
            expect(response.statusCode, response.body).toBe(400);
            expect(response.json()).toEqual({ error: "invalid-params" });
        });
        expect((await db.account.findUniqueOrThrow({ where })).seq).toBe(before.seq);
        expect(await db.userKVStore.count({ where: { accountId } })).toBe(beforeCount);
    });
});
