import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent } from "@happier-dev/protocol/machines/machineStoredContent";

import { currentAccountStoredContentCompatibilityHeaders } from "@/app/api/testkit/accountStoredContentCompatibility";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";
import { machinesRoutes } from "./machinesRoutes";

describe("machinesRoutes (revoke machine)", () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: "happier-machine-revoke-", initEncrypt: true });
    }, 180_000);
    afterAll(async () => { await harness?.close(); });

    async function fixture() {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const machine = await db.machine.create({ data: {
            id: randomUUID(), accountId: owner.id, installationId: randomUUID(), active: true,
            metadata: encodePlainMachineStoredContent({ host: "removed" }),
            dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, "base64")),
        } });
        const session = await db.session.create({ data: { tag: randomUUID(), accountId: owner.id, metadata: "{}" } });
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
        return { machine, revoke, state };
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

    it("does not revoke a marked Machine for a legacy caller", async () => {
        const f = await fixture();
        expect(await f.revoke({})).toMatchObject({ status: 426 });
        expect(await f.state()).toEqual({ machine: { active: true, revokedAt: null }, accessKeys: 1, published: 0 });
    });
});
