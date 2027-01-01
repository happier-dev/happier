import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent } from "@happier-dev/protocol/machines/machineStoredContent";
import { V2SessionByIdResponseSchema } from "@happier-dev/protocol/sessions/control/contract";

import { registerSessionListingRoutes } from "@/app/api/routes/session/registerSessionListingRoutes";
import { currentAccountStoredContentCompatibilityHeaders } from "@/app/api/testkit/accountStoredContentCompatibility";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { expireSessionPublisherCandidates } from "@/app/presence/sessionPublisherPresence";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";
import { machinesRoutes } from "./machinesRoutes";

describe("machinesRoutes (revoke machine)", () => {
    let harness: LightSqliteHarness;
    let revokeStatements: string[] | undefined;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-machine-revoke-", initEncrypt: true,
            onSqliteStatementAttempt: sql => revokeStatements?.push(sql),
        });
    }, 180_000);
    afterAll(async () => { await harness?.close(); });

    async function fixture() {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const machine = await db.machine.create({ data: {
            id: randomUUID(), accountId: owner.id, installationId: randomUUID(), active: true,
            metadata: encodePlainMachineStoredContent({ host: "removed" }),
            dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, "base64")),
        } });
        const session = await db.session.create({ data: { tag: randomUUID(), accountId: owner.id,
            encryptionMode: "plain", metadata: "{}" } });
        await db.accessKey.create({ data: { accountId: owner.id, machineId: machine.id, sessionId: session.id, data: "key" } });
        const revoke = async (headers: Record<string, string>, machineId = machine.id) => {
            let answer: { status: number; body: unknown } | undefined;
            await withAuthenticatedTestApp(machinesRoutes, async app => {
                const response = await app.inject({ method: "POST", url: `/v1/machines/${machineId}/revoke`,
                    headers: { "x-test-user-id": owner.id, ...headers } });
                answer = { status: response.statusCode, body: response.json() };
            });
            return answer;
        };
        const state = async () => ({
            machine: await db.machine.findUniqueOrThrow({ where: { id: machine.id }, select: { active: true, revokedAt: true } }),
            accessKeys: await db.accessKey.count({ where: { machineId: machine.id } }),
            published: await db.accountChange.count({ where: { accountId: owner.id, kind: "machine", entityId: machine.id } }),
        });
        return { machine, session, revoke, state };
    }

    it("marks a machine revoked and deletes its access keys", async () => {
        const f = await fixture();
        let machineReads = 0;
        const stop = observeSqliteRequests({ before: (request) => {
            if (request.transactionId && request.model === "Machine" && request.action === "findFirst") machineReads++;
        } });
        try {
            expect(await f.revoke(currentAccountStoredContentCompatibilityHeaders)).toMatchObject({ status: 200,
                body: { machine: { id: f.machine.id, active: false, revokedAt: expect.any(Number) } } });
        } finally {
            stop();
        }
        expect(await f.state()).toEqual({ machine: { active: false, revokedAt: expect.any(Date) }, accessKeys: 0, published: 1 });
        expect(machineReads).toBe(1);
    });

    it("returns machine_not_found for an unknown machine", async () => {
        const f = await fixture();
        expect(await f.revoke(currentAccountStoredContentCompatibilityHeaders, randomUUID())).toEqual({
            status: 404,
            body: { error: "machine_not_found" },
        });
        expect(await f.state()).toEqual({ machine: { active: true, revokedAt: null }, accessKeys: 1, published: 0 });
    });

    it.each([false, true])("ends a Session between turns when its Machine is removed (presence expired: %s)", async (expired) => {
        const f = await fixture();
        const target = { homeId: await getOrCreateServerIdentityId(), accountId: f.machine.accountId,
            machineId: f.machine.id, installationId: f.machine.installationId, sessionId: f.session.id };
        const observedFence = new Date(1);
        await db.session.update({ where: { id: f.session.id }, data: { active: true, runtimeMachineTarget: target,
            lastActiveAt: observedFence, publisherGeneration: 1n, publisherGenerationLastActiveAt: observedFence } });
        if (expired) {
            await expect(expireSessionPublisherCandidates({ candidates: [{ sessionId: f.session.id, observedFence }] }))
                .resolves.toMatchObject([{ status: "expired" }]);
        }

        // Retained publisher placement is authoritative even when this computer no longer holds a key.
        if (expired) await db.accessKey.deleteMany({ where: { machineId: f.machine.id, sessionId: f.session.id } });
        const statements: string[] = [];
        revokeStatements = statements;
        try {
            expect(await f.revoke(currentAccountStoredContentCompatibilityHeaders)).toMatchObject({ status: 200 });
        } finally {
            revokeStatements = undefined;
        }
        await withAuthenticatedTestApp(registerSessionListingRoutes, async app => {
            const response = await app.inject({ method: "GET", url: `/v2/sessions/${f.session.id}`,
                headers: { "x-test-user-id": f.machine.accountId, ...currentAccountStoredContentCompatibilityHeaders } });
            expect(response.statusCode).toBe(200);
            expect(V2SessionByIdResponseSchema.parse(response.json()).session).toMatchObject({
                active: false, lifecycleStateReason: "machine_deleted",
            });
        });

        const publisherDiscovery = statements.filter(sql => /^SELECT\s/i.test(sql.trimStart())
            && sql.includes("FROM `main`.`Session`")
            && sql.includes("runtimeMachineTarget") && sql.includes("publisherGenerationLastActiveAt")
            && sql.includes("currentStorageState"));
        expect(publisherDiscovery.length).toBeGreaterThan(0);
        const connection = new DatabaseSync(harness.dbPath, { readOnly: true });
        try {
            const fullSessionScans = publisherDiscovery.flatMap(sql => connection.prepare(`EXPLAIN QUERY PLAN ${sql}`)
                .all(...Array.from(sql.matchAll(/\?/g), () => null))
                .filter(row => /^SCAN .*\bSession\b/.test(String(row.detail))));
            expect(fullSessionScans.length).toBeLessThanOrEqual(2);
        } finally {
            connection.close();
        }
    });

    it("does not revoke a marked Machine for a legacy caller", async () => {
        const f = await fixture();
        expect(await f.revoke({})).toMatchObject({ status: 426 });
        expect(await f.state()).toEqual({ machine: { active: true, revokedAt: null }, accessKeys: 1, published: 0 });
    });
});
